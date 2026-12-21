//! Span-based output stream shared by the FVAL1 and `debug` writers.

/// Classification of an emitted output token, matching the kinds defined in
/// `docs/manual/formats/styled-output.md`.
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
    /// `#0x`, `#base64`, `#quant`, or `hole`.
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
    /// All 18 span kinds in definition order.
    pub const ALL: &[Self] = &[
        Self::Punctuation,
        Self::Delimiter,
        Self::Key,
        Self::String,
        Self::Int,
        Self::Float,
        Self::Boolean,
        Self::Null,
        Self::Type,
        Self::Keyword,
        Self::Blob,
        Self::Symbol,
        Self::Prefix,
        Self::Indent,
        Self::Whitespace,
        Self::Continuation,
        Self::RightMargin,
        Self::Border,
    ];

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
