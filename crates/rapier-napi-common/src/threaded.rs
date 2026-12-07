use std::ptr;
use std::sync::atomic::{AtomicBool, AtomicI32, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use napi::{Env, Error, Result, Status, sys};

use crate::buffers::{COMMAND_STRIDE, typed_array_as_mut_slice};

const HEADER_ACTIVE_PAGE: usize = 0;
const HEADER_FRAME_SEQ: usize = 1;
const HEADER_ACTIVE_BODY_COUNT: usize = 2;
const HEADER_TOTAL_BODY_COUNT: usize = 3;
const HEADER_PAGE0_EVENT_COUNT: usize = 4;
const HEADER_PAGE1_EVENT_COUNT: usize = 5;
const HEADER_CMD_WRITE_HEAD: usize = 6;
const HEADER_CMD_COMMIT_HEAD: usize = 7;
const HEADER_CMD_READ_TAIL: usize = 8;
const HEADER_WORKER_STATE: usize = 9;
const HEADER_LAST_STEP_US: usize = 10;
const HEADER_CMD_RING_CAPACITY: usize = 12;
const HEADER_TOTAL_COLLISION_EVENTS: usize = 15;

const WORKER_STATE_RUNNING: i32 = 1;
const WORKER_STATE_PAUSED: i32 = 2;
const WORKER_STATE_STOPPED: i32 = 3;

pub trait SteppableWorld: Send + 'static {
    fn step_with_slabs(
        &mut self,
        dt: f32,
        transforms_out: &mut [f32],
        command_words: &[u32],
        command_count: usize,
        events_out: &mut [u32],
        sync_all: bool,
    ) -> u32;

    fn sync_all_transforms(&self, dst: &mut [f32]);

    fn active_body_count(&self) -> u32;

    fn body_count(&self) -> u32;

    fn clear_world(&mut self);
}

#[derive(Copy, Clone)]
struct SabSlices {
    header_ptr: *mut AtomicI32,
    header_len: usize,
    transform_ptrs: [*mut f32; 2],
    transform_len: usize,
    event_ptrs: [*mut u32; 2],
    event_len: usize,
    cmd_ring_ptr: *const u32,
    cmd_ring_words: usize,
}

// SAFETY: All pointers point into JS SharedArrayBuffer memory pinned via
// `napi_ref`s owned by `BackgroundStepper` until the worker thread is joined in `stop()`.
unsafe impl Send for SabSlices {}
unsafe impl Sync for SabSlices {}

impl SabSlices {
    #[inline]
    fn header(&self) -> &[AtomicI32] {
        unsafe { std::slice::from_raw_parts(self.header_ptr, self.header_len) }
    }

    #[inline]
    fn transform_page_mut(&self, page: usize) -> &mut [f32] {
        unsafe { std::slice::from_raw_parts_mut(self.transform_ptrs[page & 1], self.transform_len) }
    }

    #[inline]
    fn event_page_mut(&self, page: usize) -> &mut [u32] {
        unsafe { std::slice::from_raw_parts_mut(self.event_ptrs[page & 1], self.event_len) }
    }

    #[inline]
    fn cmd_ring(&self) -> &[u32] {
        unsafe { std::slice::from_raw_parts(self.cmd_ring_ptr, self.cmd_ring_words) }
    }
}

pub struct BackgroundStepper {
    env: sys::napi_env,
    refs: Vec<sys::napi_ref>,
    sab: SabSlices,
    stop_flag: Arc<AtomicBool>,
    join_handle: Option<JoinHandle<()>>,
}

