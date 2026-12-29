//! The host's files, limited to a directory, or to several, each within the one
//! before, based on the JS reference's `LimitedFiles` and `PathWalk`.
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

use flan::exec::FileKind;

use crate::errno::errno_code_of;

/// The error code for a path which is past a limit.
const OUTSIDE: &str = "EACCES";

/// How many links a walk goes by before it takes them to lead around in a circle,
/// which is more than a host does. Where there are fewer than this, but too many for
/// the host, the host's own failure is the one reported.
const MAX_LINKS: usize = 100;

/// A failure to reach what is at a path: the host's error code.
type Failure = String;

/// The identity of a file, which is the same for two paths just if they are of one
/// file, or `None` where the host has none.
type Identity = Option<(u64, u64)>;

/// A limit to a directory.
#[derive(Clone)]
struct Limit {
    /// The names in the directory's own path from the root, as it was given, without any
    /// `.`.
    names: Vec<String>,
    /// The directory's real path when the limit was made.
    real_path: String,
    /// Whether a link in the directory may lead out of it.
    follow_links: bool,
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
        let (real_path, about) = real().map_err(|e| errno_code_of(&e))?;
        if !about.is_dir() {
            return Err("ENOTDIR".to_string());
        }
        Ok(Self {
            limits: vec![Limit {
                names: plain(names_from_root_of(path)?),
                real_path,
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
        self.open_real(&walk.at, OpenOptions::new().read(true), false)
    }

    /// Opens a file to write. If there is nothing there, the opening makes the file, or
    /// tells why it can't.
    pub(crate) fn open_write(&self, path: &str, append: bool) -> Result<File, Failure> {
        check_text(path)?;
        let (code, walk) = self.find(path)?;
        if let Some(code) = code
            && (!walk.is_at_last_name || !is_nothing(&code))
        {
            return Err(code);
        }
        let mut options = OpenOptions::new();
        options
            .write(true)
            .create(true)
            .truncate(false)
            .append(append);
        self.open_real(&walk.output_path(), &mut options, !append)
    }

    /// Opens a file by its real path, following no link, and checks that what was
    /// opened is what is there, and is within the limits, in case anything on the way
    /// was changed after the path was found. If it is to be truncated, that comes after
    /// the check.
    fn open_real(
        &self,
        path: &str,
        options: &mut OpenOptions,
        is_truncated: bool,
    ) -> Result<File, Failure> {
        let mut open = || -> io::Result<Option<File>> {
            let file = without_links(options).open(path)?;
            let real = real_path_of(path)?;
            let opened = file.metadata()?;
            let is_allowed = self
                .limits
                .iter()
                .all(|limit| limit.follow_links || is_within(&limit.real_path, &real));
            if !is_allowed || identity_of(&std::fs::metadata(&real)?) != identity_of(&opened) {
                return Ok(None);
            }
            // Only an ordinary file can be truncated.
            if is_truncated && opened.is_file() {
                file.set_len(0)?;
            }
            Ok(Some(file))
        };
        open()
            .map_err(|e| errno_code_of(&e))?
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
        if !real_path_of(&own_path).is_ok_and(|real| real == first.real_path) {
            return Err(OUTSIDE.to_string());
        }
        let walk = PathWalk::new(first, steps, path.ends_with('/'))?;

        // The walk kept to the limits, so to ask about the whole path shows nothing more.
        // This finds, for one, whether it has more links than the host goes by.
        match std::fs::metadata(path) {
            Err(e) => Ok((Some(errno_code_of(&e)), walk)),
            Ok(about) if walk.code.is_none() && identity_of(&about) == walk.identity => {
                Ok((None, walk))
            }
            Ok(_) => Err(OUTSIDE.to_string()),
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
    /// Walks a path from the directory of the first limit. `is_directory` tells whether
    /// the path has a `/` at its end, so that only a directory can be there.
    fn new(
        limit: &'a Limit,
        steps: VecDeque<Step<'a>>,
        is_directory: bool,
    ) -> Result<Self, Failure> {
        let about = std::fs::symlink_metadata(&limit.real_path).map_err(|e| errno_code_of(&e))?;
        let mut walk = Self {
            limits: vec![limit],
            steps,
            is_directory,
            at: limit.real_path.clone(),
            kind: kind_of_metadata(&about),
            identity: identity_of(&about),
            link_count: 0,
            code: None,
            is_at_last_name: true,
        };

        while walk.code.is_none()
            && let Some(step) = walk.steps.pop_front()
        {
            match step {
                Step::Limit(limit) if limit.real_path == walk.at => walk.limits.push(limit),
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
            Err(e) => {
                self.code = Some(errno_code_of(&e));
                if self.steps.is_empty() && name != "." && name != ".." {
                    self.at = join(&self.at, name);
                } else {
                    self.is_at_last_name = false;
                }
            }
            Ok(Entry::Link(target)) => self.go_by_link(&target)?,
            Ok(Entry::Other(kind, path, identity)) => {
                self.kind = kind;
                self.at = path;
                self.identity = identity;
            }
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

/// Gets what there is of a name in the directory at a real path.
fn entry_at(directory: &str, name: &str) -> io::Result<Entry> {
    let path = join(directory, name);
    let about = std::fs::symlink_metadata(&path)?;
    if about.is_symlink() {
        return Ok(Entry::Link(text_of(std::fs::read_link(&path)?)?));
    }
    Ok(Entry::Other(
        kind_of_metadata(&about),
        real_path_of(&path)?,
        identity_of(&about),
    ))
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

/// Makes the opening of a file follow no link. On macOS, that is so for every name of the
/// path, so that what is opened is just what is at the path checked. Elsewhere, it is so
/// for the last name.
fn without_links(options: &mut OpenOptions) -> &mut OpenOptions {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        #[cfg(target_os = "macos")]
        let flag = libc::O_NOFOLLOW_ANY;
        #[cfg(not(target_os = "macos"))]
        let flag = libc::O_NOFOLLOW;
        options.custom_flags(flag);
    }
    options
}

#[cfg(all(test, unix))]
mod tests {
    use std::fs;
    use std::os::unix::fs::symlink;
    use std::path::PathBuf;

    use super::{File, FileKind, LimitedFiles, OpenOptions};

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
        assert!(write("in/other/", false).is_err());
        assert!(!tree.0.join("in/other").exists());
        assert_eq!(tree.text("out/file"), "outside");
        assert!(!tree.0.join("new").exists());
    }

    #[test]
    fn opens_nothing_which_was_changed_after_it_was_found() {
        let tree = Tree::new("changed");
        let files = LimitedFiles::new(&tree.path("in"), false).unwrap();
        let open = |name| files.open_real(&tree.path(name), OpenOptions::new().write(true), true);

        assert_eq!(code_of(open("in/link")), "ELOOP");
        // Something outside, by a path with no link in it.
        assert_eq!(code_of(open("out/file")), "EACCES");
        assert_eq!(tree.text("out/file"), "outside");
        assert_eq!(tree.text("in/file"), "inside");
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
