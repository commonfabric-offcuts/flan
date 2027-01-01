//! The host's files, limited to a directory, or to several, each within the one
//! before, based on the JS implementation's `LimitedFiles` and `PathWalk`.
//!
//! These take the same paths as without the limits, and reach only what is at or under
//! each of the directories. With a path, they do just what the host does, or else fail
//! with `EACCES`. This is the one place where it is decided whether a path is within a
//! limit.
//!
//! A path has two parts:
//!
//! * The first has to be the directory's own path, by its text, once both are made into
//!   paths from the root. No `..` is taken out of either. Nothing is looked at to decide
//!   that, so a path which doesn't begin so shows nothing. The directory's own path has
//!   to lead to where it did when the limit was made, or else every path is a failure.
//! * The rest is walked from the directory's real path, by [`PathWalk`], which keeps to
//!   it.
//!
//! What is opened is what the walk came to. The host has to agree that the whole path
//! leads to the same thing.

use std::collections::VecDeque;
use std::fs::{File, Metadata, OpenOptions};
use std::io;

use flan::exec::{FileKind, errno_code_of};

/// The error code for a path which is past a limit.
const OUTSIDE: &str = "EACCES";

/// How many links a walk goes by before it takes them to lead around in a circle,
/// which is more than a host does. Where there are fewer than this, but too many for
/// the host, the host's own failure is the one reported.
const MAX_LINKS: usize = 100;

/// A failure to reach what is at a path: the host's error code, which is empty if it
/// gave none.
type Failure = String;

/// Gets the failure of an error of the host's.
fn code_of(error: &io::Error) -> Failure {
    errno_code_of(error).unwrap_or_default()
}

/// The identity of a file, which is the same for two paths just if they are of one
/// file, or `None` where the host has none.
type Identity = Option<(u64, u64)>;

/// How a file is opened by its real path.
#[derive(Clone, Copy)]
enum Access {
    /// To read.
    Read,
    /// To write at its end.
    Append,
    /// To write, once it is emptied.
    Replace,
}

/// A limit to a directory. Neither its real path nor its identity is enough by itself.
/// Another directory may be put at the real path, and the directory may be moved
/// elsewhere.
#[derive(Clone)]
struct Limit {
    /// The names in the directory's own path from the root, as it was given, without any
    /// `.`.
    names: Vec<String>,
    /// The directory's real path when the limit was made.
    real_path: String,
    /// The directory's identity then.
    identity: Identity,
    /// Whether a link in the directory may lead out of it.
    follow_links: bool,
}

impl Limit {
    /// Returns whether a path leads to the directory: to the same place, and to the same
    /// directory there.
    fn is_at(&self, path: &str) -> bool {
        real_path_of(path).is_ok_and(|real| real == self.real_path)
            && std::fs::metadata(path).is_ok_and(|about| identity_of(&about) == self.identity)
    }

    /// Returns whether a real path is one which the limit lets be reached. If links may
    /// lead out of it, then any may be.
    fn allows(&self, real_path: &str) -> bool {
        self.follow_links || is_within(&self.real_path, real_path)
    }
}

/// The limits of some files, at least one. The names of each begin with those of the one
/// before.
#[derive(Clone)]
pub(crate) struct LimitedFiles {
    limits: Vec<Limit>,
}

impl LimitedFiles {
    /// Makes files which are limited to the directory at a path, over all of the host's.
    /// With `follow_links`, a link in the directory may lead out of it.
    pub(crate) fn new(path: &str, follow_links: bool) -> Result<Self, Failure> {
        check_text(path)?;
        let real = || -> io::Result<(String, Metadata)> {
            // This gives the host's own failure for the path as it is given.
            std::fs::metadata(path)?;
            let real_path = real_path_of(path)?;
            let about = std::fs::symlink_metadata(&real_path)?;
            Ok((real_path, about))
        };
        let (real_path, about) = real().map_err(|e| code_of(&e))?;
        if !about.is_dir() {
            return Err("ENOTDIR".to_string());
        }
        Ok(Self {
            limits: vec![Limit {
                names: plain(names_from_root_of(path)?),
                real_path,
                identity: identity_of(&about),
                follow_links,
            }],
        })
    }

    /// Makes files which are limited to the directory at a path, besides these ones'
    /// limits.
    pub(crate) fn sub_directory(&self, path: &str, follow_links: bool) -> Result<Self, Failure> {
        let walk = self.find_or_fail(path)?;
        if walk.kind != FileKind::Directory {
            return Err("ENOTDIR".to_string());
        }
        let mut result = self.clone();
        result.limits.push(Limit {
            names: plain(names_from_root_of(path)?),
            real_path: walk.at,
            identity: walk.identity,
            follow_links,
        });
        Ok(result)
    }

    /// Tells what is at a path.
    pub(crate) fn kind_of(&self, path: &str) -> Result<Option<FileKind>, Failure> {
        match self.find_or_fail(path) {
            Ok(walk) => Ok(Some(walk.kind)),
            Err(code) if is_nothing(&code) => Ok(None),
            Err(code) => Err(code),
        }
    }

    /// Opens a file to read.
    pub(crate) fn open_read(&self, path: &str) -> Result<File, Failure> {
        let walk = self.find_or_fail(path)?;
        self.open_real(&walk.at, Access::Read)
    }

