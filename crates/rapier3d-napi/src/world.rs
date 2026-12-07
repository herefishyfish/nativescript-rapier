use std::sync::{Arc, Mutex};

use napi::{Env, Error, JsValue, Result, Status, Unknown};
use napi_derive::napi;
use rapier3d::prelude::*;
use rapier_napi_common::buffers::{
    COMMAND_STRIDE, EVENT_COLLISION_STARTED, EVENT_COLLISION_STOPPED, EVENT_CONTACT_FORCE,
    EVENT_FLAG_REMOVED, EVENT_FLAG_SENSOR, EVENT_STRIDE, PinnedTypedSlab, SlotTable,
    TRANSFORM_3D_STRIDE, command_view_as_words, typed_array_as_mut_slice,
};
use rapier_napi_common::runtime::ensure_rayon_pool;
use rapier_napi_common::threaded::{BackgroundStepper, SteppableWorld};

use crate::commands::{apply_command_batch, safe_quat};

#[napi(object)]
#[derive(Debug, Clone)]
pub struct WorldConfig {
    pub gravity_x: Option<f64>,
    pub gravity_y: Option<f64>,
    pub gravity_z: Option<f64>,
    pub max_bodies: Option<u32>,
    pub max_commands: Option<u32>,
    pub max_events: Option<u32>,
    pub timestep: Option<f64>,
}

/// Rigid body motion type: `0 = Fixed`, `1 = Dynamic`, `2 = KinematicPositionBased`, `3 = KinematicVelocityBased`.
#[napi(object)]
#[derive(Debug, Clone)]
pub struct RigidBodyDesc {
    pub body_type: u32,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub z: Option<f64>,
    pub qx: Option<f64>,
    pub qy: Option<f64>,
    pub qz: Option<f64>,
    pub qw: Option<f64>,
    pub linear_damping: Option<f64>,
    pub angular_damping: Option<f64>,
    pub gravity_scale: Option<f64>,
    pub can_sleep: Option<bool>,
    pub ccd_enabled: Option<bool>,
}

/// Collider shape type: `0 = Cuboid(hx, hy, hz)`, `1 = Ball(radius)`, `2 = CapsuleY(halfHeight, radius)`,
/// `3 = Cylinder(halfHeight, radius)`, `4 = HalfSpace(nx, ny, nz)`.
#[napi(object)]
#[derive(Debug, Clone)]
pub struct ColliderDesc {
    pub shape_type: u32,
    pub arg0: f64,
    pub arg1: Option<f64>,
    pub arg2: Option<f64>,
    pub parent_body: Option<u32>,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub z: Option<f64>,
    pub friction: Option<f64>,
    pub restitution: Option<f64>,
    pub density: Option<f64>,
    pub is_sensor: Option<bool>,
    pub active_events: Option<u32>,
}

/// Joint type: `0 = Fixed`, `1 = Revolute`, `2 = Spherical`, `3 = Prismatic`, `4 = Spring`.
#[napi(object)]
#[derive(Debug, Clone)]
pub struct JointDesc {
    pub joint_type: u32,
    pub body_a: u32,
    pub body_b: u32,
    pub anchor_ax: Option<f64>,
    pub anchor_ay: Option<f64>,
    pub anchor_az: Option<f64>,
    pub anchor_bx: Option<f64>,
    pub anchor_by: Option<f64>,
    pub anchor_bz: Option<f64>,
    pub axis_x: Option<f64>,
    pub axis_y: Option<f64>,
    pub axis_z: Option<f64>,
    pub rest_length: Option<f64>,
    pub stiffness: Option<f64>,
    pub damping: Option<f64>,
    pub wake_up: Option<bool>,
}

#[napi(object)]
#[derive(Debug, Clone)]
pub struct RaycastHit {
    pub collider_slot: u32,
    pub body_slot: Option<u32>,
    pub toi: f64,
    pub point_x: f64,
    pub point_y: f64,
    pub point_z: f64,
    pub normal_x: f64,
    pub normal_y: f64,
    pub normal_z: f64,
}

struct EventWriter<'a> {
    out: &'a mut [u32],
    count: usize,
    capacity: usize,
}

impl<'a> EventWriter<'a> {
    fn new(out: &'a mut [u32]) -> Self {
        let capacity = out.len() / EVENT_STRIDE;
        Self {
            out,
            count: 0,
            capacity,
        }
    }

    #[inline]
    fn push(&mut self, event_type: u32, collider_a: u32, collider_b: u32, flags: u32) {
        if self.count >= self.capacity {
            return;
        }
        let base = self.count * EVENT_STRIDE;
        self.out[base] = event_type;
        self.out[base + 1] = collider_a;
        self.out[base + 2] = collider_b;
        self.out[base + 3] = flags;
        self.count += 1;
    }
}

struct SlabEventHandler<'a> {
    writer: Mutex<EventWriter<'a>>,
}

