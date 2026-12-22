//! Multi-line entry text buffer and cursor operations over grapheme-cluster
//! cells and manual-defined words.
//!
//! Ported from `src/flan-js/session-editor/private/EntryBuffer.js`.

use super::cells::cells_of;

/// Returns `true` iff `ch` belongs to a word as defined in `docs/tools/flan.md`
/// and `EntryBuffer.js`: ASCII letters, ASCII digits, `_`, and non-ASCII
/// non-control characters.
#[inline]
fn is_word_char(ch: char) -> bool {
    if ch.is_ascii() {
        ch.is_ascii_alphanumeric() || ch == '_'
    } else {
        !ch.is_control()
    }
}

/// Editable multi-line entry buffer with a UTF-8 byte cursor.
#[derive(Default)]
pub struct EntryBuffer {
    text: String,
    /// Byte offset in `text` (always on a UTF-8 char boundary).
    cursor: usize,
    /// Longest prefix `0..clean_prefix` unmodified since the last layout draw.
    clean_prefix: usize,
}

impl EntryBuffer {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn text(&self) -> &str {
        &self.text
    }

    pub fn cursor(&self) -> usize {
        self.cursor
    }

    pub fn clean_prefix(&self) -> usize {
        self.clean_prefix
    }

    pub fn mark_clean(&mut self) {
        self.clean_prefix = self.text.len();
    }

    /// Replaces the buffer text and places the cursor at its end.
    pub fn set_text(&mut self, text: String) {
        self.cursor = text.len();
        self.text = text;
        self.clean_prefix = 0;
    }

    pub fn insert(&mut self, s: &str) {
        self.clean_prefix = self.clean_prefix.min(self.cursor);
        self.text.insert_str(self.cursor, s);
        self.cursor += s.len();
    }

    pub fn delete_before(&mut self) {
        let target = self.unit_before();
        self.delete_to(target);
    }

    pub fn delete_after(&mut self) {
        let target = self.unit_after();
        self.delete_to(target);
    }

    pub fn delete_to_line_start(&mut self) {
        let target = self.line_start();
        self.delete_to(target);
    }

    pub fn delete_to_line_end(&mut self) {
        let target = self.line_end();
        self.delete_to(target);
    }

    pub fn delete_word_before(&mut self) {
        let target = self.word_start();
        self.delete_to(target);
    }

    pub fn move_left(&mut self) {
        self.cursor = self.unit_before();
    }

    pub fn move_right(&mut self) {
        self.cursor = self.unit_after();
    }

    pub fn move_to_line_start(&mut self) {
        self.cursor = self.line_start();
    }

    pub fn move_to_line_end(&mut self) {
        self.cursor = self.line_end();
    }

    pub fn move_to_word_start(&mut self) {
        self.cursor = self.word_start();
    }

    pub fn move_to_word_end(&mut self) {
        let rest = &self.text[self.cursor..];
        let mut after_sep = rest.len();
        for (idx, ch) in rest.char_indices() {
            if is_word_char(ch) {
                after_sep = idx;
                break;
            }
        }
        for (idx, ch) in rest[after_sep..].char_indices() {
            if !is_word_char(ch) {
                self.cursor += after_sep + idx;
                return;
            }
        }
        self.cursor = self.text.len();
    }

    /// Moves up one logical line keeping display column; returns `false` if on
    /// the first line.
    pub fn move_up(&mut self) -> bool {
        let start = self.line_start();
        if start == 0 {
            return false;
        }
        let prev_start = self.text[..start - 1].rfind('\n').map_or(0, |i| i + 1);
        self.move_to_column(prev_start);
        true
    }

    /// Moves down one logical line keeping display column; returns `false` if
    /// on the last line.
    pub fn move_down(&mut self) -> bool {
        let end = self.line_end();
        if end == self.text.len() {
            return false;
        }
        self.move_to_column(end + 1);
        true
    }

    fn delete_to(&mut self, index: usize) {
        let start = index.min(self.cursor);
        let end = index.max(self.cursor);
        if start < end {
            self.clean_prefix = self.clean_prefix.min(start);
            self.text.drain(start..end);
        }
        self.cursor = start;
    }

    fn line_start(&self) -> usize {
        self.text[..self.cursor].rfind('\n').map_or(0, |i| i + 1)
    }

    fn line_end(&self) -> usize {
        self.text[self.cursor..]
            .find('\n')
            .map_or(self.text.len(), |i| self.cursor + i)
    }

    fn move_to_column(&mut self, target_start: usize) {
        let before = &self.text[self.line_start()..self.cursor];
        let goal: usize = cells_of(before).iter().map(|c| c.width).sum();

        self.cursor = target_start;
        let target_end = self.line_end();
        let line = &self.text[target_start..target_end];
        let mut column = 0usize;
        let mut advance = 0usize;

        for cell in cells_of(line) {
            column += cell.width;
            if column > goal {
                break;
            }
            advance += cell.text.len();
        }
        self.cursor = target_start + advance;
    }

    fn unit_after(&self) -> usize {
        let cursor = self.cursor;
        let end = self.line_end();
        if cursor == end {
            return (cursor + 1).min(self.text.len());
        }
        let start = self.line_start();
        let mut at = start;
        for cell in cells_of(&self.text[start..end]) {
            at += cell.text.len();
            if at > cursor {
                break;
            }
        }
        at
    }

    fn unit_before(&self) -> usize {
        let cursor = self.cursor;
        let start = self.line_start();
        if cursor == start {
            return cursor.saturating_sub(1);
        }
        let end = self.line_end();
        let mut at = start;
        for cell in cells_of(&self.text[start..end]) {
            if at + cell.text.len() >= cursor {
                break;
            }
            at += cell.text.len();
        }
        at
    }

    fn word_start(&self) -> usize {
        let before = &self.text[..self.cursor];
        let mut word_end = 0usize;
        for (idx, ch) in before.char_indices().rev() {
            if is_word_char(ch) {
                word_end = idx + ch.len_utf8();
                break;
            }
        }
        for (idx, ch) in before[..word_end].char_indices().rev() {
            if !is_word_char(ch) {
                return idx + ch.len_utf8();
            }
        }
        0
    }
}
