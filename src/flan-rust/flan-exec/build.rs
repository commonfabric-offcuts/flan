//! Reads the Flan release version from `src/flan-js/flan-cmd/package.json` so
//! `core:implementation.build[@version]` stays in sync with `flan --version`
//! and the JS reference implementation.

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
