//! Screen-row layout of a multi-line entry with prompts (`> ` and `| `),
//! grapheme-cluster wrapping, tab expansion, and cursor placement.
//!
//! Ported from `src/flan-js/session-editor/private/EntryLayout.js`.

use super::cells::{for_each_cell, tab_at};

/// Minimum number of columns laid out for (room for a prompt and a wide glyph).
pub const MIN_COLUMNS: usize = 4;

/// One laid-out screen row.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EntryRow {
    pub text: String,
    pub width: usize,
    pub goes_on: bool,
    /// Byte offset in the entry text where this row begins.
    pub start_byte: usize,
    /// Whether this row begins a logical line (starts with `> ` or `| `).
    pub is_line_start: bool,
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
    /// Number of UTF-8 source bytes laid out during the most recent build or
    /// incremental update (exposed to unit tests to assert O(N) scaling).
    pub laid_out_bytes: usize,
}

impl EntryLayout {
    pub fn new(text: &str, cursor: usize, columns: usize) -> Self {
        let columns = columns.max(MIN_COLUMNS);
        let mut layout = Self {
            rows: Vec::new(),
            cursor: CursorPos::default(),
            laid_out_bytes: 0,
        };
        layout.layout_from(text, 0, true, cursor, columns);
        layout
    }

    /// Incrementally updates an existing layout for `text` at the same
    /// `columns`, reusing every row strictly before the modified/cursor region
    /// so appending chunks of a large paste runs in O(log R + |delta|) time.
    pub fn update(
        mut self,
        text: &str,
        cursor: usize,
        clean_prefix: usize,
        columns: usize,
    ) -> Self {
        let columns = columns.max(MIN_COLUMNS);
        let target = clean_prefix.min(cursor).min(text.len());

        // Binary-search for the rightmost row starting at or before `target`,
        // then step back at most two rows until we reach a row whose preceding
        // row cannot be affected by edits at `>= target`:
        // * a logical line start (`is_line_start`, preceded by `\n`), or
        // * a non-empty continuation row whose entire byte span lies before
        //   `target` (so its first cluster is unchanged and still forces the
        //   preceding row to wrap at the exact same byte).
        let upper = self.rows.partition_point(|r| r.start_byte <= target);
        let mut keep = None;
        let mut k = upper;
        while k > 0 {
            k -= 1;
            let row = &self.rows[k];
            let safe = (row.is_line_start && row.start_byte <= target)
                || (k + 1 < self.rows.len()
                    && self.rows[k + 1].start_byte <= target
                    && row.start_byte < self.rows[k + 1].start_byte);
            if safe {
                keep = Some(k);
                break;
            }
        }

        if let Some(k) = keep
            && k > 0
            && text.is_char_boundary(self.rows[k].start_byte)
        {
            let start_byte = self.rows[k].start_byte;
            let first_is_line_start = self.rows[k].is_line_start;
            self.rows.truncate(k);
            self.laid_out_bytes = 0;
            self.layout_from(text, start_byte, first_is_line_start, cursor, columns);
            return self;
        }

        Self::new(text, cursor, columns)
    }

    fn layout_from(
        &mut self,
        text: &str,
        start_byte: usize,
        first_is_line_start: bool,
        cursor: usize,
        columns: usize,
    ) {
        let tail = &text[start_byte..];
        self.laid_out_bytes += tail.len();

        let mut start = start_byte;
        let mut is_first_slice = true;
        for line in tail.split('\n') {
            let is_line_start = if is_first_slice {
                is_first_slice = false;
                first_is_line_start
            } else {
                true
            };
            let prompt = if !is_line_start {
                ""
            } else if start == 0 {
                "> "
            } else {
                "| "
            };
            let rel_cursor = if cursor >= start && cursor <= start + line.len() {
                Some(cursor - start)
            } else {
                None
            };
            self.add_line(line, prompt, start, is_line_start, rel_cursor, columns);
            start += line.len() + 1;
        }
    }

    fn add_line(
        &mut self,
        line: &str,
        prompt: &str,
        line_start: usize,
        is_line_start: bool,
        cursor: Option<usize>,
        columns: usize,
    ) {
        let mut row = EntryRow {
            text: prompt.to_string(),
            width: prompt.len(),
            goes_on: false,
            start_byte: line_start,
            is_line_start,
        };
        let mut at = 0usize;
        let bytes = line.as_bytes();

        while at < bytes.len() {
            // Fast path for runs of printable ASCII (`0x20..=0x7e`), which
            // always have display width 1 and never join with preceding bytes.
            // Stop 1 byte before a non-ASCII byte so a combining mark or ZWJ
            // following an ASCII character stays in the same grapheme cluster.
            let mut ascii_end = at;
            while ascii_end < bytes.len() && (0x20..=0x7e).contains(&bytes[ascii_end]) {
                ascii_end += 1;
            }
            if ascii_end < bytes.len() && bytes[ascii_end] >= 0x80 && ascii_end > at {
                ascii_end -= 1;
            }

            if ascii_end > at {
                let mut pos = at;
                while pos < ascii_end {
                    if row.width == columns {
                        row.goes_on = true;
                        self.rows.push(row);
                        row = EntryRow {
                            text: String::new(),
                            width: 0,
                            goes_on: false,
                            start_byte: line_start + pos,
                            is_line_start: false,
                        };
                    }
                    let room = columns - row.width;
                    let take = room.min(ascii_end - pos);
                    if let Some(c) = cursor
                        && c >= pos
                        && c < pos + take
                    {
                        self.cursor = CursorPos {
                            row: self.rows.len(),
                            column: row.width + (c - pos),
                        };
                    }
                    row.text.push_str(&line[pos..pos + take]);
                    row.width += take;
                    pos += take;
                }
                at = ascii_end;
                continue;
            }

            // Non-ASCII or control run: find where the next safe printable
            // ASCII run (at least 2 ASCII bytes, or 1 at end of line) begins.
            let seg_start = at;
            let mut seg_end = at;
            while seg_end < bytes.len() {
                if (0x20..=0x7e).contains(&bytes[seg_end]) {
                    let next = seg_end + 1;
                    if next == bytes.len() || (0x20..=0x7e).contains(&bytes[next]) {
                        break;
                    }
                }
                seg_end += 1;
            }
            // Advance `seg_end` to a UTF-8 char boundary (non-ASCII bytes are
            // always consumed whole above, since ASCII bytes < 0x80 are
            // boundaries).
            let segment = &line[seg_start..seg_end];
            for_each_cell(segment, |cell| {
                let is_tab = cell.text == "\t";
                let needed = if is_tab { 1 } else { cell.width };

                if row.width + needed > columns {
                    row.goes_on = true;
                    let finished = std::mem::replace(
                        &mut row,
                        EntryRow {
                            text: String::new(),
                            width: 0,
                            goes_on: false,
                            start_byte: line_start + at,
                            is_line_start: false,
                        },
                    );
                    self.rows.push(finished);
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
            });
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
                    start_byte: line_start + at,
                    is_line_start: false,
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
