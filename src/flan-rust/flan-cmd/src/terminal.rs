//! Platform terminal helpers: column width (`TIOCGWINSZ`) and `SIGINT`
//! handling at the interactive session prompt.
//!
//! Based on `src/flan-js/cli-node/export/NodeIo.js` and `NodeRepl.js`.

#[cfg(unix)]
use std::sync::atomic::{AtomicBool, Ordering};

#[cfg(unix)]
static SIGINT_RECEIVED: AtomicBool = AtomicBool::new(false);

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

/// Installs a non-restarting `SIGINT` handler so `Ctrl-C` interrupts a
/// blocking read at the interactive session prompt with `EINTR` instead of
/// terminating the process.
pub fn install_sigint_handler() {
    #[cfg(unix)]
    {
        extern "C" fn handle_sigint(_sig: libc::c_int) {
            SIGINT_RECEIVED.store(true, Ordering::SeqCst);
        }

        let mut sa: libc::sigaction = unsafe { std::mem::zeroed() };
        sa.sa_sigaction = handle_sigint as *const () as usize;
        // Leave `SA_RESTART` clear so `read()` on stdin returns `EINTR`.
        sa.sa_flags = 0;
        // SAFETY: `sigemptyset` initializes `sa_mask` and `sigaction` installs
        // an async-signal-safe handler that only sets an `AtomicBool`.
        unsafe {
            libc::sigemptyset(&mut sa.sa_mask);
            libc::sigaction(libc::SIGINT, &sa, std::ptr::null_mut());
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
