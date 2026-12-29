#![cfg(unix)]

mod common;

use std::io;
use std::mem::MaybeUninit;
use std::os::fd::{FromRawFd, RawFd};
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::time::{Duration, Instant};

use common::{LIMIT, read_rest, without_ctrl_c_echo};

const TERMINAL_QUERY: &[u8] = b"\x1b]11;?\x07\x1b[c";
const PROMPT_READY: &[u8] = b"\x1b[?2004h\x1b[>4;1m\r> \x1b[K";
const DARK_INT_123: &str = "\x1b[38;5;104m123\x1b[0m";
const LIGHT_INT_123: &str = "\x1b[38;5;4m123\x1b[0m";
const DARK_INT_11: &str = "\x1b[38;5;104m11\x1b[0m";

/// How long `flan` waits for a terminal to answer its query.
const QUERY_TIMEOUT: Duration = Duration::from_secs(1);

/// How long a session waits for the rest of a reply, once what has come at its prompt is surely the
/// start of one.
const REPLY_TIMEOUT: Duration = Duration::from_secs(1);

/// How long a session waits for the rest of what may be the start of an escape sequence.
const ESC_TIMEOUT: Duration = Duration::from_millis(25);

fn open_pty() -> (RawFd, RawFd) {
    common::open_pty(80, 24)
}

struct PtySession {
    master: RawFd,
    /// The slave, which is kept open for `read_rest()`.
    slave: RawFd,
    orig_lflag: libc::tcflag_t,
    child: Child,
    /// A time before `child` started.
    before_start: Instant,
    buf: Vec<u8>,
}

impl PtySession {
    fn spawn(args: &[&str]) -> Self {
        Self::spawn_with_term(args, "xterm-256color")
    }

    fn spawn_with_term(args: &[&str], term: &str) -> Self {
        Self::spawn_with_termios(args, term, |_| {})
    }

