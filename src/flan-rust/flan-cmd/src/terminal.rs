//! Platform terminal helpers: column width (`TIOCGWINSZ`), OSC 11
//! background-color query against `/dev/tty`, non-canonical raw mode for the
//! interactive prompt, and signal-safe terminal restoration.
//!
//! Based on `src/flan-js/cli-node/export/TerminalQuery.js`, `NodeIo.js`, and
//! `NodeRepl.js`.

#[cfg(unix)]
use std::sync::atomic::{AtomicBool, Ordering};

use flan::tty::Rgb;

#[cfg(unix)]
static SIGINT_RECEIVED: AtomicBool = AtomicBool::new(false);

#[cfg(unix)]
static RAW_MODE_ACTIVE: AtomicBool = AtomicBool::new(false);

#[cfg(unix)]
static mut SAVED_TERMIOS: libc::termios = unsafe { std::mem::zeroed() };

/// RAII guard that holds `stdin` in non-canonical raw mode while waiting at the
/// interactive prompt and restores cooked mode on drop.
pub struct RawModeGuard {
    active: bool,
}

impl Drop for RawModeGuard {
    fn drop(&mut self) {
        if self.active {
            restore_cooked_mode();
        }
    }
}

/// Switches `stdin` into non-canonical mode with `ECHO`, `ISIG`, `IEXTEN`,
/// `ICRNL`, and `IXON` disabled (`VMIN = 1`, `VTIME = 0`), using `TCSANOW` so
/// typed-ahead bytes in the kernel input queue are preserved.
pub fn enter_raw_mode() -> RawModeGuard {
    #[cfg(unix)]
    {
        let mut orig: libc::termios = unsafe { std::mem::zeroed() };
        // SAFETY: `tcgetattr` writes the current terminal attributes into
        // `orig` when `STDIN_FILENO` refers to a terminal.
        if unsafe { libc::tcgetattr(libc::STDIN_FILENO, &mut orig) } != 0 {
            return RawModeGuard { active: false };
        }
        // SAFETY: `SAVED_TERMIOS` is only read by `restore_cooked_mode` and
        // fatal signal handlers after `RAW_MODE_ACTIVE` is published with
        // `Ordering::Release`.
        unsafe {
            *std::ptr::addr_of_mut!(SAVED_TERMIOS) = orig;
        }
        let mut raw = orig;
        raw.c_lflag &= !(libc::ICANON | libc::ECHO | libc::ISIG | libc::IEXTEN);
        raw.c_iflag &= !(libc::ICRNL | libc::IXON);
        raw.c_cc[libc::VMIN] = 1;
        raw.c_cc[libc::VTIME] = 0;

        RAW_MODE_ACTIVE.store(true, Ordering::Release);
        // SAFETY: `tcsetattr(TCSANOW)` applies `raw` to `STDIN_FILENO` without
        // discarding unread typed-ahead input.
        if unsafe { libc::tcsetattr(libc::STDIN_FILENO, libc::TCSANOW, &raw) } != 0 {
            RAW_MODE_ACTIVE.store(false, Ordering::Release);
            return RawModeGuard { active: false };
        }
        RawModeGuard { active: true }
    }
    #[cfg(not(unix))]
    {
        RawModeGuard { active: false }
    }
}

/// Restores `stdin` to the cooked terminal attributes saved by
/// [`enter_raw_mode`], if raw mode is currently active. Safe to call on exit or
/// `EPIPE`.
pub fn restore_cooked_mode() {
    #[cfg(unix)]
    {
        if RAW_MODE_ACTIVE.swap(false, Ordering::AcqRel) {
            // SAFETY: `SAVED_TERMIOS` was initialized before `RAW_MODE_ACTIVE`
            // became `true`, and `tcsetattr` is async-signal-safe.
            unsafe {
                libc::tcsetattr(
                    libc::STDIN_FILENO,
                    libc::TCSANOW,
                    std::ptr::addr_of!(SAVED_TERMIOS),
                );
            }
        }
    }
}

/// Returns the column width of `stdout`, if attached to a terminal that
/// reports a positive column count.
pub fn stdout_columns() -> Option<usize> {
    #[cfg(unix)]
    {
        terminal_columns(libc::STDOUT_FILENO)
    }
    #[cfg(not(unix))]
    {
        None
    }
}

/// Returns the column width of `stderr`, if attached to a terminal that
/// reports a positive column count.
pub fn stderr_columns() -> Option<usize> {
    #[cfg(unix)]
    {
        terminal_columns(libc::STDERR_FILENO)
    }
    #[cfg(not(unix))]
    {
        None
    }
}

