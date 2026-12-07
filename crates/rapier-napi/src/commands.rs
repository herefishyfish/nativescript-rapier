use rapier3d::prelude::*;

use crate::buffers::{COMMAND_STRIDE, SlotTable};

#[repr(u32)]
#[derive(Debug, Copy, Clone, PartialEq, Eq)]
pub enum CommandType {
    AddForce = 1,
    AddTorque = 2,
    ApplyImpulse = 3,
    ApplyTorqueImpulse = 4,
    SetLinvel = 5,
    SetAngvel = 6,
    SetNextKinematicTranslation = 7,
    SetNextKinematicRotation = 8,
    SetTranslation = 9,
    SetRotation = 10,
    ResetForces = 11,
    WakeUp = 12,
    Sleep = 13,
    RadialImpulse = 14,
}

impl CommandType {
    #[inline]
    pub fn from_u32(value: u32) -> Option<Self> {
        match value {
            1 => Some(Self::AddForce),
            2 => Some(Self::AddTorque),
            3 => Some(Self::ApplyImpulse),
            4 => Some(Self::ApplyTorqueImpulse),
            5 => Some(Self::SetLinvel),
            6 => Some(Self::SetAngvel),
            7 => Some(Self::SetNextKinematicTranslation),
            8 => Some(Self::SetNextKinematicRotation),
            9 => Some(Self::SetTranslation),
            10 => Some(Self::SetRotation),
            11 => Some(Self::ResetForces),
            12 => Some(Self::WakeUp),
            13 => Some(Self::Sleep),
            14 => Some(Self::RadialImpulse),
            _ => None,
        }
    }
}

/// Applies a packed batch of commands `[cmd_type, body_slot, arg0, arg1, arg2, arg3]`
/// where words 0..1 are `u32` and words 2..5 are IEEE-754 `f32` bit patterns.
pub fn apply_command_batch(
    world: &mut PhysicsWorld,
    body_slots: &SlotTable<RigidBodyHandle>,
    words: &[u32],
    command_count: usize,
) {
    let available_cmds = words.len() / COMMAND_STRIDE;
    let count = command_count.min(available_cmds);

    for i in 0..count {
        let base = i * COMMAND_STRIDE;
        let Some(cmd) = CommandType::from_u32(words[base]) else {
            continue;
        };
        let slot_or_param = words[base + 1];
        let a0 = f32::from_bits(words[base + 2]);
        let a1 = f32::from_bits(words[base + 3]);
        let a2 = f32::from_bits(words[base + 4]);
        let a3 = f32::from_bits(words[base + 5]);

        if cmd == CommandType::RadialImpulse {
            let radius = f32::from_bits(slot_or_param).max(0.001);
            let origin = Vector::new(a0, a1, a2);
            let strength = a3;
            apply_radial_impulse(world, origin, radius, strength);
            continue;
        }

        let Some(handle) = body_slots.get(slot_or_param) else {
            continue;
        };
        let Some(body) = world.bodies.get_mut(handle) else {
            continue;
        };

        match cmd {
            CommandType::AddForce => {
                body.add_force(Vector::new(a0, a1, a2), a3 != 0.0);
            }
            CommandType::AddTorque => {
                body.add_torque(Vector::new(a0, a1, a2), a3 != 0.0);
            }
            CommandType::ApplyImpulse => {
                body.apply_impulse(Vector::new(a0, a1, a2), a3 != 0.0);
            }
            CommandType::ApplyTorqueImpulse => {
                body.apply_torque_impulse(Vector::new(a0, a1, a2), a3 != 0.0);
            }
            CommandType::SetLinvel => {
                body.set_linvel(Vector::new(a0, a1, a2), a3 != 0.0);
            }
            CommandType::SetAngvel => {
                body.set_angvel(Vector::new(a0, a1, a2), a3 != 0.0);
            }
            CommandType::SetNextKinematicTranslation => {
                body.set_next_kinematic_translation(Vector::new(a0, a1, a2));
            }
            CommandType::SetNextKinematicRotation => {
                let q = safe_quat(a0, a1, a2, a3);
                body.set_next_kinematic_rotation(q);
            }
            CommandType::SetTranslation => {
                body.set_translation(Vector::new(a0, a1, a2), a3 != 0.0);
            }
            CommandType::SetRotation => {
                let q = safe_quat(a0, a1, a2, a3);
                body.set_rotation(q, true);
            }
            CommandType::ResetForces => {
                body.reset_forces(a0 != 0.0);
                body.reset_torques(a0 != 0.0);
            }
            CommandType::WakeUp => {
                body.wake_up(a0 != 0.0);
            }
            CommandType::Sleep => {
                body.sleep();
            }
            CommandType::RadialImpulse => {}
        }
    }
}

#[inline]
pub fn safe_quat(x: f32, y: f32, z: f32, w: f32) -> Rotation {
    let q = Rotation::from_xyzw(x, y, z, w);
    if q.length_squared() > 1e-12 {
        q.normalize()
    } else {
        Rotation::IDENTITY
    }
}

fn apply_radial_impulse(world: &mut PhysicsWorld, origin: Vector, radius: f32, strength: f32) {
    let radius_sq = radius * radius;
    for (_, body) in world.bodies.iter_mut() {
        if !body.is_dynamic() {
            continue;
        }
        let delta = body.translation() - origin;
        let dist_sq = delta.length_squared();
        if dist_sq > radius_sq {
            continue;
        }
        let dist = dist_sq.sqrt().max(0.05);
        let falloff = (1.0 - (dist / radius)).clamp(0.0, 1.0);
        let dir = if dist_sq > 1e-6 {
            delta / dist
        } else {
            Vector::Y
        };
        let impulse = (dir + Vector::Y * 0.65).normalize_or_zero() * (strength * falloff);
        body.apply_impulse(impulse, true);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn command_batch_applies_impulse_and_radial_wave() {
        let mut world = PhysicsWorld::default();
        let mut slots = SlotTable::with_capacity(8);
        let h = world
            .bodies
            .insert(RigidBodyBuilder::dynamic().translation(Vector::new(1.0, 2.0, 0.0)));
        world.colliders.insert_with_parent(
            ColliderBuilder::ball(0.5).density(1.0),
            h,
            &mut world.bodies,
        );
        let slot = slots.insert(h).unwrap();

        let words = [
            CommandType::ApplyImpulse as u32,
            slot,
            0.0_f32.to_bits(),
            5.0_f32.to_bits(),
            0.0_f32.to_bits(),
            1.0_f32.to_bits(),
            CommandType::RadialImpulse as u32,
            10.0_f32.to_bits(),
            0.0_f32.to_bits(),
            0.0_f32.to_bits(),
            0.0_f32.to_bits(),
            12.0_f32.to_bits(),
        ];

        apply_command_batch(&mut world, &slots, &words, 2);
        let vel = world.bodies[h].linvel();
        assert!(vel.y > 0.0, "expected positive vertical velocity, got {vel:?}");
        assert!(vel.x > 0.0, "expected positive radial x velocity, got {vel:?}");
    }
}
