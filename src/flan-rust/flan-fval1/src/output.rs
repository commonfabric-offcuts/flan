//! Span-based output stream shared by the FVAL1 and `debug` writers.

/// Classification of an emitted output token, matching the kinds defined in
/// `docs/formats/styled-output.md`.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd, Hash)]
pub enum SpanKind {
    /// `,`, `:`, or `*` in `hole * N`.
    Punctuation,
    /// `[`, `]`, `{`, `}`, `(`, `)`.
    Delimiter,
    /// A record key or message keyword name.
    Key,
    /// A string literal or line of a multi-line string.
    String,
    /// An `int` literal or hole-run count.
    Int,
    /// A `float` literal.
    Float,
    /// `true` or `false`.
    Boolean,
    /// `null` or `undefined`.
    Null,
    /// A pickle tag, hash tag, quant unit, or message name.
    Type,
    /// `#0x`, `#base64`, `#char`, `#quant`, or `hole`.
    Keyword,
    /// Hex or base64url digits of a `blob` or `hash`.
    Blob,
    /// A `symbol` literal (`@name` or `@"..."`).
    Symbol,
    /// The `fval1:` format prefix.
    Prefix,
    /// Leading line indentation spaces.
    Indent,
    /// Inter-token spaces.
    Whitespace,
    /// Wrapped line continuation `\`.
    Continuation,
    /// Trailing right-margin padding spaces.
    RightMargin,
    /// Outer border spaces.
    Border,
}

impl SpanKind {
    /// Returns the camelCase span kind name used in palette records.
    pub const fn name(self) -> &'static str {
        match self {
            Self::Punctuation => "punctuation",
            Self::Delimiter => "delimiter",
            Self::Key => "key",
            Self::String => "string",
            Self::Int => "int",
            Self::Float => "float",
            Self::Boolean => "boolean",
            Self::Null => "null",
            Self::Type => "type",
            Self::Keyword => "keyword",
            Self::Blob => "blob",
            Self::Symbol => "symbol",
            Self::Prefix => "prefix",
            Self::Indent => "indent",
            Self::Whitespace => "whitespace",
            Self::Continuation => "continuation",
            Self::RightMargin => "rightMargin",
            Self::Border => "border",
        }
    }

    /// Parses a camelCase span kind name as used in palette records.
    pub fn from_name(name: &str) -> Option<Self> {
        match name {
            "punctuation" => Some(Self::Punctuation),
            "delimiter" => Some(Self::Delimiter),
            "key" => Some(Self::Key),
            "string" => Some(Self::String),
            "int" => Some(Self::Int),
            "float" => Some(Self::Float),
            "boolean" => Some(Self::Boolean),
            "null" => Some(Self::Null),
            "type" => Some(Self::Type),
            "keyword" => Some(Self::Keyword),
            "blob" => Some(Self::Blob),
            "symbol" => Some(Self::Symbol),
            "prefix" => Some(Self::Prefix),
            "indent" => Some(Self::Indent),
            "whitespace" => Some(Self::Whitespace),
            "continuation" => Some(Self::Continuation),
            "rightMargin" => Some(Self::RightMargin),
            "border" => Some(Self::Border),
            _ => None,
        }
    }
}

/// A single styled output span.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OutputSpan {
    /// The kind of span.
    pub kind: SpanKind,
    /// The emitted text.
    pub text: String,
}

impl OutputSpan {
    /// Creates a new [`OutputSpan`].
    pub fn new(kind: SpanKind, text: impl Into<String>) -> Self {
        Self {
            kind,
            text: text.into(),
        }
    }
}

/// Target that receives spans and line breaks from a value writer.
pub trait OutputSink {
    /// Emits a span of `kind` holding `text`.
    fn emit(&mut self, kind: SpanKind, text: &str);

    /// Emits a line break followed by `indent` (if non-empty, as
    /// [`SpanKind::Indent`]).
    fn newline(&mut self, indent: &str);

    /// Returns `true` when the sink has stopped accepting output (for example,
    /// after an I/O write error or output length limit), allowing writers to
    /// halt traversal immediately.
    fn should_stop(&self) -> bool {
        false
    }
}

/// An [`OutputSink`] that collects plain unstyled text into a [`String`].
#[derive(Clone, Debug, Default)]
pub struct TextSink {
    text: String,
}

impl TextSink {
    /// Creates an empty [`TextSink`].
    pub fn new() -> Self {
        Self {
            text: String::new(),
        }
    }

    /// Consumes the sink and returns the collected text.
    pub fn into_string(self) -> String {
        self.text
    }

