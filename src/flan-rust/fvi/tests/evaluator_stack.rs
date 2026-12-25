//! Tests that `fvi` evaluates on the stack which it's meant to have.

use std::process::{Command, Stdio};

/// Calls 500 deep, of the 512 which a vat can have in progress. In a debug build, this takes more
/// than the 8 MiB which a program has on its main thread if nothing's done.
#[test]
fn calls_go_as_deep_as_they_may() {
    let program =
        "fn f(n) { while (true) { if (n == 0) { return 0 }; return 1 + f(n - 1) } }; f(500)";
    let output = Command::new(env!("CARGO_BIN_EXE_fvi"))
        .env_clear()
        .args(["--no-read", "--write-format=compact", program])
        .stdin(Stdio::null())
        .output()
        .expect("`fvi` runs");
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert_eq!((&*output.stdout, &*stderr), (&b"500\n"[..], ""));
}
