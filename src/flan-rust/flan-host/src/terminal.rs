//! Platform terminal helpers: column width (`TIOCGWINSZ`), OSC 11
//! background-color query against `/dev/tty`, non-canonical raw mode for the
//! interactive prompt, and signal-safe terminal restoration.
//!
//! Based on `src/flan-js/cli-node/export/TerminalQuery.js`, `NodeIo.js`, and
//! `NodeRepl.js`.

use std::fs::File;
use std::io::IsTerminal;
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(unix)]
use std::sync::atomic::{AtomicI32, AtomicUsize};

use flan::tty::{Rgb, StreamFacts};

/// Enables bracketed paste and xterm `modifyOtherKeys=1` on `stdout`.
pub const ENABLE_TERMINAL_MODES: &str = "\x1b[?2004h\x1b[>4;1m";

/// Disables bracketed paste and xterm `modifyOtherKeys` on `stdout`.
pub const DISABLE_TERMINAL_MODES: &str = "\x1b[?2004l\x1b[>4;0m";

static SIGINT_RECEIVED: AtomicBool = AtomicBool::new(false);

static INTERRUPT_IO_ACTIVE: AtomicBool = AtomicBool::new(false);

#[cfg(unix)]
static SESSION_HANDLERS_INSTALLED: AtomicBool = AtomicBool::new(false);

#[cfg(unix)]
static FATAL_HANDLERS_INSTALLED: AtomicBool = AtomicBool::new(false);

#[cfg(unix)]
static RAW_MODE_ACTIVE: AtomicBool = AtomicBool::new(false);

#[cfg(unix)]
static TERMINAL_MODES_ACTIVE: AtomicBool = AtomicBool::new(false);

#[cfg(unix)]
static SIGWINCH_PIPE_READ: AtomicI32 = AtomicI32::new(-1);

#[cfg(unix)]
static SIGWINCH_PIPE_WRITE: AtomicI32 = AtomicI32::new(-1);

#[cfg(unix)]
static SIGCONT_PIPE_READ: AtomicI32 = AtomicI32::new(-1);

#[cfg(unix)]
static SIGCONT_PIPE_WRITE: AtomicI32 = AtomicI32::new(-1);

#[cfg(unix)]
static mut SAVED_TERMIOS: libc::termios = unsafe { std::mem::zeroed() };

#[cfg(unix)]
static SAVED_TERMIOS_VALID: AtomicBool = AtomicBool::new(false);

static QUERY_KEYS_AS_INPUT: AtomicBool = AtomicBool::new(false);

#[cfg(unix)]
static QUERY_TERMIOS_ACTIVE: AtomicBool = AtomicBool::new(false);

#[cfg(unix)]
static QUERY_STOPPED: AtomicBool = AtomicBool::new(false);

#[cfg(unix)]
static QUERY_FD: AtomicI32 = AtomicI32::new(-1);

#[cfg(unix)]
static mut QUERY_SAVED_TERMIOS: libc::termios = unsafe { std::mem::zeroed() };

#[cfg(unix)]
const QUERY_STOP_BUF_CAP: usize = 4096;

#[cfg(unix)]
static mut QUERY_STOP_BUF: [u8; QUERY_STOP_BUF_CAP] = [0u8; QUERY_STOP_BUF_CAP];

#[cfg(unix)]
static QUERY_STOP_LEN: AtomicUsize = AtomicUsize::new(0);

#[cfg(unix)]
fn fatal_signal_set() -> libc::sigset_t {
    let mut set: libc::sigset_t = unsafe { std::mem::zeroed() };
    // SAFETY: `sigemptyset`/`sigaddset` operate on a local `sigset_t`.
    unsafe {
        libc::sigemptyset(&mut set);
        libc::sigaddset(&mut set, libc::SIGINT);
        libc::sigaddset(&mut set, libc::SIGQUIT);
        libc::sigaddset(&mut set, libc::SIGTERM);
        libc::sigaddset(&mut set, libc::SIGHUP);
    }
    set
}

#[cfg(unix)]
fn query_signal_set() -> libc::sigset_t {
    let mut set = fatal_signal_set();
    // SAFETY: `sigaddset` operates on a local `sigset_t`.
    unsafe {
        libc::sigaddset(&mut set, libc::SIGTSTP);
    }
    set
}

#[cfg(unix)]
extern "C" fn handle_fatal(sig: libc::c_int) {
    // SAFETY: `tcsetattr`, `signal`, `sigemptyset`, `sigaddset`, `pthread_sigmask`,
    // and `raise` are POSIX async-signal-safe, and saved termios structs are
    // written before their active flags/fd are published with `Ordering::Release`.
    unsafe {
        let _ = QUERY_TERMIOS_ACTIVE.swap(false, Ordering::AcqRel);
        let fd = QUERY_FD.swap(-1, Ordering::AcqRel);
        if fd >= 0 {
            libc::tcsetattr(fd, libc::TCSAFLUSH, std::ptr::addr_of!(QUERY_SAVED_TERMIOS));
        }
        if TERMINAL_MODES_ACTIVE.swap(false, Ordering::AcqRel) {
            let bytes = DISABLE_TERMINAL_MODES.as_bytes();
            let _ = libc::write(libc::STDOUT_FILENO, bytes.as_ptr().cast(), bytes.len());
        }
        if RAW_MODE_ACTIVE.swap(false, Ordering::AcqRel) {
            libc::tcsetattr(
                libc::STDIN_FILENO,
                libc::TCSAFLUSH,
                std::ptr::addr_of!(SAVED_TERMIOS),
            );
        }
        libc::signal(sig, libc::SIG_DFL);
        let mut unblock: libc::sigset_t = std::mem::zeroed();
        libc::sigemptyset(&mut unblock);
        libc::sigaddset(&mut unblock, sig);
        libc::pthread_sigmask(libc::SIG_UNBLOCK, &unblock, std::ptr::null_mut());
        libc::raise(sig);
    }
}

#[cfg(unix)]
#[inline]
unsafe fn errno_ptr() -> *mut libc::c_int {
    #[cfg(any(
        target_os = "macos",
        target_os = "ios",
        target_os = "freebsd",
        target_os = "openbsd",
        target_os = "netbsd",
        target_os = "dragonfly",
    ))]
    {
        unsafe { libc::__error() }
    }
    #[cfg(any(target_os = "linux", target_os = "android"))]
    {
        unsafe { libc::__errno_location() }
    }
}

#[cfg(unix)]
fn restore_query_tty_on_stop_with_hook(
    fd: libc::c_int,
    saved: &libc::termios,
    after_first_drain_hook: impl FnOnce(),
) {
    // SAFETY: `read` and `tcsetattr` are POSIX async-signal-safe, and `fd` is
    // open with `O_NONBLOCK` in raw mode (`!ICANON`, `!ECHO`).
    unsafe {
        // 1. Drain any bytes already in the raw (`!ECHO`) input queue
        //    (e.g. a reply sent together with `Ctrl-Z` and kept by `NOFLSH`).
        let mut len = 0usize;
        let mut queue_drained = false;
        let buf_ptr = std::ptr::addr_of_mut!(QUERY_STOP_BUF).cast::<u8>();
        while len < QUERY_STOP_BUF_CAP {
            let n = libc::read(fd, buf_ptr.add(len).cast(), QUERY_STOP_BUF_CAP - len);
            if n > 0 {
                len += n as usize;
            } else {
                queue_drained = true;
                break;
            }
        }
        after_first_drain_hook();
        // 2. Restore canonical mode with `ECHO` still off (`TCSADRAIN`, never
        //    `TCSAFLUSH` so bytes arriving in the gap are not lost), then read
        //    once more to clear macOS's `PENDIN` flag and capture any bytes
        //    that arrived in the gap without echoing them.
        if queue_drained {
            let mut no_echo = *saved;
            no_echo.c_lflag &= !libc::ECHO;
            libc::tcsetattr(fd, libc::TCSADRAIN, &no_echo);
            while len < QUERY_STOP_BUF_CAP {
                let n = libc::read(fd, buf_ptr.add(len).cast(), QUERY_STOP_BUF_CAP - len);
                if n > 0 {
                    len += n as usize;
                } else {
                    break;
                }
            }
        }
        QUERY_STOP_LEN.store(len, Ordering::Release);
        // 3. Re-enable `ECHO` (if originally set) while `ICANON` is already
        //    set so macOS does not re-set `PENDIN`.
        libc::tcsetattr(fd, libc::TCSANOW, saved);
    }
}

