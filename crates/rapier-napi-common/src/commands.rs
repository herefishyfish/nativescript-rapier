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