    /// Opens a file to write. If there is nothing there, the opening makes the file, or
    /// tells why it can't.
    pub(crate) fn open_write(&self, path: &str, append: bool) -> Result<File, Failure> {
        check_text(path)?;
        let (code, walk) = self.find(path)?;
        match code {
            None if walk.kind == FileKind::Directory => return Err("EISDIR".to_string()),
            Some(code) if !walk.is_at_last_name || !is_nothing(&code) => return Err(code),
            _ => {}
        }
        let access = if append {
            Access::Append
        } else {
            Access::Replace
        };
        self.open_real(&walk.output_path(), access)
    }

    /// Opens a file by its real path, and checks it, in case anything on the way was
    /// changed after the path was found. It is only emptied after the check.
    fn open_real(&self, path: &str, access: Access) -> Result<File, Failure> {
        let open = || -> io::Result<Option<File>> {
            let mut options = OpenOptions::new();
            match access {
                Access::Read => options.read(true),
                Access::Append => options.append(true).create(true),
                Access::Replace => options.write(true).create(true).truncate(false),
            };
            let is_allowed = |real: &str| {
                self.limits
                    .iter()
                    .all(|limit| limit.allows(real) && limit.is_at(&limit.real_path))
            };
            let file = open_without_links(path, &mut options, is_allowed)?;
            // Only an ordinary file can be truncated.
            if let Some(file) = &file
                && matches!(access, Access::Replace)
                && file.metadata()?.is_file()
            {
                file.set_len(0)?;
            }
            Ok(file)
        };
        open()
            .map_err(|e| code_of(&e))?
            .ok_or_else(|| OUTSIDE.to_string())
    }

    /// Finds what is at a path where there has to be something.
    fn find_or_fail(&self, path: &str) -> Result<PathWalk<'_>, Failure> {
        check_text(path)?;
        match self.find(path)? {
            (None, walk) => Ok(walk),
            (Some(code), _) => Err(code),
        }
    }

    /// Finds what is at a path, by a walk of it, and checks that against what the host
    /// makes of the path. This gives the host's error code, if any, and the walk.
    fn find(&self, path: &str) -> Result<(Option<Failure>, PathWalk<'_>), Failure> {
        let first = &self.limits[0];
        let steps = self.steps_of(path)?;
        let own_path = format!("/{}", first.names.join("/"));
        if !first.is_at(&own_path) {
            return Err(OUTSIDE.to_string());
        }
        let walk = PathWalk::new(first, steps, path.ends_with('/'))?;

        // The walk either kept to the limits all the way, or stopped where the host has to
        // stop too. So to ask the host about the whole path shows nothing of what is past a
        // limit.
        let of_host = std::fs::metadata(path)
            .map(|about| identity_of(&about))
            .map_err(|e| code_of(&e));
        if is_agreed(walk.code.as_deref(), walk.identity, &of_host) {
            Ok((of_host.err(), walk))
        } else {
            Err(OUTSIDE.to_string())
        }
    }

    /// Gets the steps by which to walk a path from the first limit's directory. Each
    /// other limit begins after the last name of its directory's own path. It is a
    /// failure if the path doesn't begin with the names of every limit.
    fn steps_of(&self, path: &str) -> Result<VecDeque<Step<'_>>, Failure> {
        let names = names_from_root_of(path)?;
        let plain_names = plain(names.clone());
        if !self
            .limits
            .iter()
            .all(|limit| plain_names.starts_with(&limit.names))
        {
            return Err(OUTSIDE.to_string());
        }

        let first_len = self.limits[0].names.len();
        let mut others = self.limits[1..].iter().peekable();
        let mut steps = VecDeque::new();
        let mut count = 0;
        for name in names {
            if count >= first_len {
                while let Some(limit) = others.next_if(|limit| limit.names.len() == count) {
                    steps.push_back(Step::Limit(limit));
                }
            }
            let is_beneath = count >= first_len;
            count += usize::from(name != ".");
            if is_beneath {
                steps.push_back(Step::Name {
                    name,
                    is_in_link: false,
                });
            }
        }
        steps.extend(others.map(Step::Limit));
        Ok(steps)
    }
}

/// A step of a walk.
enum Step<'a> {
    /// A limit begins, where the walk has come to its directory.
    Limit(&'a Limit),
    /// The walk goes by a name.
    Name {
        name: String,
        /// Whether it is in what a link leads to, and not in the path itself.
        is_in_link: bool,
    },
}

/// What there is of a name in a directory, with a link not followed.
enum Entry {
    /// A link, with what it leads to, as written.
    Link(String),
    /// Anything else, with its real path, as the host itself would write it.
    Other(FileKind, String, Identity),
    /// Something of which the host can't tell for sure what it leads to, or what its real
    /// path is.
    Unknown,
}

/// The walk of a path, a name at a time, as the host itself resolves one, which keeps to
/// some limits. It begins at the directory of the first limit. It fails with [`OUTSIDE`]
/// before it asks the host about anything which a limit doesn't let it reach, so it
/// can't show whether that is there.
///
/// Each step has to be at a limit's directory or under it, as the flag `RESOLVE_BENEATH`
/// of Linux's `openat2()` has it. So a `..` can't go above the directory, even if the
/// path then comes back, and nor can a link. A link which leads to a path from the root
/// goes above it, wherever that path leads.
///
/// If the walk can't go on, it has a `code` only if the host, given the whole path, would
/// have to stop at the same name. Otherwise, the host might go on to what is past a limit,
/// and the walk fails with [`OUTSIDE`] too. So whoever has a walk can ask the host about
/// the whole path.
///
/// If a limit is one with links followed, a link may lead out of its directory, and so
/// may a further link there. A `..` in the path itself still can't go above the
/// directory, or go up from anywhere outside it. So whoever makes the links chooses what
/// can be reached by them, and a program, which chooses the path and has no way to make
/// a link, can't go anywhere else.
struct PathWalk<'a> {
    /// The limits which have begun.
    limits: Vec<&'a Limit>,
    /// The steps still to take.
    steps: VecDeque<Step<'a>>,
    /// Whether only a directory can be at the path.
    is_directory: bool,
    /// The real path which the walk has come to.
    at: String,
    /// What is there.
    kind: FileKind,
    identity: Identity,
    link_count: usize,
    /// The host's error code for the failure which stopped the walk.
    code: Option<Failure>,
    /// Whether the walk's failure, if any, is at the path's last name, so that there could
    /// be a file of that name.
    is_at_last_name: bool,
}