#[cfg(unix)]
extern "C" fn handle_query_sigtstp(_sig: libc::c_int) {
    // SAFETY: `errno_ptr`, `read`, `tcsetattr`, `signal`, `sigemptyset`,
    // `sigaddset`, `pthread_sigmask`, and `raise` are POSIX async-signal-safe, and
    // `QUERY_SAVED_TERMIOS` is written before `QUERY_TERMIOS_ACTIVE`/`QUERY_FD`
    // are published with `Ordering::Release`.
    unsafe {
        let saved_errno = *errno_ptr();
        if QUERY_TERMIOS_ACTIVE.swap(false, Ordering::AcqRel) {
            let fd = QUERY_FD.swap(-1, Ordering::AcqRel);
            if fd >= 0 {
                let saved = *std::ptr::addr_of!(QUERY_SAVED_TERMIOS);
                restore_query_tty_on_stop_with_hook(fd, &saved, || {});
            }
        }
        QUERY_STOPPED.store(true, Ordering::SeqCst);
        libc::signal(libc::SIGTSTP, libc::SIG_DFL);
        let mut unblock: libc::sigset_t = std::mem::zeroed();
        libc::sigemptyset(&mut unblock);
        libc::sigaddset(&mut unblock, libc::SIGTSTP);
        libc::pthread_sigmask(libc::SIG_UNBLOCK, &unblock, std::ptr::null_mut());
        libc::raise(libc::SIGTSTP);
        *errno_ptr() = saved_errno;
    }
}

/// The signals which a thread had blocked.
#[cfg(all(unix, not(target_os = "macos")))]
#[derive(Clone, Copy)]
pub(crate) struct SignalMask(libc::sigset_t);

#[cfg(all(unix, not(target_os = "macos")))]
impl SignalMask {
    /// Blocks every signal in this thread, and returns what it had blocked before. For a
    /// thread which starts another and then only waits for it. The other begins with every
    /// signal blocked too, and takes this mask by [`Self::restore`], so that it gets the
    /// process's signals as an only thread does: they interrupt its reads and writes, and one
    /// which comes while it has that blocked waits until it doesn't.
    ///
    /// This wouldn't do on macOS. A signal which comes there while every thread has it blocked
    /// stays with the process's first thread, and so would be lost.
    pub(crate) fn block_all() -> Self {
        let mut all: libc::sigset_t = unsafe { std::mem::zeroed() };
        let mut before: libc::sigset_t = unsafe { std::mem::zeroed() };
        // SAFETY: Both calls take pointers to local `sigset_t`s.
        unsafe {
            libc::sigfillset(&mut all);
            libc::pthread_sigmask(libc::SIG_SETMASK, &all, &mut before);
        }
        Self(before)
    }

    /// Has this thread block just the signals of this mask.
    pub(crate) fn restore(self) {
        // SAFETY: `self.0` is a mask which `pthread_sigmask` gave.
        unsafe {
            libc::pthread_sigmask(libc::SIG_SETMASK, &self.0, std::ptr::null_mut());
        }
    }
}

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

/// Installs async-signal-safe fatal termios restoration handlers for `SIGINT`,
/// `SIGQUIT`, `SIGTERM`, and `SIGHUP` (preserving `SIG_IGN` if inherited).
///
/// Called before entering raw mode in interactive sessions so a terminating
/// signal arriving before or after the initial OSC 11 query still restores
/// `stdin` (and `/dev/tty` if a query is in flight) before terminating.
pub fn install_fatal_termios_handlers() {
    #[cfg(unix)]
    {
        let block_set = fatal_signal_set();
        let mut old_mask: libc::sigset_t = unsafe { std::mem::zeroed() };
        let mut sa_fatal: libc::sigaction = unsafe { std::mem::zeroed() };
        sa_fatal.sa_sigaction = handle_fatal as *const () as usize;
        sa_fatal.sa_mask = block_set;
        sa_fatal.sa_flags = 0;

        // SAFETY: Mask fatal signals while inspecting and installing
        // async-signal-safe `handle_fatal` so no signal sees partial state.
        unsafe {
            libc::pthread_sigmask(libc::SIG_BLOCK, &block_set, &mut old_mask);
            for sig in [libc::SIGINT, libc::SIGQUIT, libc::SIGTERM, libc::SIGHUP] {
                let mut old: libc::sigaction = std::mem::zeroed();
                if libc::sigaction(sig, std::ptr::null(), &mut old) == 0
                    && old.sa_sigaction != libc::SIG_IGN
                {
                    libc::sigaction(sig, &sa_fatal, std::ptr::null_mut());
                }
            }
            FATAL_HANDLERS_INSTALLED.store(true, Ordering::Release);
            libc::pthread_sigmask(libc::SIG_SETMASK, &old_mask, std::ptr::null_mut());
        }
    }
}

#[cfg(unix)]
static FOREGROUND_SIGCONT: AtomicBool = AtomicBool::new(false);

#[cfg(unix)]
extern "C" fn handle_foreground_sigcont(_sig: libc::c_int) {
    FOREGROUND_SIGCONT.store(true, Ordering::SeqCst);
}

/// Returns whether `SIGTTOU` currently has default disposition and is not
/// blocked, meaning a background process group will stop on `SIGTTOU`.
#[cfg(unix)]
fn sigttou_would_stop() -> bool {
    let mut act: libc::sigaction = unsafe { std::mem::zeroed() };
    // SAFETY: Querying current `SIGTTOU` disposition and signal mask.
    if unsafe { libc::sigaction(libc::SIGTTOU, std::ptr::null(), &mut act) } != 0
        || act.sa_sigaction != libc::SIG_DFL
    {
        return false;
    }
    let mut cur_mask: libc::sigset_t = unsafe { std::mem::zeroed() };
    if unsafe { libc::pthread_sigmask(libc::SIG_SETMASK, std::ptr::null(), &mut cur_mask) } != 0 {
        return false;
    }
    unsafe { libc::sigismember(&cur_mask, libc::SIGTTOU) == 0 }
}

/// Waits until our process group is the foreground group of `fd` before
/// reading or setting terminal attributes, stopping with `SIGTTOU` while in
/// the background (even across repeated `bg`s) so `tcgetattr` never captures a
/// shell's raw settings (and Linux's restarting `tcsetattr` cannot re-apply
/// them after `fg`).
///
/// If `SIGTTOU` is ignored/blocked or does not stop us (e.g. an orphaned
/// process group), returns so the caller's `tcsetattr` runs directly (or fails
/// with `EIO`) rather than looping.
#[cfg(unix)]
fn wait_until_foreground(fd: libc::c_int) {
    loop {
        // SAFETY: `tcgetpgrp` and `getpgrp` take a descriptor / no pointers.
        let fg_pgrp = unsafe { libc::tcgetpgrp(fd) };
        let my_pgrp = unsafe { libc::getpgrp() };
        if fg_pgrp <= 0 || fg_pgrp == my_pgrp || !sigttou_would_stop() {
            return;
        }
        // Temporarily observe `SIGCONT` to tell a genuine job-control
        // stop+continue (`bg`, `fg`) from an orphaned process group where
        // POSIX silently drops `SIGTTOU`.
        FOREGROUND_SIGCONT.store(false, Ordering::SeqCst);
        let mut sa: libc::sigaction = unsafe { std::mem::zeroed() };
        sa.sa_sigaction = handle_foreground_sigcont as *const () as usize;
        sa.sa_flags = 0;
        let mut old_sa: libc::sigaction = unsafe { std::mem::zeroed() };
        let installed = unsafe {
            libc::sigemptyset(&mut sa.sa_mask);
            libc::sigaction(libc::SIGCONT, &sa, &mut old_sa) == 0
        };
        // SAFETY: Sending `SIGTTOU` to our background process group matches
        // what the kernel does on `tcsetattr`, without touching termios first.
        unsafe {
            libc::kill(0, libc::SIGTTOU);
        }
        if installed {
            // SAFETY: Restoring previous `SIGCONT` disposition saved above.
            unsafe {
                libc::sigaction(libc::SIGCONT, &old_sa, std::ptr::null_mut());
            }
        }
        if !FOREGROUND_SIGCONT.swap(false, Ordering::SeqCst) {
            return;
        }
    }
}

