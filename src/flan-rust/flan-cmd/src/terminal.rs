//! Platform terminal helpers: column width (`TIOCGWINSZ`), non-canonical raw
//! mode for the interactive prompt, and signal-safe terminal restoration.
//!
//! Based on `src/flan-js/cli-node/export/NodeIo.js` and `NodeRepl.js`.

#[cfg(unix)]
use std::sync::atomic::{AtomicBool, Ordering};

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

#[cfg(unix)]
fn fatal_signal_set() -> libc::sigset_t {
    let mut set: libc::sigset_t = unsafe { std::mem::zeroed() };
    // SAFETY: `sigemptyset`/`sigaddset` operate on a local `sigset_t`.
    unsafe {
        libc::sigemptyset(&mut set);
        libc::sigaddset(&mut set, libc::SIGINT);
        libc::sigaddset(&mut set, libc::SIGTERM);
        libc::sigaddset(&mut set, libc::SIGHUP);
    }
    set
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
        // Never save `PENDIN` as part of the restored cooked settings.
        orig.c_lflag &= !libc::PENDIN;
        let mut raw = orig;
        raw.c_lflag &= !(libc::ICANON | libc::ECHO | libc::ISIG | libc::IEXTEN);
        raw.c_iflag &= !(libc::ICRNL | libc::IXON);
        raw.c_cc[libc::VMIN] = 1;
        raw.c_cc[libc::VTIME] = 0;

        let block_set = fatal_signal_set();
        let mut old_mask: libc::sigset_t = unsafe { std::mem::zeroed() };
        // SAFETY: Block terminating signals while updating `SAVED_TERMIOS`,
        // publishing `RAW_MODE_ACTIVE`, and switching `stdin` into raw mode so
        // the fatal handler never sees half-updated state.
        unsafe {
            libc::sigprocmask(libc::SIG_BLOCK, &block_set, &mut old_mask);
            *std::ptr::addr_of_mut!(SAVED_TERMIOS) = orig;
            RAW_MODE_ACTIVE.store(true, Ordering::Release);
        }
        let rc = unsafe { libc::tcsetattr(libc::STDIN_FILENO, libc::TCSANOW, &raw) };
        if rc != 0 {
            RAW_MODE_ACTIVE.store(false, Ordering::Release);
        }
        unsafe {
            libc::sigprocmask(libc::SIG_SETMASK, &old_mask, std::ptr::null_mut());
        }
        RawModeGuard { active: rc == 0 }
    }
    #[cfg(not(unix))]
    {
        RawModeGuard { active: false }
    }
}

/// Restores `stdin` to the cooked terminal attributes saved by
/// [`enter_raw_mode`], if raw mode is currently active. Uses `TCSAFLUSH` when
/// the input queue is empty so macOS does not leave `PENDIN` set, and
/// `TCSANOW` when typed-ahead bytes are waiting so nothing is discarded.
pub fn restore_cooked_mode() {
    #[cfg(unix)]
    restore_cooked_mode_with_hook(|| {});
}

#[cfg(unix)]
fn restore_cooked_mode_with_hook(after_swap_hook: impl FnOnce()) {
    let block_set = fatal_signal_set();
    let mut old_mask: libc::sigset_t = unsafe { std::mem::zeroed() };
    // SAFETY: Mask fatal signals across clearing `RAW_MODE_ACTIVE` and calling
    // `tcsetattr` so a signal arriving at the handoff cannot skip restoration.
    unsafe {
        libc::sigprocmask(libc::SIG_BLOCK, &block_set, &mut old_mask);
    }
    if RAW_MODE_ACTIVE.swap(false, Ordering::AcqRel) {
        after_swap_hook();
        let mut avail: libc::c_int = 1;
        // SAFETY: `ioctl(FIONREAD)` writes the unread byte count into `avail`.
        let rc = unsafe { libc::ioctl(libc::STDIN_FILENO, libc::FIONREAD, &mut avail) };
        let action = if rc == 0 && avail == 0 {
            libc::TCSAFLUSH
        } else {
            libc::TCSANOW
        };
        // SAFETY: `SAVED_TERMIOS` was initialized before `RAW_MODE_ACTIVE`
        // became `true`, and `tcsetattr` is async-signal-safe.
        unsafe {
            libc::tcsetattr(
                libc::STDIN_FILENO,
                action,
                std::ptr::addr_of!(SAVED_TERMIOS),
            );
        }
    }
    unsafe {
        libc::sigprocmask(libc::SIG_SETMASK, &old_mask, std::ptr::null_mut());
    }
}

