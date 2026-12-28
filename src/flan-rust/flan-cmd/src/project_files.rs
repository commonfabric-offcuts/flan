//! The project of a program in a file (JS `ProjectFiles`): how the names of its
//! modules map to the paths of files. A part of a name is a file or a directory in
//! the directory which the part before it names, and the first one is in the
//! directory of the program's file. A path is what the program's own path as given
//! makes of it, for the system to open as it is.

use std::fs::File;
use std::io;

use flan::ast::{ModuleForm, PROJECT_FILE_NAMES, Project, Suffixes};
use flan::data_model::MAX_STRING_LENGTH;
use flan::exec::{
    FindError, ModuleFound, ModuleReader, ModuleText, ModuleTextError, ModuleTexts, ProjectHost,
};
use flan::util::{FlanString, visible_of, visible_of_string};
use flan_host::errno::errno_code_of;

use crate::{ReadError, read_bounded_utf8_limit};

/// Returns whether a file is that of a project, by its name.
pub(crate) fn is_project_file(path: &str) -> bool {
    let name = path.rsplit_once('/').map_or(path, |(_, name)| name);
    PROJECT_FILE_NAMES.contains(&name)
}

/// Gets the path of the program to run for a path which `flan` is given: for a
/// directory, that of the project file in it, and otherwise the path itself. If
/// there is no program to run, this gives the line which reports it.
pub(crate) fn program_path_of(path: &str) -> Result<String, String> {
    // If there is nothing at the path, or it can't be used, the opening of it
    // reports that.
    if !std::fs::metadata(path).is_ok_and(|about| about.is_dir()) {
        return Ok(path.to_string());
    }

    let start = if path.ends_with('/') {
        path.to_string()
    } else {
        format!("{path}/")
    };
    let mut found = Vec::new();
    for name in PROJECT_FILE_NAMES {
        let file = format!("{start}{name}");
        match kind_of(&file) {
            Ok(None) => {}
            Ok(Some(_)) => found.push(file),
            Err(e) => {
                let code = errno_code_of(&e);
                return Err(format!(
                    "flan: {}: Cannot open file: {code}.",
                    visible_of(&file)
                ));
            }
        }
    }

    let [flan, fval1] = PROJECT_FILE_NAMES;
    let names = match &found[..] {
        [file] => return Ok(file.clone()),
        [] => format!("no `{flan}` or `{fval1}`"),
        _ => format!("both `{flan}` and `{fval1}`"),
    };
    Err(format!(
        "flan: {}: Cannot run a directory with {names}.",
        visible_of(path)
    ))
}

/// What a path leads to.
#[derive(Clone, Copy, Eq, PartialEq)]
enum Kind {
    Directory,
    Other,
}

