use std::ffi::c_void;
use std::marker::PhantomData;
use std::ptr;

use napi::{Env, Error, Result, Status, sys};

pub const TRANSFORM_3D_STRIDE: usize = 7;
pub const TRANSFORM_2D_STRIDE: usize = 4;
pub const COMMAND_STRIDE: usize = 6;
pub const EVENT_STRIDE: usize = 4;

pub const EVENT_COLLISION_STARTED: u32 = 1;
pub const EVENT_COLLISION_STOPPED: u32 = 2;
pub const EVENT_CONTACT_FORCE: u32 = 3;

pub const EVENT_FLAG_SENSOR: u32 = 0x01;
pub const EVENT_FLAG_REMOVED: u32 = 0x02;

#[derive(Debug)]
pub struct SlotTable<H: Copy> {
    slots: Vec<Option<H>>,
    free_list: Vec<u32>,
    capacity: usize,
    active_len: usize,
}

impl<H: Copy> SlotTable<H> {
    pub fn with_capacity(capacity: usize) -> Self {
        Self {
            slots: Vec::with_capacity(capacity.min(1024)),
            free_list: Vec::new(),
            capacity,
            active_len: 0,
        }
    }

    pub fn capacity(&self) -> usize {
        self.capacity
    }

    pub fn len(&self) -> usize {
        self.active_len
    }

    pub fn is_empty(&self) -> bool {
        self.active_len == 0
    }

    pub fn insert(&mut self, handle: H) -> Option<u32> {
        if let Some(slot) = self.free_list.pop() {
            self.slots[slot as usize] = Some(handle);
            self.active_len += 1;
            return Some(slot);
        }
        if self.slots.len() >= self.capacity {
            return None;
        }
        let slot = self.slots.len() as u32;
        self.slots.push(Some(handle));
        self.active_len += 1;
        Some(slot)
    }

    #[inline]
    pub fn get(&self, slot: u32) -> Option<H> {
        self.slots.get(slot as usize).and_then(|entry| *entry)
    }

    pub fn remove(&mut self, slot: u32) -> Option<H> {
        let entry = self.slots.get_mut(slot as usize)?;
        let handle = entry.take()?;
        self.free_list.push(slot);
        self.active_len -= 1;
        Some(handle)
    }

    pub fn iter(&self) -> impl Iterator<Item = (u32, H)> + '_ {
        self.slots
            .iter()
            .enumerate()
            .filter_map(|(idx, handle)| handle.map(|h| (idx as u32, h)))
    }

    pub fn clear(&mut self) {
        self.slots.clear();
        self.free_list.clear();
        self.active_len = 0;
    }
}

pub trait SlabElement: Copy {
    const TYPED_ARRAY_TYPE: sys::napi_typedarray_type;
}

impl SlabElement for f32 {
    const TYPED_ARRAY_TYPE: sys::napi_typedarray_type = sys::TypedarrayType::float32_array;
}

impl SlabElement for u32 {
    const TYPED_ARRAY_TYPE: sys::napi_typedarray_type = sys::TypedarrayType::uint32_array;
}

impl SlabElement for i32 {
    const TYPED_ARRAY_TYPE: sys::napi_typedarray_type = sys::TypedarrayType::int32_array;
}

/// Engine-owned `ArrayBuffer` + typed-array view pinned via `napi_ref`.
///
/// Allocates backing storage through `napi_create_arraybuffer` so it stays
/// compatible with V8 pointer-compression sandboxes, JSC, and Hermes while
/// exposing direct raw-slice access to Rust on the hot path with zero copies.
pub struct PinnedTypedSlab<T: SlabElement> {
    env: sys::napi_env,
    ab_ref: sys::napi_ref,
    ta_ref: sys::napi_ref,
    ptr: *mut T,
    len: usize,
    _marker: PhantomData<T>,
}