impl<'a> SlabEventHandler<'a> {
    fn new(out: &'a mut [u32]) -> Self {
        Self {
            writer: Mutex::new(EventWriter::new(out)),
        }
    }

    fn event_count(&self) -> u32 {
        self.writer
            .lock()
            .map(|guard| guard.count as u32)
            .unwrap_or(0)
    }
}

#[inline]
fn collider_slot_id(colliders: &ColliderSet, handle: ColliderHandle) -> u32 {
    colliders
        .get(handle)
        .map(|co| co.user_data as u32)
        .unwrap_or(u32::MAX)
}

#[inline]
fn encode_collision_flags(flags: CollisionEventFlags) -> u32 {
    let mut encoded = 0_u32;
    if flags.contains(CollisionEventFlags::SENSOR) {
        encoded |= EVENT_FLAG_SENSOR;
    }
    if flags.contains(CollisionEventFlags::REMOVED) {
        encoded |= EVENT_FLAG_REMOVED;
    }
    encoded
}

impl EventHandler for SlabEventHandler<'_> {
    fn handle_collision_event(
        &self,
        _bodies: &RigidBodySet,
        colliders: &ColliderSet,
        event: CollisionEvent,
        _contact_pair: Option<&ContactPair>,
    ) {
        let (event_type, h1, h2, flags) = match event {
            CollisionEvent::Started(h1, h2, flags) => {
                (EVENT_COLLISION_STARTED, h1, h2, encode_collision_flags(flags))
            }
            CollisionEvent::Stopped(h1, h2, flags) => {
                (EVENT_COLLISION_STOPPED, h1, h2, encode_collision_flags(flags))
            }
        };
        let slot_a = collider_slot_id(colliders, h1);
        let slot_b = collider_slot_id(colliders, h2);
        if let Ok(mut guard) = self.writer.lock() {
            guard.push(event_type, slot_a, slot_b, flags);
        }
    }

    fn handle_contact_force_event(
        &self,
        _dt: Real,
        _bodies: &RigidBodySet,
        colliders: &ColliderSet,
        contact_pair: &ContactPair,
        total_force_magnitude: Real,
    ) {
        let slot_a = collider_slot_id(colliders, contact_pair.collider1);
        let slot_b = collider_slot_id(colliders, contact_pair.collider2);
        if let Ok(mut guard) = self.writer.lock() {
            guard.push(
                EVENT_CONTACT_FORCE,
                slot_a,
                slot_b,
                total_force_magnitude.to_bits(),
            );
        }
    }

    fn handle_soft_body_tear_event(
        &self,
        _soft_bodies: &SoftBodySet,
        _event: &SoftBodyTearEvent,
    ) {
    }
}

pub struct CoreWorld3D {
    pub physics: PhysicsWorld,
    pub body_slots: SlotTable<RigidBodyHandle>,
    pub collider_slots: SlotTable<ColliderHandle>,
    pub joint_slots: SlotTable<ImpulseJointHandle>,
}

impl CoreWorld3D {
    pub fn new(gravity: Vector, max_bodies: usize, timestep: f32) -> Self {
        let mut physics = PhysicsWorld::default();
        physics.gravity = gravity;
        physics.integration_parameters.dt = timestep;
        Self {
            physics,
            body_slots: SlotTable::with_capacity(max_bodies),
            collider_slots: SlotTable::with_capacity(max_bodies.saturating_mul(4).max(64)),
            joint_slots: SlotTable::with_capacity(max_bodies.saturating_mul(2).max(64)),
        }
    }

    pub fn create_rigid_body(&mut self, desc: &RigidBodyDesc) -> std::result::Result<u32, String> {
        let mut builder = match desc.body_type {
            0 => RigidBodyBuilder::fixed(),
            1 => RigidBodyBuilder::dynamic(),
            2 => RigidBodyBuilder::kinematic_position_based(),
            3 => RigidBodyBuilder::kinematic_velocity_based(),
            other => return Err(format!("Unsupported bodyType: {other}")),
        };

        let tx = desc.x.unwrap_or(0.0) as f32;
        let ty = desc.y.unwrap_or(0.0) as f32;
        let tz = desc.z.unwrap_or(0.0) as f32;
        let qx = desc.qx.unwrap_or(0.0) as f32;
        let qy = desc.qy.unwrap_or(0.0) as f32;
        let qz = desc.qz.unwrap_or(0.0) as f32;
        let qw = desc.qw.unwrap_or(1.0) as f32;
        let rot = safe_quat(qx, qy, qz, qw);
        builder = builder.pose(Pose::from_parts(Vector::new(tx, ty, tz), rot));

        if let Some(d) = desc.linear_damping {
            builder = builder.linear_damping(d as f32);
        }
        if let Some(d) = desc.angular_damping {
            builder = builder.angular_damping(d as f32);
        }
        if let Some(g) = desc.gravity_scale {
            builder = builder.gravity_scale(g as f32);
        }
        if let Some(can_sleep) = desc.can_sleep {
            builder = builder.can_sleep(can_sleep);
        }
        if let Some(ccd) = desc.ccd_enabled {
            builder = builder.ccd_enabled(ccd);
        }

        let handle = self.physics.bodies.insert(builder.build());
        let Some(slot) = self.body_slots.insert(handle) else {
            self.physics.bodies.remove(
                handle,
                &mut self.physics.islands,
                &mut self.physics.colliders,
                &mut self.physics.impulse_joints,
                &mut self.physics.multibody_joints,
                &mut self.physics.soft_bodies,
                true,
            );
            return Err(format!(
                "Rigid body slab capacity ({}) exceeded",
                self.body_slots.capacity()
            ));
        };

        if let Some(body) = self.physics.bodies.get_mut(handle) {
            body.user_data = slot as u128;
        }
        Ok(slot)
    }

