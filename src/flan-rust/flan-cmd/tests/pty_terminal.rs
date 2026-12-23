#![cfg(unix)]

use std::io;
use std::mem::MaybeUninit;
use std::os::fd::{FromRawFd, RawFd};
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

const TERMINAL_QUERY: &[u8] = b"\x1b]11;?\x07\x1b[c";
const PROMPT_READY: &[u8] = b"\x1b[?2004h\x1b[>4;1m\r> \x1b[K";
const DARK_INT_123: &str = "\x1b[38;5;104m123\x1b[0m";
const LIGHT_INT_123: &str = "\x1b[38;5;4m123\x1b[0m";
const DARK_INT_11: &str = "\x1b[38;5;104m11\x1b[0m";

/// Held while a pseudo-terminal is opened: on macOS, `openpty` fails now and then
/// where two threads, as of two tests, call it at once.
static OPENING_PTY: Mutex<()> = Mutex::new(());

/// Opens a pseudo-terminal of 80 columns and 24 rows, and returns its master and
/// its slave.
fn open_pty() -> (RawFd, RawFd) {
    let mut master: libc::c_int = -1;
    let mut slave: libc::c_int = -1;
    let mut ws: libc::winsize = unsafe { std::mem::zeroed() };
    ws.ws_row = 24;
    ws.ws_col = 80;

    let _opening = OPENING_PTY.lock().unwrap_or_else(PoisonError::into_inner);
    // SAFETY: `openpty` writes valid file descriptors into `master`/`slave`.
    // Pass a raw pointer because `winp` is `*mut winsize` on macOS and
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
    assert_eq!(rc, 0, "openpty failed: {}", io::Error::last_os_error());
    (master, slave)
}

struct PtySession {
    master: RawFd,
    orig_lflag: libc::tcflag_t,
    child: Child,
    buf: Vec<u8>,
}

impl PtySession {
    fn spawn(args: &[&str]) -> Self {
        Self::spawn_with_term(args, "xterm-256color")
    }

    fn spawn_with_term(args: &[&str], term: &str) -> Self {
        let (master, slave) = open_pty();

        // Clear any initial `PENDIN` and record the baseline `c_lflag`.
        let mut orig: libc::termios = unsafe { std::mem::zeroed() };
        assert_eq!(unsafe { libc::tcgetattr(slave, &mut orig) }, 0);
        orig.c_lflag &= !libc::PENDIN;
        assert_eq!(unsafe { libc::tcsetattr(slave, libc::TCSAFLUSH, &orig) }, 0);
        assert_eq!(unsafe { libc::tcgetattr(slave, &mut orig) }, 0);

        // Make master non-blocking for `select()`-driven reads.
        // SAFETY: `master` is a valid open descriptor.
        let flags = unsafe { libc::fcntl(master, libc::F_GETFL) };
        assert!(flags >= 0, "fcntl(F_GETFL) failed");
        assert_eq!(
            unsafe { libc::fcntl(master, libc::F_SETFL, flags | libc::O_NONBLOCK) },
            0,
            "fcntl(F_SETFL) failed"
        );

        // Duplicate slave for stdin/stdout/stderr so `Command` closes them cleanly.
        let slave_in = unsafe { libc::dup(slave) };
        let slave_out = unsafe { libc::dup(slave) };
        let slave_err = unsafe { libc::dup(slave) };
        assert!(slave_in >= 0 && slave_out >= 0 && slave_err >= 0);
        unsafe { libc::close(slave) };

        let mut cmd = Command::new(env!("CARGO_BIN_EXE_flan"));
        cmd.args(args)
            .env("TERM", term)
            .env_remove("COLORTERM")
            .env_remove("NO_COLOR")
            .env_remove("FLAN_TTY")
            .stdin(unsafe { Stdio::from_raw_fd(slave_in) })
            .stdout(unsafe { Stdio::from_raw_fd(slave_out) })
            .stderr(unsafe { Stdio::from_raw_fd(slave_err) });

        // SAFETY: `pre_exec` runs async-signal-safe signal reset, `setsid`, and
        // `ioctl(TIOCSCTTY)` in the forked child so `/dev/tty` opens the PTY
        // slave and signals are delivered even if the test runner inherited
        // them ignored or blocked.
        unsafe {
            cmd.pre_exec(|| {
                let mut set: libc::sigset_t = std::mem::zeroed();
                libc::sigemptyset(&mut set);
                for sig in [libc::SIGINT, libc::SIGTERM, libc::SIGHUP] {
                    libc::signal(sig, libc::SIG_DFL);
                    libc::sigaddset(&mut set, sig);
                }
                libc::sigprocmask(libc::SIG_UNBLOCK, &set, std::ptr::null_mut());
                if libc::setsid() < 0 {
                    return Err(io::Error::last_os_error());
                }
                if libc::ioctl(0, libc::TIOCSCTTY as libc::c_ulong, 0) < 0 {
                    return Err(io::Error::last_os_error());
                }
                Ok(())
            });
        }

        let child = cmd.spawn().expect("spawn flan in PTY");
        Self {
            master,
            orig_lflag: orig.c_lflag,
            child,
            buf: Vec::new(),
        }
    }

