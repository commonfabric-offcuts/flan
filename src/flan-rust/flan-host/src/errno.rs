//! The conversion of paths for the host.

use std::ffi::OsString;

use flan::util::FlanString;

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
    use super::path_to_os;

    #[cfg(unix)]
    #[test]
    fn paths_go_to_the_host_in_utf8() {
        use std::os::unix::ffi::OsStrExt;

        for path in ["a/b.txt", "é/漢😀.txt"] {
            assert_eq!(path_to_os(&path.into()).as_bytes(), path.as_bytes());
        }
    }
}
