//! OS error-code formatting and path conversion shared across CLI host
//! operations.

use std::ffi::OsString;
use std::io;

use flan::util::FlanString;

/// Converts an [`io::Error`] into the host's symbolic POSIX errno code (such
/// as `"ENOENT"`, `"EBADF"`, or `"EPIPE"`), falling back to `"ERRNO_<code>"`
/// for unrecognized OS codes or the error's display message for synthetic I/O
/// errors.
pub fn errno_code_of(err: &io::Error) -> String {
    #[cfg(unix)]
    if let Some(code) = err.raw_os_error() {
        #[allow(unreachable_patterns, clippy::match_overlapping_arm)]
        let name = match code {
            libc::E2BIG => Some("E2BIG"),
            libc::EACCES => Some("EACCES"),
            libc::EADDRINUSE => Some("EADDRINUSE"),
            libc::EADDRNOTAVAIL => Some("EADDRNOTAVAIL"),
            libc::EAFNOSUPPORT => Some("EAFNOSUPPORT"),
            libc::EAGAIN => Some("EAGAIN"),
            libc::EALREADY => Some("EALREADY"),
            libc::EBADF => Some("EBADF"),
            libc::EBADMSG => Some("EBADMSG"),
            libc::EBUSY => Some("EBUSY"),
            libc::ECANCELED => Some("ECANCELED"),
            libc::ECHILD => Some("ECHILD"),
            libc::ECONNABORTED => Some("ECONNABORTED"),
            libc::ECONNREFUSED => Some("ECONNREFUSED"),
            libc::ECONNRESET => Some("ECONNRESET"),
            libc::EDEADLK => Some("EDEADLK"),
            libc::EDESTADDRREQ => Some("EDESTADDRREQ"),
            libc::EDOM => Some("EDOM"),
            libc::EDQUOT => Some("EDQUOT"),
            libc::EEXIST => Some("EEXIST"),
            libc::EFAULT => Some("EFAULT"),
            libc::EFBIG => Some("EFBIG"),
            libc::EHOSTDOWN => Some("EHOSTDOWN"),
            libc::EHOSTUNREACH => Some("EHOSTUNREACH"),
            libc::EIDRM => Some("EIDRM"),
            libc::EILSEQ => Some("EILSEQ"),
            libc::EINPROGRESS => Some("EINPROGRESS"),
            libc::EINTR => Some("EINTR"),
            libc::EINVAL => Some("EINVAL"),
            libc::EIO => Some("EIO"),
            libc::EISCONN => Some("EISCONN"),
            libc::EISDIR => Some("EISDIR"),
            libc::ELOOP => Some("ELOOP"),
            libc::EMFILE => Some("EMFILE"),
            libc::EMLINK => Some("EMLINK"),
            libc::EMSGSIZE => Some("EMSGSIZE"),
            libc::EMULTIHOP => Some("EMULTIHOP"),
            libc::ENAMETOOLONG => Some("ENAMETOOLONG"),
            libc::ENETDOWN => Some("ENETDOWN"),
            libc::ENETRESET => Some("ENETRESET"),
            libc::ENETUNREACH => Some("ENETUNREACH"),
            libc::ENFILE => Some("ENFILE"),
            libc::ENOBUFS => Some("ENOBUFS"),
            libc::ENODEV => Some("ENODEV"),
            libc::ENOENT => Some("ENOENT"),
            libc::ENOEXEC => Some("ENOEXEC"),
            libc::ENOLCK => Some("ENOLCK"),
            libc::ENOLINK => Some("ENOLINK"),
            libc::ENOMEM => Some("ENOMEM"),
            libc::ENOMSG => Some("ENOMSG"),
            libc::ENOPROTOOPT => Some("ENOPROTOOPT"),
            libc::ENOSPC => Some("ENOSPC"),
            libc::ENOSYS => Some("ENOSYS"),
            libc::ENOTCONN => Some("ENOTCONN"),
            libc::ENOTDIR => Some("ENOTDIR"),
            libc::ENOTEMPTY => Some("ENOTEMPTY"),
            libc::ENOTRECOVERABLE => Some("ENOTRECOVERABLE"),
            libc::ENOTSOCK => Some("ENOTSOCK"),
            libc::ENOTSUP => Some("ENOTSUP"),
            libc::ENOTTY => Some("ENOTTY"),
            libc::ENXIO => Some("ENXIO"),
            libc::EOPNOTSUPP => Some("EOPNOTSUPP"),
            libc::EOVERFLOW => Some("EOVERFLOW"),
            libc::EOWNERDEAD => Some("EOWNERDEAD"),
            libc::EPERM => Some("EPERM"),
            libc::EPFNOSUPPORT => Some("EPFNOSUPPORT"),
            libc::EPIPE => Some("EPIPE"),
            libc::EPROTO => Some("EPROTO"),
            libc::EPROTONOSUPPORT => Some("EPROTONOSUPPORT"),
            libc::EPROTOTYPE => Some("EPROTOTYPE"),
            libc::ERANGE => Some("ERANGE"),
            libc::EROFS => Some("EROFS"),
            libc::ESHUTDOWN => Some("ESHUTDOWN"),
            libc::ESPIPE => Some("ESPIPE"),
            libc::ESRCH => Some("ESRCH"),
            libc::ESTALE => Some("ESTALE"),
            libc::ETIMEDOUT => Some("ETIMEDOUT"),
            libc::ETOOMANYREFS => Some("ETOOMANYREFS"),
            libc::ETXTBSY => Some("ETXTBSY"),
            libc::EWOULDBLOCK => Some("EWOULDBLOCK"),
            libc::EXDEV => Some("EXDEV"),
            _ => None,
        };
        if let Some(name) = name {
            return name.to_string();
        }
        return format!("ERRNO_{code}");
    }
    match err.kind() {
        io::ErrorKind::NotFound => "ENOENT".to_string(),
        io::ErrorKind::PermissionDenied => "EACCES".to_string(),
        io::ErrorKind::IsADirectory => "EISDIR".to_string(),
        io::ErrorKind::NotADirectory => "ENOTDIR".to_string(),
        io::ErrorKind::AlreadyExists => "EEXIST".to_string(),
        io::ErrorKind::InvalidInput => "EINVAL".to_string(),
        io::ErrorKind::BrokenPipe => "EPIPE".to_string(),
        _ => {
            let msg = err.to_string();
            if msg.is_empty() {
                "read failed".to_string()
            } else {
                msg
            }
        }
    }
}