impl BackgroundStepper {
    #[allow(clippy::too_many_arguments)]
    pub fn start<W: SteppableWorld>(
        env: &Env,
        core: Arc<Mutex<W>>,
        header_val: sys::napi_value,
        transform_p0_val: sys::napi_value,
        transform_p1_val: sys::napi_value,
        event_p0_val: sys::napi_value,
        event_p1_val: sys::napi_value,
        cmd_ring_val: sys::napi_value,
        target_hz: u32,
        max_steps: Option<u32>,
    ) -> Result<Self> {
        let raw_env = env.raw();

        let header_slice = unsafe { typed_array_as_mut_slice::<i32>(raw_env, header_val, "header")? };
        if header_slice.len() < 16 {
            return Err(Error::new(
                Status::InvalidArg,
                "header Int32Array must have at least 16 elements",
            ));
        }

        let t0 = unsafe {
            typed_array_as_mut_slice::<f32>(raw_env, transform_p0_val, "transformPage0")?
        };
        let t1 = unsafe {
            typed_array_as_mut_slice::<f32>(raw_env, transform_p1_val, "transformPage1")?
        };
        if t0.len() != t1.len() {
            return Err(Error::new(
                Status::InvalidArg,
                "transformPage0 and transformPage1 must have identical lengths",
            ));
        }

        let e0 = unsafe { typed_array_as_mut_slice::<u32>(raw_env, event_p0_val, "eventPage0")? };
        let e1 = unsafe { typed_array_as_mut_slice::<u32>(raw_env, event_p1_val, "eventPage1")? };
        if e0.len() != e1.len() {
            return Err(Error::new(
                Status::InvalidArg,
                "eventPage0 and eventPage1 must have identical lengths",
            ));
        }

        let cmd = unsafe { typed_array_as_mut_slice::<u32>(raw_env, cmd_ring_val, "cmdRingU32")? };

        // Pin every JS TypedArray view so GC cannot reclaim the backing SharedArrayBuffer
        // while the background Rust thread holds raw pointers into it.
        let raw_vals = [
            header_val,
            transform_p0_val,
            transform_p1_val,
            event_p0_val,
            event_p1_val,
            cmd_ring_val,
        ];
        let mut refs = Vec::with_capacity(raw_vals.len());
        for val in raw_vals {
            let mut r: sys::napi_ref = ptr::null_mut();
            let status = unsafe { sys::napi_create_reference(raw_env, val, 1, &mut r) };
            if status != sys::Status::napi_ok {
                for existing in refs {
                    unsafe { sys::napi_delete_reference(raw_env, existing) };
                }
                return Err(Error::new(
                    Status::GenericFailure,
                    format!("napi_create_reference failed with status {status}"),
                ));
            }
            refs.push(r);
        }

        let sab = SabSlices {
            header_ptr: header_slice.as_mut_ptr() as *mut AtomicI32,
            header_len: header_slice.len(),
            transform_ptrs: [t0.as_mut_ptr(), t1.as_mut_ptr()],
            transform_len: t0.len(),
            event_ptrs: [e0.as_mut_ptr(), e1.as_mut_ptr()],
            event_len: e0.len(),
            cmd_ring_ptr: cmd.as_ptr(),
            cmd_ring_words: cmd.len(),
        };

        let stop_flag = Arc::new(AtomicBool::new(false));
        let thread_stop = Arc::clone(&stop_flag);
        let step_limit = max_steps.unwrap_or(0);

        {
            let guard = core.lock().map_err(|_| {
                Error::new(Status::GenericFailure, "Physics world mutex poisoned")
            })?;
            guard.sync_all_transforms(sab.transform_page_mut(0));
            guard.sync_all_transforms(sab.transform_page_mut(1));
            let hdr = sab.header();
            hdr[HEADER_TOTAL_BODY_COUNT].store(guard.body_count() as i32, Ordering::Relaxed);
            hdr[HEADER_ACTIVE_BODY_COUNT].store(guard.active_body_count() as i32, Ordering::Relaxed);
            hdr[HEADER_WORKER_STATE].store(WORKER_STATE_RUNNING, Ordering::Release);
        }

        let join_handle = thread::Builder::new()
            .name("rapier-sim-loop".to_owned())
            .spawn(move || {
                run_sim_loop(core, sab, thread_stop, target_hz, step_limit);
            })
            .map_err(|err| {
                for existing in &refs {
                    unsafe { sys::napi_delete_reference(raw_env, *existing) };
                }
                Error::new(
                    Status::GenericFailure,
                    format!("Failed to spawn Rust simulation thread: {err}"),
                )
            })?;

        Ok(Self {
            env: raw_env,
            refs,
            sab,
            stop_flag,
            join_handle: Some(join_handle),
        })
    }

