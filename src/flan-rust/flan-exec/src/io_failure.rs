//! A host's failures with files and streams: the codes which name them, and the one
//! problem which a program sees for each, `IoFailed`.

use std::io;

use flan_data_model::{Problem, RuntimeError};
use flan_util::{FlanString, FlanStringAtom};

use crate::problem_err;
use crate::streams::stream_object_name;

/// What an operation of the host's was on.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum IoTarget {
    /// A file, by its path, as the program gave it.
    File(FlanString),
    /// A stream which isn't a file's, by its name.
    Stream(FlanStringAtom),
}

/// A failure of a host to close what it had open, which is closed all the same.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CloseError {
    /// The host's error code (e.g., `"EIO"`), if it gave one.
    pub code: Option<String>,
}

impl CloseError {
    /// Converts an [`io::Error`] into a [`CloseError`].
    pub fn from_io(err: &io::Error) -> Self {
        Self {
            code: errno_code_of(err),
        }
    }
}

/// Makes the error of an operation of the host's which failed: `open`, `stat`, `read`,
/// `write`, or `close`. It has no target where what reports the error names that itself.
pub fn io_failed(operation: &str, code: Option<String>, target: Option<IoTarget>) -> RuntimeError {
    let (path, object_name) = match target {
        Some(IoTarget::File(path)) => (Some(path), None),
        Some(IoTarget::Stream(name)) => (None, stream_object_name(&name)),
        None => (None, None),
    };
    problem_err(Problem::IoFailed {
        operation: operation.into(),
        code: code.filter(|c| !c.is_empty()).map(FlanStringAtom::from),
        path: path.map(FlanStringAtom::from),
        object_name,
    })
}

/// Gets the message of what [`io_failed`] makes, for a tool which reports it itself.
pub fn io_failure_message(
    operation: &str,
    code: Option<String>,
    target: Option<IoTarget>,
) -> String {
    io_failed(operation, code, target)
        .message()
        .map(|message| message.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// Gets the code of a host's error: its usual Unix name, such as `ENOENT`, or `ERRNO_<n>`,
/// with the system's own number, for one with no name here. It is `None` for an error
/// which has no number and is of no kind with a name.
///
/// A WASI host gives an error as one of a list of its own, for which the C library of WASI
/// has the usual names, all but a few which no host of it gives.
///
/// The names are those which the JS implementation gives too (`HostErrorCode` of
/// `@this/cli-node`). `ENOTSUP` and `EAGAIN` are also what `EOPNOTSUPP` and
/// `EWOULDBLOCK` are given as, since on some systems each pair has one number.
pub fn errno_code_of(err: &io::Error) -> Option<String> {
    #[cfg(any(unix, target_os = "wasi"))]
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
            #[cfg(unix)]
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
            #[cfg(unix)]
            libc::ENODATA => Some("ENODATA"),
            libc::ENODEV => Some("ENODEV"),
            libc::ENOENT => Some("ENOENT"),
            libc::ENOEXEC => Some("ENOEXEC"),
            libc::ENOLCK => Some("ENOLCK"),
            libc::ENOLINK => Some("ENOLINK"),
            libc::ENOMEM => Some("ENOMEM"),
            libc::ENOMSG => Some("ENOMSG"),
            libc::ENOPROTOOPT => Some("ENOPROTOOPT"),
            libc::ENOSPC => Some("ENOSPC"),
            #[cfg(unix)]
            libc::ENOSR => Some("ENOSR"),
            #[cfg(unix)]
            libc::ENOSTR => Some("ENOSTR"),
            libc::ENOSYS => Some("ENOSYS"),
            libc::ENOTCONN => Some("ENOTCONN"),
            libc::ENOTDIR => Some("ENOTDIR"),
            libc::ENOTEMPTY => Some("ENOTEMPTY"),
            libc::ENOTSOCK => Some("ENOTSOCK"),
            libc::ENOTSUP => Some("ENOTSUP"),
            libc::ENOTTY => Some("ENOTTY"),
            libc::ENXIO => Some("ENXIO"),
            libc::EOPNOTSUPP => Some("ENOTSUP"),
            libc::EOVERFLOW => Some("EOVERFLOW"),
            libc::EPERM => Some("EPERM"),
            libc::EPIPE => Some("EPIPE"),
            libc::EPROTO => Some("EPROTO"),
            libc::EPROTONOSUPPORT => Some("EPROTONOSUPPORT"),
            libc::EPROTOTYPE => Some("EPROTOTYPE"),
            libc::ERANGE => Some("ERANGE"),
            libc::EROFS => Some("EROFS"),
            #[cfg(unix)]
            libc::ESHUTDOWN => Some("ESHUTDOWN"),
            #[cfg(unix)]
            libc::ESOCKTNOSUPPORT => Some("ESOCKTNOSUPPORT"),
            libc::ESPIPE => Some("ESPIPE"),
            libc::ESRCH => Some("ESRCH"),
            libc::ESTALE => Some("ESTALE"),
            #[cfg(unix)]
            libc::ETIME => Some("ETIME"),
            libc::ETIMEDOUT => Some("ETIMEDOUT"),
            libc::ETXTBSY => Some("ETXTBSY"),
            libc::EWOULDBLOCK => Some("EAGAIN"),
            libc::EXDEV => Some("EXDEV"),
            _ => None,
        };
        return Some(name.map_or_else(|| format!("ERRNO_{code}"), str::to_string));
    }
    let name = match err.kind() {
        io::ErrorKind::AlreadyExists => "EEXIST",
        io::ErrorKind::BrokenPipe => "EPIPE",
        io::ErrorKind::InvalidInput => "EINVAL",
        io::ErrorKind::IsADirectory => "EISDIR",
        io::ErrorKind::NotADirectory => "ENOTDIR",
        io::ErrorKind::NotFound => "ENOENT",
        io::ErrorKind::PermissionDenied => "EACCES",
        io::ErrorKind::QuotaExceeded => "EDQUOT",
        io::ErrorKind::ReadOnlyFilesystem => "EROFS",
        io::ErrorKind::StorageFull => "ENOSPC",
        _ => return err.raw_os_error().map(|code| format!("ERRNO_{code}")),
    };
    Some(name.to_string())
}

