//! Reads the `flan` CLI version from `src/flan-js/flan-cmd/package.json` so
//! `flan --version` and the interactive session banner stay in sync with the
//! JS reference implementation, and sets the size of the main thread's stack.

use std::env;
use std::fs;
use std::path::Path;

fn main() {
    let manifest_path = Path::new("../../flan-js/flan-cmd/package.json");
    println!("cargo:rerun-if-changed={}", manifest_path.display());

    let text = fs::read_to_string(manifest_path).unwrap_or_else(|e| {
        panic!("failed to read {}: {e}", manifest_path.display());
    });
    let version = extract_json_version(&text).unwrap_or_else(|| {
        panic!("missing \"version\" field in {}", manifest_path.display());
    });
    println!("cargo:rustc-env=FLAN_VERSION={version}");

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

fn extract_json_version(json: &str) -> Option<&str> {
    for line in json.lines() {
        let trimmed = line.trim();
        let Some(rest) = trimmed.strip_prefix("\"version\"") else {
            continue;
        };
        let rest = rest.trim_start().strip_prefix(':')?.trim_start();
        let rest = rest.strip_prefix('"')?;
        let end = rest.find('"')?;
        return Some(&rest[..end]);
    }
    None
}
