//! Platform terminal helpers: column width (`TIOCGWINSZ`), OSC 11
//! background-color query against `/dev/tty`, non-canonical raw mode for the
//! interactive prompt, and signal-safe terminal restoration.
//!
//! Based on `src/flan-js/cli-node/export/TerminalQuery.js`, `NodeIo.js`, and
//! `NodeRepl.js`.

use std::fs::File;
use std::io::IsTerminal;
#[cfg(unix)]
use std::sync::atomic::AtomicI32;
use std::sync::atomic::{AtomicBool, Ordering};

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
static QUERY_TERMIOS_ACTIVE: AtomicBool = AtomicBool::new(false);

#[cfg(unix)]
static QUERY_FD: AtomicI32 = AtomicI32::new(-1);

#[cfg(unix)]
static mut QUERY_SAVED_TERMIOS: libc::termios = unsafe { std::mem::zeroed() };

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

#[cfg(unix)]
extern "C" fn handle_fatal(sig: libc::c_int) {
    // SAFETY: `tcsetattr`, `signal`, `sigemptyset`, `sigaddset`, `sigprocmask`,
    // and `raise` are POSIX async-signal-safe, and saved termios structs are
    // written before their active flags are published with `Ordering::Release`.
    unsafe {
        if QUERY_TERMIOS_ACTIVE.swap(false, Ordering::AcqRel) {
            let fd = QUERY_FD.swap(-1, Ordering::AcqRel);
            if fd >= 0 {
                libc::tcsetattr(fd, libc::TCSAFLUSH, std::ptr::addr_of!(QUERY_SAVED_TERMIOS));
            }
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
        libc::sigprocmask(libc::SIG_UNBLOCK, &unblock, std::ptr::null_mut());
        libc::raise(sig);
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
/// `SIGTERM`, and `SIGHUP` (preserving `SIG_IGN` if inherited).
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
            libc::sigprocmask(libc::SIG_BLOCK, &block_set, &mut old_mask);
            for sig in [libc::SIGINT, libc::SIGTERM, libc::SIGHUP] {
                let mut old: libc::sigaction = std::mem::zeroed();
                if libc::sigaction(sig, std::ptr::null(), &mut old) == 0
                    && old.sa_sigaction != libc::SIG_IGN
                {
                    libc::sigaction(sig, &sa_fatal, std::ptr::null_mut());
                }
            }
            FATAL_HANDLERS_INSTALLED.store(true, Ordering::Release);
            libc::sigprocmask(libc::SIG_SETMASK, &old_mask, std::ptr::null_mut());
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
        // SAFETY: `tcsetattr(TCSANOW)` applies `raw` to `STDIN_FILENO` without
        // discarding unread typed-ahead input.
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
        libc::sigprocmask(libc::SIG_BLOCK, &block_set, &mut old_mask);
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
///   Otherwise it is left as it is, and ends the session, which is what it does
///   where `stdout` is not a terminal.
/// * `SIGTERM` and `SIGHUP`: async-signal-safe restoration of cooked mode
///   before re-raising the default signal action.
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
        // `SIGINT` to `handle_sigint` and while ensuring `SIGTERM`/`SIGHUP`
        // stay protected by `handle_fatal` (preserving `SIG_IGN` if inherited).
        unsafe {
            libc::sigprocmask(libc::SIG_BLOCK, &block_set, &mut old_mask);
            libc::sigemptyset(&mut sa_int.sa_mask);
            if catch_interrupts {
                libc::sigaction(libc::SIGINT, &sa_int, std::ptr::null_mut());
            }
            for sig in [libc::SIGTERM, libc::SIGHUP] {
                let mut old: libc::sigaction = std::mem::zeroed();
                if libc::sigaction(sig, std::ptr::null(), &mut old) == 0
                    && old.sa_sigaction != libc::SIG_IGN
                {
                    libc::sigaction(sig, &sa_fatal, std::ptr::null_mut());
                }
            }
            FATAL_HANDLERS_INSTALLED.store(true, Ordering::Release);
            SESSION_HANDLERS_INSTALLED.store(true, Ordering::Release);
            libc::sigprocmask(libc::SIG_SETMASK, &old_mask, std::ptr::null_mut());
        }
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
        FATAL_HANDLERS_INSTALLED, QUERY_FD, QUERY_SAVED_TERMIOS, QUERY_TERMIOS_ACTIVE,
        SESSION_HANDLERS_INSTALLED, SIGCONT_PIPE_READ, SIGCONT_PIPE_WRITE, SIGINT_RECEIVED,
        SIGWINCH_PIPE_READ, WaitPromptEvent, drain_sigwinch, fatal_signal_set, handle_fatal,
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
            let block_set = fatal_signal_set();
            let mut old_mask: libc::sigset_t = unsafe { std::mem::zeroed() };
            // SAFETY: Block terminating signals while atomically claiming
            // `QUERY_TERMIOS_ACTIVE`, restoring `/dev/tty`, and reinstalling
            // any prior batch signal handlers.
            unsafe {
                libc::sigprocmask(libc::SIG_BLOCK, &block_set, &mut old_mask);
            }
            let mut trailing = Vec::new();
            if self.active {
                self.active = false;
                if QUERY_TERMIOS_ACTIVE.swap(false, Ordering::AcqRel) {
                    QUERY_FD.store(-1, Ordering::Release);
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
                    // the temporary batch query handler for `sig`.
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
                libc::sigprocmask(libc::SIG_SETMASK, &old_mask, std::ptr::null_mut());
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

    /// Installs `handle_fatal` temporarily for batch-mode color queries so
    /// `SIGINT`, `SIGTERM`, and `SIGHUP` restore `/dev/tty` before terminating
    /// by signal (preserving `SIG_IGN` if inherited).
    fn install_batch_query_handlers() -> Vec<(libc::c_int, libc::sigaction)> {
        if SESSION_HANDLERS_INSTALLED.load(Ordering::Acquire)
            || FATAL_HANDLERS_INSTALLED.load(Ordering::Acquire)
        {
            return Vec::new();
        }
        let mut sa_fatal: libc::sigaction = unsafe { std::mem::zeroed() };
        sa_fatal.sa_sigaction = handle_fatal as *const () as usize;
        sa_fatal.sa_mask = fatal_signal_set();
        sa_fatal.sa_flags = 0;

        let mut saved = Vec::with_capacity(3);
        for sig in [libc::SIGINT, libc::SIGTERM, libc::SIGHUP] {
            let mut old: libc::sigaction = unsafe { std::mem::zeroed() };
            // SAFETY: Querying and installing async-signal-safe `handle_fatal`.
            if unsafe { libc::sigaction(sig, std::ptr::null(), &mut old) } == 0
                && old.sa_sigaction != libc::SIG_IGN
                && unsafe { libc::sigaction(sig, &sa_fatal, &mut old) } == 0
            {
                saved.push((sig, old));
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
        let mut raw = orig;
        // SAFETY: `cfmakeraw` configures a valid `termios` struct.
        unsafe {
            libc::cfmakeraw(&mut raw);
        }

        let block_set = fatal_signal_set();
        let mut old_mask: libc::sigset_t = unsafe { std::mem::zeroed() };
        // SAFETY: Block terminating signals while installing handlers,
        // publishing saved query state, and putting `/dev/tty` into raw mode.
        unsafe {
            libc::sigprocmask(libc::SIG_BLOCK, &block_set, &mut old_mask);
        }
        let saved_actions = install_batch_query_handlers();
        unsafe {
            *std::ptr::addr_of_mut!(QUERY_SAVED_TERMIOS) = orig;
        }
        QUERY_FD.store(fd, Ordering::Release);
        QUERY_TERMIOS_ACTIVE.store(true, Ordering::Release);

        // SAFETY: `fd` is open and `raw` is initialized.
        let rc = unsafe { libc::tcsetattr(fd, libc::TCSADRAIN, &raw) };
        if rc != 0 {
            QUERY_TERMIOS_ACTIVE.store(false, Ordering::Release);
            QUERY_FD.store(-1, Ordering::Release);
            for &(sig, ref old_act) in &saved_actions {
                unsafe {
                    libc::sigaction(sig, old_act, std::ptr::null_mut());
                }
            }
            unsafe {
                libc::close(fd);
                libc::sigprocmask(libc::SIG_SETMASK, &old_mask, std::ptr::null_mut());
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
            libc::sigprocmask(libc::SIG_SETMASK, &old_mask, std::ptr::null_mut());
        }

        if !write_all_nonblocking(fd, TERMINAL_QUERY) {
            return None;
        }

        let mut bytes = read_replies(fd);
        bytes.extend_from_slice(&guard.finish());

        let scan = scan_terminal_reply(&bytes);
        if !scan.input.is_empty() {
            match PENDING_TERMINAL_INPUT.lock() {
                Ok(mut pending) => pending.extend_from_slice(&scan.input),
                Err(poisoned) => poisoned.into_inner().extend_from_slice(&scan.input),
            }
        }
        scan.color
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

            let mut tv = libc::timeval {
                tv_sec: 0,
                tv_usec: 0,
            };
            let tv_ptr = if let Some(dl) = deadline {
                let Some(rem) = dl.checked_duration_since(Instant::now()) else {
                    return WaitPromptEvent::Timeout;
                };
                tv.tv_sec = rem.as_secs().min(libc::time_t::MAX as u64) as libc::time_t;
                tv.tv_usec = rem.subsec_micros() as libc::suseconds_t;
                &raw mut tv
            } else {
                std::ptr::null_mut()
            };

            // SAFETY: `fds` is initialized, `max_fd + 1 <= FD_SETSIZE`, and
            // `tv_ptr` is either null or points to a valid `timeval`.
            let rc = unsafe {
                libc::select(
                    max_fd + 1,
                    fds as *mut libc::fd_set,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    tv_ptr,
                )
            };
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

    fn read_replies(fd: libc::c_int) -> Vec<u8> {
        let deadline = Instant::now() + TIMEOUT;
        let mut all = Vec::with_capacity(128);
        let mut buf = [0u8; 256];

        while let Some(rem) = deadline.checked_duration_since(Instant::now()) {
            match wait_fd(fd, false, rem) {
                WaitResult::Interrupted => continue,
                WaitResult::Timeout | WaitResult::Error => break,
                WaitResult::Ready => {}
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
}
