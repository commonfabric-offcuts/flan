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

/// A source span in code-point offsets, matching `docs/manual/flan/ast/spans.md`
/// (`type Span = { path :: ?String, start :: ?Int, length :: ?Int }`).
#[derive(Clone, Debug, Default, Eq, PartialEq, Hash)]
pub struct Span {
    /// Optional source path (e.g., `"program"`, `"stdin"`, `"entry1"`).
    pub path: Option<String>,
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

#[cfg(test)]
mod tests {
    use super::{LineCol, LineTally, position_of};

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
}