    /// Publishes an immediate transform/body-count snapshot into the shared slab
    /// while the caller already holds the world mutex.
    pub fn publish_snapshot_locked<W: SteppableWorld>(&self, world: &W) {
        let hdr = self.sab.header();
        let active = (hdr[HEADER_ACTIVE_PAGE].load(Ordering::Relaxed) & 1) as usize;
        let inactive = active ^ 1;
        world.sync_all_transforms(self.sab.transform_page_mut(inactive));
        world.sync_all_transforms(self.sab.transform_page_mut(active));
        hdr[HEADER_TOTAL_BODY_COUNT].store(world.body_count() as i32, Ordering::Relaxed);
        hdr[HEADER_ACTIVE_BODY_COUNT].store(world.active_body_count() as i32, Ordering::Relaxed);
    }

    /// Clears the world and resets both shared pages + counters atomically
    /// while the caller holds the world mutex.
    pub fn reset_locked<W: SteppableWorld>(&self, world: &mut W) {
        world.clear_world();
        self.sab.transform_page_mut(0).fill(0.0);
        self.sab.transform_page_mut(1).fill(0.0);
        self.sab.event_page_mut(0).fill(0);
        self.sab.event_page_mut(1).fill(0);
        let hdr = self.sab.header();
        let write_head = hdr[HEADER_CMD_WRITE_HEAD].load(Ordering::Acquire);
        hdr[HEADER_CMD_COMMIT_HEAD].store(write_head, Ordering::Release);
        hdr[HEADER_CMD_READ_TAIL].store(write_head, Ordering::Release);
        hdr[HEADER_PAGE0_EVENT_COUNT].store(0, Ordering::Relaxed);
        hdr[HEADER_PAGE1_EVENT_COUNT].store(0, Ordering::Relaxed);
        hdr[HEADER_TOTAL_BODY_COUNT].store(0, Ordering::Relaxed);
        hdr[HEADER_ACTIVE_BODY_COUNT].store(0, Ordering::Relaxed);
        hdr[HEADER_TOTAL_COLLISION_EVENTS].store(0, Ordering::Relaxed);
        hdr[HEADER_LAST_STEP_US].store(0, Ordering::Relaxed);
    }

    pub fn stop(&mut self) {
        self.stop_flag.store(true, Ordering::Release);
        if let Some(handle) = self.join_handle.take() {
            let _ = handle.join();
        }
        if !self.env.is_null() {
            for r in self.refs.drain(..) {
                if !r.is_null() {
                    unsafe { sys::napi_delete_reference(self.env, r) };
                }
            }
        }
    }
}

impl Drop for BackgroundStepper {
    fn drop(&mut self) {
        self.stop();
    }
}