impl<'a> PathWalk<'a> {
    /// Walks a path from the directory of the first limit, which is there. `is_directory`
    /// tells whether the path has a `/` at its end, so that only a directory can be at it.
    fn new(
        limit: &'a Limit,
        steps: VecDeque<Step<'a>>,
        is_directory: bool,
    ) -> Result<Self, Failure> {
        let mut walk = Self {
            limits: vec![limit],
            steps,
            is_directory,
            at: limit.real_path.clone(),
            kind: FileKind::Directory,
            identity: limit.identity,
            link_count: 0,
            code: None,
            is_at_last_name: true,
        };

        while walk.code.is_none()
            && let Some(step) = walk.steps.pop_front()
        {
            match step {
                Step::Limit(limit)
                    if limit.real_path == walk.at && limit.identity == walk.identity =>
                {
                    walk.limits.push(limit);
                }
                Step::Limit(_) => return Err(OUTSIDE.to_string()),
                Step::Name { name, is_in_link } => walk.go_by(&name, is_in_link)?,
            }
        }
        if walk.steps.iter().any(|step| matches!(step, Step::Limit(_))) {
            // The walk didn't come to that limit's directory.
            return Err(OUTSIDE.to_string());
        } else if walk.code.is_none() && walk.is_directory && walk.kind != FileKind::Directory {
            walk.code = Some("ENOTDIR".to_string());
        }
        Ok(walk)
    }

    /// Gets the path to open to write, with no links in it: that of what is there or, if
    /// nothing is, that which a new file will have.
    fn output_path(&self) -> String {
        if self.is_directory {
            join(&self.at, "")
        } else {
            self.at.clone()
        }
    }

    /// Goes by one name.
    fn go_by(&mut self, name: &str, is_in_link: bool) -> Result<(), Failure> {
        if name == ".." && !self.may_go_up(is_in_link) {
            return Err(OUTSIDE.to_string());
        }
        match entry_at(&self.at, name) {
            Err(e) => self.stop(code_of(&e), name),
            Ok(Entry::Link(target)) => self.go_by_link(&target),
            Ok(Entry::Other(kind, path, identity))
                if self.limits.iter().all(|limit| limit.allows(&path)) =>
            {
                self.kind = kind;
                self.at = path;
                self.identity = identity;
                Ok(())
            }
            // The host can't tell what it is, or it was moved after the walk came to the
            // directory which it was in.
            Ok(Entry::Other(..) | Entry::Unknown) => Err(OUTSIDE.to_string()),
        }
    }

    /// Stops the walk at a name, for a failure of the host's. It is a failure with
    /// [`OUTSIDE`] if the host needn't stop there too, when it is given the whole path.
    fn stop(&mut self, code: Failure, name: &str) -> Result<(), Failure> {
        let stops_host = match code.as_str() {
            "EACCES" | "ENOENT" | "ENOTDIR" => true,
            "ENAMETOOLONG" => is_name_too_long(&self.at, name),
            _ => false,
        };
        if !stops_host {
            return Err(OUTSIDE.to_string());
        }
        self.code = Some(code);
        if self.steps.is_empty() && name != "." && name != ".." {
            self.at = join(&self.at, name);
        } else {
            self.is_at_last_name = false;
        }
        Ok(())
    }

    /// Goes by a link, by putting the steps of what it leads to before those still to be
    /// taken.
    fn go_by_link(&mut self, target: &str) -> Result<(), Failure> {
        if target.starts_with('/') {
            if !self.limits.iter().all(|limit| limit.follow_links) {
                return Err(OUTSIDE.to_string());
            }
            self.at = "/".to_string();
        }
        self.link_count += 1;
        if self.link_count > MAX_LINKS {
            self.code = Some("ELOOP".to_string());
            self.is_at_last_name = false;
            return Ok(());
        }
        self.is_directory |= self.steps.is_empty() && target.ends_with('/');
        // The `.` is for a link to the root, which has no names.
        for name in std::iter::once(".").chain(names_of(target)).rev() {
            self.steps.push_front(Step::Name {
                name: name.to_string(),
                is_in_link: true,
            });
        }
        Ok(())
    }

    /// Returns whether every limit lets the walk go by a `..` from where it is.
    fn may_go_up(&self, is_in_link: bool) -> bool {
        self.limits.iter().all(|limit| {
            (self.at != limit.real_path && is_within(&limit.real_path, &self.at))
                || (limit.follow_links && is_in_link)
        })
    }
}

/// Checks that a file could have a path, by its text.
fn check_text(path: &str) -> Result<(), Failure> {
    if path.is_empty() {
        Err("ENOENT".to_string())
    } else if path.contains('\0') {
        Err("EINVAL".to_string())
    } else {
        Ok(())
    }
}

/// Returns whether a path is at or under a directory, by their texts. Neither has a `.`,
/// a `..`, or an empty name in it.
fn is_within(directory: &str, path: &str) -> bool {
    path == directory || path.starts_with(&join(directory, ""))
}

