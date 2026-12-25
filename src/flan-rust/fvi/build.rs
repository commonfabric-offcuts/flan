//! Sets the size of the main thread's stack.

use std::env;

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    set_main_stack();
}

/// Has the linker give the main thread a stack as large as evaluation may need, on macOS, where the
/// evaluator runs on that: 256 MiB, as `flan_exec::spawn_evaluator` gives elsewhere. See
/// `flan_host::run`.
///
/// On WASM, this sets the size of the stack in the program's own memory. It's twice what the WASM
/// host is asked to give for the other one, which it keeps itself. The two grow at nearly the same
/// rate, so this one isn't the first to run out. A debug build takes much more of both.
fn set_main_stack() {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rustc-link-arg-bins=-Wl,-stack_size,0x10000000");
    }
    if env::var("CARGO_CFG_TARGET_FAMILY").as_deref() == Ok("wasm") {
        let is_release = env::var("PROFILE").as_deref() == Ok("release");
        let bytes = if is_release { 4 << 20 } else { 32 << 20 };
        println!("cargo:rustc-link-arg-bins=-zstack-size={bytes}");
    }
}