    fn send_signal(&self, sig: libc::c_int) {
        let pid = self.child.id() as libc::pid_t;
        assert_eq!(
            unsafe { libc::kill(pid, sig) },
            0,
            "kill({pid}, {sig}) failed: {}",
            io::Error::last_os_error()
        );
    }

    fn tty_lflag(&self) -> libc::tcflag_t {
        let mut cur: libc::termios = unsafe { std::mem::zeroed() };
        assert_eq!(
            unsafe { libc::tcgetattr(self.master, &mut cur) },
            0,
            "tcgetattr(master) failed: {}",
            io::Error::last_os_error()
        );
        cur.c_lflag
    }

    fn write_all(&self, mut data: &[u8]) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while !data.is_empty() {
            let n = unsafe { libc::write(self.master, data.as_ptr().cast(), data.len()) };
            if n > 0 {
                data = &data[n as usize..];
                continue;
            }
            let err = io::Error::last_os_error();
            if err.raw_os_error() == Some(libc::EINTR) {
                continue;
            }
            if err.raw_os_error() == Some(libc::EAGAIN)
                || err.raw_os_error() == Some(libc::EWOULDBLOCK)
            {
                assert!(Instant::now() < deadline, "timed out writing to PTY master");
                std::thread::sleep(Duration::from_millis(5));
                continue;
            }
            panic!("write to PTY master failed: {err}");
        }
    }

    fn read_once(&mut self, timeout: Duration) -> Option<usize> {
        let mut fds = MaybeUninit::<libc::fd_set>::zeroed();
        let fds = unsafe {
            let ptr = fds.as_mut_ptr();
            libc::FD_ZERO(ptr);
            libc::FD_SET(self.master, ptr);
            fds.assume_init_mut()
        };
        let mut tv = libc::timeval {
            tv_sec: timeout.as_secs() as libc::time_t,
            tv_usec: timeout.subsec_micros() as libc::suseconds_t,
        };
        let rc = unsafe {
            libc::select(
                self.master + 1,
                fds,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut tv,
            )
        };
        if rc <= 0 {
            return Some(0);
        }
        let mut tmp = [0u8; 4096];
        let n = unsafe { libc::read(self.master, tmp.as_mut_ptr().cast(), tmp.len()) };
        if n > 0 {
            self.buf.extend_from_slice(&tmp[..n as usize]);
            Some(n as usize)
        } else if n == 0 {
            None
        } else {
            let raw = io::Error::last_os_error().raw_os_error();
            if raw == Some(libc::EIO) {
                // Linux reports PTY slave close as EIO.
                None
            } else if raw == Some(libc::EINTR)
                || raw == Some(libc::EAGAIN)
                || raw == Some(libc::EWOULDBLOCK)
            {
                Some(0)
            } else {
                None
            }
        }
    }

    fn read_until(&mut self, needle: &[u8], timeout: Duration) {
        self.read_until_from(0, needle, timeout);
    }

    fn read_until_from(&mut self, from: usize, needle: &[u8], timeout: Duration) {
        let deadline = Instant::now() + timeout;
        while !find_subslice(&self.buf[from..], needle) {
            let Some(rem) = deadline.checked_duration_since(Instant::now()) else {
                panic!(
                    "timed out waiting for {:?} in PTY output: {:?}",
                    String::from_utf8_lossy(needle),
                    String::from_utf8_lossy(&self.buf[from..])
                );
            };
            if self.read_once(rem.min(Duration::from_millis(50))).is_none() {
                break;
            }
        }
        assert!(
            find_subslice(&self.buf[from..], needle),
            "PTY closed before seeing {:?}; got: {:?}",
            String::from_utf8_lossy(needle),
            String::from_utf8_lossy(&self.buf[from..])
        );
    }

    fn wait_exit_keeping_pty(&mut self, timeout: Duration) -> (ExitStatus, String) {
        let deadline = Instant::now() + timeout;
        loop {
            if let Some(status) = self.child.try_wait().expect("try_wait") {
                // Drain any buffered bytes remaining on the master side.
                while let Some(n) = self.read_once(Duration::from_millis(20)) {
                    if n == 0 {
                        break;
                    }
                }
                let text = String::from_utf8_lossy(&self.buf).into_owned();
                return (status, text);
            }
            if Instant::now() >= deadline {
                let _ = self.child.kill();
                let _ = self.child.wait();
                panic!(
                    "child did not exit within {timeout:?}; output so far: {:?}",
                    String::from_utf8_lossy(&self.buf)
                );
            }
            let _ = self.read_once(Duration::from_millis(20));
        }
    }

    fn wait_exit(mut self, timeout: Duration) -> (ExitStatus, String) {
        self.wait_exit_keeping_pty(timeout)
    }
}