#[cfg(test)]
mod tests {
    use std::io;

    use super::errno_code_of;

    #[cfg(unix)]
    #[test]
    fn each_number_of_this_system_has_its_name() {
        macro_rules! numbers_of {
            ($($name:ident,)*) => { [$((stringify!($name), libc::$name)),*] };
        }
        #[rustfmt::skip]
        let numbers = numbers_of![
            E2BIG, EACCES, EADDRINUSE, EADDRNOTAVAIL, EAFNOSUPPORT, EAGAIN, EALREADY, EBADF,
            EBADMSG, EBUSY, ECANCELED, ECHILD, ECONNABORTED, ECONNREFUSED, ECONNRESET, EDEADLK,
            EDESTADDRREQ, EDOM, EDQUOT, EEXIST, EFAULT, EFBIG, EHOSTDOWN, EHOSTUNREACH, EIDRM,
            EILSEQ, EINPROGRESS, EINTR, EINVAL, EIO, EISCONN, EISDIR, ELOOP, EMFILE, EMLINK,
            EMSGSIZE, EMULTIHOP, ENAMETOOLONG, ENETDOWN, ENETRESET, ENETUNREACH, ENFILE, ENOBUFS,
            ENODATA, ENODEV, ENOENT, ENOEXEC, ENOLCK, ENOLINK, ENOMEM, ENOMSG, ENOPROTOOPT,
            ENOSPC, ENOSR, ENOSTR, ENOSYS, ENOTCONN, ENOTDIR, ENOTEMPTY, ENOTSOCK, ENOTSUP,
            ENOTTY, ENXIO, EOVERFLOW, EPERM, EPIPE, EPROTO, EPROTONOSUPPORT, EPROTOTYPE, ERANGE,
            EROFS, ESHUTDOWN, ESOCKTNOSUPPORT, ESPIPE, ESRCH, ESTALE, ETIME, ETIMEDOUT, ETXTBSY,
            EXDEV,
        ];
        let code_of =
            |number| errno_code_of(&io::Error::from_raw_os_error(number)).expect("it has a number");

        for (name, number) in numbers {
            assert_eq!(code_of(number), name);
        }
        assert_eq!(code_of(libc::EOPNOTSUPP), "ENOTSUP");
        assert_eq!(code_of(libc::EWOULDBLOCK), "EAGAIN");

        // Any other number is given as it is.
        for number in 1..200 {
            if !numbers.iter().any(|&(_, n)| n == number) && number != libc::EOPNOTSUPP {
                assert_eq!(code_of(number), format!("ERRNO_{number}"));
            }
        }
    }

    #[test]
    fn an_error_with_no_number_has_the_code_of_its_kind_or_none() {
        let code_of = |kind| errno_code_of(&io::Error::new(kind, "disk offline"));
        assert_eq!(code_of(io::ErrorKind::NotFound).as_deref(), Some("ENOENT"));
        assert_eq!(code_of(io::ErrorKind::Other), None);
    }
}