    /// Spawns `flan` at a terminal whose settings `set` has changed first. To change them
    /// by the master once it runs would drop what it has written, on macOS.
    fn spawn_with_termios(args: &[&str], term: &str, set: impl FnOnce(&mut libc::termios)) -> Self {
        let (master, slave) = open_pty();

        // Clear any initial `PENDIN` and record the baseline `c_lflag`.
        let mut orig: libc::termios = unsafe { std::mem::zeroed() };
        assert_eq!(unsafe { libc::tcgetattr(slave, &mut orig) }, 0);
        orig.c_lflag &= !libc::PENDIN;
        set(&mut orig);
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
        // them ignored or blocked. `setrlimit` keeps a child which `SIGQUIT`
        // ends from dumping core: that can take Linux most of a second, since
        // the evaluator's whole stack is in the dump, and tests here check how
        // soon the child ends.
        unsafe {
            cmd.pre_exec(|| {
                let no_core = libc::rlimit {
                    rlim_cur: 0,
                    rlim_max: 0,
                };
                if libc::setrlimit(libc::RLIMIT_CORE, &no_core) < 0 {
                    return Err(io::Error::last_os_error());
                }
                let mut set: libc::sigset_t = std::mem::zeroed();
                libc::sigemptyset(&mut set);
                for sig in [
                    libc::SIGINT,
                    libc::SIGQUIT,
                    libc::SIGTERM,
                    libc::SIGHUP,
                    libc::SIGTSTP,
                ] {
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

        let before_start = Instant::now();
        let child = cmd.spawn().expect("spawn flan in PTY");
        Self {
            master,
            slave,
            orig_lflag: orig.c_lflag,
            child,
            before_start,
            buf: Vec::new(),
        }
    }

    /// Sends a signal to `flan`. If it can't, then `flan` has ended, and how it did shows that.
    fn send_signal(&self, sig: libc::c_int) {
        let pid = self.child.id() as libc::pid_t;
        // SAFETY: `pid` is of a child which has not been waited for.
        unsafe { libc::kill(pid, sig) };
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
        let deadline = Instant::now() + LIMIT;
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

    /// Returns how much of the terminal's input `flan` has yet to read, where the terminal is in raw
    /// mode.
    fn unread_len(&self) -> libc::c_int {
        let mut len: libc::c_int = 0;
        // SAFETY: `FIONREAD` writes one `int`.
        let rc = unsafe { libc::ioctl(self.slave, libc::FIONREAD, &raw mut len) };
        assert_eq!(rc, 0, "FIONREAD failed: {}", io::Error::last_os_error());
        len
    }

    /// Writes each of `pieces` once `flan` has read the one before it. Returns the longest that
    /// `flan` can have waited for one, from when it read the one before.
    fn write_pieces(&self, pieces: &[&[u8]]) -> Duration {
        self.write_pieces_apart(pieces, Duration::ZERO)
    }

    /// Does as `write_pieces()` does, with a pause of the given length before each piece but the first.
    fn write_pieces_apart(&self, pieces: &[&[u8]], pause: Duration) -> Duration {
        let mut longest = Duration::ZERO;
        let mut last_unread: Option<Instant> = None;
        for piece in pieces {
            if last_unread.is_some() {
                std::thread::sleep(pause);
            }
            let mut unread = Instant::now();
            self.write_all(piece);
            if let Some(last_unread) = last_unread {
                longest = longest.max(last_unread.elapsed());
            }
            let deadline = unread + LIMIT;
            loop {
                let now = Instant::now();
                if self.unread_len() == 0 {
                    break;
                }
                assert!(now < deadline, "`flan` doesn't read {piece:?}");
                unread = now;
                std::thread::sleep(Duration::from_micros(200));
            }
            last_unread = Some(unread);
        }
        longest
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
        self.read_until_shown(from, needle, timeout, |shown| find_subslice(shown, needle));
    }

    /// Does as `read_until_from()` does, after a `Ctrl-C` may have been typed at a terminal which
    /// echoes it (see `without_ctrl_c_echo()`).
    fn read_until_past_ctrl_c(&mut self, from: usize, needle: &[u8], timeout: Duration) {
        self.read_until_shown(from, needle, timeout, |shown| {
            find_subslice(without_ctrl_c_echo(shown).as_bytes(), needle)
        });
    }

    fn read_until_shown(
        &mut self,
        from: usize,
        needle: &[u8],
        timeout: Duration,
        is_shown: impl Fn(&[u8]) -> bool,
    ) {
        let deadline = Instant::now() + timeout;
        while !is_shown(&self.buf[from..]) {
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
            is_shown(&self.buf[from..]),
            "PTY closed before seeing {:?}; got: {:?}",
            String::from_utf8_lossy(needle),
            String::from_utf8_lossy(&self.buf[from..])
        );
    }

    /// Reads until `flan` has asked for the terminal's background color, and returns a time before
    /// it did: the last one at which there was nothing to read. So however long we are held up,
    /// `flan` can't have waited for longer than has passed since then.
    fn read_until_query(&mut self) -> Instant {
        let mut before_query = self.before_start;
        while !find_subslice(&self.buf, TERMINAL_QUERY) {
            let now = Instant::now();
            assert!(
                now - self.before_start < LIMIT,
                "timed out waiting for the query in PTY output: {:?}",
                String::from_utf8_lossy(&self.buf)
            );
            if self.read_once(Duration::from_millis(1)) == Some(0) {
                before_query = now;
            }
        }
        before_query
    }

    fn wait_exit_keeping_pty(&mut self, timeout: Duration) -> (ExitStatus, String) {
        let deadline = Instant::now() + timeout;
        loop {
            if let Some(status) = self.child.try_wait().expect("try_wait") {
                read_rest(self.master, self.slave, &mut self.buf);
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
        // This comes before the wait since, on macOS, the leader of a terminal's session doesn't
        // finish ending until what it wrote has been read, or can't be.
        unsafe { libc::close(self.master) };
        let _ = self.child.wait();
        unsafe { libc::close(self.slave) };
    }
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> bool {
    if needle.is_empty() {
        return true;
    }
    haystack.windows(needle.len()).any(|w| w == needle)
}

/// How many times to try again where a machine is too busy for a test to do its part in time.
const TRIES: usize = 50;

/// Starts `flan` with `spawn`, and once it asks for the terminal's background color, has `answer` do
/// what is to come while it waits for that. If that took so long that `flan` may have stopped waiting,
/// this starts again. Returns the session, and what `answer` gave.
fn answer_in_time<T>(
    spawn: impl Fn() -> PtySession,
    answer: impl Fn(&mut PtySession) -> T,
) -> (PtySession, T) {
    for _ in 0..TRIES {
        let mut pty = spawn();
        let before_query = pty.read_until_query();
        let result = answer(&mut pty);
        // There's a margin, since what we write may take a moment to get to `flan`.
        if before_query.elapsed() < QUERY_TIMEOUT - Duration::from_millis(100) {
            return (pty, result);
        }
    }
    panic!("could not answer the query in time");
}

/// Checks that `flan` ends without waiting out the time for an answer, and returns what `run` gives.
/// `run` does a whole run of it, from before it starts until it has ended. One in which `flan` waits
/// can't take less than that time. A busy machine can make any run take longer, and then `flan` may
/// have stopped waiting before `run` did its part, so this tries again.
fn run_without_waiting<T>(what: &str, run: impl Fn() -> T) -> T {
    let mut shortest = Duration::MAX;
    for _ in 0..TRIES {
        let start = Instant::now();
        let result = run();
        let elapsed = start.elapsed();
        if elapsed < QUERY_TIMEOUT {
            return result;
        }
        shortest = shortest.min(elapsed);
    }
    panic!("{what}: `flan` waited for an answer: the shortest run took {shortest:?}");
}

#[test]
fn eval_reads_dark_and_light_osc11_replies_in_pty() {
    // Dark terminal reply (ST terminator).
    let (status, out) = run_without_waiting("after a reply", || {
        let mut dark = PtySession::spawn(&["--eval", "123"]);
        dark.read_until(TERMINAL_QUERY, LIMIT);
        dark.write_all(b"\x1b]11;rgb:1010/1010/1010\x1b\\\x1b[?62;c");
        dark.wait_exit(LIMIT)
    });
    assert!(
        status.success(),
        "dark eval failed: {status:?}, out={out:?}"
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
    let (light, ()) = answer_in_time(
        || PtySession::spawn(&["--eval", "123"]),
        |pty| pty.write_all(b"\x1b]11;rgb:ffff/ffff/ffff\x07\x1b[?62;c"),
    );
    let (status, out) = light.wait_exit(LIMIT);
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
    let before_query = silent.read_until_query();
    let (status, out) = silent.wait_exit(LIMIT);
    let elapsed = before_query.elapsed();
    assert!(
        status.success(),
        "silent eval failed: {status:?}, out={out:?}"
    );
    // There's a margin, since what `flan` writes may take a moment to get here.
    assert!(
        elapsed >= QUERY_TIMEOUT - Duration::from_millis(100),
        "waited too short a time on a silent PTY: at most {elapsed:?}"
    );
    assert!(
        out.contains(LIGHT_INT_123),
        "expected light palette fallback, got: {out:?}"
    );
}

#[test]
fn interactive_session_warms_before_banner_styles_output_and_keeps_typeahead() {
    let (mut pty, before_answer) = answer_in_time(
        || PtySession::spawn(&[]),
        |pty| {
            let before_answer = pty.buf.clone();
            // Send typed-ahead `"10 * "` interleaved with dark OSC 11 + DA1 replies.
            pty.write_all(b"10 * \x1b]11;rgb:1010/1010/1010\x1b\\\x1b[?62;c");
            before_answer
        },
    );
    // Verify the banner has not been written yet while waiting on OSC 11.
    assert!(
        !find_subslice(&before_answer, b"flan "),
        "OSC 11 query must happen before banner; got: {:?}",
        String::from_utf8_lossy(&before_answer)
    );
    pty.read_until(b"> \x1b[K10 * ", LIMIT);

    // Finish the expression and submit.
    let mark = pty.buf.len();
    pty.write_all(b"1 + 1\r");
    pty.read_until_from(mark, DARK_INT_11.as_bytes(), LIMIT);
    pty.read_until_from(mark, PROMPT_READY, LIMIT);

    pty.write_all(b"/exit\r");
    let (status, out) = pty.wait_exit(LIMIT);
    assert!(status.success(), "session failed: {status:?}, out={out:?}");
    assert!(
        !out.contains("Unexpected character"),
        "reply bytes leaked into session input: {out:?}"
    );
}

#[test]
fn interactive_session_preserves_three_pasted_lines_during_query() {
    let (mut pty, ()) = answer_in_time(
        || PtySession::spawn(&[]),
        |pty| pty.write_all(b"1\n\x1b]11;rgb:1010/1010/1010\x1b\\2\n3\n\x1b[?62;c"),
    );
    pty.read_until(
        b"\x1b[38;5;104m3\x1b[0m\r\n\x1b[?2004h\x1b[>4;1m\r> \x1b[K",
        LIMIT,
    );

    pty.write_all(b"/exit\r");
    let (status, out) = pty.wait_exit(LIMIT);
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
    let raw_non_sig = libc::ECHO | libc::ICANON;

    // 1. Batch `--eval` killed by SIGTERM while waiting for OSC 11 / DA1 replies.
    //    `ISIG` stays on so terminal signal keys take effect immediately.
    let (mut batch_term, during_term) = answer_in_time(
        || PtySession::spawn(&["--eval", "123"]),
        |pty| {
            let during = pty.tty_lflag();
            pty.send_signal(libc::SIGTERM);
            during
        },
    );
    assert_eq!(
        during_term & raw_non_sig,
        0,
        "expected non-canonical no-echo mode while waiting on color query"
    );
    assert_eq!(
        during_term & libc::ISIG,
        libc::ISIG,
        "expected ISIG preserved while waiting on batch color query"
    );
    let (status, _) = batch_term.wait_exit_keeping_pty(LIMIT);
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
    let (mut batch_int, during_int) = answer_in_time(
        || PtySession::spawn(&["--eval", "123"]),
        |pty| {
            let during = pty.tty_lflag();
            pty.send_signal(libc::SIGINT);
            during
        },
    );
    assert_eq!(
        during_int & raw_non_sig,
        0,
        "expected non-canonical no-echo mode while waiting on color query"
    );
    assert_eq!(
        during_int & libc::ISIG,
        libc::ISIG,
        "expected ISIG preserved while waiting on batch color query"
    );
    let (status, _) = batch_int.wait_exit_keeping_pty(LIMIT);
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
    let (mut repl_term, during) = answer_in_time(
        || PtySession::spawn(&[]),
        |pty| {
            let during = pty.tty_lflag();
            pty.send_signal(libc::SIGTERM);
            during
        },
    );
    assert_eq!(
        during & required,
        0,
        "expected raw mode while waiting on color query"
    );
    let (status, _) = repl_term.wait_exit_keeping_pty(LIMIT);
    assert_eq!(status.signal(), Some(libc::SIGTERM));
    let after = repl_term.tty_lflag();
    assert_eq!(
        after & required,
        required,
        "interactive SIGTERM left terminal raw: after={after:#x}"
    );
    // 4. Interactive session killed by SIGINT during pre-banner `styles.warm()`
    //    query exits by SIGINT (status 130 in shell) and restores terminal.
    let (mut repl_int, during) = answer_in_time(
        || PtySession::spawn(&[]),
        |pty| {
            let during = pty.tty_lflag();
            pty.send_signal(libc::SIGINT);
            during
        },
    );
    assert_eq!(
        during & required,
        0,
        "expected raw mode while waiting on color query"
    );
    let (status, _) = repl_int.wait_exit_keeping_pty(LIMIT);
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
        // `5 + 5\r` comes right after the first reply (before DA1 finishes) on even
        // runs, and right after DA1 finishes on odd runs.
        let mut pieces: Vec<&[u8]> = osc.chunks(3).collect();
        if iter % 2 == 0 {
            pieces.push(b"5 + 5\r");
        }
        pieces.extend(da1.chunks(3));
        let (mut pty, ()) = answer_in_time(
            || PtySession::spawn(&[]),
            |pty| {
                pty.write_pieces(&pieces);
                if iter % 2 != 0 {
                    pty.write_all(b"5 + 5\r");
                }
            },
        );
        let expected = format!("{dark_10}\r\n\x1b[?2004h\x1b[>4;1m\r> \x1b[K");
        pty.read_until(expected.as_bytes(), LIMIT);
        pty.write_all(b"/exit\r");
        let (status, out) = pty.wait_exit(LIMIT);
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
        // The text comes with the end of the reply, since once that has been read, the
        // terminal echoes what comes after it.
        let (before, end) = da1.split_at(if iter % 2 == 0 { 0 } else { da1.len() - 1 });
        let (mut pty, ()) = answer_in_time(
            || PtySession::spawn(&["--eval", "123"]),
            |pty| {
                pty.write_pieces(&osc.chunks(4).collect::<Vec<_>>());
                pty.write_all(before);
                pty.write_all(&[end, b"5 + 5\r"].concat());
            },
        );
        let (status, out) = pty.wait_exit_keeping_pty(LIMIT);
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
    let (pty, ()) = answer_in_time(
        || {
            PtySession::spawn(&[
                "--eval",
                "import { debug } from core:dataFormats; debug.write(stdout, [1, \"x\"], layout: @compact)",
            ])
        },
        |pty| pty.write_all(b"\x1b]11;rgb:1010/1010/1010\x1b\\\x1b[?62;c"),
    );
    let (status, out) = pty.wait_exit(LIMIT);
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
    let (mut repl, ()) = answer_in_time(
        || PtySession::spawn(&[]),
        |pty| pty.write_all(b"\x1b]11;rgb:1010/1010/1010\x1b\\\x1b[?62;c"),
    );
    repl.read_until(PROMPT_READY, LIMIT);
    let mark = repl.buf.len();
    repl.write_all(b"dataFormats.debug.write(stdout, [1, \"x\"], layout: @compact)\r");
    repl.read_until_from(
        mark,
        b"[\x1b[38;5;104m1\x1b[0m,\x1b[38;5;2m\"x\"\x1b[0m]",
        LIMIT,
    );
    repl.read_until_from(mark, PROMPT_READY, LIMIT);
    repl.write_all(b"/exit\r");
    let (status, out) = repl.wait_exit(LIMIT);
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
    let (mut pty, ()) = answer_in_time(
        || PtySession::spawn(&["--eval", "1"]),
        |pty| pty.write_all(b"\x1b]11;rgb:1010/1010/1010\x1b\\\x1b[?62;c"),
    );
    let (status, out) = pty.wait_exit_keeping_pty(LIMIT);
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
    pty.read_until(b"\r\n> ", LIMIT);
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
        pty.read_until_past_ctrl_c(mark, answer, LIMIT);
    }

    pty.write_all(b"\x03");
    let (status, out) = pty.wait_exit(LIMIT);
    assert!(status.success(), "expected exit 0: {status:?}, out={out:?}");
    assert!(!out.contains('\x1b'), "expected no escapes: {out:?}");
}

#[test]
fn interactive_session_follows_late_terminal_reply_rule() {
    // 1. Text before and after a late reply survives (`10 * ` + reply + `1 + 1` -> `11`),
    //    and `/exit` after a late reply exits 0.
    let (mut pty, ()) = answer_in_time(
        || PtySession::spawn(&[]),
        |pty| pty.write_all(b"\x1b]11;rgb:1010/1010/1010\x1b\\\x1b[?62;c"),
    );
    pty.read_until(PROMPT_READY, LIMIT);

    // Late OSC 11 + DA1 split across 3 pieces between `10 * ` and `1 + 1\r`, which come further apart
    // than those of an escape sequence may. Only if the pieces come in time are they surely taken for
    // one reply. We can be held up between two of them, and then we try again. There's a margin, since
    // what we write may take a moment to get to `flan`.
    let deadline = Instant::now() + LIMIT;
    loop {
        let mark_ok = pty.buf.len();
        let longest = pty.write_pieces_apart(
            &[
                b"10 * \x1b]11;rgb:10",
                b"10/1010/1010\x1b\\\x1b[?",
                b"62;c1 + 1\r",
            ],
            ESC_TIMEOUT * 4,
        );
        pty.read_until_from(mark_ok, PROMPT_READY, LIMIT);
        if longest < REPLY_TIMEOUT / 2 {
            let out = String::from_utf8_lossy(&pty.buf[mark_ok..]);
            assert!(
                out.contains(DARK_INT_11),
                "late reply in pieces at most {longest:?} apart was not dropped: {out:?}"
            );
            break;
        }
        assert!(
            Instant::now() < deadline,
            "could not write the pieces of a reply in time"
        );
    }

    // Over-64-char late reply is read as typed (appears in prompt echo / syntax error).
    let over64 = format!("\x1b]11;{}\x07\r", "a".repeat(59));
    let mark_over = pty.buf.len();
    pty.write_all(over64.as_bytes());
    pty.read_until_from(mark_over, b"]11;", LIMIT);
    pty.read_until_from(mark_over, PROMPT_READY, LIMIT);

    // Once the rest of a late reply has been too long in coming, its start is read as typed, and so
    // is the rest when it comes.
    let mark_slow = pty.buf.len();
    let before_start = Instant::now();
    pty.write_all(b"\x1b]11;rgb:");
    pty.read_until_from(mark_slow, b"]11;rgb:", LIMIT);
    let elapsed = before_start.elapsed();
    assert!(
        elapsed >= REPLY_TIMEOUT,
        "waited too short a time for the rest of a reply: at most {elapsed:?}"
    );
    pty.write_all(b"ffff/ffff/ffff\x07\r");
    pty.read_until_from(mark_slow, b"rgb:ffff", LIMIT);
    pty.read_until_from(mark_slow, PROMPT_READY, LIMIT);

    // What may be the start of a reply, but may be typed too, is read as typed sooner. Any one time
    // shorter than the wait for a reply shows that. `Ctrl-C` drops it, for the next.
    let is_sooner = (0..TRIES).any(|_| {
        let mark_typed = pty.buf.len();
        let before_start = Instant::now();
        pty.write_all(b"\x1b]1");
        pty.read_until_from(mark_typed, b"]1", LIMIT);
        let elapsed = before_start.elapsed();
        let mark_dropped = pty.buf.len();
        pty.write_all(b"\x03");
        pty.read_until_from(mark_dropped, b"\r> \x1b[K", LIMIT);
        elapsed < REPLY_TIMEOUT
    });
    assert!(
        is_sooner,
        "waited as long for what may be typed as for a reply"
    );

    // Late reply immediately followed by `/exit` exits 0.
    pty.write_all(b"\x1b]11;rgb:1010/1010/1010\x07\x1b[?62;c/exit\r");
    let (status, out) = pty.wait_exit(LIMIT);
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
    // wait for the prompt, which comes once the query has timed out, and send a
    // late DA1 reply embedded in an expression plus `/exit` in a single write.
    let mut pty_bytes = Vec::new();
    let query_deadline = Instant::now() + LIMIT;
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

    let mut stdout_bytes = Vec::new();
    while !stdout_bytes.ends_with(b"\n> ") {
        let mut byte = [0u8; 1];
        assert_eq!(stdout_pipe.read(&mut byte).expect("read"), 1, "no prompt");
        stdout_bytes.push(byte[0]);
    }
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

    let exit_deadline = Instant::now() + LIMIT;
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
            read_rest(master, slave, &mut pty_bytes);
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
    unsafe {
        libc::close(master);
        libc::close(slave);
    }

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
        let (status, out) = pty.wait_exit(LIMIT);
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
    let (sess, ()) = answer_in_time(
        || PtySession::spawn(&["--tty={ color: @none }", "--eval", program]),
        |pty| pty.write_all(b"\x1b]11;rgb:1e00/2f00/3a00\x07hi\n\x1b[?62;c"),
    );

    let (status, out) = sess.wait_exit(LIMIT);
    assert!(status.success(), "expected exit 0, got {status:?}: {out:?}");
    assert!(
        out.contains("true") && out.contains("\"#1e2f3a\"") && out.contains("#0x[68690a]"),
        "expected [true, \"#1e2f3a\", #0x[68690a]] in output, got: {out:?}"
    );
}

#[test]
fn signal_keys_during_color_query_interrupt_quit_keep_typeahead_and_honor_stty() {
    // 1. Ctrl-C and Ctrl-\ typed during a batch color query (both with no
    //    reply and amid a cut-off reply) end the exchange right away and
    //    restore exact termios settings without `PENDIN`.
    for &(key, expected_sig, cut_off) in &[
        (&b"\x03"[..], libc::SIGINT, false),
        (&b"\x03"[..], libc::SIGINT, true),
        (&b"\x1c"[..], libc::SIGQUIT, false),
        (&b"\x1c"[..], libc::SIGQUIT, true),
    ] {
        let what = format!("key={key:?} cut_off={cut_off}");
        let (status, sess) = run_without_waiting(&what, || {
            let mut sess = PtySession::spawn(&["--eval", "5"]);
            sess.read_until(TERMINAL_QUERY, LIMIT);
            if cut_off {
                sess.write_pieces(&[b"\x1b]11;rgb:", b"ab"]);
            }
            sess.write_all(key);
            (sess.wait_exit_keeping_pty(LIMIT).0, sess)
        });
        assert_eq!(
            status.signal(),
            Some(expected_sig),
            "{what}: expected signal {expected_sig}, got {status:?}"
        );
        let after = sess.tty_lflag();
        assert_eq!(
            after, sess.orig_lflag,
            "{what}: termios changed before={:#x} after={after:#x}",
            sess.orig_lflag
        );
    }

    // 2. Custom `stty` `VINTR` key (`Ctrl-G` = 0x07) is honored during a query,
    //    while `Ctrl-C` (0x03) is treated as ordinary input.
    let (status, sess) = run_without_waiting("`Ctrl-G` as `VINTR`", || {
        let mut sess = PtySession::spawn_with_termios(
            &[
                "--tty=none",
                "--eval",
                "terminal.queryBackground(); while (true) {}",
            ],
            "xterm-256color",
            |t| t.c_cc[libc::VINTR] = 0x07,
        );
        sess.read_until(TERMINAL_QUERY, LIMIT);
        sess.write_all(b"\x07");
        (sess.wait_exit_keeping_pty(LIMIT).0, sess)
    });
    assert_eq!(status.signal(), Some(libc::SIGINT));
    assert_eq!(sess.tty_lflag(), sess.orig_lflag);

    // 3. Interactive entry: Ctrl-C during `terminal.queryBackground()`
    //    interrupts the entry immediately and keeps text typed before and
    //    after it (`4`, Ctrl-C, `0 + 2\r` -> `42`).
    {
        let (mut repl, ()) = answer_in_time(
            || PtySession::spawn(&[]),
            |pty| pty.write_all(b"\x1b]11;rgb:0000/0000/0000\x07\x1b[?62;c"),
        );
        repl.read_until(PROMPT_READY, LIMIT);
        let mark = repl.buf.len();
        repl.write_all(b"terminal.queryBackground(); while (true) { }\r");
        repl.read_until_from(mark, TERMINAL_QUERY, LIMIT);
        repl.write_all(b"4");
        std::thread::sleep(Duration::from_millis(30));
        repl.write_all(b"\x030 + 2\r");
        repl.read_until_from(mark, b"42", LIMIT);
        // The prompt after the result, and not the one after `Interrupted.`:
        // before it, the terminal would take `Ctrl-D` for itself.
        let result = mark
            + repl.buf[mark..]
                .windows(2)
                .position(|w| w == b"42")
                .expect("`42` was just read");
        repl.read_until_from(result, PROMPT_READY, LIMIT);
        repl.write_all(b"\x04");
        let (status, out) = repl.wait_exit(LIMIT);
        assert!(status.success(), "entry ^C failed: {status:?}, out={out:?}");
        assert!(out.contains("Interrupted."), "missing Interrupted: {out:?}");
    }

    // 4. Interactive entry: Ctrl-\ during `terminal.queryBackground()` ends by
    //    SIGQUIT and restores termios.
    {
        let (mut repl, ()) = answer_in_time(
            || PtySession::spawn(&[]),
            |pty| pty.write_all(b"\x1b]11;rgb:0000/0000/0000\x07\x1b[?62;c"),
        );
        repl.read_until(PROMPT_READY, LIMIT);
        let mark = repl.buf.len();
        repl.write_all(b"terminal.queryBackground()\r");
        repl.read_until_from(mark, TERMINAL_QUERY, LIMIT);
        repl.write_all(b"\x1c");
        let (status, _) = repl.wait_exit_keeping_pty(LIMIT);
        assert_eq!(status.signal(), Some(libc::SIGQUIT));
        assert_eq!(repl.tty_lflag(), repl.orig_lflag);
    }

    // 5. `TERM=dumb` with `--tty={ color: @ansi16 }`: keys typed during startup
    //    query act as if typed at the prompt (`1 + 10`, discard `xy`, `40 + 2`).
    {
        let (mut dumb, ()) = answer_in_time(
            || PtySession::spawn_with_term(&["--tty={ color: @ansi16 }"], "dumb"),
            |pty| pty.write_all(b"1 + 10\rxy\x0340 + 2\r"),
        );
        dumb.read_until(b"42", LIMIT);
        dumb.write_all(b"\x04");
        let (status, out) = dumb.wait_exit(LIMIT);
        assert!(
            status.success(),
            "dumb early ^C failed: {status:?}, out={out:?}"
        );
        assert!(out.contains("11"), "missing 11 in {out:?}");
        assert!(out.contains("42"), "missing 42 in {out:?}");
        assert!(!out.contains("Unexpected"), "xy was not discarded: {out:?}");
    }
}

#[test]
fn ctrl_z_during_color_query_restores_termios_stops_and_asks_anew_or_keeps_reply() {
    use std::ffi::CString;

    // Runs `flan` in a foreground process group under a session leader so
    // `SIGTSTP` actually stops the child, verifies termios at stop, resumes it
    // with `SIGCONT`, and returns `(exit_status, asked_count, output)`.
    let run_with_job_control = |eval_src: &str, with_reply: bool| -> (libc::c_int, usize, String) {
        let (master, slave) = open_pty();
        let mut before: libc::termios = unsafe { std::mem::zeroed() };
        assert_eq!(unsafe { libc::tcgetattr(slave, &mut before) }, 0);
        before.c_lflag &= !libc::PENDIN;
        assert_eq!(
            unsafe { libc::tcsetattr(slave, libc::TCSAFLUSH, &before) },
            0
        );
        assert_eq!(unsafe { libc::tcgetattr(slave, &mut before) }, 0);

        let flags = unsafe { libc::fcntl(master, libc::F_GETFL) };
        assert!(flags >= 0);
        assert_eq!(
            unsafe { libc::fcntl(master, libc::F_SETFL, flags | libc::O_NONBLOCK) },
            0
        );

        let mut pipe_fds = [-1 as libc::c_int; 2];
        assert_eq!(unsafe { libc::pipe(pipe_fds.as_mut_ptr()) }, 0);

        let bin = CString::new(env!("CARGO_BIN_EXE_flan")).unwrap();
        let arg_tty = CString::new("--tty=none").unwrap();
        let arg_eval = CString::new("--eval").unwrap();
        let arg_src = CString::new(eval_src).unwrap();

        let lead = unsafe { libc::fork() };
        assert!(lead >= 0);
        if lead == 0 {
            unsafe {
                libc::close(master);
                libc::close(pipe_fds[0]);
                if libc::setsid() < 0 {
                    libc::_exit(90);
                }
                if libc::ioctl(slave, libc::TIOCSCTTY as libc::c_ulong, 0) < 0 {
                    libc::_exit(91);
                }
                libc::signal(libc::SIGTTOU, libc::SIG_IGN);
                let child = libc::fork();
                if child < 0 {
                    libc::_exit(92);
                }
                if child == 0 {
                    libc::close(pipe_fds[1]);
                    libc::setpgid(0, 0);
                    libc::tcsetpgrp(slave, libc::getpid());
                    libc::signal(libc::SIGTTOU, libc::SIG_DFL);
                    let mut set: libc::sigset_t = std::mem::zeroed();
                    libc::sigemptyset(&mut set);
                    for sig in [
                        libc::SIGINT,
                        libc::SIGQUIT,
                        libc::SIGTERM,
                        libc::SIGHUP,
                        libc::SIGTSTP,
                    ] {
                        libc::signal(sig, libc::SIG_DFL);
                        libc::sigaddset(&mut set, sig);
                    }
                    libc::sigprocmask(libc::SIG_UNBLOCK, &set, std::ptr::null_mut());
                    for fd in 0..3 {
                        libc::dup2(slave, fd);
                    }
                    if slave > 2 {
                        libc::close(slave);
                    }
                    let argv = [
                        bin.as_ptr(),
                        arg_tty.as_ptr(),
                        arg_eval.as_ptr(),
                        arg_src.as_ptr(),
                        std::ptr::null(),
                    ];
                    libc::execv(bin.as_ptr(), argv.as_ptr());
                    libc::_exit(99);
                }

                let mut stop_ok: u8 = 0;
                let mut stops: u8 = 0;
                let mut st: libc::c_int = 0;
                loop {
                    let r = libc::waitpid(child, &mut st, libc::WUNTRACED);
                    if r < 0 {
                        if io::Error::last_os_error().raw_os_error() == Some(libc::EINTR) {
                            continue;
                        }
                        libc::_exit(93);
                    }
                    if libc::WIFSTOPPED(st) {
                        stops = stops.saturating_add(1);
                        let mut cur: libc::termios = std::mem::zeroed();
                        if libc::tcgetattr(slave, &mut cur) == 0
                            && (cur.c_lflag & !libc::PENDIN) == (before.c_lflag & !libc::PENDIN)
                        {
                            stop_ok = 1;
                        }
                        libc::usleep(100_000);
                        libc::kill(-child, libc::SIGCONT);
                        continue;
                    }
                    break;
                }
                let mut after: libc::termios = std::mem::zeroed();
                let after_ok: u8 = u8::from(
                    libc::tcgetattr(slave, &mut after) == 0 && after.c_lflag == before.c_lflag,
                );
                let exit_code: u8 = if libc::WIFEXITED(st) {
                    libc::WEXITSTATUS(st) as u8
                } else {
                    255
                };
                let report = [exit_code, stops, stop_ok, after_ok];
                let _ = libc::write(pipe_fds[1], report.as_ptr().cast(), report.len());
                libc::close(pipe_fds[1]);
                libc::close(slave);
                libc::_exit(0);
            }
        }

        unsafe {
            libc::close(pipe_fds[1]);
        }

        let ans = b"\x1b]11;rgb:0000/0000/0000\x07\x1b[?62;c";
        let mut buf = Vec::new();
        let mut sent_z = false;
        let mut sent_ans2 = false;
        let deadline = Instant::now() + LIMIT;

        let write_m = |data: &[u8]| {
            let mut off = 0;
            while off < data.len() {
                let n =
                    unsafe { libc::write(master, data[off..].as_ptr().cast(), data.len() - off) };
                if n > 0 {
                    off += n as usize;
                } else {
                    std::thread::sleep(Duration::from_millis(5));
                }
            }
        };

        let mut report = [0u8; 4];
        let mut got_report = false;
        while Instant::now() < deadline {
            let mut tmp = [0u8; 4096];
            let n = unsafe { libc::read(master, tmp.as_mut_ptr().cast(), tmp.len()) };
            if n > 0 {
                buf.extend_from_slice(&tmp[..n as usize]);
            }
            let q_count = buf
                .windows(TERMINAL_QUERY.len())
                .filter(|w| *w == TERMINAL_QUERY)
                .count();
            if q_count >= 1 && !sent_z {
                sent_z = true;
                if with_reply {
                    let mut payload = vec![0x1a];
                    payload.extend_from_slice(ans);
                    write_m(&payload);
                } else {
                    write_m(b"ab\n");
                    std::thread::sleep(Duration::from_millis(30));
                    write_m(b"\x1a");
                }
            }
            if !with_reply && q_count >= 2 && !sent_ans2 {
                sent_ans2 = true;
                write_m(ans);
            }

            let mut fds = MaybeUninit::<libc::fd_set>::zeroed();
            let fds = unsafe {
                let p = fds.as_mut_ptr();
                libc::FD_ZERO(p);
                libc::FD_SET(pipe_fds[0], p);
                fds.assume_init_mut()
            };
            let mut tv = libc::timeval {
                tv_sec: 0,
                tv_usec: 10_000,
            };
            let rc = unsafe {
                libc::select(
                    pipe_fds[0] + 1,
                    fds,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    &mut tv,
                )
            };
            if rc > 0 {
                let r =
                    unsafe { libc::read(pipe_fds[0], report.as_mut_ptr().cast(), report.len()) };
                if r == 4 {
                    got_report = true;
                    read_rest(master, slave, &mut buf);
                    break;
                }
            }
        }

        let mut lead_st: libc::c_int = 0;
        if !got_report {
            unsafe {
                libc::kill(lead, libc::SIGKILL);
            }
        }
        unsafe {
            libc::waitpid(lead, &mut lead_st, 0);
            libc::close(master);
            libc::close(slave);
            libc::close(pipe_fds[0]);
        }
        assert!(got_report, "timed out waiting for job-control child");
        assert_eq!(report[1], 1, "expected exactly 1 stop, got {}", report[1]);
        assert_eq!(report[2], 1, "termios was not restored at stop");
        assert_eq!(report[3], 1, "termios (or PENDIN) was not restored at exit");
        let q_count = buf
            .windows(TERMINAL_QUERY.len())
            .filter(|w| *w == TERMINAL_QUERY)
            .count();
        (
            libc::c_int::from(report[0]),
            q_count,
            String::from_utf8_lossy(&buf).into_owned(),
        )
    };

    // Case A: Ctrl-Z with no answer to the first query asks anew and keeps typed text.
    let (code, asked, out) = run_with_job_control(
        "const c = terminal.queryBackground() ?? \"none\"; stdout.printStr(`got ${c} ${stdin.readSome(9)}`)",
        false,
    );
    assert_eq!(code, 0, "out={out:?}");
    assert_eq!(
        asked, 2,
        "expected 2 queries after Ctrl-Z without reply: {out:?}"
    );
    assert!(
        out.contains("got #000000 #0x[61620a]"),
        "expected color and kept text in {out:?}"
    );

    // Case B: Ctrl-Z typed together with the reply keeps the reply without
    // echoing it or asking a second time.
    let (code, asked, out) = run_with_job_control(
        "const c = terminal.queryBackground() ?? \"none\"; stdout.printStr(`got ${c}`)",
        true,
    );
    assert_eq!(code, 0, "out={out:?}");
    assert_eq!(
        asked, 1,
        "expected 1 query when reply came with Ctrl-Z: {out:?}"
    );
    assert!(out.contains("got #000000"), "expected color in {out:?}");
    assert!(
        !out.contains("^[]11;"),
        "reply must not be echoed on Ctrl-Z: {out:?}"
    );
}

#[test]
fn ctrl_z_then_sigterm_from_background_and_background_job_fg_work() {
    use std::ffi::CString;

    let bin = CString::new(env!("CARGO_BIN_EXE_flan")).unwrap();
    let arg_tty = CString::new("--tty=none").unwrap();
    let arg_eval = CString::new("--eval").unwrap();

    // 1. After Ctrl-Z stops the query, a shell takes foreground and sends
    //    SIGTERM + SIGCONT: the process must die by SIGTERM (not stop again
    //    with SIGTTOU from trying to restore `/dev/tty` in the background).
    {
        let (master, slave) = open_pty();
        let mut before: libc::termios = unsafe { std::mem::zeroed() };
        assert_eq!(unsafe { libc::tcgetattr(slave, &mut before) }, 0);
        before.c_lflag &= !libc::PENDIN;
        assert_eq!(
            unsafe { libc::tcsetattr(slave, libc::TCSAFLUSH, &before) },
            0
        );
        assert_eq!(unsafe { libc::tcgetattr(slave, &mut before) }, 0);

        let flags = unsafe { libc::fcntl(master, libc::F_GETFL) };
        assert!(flags >= 0);
        assert_eq!(
            unsafe { libc::fcntl(master, libc::F_SETFL, flags | libc::O_NONBLOCK) },
            0
        );

        let mut pipe_fds = [-1 as libc::c_int; 2];
        assert_eq!(unsafe { libc::pipe(pipe_fds.as_mut_ptr()) }, 0);
        let arg_src = CString::new("terminal.queryBackground(); while (true) { }").unwrap();

        let lead = unsafe { libc::fork() };
        assert!(lead >= 0);
        if lead == 0 {
            unsafe {
                libc::close(master);
                libc::close(pipe_fds[0]);
                if libc::setsid() < 0 {
                    libc::_exit(90);
                }
                if libc::ioctl(slave, libc::TIOCSCTTY as libc::c_ulong, 0) < 0 {
                    libc::_exit(91);
                }
                libc::signal(libc::SIGTTOU, libc::SIG_IGN);
                let child = libc::fork();
                if child < 0 {
                    libc::_exit(92);
                }
                if child == 0 {
                    libc::close(pipe_fds[1]);
                    libc::setpgid(0, 0);
                    libc::tcsetpgrp(slave, libc::getpid());
                    libc::signal(libc::SIGTTOU, libc::SIG_DFL);
                    let mut set: libc::sigset_t = std::mem::zeroed();
                    libc::sigemptyset(&mut set);
                    for sig in [
                        libc::SIGINT,
                        libc::SIGQUIT,
                        libc::SIGTERM,
                        libc::SIGHUP,
                        libc::SIGTSTP,
                    ] {
                        libc::signal(sig, libc::SIG_DFL);
                        libc::sigaddset(&mut set, sig);
                    }
                    libc::sigprocmask(libc::SIG_UNBLOCK, &set, std::ptr::null_mut());
                    for fd in 0..3 {
                        libc::dup2(slave, fd);
                    }
                    if slave > 2 {
                        libc::close(slave);
                    }
                    let argv = [
                        bin.as_ptr(),
                        arg_tty.as_ptr(),
                        arg_eval.as_ptr(),
                        arg_src.as_ptr(),
                        std::ptr::null(),
                    ];
                    libc::execv(bin.as_ptr(), argv.as_ptr());
                    libc::_exit(99);
                }

                let mut stops: u8 = 0;
                let mut st: libc::c_int = 0;
                loop {
                    let r = libc::waitpid(child, &mut st, libc::WUNTRACED);
                    if r < 0 {
                        if io::Error::last_os_error().raw_os_error() == Some(libc::EINTR) {
                            continue;
                        }
                        libc::_exit(93);
                    }
                    if libc::WIFSTOPPED(st) {
                        stops = stops.saturating_add(1);
                        if stops == 1 {
                            // Shell takes foreground, then sends SIGTERM + SIGCONT.
                            libc::tcsetpgrp(slave, libc::getpgrp());
                            libc::kill(-child, libc::SIGTERM);
                            libc::kill(-child, libc::SIGCONT);
                            continue;
                        }
                        // Second stop (e.g. SIGTTOU) is a bug: kill and report.
                        libc::kill(-child, libc::SIGKILL);
                        continue;
                    }
                    break;
                }
                let mut after: libc::termios = std::mem::zeroed();
                let after_ok: u8 = u8::from(
                    libc::tcgetattr(slave, &mut after) == 0 && after.c_lflag == before.c_lflag,
                );
                let term_sig: u8 = if libc::WIFSIGNALED(st) {
                    libc::WTERMSIG(st) as u8
                } else {
                    0
                };
                let report = [term_sig, stops, after_ok];
                let _ = libc::write(pipe_fds[1], report.as_ptr().cast(), report.len());
                libc::close(pipe_fds[1]);
                libc::close(slave);
                libc::_exit(0);
            }
        }

        unsafe {
            libc::close(slave);
            libc::close(pipe_fds[1]);
        }

        let mut buf = Vec::new();
        let mut sent_z = false;
        let mut report = [0u8; 3];
        let mut got_report = false;
        let deadline = Instant::now() + LIMIT;
        while Instant::now() < deadline {
            let mut tmp = [0u8; 4096];
            let n = unsafe { libc::read(master, tmp.as_mut_ptr().cast(), tmp.len()) };
            if n > 0 {
                buf.extend_from_slice(&tmp[..n as usize]);
            }
            if !sent_z && find_subslice(&buf, TERMINAL_QUERY) {
                sent_z = true;
                let z = b"\x1a";
                let _ = unsafe { libc::write(master, z.as_ptr().cast(), z.len()) };
            }
            let mut fds = MaybeUninit::<libc::fd_set>::zeroed();
            let fds = unsafe {
                let p = fds.as_mut_ptr();
                libc::FD_ZERO(p);
                libc::FD_SET(pipe_fds[0], p);
                fds.assume_init_mut()
            };
            let mut tv = libc::timeval {
                tv_sec: 0,
                tv_usec: 10_000,
            };
            if unsafe {
                libc::select(
                    pipe_fds[0] + 1,
                    fds,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    &mut tv,
                )
            } > 0
            {
                let r =
                    unsafe { libc::read(pipe_fds[0], report.as_mut_ptr().cast(), report.len()) };
                if r == 3 {
                    got_report = true;
                    break;
                }
            }
        }
        let mut lead_st: libc::c_int = 0;
        if !got_report {
            unsafe {
                libc::kill(lead, libc::SIGKILL);
            }
        }
        unsafe {
            libc::waitpid(lead, &mut lead_st, 0);
            libc::close(master);
            libc::close(pipe_fds[0]);
        }
        assert!(got_report, "timed out waiting for stopped+SIGTERM child");
        assert_eq!(
            report[1], 1,
            "expected 1 stop (no SIGTTOU), got {}",
            report[1]
        );
        assert_eq!(
            libc::c_int::from(report[0]),
            libc::SIGTERM,
            "expected SIGTERM exit, got signal {}",
            report[0]
        );
        assert_eq!(report[2], 1, "termios changed or PENDIN left set");
    }

    // 2. A job started in the background (while the shell holds foreground in
    //    raw mode) stops with SIGTTOU, then when brought to foreground (`fg`)
    //    re-reads the foreground cooked settings, asks, and restores them.
    {
        let (master, slave) = open_pty();
        let mut before: libc::termios = unsafe { std::mem::zeroed() };
        assert_eq!(unsafe { libc::tcgetattr(slave, &mut before) }, 0);
        before.c_lflag &= !libc::PENDIN;
        assert_eq!(
            unsafe { libc::tcsetattr(slave, libc::TCSAFLUSH, &before) },
            0
        );
        assert_eq!(unsafe { libc::tcgetattr(slave, &mut before) }, 0);

        let flags = unsafe { libc::fcntl(master, libc::F_GETFL) };
        assert!(flags >= 0);
        assert_eq!(
            unsafe { libc::fcntl(master, libc::F_SETFL, flags | libc::O_NONBLOCK) },
            0
        );

        let mut pipe_fds = [-1 as libc::c_int; 2];
        assert_eq!(unsafe { libc::pipe(pipe_fds.as_mut_ptr()) }, 0);
        let arg_src = CString::new(
            "const c = terminal.queryBackground() ?? \"none\"; stdout.printStr(`got ${c}`)",
        )
        .unwrap();

        let lead = unsafe { libc::fork() };
        assert!(lead >= 0);
        if lead == 0 {
            unsafe {
                libc::close(master);
                libc::close(pipe_fds[0]);
                if libc::setsid() < 0 {
                    libc::_exit(90);
                }
                if libc::ioctl(slave, libc::TIOCSCTTY as libc::c_ulong, 0) < 0 {
                    libc::_exit(91);
                }
                libc::signal(libc::SIGTTOU, libc::SIG_IGN);
                // Shell holds foreground in raw mode while child runs in background.
                libc::tcsetpgrp(slave, libc::getpgrp());
                let mut shell_raw = before;
                shell_raw.c_lflag &= !(libc::ICANON | libc::ECHO);
                libc::tcsetattr(slave, libc::TCSANOW, &shell_raw);

                let child = libc::fork();
                if child < 0 {
                    libc::_exit(92);
                }
                if child == 0 {
                    libc::close(pipe_fds[1]);
                    libc::setpgid(0, 0);
                    libc::signal(libc::SIGTTOU, libc::SIG_DFL);
                    let mut set: libc::sigset_t = std::mem::zeroed();
                    libc::sigemptyset(&mut set);
                    for sig in [
                        libc::SIGINT,
                        libc::SIGQUIT,
                        libc::SIGTERM,
                        libc::SIGHUP,
                        libc::SIGTSTP,
                        libc::SIGTTOU,
                    ] {
                        libc::signal(sig, libc::SIG_DFL);
                        libc::sigaddset(&mut set, sig);
                    }
                    libc::sigprocmask(libc::SIG_UNBLOCK, &set, std::ptr::null_mut());
                    for fd in 0..3 {
                        libc::dup2(slave, fd);
                    }
                    if slave > 2 {
                        libc::close(slave);
                    }
                    let argv = [
                        bin.as_ptr(),
                        arg_tty.as_ptr(),
                        arg_eval.as_ptr(),
                        arg_src.as_ptr(),
                        std::ptr::null(),
                    ];
                    libc::execv(bin.as_ptr(), argv.as_ptr());
                    libc::_exit(99);
                }

                let mut stops: u8 = 0;
                let mut stop_sig: u8 = 0;
                let mut st: libc::c_int = 0;
                loop {
                    let r = libc::waitpid(child, &mut st, libc::WUNTRACED);
                    if r < 0 {
                        if io::Error::last_os_error().raw_os_error() == Some(libc::EINTR) {
                            continue;
                        }
                        libc::_exit(93);
                    }
                    if libc::WIFSTOPPED(st) {
                        stops = stops.saturating_add(1);
                        stop_sig = libc::WSTOPSIG(st) as u8;
                        libc::usleep(50_000);
                        // `fg`: shell restores cooked mode, gives foreground, continues child.
                        libc::tcsetattr(slave, libc::TCSANOW, &before);
                        libc::tcsetpgrp(slave, child);
                        libc::kill(-child, libc::SIGCONT);
                        continue;
                    }
                    break;
                }
                let mut after: libc::termios = std::mem::zeroed();
                let after_ok: u8 = u8::from(
                    libc::tcgetattr(slave, &mut after) == 0 && after.c_lflag == before.c_lflag,
                );
                let exit_code: u8 = if libc::WIFEXITED(st) {
                    libc::WEXITSTATUS(st) as u8
                } else {
                    255
                };
                let report = [exit_code, stops, stop_sig, after_ok];
                let _ = libc::write(pipe_fds[1], report.as_ptr().cast(), report.len());
                libc::close(pipe_fds[1]);
                libc::close(slave);
                libc::_exit(0);
            }
        }

        unsafe {
            libc::close(pipe_fds[1]);
        }

        let ans = b"\x1b]11;rgb:0000/0000/0000\x07\x1b[?62;c";
        let mut buf = Vec::new();
        let mut sent_ans = false;
        let mut report = [0u8; 4];
        let mut got_report = false;
        let deadline = Instant::now() + LIMIT;
        while Instant::now() < deadline {
            let mut tmp = [0u8; 4096];
            let n = unsafe { libc::read(master, tmp.as_mut_ptr().cast(), tmp.len()) };
            if n > 0 {
                buf.extend_from_slice(&tmp[..n as usize]);
            }
            if !sent_ans && find_subslice(&buf, TERMINAL_QUERY) {
                sent_ans = true;
                let _ = unsafe { libc::write(master, ans.as_ptr().cast(), ans.len()) };
            }
            let mut fds = MaybeUninit::<libc::fd_set>::zeroed();
            let fds = unsafe {
                let p = fds.as_mut_ptr();
                libc::FD_ZERO(p);
                libc::FD_SET(pipe_fds[0], p);
                fds.assume_init_mut()
            };
            let mut tv = libc::timeval {
                tv_sec: 0,
                tv_usec: 10_000,
            };
            if unsafe {
                libc::select(
                    pipe_fds[0] + 1,
                    fds,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    &mut tv,
                )
            } > 0
            {
                let r =
                    unsafe { libc::read(pipe_fds[0], report.as_mut_ptr().cast(), report.len()) };
                if r == 4 {
                    got_report = true;
                    read_rest(master, slave, &mut buf);
                    break;
                }
            }
        }
        let mut lead_st: libc::c_int = 0;
        if !got_report {
            unsafe {
                libc::kill(lead, libc::SIGKILL);
            }
        }
        unsafe {
            libc::waitpid(lead, &mut lead_st, 0);
            libc::close(master);
            libc::close(slave);
            libc::close(pipe_fds[0]);
        }
        let out = String::from_utf8_lossy(&buf);
        assert!(
            got_report,
            "timed out waiting for background+fg child: {out:?}"
        );
        assert_eq!(report[0], 0, "expected exit 0, got {} ({out:?})", report[0]);
        assert_eq!(report[1], 1, "expected 1 SIGTTOU stop, got {}", report[1]);
        assert_eq!(
            libc::c_int::from(report[2]),
            libc::SIGTTOU,
            "expected SIGTTOU stop"
        );
        assert_eq!(
            report[3], 1,
            "foreground cooked termios (or PENDIN) not restored after fg"
        );
        assert!(out.contains("got #000000"), "expected color in {out:?}");
    }
}

#[test]
fn session_and_query_brought_to_foreground_after_bg_enter_raw_mode_and_restore_cooked() {
    use std::ffi::CString;

    let bin = CString::new(env!("CARGO_BIN_EXE_flan")).unwrap();

    // Runs `flan` with `args` under a job-control session leader whose shell
    // puts the terminal in raw mode while holding foreground. `on_stops` is
    // the sequence of shell actions (`b'b'` for `bg`, `b'f'` for `fg`).
    let run_job = |args: &[&str],
                   start_bg: bool,
                   on_stops: &[u8],
                   script: &[(&[u8], &[u8])]|
     -> (u8, Vec<u8>, bool, String) {
        let (master, slave) = open_pty();
        let mut before: libc::termios = unsafe { std::mem::zeroed() };
        assert_eq!(unsafe { libc::tcgetattr(slave, &mut before) }, 0);
        before.c_lflag &= !libc::PENDIN;
        assert_eq!(
            unsafe { libc::tcsetattr(slave, libc::TCSAFLUSH, &before) },
            0
        );
        assert_eq!(unsafe { libc::tcgetattr(slave, &mut before) }, 0);

        let flags = unsafe { libc::fcntl(master, libc::F_GETFL) };
        assert!(flags >= 0);
        assert_eq!(
            unsafe { libc::fcntl(master, libc::F_SETFL, flags | libc::O_NONBLOCK) },
            0
        );

        let mut pipe_fds = [-1 as libc::c_int; 2];
        assert_eq!(unsafe { libc::pipe(pipe_fds.as_mut_ptr()) }, 0);

        let c_args: Vec<CString> = std::iter::once(bin.clone())
            .chain(args.iter().map(|s| CString::new(*s).unwrap()))
            .collect();
        let mut argv_ptrs: Vec<*const libc::c_char> = c_args.iter().map(|s| s.as_ptr()).collect();
        argv_ptrs.push(std::ptr::null());

        let env_term = CString::new("TERM=xterm-256color").unwrap();
        let env_path = CString::new(format!(
            "PATH={}",
            std::env::var("PATH").unwrap_or_default()
        ))
        .unwrap();
        let envp = [env_term.as_ptr(), env_path.as_ptr(), std::ptr::null()];

        let lead = unsafe { libc::fork() };
        assert!(lead >= 0);
        if lead == 0 {
            unsafe {
                libc::close(master);
                libc::close(pipe_fds[0]);
                if libc::setsid() < 0 {
                    libc::_exit(90);
                }
                if libc::ioctl(slave, libc::TIOCSCTTY as libc::c_ulong, 0) < 0 {
                    libc::_exit(91);
                }
                libc::signal(libc::SIGTTOU, libc::SIG_IGN);
                let mut shell_raw = before;
                shell_raw.c_lflag &= !(libc::ICANON | libc::ECHO);

                let take_shell = || {
                    libc::tcsetpgrp(slave, libc::getpgrp());
                    libc::tcsetattr(slave, libc::TCSANOW, &shell_raw);
                };
                if start_bg {
                    take_shell();
                }

                let child = libc::fork();
                if child < 0 {
                    libc::_exit(92);
                }
                if child == 0 {
                    libc::close(pipe_fds[1]);
                    libc::setpgid(0, 0);
                    if !start_bg {
                        libc::tcsetpgrp(slave, libc::getpid());
                    }
                    libc::signal(libc::SIGTTOU, libc::SIG_DFL);
                    let mut set: libc::sigset_t = std::mem::zeroed();
                    libc::sigemptyset(&mut set);
                    for sig in [
                        libc::SIGINT,
                        libc::SIGQUIT,
                        libc::SIGTERM,
                        libc::SIGHUP,
                        libc::SIGTSTP,
                        libc::SIGTTOU,
                    ] {
                        libc::signal(sig, libc::SIG_DFL);
                        libc::sigaddset(&mut set, sig);
                    }
                    libc::sigprocmask(libc::SIG_UNBLOCK, &set, std::ptr::null_mut());
                    for fd in 0..3 {
                        libc::dup2(slave, fd);
                    }
                    if slave > 2 {
                        libc::close(slave);
                    }
                    libc::execve(bin.as_ptr(), argv_ptrs.as_ptr(), envp.as_ptr());
                    libc::_exit(99);
                }

                let mut act_idx = 0usize;
                let mut stop_sigs = [0u8; 8];
                let mut stop_len = 0usize;
                let mut st: libc::c_int = 0;
                loop {
                    let r = libc::waitpid(child, &mut st, libc::WUNTRACED);
                    if r < 0 {
                        if io::Error::last_os_error().raw_os_error() == Some(libc::EINTR) {
                            continue;
                        }
                        libc::_exit(93);
                    }
                    if libc::WIFSTOPPED(st) {
                        if stop_len < stop_sigs.len() {
                            stop_sigs[stop_len] = libc::WSTOPSIG(st) as u8;
                            stop_len += 1;
                        }
                        if act_idx >= on_stops.len() {
                            libc::kill(-child, libc::SIGKILL);
                            continue;
                        }
                        let act = on_stops[act_idx];
                        act_idx += 1;
                        libc::usleep(40_000);
                        if act == b'b' {
                            take_shell();
                            libc::kill(-child, libc::SIGCONT);
                        } else {
                            libc::tcsetattr(slave, libc::TCSANOW, &before);
                            libc::tcsetpgrp(slave, child);
                            libc::kill(-child, libc::SIGCONT);
                        }
                        continue;
                    }
                    break;
                }
                let mut after: libc::termios = std::mem::zeroed();
                let after_ok: u8 = u8::from(
                    libc::tcgetattr(slave, &mut after) == 0 && after.c_lflag == before.c_lflag,
                );
                let exit_code: u8 = if libc::WIFEXITED(st) {
                    libc::WEXITSTATUS(st) as u8
                } else {
                    255
                };
                let mut report = [0u8; 11];
                report[0] = exit_code;
                report[1] = after_ok;
                report[2] = stop_len as u8;
                report[3..3 + stop_len].copy_from_slice(&stop_sigs[..stop_len]);
                let _ = libc::write(pipe_fds[1], report.as_ptr().cast(), report.len());
                libc::close(pipe_fds[1]);
                libc::close(slave);
                libc::_exit(0);
            }
        }

        unsafe {
            libc::close(pipe_fds[1]);
        }

        let mut buf = Vec::new();
        let mut step = 0usize;
        let mut mark = 0usize;
        let mut report = [0u8; 11];
        let mut got_report = false;
        let deadline = Instant::now() + LIMIT;
        while Instant::now() < deadline {
            let mut tmp = [0u8; 4096];
            let n = unsafe { libc::read(master, tmp.as_mut_ptr().cast(), tmp.len()) };
            if n > 0 {
                buf.extend_from_slice(&tmp[..n as usize]);
            }
            if step < script.len() {
                let (expect, send) = script[step];
                if find_subslice(&buf[mark..], expect) {
                    mark = buf.len();
                    step += 1;
                    let mut off = 0;
                    while off < send.len() {
                        let w = unsafe {
                            libc::write(master, send[off..].as_ptr().cast(), send.len() - off)
                        };
                        if w > 0 {
                            off += w as usize;
                        } else {
                            std::thread::sleep(Duration::from_millis(5));
                        }
                    }
                }
            }
            let mut fds = MaybeUninit::<libc::fd_set>::zeroed();
            let fds = unsafe {
                let p = fds.as_mut_ptr();
                libc::FD_ZERO(p);
                libc::FD_SET(pipe_fds[0], p);
                fds.assume_init_mut()
            };
            let mut tv = libc::timeval {
                tv_sec: 0,
                tv_usec: 10_000,
            };
            if unsafe {
                libc::select(
                    pipe_fds[0] + 1,
                    fds,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    &mut tv,
                )
            } > 0
            {
                let r =
                    unsafe { libc::read(pipe_fds[0], report.as_mut_ptr().cast(), report.len()) };
                if r == report.len() as isize {
                    got_report = true;
                    read_rest(master, slave, &mut buf);
                    break;
                }
            }
        }
        let mut lead_st: libc::c_int = 0;
        if !got_report {
            unsafe {
                libc::kill(lead, libc::SIGKILL);
            }
        }
        unsafe {
            libc::waitpid(lead, &mut lead_st, 0);
            libc::close(master);
            libc::close(slave);
            libc::close(pipe_fds[0]);
        }
        let out = String::from_utf8_lossy(&buf).into_owned();
        assert!(
            got_report,
            "timed out waiting for job: step={step} out={out:?}"
        );
        let stop_len = usize::from(report[2]).min(8);
        (
            report[0],
            report[3..3 + stop_len].to_vec(),
            report[1] == 1,
            out,
        )
    };

    let ans = b"\x1b]11;rgb:0000/0000/0000\x07\x1b[?62;c";

    // The prompt after each result: before it, the terminal would take `Ctrl-D` for
    // itself.
    const AFTER_42: &[u8] = b"42\x1b[0m\r\n\x1b[?2004h\x1b[>4;1m\r> \x1b[K";
    const AFTER_9: &[u8] = b"9\x1b[0m\r\n\x1b[?2004h\x1b[>4;1m\r> \x1b[K";

    // 1. `flan &` then `fg`: first entry is already in raw mode (no doubled echo).
    let (code, stops, after_ok, out) = run_job(
        &[],
        true,
        b"f",
        &[
            (TERMINAL_QUERY, ans),
            (PROMPT_READY, b"41\x7f0 + 2\r"),
            (AFTER_42, b"1 + 7\x7f8\r"),
            (AFTER_9, b"\x04"),
        ],
    );
    assert_eq!(code, 0, "out={out:?}");
    assert_eq!(stops, vec![libc::SIGTTOU as u8], "out={out:?}");
    assert!(after_ok, "termios not restored after & fg");
    assert!(out.contains("42") && out.contains("9"), "out={out:?}");
    assert!(
        !out.contains("41\x08 \x080 + 2"),
        "terminal line discipline echoed input in cooked mode: {out:?}"
    );

    // 2. Session `Ctrl-Z` at prompt, `bg`, `bg`, `fg`: next entry is in raw mode.
    let (code, stops, after_ok, out) = run_job(
        &[],
        false,
        b"bbf",
        &[
            (TERMINAL_QUERY, ans),
            (PROMPT_READY, b"\x1a"),
            (PROMPT_READY, b"41\x7f0 + 2\r"),
            (AFTER_42, b"1 + 7\x7f8\r"),
            (AFTER_9, b"\x04"),
        ],
    );
    assert_eq!(code, 0, "out={out:?}");
    assert_eq!(
        stops,
        vec![
            libc::SIGTSTP as u8,
            libc::SIGTTOU as u8,
            libc::SIGTTOU as u8
        ],
        "out={out:?}"
    );
    assert!(after_ok, "termios not restored after ^Z bg bg fg");
    assert!(out.contains("42") && out.contains("9"), "out={out:?}");
    assert!(
        !out.contains("41\x08 \x080 + 2"),
        "terminal line discipline echoed input in cooked mode: {out:?}"
    );

    // 3. Background `queryBackground()` across `&`, `bg`, `fg` under raw shell:
    //    never captures shell's raw settings and restores foreground cooked mode.
    let (code, stops, after_ok, out) = run_job(
        &[
            "--tty=none",
            "--eval",
            "const c = terminal.queryBackground() ?? \"none\"; stdout.printStr(`got ${c}`)",
        ],
        true,
        b"bf",
        &[(TERMINAL_QUERY, ans)],
    );
    assert_eq!(code, 0, "out={out:?}");
    assert_eq!(
        stops,
        vec![libc::SIGTTOU as u8, libc::SIGTTOU as u8],
        "out={out:?}"
    );
    assert!(after_ok, "termios not restored after & bg fg query");
    assert!(out.contains("got #000000"), "out={out:?}");
}