/// Returns whether an error code is of there being nothing at a path.
fn is_nothing(code: &str) -> bool {
    matches!(code, "ENOENT" | "ENOTDIR")
}

/// Gets the path of a name in a directory.
fn join(directory: &str, name: &str) -> String {
    if directory == "/" {
        format!("/{name}")
    } else {
        format!("{directory}/{name}")
    }
}

/// Gets the names which a path has in it, leaving out each empty one.
fn names_of(path: &str) -> impl DoubleEndedIterator<Item = &str> {
    path.split('/').filter(|name| !name.is_empty())
}

/// Gets the names in a path once it is made into one from the root, by the current
/// directory. It is a failure if there is no current directory.
fn names_from_root_of(path: &str) -> Result<Vec<String>, Failure> {
    let from = if path.starts_with('/') {
        String::new()
    } else {
        real_path_of(".").map_err(|_| OUTSIDE.to_string())?
    };
    Ok(names_of(&from)
        .chain(names_of(path))
        .map(str::to_string)
        .collect())
}

/// Leaves each `.` out of some names.
fn plain(names: Vec<String>) -> Vec<String> {
    names.into_iter().filter(|name| name != ".").collect()
}

/// Returns whether what the host makes of a path, its identity or an error code, agrees with
/// a walk of it. The host may still go by fewer links than the walk, or take only a shorter
/// path. If it makes anything else of the path, then something was changed meanwhile, or the
/// walk isn't as the host's own.
fn is_agreed(
    walk_code: Option<&str>,
    walk_identity: Identity,
    of_host: &Result<Identity, Failure>,
) -> bool {
    match of_host {
        Ok(identity) => walk_code.is_none() && *identity == walk_identity,
        Err(code) => walk_code == Some(code) || matches!(code.as_str(), "ELOOP" | "ENAMETOOLONG"),
    }
}

/// Returns whether the host's failure with `ENAMETOOLONG` for a name in a directory is for the
/// name itself, and not for the real path which the walk made with it. The path given may well
/// be shorter than that.
fn is_name_too_long(directory: &str, name: &str) -> bool {
    let padding = "/".repeat(name.len() + 1);
    let is_taken = |path: &str| std::fs::symlink_metadata(path).is_ok();
    // The first is a path of the directory itself which is as long as the one with the name in
    // it. The second is a path of the root which is just as long as the name, so that if it is
    // too long, any path with the name is.
    is_taken(&format!("{directory}{padding}")) || !is_taken(&padding)
}

/// Gets what there is of a name in the directory at a real path. This fails only if the host
/// finds nothing, or can't tell. macOS gives the wrong real path for some things which have
/// several names by hard links.
fn entry_at(directory: &str, name: &str) -> io::Result<Entry> {
    let path = join(directory, name);
    let about = std::fs::symlink_metadata(&path)?;
    if about.is_symlink() {
        let target = std::fs::read_link(&path).and_then(text_of);
        return Ok(target.map_or(Entry::Unknown, Entry::Link));
    }
    let identity = identity_of(&about);
    let is_same =
        |real: &String| std::fs::metadata(real).is_ok_and(|about| identity_of(&about) == identity);
    Ok(real_path_of(&path)
        .ok()
        .filter(is_same)
        .map_or(Entry::Unknown, |real| {
            Entry::Other(kind_of_metadata(&about), real, identity)
        }))
}

/// Finds out what is at a path, with links followed, or that there is nothing.
pub(crate) fn kind_at(path: impl AsRef<std::path::Path>) -> io::Result<Option<FileKind>> {
    match std::fs::metadata(path) {
        Ok(about) => Ok(Some(kind_of_metadata(&about))),
        // There's nothing of the name, or a part of the path before the last isn't a
        // directory.
        Err(e)
            if matches!(
                e.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
            ) =>
        {
            Ok(None)
        }
        Err(e) => Err(e),
    }
}

fn kind_of_metadata(about: &Metadata) -> FileKind {
    if about.is_dir() {
        FileKind::Directory
    } else if about.is_file() {
        FileKind::File
    } else {
        FileKind::Other
    }
}

#[cfg(unix)]
fn identity_of(about: &Metadata) -> Identity {
    use std::os::unix::fs::MetadataExt;
    Some((about.dev(), about.ino()))
}

#[cfg(not(unix))]
fn identity_of(_about: &Metadata) -> Identity {
    None
}

/// Gets the real path of what is at a path, as the host has it: with the case and the form of each name which
/// the file system has for it.
#[cfg(unix)]
fn real_path_of(path: &str) -> io::Result<String> {
    text_of(std::fs::canonicalize(path)?)
}

/// Gets a real path. This host has no way to ask for one, and has one name for each file.
#[cfg(not(unix))]
fn real_path_of(path: &str) -> io::Result<String> {
    let path = if path.starts_with('/') {
        path.to_string()
    } else {
        join(&text_of(std::env::current_dir()?)?, path)
    };
    let mut kept = Vec::new();
    for name in names_of(&path) {
        match name {
            "." => {}
            ".." => {
                kept.pop();
            }
            _ => kept.push(name),
        }
    }
    Ok(format!("/{}", kept.join("/")))
}

/// Gets the text of a path which the host gave. It is a failure, `EILSEQ`, if that isn't
/// UTF-8, as a program has no way to write such a path.
fn text_of(path: std::path::PathBuf) -> io::Result<String> {
    path.into_os_string().into_string().map_err(|_| {
        #[cfg(unix)]
        let error = io::Error::from_raw_os_error(libc::EILSEQ);
        #[cfg(not(unix))]
        let error = io::Error::other("EILSEQ");
        error
    })
}