/// Converts a Flan [`FlanString`] filesystem path into an [`OsString`],
/// preserving raw bytes on Unix and lossy UTF-8 elsewhere.
pub fn path_to_os(path: &FlanString) -> OsString {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        std::ffi::OsStr::from_bytes(&path.to_utf8_bytes()).to_os_string()
    }
    #[cfg(not(unix))]
    {
        OsString::from(path.to_string_lossy().into_owned())
    }
}

#[cfg(test)]
mod tests {
    use std::io;

    use super::{errno_code_of, path_to_os};

    #[cfg(unix)]
    #[test]
    fn paths_go_to_the_host_in_utf8() {
        use std::os::unix::ffi::OsStrExt;

        for path in ["a/b.txt", "é/漢😀.txt"] {
            assert_eq!(path_to_os(&path.into()).as_bytes(), path.as_bytes());
        }
    }

    #[test]
    fn errno_code_of_reports_ebadf_and_never_fabricates_eio() {
        #[cfg(unix)]
        {
            assert_eq!(
                errno_code_of(&io::Error::from_raw_os_error(libc::EBADF)),
                "EBADF"
            );
            assert_eq!(
                errno_code_of(&io::Error::from_raw_os_error(libc::ENOTCONN)),
                "ENOTCONN"
            );
            let unknown = errno_code_of(&io::Error::from_raw_os_error(9999));
            assert_eq!(unknown, "ERRNO_9999");
            assert_ne!(unknown, "EIO");
        }
        let custom = errno_code_of(&io::Error::other("disk offline"));
        assert_eq!(custom, "disk offline");
        assert_ne!(custom, "EIO");
    }
}
