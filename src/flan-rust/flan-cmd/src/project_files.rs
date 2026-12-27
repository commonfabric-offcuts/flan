//! The project of a program in a file (JS `ProjectFiles`): how the names of its
//! modules map to the paths of files. The module `parser.tokenizer` is the file
//! `<root>/parser/tokenizer<suffix>`, for one of the project's suffixes, and just
//! one of those files may be there. A path is what the `root` and the program's own
//! path as given make of it, for the system to open as it is.

use std::fs::File;
use std::io;

use flan::ast::{ModuleForm, Project, Suffixes};
use flan::data_model::MAX_STRING_LENGTH;
use flan::exec::{ModuleText, ModuleTextError, ModuleTexts, ProgramProject, ProjectHost};
use flan::util::{FlanString, FlanStringAtom, is_identifier, visible_of_string};
use flan_host::errno::errno_code_of;

use crate::{ReadError, read_bounded_utf8_limit};

/// The files of the project which a program in a file declares.
pub(crate) struct ProjectFiles {
    program_path: String,
}

impl ProjectFiles {
    /// Makes an instance for the program at a path, as given.
    pub(crate) fn new(program_path: &str) -> Self {
        Self {
            program_path: program_path.to_string(),
        }
    }
}

impl ProjectHost for ProjectFiles {
    fn project_of(&self, declared: &Project) -> Result<ProgramProject, String> {
        let root = &declared.root;
        if root.is_empty() {
            return Err(
                "A project's `root` must not be empty; write `.` for the directory of the program's file."
                    .to_string(),
            );
        }

        let directory_end = self.program_path.rfind('/').map_or(0, |at| at + 1);
        let root_path = if root.starts_with("/") {
            FlanString::clone(root)
        } else {
            FlanString::from(&self.program_path[..directory_end]).join(root)
        };
        let suffixes = declared.suffixes();
        // The program's names don't depend on which directory is the current one.
        let current = std::env::current_dir()
            .map(|path| path.to_string_lossy().into_owned())
            .unwrap_or_default();
        let (name, directory) = program_names(
            &names_in(&current, &FlanString::from(self.program_path.as_str())),
            &names_in(&current, &root_path),
            &suffixes,
        );
        let separator = if ends_with_slash(&root_path) { "" } else { "/" };

        Ok(ProgramProject {
            texts: Box::new(ModuleFiles {
                root: root_path.join(&FlanString::from(separator)),
                suffixes,
            }),
            name,
            directory,
        })
    }
}

/// Returns whether a path ends with a `/`.
fn ends_with_slash(path: &FlanString) -> bool {
    path.code_points().last() == Some(u32::from('/'))
}

/// Gets the names in a path once it is absolute, with no `.`, `..`, or empty one
/// among them. This is of the text of the path alone, whose `root` may have an
/// unpaired surrogate.
fn names_in(current: &str, path: &FlanString) -> Vec<FlanStringAtom> {
    let slash = u32::from('/');
    let mut result: Vec<FlanStringAtom> = Vec::new();
    let from = if path.starts_with("/") { "" } else { current };
    let from: Vec<u32> = from.chars().map(u32::from).collect();
    let path: Vec<u32> = path.code_points().collect();
    for part in from
        .split(|&c| c == slash)
        .chain(path.split(|&c| c == slash))
    {
        let part = FlanStringAtom::from_code_points(part.iter().copied())
            .expect("the code points of a string");
        match part.as_ascii() {
            Some("" | ".") => {}
            Some("..") => {
                result.pop();
            }
            _ => result.push(part),
        }
    }
    result
}

