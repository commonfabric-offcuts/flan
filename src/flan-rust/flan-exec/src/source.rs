//! Source text registry for resolving error locations back to earlier REPL
//! entries (`entry1`, `entry2`, ...) and stamping source paths onto spans.

use std::collections::HashMap;
use std::rc::Rc;

use flan_util::Span;

/// Immutable source text and optional display path shared by every compiled
/// `CodeUnit` produced from an entry or file.
#[derive(Clone, Debug)]
pub struct SourceEntry {
    /// Display path of the source (e.g., `"entry1"`, `"program"`, or file path).
    pub path: Option<String>,
    /// Full UTF-8 source text used to convert byte/code-point offsets into
    /// line and column numbers.
    pub text: String,
}

impl SourceEntry {
    /// Creates a new [`SourceEntry`].
    pub fn new(path: Option<String>, text: String) -> Self {
        Self { path, text }
    }
}

/// Session-scoped registry mapping source path names (such as `"entry1"`,
/// `"entry2"`, ...) to their immutable [`SourceEntry`] texts so runtime errors
/// raised inside functions defined by earlier entries format as
/// `entry5:1:13-17` rather than `entry5@12+5`.
#[derive(Clone, Debug, Default)]
pub struct SourceStore {
    entries: HashMap<String, Rc<SourceEntry>>,
}

impl SourceStore {
    /// Creates an empty [`SourceStore`].
    pub fn new() -> Self {
        Self {
            entries: HashMap::new(),
        }
    }

    /// Creates a shared [`SourceEntry`] for `(path, text)` and, when `persist`
    /// is `true` and `path` is `Some`, records it in this store for later error
    /// formatting.
    pub fn record(&mut self, path: Option<&str>, text: &str, persist: bool) -> Rc<SourceEntry> {
        let entry = Rc::new(SourceEntry {
            path: path.map(str::to_string),
            text: text.to_string(),
        });
        if persist && let Some(p) = path {
            self.entries.insert(p.to_string(), Rc::clone(&entry));
        }
        entry
    }

    /// Looks up a previously recorded source entry by path.
    pub fn get(&self, path: &str) -> Option<&Rc<SourceEntry>> {
        self.entries.get(path)
    }
}

/// Stamps `source.path` onto `span.path` if `span.path` is unset.
pub(crate) fn stamp_span(span: &Span, source: &SourceEntry) -> Span {
    if span.path.is_none() && source.path.is_some() {
        Span {
            path: source.path.clone(),
            start: span.start,
            length: span.length,
        }
    } else {
        span.clone()
    }
}
