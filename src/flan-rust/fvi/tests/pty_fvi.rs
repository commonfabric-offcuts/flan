#![cfg(unix)]

use std::io;
use std::mem::MaybeUninit;
use std::os::fd::{FromRawFd, RawFd};
use std::os::unix::process::CommandExt;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

const TERMINAL_QUERY: &[u8] = b"\x1b]11;?\x07\x1b[c";
const DARK_INT_123: &str = "\x1b[38;5;104m123\x1b[0m";
const LIGHT_INT_123: &str = "\x1b[38;5;4m123\x1b[0m";

static OPENING_PTY: Mutex<()> = Mutex::new(());

fn open_pty() -> (RawFd, RawFd) {
    let mut master: libc::c_int = -1;
    let mut slave: libc::c_int = -1;
    let mut ws: libc::winsize = unsafe { std::mem::zeroed() };
    ws.ws_row = 24;
    ws.ws_col = 80;

    let _opening = OPENING_PTY.lock().unwrap_or_else(PoisonError::into_inner);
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

struct PtyRun {
    master: RawFd,
    child: Child,
    buf: Vec<u8>,
}

impl PtyRun {
    fn spawn(args: &[&str]) -> Self {
        let (master, slave) = open_pty();
        let flags = unsafe { libc::fcntl(master, libc::F_GETFL) };
        assert!(flags >= 0);
        assert_eq!(
            unsafe { libc::fcntl(master, libc::F_SETFL, flags | libc::O_NONBLOCK) },
            0
        );

        let slave_in = unsafe { libc::dup(slave) };
        let slave_out = unsafe { libc::dup(slave) };
        let slave_err = unsafe { libc::dup(slave) };
        assert!(slave_in >= 0 && slave_out >= 0 && slave_err >= 0);
        unsafe { libc::close(slave) };

        let mut cmd = Command::new(env!("CARGO_BIN_EXE_fvi"));
        cmd.args(args)
            .env("TERM", "xterm-256color")
            .env_remove("COLORTERM")
            .env_remove("NO_COLOR")
            .env_remove("FLAN_TTY")
            .stdin(unsafe { Stdio::from_raw_fd(slave_in) })
            .stdout(unsafe { Stdio::from_raw_fd(slave_out) })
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

        let child = cmd.spawn().expect("spawn fvi in PTY");
        Self {
            master,
            child,
            buf: Vec::new(),
        }
    }

    fn write_master(&self, bytes: &[u8]) {
        let mut rest = bytes;
        while !rest.is_empty() {
            let n = unsafe { libc::write(self.master, rest.as_ptr().cast(), rest.len()) };
            if n > 0 {
                rest = &rest[n as usize..];
                continue;
            }
            let err = io::Error::last_os_error();
            if err.kind() == io::ErrorKind::Interrupted || err.kind() == io::ErrorKind::WouldBlock {
                std::thread::sleep(Duration::from_millis(2));
                continue;
            }
            panic!("write master failed: {err}");
        }
    }

    fn drain_once(&mut self, timeout: Duration) -> bool {
        let mut fds = MaybeUninit::<libc::fd_set>::zeroed();
        let fds = unsafe {
            let ptr = fds.as_mut_ptr();
            libc::FD_ZERO(ptr);
            libc::FD_SET(self.master, ptr);
            ptr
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
                &raw mut tv,
            )
        };
        if rc <= 0 {
            return false;
        }
        let mut tmp = [0u8; 4096];
        let n = unsafe { libc::read(self.master, tmp.as_mut_ptr().cast(), tmp.len()) };
        if n > 0 {
            self.buf.extend_from_slice(&tmp[..n as usize]);
            true
        } else {
            false
        }
    }

    fn wait_for(&mut self, needle: &[u8], timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        loop {
            if self.buf.windows(needle.len()).any(|w| w == needle) {
                return true;
            }
            let now = Instant::now();
            if now >= deadline {
                return false;
            }
            let wait = (deadline - now).min(Duration::from_millis(50));
            self.drain_once(wait);
        }
    }

    fn wait_exit(mut self, timeout: Duration) -> (ExitStatus, String) {
        let deadline = Instant::now() + timeout;
        let status = loop {
            self.drain_once(Duration::from_millis(20));
            if let Some(st) = self.child.try_wait().expect("try_wait") {
                while self.drain_once(Duration::from_millis(20)) {}
                break st;
            }
            assert!(
                Instant::now() < deadline,
                "timed out waiting for fvi exit; output so far: {:?}",
                String::from_utf8_lossy(&self.buf)
            );
        };
        let out = String::from_utf8_lossy(&self.buf).into_owned();
        (status, out)
    }
}

