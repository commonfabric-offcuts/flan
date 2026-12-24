//! Source text registry for resolving error locations back to earlier REPL
//! entries (`(entry #1)`, `(entry #2)`, ...) and stamping source paths onto spans.

use std::collections::HashMap;
use std::rc::{Rc, Weak};

use flan_util::Span;

/// Immutable source text and optional display path shared by every compiled
/// `CodeUnit` produced from an entry or file.
#[derive(Clone, Debug)]
pub(crate) struct SourceEntry {
    /// Display path of the source (e.g., `"(entry #1)"`, `"(program)"`, or file path).
    pub(crate) path: Option<String>,
    /// Full UTF-8 source text used to convert byte/code-point offsets into
    /// line and column numbers, or `None` for AST programs loaded from FVAL1.
    pub(crate) text: Option<String>,
}

/// Session-scoped weak registry mapping source path names (such as
/// `"(entry #1)"`, `"(entry #2)"`, ...) to their [`SourceEntry`] texts while
/// any live [`CodeUnit`] or recent diagnostic still references them, so runtime
/// errors raised inside functions defined by earlier entries format as
/// `(entry #5):1:13-17` while
/// constant-only or collected entries are reclaimed instead of retained
/// indefinitely.
#[derive(Clone, Debug, Default)]
pub(crate) struct SourceStore {
    entries: HashMap<String, Weak<SourceEntry>>,
    /// Strong pins keeping sources needed to format the most recent `eval`
    /// error alive until the next `eval` begins.
    last_error_pins: Vec<Rc<SourceEntry>>,
}

impl SourceStore {
    /// Creates an empty [`SourceStore`].
    pub(crate) fn new() -> Self {
        Self {
            entries: HashMap::new(),
            last_error_pins: Vec::new(),
        }
    }

    /// Releases strong pins from the previous `eval`'s error diagnostic and
    /// immediately removes any entries whose weak references became dead.
    pub(crate) fn clear_error_pins(&mut self) {
        let pins = std::mem::take(&mut self.last_error_pins);
        for rc in pins {
            let path = rc.path.clone();
            drop(rc);
            if let Some(p) = path {
                self.prune_if_dead(&p);
            }
        }
    }

    /// Creates a shared [`SourceEntry`] for `(path, text)` and, when `persist`
    /// is `true` and `path` is `Some`, registers a weak reference in this store
    /// so it stays resolvable only while referenced by live code or a pinned
    /// diagnostic.
    pub(crate) fn record(
        &mut self,
        path: Option<&str>,
        text: Option<&str>,
        persist: bool,
    ) -> Rc<SourceEntry> {
        let entry = Rc::new(SourceEntry {
            path: path.map(str::to_string),
            text: text.map(str::to_string),
        });
        if persist && let Some(p) = path {
            self.entries.insert(p.to_string(), Rc::downgrade(&entry));
        }
        entry
    }

    /// Looks up a previously recorded live source entry by path.
    pub(crate) fn get(&self, path: &str) -> Option<Rc<SourceEntry>> {
        self.entries.get(path).and_then(Weak::upgrade)
    }

    /// Pins the source entry for `path` (if still live) so the caller can
    /// format a returned error even if its owning `CodeUnit` was just dropped.
    pub(crate) fn pin_for_error(&mut self, path: &str) {
        if let Some(rc) = self.get(path) {
            self.last_error_pins.push(rc);
        }
    }

    /// Drops a single entry key immediately if no strong reference remains.
    pub(crate) fn prune_if_dead(&mut self, path: &str) {
        if self
            .entries
            .get(path)
            .is_some_and(|weak| weak.strong_count() == 0)
        {
            self.entries.remove(path);
        }
    }

    /// Removes all dead weak entries from the registry.
    pub(crate) fn prune(&mut self) {
        self.entries.retain(|_, weak| weak.strong_count() > 0);
    }

    /// Returns the number of live source entries retained by this store.
    #[cfg(test)]
    pub(crate) fn retained_count(&self) -> usize {
        self.entries
            .values()
            .filter(|w| w.strong_count() > 0)
            .count()
    }

    /// Returns the total number of keys (live or dead) currently in the
    /// internal weak map.
    #[cfg(test)]
    pub(crate) fn map_len(&self) -> usize {
        self.entries.len()
    }
}

/// Stamps `source.path` onto `span.path` if `span` carries a location
/// (`start` or `length`) and its `path` is unset. An empty span stays empty so
/// spanless AST nodes do not acquire a synthetic `<path>:` prefix.
pub(crate) fn stamp_span(span: &Span, source: &SourceEntry) -> Span {
    if span.path.is_none()
        && (span.start.is_some() || span.length.is_some())
        && source.path.is_some()
    {
        Span {
            path: source.path.clone(),
            start: span.start,
            length: span.length,
        }
    } else {
        span.clone()
    }
}

/// The span which states nothing.
pub(crate) static NO_SPAN: Span = Span {
    path: None,
    start: None,
    length: None,
};

/// Returns whether `span` states anything.
pub(crate) fn span_non_empty(span: &Span) -> bool {
    span.path.is_some() || span.start.is_some() || span.length.is_some()
}

/// Returns the span of a part of something, or if it's empty, the whole's.
pub(crate) fn span_or<'a>(part: &'a Span, whole: &'a Span) -> &'a Span {
    if span_non_empty(part) { part } else { whole }
}
