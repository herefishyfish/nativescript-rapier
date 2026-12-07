#[cfg(all(feature = "parallel", feature = "deterministic"))]
compile_error!(
    "Features `parallel` and `deterministic` are mutually exclusive; build with `--no-default-features --features deterministic` for cross-platform determinism."
);

pub mod commands;
pub mod world;

use napi_derive::{module_init, napi};

#[module_init]
fn init_rapier_runtime() {
    #[cfg(not(target_os = "windows"))]
    rapier_napi_common::runtime::ensure_rayon_pool();
}

#[napi]
pub fn rapier_version() -> String {
    env!("CARGO_PKG_VERSION").to_owned()
}

#[napi]
pub fn is_parallel_enabled() -> bool {
    cfg!(feature = "parallel")
}

#[napi]
pub fn is_deterministic_enabled() -> bool {
    cfg!(feature = "deterministic")
}
