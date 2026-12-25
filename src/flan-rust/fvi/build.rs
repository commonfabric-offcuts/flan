//! Sets the size of the main thread's stack.

use std::env;

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    set_main_stack();
}

/// Has the linker give the main thread a stack as large as evaluation may need, on macOS, where the
/// evaluator runs on that: 256 MiB, as `flan_exec::spawn_evaluator` gives elsewhere. See
/// `flan_host::run`.
fn set_main_stack() {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rustc-link-arg-bins=-Wl,-stack_size,0x10000000");
    }
}