    /// Borrows the collected text.
    pub fn as_str(&self) -> &str {
        &self.text
    }
}

impl OutputSink for TextSink {
    fn emit(&mut self, _kind: SpanKind, text: &str) {
        self.text.push_str(text);
    }

    fn newline(&mut self, indent: &str) {
        self.text.push('\n');
        self.text.push_str(indent);
    }
}

/// An [`OutputSink`] that collects [`OutputSpan`]s (with newlines represented as
/// [`SpanKind::Whitespace`] `"\n"` followed by optional [`SpanKind::Indent`]).
#[derive(Clone, Debug, Default)]
pub struct SpanSink {
    spans: Vec<OutputSpan>,
}

impl SpanSink {
    /// Creates an empty [`SpanSink`].
    pub fn new() -> Self {
        Self { spans: Vec::new() }
    }

    /// Consumes the sink and returns the collected spans.
    pub fn into_spans(self) -> Vec<OutputSpan> {
        self.spans
    }

    /// Borrows the collected spans.
    pub fn spans(&self) -> &[OutputSpan] {
        &self.spans
    }
}

impl OutputSink for SpanSink {
    fn emit(&mut self, kind: SpanKind, text: &str) {
        if !text.is_empty() {
            self.spans.push(OutputSpan::new(kind, text));
        }
    }

    fn newline(&mut self, indent: &str) {
        self.spans.push(OutputSpan::new(SpanKind::Whitespace, "\n"));
        if !indent.is_empty() {
            self.spans.push(OutputSpan::new(SpanKind::Indent, indent));
        }
    }
}

/// Which whole-text limit stopped a [`LimitSink`].
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LimitHit {
    /// Stopped by `maxText` (code points).
    Text(usize),
    /// Stopped by `maxLines` (lines).
    Lines(usize),
}

enum HeldSpan {
    Emit(SpanKind, String),
    Newline(String),
}

/// An [`OutputSink`] wrapper that forwards whole spans up to a code-point
/// (`maxText`) and/or line (`maxLines`) limit, holding trailing whitespace and
/// indentation until the next content span so nothing cut ends with whitespace.
///
/// Once a limit is reached, [`OutputSink::should_stop`] returns `true` and
/// further emissions are ignored. Call [`LimitSink::finish_with_mark`] after
/// the writer finishes to flush any trailing whitespace (when within limits) or
/// emit the `... cut at <n> characters/lines` marker into the inner sink.
pub struct LimitSink<'a> {
    inner: &'a mut dyn OutputSink,
    max_text: Option<usize>,
    max_lines: Option<usize>,
    room: usize,
    line_room: usize,
    held: Vec<HeldSpan>,
    held_len: usize,
    held_lines: usize,
    is_empty: bool,
    hit: Option<LimitHit>,
}

impl<'a> LimitSink<'a> {
    /// Wraps `inner` with optional whole-text code-point (`max_text`) and line
    /// (`max_lines`) limits. Each `Some(n)` must be a positive integer (`>= 1`).
    pub fn new(
        inner: &'a mut dyn OutputSink,
        max_text: Option<usize>,
        max_lines: Option<usize>,
    ) -> Self {
        debug_assert!(max_text.is_none_or(|n| n >= 1));
        debug_assert!(max_lines.is_none_or(|n| n >= 1));
        Self {
            inner,
            max_text,
            max_lines,
            room: max_text.unwrap_or(usize::MAX),
            line_room: max_lines.map_or(usize::MAX, |n| n.saturating_sub(1)),
            held: Vec::new(),
            held_len: 0,
            held_lines: 0,
            is_empty: true,
            hit: None,
        }
    }

    /// Returns `true` if no non-whitespace content has been forwarded yet.
    pub fn is_empty(&self) -> bool {
        self.is_empty
    }

    /// Returns which limit stopped the sink, if any.
    pub fn hit(&self) -> Option<LimitHit> {
        self.hit
    }

    /// Flushes any trailing held whitespace (checking it against the limits)
    /// without emitting a cut marker.
    pub fn end(&mut self) {
        if self.hit.is_none() && !self.inner.should_stop() {
            let _ = self.take(0, 0);
        }
    }

