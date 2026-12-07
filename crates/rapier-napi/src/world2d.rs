use napi::{Env, Error, JsValue, Result, Status, Unknown};
use napi_derive::napi;
use rapier2d::prelude::*;

use crate::buffers::{
    COMMAND_STRIDE, EVENT_STRIDE, PinnedTypedSlab, SlotTable, TRANSFORM_2D_STRIDE,
    typed_array_as_mut_slice,
};

#[napi(object)]
#[derive(Debug, Clone)]
pub struct World2DConfig {
    pub gravity_x: Option<f64>,
    pub gravity_y: Option<f64>,
    pub max_bodies: Option<u32>,
    pub max_commands: Option<u32>,
    pub max_events: Option<u32>,
    pub timestep: Option<f64>,
}

#[napi(object)]
#[derive(Debug, Clone)]
pub struct RigidBody2DDesc {
    pub body_type: u32,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub angle: Option<f64>,
}

#[napi(object)]
#[derive(Debug, Clone)]
pub struct Collider2DDesc {
    pub shape_type: u32,
    pub arg0: f64,
    pub arg1: Option<f64>,
    pub parent_body: Option<u32>,
    pub friction: Option<f64>,
    pub restitution: Option<f64>,
    pub density: Option<f64>,
    pub is_sensor: Option<bool>,
}

#[napi]
pub struct RapierWorld2D {
    physics: PhysicsWorld,
    body_slots: SlotTable<RigidBodyHandle>,
    collider_slots: SlotTable<ColliderHandle>,
    transform_slab: PinnedTypedSlab<f32>,
    command_slab: PinnedTypedSlab<u32>,
    event_slab: PinnedTypedSlab<u32>,
    disposed: bool,
}

#[napi]
impl RapierWorld2D {
    #[napi(constructor)]
    pub fn new(env: Env, config: Option<World2DConfig>) -> Result<Self> {
        crate::ensure_rayon_pool();
        let cfg = config.unwrap_or(World2DConfig {
            gravity_x: None,
            gravity_y: None,
            max_bodies: None,
            max_commands: None,
            max_events: None,
            timestep: None,
        });
        let max_bodies = cfg.max_bodies.unwrap_or(4096).max(1) as usize;
        let max_commands = cfg.max_commands.unwrap_or(2048).max(1) as usize;
        let max_events = cfg.max_events.unwrap_or(4096).max(1) as usize;

        let mut physics = PhysicsWorld::default();
        physics.gravity = Vector::new(
            cfg.gravity_x.unwrap_or(0.0) as f32,
            cfg.gravity_y.unwrap_or(-9.81) as f32,
        );
        physics.integration_parameters.dt = cfg.timestep.unwrap_or(1.0 / 60.0) as f32;

        Ok(Self {
            physics,
            body_slots: SlotTable::with_capacity(max_bodies),
            collider_slots: SlotTable::with_capacity(max_bodies.saturating_mul(4)),
            transform_slab: PinnedTypedSlab::allocate(&env, max_bodies * TRANSFORM_2D_STRIDE)?,
            command_slab: PinnedTypedSlab::allocate(&env, max_commands * COMMAND_STRIDE)?,
            event_slab: PinnedTypedSlab::allocate(&env, max_events * EVENT_STRIDE)?,
            disposed: false,
        })
    }

