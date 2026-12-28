//! What the tests which use a pseudo-terminal share.

use std::io;
use std::os::fd::RawFd;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

/// How long to wait for a thing which is to happen. A test passes without waiting this long, so
/// it's far longer than anything takes, even on a machine which is very busy.
pub const LIMIT: Duration = Duration::from_secs(30);

/// Opens a pseudo-terminal of the given size, and returns its master and its slave.
///
/// On macOS, `openpty` fails now and then where another thread or another process calls it at once.
/// So only one thread here does at a time, and it tries again.
pub fn open_pty(cols: u16, rows: u16) -> (RawFd, RawFd) {
    static OPENING: Mutex<()> = Mutex::new(());

    let _opening = OPENING.lock().unwrap_or_else(PoisonError::into_inner);
    let mut master: RawFd = -1;
    let mut slave: RawFd = -1;
    let mut size = libc::winsize {
        ws_row: rows,
        ws_col: cols,
        ws_xpixel: 0,
        ws_ypixel: 0,
    };
    let deadline = Instant::now() + LIMIT;

    loop {
        // SAFETY: `openpty` writes a descriptor to each of `master` and `slave`. `size` is passed as
        // a raw pointer since that is `*mut` on macOS and `*const` on Linux.
        let rc = unsafe {
            libc::openpty(
                &mut master,
                &mut slave,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &raw mut size,
            )
        };
        if rc == 0 {
            return (master, slave);
        }
        let err = io::Error::last_os_error();
        assert!(Instant::now() < deadline, "openpty failed: {err}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// Returns what a terminal shows, without its echo of any `Ctrl-C`. Linux sends the signal first,
/// so the echo can come anywhere amid what the program writes for it.
#[allow(dead_code, reason = "not every test program types a `Ctrl-C`")]
pub fn without_ctrl_c_echo(shown: &[u8]) -> String {
    String::from_utf8_lossy(shown).replace("^C", "")
}

/// Reads into `output` the rest of what was written to a pseudo-terminal, by processes
/// which have ended or write no more. Even once a process has ended, some of what it wrote may not
/// have been read, and may not even be there to read yet. So this writes a mark after what the
/// processes wrote, and reads up to that.
///
/// `slave` must have been open here since before they ended: macOS throws away what hasn't been
/// read once no process has it open.
pub fn read_rest(master: RawFd, slave: RawFd, output: &mut Vec<u8>) {
    const MARK: &[u8] = b"<nothing more>";
    let deadline = Instant::now() + LIMIT;

    // What's there already goes first, so that there's room for the mark.
    while is_readable(master, 0) && read_some(master, output) {}

    let start = output.len();
    // SAFETY: `MARK` is valid for its length.
    unsafe { libc::write(slave, MARK.as_ptr().cast(), MARK.len()) };

    loop {
        let mark = output[start..].windows(MARK.len()).position(|w| w == MARK);
        if let Some(at) = mark {
            output.truncate(start + at);
            return;
        }
        assert!(
            Instant::now() < deadline,
            "timed out reading the rest: {:?}",
            String::from_utf8_lossy(output)
        );
        if is_readable(master, 50) && !read_some(master, output) {
            // macOS takes a terminal away from all who have it open when the leader of its
            // session ends, maybe before the mark is written or read. But what is written
            // there is at once there to read, so all of it was read above.
            return;
        }
    }
}

/// Waits up to `msec` for something to read from `fd`, or its end.
fn is_readable(fd: RawFd, msec: libc::c_int) -> bool {
    let mut pfd = libc::pollfd {
        fd,
        events: libc::POLLIN,
        revents: 0,
    };
    // SAFETY: `pfd` is one valid `pollfd`.
    unsafe { libc::poll(&mut pfd, 1, msec) > 0 }
}

/// Reads what there is from `fd` into `output`, and returns `false` at its end.
fn read_some(fd: RawFd, output: &mut Vec<u8>) -> bool {
    let mut chunk = [0u8; 4096];
    // SAFETY: `chunk` is valid for its length.
    let n = unsafe { libc::read(fd, chunk.as_mut_ptr().cast(), chunk.len()) };
    match usize::try_from(n) {
        Ok(0) => false,
        Ok(n) => {
            output.extend_from_slice(&chunk[..n]);
            true
        }
        Err(_) => matches!(
            std::io::Error::last_os_error().raw_os_error(),
            Some(libc::EINTR | libc::EAGAIN)
        ),
    }
}
