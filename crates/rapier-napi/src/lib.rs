#[cfg(all(feature = "parallel", feature = "deterministic"))]
compile_error!(
    "Features `parallel` and `deterministic` are mutually exclusive; build with `--no-default-features --features deterministic` for cross-platform determinism."
);

pub mod buffers;
pub mod commands;
pub mod world;
#[cfg(feature = "rapier2d")]
pub mod world2d;

#[cfg(feature = "parallel")]
use std::sync::Once;

use napi_derive::{module_init, napi};

#[cfg(feature = "parallel")]
static RAYON_INIT: Once = Once::new();

pub(crate) fn ensure_rayon_pool() {
    #[cfg(feature = "parallel")]
    RAYON_INIT.call_once(|| {
        let threads = std::thread::available_parallelism()
            .map(|n| n.get().clamp(2, 8))
            .unwrap_or(2);
        let _ = rayon::ThreadPoolBuilder::new()
            .num_threads(threads)
            .thread_name(|idx| format!("rapier-rayon-{idx}"))
            .build_global();
    });
}

/// Initializes process-wide runtime state once on module load.
///
/// On POSIX targets (iOS, Android, Linux), Rayon's global thread pool starts
/// immediately here. On Windows/Xbox GDK, `#[module_init]` executes inside
/// `DllMain` under the OS loader lock where spawning threads deadlocks, so
/// `ensure_rayon_pool()` runs on first `RapierWorld` construction instead.
#[module_init]
fn init_rapier_runtime() {
    #[cfg(not(target_os = "windows"))]
    ensure_rayon_pool();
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

#[napi]
pub fn has_rapier2d() -> bool {
    cfg!(feature = "rapier2d")
}