impl Drop for PtySession {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        unsafe { libc::close(self.master) };
    }
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> bool {
    if needle.is_empty() {
        return true;
    }
    haystack.windows(needle.len()).any(|w| w == needle)
}

#[test]
fn eval_reads_dark_and_light_osc11_replies_in_pty() {
    // Dark terminal reply (ST terminator).
    let start = Instant::now();
    let mut dark = PtySession::spawn(&["--eval", "123"]);
    dark.read_until(TERMINAL_QUERY, Duration::from_secs(5));
    dark.write_all(b"\x1b]11;rgb:1010/1010/1010\x1b\\\x1b[?62;c");
    let (status, out) = dark.wait_exit(Duration::from_secs(5));
    assert!(
        status.success(),
        "dark eval failed: {status:?}, out={out:?}"
    );
    assert!(
        start.elapsed() < Duration::from_secs(2),
        "dark reply should not wait for timeout; elapsed={:?}",
        start.elapsed()
    );
    assert!(
        out.contains(DARK_INT_123),
        "expected dark palette 123, got: {out:?}"
    );
    assert!(
        !out.contains("rgb:1010"),
        "OSC 11 reply must not echo to output: {out:?}"
    );

    // Light terminal reply (BEL terminator).
    let mut light = PtySession::spawn(&["--eval", "123"]);
    light.read_until(TERMINAL_QUERY, Duration::from_secs(5));
    light.write_all(b"\x1b]11;rgb:ffff/ffff/ffff\x07\x1b[?62;c");
    let (status, out) = light.wait_exit(Duration::from_secs(5));
    assert!(
        status.success(),
        "light eval failed: {status:?}, out={out:?}"
    );
    assert!(
        out.contains(LIGHT_INT_123),
        "expected light palette 123, got: {out:?}"
    );
}

#[test]
fn eval_waits_one_second_and_falls_back_to_light_on_silent_pty() {
    let mut silent = PtySession::spawn(&["--eval", "123"]);
    silent.read_until(TERMINAL_QUERY, Duration::from_secs(5));
    let query_seen = Instant::now();
    let (status, out) = silent.wait_exit(Duration::from_secs(5));
    let elapsed = query_seen.elapsed();
    assert!(
        status.success(),
        "silent eval failed: {status:?}, out={out:?}"
    );
    assert!(
        elapsed >= Duration::from_millis(850) && elapsed < Duration::from_secs(3),
        "expected ~1s timeout on silent PTY, got {elapsed:?}"
    );
    assert!(
        out.contains(LIGHT_INT_123),
        "expected light palette fallback, got: {out:?}"
    );
}

#[test]
fn interactive_session_warms_before_banner_styles_output_and_keeps_typeahead() {
    let mut pty = PtySession::spawn(&[]);
    pty.read_until(TERMINAL_QUERY, Duration::from_secs(5));
    // Verify the banner has not been written yet while waiting on OSC 11.
    assert!(
        !find_subslice(&pty.buf, b"flan "),
        "OSC 11 query must happen before banner; got: {:?}",
        String::from_utf8_lossy(&pty.buf)
    );
    // Send typed-ahead `"10 * "` interleaved with dark OSC 11 + DA1 replies.
    pty.write_all(b"10 * \x1b]11;rgb:1010/1010/1010\x1b\\\x1b[?62;c");
    pty.read_until(b"> \x1b[K10 * ", Duration::from_secs(5));

    // Finish the expression and submit.
    let mark = pty.buf.len();
    pty.write_all(b"1 + 1\r");
    pty.read_until_from(mark, DARK_INT_11.as_bytes(), Duration::from_secs(5));
    pty.read_until_from(mark, PROMPT_READY, Duration::from_secs(5));

    pty.write_all(b"/exit\r");
    let (status, out) = pty.wait_exit(Duration::from_secs(5));
    assert!(status.success(), "session failed: {status:?}, out={out:?}");
    assert!(
        !out.contains("Unexpected character"),
        "reply bytes leaked into session input: {out:?}"
    );
}

#[test]
fn interactive_session_preserves_three_pasted_lines_during_query() {
    let mut pty = PtySession::spawn(&[]);
    pty.read_until(TERMINAL_QUERY, Duration::from_secs(5));
    // Interleave three pasted lines with the OSC 11 and DA1 replies.
    pty.write_all(b"1\n\x1b]11;rgb:1010/1010/1010\x1b\\2\n3\n\x1b[?62;c");
    pty.read_until(
        b"\x1b[38;5;104m3\x1b[0m\r\n\x1b[?2004h\x1b[>4;1m\r> \x1b[K",
        Duration::from_secs(5),
    );

    pty.write_all(b"/exit\r");
    let (status, out) = pty.wait_exit(Duration::from_secs(5));
    assert!(status.success(), "session failed: {status:?}, out={out:?}");
    assert!(
        out.contains("\x1b[38;5;104m1\x1b[0m"),
        "missing styled 1 in: {out:?}"
    );
    assert!(
        out.contains("\x1b[38;5;104m2\x1b[0m"),
        "missing styled 2 in: {out:?}"
    );
    assert!(
        out.contains("\x1b[38;5;104m3\x1b[0m"),
        "missing styled 3 in: {out:?}"
    );
}