/// Ensures `PENDIN` is cleared when leaving an interactive session if no
/// unread bytes remain in `stdin`.
pub fn finalize_session_termios() {
    #[cfg(unix)]
    {
        let mut cur: libc::termios = unsafe { std::mem::zeroed() };
        if unsafe { libc::tcgetattr(libc::STDIN_FILENO, &mut cur) } == 0
            && (cur.c_lflag & libc::PENDIN) != 0
        {
            let mut avail: libc::c_int = 1;
            let rc = unsafe { libc::ioctl(libc::STDIN_FILENO, libc::FIONREAD, &mut avail) };
            if rc == 0 && avail == 0 {
                cur.c_lflag &= !libc::PENDIN;
                unsafe {
                    libc::tcsetattr(libc::STDIN_FILENO, libc::TCSAFLUSH, &cur);
                }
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
                        libc::TCSAFLUSH,
                        std::ptr::addr_of!(SAVED_TERMIOS),
                    );
                }
            }
            // SAFETY: Restoring `SIG_DFL`, unblocking `sig`, and re-raising
            // terminates with the original signal status.
            unsafe {
                libc::signal(sig, libc::SIG_DFL);
                let mut unblock: libc::sigset_t = std::mem::zeroed();
                libc::sigemptyset(&mut unblock);
                libc::sigaddset(&mut unblock, sig);
                libc::sigprocmask(libc::SIG_UNBLOCK, &unblock, std::ptr::null_mut());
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

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn sigterm_delivered_during_restore_handoff_still_restores_cooked_mode() {
        let mut master: libc::c_int = -1;
        let mut slave: libc::c_int = -1;
        // SAFETY: `openpty` creates a fresh PTY pair for this test.
        assert_eq!(
            unsafe {
                libc::openpty(
                    &mut master,
                    &mut slave,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                )
            },
            0
        );

        let mut orig: libc::termios = unsafe { std::mem::zeroed() };
        assert_eq!(unsafe { libc::tcgetattr(slave, &mut orig) }, 0);
        orig.c_lflag |= libc::ICANON | libc::ECHO | libc::ISIG;
        orig.c_lflag &= !libc::PENDIN;
        assert_eq!(unsafe { libc::tcsetattr(slave, libc::TCSAFLUSH, &orig) }, 0);

        // SAFETY: Fork a child that puts `slave` on fd 0, enters raw mode,
        // installs the fatal handler, and raises `SIGTERM` inside the exact
        // handoff window between `RAW_MODE_ACTIVE.swap(false)` and `tcsetattr`.
        let pid = unsafe { libc::fork() };
        assert!(pid >= 0, "fork failed");
        if pid == 0 {
            unsafe {
                libc::close(master);
                if libc::dup2(slave, libc::STDIN_FILENO) < 0 {
                    libc::_exit(91);
                }
                if slave != libc::STDIN_FILENO {
                    libc::close(slave);
                }
            }
            install_session_signal_handlers();
            let guard = enter_raw_mode();
            if !guard.active {
                unsafe { libc::_exit(92) };
            }
            std::mem::forget(guard);
            restore_cooked_mode_with_hook(|| {
                // SAFETY: `SIGTERM` is blocked across the swap + `tcsetattr`
                // critical section, so it remains pending until cooked mode is
                // restored and `SIG_SETMASK` unblocks it.
                unsafe {
                    libc::raise(libc::SIGTERM);
                }
            });
            unsafe { libc::_exit(93) };
        }

        let mut status: libc::c_int = 0;
        let waited = unsafe { libc::waitpid(pid, &mut status, 0) };
        assert_eq!(waited, pid);
        assert!(
            libc::WIFSIGNALED(status) && libc::WTERMSIG(status) == libc::SIGTERM,
            "expected child to terminate with SIGTERM, got status {status:#x}"
        );

        let mut after: libc::termios = unsafe { std::mem::zeroed() };
        assert_eq!(unsafe { libc::tcgetattr(slave, &mut after) }, 0);
        unsafe {
            libc::close(master);
            libc::close(slave);
        }
        assert_ne!(after.c_lflag & libc::ICANON, 0, "ICANON must be restored");
        assert_ne!(after.c_lflag & libc::ECHO, 0, "ECHO must be restored");
        assert_ne!(after.c_lflag & libc::ISIG, 0, "ISIG must be restored");
    }
}