    pub fn remove_rigid_body(&mut self, slot: u32) -> bool {
        let Some(handle) = self.body_slots.remove(slot) else {
            return false;
        };
        if let Some(body) = self.physics.bodies.get(handle) {
            let attached: Vec<ColliderHandle> = body.colliders().to_vec();
            for co_handle in attached {
                if let Some(co) = self.physics.colliders.get(co_handle) {
                    let _ = self.collider_slots.remove(co.user_data as u32);
                }
            }
        }
        self.physics.bodies.remove(
            handle,
            &mut self.physics.islands,
            &mut self.physics.colliders,
            &mut self.physics.impulse_joints,
            &mut self.physics.multibody_joints,
            &mut self.physics.soft_bodies,
            true,
        );
        true
    }

    pub fn create_collider(&mut self, desc: &ColliderDesc) -> std::result::Result<u32, String> {
        let mut builder = match desc.shape_type {
            0 => ColliderBuilder::cuboid(
                desc.arg0 as f32,
                desc.arg1.unwrap_or(desc.arg0) as f32,
                desc.arg2.unwrap_or(desc.arg0) as f32,
            ),
            1 => ColliderBuilder::ball(desc.arg0 as f32),
            2 => ColliderBuilder::capsule_y(
                desc.arg0 as f32,
                desc.arg1.unwrap_or(0.5) as f32,
            ),
            3 => ColliderBuilder::cylinder(
                desc.arg0 as f32,
                desc.arg1.unwrap_or(0.5) as f32,
            ),
            4 => {
                let normal = Vector::new(
                    desc.arg0 as f32,
                    desc.arg1.unwrap_or(1.0) as f32,
                    desc.arg2.unwrap_or(0.0) as f32,
                )
                .normalize_or(Vector::Y);
                ColliderBuilder::new(SharedShape::halfspace(normal))
            }
            other => return Err(format!("Unsupported shapeType: {other}")),
        };

        if desc.x.is_some() || desc.y.is_some() || desc.z.is_some() {
            builder = builder.translation(Vector::new(
                desc.x.unwrap_or(0.0) as f32,
                desc.y.unwrap_or(0.0) as f32,
                desc.z.unwrap_or(0.0) as f32,
            ));
        }
        if let Some(f) = desc.friction {
            builder = builder.friction(f as f32);
        }
        if let Some(r) = desc.restitution {
            builder = builder.restitution(r as f32);
        }
        if let Some(d) = desc.density {
            builder = builder.density(d as f32);
        }
        if let Some(sensor) = desc.is_sensor {
            builder = builder.sensor(sensor);
        }
        let active_bits = desc.active_events.unwrap_or(ActiveEvents::COLLISION_EVENTS.bits());
        builder = builder.active_events(ActiveEvents::from_bits_truncate(active_bits));

        let collider = builder.build();
        let handle = if let Some(parent_slot) = desc.parent_body {
            let parent_handle = self
                .body_slots
                .get(parent_slot)
                .ok_or_else(|| format!("Invalid parentBody slot {parent_slot}"))?;
            self.physics
                .colliders
                .insert_with_parent(collider, parent_handle, &mut self.physics.bodies)
        } else {
            self.physics.colliders.insert(collider)
        };

        let Some(slot) = self.collider_slots.insert(handle) else {
            self.physics.colliders.remove(
                handle,
                &mut self.physics.islands,
                &mut self.physics.bodies,
                &mut self.physics.soft_bodies,
                true,
            );
            return Err("Collider slot capacity exceeded".to_owned());
        };
        if let Some(co) = self.physics.colliders.get_mut(handle) {
            co.user_data = slot as u128;
        }
        Ok(slot)
    }

    pub fn remove_collider(&mut self, slot: u32) -> bool {
        let Some(handle) = self.collider_slots.remove(slot) else {
            return false;
        };
        self.physics
            .colliders
            .remove(
                handle,
                &mut self.physics.islands,
                &mut self.physics.bodies,
                &mut self.physics.soft_bodies,
                true,
            )
            .is_some()
    }