#[test]
fn signals_during_color_query_restore_termios_in_batch_and_interactive_modes() {
    let required = libc::ECHO | libc::ICANON | libc::ISIG;

    // 1. Batch `--eval` killed by SIGTERM while waiting for OSC 11 / DA1 replies.
    let mut batch_term = PtySession::spawn(&["--eval", "123"]);
    batch_term.read_until(TERMINAL_QUERY, Duration::from_secs(5));
    assert_eq!(
        batch_term.tty_lflag() & required,
        0,
        "expected raw mode while waiting on color query"
    );
    batch_term.send_signal(libc::SIGTERM);
    let (status, _) = batch_term.wait_exit_keeping_pty(Duration::from_secs(5));
    assert_eq!(status.signal(), Some(libc::SIGTERM));
    let after = batch_term.tty_lflag();
    assert_eq!(
        after & required,
        required,
        "batch SIGTERM left terminal raw: after={after:#x}"
    );
    assert_eq!(
        after, batch_term.orig_lflag,
        "batch SIGTERM changed c_lflag: before={:#x} after={after:#x}",
        batch_term.orig_lflag
    );

    // 2. Batch `--eval` killed by SIGINT preserves interrupt exit and restores terminal.
    let mut batch_int = PtySession::spawn(&["--eval", "123"]);
    batch_int.read_until(TERMINAL_QUERY, Duration::from_secs(5));
    assert_eq!(
        batch_int.tty_lflag() & required,
        0,
        "expected raw mode while waiting on color query"
    );
    batch_int.send_signal(libc::SIGINT);
    let (status, _) = batch_int.wait_exit_keeping_pty(Duration::from_secs(5));
    assert_eq!(status.signal(), Some(libc::SIGINT));
    let after = batch_int.tty_lflag();
    assert_eq!(
        after & required,
        required,
        "batch SIGINT left terminal raw: after={after:#x}"
    );
    assert_eq!(
        after, batch_int.orig_lflag,
        "batch SIGINT changed c_lflag: before={:#x} after={after:#x}",
        batch_int.orig_lflag
    );

    // 3. Interactive session killed by SIGTERM during pre-banner `styles.warm()` query.
    let mut repl_term = PtySession::spawn(&[]);
    repl_term.read_until(TERMINAL_QUERY, Duration::from_secs(5));
    assert_eq!(
        repl_term.tty_lflag() & required,
        0,
        "expected raw mode while waiting on color query"
    );
    repl_term.send_signal(libc::SIGTERM);
    let (status, _) = repl_term.wait_exit_keeping_pty(Duration::from_secs(5));
    assert_eq!(status.signal(), Some(libc::SIGTERM));
    let after = repl_term.tty_lflag();
    assert_eq!(
        after & required,
        required,
        "interactive SIGTERM left terminal raw: after={after:#x}"
    );
    // 4. Interactive session killed by SIGINT during pre-banner `styles.warm()`
    //    query exits by SIGINT (status 130 in shell) and restores terminal.
    let mut repl_int = PtySession::spawn(&[]);
    repl_int.read_until(TERMINAL_QUERY, Duration::from_secs(5));
    assert_eq!(
        repl_int.tty_lflag() & required,
        0,
        "expected raw mode while waiting on color query"
    );
    repl_int.send_signal(libc::SIGINT);
    let (status, _) = repl_int.wait_exit_keeping_pty(Duration::from_secs(5));
    assert_eq!(status.signal(), Some(libc::SIGINT));
    let after = repl_int.tty_lflag();
    assert_eq!(
        after & required,
        required,
        "interactive pre-banner SIGINT left terminal raw: after={after:#x}"
    );
    assert_eq!(
        after, repl_int.orig_lflag,
        "interactive pre-banner SIGINT changed c_lflag: before={:#x} after={after:#x}",
        repl_int.orig_lflag
    );
}