/// Finds out what is at a path, or that there is nothing. A link is what it leads
/// to.
fn kind_of(path: &str) -> io::Result<Option<Kind>> {
    match std::fs::metadata(path) {
        Ok(about) if about.is_dir() => Ok(Some(Kind::Directory)),
        Ok(_) => Ok(Some(Kind::Other)),
        // There's none of the name, or one of the directories is a file.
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

/// The files of the project of a program in a file, if its file is a project's.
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
    fn modules_of(&self, declared: Option<&Project>) -> Option<Box<dyn ModuleTexts>> {
        if !is_project_file(&self.program_path) {
            return None;
        }
        let end = self.program_path.rfind('/').map_or(0, |at| at + 1);
        Some(Box::new(ModuleFiles {
            directory: self.program_path[..end].to_string(),
            suffixes: declared.cloned().unwrap_or_default().suffixes,
        }))
    }
}

/// The files of the modules in a project's directory.
struct ModuleFiles {
    /// The path of the directory, with a `/` after it, or empty for the current one,
    /// if the program's path has none.
    directory: String,
    /// How a file of each of the project's suffixes is read.
    suffixes: Suffixes,
}

impl ModuleTexts for ModuleFiles {
    fn find(&self, name: &str) -> Result<ModuleFound, FindError> {
        let base = format!("{}{}", self.directory, name.replace('.', "/"));
        if let Some(file) = self.file_at(&base)? {
            return Ok(ModuleFound {
                is_directory: false,
                path: Some(file.0.clone()),
                reader: reader_of(file),
            });
        }

        let base_path = FlanString::from(base.as_str());
        if usable_kind_of(&base_path)? != Some(Kind::Directory) {
            let mut looked_for = shown_files(&self.suffixes, &base);
            looked_for.push(format!("directory `{}/`", visible_of(&base)));
            let why = format!("there is no {}.", joined(&looked_for, "or"));
            return Err(FindError::Unusable(why));
        }
        for file in PROJECT_FILE_NAMES {
            let path = FlanString::from(format!("{base}/{file}").as_str());
            if usable_kind_of(&path)?.is_some() {
                return Err(FindError::Unusable(format!(
                    "`{}/` is the directory of another project, as it has a `{file}`.",
                    visible_of(&base)
                )));
            }
        }

        let last = name.rsplit_once('.').map_or(name, |(_, last)| last);
        let own_base = format!("{base}/{last}");
        if let Some(own) = self.file_at(&own_base)? {
            return Ok(ModuleFound {
                is_directory: true,
                path: Some(own.0.clone()),
                reader: reader_of(own),
            });
        }
        let looked_for = self.suffixes.clone();
        Ok(ModuleFound {
            is_directory: true,
            path: None,
            reader: Box::new(move || {
                Err(ModuleTextError::Unavailable(format!(
                    "there is no {}, so the directory `{}/` is not a module.",
                    joined(&shown_files(&looked_for, &own_base), "or"),
                    visible_of(&base)
                )))
            }),
        })
    }
}

impl ModuleFiles {
    /// Finds the one file for a name, of any of the project's suffixes, given its
    /// path without the suffix. More than one is an error, as is a directory beside
    /// it which could be meant too.
    fn file_at(&self, base: &str) -> Result<Option<(FlanString, ModuleForm)>, FindError> {
        let base = FlanString::from(base);
        let mut found = Vec::new();
        for (suffix, &form) in &self.suffixes {
            let path = base.join(suffix);
            if usable_kind_of(&path)?.is_some() {
                found.push((path, form));
            }
        }
        if found.len() > 1 {
            let paths: Vec<String> = found.iter().map(|(path, _)| shown(path)).collect();
            return Err(FindError::Unusable(format!(
                "there is more than one file for one name: {}.",
                joined(&paths, "and")
            )));
        }

        let Some(file) = found.pop() else {
            return Ok(None);
        };
        if usable_kind_of(&base)? == Some(Kind::Directory) {
            return Err(FindError::Unusable(format!(
                "there are both a file and a directory for one name: {} and `{}/`.",
                shown(&file.0),
                visible_of_string(&base)
            )));
        }
        Ok(Some(file))
    }
}

/// Shows the paths of the files which there could be for a name, given their path
/// without the suffix.
fn shown_files(suffixes: &Suffixes, base: &str) -> Vec<String> {
    let base = FlanString::from(base);
    suffixes
        .keys()
        .map(|suffix| shown(&base.join(suffix)))
        .collect()
}

/// Makes what reads the text of a module from its file.
fn reader_of((file_path, form): (FlanString, ModuleForm)) -> ModuleReader {
    Box::new(move || {
        let path = utf8_of(&file_path).map_err(ModuleTextError::Unavailable)?;
        let file = File::open(&path).map_err(|e| {
            let message = format!("Cannot open file: {}.", errno_code_of(&e));
            ModuleTextError::Unavailable(failure_at(&file_path, &message))
        })?;
        read_bounded_utf8_limit(file, &path, MAX_STRING_LENGTH)
            .map(|text| ModuleText { text, form })
            .map_err(|e| match e {
                ReadError::Failed(message) => {
                    ModuleTextError::Unavailable(failure_at(&file_path, &message))
                }
                ReadError::Malformed(message) => ModuleTextError::Malformed(message),
            })
    })
}

/// Finds out what is at a path, or that there is nothing, or gives why that can't be
/// told.
fn usable_kind_of(path: &FlanString) -> Result<Option<Kind>, FindError> {
    let kind = utf8_of(path).and_then(|utf8| {
        kind_of(&utf8).map_err(|e| {
            let message = format!("Cannot open file: {}.", errno_code_of(&e));
            failure_at(path, &message)
        })
    });
    kind.map_err(FindError::Unknown)
}

/// Gets a path for the system, or gives why it can't be a file's: a file's name
/// can't have an unpaired surrogate in it.
fn utf8_of(path: &FlanString) -> Result<String, String> {
    path.to_utf8()
        .map(|text| text.to_string())
        .ok_or_else(|| failure_at(path, "Cannot open file: EILSEQ."))
}

/// Says what a failure with a file is, as the end of a sentence.
fn failure_at(path: &FlanString, message: &str) -> String {
    format!("{}: {message}", shown(path))
}

/// Shows a path in a message.
fn shown(path: &FlanString) -> String {
    format!("`{}`", visible_of_string(path))
}

/// Joins some things as a sentence does, with `last` before the last one.
fn joined(items: &[String], last: &str) -> String {
    match items {
        [others @ .., final_one] if others.len() > 1 => {
            format!("{}, {last} {final_one}", others.join(", "))
        }
        _ => items.join(&format!(" {last} ")),
    }
}

#[cfg(test)]
mod tests {
    use super::is_project_file;

    #[test]
    fn tells_a_project_file_by_its_name() {
        for path in [
            "project.flan",
            "project.fval1",
            "./project.flan",
            "/a/b.c/project.fval1",
        ] {
            assert!(is_project_file(path), "{path}");
        }
        for path in [
            "project",
            "project.txt",
            "a-project.flan",
            "project.flan/x.flan",
            "Project.flan",
            "project.flan/",
            "",
        ] {
            assert!(!is_project_file(path), "{path}");
        }
    }
}
