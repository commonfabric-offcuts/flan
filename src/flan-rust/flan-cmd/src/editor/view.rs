//! Terminal viewport renderer for an editable multi-line entry, including
//! sliding window over entries taller than the terminal, incremental ASCII
//! append fast path, and window-resize reflow tracking.
//!
//! Ported from `src/flan-js/session-editor/private/EntryView.js`.

use std::fmt::Write as _;

use super::layout::{EntryLayout, EntryRow, MIN_COLUMNS};

/// Screen dimensions reported by the terminal.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ScreenSize {
    pub columns: usize,
    pub rows: usize,
}

impl Default for ScreenSize {
    fn default() -> Self {
        Self {
            columns: 80,
            rows: 24,
        }
    }
}

/// Escape sequence that clears rows below the cursor's current row while
/// keeping the cursor on that row.
const CLEAR_BELOW: &str = "\r\n\x1b[J\x1b[A";

/// Stateful renderer tracking what was last drawn for the active entry.
#[derive(Default)]
pub struct EntryView {
    columns: usize,
    layout: Option<EntryLayout>,
    top: usize,
    shown: Vec<EntryRow>,
    is_over: bool,
}

impl EntryView {
    /// Clears the screen and resets view state so the next [`draw`] starts at
    /// row 0, column 0.
    pub fn clear_screen<W: FnMut(&str)>(&mut self, write: &mut W) {
        write("\x1b[H\x1b[2J");
        self.forget();
    }

    /// Draws `text` with `cursor` at `size`, replacing what was last drawn.
    /// `clean_prefix` is the longest byte prefix of `text` unmodified since
    /// the last draw, allowing unchanged leading rows to be reused in place.
    pub fn draw<W: FnMut(&str)>(
        &mut self,
        text: &str,
        cursor: usize,
        clean_prefix: usize,
        size: ScreenSize,
        write: &mut W,
    ) {
        let columns = size.columns.max(MIN_COLUMNS);
        let height = size.rows.max(1);

        if self.layout.is_some() && columns != self.columns {
            self.follow_resize(columns, write);
        }

        let prev_meta = self
            .layout
            .as_ref()
            .map(|l| (l.rows.len(), is_at_end(l), l.cursor.row));
        let layout = match self.layout.take() {
            Some(prev) => prev.update(text, cursor, clean_prefix, columns),
            None => EntryLayout::new(text, cursor, columns),
        };
        let top = self.top_for(&layout, height);
        let end = (top + height).min(layout.rows.len());
        let shown: Vec<EntryRow> = layout.rows[top..end].to_vec();

        if let Some(added) = self.added_by(prev_meta, &layout, top, &shown) {
            write(added);
        } else {
            let leaves_rows = self.is_over || shown.len() < self.shown.len();
            let mut out = String::new();
            self.push_to_top_from(&mut out, prev_meta.map(|m| m.2));
            push_text_of(&mut out, &shown, columns);
            if leaves_rows {
                out.push_str(CLEAR_BELOW);
            }
            push_to_cursor(&mut out, &layout, top, &shown, columns, leaves_rows);
            write(&out);
        }

        self.is_over = false;
        self.layout = Some(layout);
        self.columns = columns;
        self.top = top;
        self.shown = shown;
    }

    #[cfg(test)]
    pub fn last_laid_out_bytes(&self) -> usize {
        self.layout.as_ref().map_or(0, |l| l.laid_out_bytes)
    }

    #[cfg(test)]
    pub fn layout_for_test(&self) -> Option<&EntryLayout> {
        self.layout.as_ref()
    }

    /// Leaves the entire entry on screen with the cursor at column 0 of the row
    /// below it, then resets view state.
    pub fn finish<W: FnMut(&str)>(&mut self, write: &mut W) {
        let Some(layout) = self.layout.as_ref() else {
            return;
        };

        let mut out = String::new();
        if self.shown.len() < layout.rows.len() {
            self.push_to_top(&mut out);
            push_text_of(&mut out, &layout.rows, self.columns);
        } else if layout.cursor.row < layout.rows.len() - 1 {
            let down = layout.rows.len() - 1 - layout.cursor.row;
            let _ = write!(out, "\x1b[{down}B");
        }

        // A trailing empty row exists solely for the cursor, so `\r` alone
        // lands on the row below the entry.
        let last = layout
            .rows
            .last()
            .expect("EntryLayout has at least one row");
        if last.width == 0 {
            out.push('\r');
        } else {
            out.push_str("\r\n");
        }
        write(&out);
        self.forget();
    }

