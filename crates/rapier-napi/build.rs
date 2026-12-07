use std::env;
use std::fs;
use std::path::PathBuf;
use std::process::Command;

fn main() {
    napi_build::setup();

    match env::var("CARGO_CFG_TARGET_OS").as_deref() {
        Ok("android") => link_nativescript_android_stub(),
        Ok("ios") | Ok("macos") => {
            println!("cargo:rustc-cdylib-link-arg=-undefined");
            println!("cargo:rustc-cdylib-link-arg=dynamic_lookup");
        }
        _ => {}
    }
}

/// On Android, NativeScript loads `libNativeScript.so` into the app's classloader
/// namespace without `RTLD_GLOBAL`, so N-API addons must record `libNativeScript.so`
/// in `DT_NEEDED` to resolve `napi_*` symbols at `dlopen` time.
///
/// Build a minimal empty shared library with SONAME `libNativeScript.so` in `OUT_DIR`
/// and link against it with `--no-as-needed --allow-shlib-undefined`.
fn link_nativescript_android_stub() {
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR not set"));
    let stub_c = out_dir.join("nativescript_stub.c");
    let stub_so = out_dir.join("libNativeScript.so");

    fs::write(&stub_c, "void __ns_napi_stub_anchor(void) {}\n")
        .expect("Failed to write libNativeScript stub C source");

    let target = env::var("TARGET").expect("TARGET not set");
    let target_env = target.to_uppercase().replace('-', "_");
    let linker = env::var(format!("CARGO_TARGET_{target_env}_LINKER"))
        .or_else(|_| env::var("CC"))
        .expect("Android clang linker not set (run via cargo-ndk or set CARGO_TARGET_*_LINKER)");

    let status = Command::new(&linker)
        .arg("-shared")
        .arg("-Wl,-soname,libNativeScript.so")
        .arg("-o")
        .arg(&stub_so)
        .arg(&stub_c)
        .status()
        .unwrap_or_else(|err| panic!("Failed to invoke Android linker {linker}: {err}"));

    assert!(
        status.success(),
        "Android linker {linker} failed building libNativeScript.so stub with {status}"
    );

    println!("cargo:rustc-link-arg=-Wl,--no-as-needed");
    println!("cargo:rustc-link-arg={}", stub_so.display());
    println!("cargo:rustc-link-arg=-Wl,--as-needed");
    println!("cargo:rustc-link-arg=-Wl,--allow-shlib-undefined");
}