#[test]
fn interactive_session_preserves_typeahead_when_reply_arrives_in_pieces() {
    let dark_10 = "\x1b[38;5;104m10\x1b[0m";
    let osc = b"\x1b]11;rgb:1010/1010/1010\x1b\\";
    let da1 = b"\x1b[?62;c";

    for iter in 0..8 {
        let mut pty = PtySession::spawn(&[]);
        pty.read_until(TERMINAL_QUERY, Duration::from_secs(5));
        for chunk in osc.chunks(3) {
            pty.write_all(chunk);
            std::thread::sleep(Duration::from_millis(2));
        }
        // Type `5 + 5\r` right after the first reply (before DA1 finishes) on
        // even runs, and right after DA1 finishes on odd runs.
        if iter % 2 == 0 {
            pty.write_all(b"5 + 5\r");
            for chunk in da1.chunks(3) {
                pty.write_all(chunk);
                std::thread::sleep(Duration::from_millis(2));
            }
        } else {
            for chunk in da1.chunks(3) {
                pty.write_all(chunk);
                std::thread::sleep(Duration::from_millis(2));
            }
            pty.write_all(b"5 + 5\r");
        }
        let expected = format!("{dark_10}\r\n\x1b[?2004h\x1b[>4;1m\r> \x1b[K");
        pty.read_until(expected.as_bytes(), Duration::from_secs(5));
        pty.write_all(b"/exit\r");
        let (status, out) = pty.wait_exit(Duration::from_secs(5));
        assert!(
            status.success(),
            "iter {iter} failed: {status:?}, out={out:?}"
        );
        let banner_pos = out
            .find("flan ")
            .unwrap_or_else(|| panic!("iter {iter}: missing banner in {out:?}"));
        assert!(
            !out[..banner_pos].contains("5 + 5"),
            "iter {iter}: typed input was echoed before the banner: {out:?}"
        );
    }
}

#[test]
fn eval_does_not_echo_input_typed_as_reply_ends() {
    let osc = b"\x1b]11;rgb:1010/1010/1010\x1b\\";
    let da1 = b"\x1b[?62;c";

    for iter in 0..6 {
        let mut pty = PtySession::spawn(&["--eval", "123"]);
        pty.read_until(TERMINAL_QUERY, Duration::from_secs(5));
        for chunk in osc.chunks(4) {
            pty.write_all(chunk);
            std::thread::sleep(Duration::from_millis(2));
        }
        if iter % 2 == 0 {
            let mut tail = Vec::from(da1);
            tail.extend_from_slice(b"5 + 5\r");
            pty.write_all(&tail);
        } else {
            pty.write_all(da1);
            pty.write_all(b"5 + 5\r");
        }
        let (status, out) = pty.wait_exit_keeping_pty(Duration::from_secs(5));
        assert!(
            status.success(),
            "iter {iter} failed: {status:?}, out={out:?}"
        );
        assert!(
            out.contains(DARK_INT_123),
            "iter {iter}: missing styled 123 in {out:?}"
        );
        assert!(
            !out.contains("5 + 5"),
            "iter {iter}: input typed as reply ended was echoed in --eval: {out:?}"
        );
        let after = pty.tty_lflag();
        assert_eq!(
            after, pty.orig_lflag,
            "iter {iter}: eval query left termios c_lflag changed: before={:#x} after={after:#x}",
            pty.orig_lflag
        );
    }
}

#[test]
fn program_writes_query_terminal_and_apply_stream_styles_in_batch_and_session() {
    // Batch `--eval`: program's own `debug.write(stdout, ...)` triggers the
    // OSC 11 query and styles its output with the detected dark palette.
    let mut pty = PtySession::spawn(&[
        "--eval",
        "import { debug } from core:dataFormats; debug.write(stdout, [1, \"x\"], layout: @compact)",
    ]);
    pty.read_until(TERMINAL_QUERY, Duration::from_secs(5));
    pty.write_all(b"\x1b]11;rgb:1010/1010/1010\x1b\\\x1b[?62;c");
    let (status, out) = pty.wait_exit(Duration::from_secs(5));
    assert!(
        status.success(),
        "batch program write failed: {status:?}, out={out:?}"
    );
    assert!(
        out.contains("[\x1b[38;5;104m1\x1b[0m,\x1b[38;5;2m\"x\"\x1b[0m]"),
        "expected styled program write output, got: {out:?}"
    );

    // Interactive session: `dataFormats.debug.write(stdout, ...)` reuses the
    // warmed dark palette without re-querying.
    let mut repl = PtySession::spawn(&[]);
    repl.read_until(TERMINAL_QUERY, Duration::from_secs(5));
    repl.write_all(b"\x1b]11;rgb:1010/1010/1010\x1b\\\x1b[?62;c");
    repl.read_until(PROMPT_READY, Duration::from_secs(5));
    let mark = repl.buf.len();
    repl.write_all(b"dataFormats.debug.write(stdout, [1, \"x\"], layout: @compact)\r");
    repl.read_until_from(
        mark,
        b"[\x1b[38;5;104m1\x1b[0m,\x1b[38;5;2m\"x\"\x1b[0m]",
        Duration::from_secs(5),
    );
    repl.read_until_from(mark, PROMPT_READY, Duration::from_secs(5));
    repl.write_all(b"/exit\r");
    let (status, out) = repl.wait_exit(Duration::from_secs(5));
    assert!(
        status.success(),
        "session program write failed: {status:?}, out={out:?}"
    );
    assert_eq!(
        out.matches("\x1b]11;?").count(),
        1,
        "session should query terminal only once, got: {out:?}"
    );
}

