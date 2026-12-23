//! Build script for `flan-exec`:
//!
//! * Reads the Flan release version from `src/flan-js/flan-cmd/package.json` so
//!   `core:implementation.build[@version]` stays in sync with `flan --version`
//!   and the JS reference implementation.
//! * Discovers every `.flan` module in `src/flan-system/` (`sys:`) and
//!   `src/flan-system/core/` (`core:`) and generates
//!   `$OUT_DIR/embedded_system_modules.rs` so adding or removing a system
//!   module requires no manual list updates in Rust.

use std::env;
use std::ffi::OsStr;
use std::fmt::Write as _;
use std::fs;
use std::path::Path;

fn main() {
    emit_version();
    emit_system_modules();
}

fn emit_version() {
    let manifest_path = Path::new("../../flan-js/flan-cmd/package.json");
    println!("cargo:rerun-if-changed={}", manifest_path.display());

    let text = fs::read_to_string(manifest_path).unwrap_or_else(|e| {
        panic!("failed to read {}: {e}", manifest_path.display());
    });
    let version = extract_json_version(&text).unwrap_or_else(|| {
        panic!("missing \"version\" field in {}", manifest_path.display());
    });
    println!("cargo:rustc-env=FLAN_VERSION={version}");
}

fn emit_system_modules() {
    let out_dir = env::var("OUT_DIR").expect("OUT_DIR is set by Cargo");
    let dest = Path::new(&out_dir).join("embedded_system_modules.rs");

    let core_modules = collect_flan_modules(Path::new("../../flan-system/core"));
    let sys_modules = collect_flan_modules(Path::new("../../flan-system"));
    let sys_programs = collect_flan_modules(Path::new("../../flan-system/programs"));

    let mut code = String::new();
    write_module_table(
        &mut code,
        "EMBEDDED_CORE",
        "/../../flan-system/core",
        &core_modules,
    );
    write_module_table(
        &mut code,
        "EMBEDDED_SYS",
        "/../../flan-system",
        &sys_modules,
    );
    write_module_table(
        &mut code,
        "EMBEDDED_PROGRAMS",
        "/../../flan-system/programs",
        &sys_programs,
    );

    fs::write(&dest, code).unwrap_or_else(|e| {
        panic!("failed to write {}: {e}", dest.display());
    });
}

fn collect_flan_modules(dir: &Path) -> Vec<(String, String)> {
    println!("cargo:rerun-if-changed={}", dir.display());

    let mut modules = Vec::new();
    let entries = fs::read_dir(dir).unwrap_or_else(|e| {
        panic!("failed to read directory {}: {e}", dir.display());
    });
    for entry in entries {
        let entry = entry.unwrap_or_else(|e| {
            panic!("failed to read entry in {}: {e}", dir.display());
        });
        let path = entry.path();
        if !path.is_file() || path.extension() != Some(OsStr::new("flan")) {
            continue;
        }
        println!("cargo:rerun-if-changed={}", path.display());
        let name = path
            .file_stem()
            .and_then(OsStr::to_str)
            .unwrap_or_else(|| panic!("non-UTF-8 module name: {}", path.display()))
            .to_string();
        let file_name = path
            .file_name()
            .and_then(OsStr::to_str)
            .unwrap_or_else(|| panic!("non-UTF-8 file name: {}", path.display()))
            .to_string();
        modules.push((name, file_name));
    }
    modules.sort_by(|a, b| a.0.cmp(&b.0));
    modules
}

fn write_module_table(
    code: &mut String,
    const_name: &str,
    rel_prefix: &str,
    entries: &[(String, String)],
) {
    let _ = writeln!(code, "pub(crate) const {const_name}: &[(&str, &str)] = &[");
    for (name, file_name) in entries {
        let rel_path = format!("{rel_prefix}/{file_name}");
        let _ = writeln!(
            code,
            "    ({name:?}, include_str!(concat!(env!(\"CARGO_MANIFEST_DIR\"), {rel_path:?}))),"
        );
    }
    code.push_str("];\n");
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
