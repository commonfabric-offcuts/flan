//! [`SourceTexts`], the texts which a host has of what it runs in a vat, to locate
//! errors in.

use std::collections::HashMap;
use std::sync::Arc;

use flan_ast::core_ast::CoreProgram;
use flan_data_model::RuntimeError;
use flan_parse::ParseError;
use flan_util::FlanStringAtom;

use crate::session::EvalError;
use crate::source::{SourceEntry, SourceStore};

/// The texts which a host has of what it runs in a vat, to locate errors in.
#[derive(Default)]
pub struct SourceTexts {
    /// The texts of what is loaded, and of the entries of an interactive session.
    pub(crate) entries: SourceStore,
    /// The sources of a program's modules, and of a project's program as it runs, by
    /// path, which keep them among the `entries`.
    pub(crate) modules: HashMap<FlanStringAtom, Arc<SourceEntry>>,
    /// The path which the spans of a project's program have as it runs, once it's
    /// loaded. The one which the host has for it is that of its file.
    pub(crate) run_path: Option<FlanStringAtom>,
}

impl SourceTexts {
    /// Formats a [`RuntimeError`] using recorded source text when its span
    /// points to an earlier REPL entry (e.g. `entry1:1:13-17` while evaluating
    /// `entry2`), or else `current_text`, which is that of the source whose path
    /// is `source_path`. One whose span has no path is in neither.
    pub fn format_runtime_error(
        &self,
        err: &RuntimeError,
        current_text: Option<&str>,
        source_path: Option<&str>,
    ) -> String {
        let source_path = source_path.map(FlanStringAtom::from);
        self.format_runtime_error_at(err, current_text, source_path.as_ref())
    }

    /// Does what [`Self::format_runtime_error`] does, given the path as it's in a span.
    fn format_runtime_error_at(
        &self,
        err: &RuntimeError,
        current_text: Option<&str>,
        source_path: Option<&FlanStringAtom>,
    ) -> String {
        let source_path = self.run_path.as_ref().or(source_path);
        if let Some(span_path) = err.span().and_then(|s| s.path.as_ref()) {
            if Some(span_path) == source_path && current_text.is_some() {
                return flan_fval1::format_runtime_error(err, current_text, source_path);
            }
            if let Some(entry) = self.entries.get(span_path) {
                return flan_fval1::format_runtime_error(
                    err,
                    entry.text.as_deref(),
                    Some(span_path),
                );
            }
            return flan_fval1::format_runtime_error(err, None, Some(span_path));
        }
        flan_fval1::format_runtime_error(err, current_text, source_path)
    }

    /// Formats an [`EvalError`], resolving runtime error spans inside functions
    /// defined by earlier REPL entries against the texts here.
    pub fn format_error(
        &self,
        err: &EvalError,
        current_text: Option<&str>,
        source_path: Option<&str>,
    ) -> String {
        let source_path = source_path.map(FlanStringAtom::from);
        let source_path = self.run_path.as_ref().or(source_path.as_ref());
        match err {
            EvalError::Runtime(re) | EvalError::Parse(ParseError::Runtime(re)) => {
                self.format_runtime_error_at(re, current_text, source_path)
            }
            EvalError::Thrown(e) => {
                if let Some(span_path) = e.report_frame_span().and_then(|s| s.path) {
                    if Some(&span_path) == source_path && current_text.is_some() {
                        return e.format_uncaught(current_text, source_path);
                    }
                    if let Some(entry) = self.entries.get(&span_path) {
                        return e.format_uncaught(entry.text.as_deref(), Some(&span_path));
                    }
                    return e.format_uncaught(None, Some(&span_path));
                }
                e.format_uncaught(current_text, source_path)
            }
            EvalError::Load(load) if load.span.is_some() => {
                // It may be located in a module.
                let path = load.span.as_ref().and_then(|span| span.path.as_ref());
                match path.and_then(|path| self.entries.get(path)) {
                    Some(entry) => err.format_with_source(entry.text.as_deref(), None),
                    None => err.format_with_source(current_text, source_path),
                }
            }
            other => other.format_with_source(current_text, source_path),
        }
    }

    /// Gives a program or a module, once it's loaded, the path which its spans
    /// have as it runs, and gets the source with that path and the same text.
    pub(crate) fn name_to_run(
        &mut self,
        program: &mut CoreProgram,
        path: &FlanStringAtom,
        source: &SourceEntry,
    ) -> Arc<SourceEntry> {
        program.span.get_or_insert_default().path = Some(path.clone());
        let entry = self
            .entries
            .record(Some(path), source.text.as_deref(), true);
        self.modules.insert(path.clone(), Arc::clone(&entry));
        entry
    }
}
