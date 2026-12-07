#[cfg(feature = "parallel")]
use std::sync::Once;

#[cfg(feature = "parallel")]
static RAYON_INIT: Once = Once::new();

/// Initializes Rayon's global thread pool once per process.
///
/// On POSIX targets (iOS, Android, Linux), callers invoke this in `#[module_init]`.
/// On Windows/Xbox GDK, `#[module_init]` executes inside `DllMain` under the OS
/// loader lock where spawning threads deadlocks, so callers invoke this lazily on
/// first world construction instead.
pub fn ensure_rayon_pool() {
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