/// Opens a file by its real path, following no link. It is `None` if the file's real path
/// isn't allowed, or if what was opened isn't what is at the path. In that order, a directory
/// which was swapped for another, and then put back, is found by one of the two.
///
/// Something else may move directories, or put links in their places, between the finding of
/// a real path and the opening of it. Where the host has `/proc/self/fd`, as Linux does, the
/// opening is in two steps, by way of a descriptor of the directory which the file is in.
/// What that is open on can't change, and the host tells where it is before the file in it
/// is opened. So nothing is opened or made in any other directory. On macOS, the opening
/// follows no link in any part of the path, and what was opened is then compared with what
/// is at the path.
fn open_without_links(
    path: &str,
    options: &mut OpenOptions,
    is_allowed: impl Fn(&str) -> bool,
) -> io::Result<Option<File>> {
    #[cfg(target_os = "linux")]
    if path != "/" && std::path::Path::new(DESCRIPTORS).exists() {
        return open_by_directory(path, options, is_allowed);
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        #[cfg(target_os = "macos")]
        let flag = libc::O_NOFOLLOW_ANY;
        #[cfg(not(target_os = "macos"))]
        let flag = libc::O_NOFOLLOW;
        options.custom_flags(flag);
    }
    let file = options.open(path)?;
    let real = real_path_of(path)?;
    let is_same = is_allowed(&real)
        && identity_of(&std::fs::metadata(&real)?) == identity_of(&file.metadata()?);
    Ok(is_same.then_some(file))
}

/// The directory by which the host gives access to what a process has open, by the
/// descriptor.
#[cfg(target_os = "linux")]
const DESCRIPTORS: &str = "/proc/self/fd";

/// Opens a file by a descriptor of the directory which it is in, or gives `None` if that isn't
/// at the path which it should be, or if the file's path isn't allowed. The path is the file's
/// real one, other than the root's.
#[cfg(target_os = "linux")]
fn open_by_directory(
    path: &str,
    options: &mut OpenOptions,
    is_allowed: impl Fn(&str) -> bool,
) -> io::Result<Option<File>> {
    use std::os::fd::AsRawFd;
    use std::os::unix::fs::OpenOptionsExt;

    let at = path.trim_end_matches('/').rfind('/').unwrap_or(0);
    let directory = if at == 0 { "/" } else { &path[..at] };
    let opened = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_PATH | libc::O_DIRECTORY | libc::O_NOFOLLOW)
        .open(directory)?;
    let by_descriptor = format!("{DESCRIPTORS}/{}", opened.as_raw_fd());
    let is_still_there = || {
        std::fs::read_link(&by_descriptor)
            .and_then(text_of)
            .is_ok_and(|real| real == directory)
    };
    if !is_still_there() {
        return Ok(None);
    }
    let file = options
        .custom_flags(libc::O_NOFOLLOW)
        .open(format!("{by_descriptor}/{}", &path[at + 1..]))?;
    Ok((is_allowed(path) && is_still_there()).then_some(file))
}

#[cfg(all(test, unix))]
mod tests {
    use std::fs;
    use std::os::unix::fs::symlink;
    use std::path::PathBuf;

    use super::{
        Access, Entry, File, FileKind, LimitedFiles, OpenOptions, PathWalk, entry_at, is_agreed,
        open_without_links,
    };

    /// A tree of files for one test, which is removed at its end: `in`, to limit files
    /// to, and `out` beside it.
    struct Tree(PathBuf);

    impl Tree {
        fn new(name: &str) -> Self {
            let name = format!("flan-limited-{}-{name}", std::process::id());
            let base = fs::canonicalize(std::env::temp_dir()).unwrap().join(name);
            fs::create_dir_all(base.join("in/deep")).unwrap();
            fs::create_dir_all(base.join("out/bin")).unwrap();
            fs::write(base.join("in/file"), "inside").unwrap();
            fs::write(base.join("out/file"), "outside").unwrap();
            symlink("deep/../file", base.join("in/link")).unwrap();
            symlink("../out/file", base.join("in/toOut")).unwrap();
            symlink("../out/bin/tool", base.join("in/toTool")).unwrap();
            symlink("../file", base.join("out/bin/tool")).unwrap();
            symlink("in", base.join("toIn")).unwrap();
            Self(base)
        }

        fn path(&self, name: &str) -> String {
            self.0.join(name).to_str().unwrap().to_string()
        }

        fn text(&self, name: &str) -> String {
            fs::read_to_string(self.0.join(name)).unwrap()
        }
    }

    impl Drop for Tree {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    fn code_of(result: Result<File, String>) -> String {
        result.expect_err("a failure")
    }

    #[test]
    fn reaches_only_what_is_in_the_directory() {
        let tree = Tree::new("reaches");
        let files = LimitedFiles::new(&tree.path("in"), false).unwrap();
        let kind_of = |name| files.kind_of(&tree.path(name));

        assert_eq!(kind_of("in/link"), Ok(Some(FileKind::File)));
        assert_eq!(kind_of("in/deep"), Ok(Some(FileKind::Directory)));
        assert_eq!(kind_of("in/nothing"), Ok(None));
        assert_eq!(files.kind_of(""), Ok(None));
        for name in [
            "in/toOut",
            "in/toTool",
            "in/../in/file",
            "toIn/file",
            "out/file",
            "out/nothing",
            "out/../in/file",
        ] {
            assert_eq!(kind_of(name), Err("EACCES".to_string()), "{name}");
        }
    }