#[test]
fn eval_query_restores_exact_termios_without_pendin() {
    let mut pty = PtySession::spawn(&["--eval", "1"]);
    pty.read_until(TERMINAL_QUERY, Duration::from_secs(5));
    pty.write_all(b"\x1b]11;rgb:1010/1010/1010\x1b\\\x1b[?62;c");
    let (status, out) = pty.wait_exit_keeping_pty(Duration::from_secs(5));
    assert!(status.success(), "eval failed: {status:?}, out={out:?}");
    let after = pty.tty_lflag();
    assert_eq!(
        after, pty.orig_lflag,
        "eval OSC 11 query left termios c_lflag changed (e.g. PENDIN): before={:#x} after={after:#x}",
        pty.orig_lflag
    );
}

#[test]
fn interactive_session_leaves_a_dumb_terminal_in_line_mode() {
    let mut pty = PtySession::spawn_with_term(&[], "dumb");
    pty.read_until(b"\r\n> ", Duration::from_secs(5));
    assert_eq!(pty.tty_lflag() & libc::ICANON, libc::ICANON);

    // The terminal's line mode does the backspacing, and `Opt-Enter` is
    // `Enter`. `Ctrl-C` drops what was typed, and gives the hint each time.
    for (typed, answer) in [
        (&b"1 + 9\x7f2\r"[..], &b"\r\n3\r\n> "[..]),
        (b"20\x1b\r", b"\r\n20\r\n> "),
        (b"typed\x03", b"/exit)\r\n> "),
        (b"30 + 4\r", b"\r\n34\r\n> "),
        (b"\x03", b"/exit)\r\n> "),
    ] {
        let mark = pty.buf.len();
        pty.write_all(typed);
        pty.read_until_from(mark, answer, Duration::from_secs(5));
    }

    pty.write_all(b"\x03");
    let (status, out) = pty.wait_exit(Duration::from_secs(5));
    assert!(status.success(), "expected exit 0: {status:?}, out={out:?}");
    assert!(!out.contains('\x1b'), "expected no escapes: {out:?}");
}

#[test]
fn interactive_session_follows_late_terminal_reply_rule() {
    // 1. Text before and after a late reply survives (`10 * ` + reply + `1 + 1` -> `11`),
    //    and `/exit` after a late reply exits 0.
    let mut pty = PtySession::spawn(&[]);
    pty.read_until(TERMINAL_QUERY, Duration::from_secs(5));
    // Finish initial query normally (dark mode) and wait for prompt.
    pty.write_all(b"\x1b]11;rgb:1010/1010/1010\x1b\\\x1b[?62;c");
    pty.read_until(PROMPT_READY, Duration::from_secs(5));

    // Late OSC 11 + DA1 split across 3 pieces (5 ms apart) between `10 * ` and `1 + 1\r`.
    let mark_ok = pty.buf.len();
    pty.write_all(b"10 * ");
    pty.write_all(b"\x1b]11;rgb:10");
    std::thread::sleep(Duration::from_millis(5));
    pty.write_all(b"10/1010/1010\x1b\\");
    std::thread::sleep(Duration::from_millis(5));
    pty.write_all(b"\x1b[?62;c1 + 1\r");
    pty.read_until_from(mark_ok, DARK_INT_11.as_bytes(), Duration::from_secs(5));
    pty.read_until_from(mark_ok, PROMPT_READY, Duration::from_secs(5));

    // Over-64-char late reply is read as typed (appears in prompt echo / syntax error).
    let over64 = format!("\x1b]11;{}\x07\r", "a".repeat(59));
    let mark_over = pty.buf.len();
    pty.write_all(over64.as_bytes());
    pty.read_until_from(mark_over, b"]11;", Duration::from_secs(5));
    pty.read_until_from(mark_over, PROMPT_READY, Duration::from_secs(5));

    // Late reply with a gap > 25 ms (60 ms) is read as typed.
    let mark_slow = pty.buf.len();
    pty.write_all(b"\x1b]11;rgb:");
    std::thread::sleep(Duration::from_millis(60));
    pty.write_all(b"ffff/ffff/ffff\x07\r");
    pty.read_until_from(mark_slow, b"rgb:ffff", Duration::from_secs(5));
    pty.read_until_from(mark_slow, PROMPT_READY, Duration::from_secs(5));

    // Late reply immediately followed by `/exit` exits 0.
    pty.write_all(b"\x1b]11;rgb:1010/1010/1010\x07\x1b[?62;c/exit\r");
    let (status, out) = pty.wait_exit(Duration::from_secs(5));
    assert!(
        status.success(),
        "late reply + /exit failed: {status:?}, out={out:?}"
    );
}

