//! Integration tests for `flan` CLI streams (`EPIPE` / `EBADF`) and
//! interactive PTY session editing, `Ctrl-C`, CRLF paste, and `PENDIN`
//! termios restoration.

#[cfg(unix)]
mod unix_tests {
    use std::fs::OpenOptions;
    use std::io::{Read, Write};
    use std::os::fd::FromRawFd;
    use std::process::{Child, Command, ExitStatus, Stdio};
    use std::time::{Duration, Instant};

    fn flan_bin() -> &'static str {
        env!("CARGO_BIN_EXE_flan")
    }

    fn flan_cmd() -> Command {
        let mut cmd = Command::new(flan_bin());
        cmd.env_remove("COLORTERM")
            .env_remove("NO_COLOR")
            .env_remove("FLAN_TTY")
            .env("TERM", "dumb");
        cmd
    }

    struct ChildGuard(Child);

    impl Drop for ChildGuard {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    fn open_pty() -> (libc::c_int, libc::c_int) {
        let mut master: libc::c_int = -1;
        let mut slave: libc::c_int = -1;
        // SAFETY: `openpty` writes valid file descriptors on success.
        let rc = unsafe {
            libc::openpty(
                &mut master,
                &mut slave,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        };
        assert_eq!(rc, 0, "openpty failed");
        (master, slave)
    }

    /// Reads from `master_fd` into `transcript` until `transcript[from..]`
    /// contains `needle` or `timeout` elapses.
    fn read_until(
        master_fd: libc::c_int,
        transcript: &mut Vec<u8>,
        from: usize,
        needle: &str,
        timeout: Duration,
    ) -> bool {
        let deadline = Instant::now() + timeout;
        let mut chunk = [0u8; 512];
        loop {
            if String::from_utf8_lossy(&transcript[from..]).contains(needle) {
                return true;
            }
            if Instant::now() >= deadline {
                return false;
            }
            let mut pfd = libc::pollfd {
                fd: master_fd,
                events: libc::POLLIN,
                revents: 0,
            };
            let rc = unsafe { libc::poll(&mut pfd, 1, 50) };
            if rc > 0 && (pfd.revents & libc::POLLIN) != 0 {
                let n = unsafe { libc::read(master_fd, chunk.as_mut_ptr().cast(), chunk.len()) };
                if n > 0 {
                    transcript.extend_from_slice(&chunk[..n as usize]);
                } else {
                    return String::from_utf8_lossy(&transcript[from..]).contains(needle);
                }
            } else if rc > 0 && (pfd.revents & libc::POLLHUP) != 0 {
                return String::from_utf8_lossy(&transcript[from..]).contains(needle);
            }
        }
    }

    /// Waits up to `timeout` for `child` to exit while draining `master_fd`.
    fn wait_draining(
        child: &mut Child,
        master_fd: libc::c_int,
        transcript: &mut Vec<u8>,
        timeout: Duration,
    ) -> Option<ExitStatus> {
        let deadline = Instant::now() + timeout;
        let mut chunk = [0u8; 512];
        loop {
            let mut pfd = libc::pollfd {
                fd: master_fd,
                events: libc::POLLIN,
                revents: 0,
            };
            let rc = unsafe { libc::poll(&mut pfd, 1, 20) };
            if rc > 0 && (pfd.revents & libc::POLLIN) != 0 {
                let n = unsafe { libc::read(master_fd, chunk.as_mut_ptr().cast(), chunk.len()) };
                if n > 0 {
                    transcript.extend_from_slice(&chunk[..n as usize]);
                }
            }
            if let Some(status) = child.try_wait().expect("try_wait") {
                return Some(status);
            }
            if Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }

    #[test]
    fn pty_session_handles_arrow_keys_crlf_ctrl_c_and_restores_termios_without_pendin() {
        let (master, slave) = open_pty();
        let mut orig: libc::termios = unsafe { std::mem::zeroed() };
        assert_eq!(unsafe { libc::tcgetattr(slave, &mut orig) }, 0);
        // Ensure PENDIN is clear before starting.
        orig.c_lflag &= !libc::PENDIN;
        assert_eq!(unsafe { libc::tcsetattr(slave, libc::TCSAFLUSH, &orig) }, 0);
        assert_eq!(unsafe { libc::tcgetattr(slave, &mut orig) }, 0);

        let slave_in = unsafe { std::fs::File::from_raw_fd(libc::dup(slave)) };
        let slave_out = unsafe { std::fs::File::from_raw_fd(libc::dup(slave)) };
        let slave_err = unsafe { std::fs::File::from_raw_fd(libc::dup(slave)) };

        let mut child = ChildGuard(
            flan_cmd()
                .stdin(Stdio::from(slave_in))
                .stdout(Stdio::from(slave_out))
                .stderr(Stdio::from(slave_err))
                .spawn()
                .expect("spawn flan in pty"),
        );

        let mut master_file = unsafe { std::fs::File::from_raw_fd(master) };
        let mut log = Vec::new();
        assert!(
            read_until(master, &mut log, 0, "> ", Duration::from_secs(5)),
            "missing initial prompt: {:?}",
            String::from_utf8_lossy(&log)
        );

        // 1. Arrow key editing: type "13", Left, "2", Enter => 123.
        let mark1 = log.len();
        master_file.write_all(b"13\x1b[D2\r").unwrap();
        assert!(
            read_until(
                master,
                &mut log,
                mark1,
                "\n123\r\n> ",
                Duration::from_secs(5)
            ),
            "arrow key edit failed: {:?}",
            String::from_utf8_lossy(&log[mark1..])
        );

        // 2. Ctrl-D in middle of entry: "123", Left, Ctrl-D, Enter => 12.
        let mark2 = log.len();
        master_file.write_all(b"123\x1b[D\x04\r").unwrap();
        assert!(
            read_until(
                master,
                &mut log,
                mark2,
                "\n12\r\n> ",
                Duration::from_secs(5)
            ),
            "mid-line Ctrl-D failed: {:?}",
            String::from_utf8_lossy(&log[mark2..])
        );

        // 3. Pasted CRLF runs two entries cleanly without an extra empty prompt.
        let mark3 = log.len();
        master_file.write_all(b"10\r\n20\r\n").unwrap();
        assert!(
            read_until(
                master,
                &mut log,
                mark3,
                "\n20\r\n> ",
                Duration::from_secs(5)
            ),
            "CRLF paste failed: {:?}",
            String::from_utf8_lossy(&log[mark3..])
        );
        let seg3 = String::from_utf8_lossy(&log[mark3..]).into_owned();
        assert!(
            seg3.contains("\n10\r\n> "),
            "missing 10 in CRLF paste: {seg3:?}"
        );
        assert!(
            !seg3.contains("\n> \r\n> "),
            "CRLF paste ran a spurious empty entry: {seg3:?}"
        );

        // 4. Ctrl-C leaves typed text visible and starts a new prompt line.
        let mark4 = log.len();
        master_file.write_all(b"abc\x03").unwrap();
        assert!(
            read_until(master, &mut log, mark4, "abc\r\n> ", Duration::from_secs(5)),
            "Ctrl-C screen check failed: {:?}",
            String::from_utf8_lossy(&log[mark4..])
        );
        let seg4 = String::from_utf8_lossy(&log[mark4..]).into_owned();
        assert!(
            !seg4.contains("\x1b[2K"),
            "Ctrl-C must not erase line in place: {seg4:?}"
        );

        // 5. Two back-to-back entries evaluate cleanly while restoring line mode per entry.
        let mark5 = log.len();
        master_file.write_all(b"11 * 11\r40 + 2\r").unwrap();
        assert!(
            read_until(
                master,
                &mut log,
                mark5,
                "\n42\r\n> ",
                Duration::from_secs(5)
            ),
            "back-to-back evaluation failed: {:?}",
            String::from_utf8_lossy(&log[mark5..])
        );
        let seg5 = String::from_utf8_lossy(&log[mark5..]).into_owned();
        assert!(
            seg5.contains("121\r\n") && seg5.contains("42\r\n"),
            "missing results in back-to-back entries: {seg5:?}"
        );

        // Exit cleanly and verify exact termios restoration (no PENDIN left).
        master_file.write_all(b"/exit\r").unwrap();
        let status = wait_draining(&mut child.0, master, &mut log, Duration::from_secs(5))
            .unwrap_or_else(|| {
                panic!(
                    "flan did not exit after /exit; transcript={:?}",
                    String::from_utf8_lossy(&log)
                )
            });
        assert_eq!(status.code(), Some(0));

        let mut after: libc::termios = unsafe { std::mem::zeroed() };
        assert_eq!(unsafe { libc::tcgetattr(slave, &mut after) }, 0);
        assert_eq!(
            after.c_lflag, orig.c_lflag,
            "termios c_lflag changed: before={:#x} after={:#x}",
            orig.c_lflag, after.c_lflag
        );

        unsafe {
            libc::close(slave);
        }
        drop(master_file);
    }

    #[test]
    fn broken_pipe_on_stdout_or_stderr_exits_141_and_preserves_healthy_stream() {
        fn broken_pipe_write_fd() -> std::fs::File {
            let mut fds = [0 as libc::c_int; 2];
            assert_eq!(unsafe { libc::pipe(fds.as_mut_ptr()) }, 0);
            unsafe {
                libc::close(fds[0]);
                std::fs::File::from_raw_fd(fds[1])
            }
        }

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
            "program:1:25-31: Index must be an `Int`; got a value of class `Symbol`.\n"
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

    #[test]
    fn read_only_stdout_or_stderr_reports_ebadf_and_exits_1() {
        let ro_devnull = || OpenOptions::new().read(true).open("/dev/null").unwrap();

        // 1. End-of-run flush failure on stdout -> unlocated message, exit 1.
        let out1 = Command::new(flan_bin())
            .args(["--eval", "stdout.printStr(\"x\\n\")"])
            .stdout(Stdio::from(ro_devnull()))
            .stderr(Stdio::piped())
            .output()
            .unwrap();
        assert_eq!(out1.status.code(), Some(1));
        assert_eq!(
            String::from_utf8(out1.stderr).unwrap(),
            "Cannot write to `stdout`: EBADF.\n"
        );

        // 2. Direct writeBytes failure on stdout -> located at call, exit 1.
        let out2 = Command::new(flan_bin())
            .args(["--eval", "stdout.writeBytes(#0x[41 0a])"])
            .stdout(Stdio::from(ro_devnull()))
            .stderr(Stdio::piped())
            .output()
            .unwrap();
        assert_eq!(out2.status.code(), Some(1));
        assert_eq!(
            String::from_utf8(out2.stderr).unwrap(),
            "program:1:1-29: Cannot write to `stdout`: EBADF.\n"
        );

        // 3. Stderr read-only after stdout print -> stdout stays written, exit 1.
        let mut child = ChildGuard(
            flan_cmd()
                .args([
                    "--eval",
                    "stdout.printStr(\"x\\n\"); stderr.printStr(\"y\\n\")",
                ])
                .stdout(Stdio::piped())
                .stderr(Stdio::from(ro_devnull()))
                .spawn()
                .unwrap(),
        );
        let mut stdout_str = String::new();
        child
            .0
            .stdout
            .take()
            .unwrap()
            .read_to_string(&mut stdout_str)
            .unwrap();
        let status = child.0.wait().unwrap();
        assert_eq!(status.code(), Some(1));
        assert_eq!(stdout_str, "x\n");

        // 4. Held stdout fails during stderr.printStr / stderr.writeBytes -> blames `stdout`.
        let out4a = flan_cmd()
            .args([
                "--eval",
                "stdout.printStr(\"x\\n\"); stderr.printStr(\"y\\n\")",
            ])
            .stdout(Stdio::from(ro_devnull()))
            .stderr(Stdio::piped())
            .output()
            .unwrap();
        assert_eq!(out4a.status.code(), Some(1));
        assert_eq!(
            String::from_utf8(out4a.stderr).unwrap(),
            "program:1:25-46: Cannot write to `stdout`: EBADF.\n"
        );

        let out4b = flan_cmd()
            .args([
                "--eval",
                "stdout.printStr(\"x\\n\"); stderr.writeBytes(#0x[79 0a])",
            ])
            .stdout(Stdio::from(ro_devnull()))
            .stderr(Stdio::piped())
            .output()
            .unwrap();
        assert_eq!(out4b.status.code(), Some(1));
        assert_eq!(
            String::from_utf8(out4b.stderr).unwrap(),
            "program:1:25-53: Cannot write to `stdout`: EBADF.\n"
        );

        // 5. Program error after a failed held stdout write reports unlocated stdout EBADF, exit 1.
        let out5 = flan_cmd()
            .args(["--eval", "stdout.printStr(\"x\\n\"); [1][@x]"])
            .stdout(Stdio::from(ro_devnull()))
            .stderr(Stdio::piped())
            .output()
            .unwrap();
        assert_eq!(out5.status.code(), Some(1));
        assert_eq!(
            String::from_utf8(out5.stderr).unwrap(),
            "Cannot write to `stdout`: EBADF.\n"
        );

        // 6. Usage error whose message cannot be written exits 1 (matching JS).
        let out6a = flan_cmd()
            .arg("--bogus")
            .stderr(Stdio::from(ro_devnull()))
            .output()
            .unwrap();
        assert_eq!(out6a.status.code(), Some(1));

        let out6b = flan_cmd()
            .arg("--eval")
            .stderr(Stdio::from(ro_devnull()))
            .output()
            .unwrap();
        assert_eq!(out6b.status.code(), Some(1));

        // 7. Write-only stdin (`flan - 0>/dev/null`) surfaces `EBADF` and exits 1.
        let wo_devnull = OpenOptions::new().write(true).open("/dev/null").unwrap();
        let out7 = flan_cmd()
            .arg("-")
            .stdin(Stdio::from(wo_devnull))
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .output()
            .unwrap();
        assert_eq!(out7.status.code(), Some(1));
        assert!(out7.stdout.is_empty());
        assert_eq!(
            String::from_utf8(out7.stderr).unwrap(),
            "stdin: Cannot read: EBADF.\n"
        );
    }
}