/// Gets the names in the project of the program, if it has one, and of its
/// directory, or why that has none, as the end of a sentence; from the names in
/// the paths of its file and of the root. The program's name is without the
/// longest of the project's suffixes which that of its file ends with, and it has
/// none if there is no such suffix.
fn program_names(
    file: &[FlanStringAtom],
    root: &[FlanStringAtom],
    suffixes: &Suffixes,
) -> (Option<String>, Result<String, String>) {
    let below = file.strip_prefix(root).unwrap_or(&[]);
    let Some((last, directories)) = below.split_last() else {
        return (None, Err("its file is not below the `root`".to_string()));
    };

    // An identifier is of ASCII alone.
    let name_of = |name: &str| is_identifier(name).then(|| name.to_string());
    let names: Option<Vec<String>> = directories
        .iter()
        .map(|name| name.as_ascii().and_then(name_of))
        .collect();
    let Some(mut names) = names else {
        let shown: Vec<String> = directories
            .iter()
            .map(|name| visible_of_string(name))
            .collect();
        let why = format!(
            "its path from the `root`, `{}`, is not one of identifiers",
            shown.join("/")
        );
        return (None, Err(why));
    };

    let directory = names.join(".");
    let length = last.code_point_len();
    let stem = suffixes
        .keys()
        .filter_map(|suffix| length.checked_sub(suffix.code_point_len()))
        .filter(|&at| suffixes.contains_key(&last.slice_code_points(at, length).to_atom()))
        .min()
        .map(|at| last.slice_code_points(0, at).to_atom());
    let name = stem
        .as_ref()
        .and_then(|stem| stem.as_ascii())
        .and_then(name_of)
        .map(|stem| {
            names.push(stem);
            names.join(".")
        });
    (name, Ok(directory))
}

/// The files of the modules below a root.
struct ModuleFiles {
    /// The path of the root, with a `/` after it.
    root: FlanString,
    /// How a file of each of the project's suffixes is read.
    suffixes: Suffixes,
}

impl ModuleTexts for ModuleFiles {
    fn find(&self, name: &str, path: &str) -> Result<ModuleText, ModuleTextError> {
        let base = self
            .root
            .join(&FlanString::from(name.replace('.', "/").as_str()));
        let files: Vec<(FlanString, ModuleForm)> = self
            .suffixes
            .iter()
            .map(|(suffix, &form)| (base.join(suffix), form))
            .collect();
        let none = || {
            let looked_for = list_of_paths(&files, "or");
            ModuleTextError::Unavailable(format!("there is no {looked_for}."))
        };

        // With one suffix, opening its file is all there is to do.
        let found = if let [_] = files[..] {
            files.clone()
        } else {
            let mut found = Vec::new();
            for file in &files {
                if if_there(&file.0, |path| std::fs::metadata(path))?.is_some() {
                    found.push(file.clone());
                }
            }
            found
        };
        let [(file_path, form)] = &found[..] else {
            return Err(if found.is_empty() {
                none()
            } else {
                ModuleTextError::Unavailable(format!(
                    "there is more than one file for it: {}.",
                    list_of_paths(&found, "and")
                ))
            });
        };

        let file = if_there(file_path, |path| File::open(path))?.ok_or_else(none)?;
        read_bounded_utf8_limit(file, path, MAX_STRING_LENGTH)
            .map(|text| ModuleText { text, form: *form })
            .map_err(|e| match e {
                ReadError::Failed(message) => unavailable(file_path, &message),
                ReadError::Malformed(message) => ModuleTextError::Malformed(message),
            })
    }
}

/// Makes the error for a file which is there, or may be, and whose text can't be
/// had.
fn unavailable(path: &FlanString, message: &str) -> ModuleTextError {
    ModuleTextError::Unavailable(format!("`{}`: {message}", visible_of_string(path)))
}

/// Does something with a file which may not be there, which gives `None` if it
/// isn't.
fn if_there<T>(
    path: &FlanString,
    act: impl FnOnce(&str) -> io::Result<T>,
) -> Result<Option<T>, ModuleTextError> {
    // No file has a name with an unpaired surrogate in it.
    let Some(text) = path.to_utf8() else {
        return Err(unavailable(path, "Cannot open file: EILSEQ."));
    };
    match act(&text) {
        Ok(result) => Ok(Some(result)),
        // There's none of the name, or one of the directories is a file.
        Err(e)
            if matches!(
                e.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
            ) =>
        {
            Ok(None)
        }
        Err(e) => Err(unavailable(
            path,
            &format!("Cannot open file: {}.", errno_code_of(&e)),
        )),
    }
}

