//! Source locations, code-point spans, and 1-based line/column tracking.
//!
//! Follows the manual's line-break rule: `\n`, `\r`, and `\r\n` each count as
//! one line break, and columns are 1-based counts of Unicode code points.

use std::fmt;

/// A 1-based line and column position within a text.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd, Hash)]
pub struct LineCol {
    /// 1-based line number.
    pub line: usize,
    /// 1-based column number (in Unicode code points).
    pub column: usize,
}

impl LineCol {
    /// Creates a new 1-based line/column pair.
    pub const fn new(line: usize, column: usize) -> Self {
        Self { line, column }
    }
}

impl fmt::Display for LineCol {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}:{}", self.line, self.column)
    }
}

/// A source span in code-point offsets, matching Flan AST spans.
#[derive(Clone, Debug, Default, Eq, PartialEq, Hash)]
pub struct Span {
    /// Optional source path (e.g., `"program"`, `"stdin"`, `"entry1"`).
    pub path: Option<String>,
    /// 0-based start offset in Unicode code points.
    pub start: Option<usize>,
    /// Length of the span in Unicode code points.
    pub length: usize,
}

impl Span {
    /// Creates a span with no path and explicit `start` and `length`.
    pub const fn new(start: usize, length: usize) -> Self {
        Self {
            path: None,
            start: Some(start),
            length,
        }
    }

    /// Creates a span with an explicit source path, `start`, and `length`.
    pub fn with_path(path: impl Into<String>, start: usize, length: usize) -> Self {
        Self {
            path: Some(path.into()),
            start: Some(start),
            length,
        }
    }

    /// Returns a copy of this span carrying `path`.
    pub fn in_path(mut self, path: impl Into<String>) -> Self {
        self.path = Some(path.into());
        self
    }

    /// Returns the smallest span covering both `self` and `other` when both
    /// have start offsets.
    pub fn merge(&self, other: &Self) -> Self {
        let (start, length) = match (self.start, other.start) {
            (Some(a), Some(b)) => {
                let lo = a.min(b);
                let hi = (a + self.length).max(b + other.length);
                (Some(lo), hi - lo)
            }
            (Some(a), None) => (Some(a), self.length),
            (None, Some(b)) => (Some(b), other.length),
            (None, None) => (None, 0),
        };
        Self {
            path: self.path.clone().or_else(|| other.path.clone()),
            start,
            length,
        }
    }
}

/// Incremental 1-based line and column counter across arbitrary text chunks.
///
/// Treats `\n`, `\r`, and `\r\n` each as a single line break, including when a
/// `\r\n` pair is split across two chunks.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct LineTally {
    line: usize,
    column: usize,
    after_cr: bool,
}

impl LineTally {
    /// Creates a tally starting at line 1, column 1.
    pub const fn new() -> Self {
        Self {
            line: 1,
            column: 1,
            after_cr: false,
        }
    }

    /// Creates a tally continuing from an existing position and `after_cr`
    /// state.
    pub const fn starting_at(line: usize, column: usize, after_cr: bool) -> Self {
        Self {
            line,
            column,
            after_cr,
        }
    }

    /// Returns the current 1-based line number.
    pub const fn line(&self) -> usize {
        self.line
    }

    /// Returns the current 1-based column number.
    pub const fn column(&self) -> usize {
        self.column
    }

    /// Returns the current [`LineCol`].
    pub const fn position(&self) -> LineCol {
        LineCol::new(self.line, self.column)
    }

    /// Returns whether the last character seen was `\r`.
    pub const fn after_cr(&self) -> bool {
        self.after_cr
    }

    /// Advances the tally over a single character.
    pub fn add_char(&mut self, ch: char) {
        if self.after_cr && ch == '\n' {
            self.after_cr = false;
            return;
        }
        if ch == '\r' {
            self.line += 1;
            self.column = 1;
            self.after_cr = true;
        } else if ch == '\n' {
            self.line += 1;
            self.column = 1;
            self.after_cr = false;
        } else {
            self.column += 1;
            self.after_cr = false;
        }
    }

    /// Advances the tally over a UTF-8 string chunk.
    pub fn add_str(&mut self, text: &str) {
        for ch in text.chars() {
            self.add_char(ch);
        }
    }
}

impl Default for LineTally {
    fn default() -> Self {
        Self::new()
    }
}