fn run_sim_loop<W: SteppableWorld>(
    core: Arc<Mutex<W>>,
    sab: SabSlices,
    stop_flag: Arc<AtomicBool>,
    target_hz: u32,
    step_limit: u32,
) {
    let hdr = sab.header();
    let ring_capacity = (hdr[HEADER_CMD_RING_CAPACITY].load(Ordering::Acquire).max(16)) as usize;
    let ring_mask = ring_capacity.saturating_sub(1);
    let mut cmd_scratch = vec![0_u32; ring_capacity * COMMAND_STRIDE];

    let fixed_dt = if target_hz > 0 {
        1.0_f32 / (target_hz as f32)
    } else {
        1.0_f32 / 60.0_f32
    };
    let step_period = if target_hz > 0 {
        Some(Duration::from_secs_f64(1.0 / (target_hz as f64)))
    } else {
        None
    };

    let mut next_deadline = Instant::now();
    let mut steps_done: u32 = 0;

    while !stop_flag.load(Ordering::Acquire) {
        if step_limit > 0 && steps_done >= step_limit {
            break;
        }

        if hdr[HEADER_WORKER_STATE].load(Ordering::Acquire) == WORKER_STATE_PAUSED {
            thread::sleep(Duration::from_millis(4));
            next_deadline = Instant::now();
            continue;
        }

        let step_start = Instant::now();

        {
            let Ok(mut world) = core.lock() else {
                break;
            };

            let tail = hdr[HEADER_CMD_READ_TAIL].load(Ordering::Relaxed);
            let committed = hdr[HEADER_CMD_COMMIT_HEAD].load(Ordering::Acquire);
            let available = committed.wrapping_sub(tail);
            let cmd_count = if available > 0 {
                let count = (available as usize).min(ring_capacity);
                let ring = sab.cmd_ring();
                for i in 0..count {
                    let src_slot = ((tail.wrapping_add(i as i32)) as usize) & ring_mask;
                    let src_base = src_slot * COMMAND_STRIDE;
                    let dst_base = i * COMMAND_STRIDE;
                    if src_base + COMMAND_STRIDE <= ring.len() {
                        cmd_scratch[dst_base..dst_base + COMMAND_STRIDE]
                            .copy_from_slice(&ring[src_base..src_base + COMMAND_STRIDE]);
                    }
                }
                hdr[HEADER_CMD_READ_TAIL].store(tail.wrapping_add(count as i32), Ordering::Release);
                count
            } else {
                0
            };

            let current_page = (hdr[HEADER_ACTIVE_PAGE].load(Ordering::Relaxed) & 1) as usize;
            let write_page = current_page ^ 1;
            let transforms_out = sab.transform_page_mut(write_page);
            let events_out = sab.event_page_mut(write_page);

            let event_count = world.step_with_slabs(
                fixed_dt,
                transforms_out,
                &cmd_scratch,
                cmd_count,
                events_out,
                true,
            );

            let elapsed_us = step_start.elapsed().as_micros().min(i32::MAX as u128) as i32;
            hdr[if write_page == 0 {
                HEADER_PAGE0_EVENT_COUNT
            } else {
                HEADER_PAGE1_EVENT_COUNT
            }]
            .store(event_count as i32, Ordering::Relaxed);
            hdr[HEADER_ACTIVE_BODY_COUNT]
                .store(world.active_body_count() as i32, Ordering::Relaxed);
            hdr[HEADER_TOTAL_BODY_COUNT].store(world.body_count() as i32, Ordering::Relaxed);
            hdr[HEADER_LAST_STEP_US].store(elapsed_us, Ordering::Relaxed);
            if event_count > 0 {
                hdr[HEADER_TOTAL_COLLISION_EVENTS]
                    .fetch_add(event_count as i32, Ordering::Relaxed);
            }
            hdr[HEADER_FRAME_SEQ].fetch_add(1, Ordering::Relaxed);
            // Release fence: publish newly written transform & event page atomically.
            hdr[HEADER_ACTIVE_PAGE].store(write_page as i32, Ordering::Release);
        }

        steps_done = steps_done.wrapping_add(1);

        if let Some(period) = step_period {
            next_deadline += period;
            let now = Instant::now();
            if next_deadline > now {
                let remaining = next_deadline - now;
                if remaining > Duration::from_millis(2) {
                    thread::sleep(remaining - Duration::from_millis(2));
                }
                while Instant::now() < next_deadline && !stop_flag.load(Ordering::Relaxed) {
                    std::hint::spin_loop();
                }
            } else if now.duration_since(next_deadline) > period * 4 {
                next_deadline = now;
            }
        }
    }

    hdr[HEADER_WORKER_STATE].store(WORKER_STATE_STOPPED, Ordering::Release);
}
