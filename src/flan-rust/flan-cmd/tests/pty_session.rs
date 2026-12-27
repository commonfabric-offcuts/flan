//! Integration tests for `flan` CLI `EBADF` handling and interactive PTY
//! session editing, `Ctrl-C`, CRLF paste, and `PENDIN` termios restoration.

#[cfg(unix)]
mod common;

#[cfg(unix)]
mod unix_tests {
    use std::fs::OpenOptions;
    use std::io::{Read, Write};
    use std::os::fd::FromRawFd;
    use std::process::{Child, Command, ExitStatus, Stdio};
    use std::sync::{Mutex, PoisonError};
    use std::time::{Duration, Instant};

    use crate::common::read_rest;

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

    /// An entry whose value is an array of 9 arrays, whose text is within the limits past which a
    /// result is cut short, but is still about 900 kB: some 900 lines, nearly all of them a string
    /// as long as one can be without being cut. So if nothing reads from the terminal, it can hold
    /// only a small part of that, and a `Ctrl-C` comes while it is being printed.
    const LONG_RESULT_ENTRY: &str = concat!(
        "let s = \"x\"; let k = 0; while (k < 10) { s = `${s}${s}`; k += 1 }; ",
        "let r = []; while (r.length < 100) { r = [...r, s] }; ",
        "let rows = []; while (rows.length < 9) { rows = [...rows, r] }; rows",
    );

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

