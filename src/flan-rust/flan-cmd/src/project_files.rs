//! The project of a program in a file (JS `ProjectFiles`): how the names of its
//! modules map to the paths of files. The module `parser.tokenizer` is the file
//! `<root>/parser/tokenizer.flan`, and no other is looked for. A path is what the
//! `root` and the program's own path as given make of it, for the system to open
//! as it is.

use std::fs::File;
use std::io;

use flan::ast::Project;
use flan::data_model::MAX_STRING_LENGTH;
use flan::exec::{ModuleTextError, ModuleTexts, ProgramProject, ProjectHost};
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
        // The program's name doesn't depend on which directory is the current one.
        let current = std::env::current_dir()
            .map(|path| path.to_string_lossy().into_owned())
            .unwrap_or_default();
        let name = program_name(
            &names_in(&current, &FlanString::from(self.program_path.as_str())),
            &names_in(&current, &root_path),
        );
        let separator = if ends_with_slash(&root_path) { "" } else { "/" };

        Ok(ProgramProject {
            texts: Box::new(ModuleFiles {
                root: root_path.join(&FlanString::from(separator)),
            }),
            name,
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

/// Gets the program's name in its project, from the names in the paths of its file
/// and of the root, or why it has none, as the end of a sentence.
fn program_name(file: &[FlanStringAtom], root: &[FlanStringAtom]) -> Result<String, String> {
    let below = file.strip_prefix(root).unwrap_or(&[]);
    let Some((last, directories)) = below.split_last() else {
        return Err("its file is not below the `root`".to_string());
    };

    // An identifier is of ASCII alone.
    let stem = last.as_ascii().map(|last| match last.rfind('.') {
        Some(at) if at > 0 => &last[..at],
        _ => last,
    });
    let names: Option<Vec<&str>> = directories
        .iter()
        .map(FlanStringAtom::as_ascii)
        .chain([stem])
        .map(|name| name.filter(|name| is_identifier(name)))
        .collect();
    names.map(|names| names.join(".")).ok_or_else(|| {
        let shown: Vec<String> = below.iter().map(|name| visible_of_string(name)).collect();
        format!(
            "its path from the `root`, `{}`, is not one of identifiers",
            shown.join("/")
        )
    })
}

/// The files of the modules below a root.
struct ModuleFiles {
    /// The path of the root, with a `/` after it.
    root: FlanString,
}

impl ModuleFiles {
    fn path_of(&self, name: &str) -> FlanString {
        let below = format!("{}.flan", name.replace('.', "/"));
        self.root.join(&FlanString::from(below.as_str()))
    }
}

impl ModuleTexts for ModuleFiles {
    fn text(&self, name: &str, path: &str) -> Result<Option<String>, ModuleTextError> {
        let file_path = self.path_of(name);
        // No file has a name with an unpaired surrogate in it.
        let Some(file_path) = file_path.to_utf8() else {
            return Err(ModuleTextError::Unreadable(
                "Cannot open file: EILSEQ.".to_string(),
            ));
        };
        let file = match File::open(&*file_path) {
            Ok(file) => file,
            // There's none of the name, or one of the directories is a file.
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
                ) =>
            {
                return Ok(None);
            }
            Err(e) => {
                return Err(ModuleTextError::Unreadable(format!(
                    "Cannot open file: {}.",
                    errno_code_of(&e)
                )));
            }
        };
        read_bounded_utf8_limit(file, path, MAX_STRING_LENGTH)
            .map(Some)
            .map_err(|e| match e {
                ReadError::Failed(message) => ModuleTextError::Unreadable(message),
                ReadError::Malformed(message) => ModuleTextError::Malformed(message),
            })
    }

    fn place_of(&self, name: &str) -> String {
        visible_of_string(&self.path_of(name))
    }
}

#[cfg(test)]
mod tests {
    use flan::util::FlanString;

    use super::{names_in, program_name};

    fn name_of(current: &str, program: &str, root: &str) -> Result<String, String> {
        program_name(
            &names_in(current, &FlanString::from(program)),
            &names_in(current, &FlanString::from(root)),
        )
    }

    #[test]
    fn names_a_program_by_its_path_from_the_root() {
        let gen_name = Ok("tools.gen".to_string());
        assert_eq!(name_of("/a", "tools/gen.flan", "tools/.."), gen_name);
        assert_eq!(name_of("/a/tools", "gen.flan", ".."), gen_name);
        assert_eq!(name_of("/", "/a/./tools//gen", "/a/tools/../"), gen_name);
        assert_eq!(name_of("/a", "p.fval1", "."), Ok("p".to_string()));
        assert_eq!(name_of("/a", "tools/gen.flan", "/a/"), gen_name);
        assert_eq!(name_of("/a", "p.flan", "/"), Ok("a.p".to_string()));
        assert_eq!(name_of("/", "../p.flan", ".."), Ok("p".to_string()));
        let name = name_of("/", "/a/é/p.flan", "/a/é/\u{fffd}/..");
        assert_eq!(name, Ok("p".to_string()));
    }

    #[test]
    fn gives_why_a_program_has_no_name() {
        for (program, root) in [
            ("p.flan", "lib"),
            ("p.flan", "p.flan"),
            ("p.flan", "p"),
            ("x/y/p.flan", "x/y/../other"),
        ] {
            let why = name_of("/a", program, root).expect_err(program);
            assert_eq!(why, "its file is not below the `root`");
        }
        for program in ["my-tool.flan", "a.b.flan", ".flan", "1/p.flan", "é.flan"] {
            let why = name_of("/a", program, ".").expect_err(program);
            assert_eq!(
                why,
                format!("its path from the `root`, `{program}`, is not one of identifiers")
            );
        }
    }
}