    pub fn create_joint(&mut self, desc: &JointDesc) -> std::result::Result<u32, String> {
        let body_a = self
            .body_slots
            .get(desc.body_a)
            .ok_or_else(|| format!("Invalid bodyA slot {}", desc.body_a))?;
        let body_b = self
            .body_slots
            .get(desc.body_b)
            .ok_or_else(|| format!("Invalid bodyB slot {}", desc.body_b))?;

        let anchor_a = Vector::new(
            desc.anchor_ax.unwrap_or(0.0) as f32,
            desc.anchor_ay.unwrap_or(0.0) as f32,
            desc.anchor_az.unwrap_or(0.0) as f32,
        );
        let anchor_b = Vector::new(
            desc.anchor_bx.unwrap_or(0.0) as f32,
            desc.anchor_by.unwrap_or(0.0) as f32,
            desc.anchor_bz.unwrap_or(0.0) as f32,
        );
        let axis = Vector::new(
            desc.axis_x.unwrap_or(0.0) as f32,
            desc.axis_y.unwrap_or(1.0) as f32,
            desc.axis_z.unwrap_or(0.0) as f32,
        )
        .normalize_or(Vector::Y);

        let generic: GenericJoint = match desc.joint_type {
            0 => FixedJointBuilder::new()
                .local_anchor1(anchor_a)
                .local_anchor2(anchor_b)
                .build()
                .into(),
            1 => RevoluteJointBuilder::new(axis)
                .local_anchor1(anchor_a)
                .local_anchor2(anchor_b)
                .build()
                .into(),
            2 => SphericalJointBuilder::new()
                .local_anchor1(anchor_a)
                .local_anchor2(anchor_b)
                .build()
                .into(),
            3 => PrismaticJointBuilder::new(axis)
                .local_anchor1(anchor_a)
                .local_anchor2(anchor_b)
                .build()
                .into(),
            4 => SpringJointBuilder::new(
                desc.rest_length.unwrap_or(1.0) as f32,
                desc.stiffness.unwrap_or(100.0) as f32,
                desc.damping.unwrap_or(5.0) as f32,
            )
            .local_anchor1(anchor_a)
            .local_anchor2(anchor_b)
            .build()
            .into(),
            other => return Err(format!("Unsupported jointType: {other}")),
        };

        let wake = desc.wake_up.unwrap_or(true);
        let handle = self
            .physics
            .impulse_joints
            .insert(body_a, body_b, generic, wake);

        let Some(slot) = self.joint_slots.insert(handle) else {
            self.physics.impulse_joints.remove(handle, wake);
            return Err("Joint slot capacity exceeded".to_owned());
        };
        Ok(slot)
    }

    pub fn remove_joint(&mut self, slot: u32) -> bool {
        let Some(handle) = self.joint_slots.remove(slot) else {
            return false;
        };
        self.physics.impulse_joints.remove(handle, true).is_some()
    }

    pub fn write_single_body_transform(&self, slot: u32, transforms_out: &mut [f32]) {
        let Some(handle) = self.body_slots.get(slot) else {
            return;
        };
        let Some(body) = self.physics.bodies.get(handle) else {
            return;
        };
        let base = (slot as usize) * TRANSFORM_3D_STRIDE;
        if base + TRANSFORM_3D_STRIDE > transforms_out.len() {
            return;
        }
        write_pose_to_slab(body, &mut transforms_out[base..base + TRANSFORM_3D_STRIDE]);
    }

    pub fn cast_ray(
        &self,
        origin: Vector,
        dir: Vector,
        max_toi: f32,
        solid: bool,
    ) -> Option<RaycastHit> {
        let query = self.physics.broad_phase.as_query_pipeline(
            self.physics.narrow_phase.query_dispatcher(),
            &self.physics.bodies,
            &self.physics.colliders,
            QueryFilter::default(),
        );
        let ray = Ray::new(origin, dir.normalize_or(Vector::NEG_Z));
        let (collider_handle, hit) = query.cast_ray_and_get_normal(&ray, max_toi, solid)?;
        let collider = self.physics.colliders.get(collider_handle)?;
        let collider_slot = collider.user_data as u32;
        let body_slot = collider
            .parent()
            .and_then(|parent| self.physics.bodies.get(parent))
            .map(|body| body.user_data as u32);
        let point = ray.point_at(hit.time_of_impact);
        Some(RaycastHit {
            collider_slot,
            body_slot,
            toi: hit.time_of_impact as f64,
            point_x: point.x as f64,
            point_y: point.y as f64,
            point_z: point.z as f64,
            normal_x: hit.normal.x as f64,
            normal_y: hit.normal.y as f64,
            normal_z: hit.normal.z as f64,
        })
    }
}

