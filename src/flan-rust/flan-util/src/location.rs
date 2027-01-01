//! Source locations, code-point spans, and 1-based line/column tracking.
//!
//! Follows the manual's line-break rule: `\n`, `\r`, and `\r\n` each count as
//! one line break, and columns are 1-based counts of Unicode code points.

use std::borrow::Cow;
use std::fmt;
use std::sync::Mutex;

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
///
/// A program may make one whose numbers are up to 2^53 - 1, which isn't of any text, and a
/// `usize` may hold no more than 2^32 - 1, as on WASM.
#[derive(Clone, Debug, Default, Eq, PartialEq, Hash)]
pub struct Span {
    /// Optional source path (e.g., `"(program)"`, `"(stdin)"`, `"(entry #1)"`).
    pub path: Option<FlanStringAtom>,
    /// Optional 0-based start offset in Unicode code points.
    pub start: Option<u64>,
    /// Optional length of the span in Unicode code points.
    pub length: Option<u64>,
}

impl Span {
    /// Makes the span of a part of a text, with no path.
    pub fn of_text(start: usize, length: usize) -> Self {
        Self {
            path: None,
            start: Some(start as u64),
            length: Some(length as u64),
        }
    }

    /// Gets where the span starts, as an index into a text. One past the end of any text
    /// is as good as another, where a `usize` can't hold it.
    pub fn start_index(&self) -> Option<usize> {
        self.start.map(index_of)
    }

    /// Gets where the span ends, as an index into a text, if it has a start and a length.
    pub fn end_index(&self) -> Option<usize> {
        Some(index_of(self.start? + self.length?))
    }
}

/// Gets a count of code points as an index into a text.
fn index_of(count: u64) -> usize {
    usize::try_from(count).unwrap_or(usize::MAX)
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

/// Finds places in a text which are given as 0-based code-point indexes.
///
/// It goes through the text only as far as the places which it is asked for, and
/// keeps the count at regular places on the way. So however many it is asked for, it
/// goes through the text about once. If it's asked for none, it doesn't go through the
/// text at all.
#[derive(Debug)]
pub struct LineLocator<'a> {
    text: Cow<'a, str>,
    /// The byte offset and the count at each multiple of [`Self::MARK_SPACING`] code
    /// points after the start, as far as it has gone. They're in a `Mutex`, and not a
    /// `RefCell`, so that what holds a locator can be in an `Arc`, as an `Error` is.
    marks: Mutex<Vec<(usize, LineTally)>>,
}

impl<'a> LineLocator<'a> {
    /// How many code points each mark is past the one before.
    const MARK_SPACING: usize = 4096;

    /// Creates a locator of places in `text`.
    pub const fn new(text: &'a str) -> Self {
        Self::of(Cow::Borrowed(text))
    }

    /// Creates a locator of places in `text`, which it keeps.
    pub const fn of_owned(text: String) -> LineLocator<'static> {
        LineLocator::of(Cow::Owned(text))
    }

    const fn of(text: Cow<'a, str>) -> Self {
        Self {
            text,
            marks: Mutex::new(Vec::new()),
        }
    }

    /// Returns the whole text.
    pub fn text(&self) -> &str {
        &self.text
    }

    /// Returns the 1-based line and column of the code point at `index`, or those of
    /// the end of the text if it is past that.
    ///
    /// A `\r\n` pair counts as one line break, matching [`LineTally`] and the
    /// manual's line-break rule.
    pub fn position_of(&self, index: usize) -> LineCol {
        self.go_to(index).1.position()
    }

    /// Returns the text from the code point at `index` on, which is empty if it is
    /// past the end.
    pub fn text_from(&self, index: usize) -> &str {
        &self.text[self.go_to(index).0..]
    }

    /// Returns the byte offset of a code point, and the count of what is before it.
    fn go_to(&self, index: usize) -> (usize, LineTally) {
        let mut marks = self
            .marks
            .lock()
            .expect("nothing panics with the marks locked");
        let count = (index / Self::MARK_SPACING).min(marks.len());
        let (mut offset, mut tally) = match count {
            0 => (0, LineTally::new()),
            _ => marks[count - 1],
        };
        let mut at = count * Self::MARK_SPACING;
        for ch in self.text[offset..].chars() {
            if at == index {
                break;
            }
            tally.add_char(ch);
            offset += ch.len_utf8();
            at += 1;
            // This is past the last mark, since it would have started from a later one.
            if at.is_multiple_of(Self::MARK_SPACING) {
                marks.push((offset, tally));
            }
        }
        (offset, tally)
    }
}

/// Formats a [`Span`] as an error location string, the path in it being the span's own.
///
/// * With a `locator` of places in the text of the source which the span is in: `<path>:<line>:<column>` (or
///   `<line>:<column>` if the span has no path), plus `-<end_column>` on the same line or
///   `-<end_line>:<end_column>` across lines when `span.length` is `Some(n)` with `n > 1`.
/// * Otherwise: `<path>@<start>+<length>` (omitting `+<length>` when `length` is `None` or
///   `Some(0)`).
/// * With no `start`: the path alone, or `None` if there isn't one.
///
/// `text_path` is the path of the source which the locator is of, and a span with another
/// path, or with none, isn't in it. With no `text_path`, every span is taken to be in it.
pub fn format_span_location(
    locator: Option<&LineLocator<'_>>,
    text_path: Option<&FlanStringAtom>,
    span: &Span,
) -> Option<String> {
    let where_path = span.path.as_deref().map(visible_of_string);
    let length = span.length.unwrap_or(0);
    let Some(start_index) = span.start else {
        return where_path;
    };

    let is_in_text = text_path.is_none() || (span.path.as_ref() == text_path);
    let Some(locator) = locator.filter(|_| is_in_text) else {
        let prefix = where_path.unwrap_or_default();
        return Some(if length > 0 {
            format!("{prefix}@{start_index}+{length}")
        } else {
            format!("{prefix}@{start_index}")
        });
    };

    let start = locator.position_of(index_of(start_index));
    let head = match where_path {
        Some(p) => format!("{p}:{}:{}", start.line, start.column),
        None => format!("{}:{}", start.line, start.column),
    };

    if length <= 1 {
        return Some(head);
    }

    let end = locator.position_of(index_of(start_index + length - 1));
    if end.line == start.line {
        Some(format!("{head}-{}", end.column))
    } else {
        Some(format!("{head}-{}:{}", end.line, end.column))
    }
}