/// Lists the paths of some files as a sentence does, with `last` before the last
/// one.
fn list_of_paths(files: &[(FlanString, ModuleForm)], last: &str) -> String {
    let shown: Vec<String> = files
        .iter()
        .map(|(path, _)| format!("`{}`", visible_of_string(path)))
        .collect();
    match &shown[..] {
        [others @ .., final_one] if others.len() > 1 => {
            format!("{}, {last} {final_one}", others.join(", "))
        }
        _ => shown.join(&format!(" {last} ")),
    }
}

#[cfg(test)]
mod tests {
    use flan::ast::{ModuleForm, Suffixes};
    use flan::util::{FlanString, FlanStringAtom};

    use super::{names_in, program_names};

    const SUFFIXES: [&str; 3] = [".ast.flan", ".flan", ".x"];

    fn names_of(
        current: &str,
        program: &str,
        root: &str,
        suffixes: &[&str],
    ) -> (Option<String>, Result<String, String>) {
        let suffixes: Suffixes = suffixes
            .iter()
            .map(|&suffix| (FlanStringAtom::from(suffix), ModuleForm::FlanCode))
            .collect();
        program_names(
            &names_in(current, &FlanString::from(program)),
            &names_in(current, &FlanString::from(root)),
            &suffixes,
        )
    }

    #[test]
    fn takes_the_longest_suffix_of_the_project_off_the_name_of_a_program() {
        for program in ["p.flan", "p.ast.flan", "p.x"] {
            let (name, _) = names_of("/a", program, ".", &SUFFIXES);
            assert_eq!(name, Some("p".to_string()), "{program}");
        }
        for program in ["p", "p.fval1", "p.x.y", ".x", "é.x"] {
            let (name, _) = names_of("/a", program, ".", &SUFFIXES);
            assert_eq!(name, None, "{program}");
        }
    }

    #[test]
    fn names_a_program_and_its_directory_by_the_path_from_the_root() {
        for (current, program, root, name, directory) in [
            (
                "/a",
                "tools/gen.flan",
                "tools/..",
                Some("tools.gen"),
                "tools",
            ),
            ("/a/tools", "gen.flan", "..", Some("tools.gen"), "tools"),
            (
                "/",
                "/a/./tools//gen.flan",
                "/a/tools/../",
                Some("tools.gen"),
                "tools",
            ),
            ("/a", "p.fval1", ".", None, ""),
            ("/a", "p", ".", None, ""),
            ("/a", "tools/gen.flan", "/a/", Some("tools.gen"), "tools"),
            ("/a", "p.flan", "/", Some("a.p"), "a"),
            ("/", "../p.flan", "..", Some("p"), ""),
            ("/", "/a/é/p.flan", "/a/é/\u{fffd}/..", Some("p"), ""),
            ("/a", "b/c/my-tool.flan", ".", None, "b.c"),
            ("/a", "b/a.b.flan", ".", None, "b"),
            ("/a", ".flan", ".", None, ""),
            ("/a", "é.flan", ".", None, ""),
        ] {
            assert_eq!(
                names_of(current, program, root, &[".flan"]),
                (name.map(str::to_string), Ok(directory.to_string())),
                "{program}"
            );
        }
    }

    #[test]
    fn gives_why_a_program_has_no_directory_in_its_project() {
        for (program, root) in [
            ("p.flan", "lib"),
            ("p.flan", "p.flan"),
            ("p.flan", "p"),
            ("x/y/p.flan", "x/y/../other"),
        ] {
            let (name, directory) = names_of("/a", program, root, &SUFFIXES);
            assert_eq!(name, None);
            let why = directory.expect_err(program);
            assert_eq!(why, "its file is not below the `root`");
        }
        for directory in ["1", "a/my-tools", "é/a"] {
            let (name, why) = names_of("/a", &format!("{directory}/p.flan"), ".", &SUFFIXES);
            assert_eq!(name, None);
            assert_eq!(
                why.expect_err(directory),
                format!("its path from the `root`, `{directory}`, is not one of identifiers")
            );
        }
    }
}