impl SteppableWorld for CoreWorld3D {
    fn step_with_slabs(
        &mut self,
        dt: f32,
        transforms_out: &mut [f32],
        commands_in: &[u32],
        command_count: usize,
        events_out: &mut [u32],
        sync_all: bool,
    ) -> u32 {
        if dt > 0.0 {
            self.physics.integration_parameters.dt = dt;
        }

        if command_count > 0 && !commands_in.is_empty() {
            apply_command_batch(&mut self.physics, &self.body_slots, commands_in, command_count);
        }

        let handler = SlabEventHandler::new(events_out);
        self.physics.step_with_events(&(), &handler);

        if sync_all {
            self.sync_all_transforms(transforms_out);
        } else {
            for handle in self.physics.islands.active_bodies() {
                if let Some(body) = self.physics.bodies.get(handle) {
                    let slot = body.user_data as usize;
                    let base = slot * TRANSFORM_3D_STRIDE;
                    if base + TRANSFORM_3D_STRIDE <= transforms_out.len() {
                        write_pose_to_slab(
                            body,
                            &mut transforms_out[base..base + TRANSFORM_3D_STRIDE],
                        );
                    }
                }
            }
        }

        handler.event_count()
    }

    fn sync_all_transforms(&self, transforms_out: &mut [f32]) {
        for (slot, handle) in self.body_slots.iter() {
            let base = (slot as usize) * TRANSFORM_3D_STRIDE;
            if base + TRANSFORM_3D_STRIDE > transforms_out.len() {
                continue;
            }
            if let Some(body) = self.physics.bodies.get(handle) {
                write_pose_to_slab(body, &mut transforms_out[base..base + TRANSFORM_3D_STRIDE]);
            }
        }
    }

    fn active_body_count(&self) -> u32 {
        self.physics.islands.active_bodies().count() as u32
    }

    fn body_count(&self) -> u32 {
        self.body_slots.len() as u32
    }

    fn clear_world(&mut self) {
        let gravity = self.physics.gravity;
        let dt = self.physics.integration_parameters.dt;
        self.physics = PhysicsWorld::default();
        self.physics.gravity = gravity;
        self.physics.integration_parameters.dt = dt;
        self.body_slots.clear();
        self.collider_slots.clear();
        self.joint_slots.clear();
    }
}

#[inline]
fn write_pose_to_slab(body: &RigidBody, dst: &mut [f32]) {
    let t = body.translation();
    let r = body.rotation();
    dst[0] = t.x;
    dst[1] = t.y;
    dst[2] = t.z;
    dst[3] = r.x;
    dst[4] = r.y;
    dst[5] = r.z;
    dst[6] = r.w;
}

#[napi]
pub struct RapierWorld {
    core: Arc<Mutex<CoreWorld3D>>,
    bg_stepper: Option<BackgroundStepper>,
    transform_slab: PinnedTypedSlab<f32>,
    command_slab: PinnedTypedSlab<u32>,
    event_slab: PinnedTypedSlab<u32>,
    max_bodies: u32,
    max_commands: u32,
    max_events: u32,
    disposed: bool,
}

#[napi]
impl RapierWorld {
    #[napi(constructor)]
    pub fn new(env: Env, config: Option<WorldConfig>) -> Result<Self> {
        ensure_rayon_pool();
        let cfg = config.unwrap_or(WorldConfig {
            gravity_x: None,
            gravity_y: None,
            gravity_z: None,
            max_bodies: None,
            max_commands: None,
            max_events: None,
            timestep: None,
        });

        let max_bodies = cfg.max_bodies.unwrap_or(4096).max(1);
        let max_commands = cfg.max_commands.unwrap_or(2048).max(1);
        let max_events = cfg.max_events.unwrap_or(4096).max(1);
        let timestep = cfg.timestep.unwrap_or(1.0 / 60.0) as f32;
        let gravity = Vector::new(
            cfg.gravity_x.unwrap_or(0.0) as f32,
            cfg.gravity_y.unwrap_or(-9.81) as f32,
            cfg.gravity_z.unwrap_or(0.0) as f32,
        );

        let transform_slab =
            PinnedTypedSlab::allocate(&env, (max_bodies as usize) * TRANSFORM_3D_STRIDE)?;
        let command_slab = PinnedTypedSlab::allocate(&env, (max_commands as usize) * COMMAND_STRIDE)?;
        let event_slab = PinnedTypedSlab::allocate(&env, (max_events as usize) * EVENT_STRIDE)?;

        Ok(Self {
            core: Arc::new(Mutex::new(CoreWorld3D::new(
                gravity,
                max_bodies as usize,
                timestep,
            ))),
            bg_stepper: None,
            transform_slab,
            command_slab,
            event_slab,
            max_bodies,
            max_commands,
            max_events,
            disposed: false,
        })
    }

    #[napi(getter)]
    pub fn max_bodies(&self) -> u32 {
        self.max_bodies
    }

    #[napi(getter)]
    pub fn max_commands(&self) -> u32 {
        self.max_commands
    }

    #[napi(getter)]
    pub fn max_events(&self) -> u32 {
        self.max_events
    }