#[cfg(test)]
mod tests {
    use crate::FlanStringAtomBuf;

    use super::{FlanStringAtom, LineCol, LineLocator, LineTally, Span, format_span_location};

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
    fn a_span_of_more_than_any_text_is_past_its_end() {
        let most = (1 << 53) - 1;
        let span = Span {
            path: Some("p".into()),
            start: Some(most),
            length: Some(most),
        };
        assert_eq!(
            format_span_location(None, None, &span).as_deref(),
            Some("p@9007199254740991+9007199254740991")
        );
        assert_eq!(
            format_span_location(Some(&LineLocator::new("ab")), None, &span).as_deref(),
            Some("p:1:3-3")
        );
        assert!(span.start_index() >= Some(u32::MAX as usize));
        assert!(span.end_index() >= span.start_index());
        assert_eq!(Span::of_text(2, 3).end_index(), Some(5));
        assert_eq!(Span::default().end_index(), None);
    }

    #[test]
    fn locator_counts_code_points() {
        let locator = LineLocator::new("a😀b\r\nc");
        assert_eq!(locator.position_of(0), LineCol::new(1, 1));
        assert_eq!(locator.position_of(1), LineCol::new(1, 2));
        assert_eq!(locator.position_of(2), LineCol::new(1, 3));
        assert_eq!(locator.position_of(3), LineCol::new(1, 4));
        assert_eq!(locator.position_of(5), LineCol::new(2, 1));
        assert_eq!(locator.text_from(1), "😀b\r\nc");
        assert_eq!(locator.text_from(5), "c");
        for past in [6, 7, 10_000] {
            assert_eq!(locator.position_of(past), LineCol::new(2, 2));
            assert_eq!(locator.text_from(past), "");
        }
    }

    #[test]
    fn locator_finds_each_place_in_a_long_text_in_any_order() {
        // The lines are of many lengths, with each kind of line break. The text is a few
        // times as long as what is between two marks.
        let mut text = String::new();
        for i in 0..1500 {
            text.push_str(&"x".repeat(i % 37));
            text.push_str(&"😀".repeat(if i % 5 == 0 { i % 11 } else { 0 }));
            text.push_str(["\n", "\r\n", "\r"][i % 3]);
        }
        let mut tally = LineTally::new();
        let mut places = Vec::new();
        for (offset, ch) in text.char_indices() {
            places.push((offset, tally.position()));
            tally.add_char(ch);
        }
        let count = places.len();
        assert!(count > 4 * LineLocator::MARK_SPACING);
        // In order, from the end, and from all over.
        for step in [1, count - 1, 7919] {
            let locator = LineLocator::new(&text);
            for i in 0..count * 2 {
                let index = (i * step) % count;
                let (offset, position) = places[index];
                assert_eq!(locator.position_of(index), position, "at {index}");
                assert_eq!(locator.text_from(index).len(), text.len() - offset);
            }
        }
    }

    #[test]
    fn formats_span_locations_with_and_without_source() {
        let locator = LineLocator::new("first\nsecond line");
        let mk = |path: &str, start, length| Span {
            path: Some(FlanStringAtom::from(path)),
            start: Some(start),
            length: Some(length),
        };
        assert_eq!(
            format_span_location(
                Some(&locator),
                Some(&FlanStringAtom::from("prog.flan")),
                &mk("prog.flan", 0, 1)
            ),
            Some("prog.flan:1:1".to_string())
        );
        assert_eq!(
            format_span_location(
                Some(&locator),
                Some(&FlanStringAtom::from("prog.flan")),
                &mk("prog.flan", 6, 6)
            ),
            Some("prog.flan:2:1-6".to_string())
        );
        assert_eq!(
            format_span_location(
                Some(&locator),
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
            format_span_location(Some(&locator), None, &start_only),
            Some("1:4".to_string())
        );
        let path_only = Span {
            path: Some(FlanStringAtom::from("prog.flan")),
            ..Span::default()
        };
        assert_eq!(
            format_span_location(
                Some(&locator),
                Some(&FlanStringAtom::from("prog.flan")),
                &path_only
            ),
            Some("prog.flan".to_string())
        );
        assert_eq!(
            format_span_location(
                Some(&locator),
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
        let locator = LineLocator::new("abc");
        let location_in = |path| format_span_location(Some(&locator), Some(&path), &span);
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
        let locator = LineLocator::new("first\nsecond line");
        let other = Span {
            path: Some(FlanStringAtom::from("b.flan")),
            start: Some(0),
            length: Some(1),
        };
        assert_eq!(
            format_span_location(
                Some(&locator),
                Some(&FlanStringAtom::from("a.flan")),
                &other
            ),
            Some("b.flan@0+1".to_string())
        );
        let pathless = Span {
            path: None,
            start: Some(7),
            length: Some(3),
        };
        assert_eq!(
            format_span_location(
                Some(&locator),
                Some(&FlanStringAtom::from("a.flan")),
                &pathless
            ),
            Some("@7+3".to_string())
        );
    }
}