impl<T: SlabElement> PinnedTypedSlab<T> {
    pub fn allocate(env: &Env, elem_len: usize) -> Result<Self> {
        let byte_len = elem_len
            .checked_mul(std::mem::size_of::<T>())
            .ok_or_else(|| Error::new(Status::InvalidArg, "Slab byte length overflow"))?;

        let raw_env = env.raw();
        let mut ab_val: sys::napi_value = ptr::null_mut();
        let mut data_ptr: *mut c_void = ptr::null_mut();
        let status = unsafe {
            sys::napi_create_arraybuffer(raw_env, byte_len, &mut data_ptr, &mut ab_val)
        };
        if status != sys::Status::napi_ok {
            return Err(Error::new(
                Status::GenericFailure,
                format!("napi_create_arraybuffer failed with status {status}"),
            ));
        }

        if byte_len > 0 && !data_ptr.is_null() {
            unsafe {
                ptr::write_bytes(data_ptr as *mut u8, 0, byte_len);
            }
        }

        let mut ta_val: sys::napi_value = ptr::null_mut();
        let status = unsafe {
            sys::napi_create_typedarray(
                raw_env,
                T::TYPED_ARRAY_TYPE,
                elem_len,
                ab_val,
                0,
                &mut ta_val,
            )
        };
        if status != sys::Status::napi_ok {
            return Err(Error::new(
                Status::GenericFailure,
                format!("napi_create_typedarray failed with status {status}"),
            ));
        }

        let mut ab_ref: sys::napi_ref = ptr::null_mut();
        let status = unsafe { sys::napi_create_reference(raw_env, ab_val, 1, &mut ab_ref) };
        if status != sys::Status::napi_ok {
            return Err(Error::new(
                Status::GenericFailure,
                format!("napi_create_reference(ArrayBuffer) failed with status {status}"),
            ));
        }

        let mut ta_ref: sys::napi_ref = ptr::null_mut();
        let status = unsafe { sys::napi_create_reference(raw_env, ta_val, 1, &mut ta_ref) };
        if status != sys::Status::napi_ok {
            unsafe {
                sys::napi_delete_reference(raw_env, ab_ref);
            }
            return Err(Error::new(
                Status::GenericFailure,
                format!("napi_create_reference(TypedArray) failed with status {status}"),
            ));
        }

        Ok(Self {
            env: raw_env,
            ab_ref,
            ta_ref,
            ptr: data_ptr as *mut T,
            len: elem_len,
            _marker: PhantomData,
        })
    }

    pub fn typed_array_value(&self, env: &Env) -> Result<sys::napi_value> {
        if self.ta_ref.is_null() {
            return Err(Error::new(Status::GenericFailure, "Slab has been disposed"));
        }
        let mut val: sys::napi_value = ptr::null_mut();
        let status = unsafe { sys::napi_get_reference_value(env.raw(), self.ta_ref, &mut val) };
        if status != sys::Status::napi_ok {
            return Err(Error::new(
                Status::GenericFailure,
                format!("napi_get_reference_value(TypedArray) failed with status {status}"),
            ));
        }
        Ok(val)
    }

    pub fn array_buffer_value(&self, env: &Env) -> Result<sys::napi_value> {
        if self.ab_ref.is_null() {
            return Err(Error::new(Status::GenericFailure, "Slab has been disposed"));
        }
        let mut val: sys::napi_value = ptr::null_mut();
        let status = unsafe { sys::napi_get_reference_value(env.raw(), self.ab_ref, &mut val) };
        if status != sys::Status::napi_ok {
            return Err(Error::new(
                Status::GenericFailure,
                format!("napi_get_reference_value(ArrayBuffer) failed with status {status}"),
            ));
        }
        Ok(val)
    }

    #[inline]
    pub fn as_slice(&self) -> &[T] {
        if self.ptr.is_null() || self.len == 0 {
            &[]
        } else {
            unsafe { std::slice::from_raw_parts(self.ptr, self.len) }
        }
    }

    #[inline]
    pub fn as_mut_slice(&mut self) -> &mut [T] {
        if self.ptr.is_null() || self.len == 0 {
            &mut []
        } else {
            unsafe { std::slice::from_raw_parts_mut(self.ptr, self.len) }
        }
    }

    pub fn dispose(&mut self) {
        if !self.env.is_null() {
            if !self.ta_ref.is_null() {
                unsafe {
                    sys::napi_delete_reference(self.env, self.ta_ref);
                }
                self.ta_ref = ptr::null_mut();
            }
            if !self.ab_ref.is_null() {
                unsafe {
                    sys::napi_delete_reference(self.env, self.ab_ref);
                }
                self.ab_ref = ptr::null_mut();
            }
        }
        self.ptr = ptr::null_mut();
        self.len = 0;
    }
}

impl<T: SlabElement> Drop for PinnedTypedSlab<T> {
    fn drop(&mut self) {
        self.dispose();
    }
}