    #[napi]
    pub fn get_transform_buffer(&self, env: Env) -> Result<Unknown<'_>> {
        self.ensure_alive()?;
        let raw = self.transform_slab.typed_array_value(&env)?;
        Ok(unsafe { Unknown::from_raw_unchecked(env.raw(), raw) })
    }

    #[napi]
    pub fn get_command_buffer(&self, env: Env) -> Result<Unknown<'_>> {
        self.ensure_alive()?;
        let raw = self.command_slab.array_buffer_value(&env)?;
        Ok(unsafe { Unknown::from_raw_unchecked(env.raw(), raw) })
    }

    #[napi]
    pub fn get_event_buffer(&self, env: Env) -> Result<Unknown<'_>> {
        self.ensure_alive()?;
        let raw = self.event_slab.typed_array_value(&env)?;
        Ok(unsafe { Unknown::from_raw_unchecked(env.raw(), raw) })
    }

    #[napi]
    pub fn create_rigid_body(&mut self, desc: RigidBodyDesc) -> Result<u32> {
        self.ensure_alive()?;
        let mut core = lock_core_mutex(&self.core)?;
        let slot = core
            .create_rigid_body(&desc)
            .map_err(|msg| Error::new(Status::InvalidArg, msg))?;
        core.write_single_body_transform(slot, self.transform_slab.as_mut_slice());
        if let Some(bg) = self.bg_stepper.as_ref() {
            bg.publish_snapshot_locked(&*core);
        }
        Ok(slot)
    }

    #[napi]
    pub fn remove_rigid_body(&mut self, body_slot: u32) -> Result<bool> {
        self.ensure_alive()?;
        let mut core = lock_core_mutex(&self.core)?;
        let removed = core.remove_rigid_body(body_slot);
        if removed {
            if let Some(bg) = self.bg_stepper.as_ref() {
                bg.publish_snapshot_locked(&*core);
            }
        }
        Ok(removed)
    }

    #[napi]
    pub fn create_collider(&mut self, desc: ColliderDesc) -> Result<u32> {
        self.ensure_alive()?;
        lock_core_mutex(&self.core)?
            .create_collider(&desc)
            .map_err(|msg| Error::new(Status::InvalidArg, msg))
    }

    #[napi]
    pub fn remove_collider(&mut self, collider_slot: u32) -> Result<bool> {
        self.ensure_alive()?;
        Ok(lock_core_mutex(&self.core)?.remove_collider(collider_slot))
    }

    #[napi]
    pub fn create_joint(&mut self, desc: JointDesc) -> Result<u32> {
        self.ensure_alive()?;
        lock_core_mutex(&self.core)?
            .create_joint(&desc)
            .map_err(|msg| Error::new(Status::InvalidArg, msg))
    }

    #[napi]
    pub fn remove_joint(&mut self, joint_slot: u32) -> Result<bool> {
        self.ensure_alive()?;
        Ok(lock_core_mutex(&self.core)?.remove_joint(joint_slot))
    }

    #[napi]
    pub fn step(&mut self, dt: Option<f64>, command_count: Option<u32>) -> Result<u32> {
        self.ensure_alive()?;
        let mut core = lock_core_mutex(&self.core)?;
        let dt_f32 = dt.unwrap_or(core.physics.integration_parameters.dt as f64) as f32;
        let cmd_count = command_count.unwrap_or(0) as usize;
        let transforms = self.transform_slab.as_mut_slice();
        let commands = self.command_slab.as_slice();
        let events = self.event_slab.as_mut_slice();
        Ok(core.step_with_slabs(dt_f32, transforms, commands, cmd_count, events, false))
    }

    #[napi]
    pub fn step_into(
        &mut self,
        env: Env,
        dt: f64,
        transforms_out: Unknown<'_>,
        commands_in: Unknown<'_>,
        command_count: u32,
        events_out: Unknown<'_>,
    ) -> Result<u32> {
        self.ensure_alive()?;
        let raw_env = env.raw();
        let transforms_slice = unsafe {
            typed_array_as_mut_slice::<f32>(raw_env, transforms_out.raw(), "transformsOut")?
        };
        let commands_slice =
            unsafe { command_view_as_words(raw_env, commands_in.raw(), "commandsIn")? };
        let events_slice =
            unsafe { typed_array_as_mut_slice::<u32>(raw_env, events_out.raw(), "eventsOut")? };

        let mut core = lock_core_mutex(&self.core)?;
        Ok(core.step_with_slabs(
            dt as f32,
            transforms_slice,
            commands_slice,
            command_count as usize,
            events_slice,
            true,
        ))
    }

    #[napi]
    #[allow(clippy::too_many_arguments)]
    pub fn start_background_loop(
        &mut self,
        env: Env,
        header: Unknown<'_>,
        transform_page0: Unknown<'_>,
        transform_page1: Unknown<'_>,
        event_page0: Unknown<'_>,
        event_page1: Unknown<'_>,
        cmd_ring_u32: Unknown<'_>,
        target_hz: u32,
        max_steps: Option<u32>,
    ) -> Result<()> {
        self.ensure_alive()?;
        if let Some(mut existing) = self.bg_stepper.take() {
            existing.stop();
        }
        let stepper = BackgroundStepper::start(
            &env,
            Arc::clone(&self.core),
            header.raw(),
            transform_page0.raw(),
            transform_page1.raw(),
            event_page0.raw(),
            event_page1.raw(),
            cmd_ring_u32.raw(),
            target_hz,
            max_steps,
        )?;
        self.bg_stepper = Some(stepper);
        Ok(())
    }

    #[napi]
    pub fn stop_background_loop(&mut self) {
        if let Some(mut stepper) = self.bg_stepper.take() {
            stepper.stop();
        }
    }

    #[napi]
    pub fn sync_transforms_into(&self, env: Env, transforms_out: Unknown<'_>) -> Result<()> {
        self.ensure_alive()?;
        let transforms_slice = unsafe {
            typed_array_as_mut_slice::<f32>(env.raw(), transforms_out.raw(), "transformsOut")?
        };
        lock_core_mutex(&self.core)?.sync_all_transforms(transforms_slice);
        Ok(())
    }

    #[napi]
    #[allow(clippy::too_many_arguments)]
    pub fn cast_ray(
        &self,
        origin_x: f64,
        origin_y: f64,
        origin_z: f64,
        dir_x: f64,
        dir_y: f64,
        dir_z: f64,
        max_toi: f64,
        solid: Option<bool>,
    ) -> Result<Option<RaycastHit>> {
        self.ensure_alive()?;
        Ok(lock_core_mutex(&self.core)?.cast_ray(
            Vector::new(origin_x as f32, origin_y as f32, origin_z as f32),
            Vector::new(dir_x as f32, dir_y as f32, dir_z as f32),
            max_toi as f32,
            solid.unwrap_or(true),
        ))
    }

    #[napi]
    pub fn set_gravity(&mut self, x: f64, y: f64, z: f64) -> Result<()> {
        self.ensure_alive()?;
        lock_core_mutex(&self.core)?.physics.gravity = Vector::new(x as f32, y as f32, z as f32);
        Ok(())
    }

    #[napi]
    pub fn active_body_count(&self) -> Result<u32> {
        self.ensure_alive()?;
        Ok(lock_core_mutex(&self.core)?.active_body_count())
    }

    #[napi]
    pub fn body_count(&self) -> Result<u32> {
        self.ensure_alive()?;
        Ok(lock_core_mutex(&self.core)?.body_count())
    }

    #[napi]
    pub fn collider_count(&self) -> Result<u32> {
        self.ensure_alive()?;
        Ok(lock_core_mutex(&self.core)?.collider_slots.len() as u32)
    }

    #[napi]
    pub fn joint_count(&self) -> Result<u32> {
        self.ensure_alive()?;
        Ok(lock_core_mutex(&self.core)?.joint_slots.len() as u32)
    }

    #[napi]
    pub fn clear(&mut self) -> Result<()> {
        self.ensure_alive()?;
        let mut core = lock_core_mutex(&self.core)?;
        if let Some(bg) = self.bg_stepper.as_ref() {
            bg.reset_locked(&mut *core);
        } else {
            core.clear_world();
        }
        self.transform_slab.as_mut_slice().fill(0.0);
        self.event_slab.as_mut_slice().fill(0);
        Ok(())
    }

    #[napi]
    pub fn dispose(&mut self) {
        if !self.disposed {
            self.stop_background_loop();
            if let Ok(mut core) = self.core.lock() {
                core.clear_world();
            }
            self.transform_slab.dispose();
            self.command_slab.dispose();
            self.event_slab.dispose();
            self.disposed = true;
        }
    }

    fn ensure_alive(&self) -> Result<()> {
        if self.disposed {
            return Err(Error::new(
                Status::GenericFailure,
                "RapierWorld has been disposed",
            ));
        }
        Ok(())
    }
}