    /// Finalizes the limited write, flushing any trailing held whitespace when
    /// within limits or emitting the `debug` cut marker (`... cut at ...`) as a
    /// [`SpanKind::Keyword`] span when a limit was reached and the inner sink
    /// did not itself stop (for example, on interrupt or write failure).
    pub fn finish_with_mark(mut self, indented: bool) {
        self.end();
        let Some(hit) = self.hit else {
            return;
        };
        if self.inner.should_stop() {
            return;
        }
        if indented && !self.is_empty {
            self.inner.newline("");
        }
        let (count, unit) = match hit {
            LimitHit::Text(n) => (n, "character"),
            LimitHit::Lines(n) => (n, "line"),
        };
        let plural = if count == 1 { "" } else { "s" };
        let space = if indented { " " } else { "" };
        let mark = format!("...{space}cut at {count} {unit}{plural}");
        self.inner.emit(SpanKind::Keyword, &mark);
    }

    fn take(&mut self, len: usize, lines: usize) -> bool {
        let total_len = self.held_len.saturating_add(len);
        let total_lines = self.held_lines.saturating_add(lines);

        if let Some(limit) = self.max_lines
            && total_lines > self.line_room
        {
            self.hit = Some(LimitHit::Lines(limit));
            self.held.clear();
            self.held_len = 0;
            self.held_lines = 0;
            return false;
        }
        if let Some(limit) = self.max_text
            && total_len > self.room
        {
            self.hit = Some(LimitHit::Text(limit));
            self.held.clear();
            self.held_len = 0;
            self.held_lines = 0;
            return false;
        }

        if self.max_text.is_some() {
            self.room -= total_len;
        }
        if self.max_lines.is_some() {
            self.line_room -= total_lines;
        }
        self.is_empty = false;

        for span in self.held.drain(..) {
            if self.inner.should_stop() {
                break;
            }
            match span {
                HeldSpan::Emit(kind, text) => self.inner.emit(kind, &text),
                HeldSpan::Newline(indent) => self.inner.newline(&indent),
            }
        }
        self.held_len = 0;
        self.held_lines = 0;
        !self.inner.should_stop()
    }
}

impl OutputSink for LimitSink<'_> {
    fn emit(&mut self, kind: SpanKind, text: &str) {
        if self.should_stop() {
            return;
        }
        if matches!(kind, SpanKind::Whitespace | SpanKind::Indent) {
            let len = text.chars().count();
            let lines = if kind == SpanKind::Whitespace {
                text.bytes().filter(|&b| b == b'\n').count()
            } else {
                0
            };
            self.held.push(HeldSpan::Emit(kind, text.to_string()));
            self.held_len = self.held_len.saturating_add(len);
            self.held_lines = self.held_lines.saturating_add(lines);
        } else {
            let len = text.chars().count();
            if self.take(len, 0) {
                self.inner.emit(kind, text);
            }
        }
    }

    fn newline(&mut self, indent: &str) {
        if self.should_stop() {
            return;
        }
        self.held.push(HeldSpan::Newline(indent.to_string()));
        self.held_len = self
            .held_len
            .saturating_add(1)
            .saturating_add(indent.chars().count());
        self.held_lines = self.held_lines.saturating_add(1);
    }

    fn should_stop(&self) -> bool {
        self.hit.is_some() || self.inner.should_stop()
    }
}

#[cfg(test)]
mod tests {
    use super::{LimitHit, LimitSink, OutputSink, SpanKind, SpanSink, TextSink};

    fn write_sample(sink: &mut dyn OutputSink) {
        sink.emit(SpanKind::Key, "ab");
        sink.emit(SpanKind::Punctuation, ":");
        sink.emit(SpanKind::Whitespace, " ");
        sink.emit(SpanKind::Int, "12");
        sink.newline("  ");
        sink.emit(SpanKind::Blob, "0011");
        sink.emit(SpanKind::Whitespace, " ");
        sink.emit(SpanKind::Blob, "2233");
        sink.newline("  ");
        sink.emit(SpanKind::Blob, "4455");
        sink.emit(SpanKind::Whitespace, " ");
        sink.emit(SpanKind::Blob, "66");
        sink.newline("");
        sink.emit(SpanKind::Delimiter, "]");
    }

    const SAMPLE: &str = "ab: 12\n  0011 2233\n  4455 66\n]";

    fn limited(
        max_text: Option<usize>,
        max_lines: Option<usize>,
        write: impl FnOnce(&mut dyn OutputSink),
    ) -> (String, Option<LimitHit>) {
        let mut out = TextSink::new();
        let hit = {
            let mut sink = LimitSink::new(&mut out, max_text, max_lines);
            write(&mut sink);
            sink.end();
            sink.hit()
        };
        (out.into_string(), hit)
    }

