//! What the tests which use a pseudo-terminal share.

use std::os::fd::RawFd;
use std::time::{Duration, Instant};

/// Reads into `output` the rest of what was written to a pseudo-terminal, by processes
/// which have ended or write no more. Even once a process has ended, some of what it wrote may not
/// have been read, and may not even be there to read yet. So this writes a mark after what the
/// processes wrote, and reads up to that.
///
/// `slave` must have been open here since before they ended: macOS throws away what hasn't been
/// read once no process has it open.
pub fn read_rest(master: RawFd, slave: RawFd, output: &mut Vec<u8>) {
    const MARK: &[u8] = b"<nothing more>";
    let deadline = Instant::now() + Duration::from_secs(5);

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
