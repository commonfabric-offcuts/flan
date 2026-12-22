//! Bounded interactive entry history (`Up` / `Down`).
//!
//! Ported from `src/flan-js/session-editor/private/EntryHistory.js`.

use std::collections::VecDeque;

/// Maximum number of entries kept in interactive session history.
pub const MAX_COUNT: usize = 1000;

/// Maximum total UTF-8 byte length of entries kept in session history (1 MiB).
pub const MAX_BYTES: usize = 1024 * 1024;

/// Trims leading and trailing ECMA-262 `WhiteSpace` and `LineTerminator` code
/// points, matching JS `String.prototype.trim()` (which trims U+FEFF and does
/// not trim U+0085).
pub fn js_trim(s: &str) -> &str {
    s.trim_matches(|c: char| {
        matches!(
            c,
            '\u{0009}'
                | '\u{000A}'
                | '\u{000B}'
                | '\u{000C}'
                | '\u{000D}'
                | '\u{0020}'
                | '\u{00A0}'
                | '\u{1680}'
                | '\u{2000}'
                ..='\u{200A}'
                    | '\u{2028}'
                    | '\u{2029}'
                    | '\u{202F}'
                    | '\u{205F}'
                    | '\u{3000}'
                    | '\u{FEFF}'
        )
    })
}

/// Session entry history stored latest-first, bounded by [`MAX_COUNT`] entries
/// and [`MAX_BYTES`] total UTF-8 bytes.
#[derive(Default)]
pub struct EntryHistory {
    /// Stored latest-first (index `0` is the most recent entry).
    entries: VecDeque<String>,
    total_bytes: usize,
}

impl EntryHistory {
    #[cfg(test)]
    pub fn new() -> Self {
        Self::default()
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn get(&self, index: usize) -> Option<&str> {
        self.entries.get(index).map(String::as_str)
    }

    #[cfg(test)]
    pub fn total_bytes(&self) -> usize {
        self.total_bytes
    }

    #[cfg(test)]
    pub fn as_vec(&self) -> Vec<&str> {
        self.entries.iter().map(String::as_str).collect()
    }

    /// Adds `entry` if it is non-blank after [`js_trim`], differs from the most
    /// recent entry, and fits within [`MAX_BYTES`] on its own; evicts the
    /// oldest entries if needed to stay within [`MAX_COUNT`] and [`MAX_BYTES`].
    pub fn add(&mut self, entry: &str) {
        if js_trim(entry).is_empty()
            || self.entries.front().map(String::as_str) == Some(entry)
            || entry.len() > MAX_BYTES
        {
            return;
        }

        self.total_bytes += entry.len();
        self.entries.push_front(entry.to_string());

        while self.entries.len() > MAX_COUNT || self.total_bytes > MAX_BYTES {
            if let Some(old) = self.entries.pop_back() {
                self.total_bytes -= old.len();
            } else {
                break;
            }
        }
    }
}
