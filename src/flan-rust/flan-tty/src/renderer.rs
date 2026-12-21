//! ANSI SGR renderer with grapheme-aware column wrapping, hanging indentation,
//! right-margin padding, and outer border.
//!
//! Based on `src/flan-js/std-tty/export/AnsiRenderer.js` and
//! `src/flan-js/std-tty/private/{AnsiRendering,RenderedLine,PartCursor,LinePart}.js`.

use std::fmt::Write as _;

use flan_fval1::{OutputSink, OutputSpan, SpanKind};
use flan_text_width::{Cells, TextCell, display_width, is_printable_ascii};

use crate::palette::{Palette, PaletteKey, Style};

/// Narrowest finite output width in columns.
pub const MIN_WIDTH: usize = 50;

/// Widest finite output width in columns.
pub const MAX_WIDTH: usize = 10_000;

/// Default output width when a terminal reports no column count.
pub const DEFAULT_WIDTH: usize = 80;

/// Minimum remaining columns after a hanging indent; fewer resets to flush
/// left.
pub const HANGING_INDENT_MIN_ROOM: usize = 20;

/// Continuation marker placed at the end of wrapped lines.
pub const CONTINUATION_MARKER: &str = "\\";

/// ANSI SGR reset sequence written at the end of every styled span.
pub const RESET: &str = "\x1b[0m";

/// Output width for an [`AnsiRenderer`]: a finite column count or unlimited.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RenderWidth {
    /// Finite width in columns (`MIN_WIDTH..=MAX_WIDTH`).
    Columns(usize),
    /// Unlimited width (no wrapping, no right-margin padding, no border).
    Unlimited,
}

impl RenderWidth {
    /// Returns `true` iff `columns` is within `MIN_WIDTH..=MAX_WIDTH`.
    pub const fn is_in_range(columns: usize) -> bool {
        columns >= MIN_WIDTH && columns <= MAX_WIDTH
    }

    /// Returns `true` if this width is [`RenderWidth::Unlimited`].
    pub const fn is_unlimited(self) -> bool {
        matches!(self, Self::Unlimited)
    }

    /// Returns the column count if finite.
    pub const fn columns(self) -> Option<usize> {
        match self {
            Self::Columns(n) => Some(n),
            Self::Unlimited => None,
        }
    }
}

/// Renderer of [`OutputSpan`] streams into ANSI-styled, wrapped text.
#[derive(Clone, Debug)]
pub struct AnsiRenderer {
    palette: Palette,
    width: RenderWidth,
}

impl AnsiRenderer {
    /// Creates an [`AnsiRenderer`] for `palette` and `width`.
    ///
    /// Fails if `width` is out of `MIN_WIDTH..=MAX_WIDTH`, or if `width` is
    /// [`RenderWidth::Unlimited`] and `palette` has a `border` entry.
    pub fn new(palette: Palette, width: RenderWidth) -> Result<Self, String> {
        if let RenderWidth::Columns(cols) = width
            && !RenderWidth::is_in_range(cols)
        {
            return Err(format!(
                "`options.width` must be of type `integer from {MIN_WIDTH} through {MAX_WIDTH}` or `Infinity`."
            ));
        }
        if width.is_unlimited() && palette.has(PaletteKey::Kind(SpanKind::Border)) {
            return Err("A palette with a `border` entry needs a limited width.".to_string());
        }
        Ok(Self { palette, width })
    }

    /// Returns this renderer's palette.
    pub fn palette(&self) -> &Palette {
        &self.palette
    }

    /// Returns this renderer's width.
    pub const fn width(&self) -> RenderWidth {
        self.width
    }

    /// Builds the opening SGR sequence for a non-empty [`Style`].
    pub fn sequence_for(style: Style) -> String {
        let mut params: Vec<u8> = Vec::with_capacity(12);
        if style.bold() {
            params.push(1);
        }
        if style.dim() {
            params.push(2);
        }
        if let Some(fg) = style.color() {
            fg.push_sgr_params(true, &mut params);
        }
        if let Some(bg) = style.background() {
            bg.push_sgr_params(false, &mut params);
        }
        let mut seq = String::with_capacity(4 + params.len() * 4);
        seq.push_str("\x1b[");
        for (i, p) in params.iter().enumerate() {
            if i > 0 {
                seq.push(';');
            }
            let _ = write!(seq, "{p}");
        }
        seq.push('m');
        seq
    }

    /// Renders a sequence of [`OutputSpan`]s into a [`String`].
    pub fn render<'a>(&self, spans: impl IntoIterator<Item = &'a OutputSpan>) -> String {
        let mut out = String::new();
        {
            let mut rendering = AnsiRendering::new(self, |chunk| out.push_str(chunk));
            for span in spans {
                if span.text == "\n" {
                    rendering.newline();
                } else {
                    rendering.add(span.kind, &span.text);
                }
            }
            rendering.finish();
        }
        out
    }

    /// Starts a streaming rendering that invokes `write` for each emitted piece
    /// of text.
    pub fn start_rendering<'a, F: FnMut(&str)>(&'a self, write: F) -> AnsiRendering<'a, F> {
        AnsiRendering::new(self, write)
    }
}