    #[napi]
    pub fn get_transform_buffer(&self, env: Env) -> Result<Unknown<'_>> {
        self.ensure_alive()?;
        let raw = self.transform_slab.typed_array_value(&env)?;
        Ok(unsafe { Unknown::from_raw_unchecked(env.raw(), raw) })
    }

    #[napi]
    pub fn create_rigid_body(&mut self, desc: RigidBody2DDesc) -> Result<u32> {
        self.ensure_alive()?;
        let builder = match desc.body_type {
            0 => RigidBodyBuilder::fixed(),
            1 => RigidBodyBuilder::dynamic(),
            2 => RigidBodyBuilder::kinematic_position_based(),
            3 => RigidBodyBuilder::kinematic_velocity_based(),
            other => return Err(Error::new(Status::InvalidArg, format!("Invalid 2D bodyType {other}"))),
        }
        .translation(Vector::new(
            desc.x.unwrap_or(0.0) as f32,
            desc.y.unwrap_or(0.0) as f32,
        ))
        .rotation(desc.angle.unwrap_or(0.0) as f32);

        let handle = self.physics.bodies.insert(builder.build());
        let Some(slot) = self.body_slots.insert(handle) else {
            return Err(Error::new(Status::InvalidArg, "2D body capacity exceeded"));
        };
        if let Some(body) = self.physics.bodies.get_mut(handle) {
            body.user_data = slot as u128;
        }
        sync_transforms_2d(
            &self.physics,
            &self.body_slots,
            self.transform_slab.as_mut_slice(),
        );
        Ok(slot)
    }

    #[napi]
    pub fn create_collider(&mut self, desc: Collider2DDesc) -> Result<u32> {
        self.ensure_alive()?;
        let mut builder = match desc.shape_type {
            0 => ColliderBuilder::cuboid(
                desc.arg0 as f32,
                desc.arg1.unwrap_or(desc.arg0) as f32,
            ),
            1 => ColliderBuilder::ball(desc.arg0 as f32),
            2 => ColliderBuilder::capsule_y(
                desc.arg0 as f32,
                desc.arg1.unwrap_or(0.5) as f32,
            ),
            other => return Err(Error::new(Status::InvalidArg, format!("Invalid 2D shapeType {other}"))),
        };
        if let Some(f) = desc.friction {
            builder = builder.friction(f as f32);
        }
        if let Some(r) = desc.restitution {
            builder = builder.restitution(r as f32);
        }
        if let Some(d) = desc.density {
            builder = builder.density(d as f32);
        }
        if let Some(s) = desc.is_sensor {
            builder = builder.sensor(s);
        }

        let handle = if let Some(parent_slot) = desc.parent_body {
            let parent = self
                .body_slots
                .get(parent_slot)
                .ok_or_else(|| Error::new(Status::InvalidArg, "Invalid parentBody"))?;
            self.physics
                .colliders
                .insert_with_parent(builder.build(), parent, &mut self.physics.bodies)
        } else {
            self.physics.colliders.insert(builder.build())
        };
        let Some(slot) = self.collider_slots.insert(handle) else {
            return Err(Error::new(Status::InvalidArg, "2D collider capacity exceeded"));
        };
        Ok(slot)
    }

    #[napi]
    pub fn step(&mut self, dt: Option<f64>) -> Result<u32> {
        self.ensure_alive()?;
        if let Some(step_dt) = dt {
            self.physics.integration_parameters.dt = step_dt as f32;
        }
        self.physics.step();
        sync_transforms_2d(
            &self.physics,
            &self.body_slots,
            self.transform_slab.as_mut_slice(),
        );
        Ok(0)
    }

    #[napi]
    pub fn step_into(&mut self, env: Env, dt: f64, transforms_out: Unknown<'_>) -> Result<u32> {
        self.ensure_alive()?;
        self.physics.integration_parameters.dt = dt as f32;
        self.physics.step();
        let out = unsafe {
            typed_array_as_mut_slice::<f32>(env.raw(), transforms_out.raw(), "transformsOut")?
        };
        sync_transforms_2d(&self.physics, &self.body_slots, out);
        Ok(0)
    }

    #[napi]
    pub fn dispose(&mut self) {
        if !self.disposed {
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
                "RapierWorld2D has been disposed",
            ));
        }
        Ok(())
    }
}

fn sync_transforms_2d(
    physics: &PhysicsWorld,
    body_slots: &SlotTable<RigidBodyHandle>,
    out: &mut [f32],
) {
    for (slot, handle) in body_slots.iter() {
        let base = (slot as usize) * TRANSFORM_2D_STRIDE;
        if base + TRANSFORM_2D_STRIDE > out.len() {
            continue;
        }
        if let Some(body) = physics.bodies.get(handle) {
            let t = body.translation();
            let angle = body.rotation().angle();
            out[base] = t.x;
            out[base + 1] = t.y;
            out[base + 2] = angle;
            out[base + 3] = 0.0;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn world_2d_gravity_step() {
        let mut world = PhysicsWorld::default();
        let h = world
            .bodies
            .insert(RigidBodyBuilder::dynamic().translation(Vector::new(0.0, 5.0)));
        world.colliders.insert_with_parent(
            ColliderBuilder::ball(0.5).density(1.0),
            h,
            &mut world.bodies,
        );
        for _ in 0..5 {
            world.step();
        }
        assert!(world.bodies[h].translation().y < 5.0);
    }
}
