//! Integration tests for `flan` CLI `EBADF` handling and interactive PTY
//! session editing, `Ctrl-C`, CRLF paste, and `PENDIN` termios restoration.

#[cfg(unix)]
mod unix_tests {
    use std::fs::OpenOptions;
    use std::io::{Read, Write};
    use std::os::fd::FromRawFd;
    use std::process::{Child, Command, ExitStatus, Stdio};
    use std::sync::{Mutex, PoisonError};
    use std::time::{Duration, Instant};

    fn flan_bin() -> &'static str {
        env!("CARGO_BIN_EXE_flan")
    }

    fn flan_cmd() -> Command {
        let mut cmd = Command::new(flan_bin());
        cmd.env_remove("COLORTERM")
            .env_remove("FLAN_TTY")
            .env("TERM", "xterm-256color")
            .env("NO_COLOR", "1");
        cmd
    }

    struct ChildGuard(Child);

    impl Drop for ChildGuard {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    /// Held while a pseudo-terminal is opened: on macOS, `openpty` fails now and
    /// then where two threads, as of two tests, call it at once.
    static OPENING_PTY: Mutex<()> = Mutex::new(());

    fn open_pty_size(cols: u16, rows: u16) -> (libc::c_int, libc::c_int) {
        let _opening = OPENING_PTY.lock().unwrap_or_else(PoisonError::into_inner);
        let mut master: libc::c_int = -1;
        let mut slave: libc::c_int = -1;
        let mut ws: libc::winsize = unsafe { std::mem::zeroed() };
        ws.ws_col = cols;
        ws.ws_row = rows;
        // SAFETY: `openpty` writes valid file descriptors on success.
        // Pass `&raw mut ws` because `winp` is `*mut winsize` on macOS and
        // `*const winsize` on Linux.
        let rc = unsafe {
            libc::openpty(
                &mut master,
                &mut slave,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &raw mut ws,
            )
        };
        assert_eq!(rc, 0, "openpty failed");
        (master, slave)
    }

    fn open_pty() -> (libc::c_int, libc::c_int) {
        open_pty_size(80, 24)
    }

    const PROMPT_READY: &str = "\x1b[?2004h\x1b[>4;1m\r> \x1b[K";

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
    fn an_interrupt_ends_a_session_whose_stdout_is_not_a_terminal() {
        use std::os::unix::process::ExitStatusExt;

        let (master, slave) = open_pty();
        // SAFETY: `slave` is open, and owned by the `Stdio` from here on.
        let stdin = unsafe { Stdio::from_raw_fd(slave) };
        let mut child = ChildGuard(
            flan_cmd()
                .stdin(stdin)
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .expect("spawn"),
        );

        // The prompt says that the session has set itself up.
        let mut stdout = child.0.stdout.take().expect("stdout");
        let mut seen = Vec::new();
        let mut byte = [0u8; 1];
        while !seen.ends_with(b"\n> ") {
            assert_eq!(stdout.read(&mut byte).expect("read"), 1, "no prompt");
            seen.push(byte[0]);
        }

        // SAFETY: `kill` of a child which has not been waited for.
        let rc = unsafe { libc::kill(child.0.id() as libc::pid_t, libc::SIGINT) };
        assert_eq!(rc, 0);

        let mut transcript = Vec::new();
        let status = wait_draining(
            &mut child.0,
            master,
            &mut transcript,
            Duration::from_secs(5),
        );
        // SAFETY: `master` is open, and not used after this.
        unsafe { libc::close(master) };

        assert_eq!(status.expect("still running").signal(), Some(libc::SIGINT));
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
            read_until(master, &mut log, 0, PROMPT_READY, Duration::from_secs(5)),
            "missing initial prompt: {:?}",
            String::from_utf8_lossy(&log)
        );
        assert!(
            String::from_utf8_lossy(&log).contains("(Opt-Enter for a new line, /exit to exit)"),
            "expected Opt-Enter banner: {:?}",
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
                &format!("m123\r\n{PROMPT_READY}"),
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
                &format!("m12\r\n{PROMPT_READY}"),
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
                &format!("m20\r\n{PROMPT_READY}"),
                Duration::from_secs(5)
            ),
            "CRLF paste failed: {:?}",
            String::from_utf8_lossy(&log[mark3..])
        );
        let seg3 = String::from_utf8_lossy(&log[mark3..]).into_owned();
        assert!(
            seg3.contains("m10\r\n"),
            "missing 10 in CRLF paste: {seg3:?}"
        );
        assert!(
            !seg3.contains(&format!("{PROMPT_READY}\r\r\n\x1b[?2004l")),
            "CRLF paste ran a spurious empty entry: {seg3:?}"
        );

        // 4. Ctrl-C leaves typed text visible and starts a new prompt line.
        let mark4 = log.len();
        master_file.write_all(b"abc\x03").unwrap();
        assert!(
            read_until(
                master,
                &mut log,
                mark4,
                "abc\r\r\n\r> \x1b[K",
                Duration::from_secs(5)
            ),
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
                &format!("m42\r\n{PROMPT_READY}"),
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
    fn pty_session_supports_multiline_paste_clusters_words_tab_tall_viewport_and_resize() {
        let (master, slave) = open_pty_size(20, 6);
        let slave_in = unsafe { std::fs::File::from_raw_fd(libc::dup(slave)) };
        let slave_out = unsafe { std::fs::File::from_raw_fd(libc::dup(slave)) };
        let slave_err = unsafe { std::fs::File::from_raw_fd(libc::dup(slave)) };

        let mut child = ChildGuard(
            flan_cmd()
                .arg("--tty=none")
                .stdin(Stdio::from(slave_in))
                .stdout(Stdio::from(slave_out))
                .stderr(Stdio::from(slave_err))
                .spawn()
                .expect("spawn flan in pty"),
        );

        let mut master_file = unsafe { std::fs::File::from_raw_fd(master) };
        let mut log = Vec::new();
        assert!(
            read_until(master, &mut log, 0, PROMPT_READY, Duration::from_secs(5)),
            "missing initial prompt: {:?}",
            String::from_utf8_lossy(&log)
        );

        // 1. Multi-line Opt-Enter + CSI u Shift-Enter + modifyOtherKeys Opt-Enter.
        let m1 = log.len();
        master_file
            .write_all(b"const a = 10\x1b\rconst b = 20\x1b[13;2ua + b\r")
            .unwrap();
        assert!(
            read_until(
                master,
                &mut log,
                m1,
                &format!("m30\r\n{PROMPT_READY}"),
                Duration::from_secs(5)
            ),
            "Opt-Enter multi-line failed: {:?}",
            String::from_utf8_lossy(&log[m1..])
        );

        // 2. Multi-line history edit: recall 3-line entry, move up to line 2, edit `20` -> `25`.
        let m2 = log.len();
        master_file
            .write_all(b"[\x1b\r  1,\x1b[27;3;13~  2\x1b\r]\r")
            .unwrap();
        assert!(
            read_until(
                master,
                &mut log,
                m2,
                &format!("  2\r\n]\r\n{PROMPT_READY}"),
                Duration::from_secs(5)
            ),
            "4-line array entry failed: {:?}",
            String::from_utf8_lossy(&log[m2..])
        );
        let m2b = log.len();
        master_file
            .write_all(b"\x1b[A\x1b[A\x1b[C\x1b[C0\r")
            .unwrap();
        assert!(
            read_until(
                master,
                &mut log,
                m2b,
                &format!("  20\r\n]\r\n{PROMPT_READY}"),
                Duration::from_secs(5)
            ),
            "multi-line history edit failed: {:?}",
            String::from_utf8_lossy(&log[m2b..])
        );

        // 3. Bracketed paste with CRLF, tabs, and non-BMP grapheme clusters.
        let m3 = log.len();
        master_file
            .write_all("\x1b[200~\"🍮a\"\r\n\x1b[201~\x7f\x7f\x7fb\"\r".as_bytes())
            .unwrap();
        assert!(
            read_until(
                master,
                &mut log,
                m3,
                &format!("\"🍮b\"\r\n{PROMPT_READY}"),
                Duration::from_secs(5)
            ),
            "bracketed paste + cluster edit failed: {:?}",
            String::from_utf8_lossy(&log[m3..])
        );

        // 4. Whole grapheme cluster delete (`👩‍🚀` deleted in one Backspace),
        //    manual word deletion with Opt-Backspace (`\x1b\x7f`), and Tab ignored.
        let m4 = log.len();
        master_file
            .write_all("\"a\t👩‍🚀\"\x1b[D\x7f\r".as_bytes())
            .unwrap();
        assert!(
            read_until(
                master,
                &mut log,
                m4,
                &format!("m\"a\"\r\n{PROMPT_READY}"),
                Duration::from_secs(5)
            ),
            "Tab ignore + cluster backspace failed: {:?}",
            String::from_utf8_lossy(&log[m4..])
        );
        let m4b = log.len();
        master_file.write_all(b"1 + foo\x1b\x7f2\r").unwrap();
        assert!(
            read_until(
                master,
                &mut log,
                m4b,
                &format!("m3\r\n{PROMPT_READY}"),
                Duration::from_secs(5)
            ),
            "Opt-Backspace failed: {:?}",
            String::from_utf8_lossy(&log[m4b..])
        );

        // 5. Entry taller than 6-row screen: paste 8 lines, verify viewport caps
        //    at 6 rows while editing and shows all 8 lines when submitted.
        let m5 = log.len();
        master_file
            .write_all(b"\x1b[200~[\n1,\n2,\n3,\n4,\n5,\n6\n]\x1b[201~")
            .unwrap();
        assert!(
            read_until(master, &mut log, m5, "| ]", Duration::from_secs(5)),
            "tall entry viewport draw failed: {:?}",
            String::from_utf8_lossy(&log[m5..])
        );
        let m5b = log.len();
        master_file.write_all(b"\r").unwrap();
        assert!(
            read_until(
                master,
                &mut log,
                m5b,
                &format!("  6\r\n]\r\n{PROMPT_READY}"),
                Duration::from_secs(5)
            ),
            "tall entry submit failed: {:?}",
            String::from_utf8_lossy(&log[m5b..])
        );
        // Full entry was drawn upon submit (including first line `> [`).
        assert!(
            String::from_utf8_lossy(&log[m5b..]).contains("> ["),
            "tall entry did not draw full entry on submit: {:?}",
            String::from_utf8_lossy(&log[m5b..])
        );

        // 6. Window resize (`TIOCSWINSZ` -> `SIGWINCH`) while editing a wrapped
        //    entry redraws immediately for the new width.
        let m6 = log.len();
        master_file.write_all(b"100000 + 200000 + 300000").unwrap();
        assert!(
            read_until(master, &mut log, m6, "300000", Duration::from_secs(5)),
            "pre-resize typing failed: {:?}",
            String::from_utf8_lossy(&log[m6..])
        );
        let m6_resize = log.len();
        let mut ws: libc::winsize = unsafe { std::mem::zeroed() };
        ws.ws_col = 40;
        ws.ws_row = 12;
        assert_eq!(unsafe { libc::ioctl(master, libc::TIOCSWINSZ, &ws) }, 0);
        // Send SIGWINCH explicitly too (some PTY harnesses do not have a foreground
        // process group set up via TIOCSCTTY).
        let pid = child.0.id() as libc::pid_t;
        assert_eq!(unsafe { libc::kill(pid, libc::SIGWINCH) }, 0);
        assert!(
            read_until(
                master,
                &mut log,
                m6_resize,
                "> 100000 + 200000 + 300000\x1b[K",
                Duration::from_secs(5)
            ),
            "SIGWINCH resize redraw failed: {:?}",
            String::from_utf8_lossy(&log[m6_resize..])
        );
        let m6_eval = log.len();
        master_file.write_all(b"\r").unwrap();
        assert!(
            read_until(
                master,
                &mut log,
                m6_eval,
                &format!("m600000\r\n{PROMPT_READY}"),
                Duration::from_secs(5)
            ),
            "post-resize eval failed: {:?}",
            String::from_utf8_lossy(&log[m6_eval..])
        );

        // 7. Trailing input after Ctrl-D in the same write is never evaluated.
        master_file.write_all(b"\x04999 + 1\r").unwrap();
        let status = wait_draining(&mut child.0, master, &mut log, Duration::from_secs(5))
            .expect("flan did not exit on Ctrl-D");
        assert_eq!(status.code(), Some(0));
        assert!(
            !String::from_utf8_lossy(&log).contains("1000\r\n"),
            "trailing input after Ctrl-D was evaluated"
        );
        assert!(
            String::from_utf8_lossy(&log).contains("\x1b[?2004l\x1b[>4;0m"),
            "missing disable terminal modes on exit"
        );

        unsafe {
            libc::close(slave);
        }
        drop(master_file);
    }

    #[test]
    fn pty_session_disables_terminal_modes_on_sigterm() {
        use std::os::unix::process::ExitStatusExt;

        let (master, slave) = open_pty_size(80, 24);
        let slave_in = unsafe { std::fs::File::from_raw_fd(libc::dup(slave)) };
        let slave_out = unsafe { std::fs::File::from_raw_fd(libc::dup(slave)) };
        let slave_err = unsafe { std::fs::File::from_raw_fd(libc::dup(slave)) };

        let mut child = ChildGuard(
            flan_cmd()
                .arg("--tty=none")
                .stdin(Stdio::from(slave_in))
                .stdout(Stdio::from(slave_out))
                .stderr(Stdio::from(slave_err))
                .spawn()
                .expect("spawn flan in pty"),
        );

        let mut log = Vec::new();
        assert!(
            read_until(master, &mut log, 0, PROMPT_READY, Duration::from_secs(5)),
            "missing initial prompt: {:?}",
            String::from_utf8_lossy(&log)
        );

        let mark = log.len();
        let pid = child.0.id() as libc::pid_t;
        assert_eq!(unsafe { libc::kill(pid, libc::SIGTERM) }, 0);
        let status = wait_draining(&mut child.0, master, &mut log, Duration::from_secs(5))
            .expect("flan did not exit on SIGTERM");
        assert_eq!(status.signal(), Some(libc::SIGTERM));
        assert!(
            String::from_utf8_lossy(&log[mark..]).contains("\x1b[?2004l\x1b[>4;0m"),
            "SIGTERM did not disable terminal modes: {:?}",
            String::from_utf8_lossy(&log[mark..])
        );

        let mut after: libc::termios = unsafe { std::mem::zeroed() };
        assert_eq!(unsafe { libc::tcgetattr(slave, &mut after) }, 0);
        assert_ne!(after.c_lflag & libc::ICANON, 0);
        assert_ne!(after.c_lflag & libc::ECHO, 0);

        unsafe {
            libc::close(slave);
            libc::close(master);
        }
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