#[derive(Clone, Copy)]
struct WrapStyle {
    continuation: Style,
    indent: Style,
}

/// Streaming state for a single [`AnsiRenderer`] rendering.
///
/// Implements [`OutputSink`] so value writers can stream directly into it.
pub struct AnsiRendering<'a, F: FnMut(&str)> {
    palette: &'a Palette,
    width: RenderWidth,
    border: Option<Style>,
    margin: Style,
    padded: bool,
    inner: Option<usize>,
    wrap: WrapStyle,
    write: F,
    line: RenderedLine,
    started: bool,
}

impl<'a, F: FnMut(&str)> AnsiRendering<'a, F> {
    /// Creates a new rendering session.
    pub fn new(renderer: &'a AnsiRenderer, write: F) -> Self {
        let palette = &renderer.palette;
        let border = if palette.has(PaletteKey::Kind(SpanKind::Border)) {
            Some(palette.style_for(SpanKind::Border))
        } else {
            None
        };
        let margin = palette.style_for(SpanKind::RightMargin);
        let padded = renderer.width.columns().is_some()
            && (border.is_some() || margin.background().is_some());
        let inner = renderer
            .width
            .columns()
            .map(|w| if border.is_some() { w - 2 } else { w });
        let wrap = WrapStyle {
            continuation: palette.style_for(SpanKind::Continuation),
            indent: palette.style_for(SpanKind::Indent),
        };
        Self {
            palette,
            width: renderer.width,
            border,
            margin,
            padded,
            inner,
            wrap,
            write,
            line: RenderedLine::new(),
            started: false,
        }
    }

    /// Appends a span (without newlines) to the line in progress.
    pub fn add(&mut self, kind: SpanKind, text: &str) {
        self.start();
        self.line.add(kind, self.palette.style_for(kind), text);
    }

    /// Ends the current line, writing its wrapped pieces followed by `\n`.
    pub fn newline(&mut self) {
        self.start();
        self.write_line();
        (self.write)("\n");
        self.line = RenderedLine::new();
    }

    /// Finishes the rendering, flushing the last line and bottom border (if
    /// any). Emits nothing if nothing was added.
    pub fn finish(mut self) {
        if !self.started {
            return;
        }
        self.write_line();
        if let Some(border) = self.border {
            let cols = self.width.columns().expect("border requires finite width");
            (self.write)("\n");
            let spaces = spaces_styled(border, cols);
            (self.write)(&spaces);
        }
    }

    fn start(&mut self) {
        if self.started {
            return;
        }
        self.started = true;
        if let Some(border) = self.border {
            let cols = self.width.columns().expect("border requires finite width");
            let spaces = spaces_styled(border, cols);
            (self.write)(&spaces);
            (self.write)("\n");
        }
    }

    fn write_line(&mut self) {
        let border = self.border;
        let inner = self.inner;
        let padded = self.padded;
        let margin = self.margin;
        let mut first = true;

        self.line.for_each_wrapped(inner, self.wrap, |piece| {
            if !first {
                (self.write)("\n");
            }
            first = false;

            if let Some(b) = border {
                let s = spaces_styled(b, 1);
                (self.write)(&s);
            }

            for part in &piece.parts {
                if part.style.is_empty() {
                    (self.write)(&part.text);
                } else {
                    let seq = AnsiRenderer::sequence_for(part.style);
                    (self.write)(&seq);
                    (self.write)(&part.text);
                    (self.write)(RESET);
                }
            }

            if padded
                && let Some(inner_cols) = inner
                && inner_cols > piece.columns
            {
                let s = spaces_styled(margin, inner_cols - piece.columns);
                (self.write)(&s);
            }

            if let Some(b) = border {
                let s = spaces_styled(b, 1);
                (self.write)(&s);
            }
        });
    }
}

impl<F: FnMut(&str)> OutputSink for AnsiRendering<'_, F> {
    fn emit(&mut self, kind: SpanKind, text: &str) {
        if text == "\n" {
            self.newline();
        } else if !text.is_empty() {
            self.add(kind, text);
        }
    }

    fn newline(&mut self, indent: &str) {
        AnsiRendering::newline(self);
        if !indent.is_empty() {
            self.add(SpanKind::Indent, indent);
        }
    }
}

fn spaces_styled(style: Style, count: usize) -> String {
    let spaces = " ".repeat(count);
    if style.is_empty() {
        spaces
    } else {
        format!("{}{spaces}{RESET}", AnsiRenderer::sequence_for(style))
    }
}

#[derive(Clone, Debug)]
struct LinePart {
    kind: SpanKind,
    style: Style,
    text: String,
    columns: usize,
}

impl LinePart {
    fn new(kind: SpanKind, style: Style, text: String) -> Self {
        let columns = display_width(&text);
        Self {
            kind,
            style,
            text,
            columns,
        }
    }

    fn with_columns(kind: SpanKind, style: Style, text: String, columns: usize) -> Self {
        Self {
            kind,
            style,
            text,
            columns,
        }
    }