    #[test]
    fn follows_the_links_there_but_no_way_up_from_them() {
        let tree = Tree::new("follows");
        let files = LimitedFiles::new(&tree.path("in"), true).unwrap();
        let kind_of = |name| files.kind_of(&tree.path(name));

        assert_eq!(kind_of("in/toOut"), Ok(Some(FileKind::File)));
        assert_eq!(kind_of("in/toTool"), Ok(Some(FileKind::File)));
        for name in ["in/toOut/..", "in/..", "out/file"] {
            assert_eq!(kind_of(name), Err("EACCES".to_string()), "{name}");
        }
    }

    #[test]
    fn writes_and_makes_files_only_in_the_directory() {
        let tree = Tree::new("writes");
        let files = LimitedFiles::new(&tree.path("in"), false).unwrap();
        let write = |name: &str, append| files.open_write(&tree.path(name), append);

        drop(write("in/link", true).unwrap());
        assert_eq!(tree.text("in/file"), "inside");
        drop(write("in/link", false).unwrap());
        assert_eq!(tree.text("in/file"), "");
        drop(write("in/new", false).unwrap());
        assert_eq!(tree.text("in/new"), "");

        assert_eq!(code_of(write("in/toOut", false)), "EACCES");
        assert_eq!(code_of(write("new", false)), "EACCES");
        assert_eq!(code_of(write("in/file/..", false)), "ENOTDIR");
        assert_eq!(code_of(write("in/deep", false)), "EISDIR");
        assert!(write("in/other/", false).is_err());
        assert!(!tree.0.join("in/other").exists());
        assert_eq!(tree.text("out/file"), "outside");
        assert!(!tree.0.join("new").exists());
    }

    #[test]
    fn opens_nothing_which_was_changed_after_it_was_found() {
        let tree = Tree::new("changed");
        let files = LimitedFiles::new(&tree.path("in"), false).unwrap();
        let open = |name| files.open_real(&tree.path(name), Access::Replace);

        assert_eq!(code_of(open("in/link")), "ELOOP");
        // Something outside, by a path with no link in it.
        assert_eq!(code_of(open("out/file")), "EACCES");
        // By a link in place of a directory.
        fs::create_dir(tree.0.join("in/deep/inner")).unwrap();
        symlink("deep", tree.0.join("in/toDeep")).unwrap();
        for name in ["in/toDeep/new", "in/toDeep/inner/new"] {
            assert!(open(name).is_err(), "{name}");
            assert!(!tree.0.join(name).exists(), "{name}");
        }
        assert_eq!(tree.text("out/file"), "outside");
        assert_eq!(tree.text("in/file"), "inside");
    }

    #[test]
    fn refuses_all_once_another_directory_is_there() {
        for follow_links in [false, true] {
            let tree = Tree::new(&format!("another-{follow_links}"));
            let deep = tree.path("in/deep");
            fs::write(tree.0.join("in/deep/file"), "deep").unwrap();
            let one = LimitedFiles::new(&tree.path("in"), follow_links).unwrap();
            let two = one.sub_directory(&deep, follow_links).unwrap();
            let refused = Err("EACCES".to_string());
            let file = tree.path("in/deep/file");

            fs::rename(&deep, tree.0.join("in/was")).unwrap();
            fs::create_dir(&deep).unwrap();
            fs::write(&file, "another").unwrap();
            assert_eq!(two.kind_of(&file), refused);
            assert_eq!(two.kind_of(&deep), refused);
            assert_eq!(code_of(two.open_write(&file, false)), "EACCES");
            // It's still in the wider limit.
            assert_eq!(one.kind_of(&file), Ok(Some(FileKind::File)));

            fs::rename(tree.0.join("in"), tree.0.join("was")).unwrap();
            fs::create_dir_all(&deep).unwrap();
            fs::write(&file, "another").unwrap();
            assert_eq!(one.kind_of(&file), refused);
            assert_eq!(code_of(one.open_write(&file, false)), "EACCES");
            assert_eq!(code_of(one.open_real(&file, Access::Replace)), "EACCES");
            assert_eq!(tree.text("in/deep/file"), "another");
        }
    }

    #[test]
    fn has_each_limit_be_by_the_text_of_its_own_path() {
        let tree = Tree::new("text");
        symlink("deep", tree.0.join("in/toDeep")).unwrap();
        fs::write(tree.0.join("in/deep/file"), "deep").unwrap();
        let files = LimitedFiles::new(&tree.path("in"), false)
            .and_then(|files| files.sub_directory(&tree.path("in/deep"), false))
            .unwrap();

        assert_eq!(
            files.kind_of(&tree.path("in/deep/file")),
            Ok(Some(FileKind::File))
        );
        assert_eq!(
            files.kind_of(&tree.path("in/toDeep/file")),
            Err("EACCES".to_string())
        );
    }

    #[test]
    fn empties_a_file_only_to_replace_it() {
        let tree = Tree::new("empties");
        let files = LimitedFiles::new(&tree.path("in"), false).unwrap();
        let file = tree.path("in/file");

        for access in [Access::Read, Access::Append] {
            files.open_real(&file, access).unwrap();
            assert_eq!(tree.text("in/file"), "inside");
        }
        files.open_real(&file, Access::Replace).unwrap();
        assert_eq!(tree.text("in/file"), "");
    }