    #[test]
    fn passes_text_within_limits_unchanged() {
        for limit in [SAMPLE.len(), SAMPLE.len() + 1, 1000] {
            let mut direct = SpanSink::new();
            let mut through = SpanSink::new();
            write_sample(&mut direct);
            {
                let mut sink = LimitSink::new(&mut through, Some(limit), Some(4));
                write_sample(&mut sink);
                sink.end();
                assert_eq!(sink.hit(), None);
            }
            assert_eq!(through.into_spans(), direct.into_spans());
        }
    }

    #[test]
    fn stops_on_whole_spans_without_trailing_whitespace() {
        let wholes = [
            "",
            "ab",
            "ab:",
            "ab: 12",
            "ab: 12\n  0011",
            "ab: 12\n  0011 2233",
            "ab: 12\n  0011 2233\n  4455",
            "ab: 12\n  0011 2233\n  4455 66",
        ];
        for limit in 1..SAMPLE.len() {
            let expected = wholes.iter().rev().find(|t| t.len() <= limit).unwrap();
            assert_eq!(
                limited(Some(limit), None, write_sample),
                ((*expected).to_string(), Some(LimitHit::Text(limit)))
            );
        }
    }

    #[test]
    fn counts_code_points_and_lines_and_prefers_lines_on_tie() {
        let write_emoji = |sink: &mut dyn OutputSink| {
            sink.emit(SpanKind::String, "\"\u{1f600}\u{1f601}\"");
            sink.emit(SpanKind::Punctuation, ",");
        };
        assert_eq!(limited(Some(5), None, write_emoji).1, None);
        assert_eq!(
            limited(Some(4), None, write_emoji),
            (
                "\"\u{1f600}\u{1f601}\"".to_string(),
                Some(LimitHit::Text(4))
            )
        );
        assert_eq!(
            limited(Some(3), None, write_emoji),
            (String::new(), Some(LimitHit::Text(3)))
        );

        let lines: Vec<&str> = SAMPLE.split('\n').collect();
        assert_eq!(
            limited(None, Some(lines.len()), write_sample),
            (SAMPLE.to_string(), None)
        );
        for max in 1..lines.len() {
            assert_eq!(
                limited(None, Some(max), write_sample),
                (lines[..max].join("\n"), Some(LimitHit::Lines(max)))
            );
        }

        // Second line ends at 18 code points; tie prefers lines.
        assert_eq!(
            limited(Some(17), Some(2), write_sample),
            ("ab: 12\n  0011".to_string(), Some(LimitHit::Text(17)))
        );
        assert_eq!(
            limited(Some(18), Some(2), write_sample),
            ("ab: 12\n  0011 2233".to_string(), Some(LimitHit::Lines(2)))
        );
    }

    #[test]
    fn counts_emitted_newline_and_indent_spans_as_whitespace() {
        let write = |sink: &mut dyn OutputSink| {
            sink.emit(SpanKind::Delimiter, "[");
            sink.emit(SpanKind::Whitespace, "\n");
            sink.emit(SpanKind::Indent, "  ");
            sink.emit(SpanKind::Int, "1");
            sink.emit(SpanKind::Whitespace, "\n");
            sink.emit(SpanKind::Delimiter, "]");
        };
        assert_eq!(
            limited(None, Some(1), write),
            ("[".to_string(), Some(LimitHit::Lines(1)))
        );
        assert_eq!(
            limited(None, Some(2), write),
            ("[\n  1".to_string(), Some(LimitHit::Lines(2)))
        );
        assert_eq!(
            limited(Some(4), None, write),
            ("[".to_string(), Some(LimitHit::Text(4)))
        );
        assert_eq!(
            limited(Some(5), None, write),
            ("[\n  1".to_string(), Some(LimitHit::Text(5)))
        );
    }

    #[test]
    fn omits_cut_mark_when_inner_sink_stopped() {
        struct StoppingSink {
            text: String,
            stop_after: usize,
        }
        impl OutputSink for StoppingSink {
            fn emit(&mut self, _kind: SpanKind, text: &str) {
                if !self.should_stop() {
                    self.text.push_str(text);
                }
            }
            fn newline(&mut self, indent: &str) {
                if !self.should_stop() {
                    self.text.push('\n');
                    self.text.push_str(indent);
                }
            }
            fn should_stop(&self) -> bool {
                self.text.len() >= self.stop_after
            }
        }

        let mut inner = StoppingSink {
            text: String::new(),
            stop_after: 2,
        };
        let mut sink = LimitSink::new(&mut inner, Some(10), None);
        sink.emit(SpanKind::Int, "12");
        assert!(sink.should_stop());
        sink.emit(SpanKind::Int, "34567890123");
        sink.finish_with_mark(false);
        assert_eq!(inner.text, "12");
    }
}