/// Queries the controlling terminal (`/dev/tty`) for its background color
/// using OSC 11 + DA1 sentinel with a 1-second deadline, restoring terminal
/// settings before returning.
pub fn query_background() -> Option<Rgb> {
    #[cfg(unix)]
    {
        unix::query_background()
    }
    #[cfg(not(unix))]
    {
        None
    }
}

/// Installs interactive-session signal handlers:
/// * `SIGINT`: non-restarting handler setting `SIGINT_RECEIVED` so `Ctrl-C`
///   outside raw mode does not kill the session.
/// * `SIGTERM` and `SIGHUP`: async-signal-safe restoration of cooked mode
///   before re-raising the default signal action.
pub fn install_session_signal_handlers() {
    #[cfg(unix)]
    {
        extern "C" fn handle_sigint(_sig: libc::c_int) {
            SIGINT_RECEIVED.store(true, Ordering::SeqCst);
        }

        extern "C" fn handle_fatal(sig: libc::c_int) {
            if RAW_MODE_ACTIVE.swap(false, Ordering::AcqRel) {
                // SAFETY: `tcsetattr` is POSIX async-signal-safe and
                // `SAVED_TERMIOS` was initialized before `RAW_MODE_ACTIVE`.
                unsafe {
                    libc::tcsetattr(
                        libc::STDIN_FILENO,
                        libc::TCSANOW,
                        std::ptr::addr_of!(SAVED_TERMIOS),
                    );
                }
            }
            // SAFETY: Restoring `SIG_DFL` and re-raising `sig` terminates with
            // the original signal status.
            unsafe {
                libc::signal(sig, libc::SIG_DFL);
                libc::raise(sig);
            }
        }

        let mut sa_int: libc::sigaction = unsafe { std::mem::zeroed() };
        sa_int.sa_sigaction = handle_sigint as *const () as usize;
        sa_int.sa_flags = 0;

        let mut sa_fatal: libc::sigaction = unsafe { std::mem::zeroed() };
        sa_fatal.sa_sigaction = handle_fatal as *const () as usize;
        sa_fatal.sa_flags = 0;

        // SAFETY: `sigemptyset` initializes masks and `sigaction` installs
        // async-signal-safe handlers.
        unsafe {
            libc::sigemptyset(&mut sa_int.sa_mask);
            libc::sigaction(libc::SIGINT, &sa_int, std::ptr::null_mut());

            libc::sigemptyset(&mut sa_fatal.sa_mask);
            libc::sigaction(libc::SIGTERM, &sa_fatal, std::ptr::null_mut());
            libc::sigaction(libc::SIGHUP, &sa_fatal, std::ptr::null_mut());
        }
    }
}

/// Returns `true` if a `SIGINT` has arrived since the last call, clearing the
/// flag.
pub fn take_sigint() -> bool {
    #[cfg(unix)]
    {
        SIGINT_RECEIVED.swap(false, Ordering::SeqCst)
    }
    #[cfg(not(unix))]
    {
        false
    }
}

#[cfg(unix)]
fn terminal_columns(fd: libc::c_int) -> Option<usize> {
    let mut ws: libc::winsize = unsafe { std::mem::zeroed() };
    // SAFETY: `ioctl(TIOCGWINSZ)` writes a `libc::winsize` into `ws` when `fd`
    // refers to a terminal; non-zero return means `fd` is not a terminal or
    // has no window size.
    let rc = unsafe { libc::ioctl(fd, libc::TIOCGWINSZ, &mut ws) };
    if rc == 0 && ws.ws_col > 0 {
        Some(usize::from(ws.ws_col))
    } else {
        None
    }
}

#[cfg(unix)]
mod unix {
    use std::ffi::CStr;
    use std::mem::MaybeUninit;
    use std::time::{Duration, Instant};

    use flan::tty::{Rgb, TERMINAL_QUERY, scan_terminal_reply};

    const TIMEOUT: Duration = Duration::from_millis(1000);
    const DEV_TTY: &CStr = c"/dev/tty";

    struct RawTtyGuard {
        fd: libc::c_int,
        orig: Option<libc::termios>,
    }

    impl Drop for RawTtyGuard {
        fn drop(&mut self) {
            if let Some(ref orig) = self.orig {
                // SAFETY: `orig` was populated by `tcgetattr` on `self.fd`.
                unsafe {
                    libc::tcsetattr(self.fd, libc::TCSADRAIN, orig);
                }
            }
            // SAFETY: `self.fd` is an open descriptor owned exclusively by this guard.
            unsafe {
                libc::close(self.fd);
            }
        }
    }