    #[test]
    fn compares_the_walk_with_what_the_host_makes_of_the_path() {
        let (one, two) = (Some((1, 2)), Some((1, 3)));
        let failed = |code: &str| Err(code.to_string());

        assert!(is_agreed(None, one, &Ok(one)));
        assert!(!is_agreed(None, one, &Ok(two)));
        assert!(!is_agreed(Some("ENOENT"), one, &Ok(one)));
        assert!(is_agreed(Some("ENOENT"), one, &failed("ENOENT")));
        for code in ["ENOENT", "ENOTDIR", "EACCES", "EIO"] {
            assert!(!is_agreed(None, one, &failed(code)), "{code}");
        }
        for code in ["ENOTDIR", "EACCES", "EIO"] {
            assert!(!is_agreed(Some("ENOENT"), one, &failed(code)), "{code}");
        }
        for code in ["ELOOP", "ENAMETOOLONG"] {
            assert!(is_agreed(None, one, &failed(code)), "{code}");
            assert!(is_agreed(Some("ENOENT"), one, &failed(code)), "{code}");
        }
    }

    #[test]
    fn leaves_to_the_host_how_many_links_are_too_many() {
        let tree = Tree::new("links");
        symlink("file", tree.0.join("in/n0")).unwrap();
        for n in 1..60 {
            symlink(format!("n{}", n - 1), tree.0.join(format!("in/n{n}"))).unwrap();
        }
        let files = LimitedFiles::new(&tree.path("in"), false).unwrap();

        assert_eq!(files.kind_of(&tree.path("in/n9")), Ok(Some(FileKind::File)));
        assert_eq!(
            files.kind_of(&tree.path("in/n59")),
            Err("ELOOP".to_string())
        );
    }

    /// A real path which is longer than a host takes, and which a short path with links
    /// leads to. The walk can't go there, and the host can. So the host mustn't be asked
    /// about what comes after that in the path, which may be outside.
    #[test]
    fn shows_nothing_outside_by_a_real_path_which_is_too_long() {
        const EACH: usize = 200;
        const DEPTH: usize = 24;
        const LINK_DEPTH: usize = 4;
        let tree = Tree::new("long");
        let name = "d".repeat(EACH);

        // From the inside out, as no path is too long that way.
        let (part, whole) = (tree.0.join("part"), tree.0.join("whole"));
        fs::create_dir(&part).unwrap();
        for depth in (0..DEPTH).rev() {
            if depth % LINK_DEPTH == 0 {
                let target = [name.as_str(); LINK_DEPTH].join("/");
                fs::create_dir(&whole).unwrap();
                symlink(target, whole.join("s")).unwrap();
            } else {
                fs::create_dir(&whole).unwrap();
            }
            fs::rename(&part, whole.join(&name)).unwrap();
            fs::rename(&whole, &part).unwrap();
        }
        fs::rename(&part, tree.0.join("in/long")).unwrap();

        let files = LimitedFiles::new(&tree.path("in"), true).unwrap();
        let links = ["s"; DEPTH / LINK_DEPTH].join("/");
        let deep = format!("in/long/{links}");
        let up = [".."; DEPTH + 2].join("/");
        assert!(tree.0.join(&deep).exists(), "the host goes there");
        assert!(tree.0.join(format!("{deep}/{up}/out/file")).exists());

        for rest in ["", "/new", "/../..", "/new/../../new"] {
            let path = tree.path(&format!("{deep}{rest}"));
            assert_eq!(files.kind_of(&path), Err("EACCES".to_string()), "{rest}");
        }
        // The host's `ELOOP` for the last of these would show that it is there.
        symlink("round", tree.0.join("out/round")).unwrap();
        for rest in [
            "out/file",
            "out/nothing",
            "out/file/more",
            "in/file",
            "out/round",
        ] {
            let path = tree.path(&format!("{deep}/{up}/{rest}"));
            assert_eq!(files.kind_of(&path), Err("EACCES".to_string()), "{rest}");
        }
    }

    #[test]
    fn tells_a_name_which_is_too_long_from_a_path_which_is() {
        let tree = Tree::new("name");
        let files = LimitedFiles::new(&tree.path("in"), false).unwrap();
        let name = "x".repeat(300);
        let longer = "x".repeat(9000);

        for (path, code) in [
            (format!("in/{longer}"), "ENAMETOOLONG"),
            (format!("out/{longer}"), "EACCES"),
            (format!("in/{name}"), "ENAMETOOLONG"),
            (format!("in/{name}/more"), "ENAMETOOLONG"),
            (format!("in/link/{name}"), "ENOTDIR"),
            (format!("out/{name}"), "EACCES"),
        ] {
            let failure = files.open_read(&tree.path(&path)).err();
            assert_eq!(failure, Some(code.to_string()));
        }
    }

    #[test]
    fn cannot_tell_of_a_link_to_a_path_which_is_not_utf_8() {
        use std::ffi::OsStr;
        use std::os::unix::ffi::OsStrExt;

        let tree = Tree::new("bytes");
        symlink(OsStr::from_bytes(b"a\xff"), tree.0.join("in/bytes")).unwrap();
        // Some file systems have no such name.
        let _ = fs::create_dir(tree.0.join("in").join(OsStr::from_bytes(b"a\xff")));
        assert!(matches!(
            entry_at(&tree.path("in"), "bytes"),
            Ok(Entry::Unknown)
        ));

        for follow_links in [false, true] {
            let files = LimitedFiles::new(&tree.path("in"), follow_links).unwrap();
            for rest in ["", "/..", "/../../out/file", "/../../out/nothing"] {
                let path = tree.path(&format!("in/bytes{rest}"));
                assert_eq!(files.kind_of(&path), Err("EACCES".to_string()), "{rest}");
            }
        }
    }

