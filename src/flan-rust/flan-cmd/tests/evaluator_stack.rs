//! Tests that `flan` evaluates on the stack which it's meant to have, whatever the limits it's run
//! with, and that having another thread for that changes nothing about signals.

#![cfg(unix)]

use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::process::{Command, Output, Stdio};
use std::thread::sleep;
use std::time::Duration;

/// Calls 500 deep in each of 8 vats, each of which calls the next: most of the 4,096 calls which
/// can be in progress in all. The shape is the one which takes the most of the stack for a call.
const DEEP: &str = r#"
import { flanCode } from core:dataFormats

const link = flanCode.parse("""
  fn dive(n) { while (true) { if (n == 0) { return (next :==: @none) ? 0 : next() }; return 1 + dive(n - 1) } }
  => fn () => dive(500)
""")

let next = @none
let count = 0
while (count < 8) {
  next = vats.make(link, grant: { :next }).init()
  count += 1
}
stdout.printStr(`${next()}\n`)
"#;

fn flan() -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_flan"));
    command.env_clear().stdin(Stdio::null());
    command
}

fn assert_goes_deep(output: &Output, what: &str) {
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert_eq!((&*stdout, &*stderr), ("4000\n", ""), "{what}");
    assert!(output.status.success(), "{what}: {}", output.status);
}

#[test]
fn calls_go_as_deep_as_they_may() {
    let output = flan().args(["--eval", DEEP]).output().expect("`flan` runs");
    assert_goes_deep(&output, "with the usual limits");
}

#[test]
fn limits_on_the_stack_make_no_difference() {
    // The first is one which `flan` could raise again, and the second isn't.
    for set_limit in ["ulimit -S -s 1024", "ulimit -s 1024"] {
        let output = Command::new("/bin/sh")
            .env_clear()
            .args(["-c", &format!("{set_limit} && exec \"$0\" \"$@\"")])
            .args([env!("CARGO_BIN_EXE_flan"), "--eval", DEEP])
            .output()
            .expect("a shell runs");
        assert_goes_deep(&output, set_limit);
    }
}

/// Starts `flan` on a program with no end, with `prepare` done first in its process, sends it
/// `SIGTERM`, and returns whether that ended it.
fn is_ended_by_sigterm(prepare: fn()) -> bool {
    let mut command = flan();
    command.args(["--eval", "stdout.printStr(\"\"); while (true) { void }"]);
    // SAFETY: Each `prepare` here only sets what's done about a signal.
    unsafe {
        command.pre_exec(move || {
            prepare();
            Ok(())
        });
    }
    let mut child = command.spawn().expect("`flan` starts");
    sleep(Duration::from_millis(300));
    let pid = libc::pid_t::try_from(child.id()).expect("a process ID fits");
    // SAFETY: The process is this one's own, and hasn't been waited for.
    unsafe { libc::kill(pid, libc::SIGTERM) };
    sleep(Duration::from_millis(300));

    let status = child.try_wait().expect("it can be waited for");
    if let Some(status) = status {
        assert_eq!(status.signal(), Some(libc::SIGTERM));
        return true;
    }
    child.kill().expect("it can be ended");
    child.wait().expect("it ends");
    false
}

#[test]
fn signals_which_were_blocked_or_ignored_stay_so() {
    assert!(is_ended_by_sigterm(|| ()));
    assert!(!is_ended_by_sigterm(|| {
        // SAFETY: These take a pointer to a local `sigset_t`.
        unsafe {
            let mut set: libc::sigset_t = std::mem::zeroed();
            libc::sigemptyset(&mut set);
            libc::sigaddset(&mut set, libc::SIGTERM);
            libc::sigprocmask(libc::SIG_BLOCK, &set, std::ptr::null_mut());
        }
    }));
    assert!(!is_ended_by_sigterm(|| {
        // SAFETY: This sets a signal to be ignored.
        unsafe { libc::signal(libc::SIGTERM, libc::SIG_IGN) };
    }));
}
