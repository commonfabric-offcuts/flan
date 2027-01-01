//! Source text registry for resolving error locations back to earlier REPL
//! entries (`(entry #1)`, `(entry #2)`, ...) and stamping source paths onto spans.

use std::collections::HashMap;
use std::sync::{Arc, Weak};

use flan_util::{FlanStringAtom, LineLocator, Span};

/// Immutable source text and optional display path shared by every compiled
/// `CodeUnit` produced from an entry or file.
#[derive(Debug)]
pub(crate) struct SourceEntry {
    /// Display path of the source (e.g., `"(entry #1)"`, `"(program)"`, or file path).
    pub(crate) path: Option<FlanStringAtom>,
    /// Full UTF-8 source text, as what converts code-point offsets into line and
    /// column numbers, or `None` for AST programs loaded from FVAL1.
    pub(crate) text: Option<LineLocator<'static>>,
}

/// Session-scoped weak registry mapping source path names (such as
/// `"(entry #1)"`, `"(entry #2)"`, ...) to their [`SourceEntry`] texts while
/// any live [`CodeUnit`], `Error`, or recent diagnostic still references them, so
/// errors raised inside functions defined by earlier entries, and errors made by
/// those entries, format as `(entry #5):1:13-17` while
/// constant-only or collected entries are reclaimed instead of retained
/// indefinitely.
#[derive(Clone, Debug, Default)]
pub(crate) struct SourceStore {
    entries: HashMap<FlanStringAtom, Weak<SourceEntry>>,
    /// How many `entries` there are to be before [`Self::record`] prunes them.
    prune_at: usize,
    /// Strong pins keeping sources needed to format the most recent `eval`
    /// error alive until the next `eval` begins.
    last_error_pins: Vec<Arc<SourceEntry>>,
}

impl SourceStore {
    /// The least that `prune_at` is once anything has been recorded.
    const MIN_PRUNE_AT: usize = 64;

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
        path: Option<&FlanStringAtom>,
        text: Option<&str>,
        persist: bool,
    ) -> Arc<SourceEntry> {
        let entry = Arc::new(SourceEntry {
            path: path.cloned(),
            text: text.map(|text| LineLocator::of_owned(text.to_string())),
        });
        if persist && let Some(p) = path {
            // A source can be dropped with no garbage collection, as when an `Error` which
            // had it is, so those are pruned here. Waiting until there are twice as many as
            // the last time keeps the cost of each call constant, on average.
            if self.entries.len() >= self.prune_at {
                self.prune();
                self.prune_at = (self.entries.len() * 2).max(Self::MIN_PRUNE_AT);
            }
            self.entries.insert(p.clone(), Arc::downgrade(&entry));
        }
        entry
    }

    /// Looks up a previously recorded live source entry by path.
    pub(crate) fn get(&self, path: &FlanStringAtom) -> Option<Arc<SourceEntry>> {
        self.entries.get(path).and_then(Weak::upgrade)
    }

    /// Pins the source entry for `path` (if still live) so the caller can
    /// format a returned error even if its owning `CodeUnit` was just dropped.
    pub(crate) fn pin_for_error(&mut self, path: &FlanStringAtom) {
        if let Some(rc) = self.get(path) {
            self.last_error_pins.push(rc);
        }
    }

    /// Drops a single entry key immediately if no strong reference remains.
    pub(crate) fn prune_if_dead(&mut self, path: &FlanStringAtom) {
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