    #[test]
    fn refuses_all_once_its_own_path_leads_elsewhere() {
        let tree = Tree::new("elsewhere");
        let files = LimitedFiles::new(&tree.path("toIn"), true).unwrap();
        let kind = || files.kind_of(&tree.path("toIn/file"));

        assert_eq!(kind(), Ok(Some(FileKind::File)));
        fs::remove_file(tree.0.join("toIn")).unwrap();
        assert_eq!(kind(), Err("EACCES".to_string()));
        symlink("out", tree.0.join("toIn")).unwrap();
        assert_eq!(kind(), Err("EACCES".to_string()));

        // The same directory, in another place.
        fs::rename(tree.0.join("in"), tree.0.join("moved")).unwrap();
        fs::remove_file(tree.0.join("toIn")).unwrap();
        symlink("moved", tree.0.join("toIn")).unwrap();
        assert_eq!(kind(), Err("EACCES".to_string()));
        fs::create_dir(tree.0.join("in")).unwrap();
        let written = files.open_write(&tree.path("toIn/new"), false);
        assert_eq!(code_of(written), "EACCES");
        assert!(!tree.0.join("in/new").exists());
    }

    #[test]
    fn finds_that_a_directory_was_swapped_just_as_a_file_was_opened() {
        let tree = Tree::new("swapped");
        let path = tree.path("in/file");
        let swap = |_: &str| {
            fs::rename(tree.0.join("in"), tree.0.join("was")).unwrap();
            fs::create_dir(tree.0.join("in")).unwrap();
            fs::write(tree.0.join("in/file"), "another").unwrap();
            true
        };

        let opened = open_without_links(&path, OpenOptions::new().read(true), swap).unwrap();
        assert!(opened.is_none());
    }

    #[test]
    fn stops_with_a_code_only_where_the_host_has_to_stop_too() {
        let tree = Tree::new("stops");
        let files = LimitedFiles::new(&tree.path("in"), false).unwrap();
        for (code, stops_host) in [
            ("EACCES", true),
            ("ENOENT", true),
            ("ENOTDIR", true),
            ("EIO", false),
            ("ELOOP", false),
        ] {
            let mut walk = PathWalk::new(&files.limits[0], [].into(), false).unwrap();
            let outcome = walk.stop(code.to_string(), "file");
            let expected = stops_host.then_some(code.to_string());

            assert_eq!(walk.code, expected, "{code}");
            assert_eq!(
                outcome,
                if stops_host {
                    Ok(())
                } else {
                    Err("EACCES".to_string())
                },
                "{code}"
            );
        }
    }

    #[test]
    fn walks_to_nothing_which_was_moved_out() {
        let tree = Tree::new("walks");
        for follow_links in [false, true] {
            let files = LimitedFiles::new(&tree.path("in"), follow_links).unwrap();
            let mut walk = PathWalk::new(&files.limits[0], [].into(), false).unwrap();

            // As if the walk had come to a directory of `in` which was then moved.
            walk.at = tree.path("out");
            assert_eq!(walk.go_by("file", false).is_ok(), follow_links);
        }
    }

    #[test]
    fn tells_of_something_by_its_own_name_or_not_at_all() {
        // macOS can give the name of some other link.
        let tree = Tree::new("names");
        let run = |command: &str, args: &[String]| {
            let status = std::process::Command::new(command).args(args).status();
            assert!(status.unwrap().success());
        };
        run("mkfifo", &[tree.path("in/a")]);
        run("ln", &[tree.path("in/a"), tree.path("in/deep/b")]);
        fs::write(tree.0.join("in/deep/a"), "deep").unwrap();

        match entry_at(&tree.path("in/deep"), "b").unwrap() {
            Entry::Other(kind, path, _) => {
                assert_eq!(kind, FileKind::Other);
                assert_eq!(path, tree.path("in/deep/b"));
            }
            Entry::Unknown => {}
            Entry::Link(_) => panic!("not a link"),
        }
    }

    #[test]
    fn refuses_all_once_the_path_of_a_later_limit_leads_elsewhere() {
        let tree = Tree::new("later");
        let link = tree.0.join("in/toDeep");
        symlink("deep", &link).unwrap();
        fs::write(tree.0.join("in/deep/file"), "deep").unwrap();
        let files = LimitedFiles::new(&tree.path("in"), false)
            .and_then(|files| files.sub_directory(&tree.path("in/toDeep"), false))
            .unwrap();
        let kind = || files.kind_of(&tree.path("in/toDeep/file"));

        assert_eq!(kind(), Ok(Some(FileKind::File)));
        fs::remove_file(&link).unwrap();
        assert_eq!(kind(), Err("EACCES".to_string()));
        symlink(".", &link).unwrap();
        assert_eq!(kind(), Err("EACCES".to_string()));
    }

    #[test]
    fn needs_a_directory() {
        let tree = Tree::new("needs");
        let whole = LimitedFiles::new(&tree.path(""), false).unwrap();

        for follow_links in [false, true] {
            for (name, code) in [("no", "ENOENT"), ("in/file", "ENOTDIR")] {
                let path = tree.path(name);
                let failure = Some(code.to_string());
                assert_eq!(LimitedFiles::new(&path, follow_links).err(), failure);
                assert_eq!(whole.sub_directory(&path, follow_links).err(), failure);
            }
        }
        let narrow = whole.sub_directory(&tree.path("in"), false).unwrap();
        assert!(narrow.sub_directory(&tree.path("out"), false).is_err());
    }
}
