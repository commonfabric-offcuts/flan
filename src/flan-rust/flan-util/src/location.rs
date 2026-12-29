//! Source locations, code-point spans, and 1-based line/column tracking.
//!
//! Follows the manual's line-break rule: `\n`, `\r`, and `\r\n` each count as
//! one line break, and columns are 1-based counts of Unicode code points.

use std::fmt;

use crate::flan_string::FlanStringAtom;
use crate::message_text::visible_of_string;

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

/// A source span in code-point offsets, matching `docs/flan/ast/spans.md`
/// (`type Span = { path :: ?String, start :: ?Int, length :: ?Int }`).
#[derive(Clone, Debug, Default, Eq, PartialEq, Hash)]
pub struct Span {
    /// Optional source path (e.g., `"(program)"`, `"(stdin)"`, `"(entry #1)"`).
    pub path: Option<FlanStringAtom>,
    /// Optional 0-based start offset in Unicode code points.
    pub start: Option<usize>,
    /// Optional length of the span in Unicode code points.
    pub length: Option<usize>,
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

    /// Creates a tally starting at the given 1-based line, 1-based column, and
    /// preceding-`\r` state.
    pub const fn starting_at(line: usize, column: usize, after_cr: bool) -> Self {
        Self {
            line,
            column,
            after_cr,
        }
    }

    /// Returns whether the most recently tallied character was `\r`.
    pub const fn after_cr(&self) -> bool {
        self.after_cr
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

/// Formats a [`Span`] as an error location string, the path in it being the span's own.
///
/// * With the `text` of the source which the span is in: `<path>:<line>:<column>` (or
///   `<line>:<column>` if the span has no path), plus `-<end_column>` on the same line or
///   `-<end_line>:<end_column>` across lines when `span.length` is `Some(n)` with `n > 1`.
/// * Otherwise: `<path>@<start>+<length>` (omitting `+<length>` when `length` is `None` or
///   `Some(0)`).
/// * With no `start`: the path alone, or `None` if there isn't one.
///
/// `text_path` is the path of the source which `text` is of, and a span with another path,
/// or with none, isn't in it. With no `text_path`, every span is taken to be in `text`.
pub fn format_span_location(
    text: Option<&str>,
    text_path: Option<&FlanStringAtom>,
    span: &Span,
) -> Option<String> {
    let where_path = span.path.as_deref().map(visible_of_string);
    let length = span.length.unwrap_or(0);
    let Some(start_index) = span.start else {
        return where_path;
    };

    let is_in_text = text_path.is_none() || (span.path.as_ref() == text_path);
    let Some(text) = text.filter(|_| is_in_text) else {
        let prefix = where_path.unwrap_or_default();
        return Some(if length > 0 {
            format!("{prefix}@{start_index}+{length}")
        } else {
            format!("{prefix}@{start_index}")
        });
    };

    let start = position_of(text, start_index);
    let head = match where_path {
        Some(p) => format!("{p}:{}:{}", start.line, start.column),
        None => format!("{}:{}", start.line, start.column),
    };

    if length <= 1 {
        return Some(head);
    }

    let end = position_of(text, start_index + length - 1);
    if end.line == start.line {
        Some(format!("{head}-{}", end.column))
    } else {
        Some(format!("{head}-{}:{}", end.line, end.column))
    }
}

#[cfg(test)]
mod tests {
    use crate::FlanStringAtomBuf;

    use super::{FlanStringAtom, LineCol, LineTally, Span, format_span_location, position_of};

    #[test]
    fn line_tally_handles_all_line_break_forms() {
        let mut tally = LineTally::new();
        tally.add_str("ab\ncd\r\nef\rgh");
        assert_eq!(tally.position(), LineCol::new(4, 3));
        assert!(!tally.after_cr);
    }

    #[test]
    fn line_tally_handles_split_crlf() {
        let mut tally = LineTally::new();
        tally.add_str("abc\r");
        assert_eq!(tally.position(), LineCol::new(2, 1));
        assert!(tally.after_cr);

        tally.add_str("\ndef");
        assert_eq!(tally.position(), LineCol::new(2, 4));
        assert!(!tally.after_cr);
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
        let mk = |path: &str, start, length| Span {
            path: Some(FlanStringAtom::from(path)),
            start: Some(start),
            length: Some(length),
        };
        assert_eq!(
            format_span_location(
                Some(text),
                Some(&FlanStringAtom::from("prog.flan")),
                &mk("prog.flan", 0, 1)
            ),
            Some("prog.flan:1:1".to_string())
        );
        assert_eq!(
            format_span_location(
                Some(text),
                Some(&FlanStringAtom::from("prog.flan")),
                &mk("prog.flan", 6, 6)
            ),
            Some("prog.flan:2:1-6".to_string())
        );
        assert_eq!(
            format_span_location(
                Some(text),
                Some(&FlanStringAtom::from("prog.flan")),
                &mk("prog.flan", 2, 6)
            ),
            Some("prog.flan:1:3-2:2".to_string())
        );
        assert_eq!(
            format_span_location(None, None, &mk("stdin", 3, 7)),
            Some("stdin@3+7".to_string())
        );
        let start_only = Span {
            path: None,
            start: Some(3),
            length: None,
        };
        assert_eq!(
            format_span_location(None, None, &start_only),
            Some("@3".to_string())
        );
        assert_eq!(
            format_span_location(Some(text), None, &start_only),
            Some("1:4".to_string())
        );
        let path_only = Span {
            path: Some(FlanStringAtom::from("prog.flan")),
            ..Span::default()
        };
        assert_eq!(
            format_span_location(
                Some(text),
                Some(&FlanStringAtom::from("prog.flan")),
                &path_only
            ),
            Some("prog.flan".to_string())
        );
        assert_eq!(
            format_span_location(
                Some(text),
                Some(&FlanStringAtom::from("prog.flan")),
                &Span::default()
            ),
            None
        );
    }

    #[test]
    fn keeps_a_surrogate_of_a_path() {
        let path_of = |code_point| {
            let mut path = FlanStringAtomBuf::from("a");
            path.push_code_point(code_point).expect("a code point");
            path.into_atom()
        };
        let span = Span {
            path: Some(path_of(0xd800)),
            start: Some(1),
            length: Some(1),
        };
        let location_in = |path| format_span_location(Some("abc"), Some(&path), &span);
        assert_eq!(
            location_in(path_of(0xd800)).as_deref(),
            Some("a\\u{d800}:1:2")
        );
        // Another surrogate makes it the path of another source.
        assert_eq!(
            location_in(path_of(0xd801)).as_deref(),
            Some("a\\u{d800}@1+1")
        );
    }

    #[test]
    fn locates_a_span_of_another_source_by_code_points() {
        let text = "first\nsecond line";
        let other = Span {
            path: Some(FlanStringAtom::from("b.flan")),
            start: Some(0),
            length: Some(1),
        };
        assert_eq!(
            format_span_location(Some(text), Some(&FlanStringAtom::from("a.flan")), &other),
            Some("b.flan@0+1".to_string())
        );
        let pathless = Span {
            path: None,
            start: Some(7),
            length: Some(3),
        };
        assert_eq!(
            format_span_location(Some(text), Some(&FlanStringAtom::from("a.flan")), &pathless),
            Some("@7+3".to_string())
        );
    }
}
