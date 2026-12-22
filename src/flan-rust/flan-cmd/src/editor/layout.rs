//! Screen-row layout of a multi-line entry with prompts (`> ` and `| `),
//! grapheme-cluster wrapping, tab expansion, and cursor placement.
//!
//! Ported from `src/flan-js/session-editor/private/EntryLayout.js`.

use super::cells::{cells_of, tab_at};

/// Minimum number of columns laid out for (room for a prompt and a wide glyph).
pub const MIN_COLUMNS: usize = 4;

/// One laid-out screen row.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EntryRow {
    pub text: String,
    pub width: usize,
    pub goes_on: bool,
}

/// Cursor coordinates within an [`EntryLayout`].
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct CursorPos {
    pub row: usize,
    pub column: usize,
}

/// Laid-out rows and cursor position for an entry at a given terminal width.
#[derive(Clone, Debug)]
pub struct EntryLayout {
    pub rows: Vec<EntryRow>,
    pub cursor: CursorPos,
}

impl EntryLayout {
    pub fn new(text: &str, cursor: usize, columns: usize) -> Self {
        let columns = columns.max(MIN_COLUMNS);
        let mut layout = Self {
            rows: Vec::new(),
            cursor: CursorPos::default(),
        };

        let mut start = 0usize;
        for line in text.split('\n') {
            let prompt = if start == 0 { "> " } else { "| " };
            let rel_cursor = if cursor >= start && cursor <= start + line.len() {
                Some(cursor - start)
            } else {
                None
            };
            layout.add_line(line, prompt, rel_cursor, columns);
            start += line.len() + 1;
        }

        layout
    }

    fn add_line(&mut self, line: &str, prompt: &str, cursor: Option<usize>, columns: usize) {
        let mut row = EntryRow {
            text: prompt.to_string(),
            width: prompt.len(),
            goes_on: false,
        };
        let mut at = 0usize;

        for cell in cells_of(line) {
            let is_tab = cell.text == "\t";
            let needed = if is_tab { 1 } else { cell.width };

            if row.width + needed > columns {
                row.goes_on = true;
                self.rows.push(row);
                row = EntryRow {
                    text: String::new(),
                    width: 0,
                    goes_on: false,
                };
            }

            if cursor == Some(at) {
                self.cursor = CursorPos {
                    row: self.rows.len(),
                    column: row.width,
                };
            }

            let (shown, width) = if is_tab {
                let tab = tab_at(row.width, columns);
                (tab.shown, tab.width)
            } else {
                (cell.shown, cell.width)
            };

            row.text.push_str(&shown);
            row.width += width;

            // A cursor within a cell (after an insertion that joined with the
            // preceding cluster) is placed right after the cell.
            if let Some(c) = cursor
                && c > at
                && c < at + cell.text.len()
            {
                self.cursor = CursorPos {
                    row: self.rows.len(),
                    column: row.width,
                };
            }

            at += cell.text.len();
        }

        if cursor == Some(at) {
            if row.width == columns {
                // A terminal has no column past the last one, so place the
                // cursor where the next character would go.
                row.goes_on = true;
                self.rows.push(row);
                row = EntryRow {
                    text: String::new(),
                    width: 0,
                    goes_on: false,
                };
            }
            self.cursor = CursorPos {
                row: self.rows.len(),
                column: row.width,
            };
        }

        self.rows.push(row);
    }
}