/// Switches `stdin` into non-canonical mode with `ECHO`, `ISIG`, `IEXTEN`,
/// `ICRNL`, and `IXON` disabled (`VMIN = 1`, `VTIME = 0`), using `TCSANOW` so
/// typed-ahead bytes in the kernel input queue are preserved.
pub fn enter_raw_mode() -> RawModeGuard {
    #[cfg(unix)]
    {
        loop {
            wait_until_foreground(libc::STDIN_FILENO);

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
                libc::pthread_sigmask(libc::SIG_BLOCK, &block_set, &mut old_mask);
                *std::ptr::addr_of_mut!(SAVED_TERMIOS) = orig;
                SAVED_TERMIOS_VALID.store(true, Ordering::Release);
                RAW_MODE_ACTIVE.store(true, Ordering::Release);
            }
            // SAFETY: `tcsetattr(TCSANOW)` applies `raw` to `STDIN_FILENO` without
            // discarding unread typed-ahead input.
            let rc = unsafe { libc::tcsetattr(libc::STDIN_FILENO, libc::TCSANOW, &raw) };
            let again =
                rc != 0 && std::io::Error::last_os_error().raw_os_error() == Some(libc::EINTR);
            if rc != 0 {
                RAW_MODE_ACTIVE.store(false, Ordering::Release);
            }
            unsafe {
                libc::pthread_sigmask(libc::SIG_SETMASK, &old_mask, std::ptr::null_mut());
            }
            if again {
                continue;
            }
            return RawModeGuard { active: rc == 0 };
        }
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
fn write_all_stdout_raw(mut bytes: &[u8]) {
    while !bytes.is_empty() {
        // SAFETY: `bytes.as_ptr()` is valid for `bytes.len()` bytes.
        let n = unsafe { libc::write(libc::STDOUT_FILENO, bytes.as_ptr().cast(), bytes.len()) };
        if n > 0 {
            bytes = &bytes[n as usize..];
        } else if n < 0 && std::io::Error::last_os_error().raw_os_error() == Some(libc::EINTR) {
            continue;
        } else {
            break;
        }
    }
}

/// Enables bracketed paste and xterm `modifyOtherKeys=1` on `stdout` while
/// waiting at the raw-mode prompt.
pub fn enable_terminal_modes() {
    #[cfg(unix)]
    {
        if !TERMINAL_MODES_ACTIVE.swap(true, Ordering::AcqRel) {
            write_all_stdout_raw(ENABLE_TERMINAL_MODES.as_bytes());
        }
    }
}

/// Disables bracketed paste and xterm `modifyOtherKeys` on `stdout` if active.
pub fn disable_terminal_modes() {
    #[cfg(unix)]
    {
        if TERMINAL_MODES_ACTIVE.swap(false, Ordering::AcqRel) {
            write_all_stdout_raw(DISABLE_TERMINAL_MODES.as_bytes());
        }
    }
}

#[cfg(unix)]
fn restore_cooked_mode_with_hook(after_swap_hook: impl FnOnce()) {
    let block_set = fatal_signal_set();
    let mut old_mask: libc::sigset_t = unsafe { std::mem::zeroed() };
    // SAFETY: Mask fatal signals across clearing `TERMINAL_MODES_ACTIVE`,
    // `RAW_MODE_ACTIVE`, and calling `tcsetattr` so a signal arriving at the
    // handoff cannot skip restoration.
    unsafe {
        libc::pthread_sigmask(libc::SIG_BLOCK, &block_set, &mut old_mask);
    }
    if TERMINAL_MODES_ACTIVE.swap(false, Ordering::AcqRel) {
        write_all_stdout_raw(DISABLE_TERMINAL_MODES.as_bytes());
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
        libc::pthread_sigmask(libc::SIG_SETMASK, &old_mask, std::ptr::null_mut());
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

/// Returns the `(columns, rows)` dimensions of `stdout`, defaulting to
/// `(80, 24)` when unavailable or zero.
pub fn stdout_size() -> (usize, usize) {
    #[cfg(unix)]
    {
        terminal_size(libc::STDOUT_FILENO).unwrap_or((80, 24))
    }
    #[cfg(not(unix))]
    {
        (80, 24)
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

/// Returns terminal facts (`is_terminal`, `columns`) for an opened [`File`]
/// (such as `/dev/tty` opened as a result file).
pub fn file_terminal_facts(file: &File) -> StreamFacts {
    let is_terminal = file.is_terminal();
    #[cfg(unix)]
    let columns = if is_terminal {
        use std::os::unix::io::AsRawFd;
        terminal_columns(file.as_raw_fd())
    } else {
        None
    };
    #[cfg(not(unix))]
    let columns = None;
    StreamFacts {
        is_terminal,
        columns,
    }
}

/// Returns whether the process has a controlling terminal (`/dev/tty` can be
/// opened for read/write without acquiring it as controlling terminal),
/// matching `TerminalQuery.isPresent()`.
pub fn is_present() -> bool {
    #[cfg(unix)]
    {
        unix::is_present()
    }
    #[cfg(not(unix))]
    {
        false
    }
}

/// Returns whether `fd` reads from the controlling terminal (either `/dev/tty`
/// itself or the same device as `stdin` when `stdin` is a terminal), matching
/// `TerminalQuery.readsTerminal()`.
#[cfg(unix)]
pub fn reads_terminal(fd: libc::c_int) -> bool {
    unix::reads_terminal(fd)
}

/// Queries the controlling terminal (`/dev/tty`) for its background color
/// using OSC 11 + DA1 sentinel via `select()` with a 1-second deadline,
/// storing any interleaved user-typed bytes for [`take_terminal_input`] and
/// restoring terminal settings before returning.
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

/// Takes any user-typed bytes that were read from `/dev/tty` alongside an
/// OSC 11 / DA1 reply and have not yet been delivered to an input reader.
pub fn take_terminal_input() -> Vec<u8> {
    #[cfg(unix)]
    {
        unix::take_terminal_input()
    }
    #[cfg(not(unix))]
    {
        Vec::new()
    }
}

/// Outcome of waiting for input, a window resize, `SIGINT`, or a timeout at
/// the interactive prompt.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum WaitPromptEvent {
    /// Input bytes are ready to read from `stdin`.
    Readable,
    /// A `SIGWINCH` terminal resize occurred.
    Resize,
    /// A `SIGINT` signal arrived.
    Sigint,
    /// The wait deadline elapsed without an event.
    Timeout,
    /// Waiting failed with an OS error.
    Error,
}

/// Installs a race-free self-pipe `SIGWINCH` handler so window resizes wake
/// [`wait_prompt_event`] immediately.
pub fn install_sigwinch_handler() {
    #[cfg(unix)]
    {
        if SIGWINCH_PIPE_WRITE.load(Ordering::Acquire) >= 0 {
            return;
        }
        let mut fds = [-1 as libc::c_int; 2];
        // SAFETY: `pipe` writes two valid fds into `fds` on success.
        if unsafe { libc::pipe(fds.as_mut_ptr()) } != 0 {
            return;
        }
        for &fd in &fds {
            // SAFETY: Configure both pipe ends non-blocking and close-on-exec.
            unsafe {
                let fl = libc::fcntl(fd, libc::F_GETFL);
                if fl >= 0 {
                    libc::fcntl(fd, libc::F_SETFL, fl | libc::O_NONBLOCK);
                }
                let fd_fl = libc::fcntl(fd, libc::F_GETFD);
                if fd_fl >= 0 {
                    libc::fcntl(fd, libc::F_SETFD, fd_fl | libc::FD_CLOEXEC);
                }
            }
        }
        SIGWINCH_PIPE_READ.store(fds[0], Ordering::Release);
        SIGWINCH_PIPE_WRITE.store(fds[1], Ordering::Release);

        extern "C" fn handle_sigwinch(_sig: libc::c_int) {
            let fd = SIGWINCH_PIPE_WRITE.load(Ordering::Acquire);
            if fd >= 0 {
                let byte: u8 = b'w';
                // SAFETY: `libc::write` of 1 byte to a non-blocking pipe is
                // async-signal-safe.
                unsafe {
                    let _ = libc::write(fd, (&raw const byte).cast(), 1);
                }
            }
        }

        let mut sa: libc::sigaction = unsafe { std::mem::zeroed() };
        sa.sa_sigaction = handle_sigwinch as *const () as usize;
        sa.sa_flags = 0;
        // SAFETY: Installing an async-signal-safe `SIGWINCH` handler.
        unsafe {
            libc::sigemptyset(&mut sa.sa_mask);
            libc::sigaction(libc::SIGWINCH, &sa, std::ptr::null_mut());
        }
    }
}

/// Drains any pending `SIGWINCH` notifications, returning `true` if at least one
/// resize occurred.
pub fn drain_sigwinch() -> bool {
    #[cfg(unix)]
    {
        let fd = SIGWINCH_PIPE_READ.load(Ordering::Acquire);
        if fd < 0 {
            return false;
        }
        let mut got = false;
        let mut buf = [0u8; 64];
        loop {
            // SAFETY: `fd` is non-blocking and `buf` is valid.
            let n = unsafe { libc::read(fd, buf.as_mut_ptr().cast(), buf.len()) };
            if n > 0 {
                got = true;
            } else {
                break;
            }
        }
        got
    }
    #[cfg(not(unix))]
    {
        false
    }
}

/// Waits for `stdin` readability, a `SIGWINCH` resize (when `watch_sigwinch`
/// is true), a `SIGINT` signal, or an optional `timeout`.
pub fn wait_prompt_event(
    timeout: Option<std::time::Duration>,
    watch_sigwinch: bool,
) -> WaitPromptEvent {
    #[cfg(unix)]
    {
        unix::wait_prompt_event(timeout, watch_sigwinch)
    }
    #[cfg(not(unix))]
    {
        let _ = (timeout, watch_sigwinch);
        WaitPromptEvent::Readable
    }
}

/// Unbuffered reader directly over OS `stdin` (`fd = 0`) so `select(0)` in
/// [`wait_stdin_readable`] never disagrees with a user-space `BufReader`
/// (unlike `std::io::Stdin`).
pub struct RawStdin;

impl std::io::Read for RawStdin {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        #[cfg(unix)]
        {
            if buf.is_empty() {
                return Ok(0);
            }
            // SAFETY: `buf.as_mut_ptr()` is valid for `buf.len()` bytes.
            let n = unsafe { libc::read(libc::STDIN_FILENO, buf.as_mut_ptr().cast(), buf.len()) };
            if n < 0 {
                Err(std::io::Error::last_os_error())
            } else {
                Ok(n as usize)
            }
        }
        #[cfg(not(unix))]
        {
            std::io::stdin().read(buf)
        }
    }
}

/// Installs interactive-session signal handlers:
/// * `SIGINT`, if `catch_interrupts`: non-restarting handler setting
///   `SIGINT_RECEIVED` so `Ctrl-C` outside raw mode does not kill the session.
///   Otherwise `handle_fatal` (preserving `SIG_IGN`) so `SIGINT` still ends
///   the session while restoring `/dev/tty` if a query is in flight.
/// * `SIGQUIT`, `SIGTERM`, and `SIGHUP`: async-signal-safe restoration of
///   cooked mode before re-raising the default signal action.
pub fn install_session_signal_handlers(catch_interrupts: bool) {
    #[cfg(not(unix))]
    let _ = catch_interrupts;
    #[cfg(unix)]
    {
        extern "C" fn handle_sigint(_sig: libc::c_int) {
            SIGINT_RECEIVED.store(true, Ordering::SeqCst);
        }

        let block_set = fatal_signal_set();
        let mut old_mask: libc::sigset_t = unsafe { std::mem::zeroed() };

        let mut sa_int: libc::sigaction = unsafe { std::mem::zeroed() };
        sa_int.sa_sigaction = handle_sigint as *const () as usize;
        sa_int.sa_flags = 0;

        let mut sa_fatal: libc::sigaction = unsafe { std::mem::zeroed() };
        sa_fatal.sa_sigaction = handle_fatal as *const () as usize;
        sa_fatal.sa_mask = block_set;
        sa_fatal.sa_flags = 0;

        // SAFETY: Mask fatal signals across the handoff from `handle_fatal` on
        // `SIGINT` to `handle_sigint` and while ensuring `SIGQUIT`/`SIGTERM`/
        // `SIGHUP` stay protected by `handle_fatal` (preserving `SIG_IGN`).
        unsafe {
            libc::pthread_sigmask(libc::SIG_BLOCK, &block_set, &mut old_mask);
            libc::sigemptyset(&mut sa_int.sa_mask);
            if catch_interrupts {
                libc::sigaction(libc::SIGINT, &sa_int, std::ptr::null_mut());
            } else {
                let mut old: libc::sigaction = std::mem::zeroed();
                if libc::sigaction(libc::SIGINT, std::ptr::null(), &mut old) == 0
                    && old.sa_sigaction != libc::SIG_IGN
                {
                    libc::sigaction(libc::SIGINT, &sa_fatal, std::ptr::null_mut());
                }
            }
            for sig in [libc::SIGQUIT, libc::SIGTERM, libc::SIGHUP] {
                let mut old: libc::sigaction = std::mem::zeroed();
                if libc::sigaction(sig, std::ptr::null(), &mut old) == 0
                    && old.sa_sigaction != libc::SIG_IGN
                {
                    libc::sigaction(sig, &sa_fatal, std::ptr::null_mut());
                }
            }
            FATAL_HANDLERS_INSTALLED.store(true, Ordering::Release);
            SESSION_HANDLERS_INSTALLED.store(true, Ordering::Release);
            libc::pthread_sigmask(libc::SIG_SETMASK, &old_mask, std::ptr::null_mut());
        }
    }
}

/// RAII guard that instructs [`query_background`] to leave `ISIG` off so
/// signal keys typed during startup of a line-mode (`TERM=dumb`) session are
/// kept as input and replayed at the first prompt.
pub struct QueryKeysAsInputGuard {
    active: bool,
}

impl QueryKeysAsInputGuard {
    /// Enters a scope where [`query_background`] treats signal keys as input
    /// when `enabled` is `true`.
    pub fn enter(enabled: bool) -> Self {
        if enabled {
            QUERY_KEYS_AS_INPUT.store(true, Ordering::Release);
        }
        Self { active: enabled }
    }
}

impl Drop for QueryKeysAsInputGuard {
    fn drop(&mut self) {
        if self.active {
            QUERY_KEYS_AS_INPUT.store(false, Ordering::Release);
        }
    }
}

/// Signal mapped to a key typed in raw mode during startup of a line-mode
/// (`TERM=dumb`) session.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SignalKey {
    /// Interrupt (`Ctrl-C` / `VINTR`).
    Interrupt,
    /// Quit (`Ctrl-\` / `VQUIT`).
    Quit,
    /// Suspend (`Ctrl-Z` / `VSUSP`).
    Suspend,
}

/// Returns the signal a terminal in line mode sends for `byte`, honoring the
/// terminal's saved `ISIG` and `VINTR`/`VQUIT`/`VSUSP` settings when raw mode
/// was entered, or falling back to `Ctrl-C`, `Ctrl-\`, and `Ctrl-Z`.
pub fn signal_of_key(byte: u8) -> Option<SignalKey> {
    #[cfg(unix)]
    {
        if SAVED_TERMIOS_VALID.load(Ordering::Acquire) {
            // SAFETY: `SAVED_TERMIOS` was written before `SAVED_TERMIOS_VALID`
            // became `true` with `Ordering::Release`.
            let saved = unsafe { *std::ptr::addr_of!(SAVED_TERMIOS) };
            if (saved.c_lflag & libc::ISIG) == 0 {
                return None;
            }
            let disabled = libc::_POSIX_VDISABLE as libc::cc_t;
            let matches_cc = |idx: usize| -> bool {
                let cc = saved.c_cc[idx];
                cc != 0 && cc != disabled && cc == byte as libc::cc_t
            };
            if matches_cc(libc::VINTR) {
                return Some(SignalKey::Interrupt);
            }
            if matches_cc(libc::VQUIT) {
                return Some(SignalKey::Quit);
            }
            if matches_cc(libc::VSUSP) {
                return Some(SignalKey::Suspend);
            }
            return None;
        }
    }
    match byte {
        0x03 => Some(SignalKey::Interrupt),
        0x1c => Some(SignalKey::Quit),
        0x1a => Some(SignalKey::Suspend),
        _ => None,
    }
}

/// Sends `SIGQUIT` to the current process group, matching a terminal in line
/// mode when `Ctrl-\` is typed.
pub fn quit_process_group() {
    #[cfg(unix)]
    // SAFETY: Raising `SIGQUIT` to the current process group is POSIX standard.
    unsafe {
        libc::kill(0, libc::SIGQUIT);
    }
}

/// Returns the static `SIGINT` atomic flag shared with [`flan::exec::InterruptSource`].
pub fn sigint_flag() -> &'static AtomicBool {
    &SIGINT_RECEIVED
}

/// Returns `true` if `SIGINT` arrived while an interruptible interactive
/// evaluation or result print is in progress.
pub fn is_io_interrupted() -> bool {
    INTERRUPT_IO_ACTIVE.load(Ordering::Relaxed) && SIGINT_RECEIVED.load(Ordering::Relaxed)
}

/// Waits until a read of `fd` would not block, or a `SIGINT` arrives which is to
/// interrupt it (see [`is_io_interrupted`]), so that one cannot come between a check for
/// it and a read which then blocks. Where none is to, this doesn't wait.
#[cfg(unix)]
pub(crate) fn wait_to_read_unless_interrupted(fd: libc::c_int) {
    unix::wait_to_read_unless_interrupted(fd);
}

/// RAII scope that activates `SIGINT` interruption of blocking reads/writes
/// during an interactive entry's evaluation and result printing, clearing any
/// stale or trailing `SIGINT` at both boundaries.
pub struct InterruptScope {
    active: bool,
}

impl InterruptScope {
    /// Enters an interruptible I/O scope when `enabled` is `true`.
    pub fn enter(enabled: bool) -> Self {
        if enabled {
            SIGINT_RECEIVED.store(false, Ordering::SeqCst);
            INTERRUPT_IO_ACTIVE.store(true, Ordering::SeqCst);
        }
        Self { active: enabled }
    }
}

impl Drop for InterruptScope {
    fn drop(&mut self) {
        if self.active {
            INTERRUPT_IO_ACTIVE.store(false, Ordering::SeqCst);
            SIGINT_RECEIVED.store(false, Ordering::SeqCst);
        }
    }
}

/// Returns `true` if a `SIGINT` has arrived since the last call, clearing the
/// flag.
pub fn take_sigint() -> bool {
    SIGINT_RECEIVED.swap(false, Ordering::SeqCst)
}

/// Suspends the process group with `SIGTSTP` (after the caller has left raw
/// mode and disabled terminal escape modes) and waits for `SIGCONT` — or up to
/// 100 ms when no job-control shell stops the process group, matching
/// `NodeRepl.#SUSPEND_TIMEOUT_MSEC`.
pub fn suspend_process() {
    #[cfg(unix)]
    unix::suspend_process();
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
fn terminal_size(fd: libc::c_int) -> Option<(usize, usize)> {
    let mut ws: libc::winsize = unsafe { std::mem::zeroed() };
    // SAFETY: `ioctl(TIOCGWINSZ)` writes a `libc::winsize` into `ws`.
    let rc = unsafe { libc::ioctl(fd, libc::TIOCGWINSZ, &mut ws) };
    if rc == 0 {
        let cols = if ws.ws_col > 0 {
            usize::from(ws.ws_col)
        } else {
            80
        };
        let rows = if ws.ws_row > 0 {
            usize::from(ws.ws_row)
        } else {
            24
        };
        Some((cols, rows))
    } else {
        None
    }
}

#[cfg(unix)]
mod unix {
    use std::ffi::CStr;
    use std::mem::MaybeUninit;
    use std::sync::Mutex;
    use std::sync::atomic::Ordering;
    use std::time::{Duration, Instant};

    use flan::tty::{Rgb, TERMINAL_QUERY, scan_terminal_reply};

    use super::{
        FATAL_HANDLERS_INSTALLED, INTERRUPT_IO_ACTIVE, QUERY_FD, QUERY_KEYS_AS_INPUT,
        QUERY_SAVED_TERMIOS, QUERY_STOP_BUF, QUERY_STOP_BUF_CAP, QUERY_STOP_LEN, QUERY_STOPPED,
        QUERY_TERMIOS_ACTIVE, RAW_MODE_ACTIVE, SAVED_TERMIOS, SAVED_TERMIOS_VALID,
        SESSION_HANDLERS_INSTALLED, SIGCONT_PIPE_READ, SIGCONT_PIPE_WRITE, SIGINT_RECEIVED,
        SIGWINCH_PIPE_READ, WaitPromptEvent, drain_sigwinch, handle_fatal, handle_query_sigtstp,
        query_signal_set, wait_until_foreground,
    };

    const SUSPEND_TIMEOUT: Duration = Duration::from_millis(100);

    fn ensure_sigcont_pipe() -> Option<libc::c_int> {
        let existing = SIGCONT_PIPE_READ.load(Ordering::Acquire);
        if existing >= 0 {
            return Some(existing);
        }
        let mut fds = [-1 as libc::c_int; 2];
        // SAFETY: `pipe` writes two valid fds into `fds` on success.
        if unsafe { libc::pipe(fds.as_mut_ptr()) } != 0 {
            return None;
        }
        for &fd in &fds {
            // SAFETY: Configure both pipe ends non-blocking and close-on-exec.
            unsafe {
                let fl = libc::fcntl(fd, libc::F_GETFL);
                if fl >= 0 {
                    libc::fcntl(fd, libc::F_SETFL, fl | libc::O_NONBLOCK);
                }
                let fd_fl = libc::fcntl(fd, libc::F_GETFD);
                if fd_fl >= 0 {
                    libc::fcntl(fd, libc::F_SETFD, fd_fl | libc::FD_CLOEXEC);
                }
            }
        }
        SIGCONT_PIPE_READ.store(fds[0], Ordering::Release);
        SIGCONT_PIPE_WRITE.store(fds[1], Ordering::Release);
        Some(fds[0])
    }

    fn drain_sigcont(fd: libc::c_int) -> bool {
        let mut got = false;
        let mut buf = [0u8; 64];
        loop {
            // SAFETY: `fd` is non-blocking and `buf` is valid.
            let n = unsafe { libc::read(fd, buf.as_mut_ptr().cast(), buf.len()) };
            if n > 0 {
                got = true;
            } else {
                break;
            }
        }
        got
    }

    pub(super) fn suspend_process() {
        extern "C" fn handle_sigcont(_sig: libc::c_int) {
            let fd = SIGCONT_PIPE_WRITE.load(Ordering::Acquire);
            if fd >= 0 {
                let byte: u8 = b'c';
                // SAFETY: `libc::write` of 1 byte to a non-blocking pipe is
                // async-signal-safe.
                unsafe {
                    let _ = libc::write(fd, (&raw const byte).cast(), 1);
                }
            }
        }

        let pipe_rd = ensure_sigcont_pipe();
        if let Some(fd) = pipe_rd {
            let _ = drain_sigcont(fd);
        }

        let mut sa: libc::sigaction = unsafe { std::mem::zeroed() };
        sa.sa_sigaction = handle_sigcont as *const () as usize;
        sa.sa_flags = 0;
        let mut old_sa: libc::sigaction = unsafe { std::mem::zeroed() };
        let installed = unsafe {
            libc::sigemptyset(&mut sa.sa_mask);
            libc::sigaction(libc::SIGCONT, &sa, &mut old_sa) == 0
        };

        // SAFETY: Raising `SIGTSTP` to the current process group stops the
        // process under a job-control shell and is ignored by POSIX for an
        // orphaned process group.
        unsafe {
            libc::kill(0, libc::SIGTSTP);
        }

        if let Some(fd) = pipe_rd {
            let deadline = Instant::now() + SUSPEND_TIMEOUT;
            loop {
                if drain_sigcont(fd) {
                    break;
                }
                let Some(rem) = deadline.checked_duration_since(Instant::now()) else {
                    break;
                };
                match wait_fd(fd, false, rem) {
                    WaitResult::Ready => {
                        let _ = drain_sigcont(fd);
                        break;
                    }
                    WaitResult::Interrupted => continue,
                    WaitResult::Timeout | WaitResult::Error => break,
                }
            }
        }

        if installed {
            // SAFETY: Restoring previous `SIGCONT` disposition saved above.
            unsafe {
                libc::sigaction(libc::SIGCONT, &old_sa, std::ptr::null_mut());
            }
        }
        if let Some(fd) = pipe_rd {
            let _ = drain_sigcont(fd);
        }
    }

    const TIMEOUT: Duration = Duration::from_millis(1000);
    const DEV_TTY: &CStr = c"/dev/tty";
    const MAX_DRAIN_BYTES: usize = 64 * 1024;
    const MAX_DRAIN_READS: usize = 256;

    static PENDING_TERMINAL_INPUT: Mutex<Vec<u8>> = Mutex::new(Vec::new());

    struct RawTtyGuard {
        fd: libc::c_int,
        orig: libc::termios,
        active: bool,
        saved_actions: Vec<(libc::c_int, libc::sigaction)>,
    }

    impl RawTtyGuard {
        /// Drains unread bytes from `fd` with a strict upper bound on read
        /// count and bytes so a continuous input stream cannot hold fatal
        /// signals blocked indefinitely while restoring `/dev/tty`.
        fn drain_nonblocking(fd: libc::c_int, out: &mut Vec<u8>) {
            let mut buf = [0u8; 256];
            let mut drained = 0usize;
            for _ in 0..MAX_DRAIN_READS {
                if drained >= MAX_DRAIN_BYTES {
                    break;
                }
                let max_read = buf.len().min(MAX_DRAIN_BYTES - drained);
                // SAFETY: `fd` is open with `O_NONBLOCK` and `buf` is valid.
                let n = unsafe { libc::read(fd, buf.as_mut_ptr().cast(), max_read) };
                if n > 0 {
                    let count = n as usize;
                    out.extend_from_slice(&buf[..count]);
                    drained += count;
                } else if n < 0
                    && std::io::Error::last_os_error().raw_os_error() == Some(libc::EINTR)
                {
                    continue;
                } else {
                    break;
                }
            }
        }

        fn restore_and_drain(&mut self) -> Vec<u8> {
            let block_set = query_signal_set();
            let mut old_mask: libc::sigset_t = unsafe { std::mem::zeroed() };
            // SAFETY: Block query signals while atomically claiming
            // `QUERY_TERMIOS_ACTIVE`/`QUERY_FD`, restoring `/dev/tty`, and
            // reinstalling any prior query signal handlers.
            unsafe {
                libc::pthread_sigmask(libc::SIG_BLOCK, &block_set, &mut old_mask);
            }
            let mut trailing = Vec::new();
            if self.active {
                self.active = false;
                let was_active = QUERY_TERMIOS_ACTIVE.swap(false, Ordering::AcqRel);
                QUERY_FD.store(-1, Ordering::Release);
                if was_active {
                    // 1. Drain any bytes that arrived right as the reply ended
                    //    while `/dev/tty` is still in raw mode (`!ECHO`) so
                    //    nothing is echoed.
                    Self::drain_nonblocking(self.fd, &mut trailing);
                    // 2. Restore canonical mode with `ECHO` still off, then do
                    //    a non-blocking read to clear macOS's `PENDIN` flag
                    //    without echoing any byte that arrived in the gap.
                    let mut no_echo = self.orig;
                    no_echo.c_lflag &= !libc::ECHO;
                    // SAFETY: `no_echo` is derived from `self.orig` (`tcgetattr`).
                    unsafe {
                        libc::tcsetattr(self.fd, libc::TCSADRAIN, &no_echo);
                    }
                    Self::drain_nonblocking(self.fd, &mut trailing);
                    // 3. Re-enable `ECHO` (if originally set) while `ICANON` is
                    //    already set so macOS does not re-set `PENDIN`.
                    // SAFETY: `self.orig` was populated by `tcgetattr` on `self.fd`.
                    unsafe {
                        libc::tcsetattr(self.fd, libc::TCSANOW, &self.orig);
                    }
                }
                for &(sig, ref old_act) in &self.saved_actions {
                    // SAFETY: `old_act` was returned by `sigaction` when installing
                    // the temporary query handler for `sig`.
                    unsafe {
                        libc::sigaction(sig, old_act, std::ptr::null_mut());
                    }
                }
                // SAFETY: `self.fd` is an open descriptor owned exclusively by this guard.
                unsafe {
                    libc::close(self.fd);
                }
            }
            // SAFETY: Restore previous signal mask.
            unsafe {
                libc::pthread_sigmask(libc::SIG_SETMASK, &old_mask, std::ptr::null_mut());
            }
            trailing
        }

        fn finish(mut self) -> Vec<u8> {
            self.restore_and_drain()
        }
    }

    impl Drop for RawTtyGuard {
        fn drop(&mut self) {
            if self.active {
                let trailing = self.restore_and_drain();
                if !trailing.is_empty() {
                    match PENDING_TERMINAL_INPUT.lock() {
                        Ok(mut pending) => pending.extend_from_slice(&trailing),
                        Err(poisoned) => poisoned.into_inner().extend_from_slice(&trailing),
                    }
                }
            }
        }
    }

    pub(super) fn take_terminal_input() -> Vec<u8> {
        match PENDING_TERMINAL_INPUT.lock() {
            Ok(mut pending) => std::mem::take(&mut *pending),
            Err(poisoned) => std::mem::take(&mut *poisoned.into_inner()),
        }
    }

    /// Installs temporary query signal handlers:
    /// * In batch mode (when neither session nor fatal handlers are installed),
    ///   installs `handle_fatal` for `SIGINT`, `SIGQUIT`, `SIGTERM`, and
    ///   `SIGHUP` (preserving `SIG_IGN`).
    /// * Whenever `catch_sigtstp` is true (outside raw prompt mode), installs
    ///   `handle_query_sigtstp` for `SIGTSTP` (preserving `SIG_IGN`) so
    ///   `Ctrl-Z` or `kill -TSTP` restores `/dev/tty` before stopping and asks
    ///   anew on `SIGCONT`.
    fn install_query_handlers(catch_sigtstp: bool) -> Vec<(libc::c_int, libc::sigaction)> {
        let mask = query_signal_set();
        let mut saved = Vec::with_capacity(5);

        if !SESSION_HANDLERS_INSTALLED.load(Ordering::Acquire)
            && !FATAL_HANDLERS_INSTALLED.load(Ordering::Acquire)
        {
            let mut sa_fatal: libc::sigaction = unsafe { std::mem::zeroed() };
            sa_fatal.sa_sigaction = handle_fatal as *const () as usize;
            sa_fatal.sa_mask = mask;
            sa_fatal.sa_flags = 0;

            for sig in [libc::SIGINT, libc::SIGQUIT, libc::SIGTERM, libc::SIGHUP] {
                let mut old: libc::sigaction = unsafe { std::mem::zeroed() };
                // SAFETY: Querying and installing async-signal-safe `handle_fatal`.
                if unsafe { libc::sigaction(sig, std::ptr::null(), &mut old) } == 0
                    && old.sa_sigaction != libc::SIG_IGN
                    && unsafe { libc::sigaction(sig, &sa_fatal, &mut old) } == 0
                {
                    saved.push((sig, old));
                }
            }
        }

        if catch_sigtstp {
            let mut sa_tstp: libc::sigaction = unsafe { std::mem::zeroed() };
            sa_tstp.sa_sigaction = handle_query_sigtstp as *const () as usize;
            sa_tstp.sa_mask = mask;
            sa_tstp.sa_flags = 0;

            let mut old: libc::sigaction = unsafe { std::mem::zeroed() };
            // SAFETY: Querying and installing async-signal-safe `handle_query_sigtstp`.
            if unsafe { libc::sigaction(libc::SIGTSTP, std::ptr::null(), &mut old) } == 0
                && old.sa_sigaction != libc::SIG_IGN
                && unsafe { libc::sigaction(libc::SIGTSTP, &sa_tstp, &mut old) } == 0
            {
                saved.push((libc::SIGTSTP, old));
            }
        }

        saved
    }

    pub(super) fn is_present() -> bool {
        // SAFETY: `DEV_TTY` is a NUL-terminated static path.
        let fd = unsafe {
            libc::open(
                DEV_TTY.as_ptr(),
                libc::O_RDWR | libc::O_NONBLOCK | libc::O_NOCTTY,
            )
        };
        if fd < 0 {
            return false;
        }
        // SAFETY: `fd` was just opened above.
        unsafe {
            libc::close(fd);
        }
        true
    }

    pub(super) fn reads_terminal(fd: libc::c_int) -> bool {
        // SAFETY: `isatty` and `fstat`/`stat` take valid pointers and fd.
        unsafe {
            if libc::isatty(fd) == 0 {
                return false;
            }
            let mut st: libc::stat = std::mem::zeroed();
            if libc::fstat(fd, &mut st) != 0 {
                return false;
            }
            if libc::isatty(libc::STDIN_FILENO) != 0 {
                let mut stdin_st: libc::stat = std::mem::zeroed();
                if libc::fstat(libc::STDIN_FILENO, &mut stdin_st) == 0
                    && st.st_rdev == stdin_st.st_rdev
                {
                    return true;
                }
            }
            let mut tty_st: libc::stat = std::mem::zeroed();
            libc::stat(DEV_TTY.as_ptr(), &mut tty_st) == 0 && st.st_rdev == tty_st.st_rdev
        }
    }

    pub(super) fn query_background() -> Option<Rgb> {
        let check_sigint = SESSION_HANDLERS_INSTALLED.load(Ordering::Acquire);
        let mut is_retry = false;

        loop {
            if check_sigint && SIGINT_RECEIVED.load(Ordering::SeqCst) {
                return None;
            }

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

            // Ensure we are in the foreground before reading/setting termios,
            // even across repeated `bg`s before `fg`.
            wait_until_foreground(fd);

            let mut orig = MaybeUninit::<libc::termios>::uninit();
            // SAFETY: `fd` is an open terminal descriptor.
            if unsafe { libc::tcgetattr(fd, orig.as_mut_ptr()) } != 0 {
                unsafe {
                    libc::close(fd);
                }
                return None;
            }
            // SAFETY: `tcgetattr` succeeded and initialized `orig`.
            let mut orig = unsafe { orig.assume_init() };
            // Never save `PENDIN` as part of the restored cooked settings.
            orig.c_lflag &= !libc::PENDIN;
            let keep_keys = QUERY_KEYS_AS_INPUT.load(Ordering::Acquire);
            if keep_keys {
                // Record the terminal's cooked `ISIG` and `VINTR`/`VQUIT`/
                // `VSUSP` settings so `signal_of_key()` honors `stty` for
                // `TERM=dumb` startup without entering raw mode beforehand.
                unsafe {
                    *std::ptr::addr_of_mut!(SAVED_TERMIOS) = orig;
                }
                SAVED_TERMIOS_VALID.store(true, Ordering::Release);
            }
            let has_isig = !keep_keys && (orig.c_lflag & libc::ISIG) != 0;
            let catch_sigtstp = !RAW_MODE_ACTIVE.load(Ordering::Acquire);
            let mut raw = orig;
            // SAFETY: `cfmakeraw` configures a valid `termios` struct.
            unsafe {
                libc::cfmakeraw(&mut raw);
            }
            // Preserve `ISIG` from `orig` so signal keys (`Ctrl-C`, `Ctrl-\`,
            // `Ctrl-Z`, or whatever `stty` sets) take effect immediately when
            // the terminal was in line mode, while raw-mode or `TERM=dumb`
            // startup keeps them as bytes for the prompt. Set `NOFLSH`
            // alongside `ISIG` so a signal key does not discard typed-ahead
            // input or a reply.
            if has_isig {
                raw.c_lflag |= libc::ISIG | libc::NOFLSH;
            }

            let block_set = query_signal_set();
            let mut old_mask: libc::sigset_t = unsafe { std::mem::zeroed() };
            // SAFETY: Block query signals while installing handlers,
            // publishing saved query state, and putting `/dev/tty` into raw mode.
            unsafe {
                libc::pthread_sigmask(libc::SIG_BLOCK, &block_set, &mut old_mask);
            }
            QUERY_STOPPED.store(false, Ordering::SeqCst);
            QUERY_STOP_LEN.store(0, Ordering::Release);
            let saved_actions = install_query_handlers(catch_sigtstp);
            unsafe {
                *std::ptr::addr_of_mut!(QUERY_SAVED_TERMIOS) = orig;
            }
            QUERY_FD.store(fd, Ordering::Release);
            QUERY_TERMIOS_ACTIVE.store(true, Ordering::Release);

            // SAFETY: `fd` is open and `raw` is initialized.
            let rc = unsafe { libc::tcsetattr(fd, libc::TCSADRAIN, &raw) };
            if rc != 0 {
                let again = std::io::Error::last_os_error().raw_os_error() == Some(libc::EINTR);
                QUERY_TERMIOS_ACTIVE.store(false, Ordering::Release);
                QUERY_FD.store(-1, Ordering::Release);
                for &(sig, ref old_act) in &saved_actions {
                    unsafe {
                        libc::sigaction(sig, old_act, std::ptr::null_mut());
                    }
                }
                unsafe {
                    libc::close(fd);
                    libc::pthread_sigmask(libc::SIG_SETMASK, &old_mask, std::ptr::null_mut());
                }
                if again {
                    continue;
                }
                return None;
            }

            let guard = RawTtyGuard {
                fd,
                orig,
                active: true,
                saved_actions,
            };
            // SAFETY: Restore previous signal mask now that `QUERY_TERMIOS_ACTIVE`
            // and `guard` are both established.
            unsafe {
                libc::pthread_sigmask(libc::SIG_SETMASK, &old_mask, std::ptr::null_mut());
            }

            let mut bytes = Vec::with_capacity(128);
            let mut need_query = true;
            if is_retry {
                // After `SIGCONT`, check whether the terminal's complete reply
                // had already arrived (e.g. `Ctrl-Z` typed with the reply, kept
                // in the input queue by `NOFLSH`) before sending a second query.
                RawTtyGuard::drain_nonblocking(fd, &mut bytes);
                if scan_terminal_reply(&bytes).complete {
                    need_query = false;
                }
            }

            if need_query
                && !QUERY_STOPPED.load(Ordering::SeqCst)
                && !(check_sigint && SIGINT_RECEIVED.load(Ordering::SeqCst))
                && write_all_nonblocking(fd, TERMINAL_QUERY, check_sigint)
            {
                read_replies(fd, &mut bytes, check_sigint);
            }

            let stopped = QUERY_STOPPED.swap(false, Ordering::SeqCst);
            let trailing = guard.finish();
            let stop_len = QUERY_STOP_LEN.swap(0, Ordering::AcqRel);
            if stop_len > 0 {
                // SAFETY: `QUERY_STOP_BUF[..stop_len]` was written before
                // `QUERY_STOP_LEN` was stored with `Ordering::Release`, and
                // `guard.finish()` has already removed `handle_query_sigtstp`.
                let slice = unsafe {
                    std::slice::from_raw_parts(
                        std::ptr::addr_of!(QUERY_STOP_BUF).cast::<u8>(),
                        stop_len.min(QUERY_STOP_BUF_CAP),
                    )
                };
                bytes.extend_from_slice(slice);
            }
            bytes.extend_from_slice(&trailing);

            let scan = scan_terminal_reply(&bytes);
            if !scan.input.is_empty() {
                match PENDING_TERMINAL_INPUT.lock() {
                    Ok(mut pending) => pending.extend_from_slice(&scan.input),
                    Err(poisoned) => poisoned.into_inner().extend_from_slice(&scan.input),
                }
            }

            if scan.complete || !stopped {
                return scan.color;
            }
            is_retry = true;
        }
    }

    enum WaitResult {
        Ready,
        Timeout,
        Interrupted,
        Error,
    }

    pub(super) fn wait_prompt_event(
        timeout: Option<Duration>,
        watch_sigwinch: bool,
    ) -> WaitPromptEvent {
        let deadline = timeout.map(|t| Instant::now() + t);
        let winch_fd = if watch_sigwinch {
            let fd = SIGWINCH_PIPE_READ.load(Ordering::Acquire);
            if fd >= 0 && (fd as usize) < libc::FD_SETSIZE {
                Some(fd)
            } else {
                None
            }
        } else {
            None
        };

        let held = HeldSigint::new();
        loop {
            if SIGINT_RECEIVED.load(Ordering::SeqCst) {
                return WaitPromptEvent::Sigint;
            }
            if watch_sigwinch && drain_sigwinch() {
                return WaitPromptEvent::Resize;
            }

            let mut fds = MaybeUninit::<libc::fd_set>::zeroed();
            // SAFETY: `STDIN_FILENO` and any `winch_fd` are in `0..FD_SETSIZE`.
            let fds = unsafe {
                let ptr = fds.as_mut_ptr();
                libc::FD_ZERO(ptr);
                libc::FD_SET(libc::STDIN_FILENO, ptr);
                if let Some(wfd) = winch_fd {
                    libc::FD_SET(wfd, ptr);
                }
                fds.assume_init_mut()
            };
            let max_fd = winch_fd.map_or(libc::STDIN_FILENO, |wfd| wfd.max(libc::STDIN_FILENO));

            let remaining = match deadline {
                None => None,
                Some(dl) => match dl.checked_duration_since(Instant::now()) {
                    None => return WaitPromptEvent::Timeout,
                    left => left,
                },
            };

            let rc = held.select(max_fd + 1, fds, remaining);
            if rc < 0 {
                if std::io::Error::last_os_error().raw_os_error() == Some(libc::EINTR) {
                    if SIGINT_RECEIVED.load(Ordering::SeqCst) {
                        return WaitPromptEvent::Sigint;
                    }
                    if watch_sigwinch && drain_sigwinch() {
                        return WaitPromptEvent::Resize;
                    }
                    continue;
                }
                return WaitPromptEvent::Error;
            }
            if rc == 0 {
                return WaitPromptEvent::Timeout;
            }
            // SAFETY: Both fds are valid in `fds`.
            if let Some(wfd) = winch_fd
                && unsafe { libc::FD_ISSET(wfd, fds) }
            {
                let _ = drain_sigwinch();
                return WaitPromptEvent::Resize;
            }
            if unsafe { libc::FD_ISSET(libc::STDIN_FILENO, fds) } {
                return WaitPromptEvent::Readable;
            }
        }
    }

    /// `SIGINT`, which is blocked for as long as this lives, except within [`Self::select`]. So one
    /// which arrives after a check of `SIGINT_RECEIVED` ends the wait which follows.
    struct HeldSigint {
        /// The signal mask from before.
        mask: libc::sigset_t,
    }

    impl HeldSigint {
        fn new() -> Self {
            let mut held = MaybeUninit::<libc::sigset_t>::uninit();
            let mut mask = MaybeUninit::<libc::sigset_t>::uninit();
            // SAFETY: Each `sigset_t` is written before it's read.
            unsafe {
                libc::sigemptyset(held.as_mut_ptr());
                libc::sigaddset(held.as_mut_ptr(), libc::SIGINT);
                libc::pthread_sigmask(libc::SIG_BLOCK, held.as_ptr(), mask.as_mut_ptr());
                Self {
                    mask: mask.assume_init(),
                }
            }
        }

        /// Waits as `select()` does, for any of the first `count` descriptors which
        /// are in `fds` to become readable, for as long as `timeout`, if there is one.
        fn select(
            &self,
            count: libc::c_int,
            fds: &mut libc::fd_set,
            timeout: Option<Duration>,
        ) -> libc::c_int {
            let timeout = timeout.map(|t| libc::timespec {
                tv_sec: t.as_secs().min(libc::time_t::MAX as u64) as libc::time_t,
                tv_nsec: t.subsec_nanos() as libc::c_long,
            });
            // SAFETY: `fds` and the mask are initialized, and the timeout is null or a
            // valid `timespec`.
            unsafe {
                libc::pselect(
                    count,
                    fds,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    timeout
                        .as_ref()
                        .map_or(std::ptr::null(), std::ptr::from_ref),
                    &self.mask,
                )
            }
        }
    }

    impl Drop for HeldSigint {
        fn drop(&mut self) {
            // SAFETY: The mask is the one which `new()` found.
            unsafe {
                libc::pthread_sigmask(libc::SIG_SETMASK, &self.mask, std::ptr::null_mut());
            }
        }
    }

    pub(super) fn wait_to_read_unless_interrupted(fd: libc::c_int) {
        if !INTERRUPT_IO_ACTIVE.load(Ordering::Relaxed)
            || fd < 0
            || (fd as usize) >= libc::FD_SETSIZE
        {
            return;
        }
        // SAFETY: These take a descriptor, and nothing.
        let (foreground, own) = unsafe { (libc::tcgetpgrp(fd), libc::getpgrp()) };
        if foreground > 0 && foreground != own {
            // The read of a terminal stops a job in the background, and waiting would not.
            return;
        }

        let held = HeldSigint::new();
        while !SIGINT_RECEIVED.load(Ordering::SeqCst) {
            let mut fds = MaybeUninit::<libc::fd_set>::zeroed();
            // SAFETY: `fd` is in `0..FD_SETSIZE`.
            let fds = unsafe {
                libc::FD_ZERO(fds.as_mut_ptr());
                libc::FD_SET(fd, fds.as_mut_ptr());
                fds.assume_init_mut()
            };
            let is_interrupted = held.select(fd + 1, fds, None) < 0
                && std::io::Error::last_os_error().kind() == std::io::ErrorKind::Interrupted;
            if !is_interrupted {
                // An error of the descriptor is for the read to find.
                return;
            }
        }
    }

    /// Waits for `fd` to become readable (`for_write == false`) or writable
    /// (`for_write == true`) using `select()`, which works on `/dev/tty` on
    /// macOS where `poll()` returns `POLLNVAL`.
    fn wait_fd(fd: libc::c_int, for_write: bool, rem: Duration) -> WaitResult {
        if fd < 0 || (fd as usize) >= libc::FD_SETSIZE {
            return WaitResult::Error;
        }
        let mut fds = MaybeUninit::<libc::fd_set>::zeroed();
        // SAFETY: `fds` is a valid aligned `fd_set` buffer and `fd` is in
        // `0..FD_SETSIZE`.
        let fds = unsafe {
            let ptr = fds.as_mut_ptr();
            libc::FD_ZERO(ptr);
            libc::FD_SET(fd, ptr);
            fds.assume_init_mut()
        };
        let mut tv = libc::timeval {
            tv_sec: rem.as_secs().min(libc::time_t::MAX as u64) as libc::time_t,
            tv_usec: rem.subsec_micros() as libc::suseconds_t,
        };
        let (readfds, writefds) = if for_write {
            (std::ptr::null_mut(), fds as *mut libc::fd_set)
        } else {
            (fds as *mut libc::fd_set, std::ptr::null_mut())
        };
        // SAFETY: `readfds`/`writefds` point to initialized `fd_set` or null,
        // `fd + 1 <= FD_SETSIZE`, and `tv` is a valid `timeval`.
        let rc = unsafe { libc::select(fd + 1, readfds, writefds, std::ptr::null_mut(), &mut tv) };
        if rc < 0 {
            if std::io::Error::last_os_error().raw_os_error() == Some(libc::EINTR) {
                WaitResult::Interrupted
            } else {
                WaitResult::Error
            }
        } else if rc == 0 {
            WaitResult::Timeout
        } else {
            // SAFETY: `fd` is in `0..FD_SETSIZE` and `fds` was populated by
            // `select`.
            let ready = unsafe { libc::FD_ISSET(fd, fds) };
            if ready {
                WaitResult::Ready
            } else {
                WaitResult::Timeout
            }
        }
    }

    fn write_all_nonblocking(fd: libc::c_int, mut buf: &[u8], check_sigint: bool) -> bool {
        let deadline = Instant::now() + TIMEOUT;
        while !buf.is_empty() {
            if QUERY_STOPPED.load(Ordering::SeqCst)
                || (check_sigint && SIGINT_RECEIVED.load(Ordering::SeqCst))
            {
                return false;
            }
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
                    match wait_fd(fd, true, rem) {
                        WaitResult::Ready | WaitResult::Interrupted => continue,
                        WaitResult::Timeout | WaitResult::Error => return false,
                    }
                }
            }
            return false;
        }
        true
    }

    fn read_replies(fd: libc::c_int, all: &mut Vec<u8>, check_sigint: bool) {
        let deadline = Instant::now() + TIMEOUT;
        let mut buf = [0u8; 256];

        while let Some(rem) = deadline.checked_duration_since(Instant::now()) {
            if QUERY_STOPPED.load(Ordering::SeqCst)
                || (check_sigint && SIGINT_RECEIVED.load(Ordering::SeqCst))
            {
                break;
            }
            match wait_fd(fd, false, rem) {
                WaitResult::Interrupted => continue,
                WaitResult::Timeout | WaitResult::Error => break,
                WaitResult::Ready => {}
            }

            // SAFETY: `buf` is valid for `buf.len()` bytes.
            let n = unsafe { libc::read(fd, buf.as_mut_ptr().cast(), buf.len()) };
            if n > 0 {
                all.extend_from_slice(&buf[..n as usize]);
                if scan_terminal_reply(all).complete {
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
            install_session_signal_handlers(true);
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

    #[test]
    fn sigtstp_restore_keeps_bytes_arriving_between_first_drain_and_tcsetattr() {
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
        assert_eq!(unsafe { libc::tcgetattr(slave, &mut orig) }, 0);

        let flags = unsafe { libc::fcntl(slave, libc::F_GETFL) };
        assert!(flags >= 0);
        assert_eq!(
            unsafe { libc::fcntl(slave, libc::F_SETFL, flags | libc::O_NONBLOCK) },
            0
        );
        let mflags = unsafe { libc::fcntl(master, libc::F_GETFL) };
        assert!(mflags >= 0);
        assert_eq!(
            unsafe { libc::fcntl(master, libc::F_SETFL, mflags | libc::O_NONBLOCK) },
            0
        );

        let mut raw = orig;
        unsafe {
            libc::cfmakeraw(&mut raw);
        }
        raw.c_lflag |= libc::ISIG | libc::NOFLSH;
        assert_eq!(unsafe { libc::tcsetattr(slave, libc::TCSADRAIN, &raw) }, 0);

        let before = b"before";
        assert_eq!(
            unsafe { libc::write(master, before.as_ptr().cast(), before.len()) },
            before.len() as isize
        );

        QUERY_STOP_LEN.store(0, Ordering::Release);
        restore_query_tty_on_stop_with_hook(slave, &orig, || {
            // Inject text right in the window between the first raw drain and
            // `tcsetattr`: `TCSADRAIN` + no-echo drain must keep it instead of
            // discarding it as `TCSAFLUSH` would.
            let during = b"during\n";
            assert_eq!(
                unsafe { libc::write(master, during.as_ptr().cast(), during.len()) },
                during.len() as isize
            );
        });

        let len = QUERY_STOP_LEN.swap(0, Ordering::AcqRel);
        let captured = unsafe {
            std::slice::from_raw_parts(
                std::ptr::addr_of!(QUERY_STOP_BUF).cast::<u8>(),
                len.min(QUERY_STOP_BUF_CAP),
            )
            .to_vec()
        };

        let mut after: libc::termios = unsafe { std::mem::zeroed() };
        assert_eq!(unsafe { libc::tcgetattr(slave, &mut after) }, 0);

        let mut echoed = [0u8; 64];
        let echo_n = unsafe { libc::read(master, echoed.as_mut_ptr().cast(), echoed.len()) };

        unsafe {
            libc::close(master);
            libc::close(slave);
        }

        assert_eq!(captured, b"beforeduring\n");
        assert_eq!(
            after.c_lflag, orig.c_lflag,
            "termios c_lflag changed (e.g. PENDIN left set): before={:#x} after={:#x}",
            orig.c_lflag, after.c_lflag
        );
        assert!(
            echo_n <= 0,
            "bytes arriving in the stop-restore gap must not be echoed: {:?}",
            &echoed[..echo_n as usize]
        );
    }
}