/// Extracts a raw mutable slice from any JS TypedArray (`ArrayBuffer` or `SharedArrayBuffer` backed).
///
/// # Safety
/// The returned slice is only valid for the duration of the synchronous N-API call,
/// unless the JS TypedArray is pinned via `napi_create_reference`.
pub unsafe fn typed_array_as_mut_slice<'a, T: SlabElement>(
    env: sys::napi_env,
    val: sys::napi_value,
    label: &str,
) -> Result<&'a mut [T]> {
    let mut is_ta = false;
    let status = unsafe { sys::napi_is_typedarray(env, val, &mut is_ta) };
    if status != sys::Status::napi_ok || !is_ta {
        return Err(Error::new(
            Status::InvalidArg,
            format!("{label} must be a TypedArray"),
        ));
    }

    let mut ta_type: sys::napi_typedarray_type = 0;
    let mut elem_len: usize = 0;
    let mut data_ptr: *mut c_void = ptr::null_mut();
    let mut _ab: sys::napi_value = ptr::null_mut();
    let mut _byte_offset: usize = 0;
    let status = unsafe {
        sys::napi_get_typedarray_info(
            env,
            val,
            &mut ta_type,
            &mut elem_len,
            &mut data_ptr,
            &mut _ab,
            &mut _byte_offset,
        )
    };
    if status != sys::Status::napi_ok {
        return Err(Error::new(
            Status::GenericFailure,
            format!("napi_get_typedarray_info({label}) failed with status {status}"),
        ));
    }
    if ta_type != T::TYPED_ARRAY_TYPE {
        return Err(Error::new(
            Status::InvalidArg,
            format!("{label} has unexpected TypedArray element type {ta_type}"),
        ));
    }
    if elem_len == 0 || data_ptr.is_null() {
        return Ok(&mut []);
    }
    Ok(unsafe { std::slice::from_raw_parts_mut(data_ptr as *mut T, elem_len) })
}

/// Extracts a raw read-only `u32` word view from either a `Uint32Array` or `Float32Array`.
///
/// # Safety
/// The returned slice is only valid for the duration of the synchronous N-API call.
pub unsafe fn command_view_as_words<'a>(
    env: sys::napi_env,
    val: sys::napi_value,
    label: &str,
) -> Result<&'a [u32]> {
    let mut is_ta = false;
    let status = unsafe { sys::napi_is_typedarray(env, val, &mut is_ta) };
    if status != sys::Status::napi_ok || !is_ta {
        return Err(Error::new(
            Status::InvalidArg,
            format!("{label} must be a Uint32Array or Float32Array"),
        ));
    }

    let mut ta_type: sys::napi_typedarray_type = 0;
    let mut elem_len: usize = 0;
    let mut data_ptr: *mut c_void = ptr::null_mut();
    let mut _ab: sys::napi_value = ptr::null_mut();
    let mut _byte_offset: usize = 0;
    let status = unsafe {
        sys::napi_get_typedarray_info(
            env,
            val,
            &mut ta_type,
            &mut elem_len,
            &mut data_ptr,
            &mut _ab,
            &mut _byte_offset,
        )
    };
    if status != sys::Status::napi_ok {
        return Err(Error::new(
            Status::GenericFailure,
            format!("napi_get_typedarray_info({label}) failed with status {status}"),
        ));
    }
    if ta_type != sys::TypedarrayType::uint32_array
        && ta_type != sys::TypedarrayType::float32_array
    {
        return Err(Error::new(
            Status::InvalidArg,
            format!("{label} must be Uint32Array or Float32Array"),
        ));
    }
    if elem_len == 0 || data_ptr.is_null() {
        return Ok(&[]);
    }
    Ok(unsafe { std::slice::from_raw_parts(data_ptr as *const u32, elem_len) })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slot_table_recycles_freed_slots() {
        let mut table = SlotTable::<u64>::with_capacity(3);
        let a = table.insert(10).unwrap();
        let b = table.insert(20).unwrap();
        let c = table.insert(30).unwrap();
        assert_eq!((a, b, c), (0, 1, 2));
        assert_eq!(table.insert(40), None);
        assert_eq!(table.remove(b), Some(20));
        assert_eq!(table.len(), 2);
        let recycled = table.insert(50).unwrap();
        assert_eq!(recycled, b);
        assert_eq!(table.get(b), Some(50));
    }
}