fn lock_core_mutex(core: &Mutex<CoreWorld3D>) -> Result<std::sync::MutexGuard<'_, CoreWorld3D>> {
    core.lock()
        .map_err(|_| Error::new(Status::GenericFailure, "Physics world mutex poisoned"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use rapier_napi_common::commands::CommandType;

    #[test]
    fn falling_sphere_collides_with_ground_and_emits_slab_event() {
        let mut world = CoreWorld3D::new(Vector::new(0.0, -9.81, 0.0), 16, 1.0 / 60.0);

        let ground = world
            .create_rigid_body(&RigidBodyDesc {
                body_type: 0,
                x: Some(0.0),
                y: Some(-0.5),
                z: Some(0.0),
                qx: None,
                qy: None,
                qz: None,
                qw: None,
                linear_damping: None,
                angular_damping: None,
                gravity_scale: None,
                can_sleep: None,
                ccd_enabled: None,
            })
            .unwrap();
        let ground_col = world
            .create_collider(&ColliderDesc {
                shape_type: 0,
                arg0: 20.0,
                arg1: Some(0.5),
                arg2: Some(20.0),
                parent_body: Some(ground),
                x: None,
                y: None,
                z: None,
                friction: Some(0.6),
                restitution: Some(0.2),
                density: None,
                is_sensor: None,
                active_events: Some(ActiveEvents::COLLISION_EVENTS.bits()),
            })
            .unwrap();

        let ball = world
            .create_rigid_body(&RigidBodyDesc {
                body_type: 1,
                x: Some(0.0),
                y: Some(2.0),
                z: Some(0.0),
                qx: None,
                qy: None,
                qz: None,
                qw: None,
                linear_damping: None,
                angular_damping: None,
                gravity_scale: None,
                can_sleep: Some(false),
                ccd_enabled: None,
            })
            .unwrap();
        let ball_col = world
            .create_collider(&ColliderDesc {
                shape_type: 1,
                arg0: 0.5,
                arg1: None,
                arg2: None,
                parent_body: Some(ball),
                x: None,
                y: None,
                z: None,
                friction: Some(0.5),
                restitution: Some(0.3),
                density: Some(1.0),
                is_sensor: None,
                active_events: Some(ActiveEvents::COLLISION_EVENTS.bits()),
            })
            .unwrap();

        let mut transforms = vec![0.0_f32; 16 * TRANSFORM_3D_STRIDE];
        let mut events = vec![0_u32; 32 * EVENT_STRIDE];
        let mut saw_collision = false;

        for _ in 0..90 {
            let count =
                world.step_with_slabs(1.0 / 60.0, &mut transforms, &[], 0, &mut events, false);
            for e in 0..(count as usize) {
                let base = e * EVENT_STRIDE;
                if events[base] == EVENT_COLLISION_STARTED {
                    let a = events[base + 1];
                    let b = events[base + 2];
                    if (a == ground_col && b == ball_col) || (a == ball_col && b == ground_col) {
                        saw_collision = true;
                    }
                }
            }
        }

        let ball_y = transforms[(ball as usize) * TRANSFORM_3D_STRIDE + 1];
        assert!(saw_collision, "expected collision start event in event slab");
        assert!(
            (0.4..=0.8).contains(&ball_y),
            "expected ball resting near y=0.5, got y={ball_y}"
        );
    }

    #[test]
    fn raycast_and_joint_smoke_test() {
        let mut world = CoreWorld3D::new(Vector::new(0.0, -9.81, 0.0), 16, 1.0 / 60.0);
        let anchor = world
            .create_rigid_body(&RigidBodyDesc {
                body_type: 0,
                x: Some(0.0),
                y: Some(5.0),
                z: Some(0.0),
                qx: None,
                qy: None,
                qz: None,
                qw: None,
                linear_damping: None,
                angular_damping: None,
                gravity_scale: None,
                can_sleep: None,
                ccd_enabled: None,
            })
            .unwrap();
        let bob = world
            .create_rigid_body(&RigidBodyDesc {
                body_type: 1,
                x: Some(0.0),
                y: Some(3.0),
                z: Some(0.0),
                qx: None,
                qy: None,
                qz: None,
                qw: None,
                linear_damping: None,
                angular_damping: None,
                gravity_scale: None,
                can_sleep: None,
                ccd_enabled: None,
            })
            .unwrap();
        let bob_col = world
            .create_collider(&ColliderDesc {
                shape_type: 1,
                arg0: 0.5,
                arg1: None,
                arg2: None,
                parent_body: Some(bob),
                x: None,
                y: None,
                z: None,
                friction: None,
                restitution: None,
                density: Some(1.0),
                is_sensor: None,
                active_events: None,
            })
            .unwrap();
        let joint = world
            .create_joint(&JointDesc {
                joint_type: 2,
                body_a: anchor,
                body_b: bob,
                anchor_ax: Some(0.0),
                anchor_ay: Some(-1.0),
                anchor_az: Some(0.0),
                anchor_bx: Some(0.0),
                anchor_by: Some(1.0),
                anchor_bz: Some(0.0),
                axis_x: None,
                axis_y: None,
                axis_z: None,
                rest_length: None,
                stiffness: None,
                damping: None,
                wake_up: Some(true),
            })
            .unwrap();

        let mut transforms = vec![0.0_f32; 16 * TRANSFORM_3D_STRIDE];
        let mut events = vec![0_u32; 16 * EVENT_STRIDE];
        let cmd = [
            CommandType::ApplyImpulse as u32,
            bob,
            2.0_f32.to_bits(),
            0.0_f32.to_bits(),
            0.0_f32.to_bits(),
            1.0_f32.to_bits(),
        ];
        world.step_with_slabs(1.0 / 60.0, &mut transforms, &cmd, 1, &mut events, true);

        let hit = world
            .cast_ray(
                Vector::new(0.0, 10.0, 0.0),
                Vector::new(0.0, -1.0, 0.0),
                20.0,
                true,
            )
            .expect("ray should hit suspended sphere");
        assert_eq!(hit.collider_slot, bob_col);
        assert_eq!(hit.body_slot, Some(bob));
        assert!(world.remove_joint(joint));
    }
}