/// Computes the 1-based line and column of a 0-based code-point `index` in
/// `text`.
///
/// A `\r\n` pair counts as one line break, matching [`LineTally`] and the
/// manual's line-break rule.
pub fn position_of(text: &str, index: usize) -> LineCol {
    let mut tally = LineTally::new();
    for (count, ch) in text.chars().enumerate() {
        if count == index {
            break;
        }
        tally.add_char(ch);
    }
    tally.position()
}

/// Formats a [`Span`] as an error location string.
///
/// * With `text`: `<path>:<line>:<column>` (or `<line>:<column>` if there is
///   no path), plus `-<end_column>` on the same line or
///   `-<end_line>:<end_column>` across lines when `span.length > 1`. Returns
///   `None` if `span.path` and `default_path` are both present and differ.
/// * Without `text`: `<path>@<start>+<length>` (omitting `+<length>` when
///   `length == 0`).
pub fn format_span_location(
    text: Option<&str>,
    default_path: Option<&str>,
    span: &Span,
) -> Option<String> {
    let where_path = span.path.as_deref().or(default_path);

    let Some(text) = text else {
        return match span.start {
            None => where_path.map(ToOwned::to_owned),
            Some(start) => {
                let prefix = where_path.unwrap_or("");
                if span.length > 0 {
                    Some(format!("{prefix}@{start}+{}", span.length))
                } else {
                    Some(format!("{prefix}@{start}"))
                }
            }
        };
    };

    if let (Some(sp), Some(dp)) = (span.path.as_deref(), default_path)
        && sp != dp
    {
        return None;
    }

    let Some(start_index) = span.start else {
        return where_path.map(ToOwned::to_owned);
    };

    let start = position_of(text, start_index);
    let head = match where_path {
        Some(p) => format!("{p}:{}:{}", start.line, start.column),
        None => format!("{}:{}", start.line, start.column),
    };

    if span.length <= 1 {
        return Some(head);
    }

    let end = position_of(text, start_index + span.length - 1);
    if end.line == start.line {
        Some(format!("{head}-{}", end.column))
    } else {
        Some(format!("{head}-{}:{}", end.line, end.column))
    }
}

#[cfg(test)]
mod tests {
    use super::{LineCol, LineTally, Span, format_span_location, position_of};

    #[test]
    fn line_tally_handles_all_line_break_forms() {
        let mut tally = LineTally::new();
        tally.add_str("ab\ncd\r\nef\rgh");
        assert_eq!(tally.position(), LineCol::new(4, 3));
        assert!(!tally.after_cr());
    }

    #[test]
    fn line_tally_handles_split_crlf() {
        let mut tally = LineTally::new();
        tally.add_str("abc\r");
        assert_eq!(tally.position(), LineCol::new(2, 1));
        assert!(tally.after_cr());

        tally.add_str("\ndef");
        assert_eq!(tally.position(), LineCol::new(2, 4));
        assert!(!tally.after_cr());
    }

    #[test]
    fn position_of_counts_code_points() {
        let text = "a😀b\r\nc";
        assert_eq!(position_of(text, 0), LineCol::new(1, 1));
        assert_eq!(position_of(text, 1), LineCol::new(1, 2));
        assert_eq!(position_of(text, 2), LineCol::new(1, 3));
        assert_eq!(position_of(text, 3), LineCol::new(1, 4));
        assert_eq!(position_of(text, 5), LineCol::new(2, 1));
    }

    #[test]
    fn formats_span_locations_with_and_without_source() {
        let text = "first\nsecond line";
        assert_eq!(
            format_span_location(Some(text), Some("prog.flan"), &Span::new(0, 1)),
            Some("prog.flan:1:1".to_string())
        );
        assert_eq!(
            format_span_location(Some(text), Some("prog.flan"), &Span::new(6, 6)),
            Some("prog.flan:2:1-6".to_string())
        );
        assert_eq!(
            format_span_location(Some(text), Some("prog.flan"), &Span::new(2, 6)),
            Some("prog.flan:1:3-2:2".to_string())
        );
        assert_eq!(
            format_span_location(None, Some("stdin"), &Span::new(3, 7)),
            Some("stdin@3+7".to_string())
        );
        assert_eq!(
            format_span_location(None, Some("stdin"), &Span::new(3, 0)),
            Some("stdin@3".to_string())
        );
        // Span belonging to a different path returns None when text is given.
        assert_eq!(
            format_span_location(Some(text), Some("a.flan"), &Span::with_path("b.flan", 0, 1)),
            None
        );
    }

    #[test]
    fn merges_spans() {
        let a = Span::new(2, 3);
        let b = Span::new(7, 4);
        assert_eq!(a.merge(&b), Span::new(2, 9));
    }
}
