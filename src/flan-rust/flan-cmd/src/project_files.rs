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
use flan::util::{content_of, is_identifier, visible_of};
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
        let root = declared.root.to_string_lossy();
        if root.is_empty() || root.starts_with('/') {
            return Err(format!(
                "A project's `root` must be a relative path, such as `.`; got `\"{}\"`.",
                content_of(&root)
            ));
        }

        let directory_end = self.program_path.rfind('/').map_or(0, |at| at + 1);
        let root_path = format!("{}{root}", &self.program_path[..directory_end]);
        // The program's name doesn't depend on which directory is the current one.
        let current = std::env::current_dir()
            .map(|path| path.to_string_lossy().into_owned())
            .unwrap_or_default();
        let name = program_name(
            &names_in(&current, &self.program_path),
            &names_in(&current, &root_path),
        );
        let separator = if root_path.ends_with('/') { "" } else { "/" };

        Ok(ProgramProject {
            texts: Box::new(ModuleFiles {
                root: format!("{root_path}{separator}"),
            }),
            name,
        })
    }
}

/// Gets the names in a path once it is absolute, with no `.`, `..`, or empty one
/// among them. This is of the text of the path alone.
fn names_in(current: &str, path: &str) -> Vec<String> {
    let mut result: Vec<String> = Vec::new();
    let from = if path.starts_with('/') { "" } else { current };
    for part in from.split('/').chain(path.split('/')) {
        match part {
            "" | "." => {}
            ".." => {
                result.pop();
            }
            _ => result.push(part.to_string()),
        }
    }
    result
}

/// Gets the program's name in its project, from the names in the paths of its file
/// and of the root, or why it has none, as the end of a sentence.
fn program_name(file: &[String], root: &[String]) -> Result<String, String> {
    let below = file.strip_prefix(root).unwrap_or(&[]);
    let Some((last, directories)) = below.split_last() else {
        return Err("its file is not below the `root`".to_string());
    };

    let stem = match last.rfind('.') {
        Some(at) if at > 0 => &last[..at],
        _ => last.as_str(),
    };
    let names: Vec<&str> = directories
        .iter()
        .map(String::as_str)
        .chain([stem])
        .collect();
    if names.iter().all(|name| is_identifier(name)) {
        Ok(names.join("."))
    } else {
        Err(format!(
            "its path from the `root`, `{}`, is not one of identifiers",
            visible_of(&below.join("/"))
        ))
    }
}

/// The files of the modules below a root.
struct ModuleFiles {
    /// The path of the root, with a `/` after it.
    root: String,
}

impl ModuleFiles {
    fn path_of(&self, name: &str) -> String {
        format!("{}{}.flan", self.root, name.replace('.', "/"))
    }
}

impl ModuleTexts for ModuleFiles {
    fn text(&self, name: &str) -> Result<Option<String>, ModuleTextError> {
        let file = match File::open(self.path_of(name)) {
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
        read_bounded_utf8_limit(file, &format!("project:{name}"), MAX_STRING_LENGTH)
            .map(Some)
            .map_err(|e| match e {
                ReadError::Failed(message) => ModuleTextError::Unreadable(message),
                ReadError::Malformed(message) => ModuleTextError::Malformed(message),
            })
    }

    fn place_of(&self, name: &str) -> String {
        visible_of(&self.path_of(name))
    }
}

#[cfg(test)]
mod tests {
    use super::{names_in, program_name};

    fn name_of(current: &str, program: &str, root: &str) -> Result<String, String> {
        program_name(&names_in(current, program), &names_in(current, root))
    }

    #[test]
    fn names_a_program_by_its_path_from_the_root() {
        let gen_name = Ok("tools.gen".to_string());
        assert_eq!(name_of("/a", "tools/gen.flan", "tools/.."), gen_name);
        assert_eq!(name_of("/a/tools", "gen.flan", ".."), gen_name);
        assert_eq!(name_of("/", "/a/./tools//gen", "/a/tools/../"), gen_name);
        assert_eq!(name_of("/a", "p.fval1", "."), Ok("p".to_string()));
        assert_eq!(name_of("/", "../p.flan", ".."), Ok("p".to_string()));
    }

    #[test]
    fn gives_why_a_program_has_no_name() {
        for (program, root) in [("p.flan", "lib"), ("p.flan", "p.flan"), ("p.flan", "p")] {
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
