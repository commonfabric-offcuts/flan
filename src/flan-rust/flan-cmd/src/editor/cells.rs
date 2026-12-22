//! Division of an entry line into display cells (grapheme clusters via
//! `flan::text_width::cells`, tabs expanded to 8-column stops, and other
//! control characters rendered as `^X`).
//!
//! Ported from `src/flan-js/session-editor/private/EntryCells.js`.

use std::borrow::Cow;

/// Number of columns between tab stops.
pub const TAB_WIDTH: usize = 8;

/// One indivisible editing and rendering unit of a line.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EntryCell<'a> {
    /// Slice of the underlying entry text.
    pub text: &'a str,
    /// What is written to the terminal for this cell.
    pub shown: Cow<'a, str>,
    /// Display width in monospace columns.
    pub width: usize,
}

/// Visits each [`EntryCell`] of a single line (containing no `\n`) without
/// allocating an intermediate `Vec`.
///
/// Control characters (`\p{Cc}`) become individual cells: `\t` gets the default
/// tab width (`8`, refined by [`tab_at`] during layout) and every other control
/// character renders as `^` followed by `(code & 0x7f) ^ 0x40`. Non-control
/// runs are segmented into grapheme clusters with `flan::text_width::cells`.
pub fn for_each_cell<'a, F: FnMut(EntryCell<'a>)>(line: &'a str, mut f: F) {
    let mut run_start = 0usize;

    for (idx, ch) in line.char_indices() {
        if ch.is_control() {
            if idx > run_start {
                for_each_non_control(&line[run_start..idx], &mut f);
            }
            let end = idx + ch.len_utf8();
            f(cell_of_control(&line[idx..end], ch));
            run_start = end;
        }
    }

    if run_start < line.len() {
        for_each_non_control(&line[run_start..], &mut f);
    }
}

/// Splits a single line (containing no `\n`) into [`EntryCell`] units.
pub fn cells_of(line: &str) -> Vec<EntryCell<'_>> {
    let mut result = Vec::new();
    for_each_cell(line, |cell| result.push(cell));
    result
}

/// Builds a tab's cell at `column` on a screen of `columns` columns (never
/// wrapping onto the next row).
pub fn tab_at(column: usize, columns: usize) -> EntryCell<'static> {
    let width = (TAB_WIDTH - (column % TAB_WIDTH)).min(columns.saturating_sub(column));
    EntryCell {
        text: "\t",
        shown: Cow::Owned(" ".repeat(width)),
        width,
    }
}

fn for_each_non_control<'a, F: FnMut(EntryCell<'a>)>(run: &'a str, f: &mut F) {
    for cell in flan::text_width::cells(run) {
        f(EntryCell {
            text: cell.text,
            shown: Cow::Borrowed(cell.text),
            width: cell.width,
        });
    }
}

fn cell_of_control<'a>(slice: &'a str, ch: char) -> EntryCell<'a> {
    if ch == '\t' {
        return tab_at(0, TAB_WIDTH);
    }

    // `^@` through `^_`, `^?` for DEL, and the same for C1 controls as for the
    // C0 control with the same low 7 bits.
    let code = (ch as u32) & 0x7f;
    let printable = char::from((code ^ 0x40) as u8);
    let shown = format!("^{printable}");
    EntryCell {
        text: slice,
        shown: Cow::Owned(shown),
        width: 2,
    }
}
