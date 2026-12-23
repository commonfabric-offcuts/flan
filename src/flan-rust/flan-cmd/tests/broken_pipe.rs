//! Integration test for `flan` CLI `EPIPE` handling.
//!
//! Kept in its own test binary (with a single `#[test]`) because on macOS
//! `std::io::pipe()` creates the pipe and sets `FD_CLOEXEC` in separate calls
//! (there is no `pipe2`). Running alone ensures no concurrent spawn in the
//! same process can inherit the read end before it is closed.

#[cfg(unix)]
mod unix_tests {
    use std::process::{Command, Stdio};

    fn flan_bin() -> &'static str {
        env!("CARGO_BIN_EXE_flan")
    }

    fn broken_pipe_write_fd() -> std::io::PipeWriter {
        let (reader, writer) = std::io::pipe().expect("create cloexec pipe");
        drop(reader);
        writer
    }

    #[test]
    fn broken_pipe_on_stdout_or_stderr_exits_141_and_preserves_healthy_stream() {
        // 1. Held stdout hits EPIPE at end of run -> quiet exit 141.
        let out1 = Command::new(flan_bin())
            .args(["--eval", "stdout.printStr(\"x\\n\")"])
            .stdout(Stdio::from(broken_pipe_write_fd()))
            .stderr(Stdio::piped())
            .output()
            .unwrap();
        assert_eq!(out1.status.code(), Some(141));
        assert!(out1.stderr.is_empty());

        // 2. Held stdout hits EPIPE before runtime error on stderr -> error is
        //    still written to stderr, exit 141.
        let out2 = Command::new(flan_bin())
            .args(["--eval", "stdout.printStr(\"x\\n\"); [1][@x]"])
            .stdout(Stdio::from(broken_pipe_write_fd()))
            .stderr(Stdio::piped())
            .output()
            .unwrap();
        assert_eq!(out2.status.code(), Some(141));
        assert_eq!(
            String::from_utf8(out2.stderr).unwrap(),
            "(program):1:25-31: Index must be an `Int`; got a value of class `Symbol`.\n"
        );

        // 3. Usage error to gone stderr -> quiet exit 141 (never panic 101).
        let out3 = Command::new(flan_bin())
            .arg("--no-such-option")
            .stdout(Stdio::piped())
            .stderr(Stdio::from(broken_pipe_write_fd()))
            .output()
            .unwrap();
        assert_eq!(out3.status.code(), Some(141));
        assert!(out3.stdout.is_empty());

        // 4. Stderr gone after stdout print -> stdout stays written, nothing
        //    after stderr runs, exit 141.
        let out4 = Command::new(flan_bin())
            .args([
                "--eval",
                "stdout.printStr(\"x\\n\"); stderr.printStr(\"y\\n\"); stdout.printStr(\"z\\n\")",
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::from(broken_pipe_write_fd()))
            .output()
            .unwrap();
        assert_eq!(out4.status.code(), Some(141));
        assert_eq!(String::from_utf8(out4.stdout).unwrap(), "x\n");
    }
}