    fn slice(&self, start: usize, end: usize, columns: usize) -> Self {
        if start == 0 && end == self.text.len() {
            self.clone()
        } else {
            Self::with_columns(
                self.kind,
                self.style,
                self.text[start..end].to_string(),
                columns,
            )
        }
    }
}

struct RenderedLine {
    parts: Vec<LinePart>,
    columns: usize,
}

impl RenderedLine {
    fn new() -> Self {
        Self {
            parts: Vec::new(),
            columns: 0,
        }
    }

    fn add(&mut self, kind: SpanKind, style: Style, text: &str) {
        if !text.is_empty() {
            self.add_part(LinePart::new(kind, style, text.to_string()));
        }
    }

    fn add_part(&mut self, part: LinePart) {
        if !part.text.is_empty() {
            self.columns += part.columns;
            self.parts.push(part);
        }
    }

    fn add_parts(&mut self, parts: Vec<LinePart>) {
        for p in parts {
            self.add_part(p);
        }
    }

    fn for_each_wrapped<G: FnMut(&RenderedLine)>(
        &self,
        width: Option<usize>,
        wrap: WrapStyle,
        mut emit: G,
    ) {
        let Some(width) = width else {
            emit(self);
            return;
        };
        if self.columns <= width {
            emit(self);
            return;
        }

        let hang_for = match self.parts.first() {
            Some(first) if first.kind == SpanKind::Indent => first.columns,
            _ => 0,
        };
        let hang = if width.saturating_sub(hang_for) < HANGING_INDENT_MIN_ROOM {
            0
        } else {
            hang_for
        };

        let mut rest = PartCursor::new(&self.parts, self.columns);
        let mut leading = true;

        loop {
            let mut line = RenderedLine::new();
            if !leading && hang > 0 {
                line.add_part(LinePart::with_columns(
                    SpanKind::Indent,
                    wrap.indent,
                    " ".repeat(hang),
                    hang,
                ));
            }

            let room = width - line.columns;
            if rest.columns <= room {
                line.add_parts(rest.take_all());
                emit(&line);
                return;
            }

            line.add_parts(rest.take(room - 1));
            line.add_part(LinePart::with_columns(
                SpanKind::Continuation,
                wrap.continuation,
                CONTINUATION_MARKER.to_string(),
                1,
            ));
            emit(&line);
            leading = false;
        }
    }
}

struct PartCursor<'a> {
    parts: &'a [LinePart],
    index: usize,
    offset: usize,
    ascii: Option<bool>,
    cells: Option<Cells<'a>>,
    pending: Option<TextCell<'a>>,
    passed: usize,
    columns: usize,
}

impl<'a> PartCursor<'a> {
    fn new(parts: &'a [LinePart], columns: usize) -> Self {
        Self {
            parts,
            index: 0,
            offset: 0,
            ascii: None,
            cells: None,
            pending: None,
            passed: 0,
            columns,
        }
    }

    fn take_all(&mut self) -> Vec<LinePart> {
        let mut taken = Vec::new();
        while self.index < self.parts.len() {
            taken.push(self.take_rest_of_part());
        }
        taken
    }

    fn take(&mut self, room: usize) -> Vec<LinePart> {
        let mut taken = Vec::new();
        let mut left = room;

        while self.index < self.parts.len() {
            let part = &self.parts[self.index];
            let rest = part.columns - self.passed;

            if rest <= left {
                taken.push(self.take_rest_of_part());
                left -= rest;
                continue;
            }

            let start = self.offset;
            let used = if self.is_ascii(part) {
                self.skip(left)
            } else {
                self.walk(part, left)
            };
            let end = self.offset;

            if end != start {
                taken.push(part.slice(start, end, used));
            }

            self.passed += used;
            self.columns -= used;
            break;
        }

        taken
    }

    fn take_rest_of_part(&mut self) -> LinePart {
        let part = &self.parts[self.index];
        let cols = part.columns - self.passed;
        let result = part.slice(self.offset, part.text.len(), cols);

        self.columns -= cols;
        self.index += 1;
        self.offset = 0;
        self.passed = 0;
        self.ascii = None;
        self.cells = None;
        self.pending = None;

        result
    }

    fn is_ascii(&mut self, part: &LinePart) -> bool {
        if let Some(a) = self.ascii {
            return a;
        }
        let a = is_printable_ascii(&part.text);
        self.ascii = Some(a);
        a
    }

    fn skip(&mut self, room: usize) -> usize {
        self.offset += room;
        room
    }

    fn walk(&mut self, part: &'a LinePart, room: usize) -> usize {
        let mut used = 0usize;
        loop {
            let cell = self.next_cell(part);
            match cell {
                None => return used,
                Some(c) if used + c.width > room => {
                    self.pending = Some(c);
                    return used;
                }
                Some(c) => {
                    used += c.width;
                    self.offset += c.text.len();
                }
            }
        }
    }

    fn next_cell(&mut self, part: &'a LinePart) -> Option<TextCell<'a>> {
        if let Some(p) = self.pending.take() {
            return Some(p);
        }
        let iter = self
            .cells
            .get_or_insert_with(|| flan_text_width::cells(&part.text));
        iter.next()
    }
}