    /// Waits up to `timeout` for `child` to exit, reading from `master_fd` all that it
    /// writes. `slave_fd` is to have been open here all along (see `read_rest()`).
    fn wait_draining(
        child: &mut Child,
        master_fd: libc::c_int,
        slave_fd: libc::c_int,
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
                read_rest(master_fd, slave_fd, transcript);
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
        // SAFETY: `slave` is open, and its duplicate is owned by the `Stdio`.
        let stdin = unsafe { Stdio::from_raw_fd(libc::dup(slave)) };
        let mut child = ChildGuard(
            flan_cmd()
                .stdin(stdin)
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .expect("spawn"),
        );

        // Once the prompt is written, the session has set itself up.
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
            slave,
            &mut transcript,
            Duration::from_secs(5),
        );
        // SAFETY: Both are open, and not used after this.
        unsafe {
            libc::close(slave);
            libc::close(master);
        }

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
        let status = wait_draining(
            &mut child.0,
            master,
            slave,
            &mut log,
            Duration::from_secs(5),
        )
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
        let status = wait_draining(
            &mut child.0,
            master,
            slave,
            &mut log,
            Duration::from_secs(5),
        )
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
        let status = wait_draining(
            &mut child.0,
            master,
            slave,
            &mut log,
            Duration::from_secs(5),
        )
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
            "(program):1:1-29: Cannot write to `stdout`: EBADF.\n"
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
            "(program):1:25-46: Cannot write to `stdout`: EBADF.\n"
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
            "(program):1:25-53: Cannot write to `stdout`: EBADF.\n"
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
            "(stdin): Cannot read: EBADF.\n"
        );
    }

    fn spawn_ctty_session(slave: libc::c_int, extra_args: &[&str], term: &str) -> ChildGuard {
        use std::os::unix::process::CommandExt;

        let slave_in = unsafe { std::fs::File::from_raw_fd(libc::dup(slave)) };
        let slave_out = unsafe { std::fs::File::from_raw_fd(libc::dup(slave)) };
        let slave_err = unsafe { std::fs::File::from_raw_fd(libc::dup(slave)) };

        let mut cmd = flan_cmd();
        cmd.args(extra_args)
            .env("TERM", term)
            .stdin(Stdio::from(slave_in))
            .stdout(Stdio::from(slave_out))
            .stderr(Stdio::from(slave_err));
        // SAFETY: `setsid` and `ioctl(TIOCSCTTY)` are async-signal-safe and
        // establish a controlling terminal on `stdin` so PTY `ISIG` delivers
        // `SIGINT` on `\x03`.
        unsafe {
            cmd.pre_exec(|| {
                if libc::setsid() < 0 {
                    return Err(std::io::Error::last_os_error());
                }
                if libc::ioctl(libc::STDIN_FILENO, libc::TIOCSCTTY as libc::c_ulong, 0) < 0 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
        ChildGuard(cmd.spawn().expect("spawn ctty flan session"))
    }

    #[test]
    fn pty_session_ctrl_z_suspends_with_restored_tty_and_resumes_on_sigcont() {
        use std::os::unix::process::CommandExt;

        // Part 1: Orphaned process group (no parent shell) resumes after the
        // 100 ms fallback timeout and preserves keys sent after Ctrl-Z.
        {
            let (master, slave) = open_pty_size(80, 24);
            let mut child = spawn_ctty_session(slave, &["--tty=none"], "xterm-256color");
            let mut master_file = unsafe { std::fs::File::from_raw_fd(master) };
            let mut log = Vec::new();
            assert!(
                read_until(master, &mut log, 0, PROMPT_READY, Duration::from_secs(5)),
                "missing initial prompt: {:?}",
                String::from_utf8_lossy(&log)
            );

            let mark = log.len();
            master_file.write_all(b"45\x1a6\r").unwrap();
            assert!(
                read_until(
                    master,
                    &mut log,
                    mark,
                    &format!("m456\r\n{PROMPT_READY}"),
                    Duration::from_secs(5)
                ),
                "orphaned Ctrl-Z did not resume and finish entry: {:?}",
                String::from_utf8_lossy(&log[mark..])
            );
            let seg = String::from_utf8_lossy(&log[mark..]).into_owned();
            assert!(
                seg.contains("45\r\r\n"),
                "missing left entry before suspend: {seg:?}"
            );
            assert!(
                seg.contains("\x1b[?2004l\x1b[>4;0m"),
                "missing disable terminal modes on suspend: {seg:?}"
            );

            master_file.write_all(b"\x04").unwrap();
            let status = wait_draining(
                &mut child.0,
                master,
                slave,
                &mut log,
                Duration::from_secs(5),
            )
            .expect("child did not exit");
            assert_eq!(status.code(), Some(0));

            let mut after: libc::termios = unsafe { std::mem::zeroed() };
            assert_eq!(unsafe { libc::tcgetattr(master, &mut after) }, 0);
            assert_ne!(after.c_lflag & libc::ICANON, 0);
            assert_ne!(after.c_lflag & libc::ECHO, 0);
            unsafe { libc::close(slave) };
            drop(master_file);
        }

        // Part 2: Non-orphaned process group (`setpgid(0, 0)` within the parent
        // test's session) genuinely stops on `SIGTSTP` (`WIFSTOPPED`), restores
        // cooked termios and terminal modes while stopped, and resumes cleanly
        // on `SIGCONT` with the entry intact.
        {
            let (master, slave) = open_pty_size(80, 24);
            let slave_in = unsafe { std::fs::File::from_raw_fd(libc::dup(slave)) };
            let slave_out = unsafe { std::fs::File::from_raw_fd(libc::dup(slave)) };
            let slave_err = unsafe { std::fs::File::from_raw_fd(libc::dup(slave)) };

            let mut cmd = flan_cmd();
            cmd.arg("--tty=none")
                .stdin(Stdio::from(slave_in))
                .stdout(Stdio::from(slave_out))
                .stderr(Stdio::from(slave_err));
            // SAFETY: `setpgid(0, 0)` puts the child in its own process group
            // within the parent's session so POSIX does not treat it as orphaned
            // and `kill(0, SIGTSTP)` stops the child instead of being ignored.
            unsafe {
                cmd.pre_exec(|| {
                    if libc::setpgid(0, 0) < 0 {
                        return Err(std::io::Error::last_os_error());
                    }
                    Ok(())
                });
            }
            let mut child = ChildGuard(cmd.spawn().expect("spawn job-controlled flan"));
            let pid = child.0.id() as libc::pid_t;
            let mut master_file = unsafe { std::fs::File::from_raw_fd(master) };
            let mut log = Vec::new();
            assert!(
                read_until(master, &mut log, 0, PROMPT_READY, Duration::from_secs(5)),
                "missing initial prompt: {:?}",
                String::from_utf8_lossy(&log)
            );

            let mark_suspend = log.len();
            master_file.write_all(b"45\x1a").unwrap();

            // Wait until the child stops with SIGTSTP while draining the PTY.
            let deadline = Instant::now() + Duration::from_secs(5);
            let mut stopped_status: libc::c_int = 0;
            let mut stopped = false;
            let mut chunk = [0u8; 512];
            while Instant::now() < deadline {
                let mut pfd = libc::pollfd {
                    fd: master,
                    events: libc::POLLIN,
                    revents: 0,
                };
                if unsafe { libc::poll(&mut pfd, 1, 20) } > 0 && (pfd.revents & libc::POLLIN) != 0 {
                    let n = unsafe { libc::read(master, chunk.as_mut_ptr().cast(), chunk.len()) };
                    if n > 0 {
                        log.extend_from_slice(&chunk[..n as usize]);
                    }
                }
                let rc = unsafe {
                    libc::waitpid(pid, &mut stopped_status, libc::WUNTRACED | libc::WNOHANG)
                };
                if rc == pid {
                    stopped = libc::WIFSTOPPED(stopped_status)
                        && libc::WSTOPSIG(stopped_status) == libc::SIGTSTP;
                    break;
                }
            }
            assert!(
                stopped,
                "expected child to stop with SIGTSTP; status={stopped_status:#x}, log={:?}",
                String::from_utf8_lossy(&log[mark_suspend..])
            );

            // Drain any remaining bytes emitted right before stopping.
            let _ = read_until(
                master,
                &mut log,
                mark_suspend,
                "\x1b[?2004l\x1b[>4;0m",
                Duration::from_secs(2),
            );
            let seg_stop = String::from_utf8_lossy(&log[mark_suspend..]).into_owned();
            assert!(
                seg_stop.contains("45\r\r\n") && seg_stop.contains("\x1b[?2004l\x1b[>4;0m"),
                "expected left entry and disabled modes while stopped: {seg_stop:?}"
            );

            // While stopped, the terminal must be back in cooked mode.
            let mut during: libc::termios = unsafe { std::mem::zeroed() };
            assert_eq!(unsafe { libc::tcgetattr(slave, &mut during) }, 0);
            assert_ne!(
                during.c_lflag & libc::ICANON,
                0,
                "ICANON restored while stopped"
            );
            assert_ne!(
                during.c_lflag & libc::ECHO,
                0,
                "ECHO restored while stopped"
            );
            assert_ne!(
                during.c_lflag & libc::ISIG,
                0,
                "ISIG restored while stopped"
            );

            // Resume with SIGCONT and finish editing the preserved `45` entry.
            let mark_resume = log.len();
            assert_eq!(unsafe { libc::kill(-pid, libc::SIGCONT) }, 0);
            assert!(
                read_until(
                    master,
                    &mut log,
                    mark_resume,
                    "\x1b[?2004h\x1b[>4;1m\r> 45\x1b[K",
                    Duration::from_secs(5)
                ),
                "did not redraw preserved entry after SIGCONT: {:?}",
                String::from_utf8_lossy(&log[mark_resume..])
            );

            let mark_finish = log.len();
            master_file.write_all(b"6\r").unwrap();
            assert!(
                read_until(
                    master,
                    &mut log,
                    mark_finish,
                    &format!("m456\r\n{PROMPT_READY}"),
                    Duration::from_secs(5)
                ),
                "resumed entry evaluation failed: {:?}",
                String::from_utf8_lossy(&log[mark_finish..])
            );

            master_file.write_all(b"\x04").unwrap();
            let status = wait_draining(
                &mut child.0,
                master,
                slave,
                &mut log,
                Duration::from_secs(5),
            )
            .expect("resumed child did not exit");
            assert_eq!(status.code(), Some(0));
            unsafe { libc::close(slave) };
            drop(master_file);
        }
    }

    #[test]
    fn pty_session_ctrl_c_interrupts_eval_and_stdin_read_and_restores_checkpoint() {
        let (master, slave) = open_pty_size(80, 24);
        let mut child = spawn_ctty_session(slave, &["--tty=none"], "xterm-256color");
        let mut master_file = unsafe { std::fs::File::from_raw_fd(master) };
        let mut log = Vec::new();
        assert!(
            read_until(master, &mut log, 0, PROMPT_READY, Duration::from_secs(5)),
            "missing initial prompt: {:?}",
            String::from_utf8_lossy(&log)
        );

        // 1. Set up persistent state and a rewindable reader over stdin.
        let m1 = log.len();
        master_file
            .write_all(
                b"let a = 1; const sIn = new base.RewindableInputStream(stdin); const rIn = dataFormats.string.reader(sIn)\r",
            )
            .unwrap();
        assert!(
            read_until(master, &mut log, m1, PROMPT_READY, Duration::from_secs(5)),
            "setup entry failed: {:?}",
            String::from_utf8_lossy(&log[m1..])
        );

        // 2. Interrupt a tight loop after mutating `a` and writing a partial line.
        let m2 = log.len();
        master_file
            .write_all(b"stdout.printStr(\"spin\"); a = 99; while (true) {}\r")
            .unwrap();
        assert!(
            read_until(master, &mut log, m2, "mspin", Duration::from_secs(5)),
            "loop entry never started: {:?}",
            String::from_utf8_lossy(&log[m2..])
        );
        let m2_int = log.len();
        master_file.write_all(b"\x03").unwrap();
        assert!(
            read_until(
                master,
                &mut log,
                m2_int,
                &format!("Note: Checkpoint restored from before this entry.\r\n{PROMPT_READY}"),
                Duration::from_secs(5)
            ),
            "Ctrl-C did not interrupt infinite loop: {:?}",
            String::from_utf8_lossy(&log[m2_int..])
        );
        let seg2 = String::from_utf8_lossy(&log[m2_int..]).into_owned();
        assert!(
            seg2.contains(
                "\r\nInterrupted.\r\nNote: Checkpoint restored from before this entry.\r\n"
            ),
            "expected newline before Interrupted. after partial output: {seg2:?}"
        );

        // 3. Verify checkpoint restored `a` to 1.
        let m3 = log.len();
        master_file.write_all(b"a\r").unwrap();
        assert!(
            read_until(
                master,
                &mut log,
                m3,
                &format!("m1\r\n{PROMPT_READY}"),
                Duration::from_secs(5)
            ),
            "checkpoint did not restore `a`: {:?}",
            String::from_utf8_lossy(&log[m3..])
        );

        // 4. Rapid double Ctrl-C during eval interrupts once and keeps the session alive.
        let m4 = log.len();
        master_file
            .write_all(b"stdout.printStr(\"burst\"); while (true) {}\r")
            .unwrap();
        assert!(
            read_until(master, &mut log, m4, "mburst", Duration::from_secs(5)),
            "second loop did not start: {:?}",
            String::from_utf8_lossy(&log[m4..])
        );
        let m4_int = log.len();
        master_file.write_all(b"\x03\x03").unwrap();
        assert!(
            read_until(
                master,
                &mut log,
                m4_int,
                &format!("Note: Checkpoint restored from before this entry.\r\n{PROMPT_READY}"),
                Duration::from_secs(5)
            ),
            "rapid double Ctrl-C did not return to prompt: {:?}",
            String::from_utf8_lossy(&log[m4_int..])
        );
        let m4_after = log.len();
        master_file.write_all(b"6 * 7\r").unwrap();
        assert!(
            read_until(
                master,
                &mut log,
                m4_after,
                &format!("m42\r\n{PROMPT_READY}"),
                Duration::from_secs(5)
            ),
            "session did not stay alive after rapid double Ctrl-C: {:?}",
            String::from_utf8_lossy(&log[m4_after..])
        );

        // 5. Interrupt a blocking `rIn.read()` on `stdin`: `rIn` and `sIn`
        //    become `StreamReadStopped`, while plain `stdin` stays open.
        let m5 = log.len();
        master_file
            .write_all(b"stdout.printStr(\"wait\"); rIn.read()\r")
            .unwrap();
        assert!(
            read_until(master, &mut log, m5, "mwait", Duration::from_secs(5)),
            "blocking read did not start: {:?}",
            String::from_utf8_lossy(&log[m5..])
        );
        let m5_int = log.len();
        master_file.write_all(b"\x03").unwrap();
        assert!(
            read_until(
                master,
                &mut log,
                m5_int,
                &format!("Note: Checkpoint restored from before this entry.\r\n{PROMPT_READY}"),
                Duration::from_secs(5)
            ),
            "Ctrl-C did not interrupt blocking stdin read: {:?}",
            String::from_utf8_lossy(&log[m5_int..])
        );

        let m5_r = log.len();
        master_file.write_all(b"rIn.read()\r").unwrap();
        assert!(
            read_until(
                master,
                &mut log,
                m5_r,
                &format!(
                    "Cannot read from this reader of `stdin`: a read of it was stopped. Make a new one.\r\n{PROMPT_READY}"
                ),
                Duration::from_secs(5)
            ),
            "stopped reader did not report StreamReadStopped: {:?}",
            String::from_utf8_lossy(&log[m5_r..])
        );

        let m5_s = log.len();
        master_file.write_all(b"sIn.readByte()\r").unwrap();
        assert!(
            read_until(
                master,
                &mut log,
                m5_s,
                &format!(
                    "Cannot read from this rewindable stream of `stdin`: a read of it was stopped. Make a new one.\r\n{PROMPT_READY}"
                ),
                Duration::from_secs(5)
            ),
            "stopped rewindable stream did not report StreamReadStopped: {:?}",
            String::from_utf8_lossy(&log[m5_s..])
        );

        let m5_new = log.len();
        master_file
            .write_all(
                b"stdout.printStr(\"read2\"); dataFormats.string.reader(new base.RewindableInputStream(stdin)).read()\r",
            )
            .unwrap();
        assert!(
            read_until(master, &mut log, m5_new, "mread2", Duration::from_secs(5)),
            "fresh reader did not start: {:?}",
            String::from_utf8_lossy(&log[m5_new..])
        );
        master_file.write_all(b"hello\r").unwrap();
        assert!(
            read_until(
                master,
                &mut log,
                m5_new,
                &format!("\"hello\"\r\n{PROMPT_READY}"),
                Duration::from_secs(5)
            ),
            "fresh reader over plain stdin failed: {:?}",
            String::from_utf8_lossy(&log[m5_new..])
        );

        // 6. `/help` advertises `interrupt` for `Ctrl-C`.
        let m6 = log.len();
        master_file.write_all(b"/help\r").unwrap();
        assert!(
            read_until(master, &mut log, m6, PROMPT_READY, Duration::from_secs(5)),
            "missing prompt after /help: {:?}",
            String::from_utf8_lossy(&log[m6..])
        );
        assert!(
            String::from_utf8_lossy(&log[m6..])
                .contains("Ctrl-C          Clear entry, interrupt, or press twice to exit"),
            "/help missing interrupt text: {:?}",
            String::from_utf8_lossy(&log[m6..])
        );

        master_file.write_all(b"\x04").unwrap();
        let status = wait_draining(
            &mut child.0,
            master,
            slave,
            &mut log,
            Duration::from_secs(5),
        )
        .expect("child did not exit");
        assert_eq!(status.code(), Some(0));
        unsafe { libc::close(slave) };
        drop(master_file);
    }

    #[test]
    fn pty_session_ctrl_c_interrupts_result_printing_without_restoring_checkpoint() {
        // Test both plain (`--tty=none`) and ANSI-styled (`colorMode: @dark`) output.
        for extra_args in [
            &["--tty=none"][..],
            &["--tty={colorMode:@dark,color:@xterm256,width:80}"][..],
        ] {
            let (master, slave) = open_pty_size(80, 24);
            let mut child = spawn_ctty_session(slave, extra_args, "xterm-256color");
            let mut master_file = unsafe { std::fs::File::from_raw_fd(master) };
            let mut log = Vec::new();
            assert!(
                read_until(master, &mut log, 0, PROMPT_READY, Duration::from_secs(5)),
                "missing initial prompt for {extra_args:?}: {:?}",
                String::from_utf8_lossy(&log)
            );

            let m1 = log.len();
            master_file
                .write_all(format!("let kept = 1; {LONG_RESULT_ENTRY}\r").as_bytes())
                .unwrap();
            // Wait until the result array itself has started streaming (past the echoed entry).
            assert!(
                read_until(master, &mut log, m1, "[\r\n  [", Duration::from_secs(5)),
                "huge array result lines did not stream for {extra_args:?}"
            );
            let m1_int = log.len();
            master_file.write_all(b"\x03").unwrap();
            assert!(
                read_until(
                    master,
                    &mut log,
                    m1_int,
                    &format!("Interrupted while printing.\r\n{PROMPT_READY}"),
                    Duration::from_secs(5)
                ),
                "Ctrl-C did not interrupt result printing for {extra_args:?}: {:?}",
                String::from_utf8_lossy(&log[m1_int..])
            );
            let seg = String::from_utf8_lossy(&log[m1_int..]).into_owned();
            assert!(
                !seg.contains("Checkpoint restored"),
                "interrupted printing must not restore checkpoint: {seg:?}"
            );

            // Both `kept` and `_` from the completed entry remain bound.
            let m2 = log.len();
            master_file
                .write_all(b"(_.length * 1000) + kept\r")
                .unwrap();
            assert!(
                read_until(master, &mut log, m2, PROMPT_READY, Duration::from_secs(5)),
                "missing prompt after `(_.length * 1000) + kept` for {extra_args:?}: {:?}",
                String::from_utf8_lossy(&log[m2..])
            );
            assert!(
                String::from_utf8_lossy(&log[m2..]).contains("9001"),
                "bindings or `_` lost after interrupted print for {extra_args:?}: {:?}",
                String::from_utf8_lossy(&log[m2..])
            );

            master_file.write_all(b"\x04").unwrap();
            let status = wait_draining(
                &mut child.0,
                master,
                slave,
                &mut log,
                Duration::from_secs(5),
            )
            .expect("child did not exit");
            assert_eq!(status.code(), Some(0));
            unsafe { libc::close(slave) };
            drop(master_file);
        }
    }

    #[test]
    fn pty_session_dumb_terminal_ctrl_c_interrupts_eval_and_printing() {
        let (master, slave) = open_pty_size(80, 24);
        let mut child = spawn_ctty_session(slave, &["--tty=none"], "dumb");
        let mut master_file = unsafe { std::fs::File::from_raw_fd(master) };
        let mut log = Vec::new();
        assert!(
            read_until(master, &mut log, 0, "\r\n> ", Duration::from_secs(5)),
            "missing dumb initial prompt: {:?}",
            String::from_utf8_lossy(&log)
        );

        let m1 = log.len();
        master_file.write_all(b"let a = 1\r").unwrap();
        assert!(
            read_until(master, &mut log, m1, "\r\n> ", Duration::from_secs(5)),
            "dumb setup failed"
        );

        // Interrupt infinite loop in TERM=dumb.
        let m2 = log.len();
        master_file
            .write_all(b"stdout.printStr(\"dumb-spin\"); a = 2; while (true) {}\r")
            .unwrap();
        assert!(
            read_until(
                master,
                &mut log,
                m2,
                "\r\ndumb-spin",
                Duration::from_secs(5)
            ),
            "dumb loop did not start: {:?}",
            String::from_utf8_lossy(&log[m2..])
        );
        let m2_int = log.len();
        master_file.write_all(b"\x03").unwrap();
        assert!(
            read_until(
                master,
                &mut log,
                m2_int,
                "Interrupted.\r\nNote: Checkpoint restored from before this entry.\r\n> ",
                Duration::from_secs(5)
            ),
            "dumb Ctrl-C eval interrupt failed: {:?}",
            String::from_utf8_lossy(&log[m2_int..])
        );

        let m3 = log.len();
        master_file.write_all(b"a\r").unwrap();
        assert!(
            read_until(master, &mut log, m3, "\r\n1\r\n> ", Duration::from_secs(5)),
            "dumb checkpoint did not restore `a`: {:?}",
            String::from_utf8_lossy(&log[m3..])
        );

        // Interrupt huge result printing in TERM=dumb.
        let m4 = log.len();
        master_file
            .write_all(format!("{LONG_RESULT_ENTRY}\r").as_bytes())
            .unwrap();
        assert!(
            read_until(master, &mut log, m4, "[\r\n  [", Duration::from_secs(5)),
            "dumb huge array did not start streaming: {:?}",
            String::from_utf8_lossy(&log[m4..])
        );
        let m4_int = log.len();
        master_file.write_all(b"\x03").unwrap();
        assert!(
            read_until(
                master,
                &mut log,
                m4_int,
                "Interrupted while printing.\r\n> ",
                Duration::from_secs(5)
            ),
            "dumb Ctrl-C print interrupt failed: {:?}",
            String::from_utf8_lossy(&log[m4_int..])
        );
        assert!(
            !String::from_utf8_lossy(&log[m4_int..]).contains("Checkpoint restored"),
            "dumb interrupted print must not restore checkpoint"
        );

        let m5 = log.len();
        master_file.write_all(b"_.length\r").unwrap();
        assert!(
            read_until(master, &mut log, m5, "\r\n9\r\n> ", Duration::from_secs(5)),
            "dumb `_` not kept after interrupted print: {:?}",
            String::from_utf8_lossy(&log[m5..])
        );

        master_file.write_all(b"\x04").unwrap();
        let status = wait_draining(
            &mut child.0,
            master,
            slave,
            &mut log,
            Duration::from_secs(5),
        )
        .expect("dumb child did not exit");
        assert_eq!(status.code(), Some(0));
        unsafe { libc::close(slave) };
        drop(master_file);
    }

    #[test]
    fn pty_session_ends_when_program_closes_standard_stream() {
        const STREAMS_REQUIRED: &str = "Exiting: Flan's interactive mode requires all of `stdin`, `stdout`, and `stderr` to be open.";
        const DISABLE_MODES: &str = "\x1b[?2004l\x1b[>4;0m";

        fn run_single_entry(entry: &str, expected_status: i32) -> String {
            let (master, slave) = open_pty();
            let mut baseline: libc::termios = unsafe { std::mem::zeroed() };
            assert_eq!(unsafe { libc::tcgetattr(slave, &mut baseline) }, 0);
            baseline.c_lflag &= !libc::PENDIN;
            assert_eq!(
                unsafe { libc::tcsetattr(slave, libc::TCSAFLUSH, &baseline) },
                0
            );
            assert_eq!(unsafe { libc::tcgetattr(slave, &mut baseline) }, 0);

            let slave_in = unsafe { libc::dup(slave) };
            let slave_out = unsafe { libc::dup(slave) };
            let slave_err = unsafe { libc::dup(slave) };
            assert!(slave_in >= 0 && slave_out >= 0 && slave_err >= 0);

            let mut child = ChildGuard(
                flan_cmd()
                    .arg("--tty=none")
                    .stdin(unsafe { Stdio::from_raw_fd(slave_in) })
                    .stdout(unsafe { Stdio::from_raw_fd(slave_out) })
                    .stderr(unsafe { Stdio::from_raw_fd(slave_err) })
                    .spawn()
                    .expect("spawn flan in PTY"),
            );
            let mut master_file = unsafe { std::fs::File::from_raw_fd(master) };
            let mut log = Vec::new();
            assert!(
                read_until(master, &mut log, 0, PROMPT_READY, Duration::from_secs(5)),
                "did not see initial prompt for `{entry}`: {:?}",
                String::from_utf8_lossy(&log)
            );

            master_file
                .write_all(format!("{entry}\r").as_bytes())
                .unwrap();
            let status = wait_draining(
                &mut child.0,
                master,
                slave,
                &mut log,
                Duration::from_secs(5),
            )
            .unwrap_or_else(|| {
                panic!(
                    "session did not exit for `{entry}`; output={:?}",
                    String::from_utf8_lossy(&log)
                )
            });
            assert_eq!(
                status.code(),
                Some(expected_status),
                "wrong status for `{entry}`; output={:?}",
                String::from_utf8_lossy(&log)
            );

            // Terminal raw mode must be restored on exit.
            let mut after: libc::termios = unsafe { std::mem::zeroed() };
            assert_eq!(unsafe { libc::tcgetattr(slave, &mut after) }, 0);
            assert_eq!(
                after.c_lflag & (libc::ICANON | libc::ECHO | libc::ISIG),
                baseline.c_lflag & (libc::ICANON | libc::ECHO | libc::ISIG),
                "termios not restored after `{entry}`"
            );

            unsafe { libc::close(slave) };
            drop(master_file);

            let text = String::from_utf8_lossy(&log).replace("\r\n", "\n");
            text.rsplit(DISABLE_MODES).next().unwrap_or("").to_string()
        }

        assert_eq!(
            run_single_entry("stdin.close()", 1),
            format!("{STREAMS_REQUIRED} `stdin` is now closed.\n")
        );
        assert_eq!(
            run_single_entry("stdout.close()", 1),
            format!("{STREAMS_REQUIRED} `stdout` is now closed.\n")
        );
        assert_eq!(
            run_single_entry("stdout.close(); 7", 1),
            format!(
                "Cannot write to `stdout`: it is closed.\n{STREAMS_REQUIRED} `stdout` is now closed.\n"
            )
        );
        assert_eq!(
            run_single_entry("stdout.close(); stdin.close()", 1),
            format!("{STREAMS_REQUIRED} `stdin` and `stdout` are now closed.\n")
        );
        assert_eq!(run_single_entry("stderr.close()", 1), "");
        assert_eq!(run_single_entry("stderr.close(); 7", 1), "7\n");
        assert_eq!(run_single_entry("stderr.close(); [1][@x]", 1), "");
        assert_eq!(
            run_single_entry("stdin.close(); stdout.close(); stderr.close()", 1),
            ""
        );
        assert_eq!(
            run_single_entry("stdout.printStr(\"a\"); stdout.close(); [1][@x]", 1),
            format!(
                "a\n(entry #1):1:39-45: Index must be an `Int`; got a value of class `Symbol`.\n{STREAMS_REQUIRED} `stdout` is now closed.\n"
            )
        );
        assert_eq!(
            run_single_entry("stdout.close(); intrinsics.exit.break(3)", 3),
            ""
        );

        // `Ctrl-C` after `stdin.close()` prints interrupt + checkpoint note,
        // then exits with status 1 and the closed-stream message.
        use std::os::unix::process::CommandExt;
        let (master, slave) = open_pty();
        let slave_in = unsafe { libc::dup(slave) };
        let slave_out = unsafe { libc::dup(slave) };
        let slave_err = unsafe { libc::dup(slave) };
        let mut cmd = flan_cmd();
        cmd.arg("--tty=none")
            .stdin(unsafe { Stdio::from_raw_fd(slave_in) })
            .stdout(unsafe { Stdio::from_raw_fd(slave_out) })
            .stderr(unsafe { Stdio::from_raw_fd(slave_err) });
        // SAFETY: `setsid` + `TIOCSCTTY` makes the PTY slave the child's
        // controlling terminal so `\x03` delivers `SIGINT` to it.
        unsafe {
            cmd.pre_exec(|| {
                if libc::setsid() < 0 {
                    return Err(std::io::Error::last_os_error());
                }
                if libc::ioctl(0, libc::TIOCSCTTY as libc::c_ulong, 0) < 0 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
        let mut child = ChildGuard(cmd.spawn().expect("spawn flan in PTY"));
        let mut master_file = unsafe { std::fs::File::from_raw_fd(master) };
        let mut log = Vec::new();
        assert!(read_until(
            master,
            &mut log,
            0,
            PROMPT_READY,
            Duration::from_secs(5)
        ));
        let mark = log.len();
        master_file
            .write_all(
                b"stdin.close(); stdout.printStr(\"sp\"); stdout.printStr(\"in\\n\"); while (true) {}\r",
            )
            .unwrap();
        assert!(
            read_until(master, &mut log, mark, "spin\r\n", Duration::from_secs(5)),
            "did not see spin output: {:?}",
            String::from_utf8_lossy(&log[mark..])
        );
        master_file.write_all(b"\x03").unwrap();
        let status = wait_draining(
            &mut child.0,
            master,
            slave,
            &mut log,
            Duration::from_secs(5),
        )
        .expect("Ctrl-C session did not exit");
        assert_eq!(status.code(), Some(1));
        let text = String::from_utf8_lossy(&log).replace("\r\n", "\n");
        assert!(
            text.contains(&format!(
                "Interrupted.\nNote: Checkpoint restored from before this entry.\n{STREAMS_REQUIRED} `stdin` is now closed.\n"
            )),
            "unexpected Ctrl-C closed-stream output: {text:?}"
        );
        unsafe { libc::close(slave) };
        drop(master_file);
    }
}