impl Drop for PtyRun {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        unsafe { libc::close(self.master) };
    }
}

#[test]
fn fvi_queries_osc11_background_and_styles_output_in_pty() {
    // Dark background reply -> dark xterm-256 palette for int 123.
    let mut dark = PtyRun::spawn(&["--no-read", "--write-format=compact", "123"]);
    assert!(
        dark.wait_for(TERMINAL_QUERY, Duration::from_secs(5)),
        "expected OSC 11 query; got {:?}",
        String::from_utf8_lossy(&dark.buf)
    );
    dark.write_master(b"\x1b]11;rgb:0000/0000/0000\x07\x1b[?62c");
    let (st, out) = dark.wait_exit(Duration::from_secs(5));
    assert_eq!(st.code(), Some(0));
    assert!(
        out.contains(DARK_INT_123),
        "expected dark-styled 123; got {out:?}"
    );

    // Light background reply -> light xterm-256 palette for int 123.
    let mut light = PtyRun::spawn(&["--no-read", "--write-format=compact", "123"]);
    assert!(light.wait_for(TERMINAL_QUERY, Duration::from_secs(5)));
    light.write_master(b"\x1b]11;rgb:ffff/ffff/ffff\x07\x1b[?62c");
    let (st, out) = light.wait_exit(Duration::from_secs(5));
    assert_eq!(st.code(), Some(0));
    assert!(
        out.contains(LIGHT_INT_123),
        "expected light-styled 123; got {out:?}"
    );

    // `--tty=none` suppresses OSC 11 query and ANSI escapes completely.
    let none = PtyRun::spawn(&["--no-read", "--tty=none", "--write-format=compact", "123"]);
    let (st, out) = none.wait_exit(Duration::from_secs(5));
    assert_eq!(st.code(), Some(0));
    assert!(
        !out.contains('\x1b'),
        "unexpected ANSI escape under --tty=none: {out:?}"
    );
    assert_eq!(out.replace("\r\n", "\n"), "123\n");
}

#[test]
fn fvi_starts_error_on_fresh_line_at_terminal_and_respects_tty_none_and_closed_stderr() {
    // At a terminal, a partial line ends with a newline before the error message.
    let p = PtyRun::spawn(&[
        "--no-read",
        "--tty={ color: @none }",
        "stdout.printStr(\"part\"); [1][@x]",
    ]);
    let (st, out) = p.wait_exit(Duration::from_secs(5));
    assert_eq!(st.code(), Some(1));
    let norm = out.replace("\r\n", "\n");
    assert!(
        norm.starts_with("part\n(program):1:26-32:"),
        "expected newline between partial line and error; got {norm:?}"
    );

    // With `--tty=none`, the error starts immediately where the output left off.
    let p_none = PtyRun::spawn(&[
        "--no-read",
        "--tty=none",
        "stdout.printStr(\"part\"); [1][@x]",
    ]);
    let (st, out) = p_none.wait_exit(Duration::from_secs(5));
    assert_eq!(st.code(), Some(1));
    let norm = out.replace("\r\n", "\n");
    assert!(
        norm.starts_with("part(program):1:26-32:"),
        "expected no inserted newline under --tty=none; got {norm:?}"
    );

    // With `stderr.close()`, neither error nor trailing newline is written.
    let p_closed = PtyRun::spawn(&[
        "--no-read",
        "--tty={ color: @none }",
        "stdout.printStr(\"part\"); stderr.close(); [1][@x]",
    ]);
    let (st, out) = p_closed.wait_exit(Duration::from_secs(5));
    assert_eq!(st.code(), Some(1));
    let norm = out.replace("\r\n", "\n");
    assert_eq!(norm, "part", "expected only 'part' with closed stderr");
}