#[test]
fn interactive_session_filters_late_da1_reply_when_stdout_is_piped() {
    use std::io::Read;

    let (master, slave) = open_pty();

    let flags = unsafe { libc::fcntl(master, libc::F_GETFL) };
    assert!(flags >= 0);
    assert_eq!(
        unsafe { libc::fcntl(master, libc::F_SETFL, flags | libc::O_NONBLOCK) },
        0
    );

    let slave_in = unsafe { libc::dup(slave) };
    let slave_err = unsafe { libc::dup(slave) };
    assert!(slave_in >= 0 && slave_err >= 0);
    unsafe { libc::close(slave) };

    let mut cmd = Command::new(env!("CARGO_BIN_EXE_flan"));
    cmd.env("TERM", "xterm-256color")
        .env_remove("COLORTERM")
        .env_remove("NO_COLOR")
        .env_remove("FLAN_TTY")
        .stdin(unsafe { Stdio::from_raw_fd(slave_in) })
        .stdout(Stdio::piped())
        .stderr(unsafe { Stdio::from_raw_fd(slave_err) });

    unsafe {
        cmd.pre_exec(|| {
            let mut set: libc::sigset_t = std::mem::zeroed();
            libc::sigemptyset(&mut set);
            for sig in [libc::SIGINT, libc::SIGTERM, libc::SIGHUP] {
                libc::signal(sig, libc::SIG_DFL);
                libc::sigaddset(&mut set, sig);
            }
            libc::sigprocmask(libc::SIG_UNBLOCK, &set, std::ptr::null_mut());
            if libc::setsid() < 0 {
                return Err(io::Error::last_os_error());
            }
            if libc::ioctl(0, libc::TIOCSCTTY as libc::c_ulong, 0) < 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }

    let mut child = cmd.spawn().expect("spawn flan with piped stdout");
    let mut stdout_pipe = child.stdout.take().expect("piped stdout");

    // Read the OSC 11 + DA1 query from the PTY master (as a real terminal
    // does so `TCSADRAIN` does not wait for an unread PTY output queue), then
    // wait past the 1s query timeout (~1.3s) and send a late DA1 reply embedded
    // in an expression plus `/exit` in a single write.
    let mut pty_bytes = Vec::new();
    let query_deadline = Instant::now() + Duration::from_secs(5);
    while !find_subslice(&pty_bytes, TERMINAL_QUERY) {
        assert!(
            Instant::now() < query_deadline,
            "timed out waiting for TERMINAL_QUERY on PTY master"
        );
        let mut tmp = [0u8; 256];
        let n = unsafe { libc::read(master, tmp.as_mut_ptr().cast(), tmp.len()) };
        if n > 0 {
            pty_bytes.extend_from_slice(&tmp[..n as usize]);
        } else {
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    std::thread::sleep(Duration::from_millis(1300));
    let payload = b"1\x1b[?1;2c+2\n/exit\n";
    let mut written = 0usize;
    while written < payload.len() {
        let n = unsafe {
            libc::write(
                master,
                payload[written..].as_ptr().cast(),
                payload.len() - written,
            )
        };
        assert!(n > 0, "write to PTY master failed");
        written += n as usize;
    }

    // Make `stdout_pipe` non-blocking so we can drain both `stdout_pipe` and
    // `master` with a bounded deadline (preventing hangs on failure).
    use std::os::fd::AsRawFd;
    let out_fd = stdout_pipe.as_raw_fd();
    let out_flags = unsafe { libc::fcntl(out_fd, libc::F_GETFL) };
    assert!(out_flags >= 0);
    assert_eq!(
        unsafe { libc::fcntl(out_fd, libc::F_SETFL, out_flags | libc::O_NONBLOCK) },
        0
    );

    let mut stdout_bytes = Vec::new();
    let exit_deadline = Instant::now() + Duration::from_secs(5);
    let status = loop {
        let mut tmp = [0u8; 4096];
        match stdout_pipe.read(&mut tmp) {
            Ok(n) if n > 0 => stdout_bytes.extend_from_slice(&tmp[..n]),
            _ => {}
        }
        let n = unsafe { libc::read(master, tmp.as_mut_ptr().cast(), tmp.len()) };
        if n > 0 {
            pty_bytes.extend_from_slice(&tmp[..n as usize]);
        }
        if let Some(st) = child.try_wait().expect("try_wait") {
            // Drain any trailing bytes on both stdout pipe and PTY master.
            loop {
                match stdout_pipe.read(&mut tmp) {
                    Ok(n) if n > 0 => stdout_bytes.extend_from_slice(&tmp[..n]),
                    _ => break,
                }
            }
            loop {
                let n = unsafe { libc::read(master, tmp.as_mut_ptr().cast(), tmp.len()) };
                if n > 0 {
                    pty_bytes.extend_from_slice(&tmp[..n as usize]);
                } else {
                    break;
                }
            }
            break st;
        }
        if Instant::now() >= exit_deadline {
            let _ = child.kill();
            let _ = child.wait();
            unsafe { libc::close(master) };
            panic!(
                "timed out waiting for flan to exit; stdout={:?}, pty={:?}",
                String::from_utf8_lossy(&stdout_bytes),
                String::from_utf8_lossy(&pty_bytes),
            );
        }
        std::thread::sleep(Duration::from_millis(10));
    };
    unsafe { libc::close(master) };

    let stdout_text = String::from_utf8_lossy(&stdout_bytes);
    let pty_text = String::from_utf8_lossy(&pty_bytes);
    assert!(
        status.success(),
        "expected exit 0, got {status:?}, stdout={stdout_text:?}, pty={pty_text:?}"
    );
    assert!(
        stdout_text.contains("\n> 3\n"),
        "expected piped stdout to evaluate 1+2 to 3, got: {stdout_text:?}"
    );
    assert!(
        !pty_text.contains("Unexpected"),
        "late DA1 reply leaked into cooked prompt stderr: {pty_text:?}"
    );
}

#[test]
fn error_message_starts_on_fresh_line_at_terminal() {
    let plain = "--tty={ color: @none, width: @none }";
    let wrong_index = "Index must be an `Int`; got a value of class `Symbol`.\n";

    let cases: &[(&str, &str, &str, &str, i32)] = &[
        (
            "after a printed string",
            plain,
            "stdout.printStr(\"a\"); [1][@x]",
            &format!("a\n(program):1:23-29: {wrong_index}"),
            1,
        ),
        (
            "after text on stderr",
            plain,
            "stdout.printStr(\"a\\n\"); stderr.printStr(\"b\"); [1][@x]",
            &format!("a\nb\n(program):1:47-53: {wrong_index}"),
            1,
        ),
        (
            "after bytes",
            plain,
            "stdout.writeBytes(#0x[41]); [1][@x]",
            &format!("A\n(program):1:29-35: {wrong_index}"),
            1,
        ),
        (
            "after an incremental write failure",
            plain,
            "dataFormats.json.write(stdout, [1.5, 2], layout: @compact, incrementalWrites: true)",
            "[1.5,\n(program):1:1-83: Cannot write a value of class `Int` as JSON.\n",
            1,
        ),
        (
            "no extra newline after a whole line",
            plain,
            "stdout.printStr(\"a\\n\"); [1][@x]",
            &format!("a\n(program):1:25-31: {wrong_index}"),
            1,
        ),
        (
            "with --tty=none, no fresh line",
            "--tty=none",
            "stdout.printStr(\"a\"); [1][@x]",
            &format!("a(program):1:23-29: {wrong_index}"),
            1,
        ),
        (
            "caught error adds no newline",
            plain,
            "try { dataFormats.json.write(stdout, [1.5, 2], layout: @compact, incrementalWrites: true) } catch { stdout.printStr(\" caught\") }",
            "[1.5, caught",
            0,
        ),
        (
            "exit.break adds no newline",
            plain,
            "stdout.printStr(\"a\"); intrinsics.exit.break(1)",
            "a",
            1,
        ),
        (
            "after stderr.close(), no newline",
            plain,
            "stdout.printStr(\"a\"); stderr.close(); [1][@x]",
            "a",
            1,
        ),
    ];

    for &(label, tty, program, expected, expected_code) in cases {
        let pty = PtySession::spawn(&[tty, "--eval", program]);
        let (status, out) = pty.wait_exit(Duration::from_secs(5));
        let normalized = out.replace("\r\n", "\n");
        assert_eq!(
            status.code(),
            Some(expected_code),
            "case `{label}` exit code mismatch; output={normalized:?}"
        );
        assert_eq!(normalized, expected, "case `{label}` output mismatch");
    }
}

#[test]
fn terminal_grant_queries_pty_background_and_forwards_typed_ahead_to_dev_tty() {
    let program = r#"
const p = terminal.isPresent
const bg = terminal.queryBackground() ?? @none
const dev = fileSystem.openRead("/dev/tty")
const typed = dev.readBytes(3)
dev.close()
=> [p, bg, typed]
"#;
    let mut sess = PtySession::spawn(&["--tty={ color: @none }", "--eval", program]);
    sess.read_until(TERMINAL_QUERY, Duration::from_secs(5));
    // Reply with OSC 11 background color, interleaved user input "hi\n", and DA1 sentinel.
    sess.write_all(b"\x1b]11;rgb:1e00/2f00/3a00\x07hi\n\x1b[?62;c");

    let (status, out) = sess.wait_exit(Duration::from_secs(5));
    assert!(status.success(), "expected exit 0, got {status:?}: {out:?}");
    assert!(
        out.contains("true") && out.contains("\"#1e2f3a\"") && out.contains("#0x[68690a]"),
        "expected [true, \"#1e2f3a\", #0x[68690a]] in output, got: {out:?}"
    );
}