    fn added_by<'a>(
        &self,
        prev_meta: Option<(usize, bool, usize)>,
        layout: &EntryLayout,
        top: usize,
        shown: &'a [EntryRow],
    ) -> Option<&'a str> {
        let (prev_rows_len, prev_at_end, _) = prev_meta?;
        let last = shown.len().checked_sub(1)?;

        if top != self.top
            || self.shown.len() != shown.len()
            || layout.rows.len() != prev_rows_len
            || !prev_at_end
            || !is_at_end(layout)
            || !shown
                .iter()
                .enumerate()
                .all(|(i, r)| i == last || r.text == self.shown[i].text)
        {
            return None;
        }

        let before = self.shown[last].text.as_str();
        let after = shown[last].text.as_str();
        let suffix = after.strip_prefix(before)?;
        if suffix.bytes().all(|b| (0x20..=0x7e).contains(&b)) {
            Some(suffix)
        } else {
            None
        }
    }

    fn follow_resize<W: FnMut(&str)>(&mut self, columns: usize, write: &mut W) {
        let layout = self.layout.as_ref().expect("follow_resize requires layout");
        let mut above = 0usize;
        let mut width = 0usize;
        let rows_before_cursor = layout.cursor.row.saturating_sub(self.top);

        for row in self.shown.iter().take(rows_before_cursor) {
            width += row.width;
            if !row.goes_on {
                above += width.div_ceil(columns).max(1);
                width = 0;
            }
        }

        above += (width + layout.cursor.column) / columns;

        if above > 0 {
            let mut out = String::new();
            push_move_up(&mut out, above);
            write(&out);
        }
        self.layout = None;
        self.shown.clear();
        self.is_over = true;
    }

    fn forget(&mut self) {
        self.is_over = false;
        self.layout = None;
        self.shown.clear();
        self.top = 0;
    }

    fn top_for(&self, layout: &EntryLayout, height: usize) -> usize {
        let lowest = layout.rows.len().saturating_sub(height);
        let min_top = layout.cursor.row.saturating_add(1).saturating_sub(height);
        self.top.max(min_top).min(layout.cursor.row).min(lowest)
    }

    fn push_to_top(&self, out: &mut String) {
        self.push_to_top_from(out, self.layout.as_ref().map(|l| l.cursor.row));
    }

    fn push_to_top_from(&self, out: &mut String, cursor_row: Option<usize>) {
        let up = cursor_row.map_or(0, |r| r.saturating_sub(self.top));
        push_move_up(out, up);
        out.push('\r');
    }
}

fn is_at_end(layout: &EntryLayout) -> bool {
    let last = layout.rows.len() - 1;
    layout.cursor.row == last && layout.cursor.column == layout.rows[last].width
}

fn push_move_up(out: &mut String, count: usize) {
    if count > 0 {
        let _ = write!(out, "\x1b[{count}A");
    }
}

fn push_text_of(out: &mut String, rows: &[EntryRow], columns: usize) {
    for (i, row) in rows.iter().enumerate() {
        out.push_str(&row.text);
        if row.width < columns {
            out.push_str("\x1b[K");
        }
        if i + 1 < rows.len() && !(row.goes_on && row.width == columns && rows[i + 1].width != 0) {
            out.push_str("\r\n");
        }
    }
}

fn push_to_cursor(
    out: &mut String,
    layout: &EntryLayout,
    top: usize,
    shown: &[EntryRow],
    columns: usize,
    is_moved: bool,
) {
    if is_at_end(layout) && !is_moved {
        return;
    }

    let up = (top + shown.len() - 1).saturating_sub(layout.cursor.row);
    push_move_up(out, up);
    out.push('\r');
    let right = layout.cursor.column.min(columns - 1);
    if right > 0 {
        let _ = write!(out, "\x1b[{right}C");
    }
}