    pub(super) fn query_background() -> Option<Rgb> {
        // SAFETY: `DEV_TTY` is a NUL-terminated static path.
        let fd = unsafe {
            libc::open(
                DEV_TTY.as_ptr(),
                libc::O_RDWR | libc::O_NONBLOCK | libc::O_NOCTTY,
            )
        };
        if fd < 0 {
            return None;
        }

        let mut guard = RawTtyGuard { fd, orig: None };

        let mut orig = MaybeUninit::<libc::termios>::uninit();
        // SAFETY: `fd` is an open terminal descriptor.
        if unsafe { libc::tcgetattr(fd, orig.as_mut_ptr()) } != 0 {
            return None;
        }
        // SAFETY: `tcgetattr` succeeded and initialized `orig`.
        let orig = unsafe { orig.assume_init() };
        let mut raw = orig;
        // SAFETY: `cfmakeraw` configures a valid `termios` struct.
        unsafe {
            libc::cfmakeraw(&mut raw);
        }
        // SAFETY: `fd` is open and `raw` is initialized.
        if unsafe { libc::tcsetattr(fd, libc::TCSADRAIN, &raw) } != 0 {
            return None;
        }
        guard.orig = Some(orig);

        if !write_all_nonblocking(fd, TERMINAL_QUERY) {
            return None;
        }

        let bytes = read_replies(fd);
        drop(guard);

        scan_terminal_reply(&bytes).color
    }

    fn write_all_nonblocking(fd: libc::c_int, mut buf: &[u8]) -> bool {
        let deadline = Instant::now() + TIMEOUT;
        while !buf.is_empty() {
            // SAFETY: `buf.as_ptr()` is valid for `buf.len()` bytes.
            let n = unsafe { libc::write(fd, buf.as_ptr().cast(), buf.len()) };
            if n > 0 {
                buf = &buf[n as usize..];
                continue;
            }
            if n < 0 {
                let err = std::io::Error::last_os_error();
                if err.raw_os_error() == Some(libc::EINTR) {
                    continue;
                }
                if err.raw_os_error() == Some(libc::EAGAIN)
                    || err.raw_os_error() == Some(libc::EWOULDBLOCK)
                {
                    let Some(rem) = deadline.checked_duration_since(Instant::now()) else {
                        return false;
                    };
                    let ms = rem.as_millis().min(i32::MAX as u128) as libc::c_int;
                    let mut pfd = libc::pollfd {
                        fd,
                        events: libc::POLLOUT,
                        revents: 0,
                    };
                    // SAFETY: single valid `pollfd`.
                    let rc = unsafe { libc::poll(&mut pfd, 1, ms) };
                    if rc <= 0 {
                        return false;
                    }
                    continue;
                }
            }
            return false;
        }
        true
    }

    fn read_replies(fd: libc::c_int) -> Vec<u8> {
        let deadline = Instant::now() + TIMEOUT;
        let mut all = Vec::with_capacity(128);
        let mut buf = [0u8; 256];

        while let Some(rem) = deadline.checked_duration_since(Instant::now()) {
            let ms = rem.as_millis().min(i32::MAX as u128) as libc::c_int;
            let mut pfd = libc::pollfd {
                fd,
                events: libc::POLLIN,
                revents: 0,
            };
            // SAFETY: single valid `pollfd`.
            let rc = unsafe { libc::poll(&mut pfd, 1, ms) };
            if rc < 0 {
                if std::io::Error::last_os_error().raw_os_error() == Some(libc::EINTR) {
                    continue;
                }
                break;
            }
            if rc == 0 {
                break;
            }
            if (pfd.revents & (libc::POLLERR | libc::POLLHUP | libc::POLLNVAL)) != 0
                && (pfd.revents & libc::POLLIN) == 0
            {
                break;
            }

            // SAFETY: `buf` is valid for `buf.len()` bytes.
            let n = unsafe { libc::read(fd, buf.as_mut_ptr().cast(), buf.len()) };
            if n > 0 {
                all.extend_from_slice(&buf[..n as usize]);
                if scan_terminal_reply(&all).complete {
                    break;
                }
            } else if n == 0 {
                break;
            } else {
                let raw_err = std::io::Error::last_os_error().raw_os_error();
                if raw_err == Some(libc::EINTR)
                    || raw_err == Some(libc::EAGAIN)
                    || raw_err == Some(libc::EWOULDBLOCK)
                {
                    continue;
                }
                break;
            }
        }

        all
    }
}
