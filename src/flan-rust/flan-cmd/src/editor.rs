//! Non-canonical raw-mode interactive line editor for the `flan` session.
//!
//! Supports intra-line cursor movement (`Left`/`Right`, `Home`/`End`,
//! `Ctrl-A`/`Ctrl-E`, word movement), editing (`Backspace`, `Delete`,
//! `Ctrl-D`, `Ctrl-K`, `Ctrl-U`, `Ctrl-W`, `Ctrl-L`), `Up`/`Down` entry
//! history, CRLF deduplication on paste, full-line redraw for wide characters
//! and combining marks, and clean consumption of unrecognized escape sequences
//! and control bytes so raw terminal escapes never leak into an entry.

use std::io::{self, Read, Write};

/// Outcome of reading one entry from the interactive prompt.
pub enum PromptRead {
    Line(Vec<u8>),
    Eof,
    ClearLine,
    EmptyCtrlC,
    IoError(io::Error),
}

/// Persistent editor state across entries in one interactive session.
#[derive(Default)]
pub struct LineEditor {
    history: Vec<String>,
    /// Whether the previous raw-mode entry ended on `\r`, so an immediately
    /// following `\n` (from pasted CRLF) is consumed without submitting a
    /// spurious empty entry.
    last_was_cr: bool,
}

impl LineEditor {
    pub fn new() -> Self {
        Self::default()
    }

    /// Records a non-empty entry in session history (deduplicating immediate
    /// repeats).
    pub fn push_history(&mut self, entry: &str) {
        if !entry.is_empty() && self.history.last().map(String::as_str) != Some(entry) {
            self.history.push(entry.to_string());
        }
    }

    /// Reads one entry in non-canonical raw mode, handling editing keys,
    /// history, escape sequences, and display-width-aware wrapped redraws.
    pub fn read_raw_line<R: Read>(
        &mut self,
        reader: &mut R,
        echo_out: &mut dyn Write,
        prompt: &str,
        cols: usize,
    ) -> PromptRead {
        let cols = cols.max(1);
        let mut chars: Vec<char> = Vec::new();
        let mut cursor = 0usize; // char index in `chars`
        let mut history_idx = self.history.len();
        let mut saved_draft: Option<Vec<char>> = None;
        let mut utf8_pending: Vec<u8> = Vec::new();
        let mut render = RenderState::for_prompt(prompt, cols);

        loop {
            let b = match read_one_byte(reader) {
                Ok(Some(b)) => b,
                Ok(None) => {
                    if chars.is_empty() {
                        return PromptRead::Eof;
                    }
                    let line: String = chars.into_iter().collect();
                    return PromptRead::Line(line.into_bytes());
                }
                Err(e) => return PromptRead::IoError(e),
            };

            // Swallow `\n` immediately following a `\r` that ended the
            // previous entry (e.g., pasted CRLF lines).
            if self.last_was_cr {
                self.last_was_cr = false;
                if b == b'\n' {
                    continue;
                }
            }

            // If we are in the middle of a multi-byte UTF-8 sequence, collect
            // continuation bytes; if interrupted by a non-continuation byte,
            // drop the incomplete prefix and process the new byte normally.
            if !utf8_pending.is_empty() {
                if (b & 0xc0) == 0x80 {
                    utf8_pending.push(b);
                    let expected = utf8_seq_len(utf8_pending[0]);
                    if utf8_pending.len() == expected {
                        if let Ok(s) = std::str::from_utf8(&utf8_pending)
                            && let Some(ch) = s.chars().next()
                        {
                            let ch_w = char_display_width(ch);
                            if cursor == chars.len() && ch_w > 0 {
                                chars.push(ch);
                                cursor += 1;
                                let _ = echo_out.write_all(&utf8_pending);
                                let _ = echo_out.flush();
                                render.advance_append(ch_w);
                            } else {
                                chars.insert(cursor, ch);
                                cursor += 1;
                                redraw_line(echo_out, prompt, &chars, cursor, &mut render);
                            }
                        }
                        utf8_pending.clear();
                    }
                    continue;
                }
                utf8_pending.clear();
            }

            match b {
                0x03 => {
                    // Ctrl-C: leave the prompt and typed text visible on the
                    // current entry and advance to a fresh line below it.
                    move_below_entry(echo_out, &render);
                    let _ = echo_out.write_all(b"\n");
                    let _ = echo_out.flush();
                    if chars.is_empty() {
                        return PromptRead::EmptyCtrlC;
                    }
                    return PromptRead::ClearLine;
                }
                0x04 => {
                    // Ctrl-D: on empty entry, exit; on non-empty entry, delete
                    // character at cursor (or do nothing at end of entry).
                    if chars.is_empty() {
                        return PromptRead::Eof;
                    }
                    if cursor < chars.len() {
                        chars.remove(cursor);
                        redraw_line(echo_out, prompt, &chars, cursor, &mut render);
                    }
                }
                b'\r' => {
                    self.last_was_cr = true;
                    move_below_entry(echo_out, &render);
                    let _ = echo_out.write_all(b"\n");
                    let _ = echo_out.flush();
                    let line: String = chars.into_iter().collect();
                    return PromptRead::Line(line.into_bytes());
                }
                b'\n' => {
                    move_below_entry(echo_out, &render);
                    let _ = echo_out.write_all(b"\n");
                    let _ = echo_out.flush();
                    let line: String = chars.into_iter().collect();
                    return PromptRead::Line(line.into_bytes());
                }
                0x01 => {
                    // Ctrl-A (Home)
                    if cursor > 0 {
                        cursor = 0;
                        redraw_line(echo_out, prompt, &chars, cursor, &mut render);
                    }
                }
                0x02 => {
                    // Ctrl-B (Left)
                    if cursor > 0 {
                        cursor -= 1;
                        redraw_line(echo_out, prompt, &chars, cursor, &mut render);
                    }
                }
                0x05 => {
                    // Ctrl-E (End)
                    if cursor < chars.len() {
                        cursor = chars.len();
                        redraw_line(echo_out, prompt, &chars, cursor, &mut render);
                    }
                }
                0x06 => {
                    // Ctrl-F (Right)
                    if cursor < chars.len() {
                        cursor += 1;
                        redraw_line(echo_out, prompt, &chars, cursor, &mut render);
                    }
                }
                0x0b => {
                    // Ctrl-K (kill to end of line)
                    if cursor < chars.len() {
                        chars.truncate(cursor);
                        redraw_line(echo_out, prompt, &chars, cursor, &mut render);
                    }
                }
                0x0c => {
                    // Ctrl-L (clear screen and redraw)
                    let _ = echo_out.write_all(b"\x1b[2J\x1b[H");
                    render.reset_origin();
                    redraw_line(echo_out, prompt, &chars, cursor, &mut render);
                }
                0x0e => {
                    // Ctrl-N (history down)
                    self.history_down(
                        &mut chars,
                        &mut cursor,
                        &mut history_idx,
                        &mut saved_draft,
                        echo_out,
                        prompt,
                        &mut render,
                    );
                }
                0x10 => {
                    // Ctrl-P (history up)
                    self.history_up(
                        &mut chars,
                        &mut cursor,
                        &mut history_idx,
                        &mut saved_draft,
                        echo_out,
                        prompt,
                        &mut render,
                    );
                }
                0x15 => {
                    // Ctrl-U (kill from start of line to cursor)
                    if cursor > 0 {
                        chars.drain(..cursor);
                        cursor = 0;
                        redraw_line(echo_out, prompt, &chars, cursor, &mut render);
                    }
                }
                0x17 => {
                    // Ctrl-W (kill previous word)
                    if cursor > 0 {
                        let new_cur = prev_word_start(&chars, cursor);
                        chars.drain(new_cur..cursor);
                        cursor = new_cur;
                        redraw_line(echo_out, prompt, &chars, cursor, &mut render);
                    }
                }
                0x7f | 0x08 => {
                    // Backspace
                    if cursor > 0 {
                        cursor -= 1;
                        chars.remove(cursor);
                        redraw_line(echo_out, prompt, &chars, cursor, &mut render);
                    }
                }
                0x1b => {
                    // Escape sequence (CSI, SS3, OSC, or Alt+<key>).
                    match read_escape_key(reader) {
                        Ok(EscapeKey::Left) => {
                            if cursor > 0 {
                                cursor -= 1;
                                redraw_line(echo_out, prompt, &chars, cursor, &mut render);
                            }
                        }
                        Ok(EscapeKey::Right) => {
                            if cursor < chars.len() {
                                cursor += 1;
                                redraw_line(echo_out, prompt, &chars, cursor, &mut render);
                            }
                        }
                        Ok(EscapeKey::Up) => {
                            self.history_up(
                                &mut chars,
                                &mut cursor,
                                &mut history_idx,
                                &mut saved_draft,
                                echo_out,
                                prompt,
                                &mut render,
                            );
                        }
                        Ok(EscapeKey::Down) => {
                            self.history_down(
                                &mut chars,
                                &mut cursor,
                                &mut history_idx,
                                &mut saved_draft,
                                echo_out,
                                prompt,
                                &mut render,
                            );
                        }
                        Ok(EscapeKey::Home) => {
                            if cursor > 0 {
                                cursor = 0;
                                redraw_line(echo_out, prompt, &chars, cursor, &mut render);
                            }
                        }
                        Ok(EscapeKey::End) => {
                            if cursor < chars.len() {
                                cursor = chars.len();
                                redraw_line(echo_out, prompt, &chars, cursor, &mut render);
                            }
                        }
                        Ok(EscapeKey::Delete) => {
                            if cursor < chars.len() {
                                chars.remove(cursor);
                                redraw_line(echo_out, prompt, &chars, cursor, &mut render);
                            }
                        }
                        Ok(EscapeKey::WordLeft) => {
                            let new_cur = prev_word_start(&chars, cursor);
                            if new_cur != cursor {
                                cursor = new_cur;
                                redraw_line(echo_out, prompt, &chars, cursor, &mut render);
                            }
                        }
                        Ok(EscapeKey::WordRight) => {
                            let new_cur = next_word_end(&chars, cursor);
                            if new_cur != cursor {
                                cursor = new_cur;
                                redraw_line(echo_out, prompt, &chars, cursor, &mut render);
                            }
                        }
                        Ok(EscapeKey::Ignored) => {}
                        Err(e) => return PromptRead::IoError(e),
                    }
                }
                b'\t' => {
                    chars.insert(cursor, '\t');
                    cursor += 1;
                    redraw_line(echo_out, prompt, &chars, cursor, &mut render);
                }
                0x20..=0x7e => {
                    let ch = b as char;
                    if cursor == chars.len() {
                        chars.push(ch);
                        cursor += 1;
                        let _ = echo_out.write_all(&[b]);
                        let _ = echo_out.flush();
                        render.advance_append(1);
                    } else {
                        chars.insert(cursor, ch);
                        cursor += 1;
                        redraw_line(echo_out, prompt, &chars, cursor, &mut render);
                    }
                }
                0xc2..=0xf4 => {
                    utf8_pending.push(b);
                }
                // Drop other control bytes (Ctrl-G, Ctrl-Z, etc.) and stray
                // invalid UTF-8 bytes without inserting them into the entry.
                _ => {}
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn history_up(
        &self,
        chars: &mut Vec<char>,
        cursor: &mut usize,
        history_idx: &mut usize,
        saved_draft: &mut Option<Vec<char>>,
        echo_out: &mut dyn Write,
        prompt: &str,
        render: &mut RenderState,
    ) {
        if *history_idx == 0 || self.history.is_empty() {
            return;
        }
        if *history_idx == self.history.len() {
            *saved_draft = Some(chars.clone());
        }
        *history_idx -= 1;
        *chars = self.history[*history_idx].chars().collect();
        *cursor = chars.len();
        redraw_line(echo_out, prompt, chars, *cursor, render);
    }

    #[allow(clippy::too_many_arguments)]
    fn history_down(
        &self,
        chars: &mut Vec<char>,
        cursor: &mut usize,
        history_idx: &mut usize,
        saved_draft: &mut Option<Vec<char>>,
        echo_out: &mut dyn Write,
        prompt: &str,
        render: &mut RenderState,
    ) {
        if *history_idx >= self.history.len() {
            return;
        }
        *history_idx += 1;
        if *history_idx == self.history.len() {
            *chars = saved_draft.take().unwrap_or_default();
        } else {
            *chars = self.history[*history_idx].chars().collect();
        }
        *cursor = chars.len();
        redraw_line(echo_out, prompt, chars, *cursor, render);
    }
}

/// Reads raw bytes up to and including `\n` (or EOF) when raw terminal mode is
/// not active.
pub fn read_cooked_prompt_line<R: Read, F: FnMut() -> bool>(
    reader: &mut R,
    buf: &mut Vec<u8>,
    mut check_sigint: F,
) -> PromptRead {
    buf.clear();
    let mut byte = [0u8; 1];
    loop {
        match reader.read(&mut byte) {
            Ok(0) => {
                if buf.is_empty() {
                    return PromptRead::Eof;
                }
                return PromptRead::Line(std::mem::take(buf));
            }
            Ok(_) => {
                buf.push(byte[0]);
                if byte[0] == b'\n' {
                    return PromptRead::Line(std::mem::take(buf));
                }
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {
                if check_sigint() {
                    let was_empty = buf.is_empty();
                    buf.clear();
                    return if was_empty {
                        PromptRead::EmptyCtrlC
                    } else {
                        PromptRead::ClearLine
                    };
                }
            }
            Err(e) => return PromptRead::IoError(e),
        }
    }
}

enum EscapeKey {
    Left,
    Right,
    Up,
    Down,
    Home,
    End,
    Delete,
    WordLeft,
    WordRight,
    Ignored,
}

fn read_one_byte<R: Read>(reader: &mut R) -> io::Result<Option<u8>> {
    let mut b = [0u8; 1];
    loop {
        match reader.read(&mut b) {
            Ok(0) => return Ok(None),
            Ok(_) => return Ok(Some(b[0])),
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
}

/// Consumes a complete terminal escape sequence after `0x1b` (`ESC`) so
/// unhandled sequences never leak raw bytes into the entry.
fn read_escape_key<R: Read>(reader: &mut R) -> io::Result<EscapeKey> {
    let Some(second) = read_one_byte(reader)? else {
        return Ok(EscapeKey::Ignored);
    };
    match second {
        b'[' => {
            // CSI sequence: `ESC [` followed by parameter bytes `0x30..=0x3f`,
            // intermediate bytes `0x20..=0x2f`, and one final byte `0x40..=0x7e`.
            let mut params = Vec::new();
            let final_byte = loop {
                let Some(b) = read_one_byte(reader)? else {
                    return Ok(EscapeKey::Ignored);
                };
                if (0x40..=0x7e).contains(&b) {
                    break b;
                }
                if params.len() < 32 {
                    params.push(b);
                }
                // Guard against malformed sequences without a final byte.
                if !(0x20..=0x3f).contains(&b) {
                    return Ok(EscapeKey::Ignored);
                }
            };
            let key = match (params.as_slice(), final_byte) {
                (b"", b'A') => EscapeKey::Up,
                (b"", b'B') => EscapeKey::Down,
                (b"", b'C') => EscapeKey::Right,
                (b"", b'D') => EscapeKey::Left,
                (b"", b'H') | (b"1", b'~') | (b"7", b'~') => EscapeKey::Home,
                (b"", b'F') | (b"4", b'~') | (b"8", b'~') => EscapeKey::End,
                (b"3", b'~') => EscapeKey::Delete,
                // Ctrl-Left / Alt-Left (`ESC[1;5D`, `ESC[1;3D`)
                (b"1;3", b'D') | (b"1;5", b'D') => EscapeKey::WordLeft,
                // Ctrl-Right / Alt-Right (`ESC[1;5C`, `ESC[1;3C`)
                (b"1;3", b'C') | (b"1;5", b'C') => EscapeKey::WordRight,
                _ => EscapeKey::Ignored,
            };
            Ok(key)
        }
        b'O' => {
            // SS3 sequence: `ESC O <final>`
            let Some(third) = read_one_byte(reader)? else {
                return Ok(EscapeKey::Ignored);
            };
            Ok(match third {
                b'A' => EscapeKey::Up,
                b'B' => EscapeKey::Down,
                b'C' => EscapeKey::Right,
                b'D' => EscapeKey::Left,
                b'H' => EscapeKey::Home,
                b'F' => EscapeKey::End,
                _ => EscapeKey::Ignored,
            })
        }
        b']' => {
            // OSC sequence: terminated by BEL (`0x07`) or ST (`ESC \`).
            let mut prev_esc = false;
            for _ in 0..4096 {
                let Some(b) = read_one_byte(reader)? else {
                    break;
                };
                if b == 0x07 || (prev_esc && b == b'\\') {
                    break;
                }
                prev_esc = b == 0x1b;
            }
            Ok(EscapeKey::Ignored)
        }
        b'b' | b'B' => Ok(EscapeKey::WordLeft),
        b'f' | b'F' => Ok(EscapeKey::WordRight),
        // Any other `ESC <byte>` (including Opt-Enter `ESC \r`): consume and drop.
        _ => Ok(EscapeKey::Ignored),
    }
}

fn utf8_seq_len(first: u8) -> usize {
    if first < 0xe0 {
        2
    } else if first < 0xf0 {
        3
    } else {
        4
    }
}

fn prev_word_start(chars: &[char], mut cur: usize) -> usize {
    while cur > 0 && chars[cur - 1].is_whitespace() {
        cur -= 1;
    }
    while cur > 0 && !chars[cur - 1].is_whitespace() {
        cur -= 1;
    }
    cur
}

fn next_word_end(chars: &[char], mut cur: usize) -> usize {
    while cur < chars.len() && chars[cur].is_whitespace() {
        cur += 1;
    }
    while cur < chars.len() && !chars[cur].is_whitespace() {
        cur += 1;
    }
    cur
}

/// Tracks the wrapped screen geometry of the currently rendered entry so
/// redraws move back to the entry's starting row before clearing and
/// repainting.
struct RenderState {
    cols: usize,
    cursor_row: usize,
    cursor_col: usize,
    total_rows: usize,
}

impl RenderState {
    fn for_prompt(prompt: &str, cols: usize) -> Self {
        let mut row = 0usize;
        let mut col = 0usize;
        let mut buf = [0u8; 4];
        for ch in prompt.chars() {
            let w = flan::text_width::display_width(ch.encode_utf8(&mut buf));
            advance_cell(&mut row, &mut col, w, cols);
        }
        Self {
            cols,
            cursor_row: row,
            cursor_col: col,
            total_rows: row,
        }
    }

    fn reset_origin(&mut self) {
        self.cursor_row = 0;
        self.cursor_col = 0;
        self.total_rows = 0;
    }

    fn advance_append(&mut self, w: usize) {
        advance_cell(&mut self.cursor_row, &mut self.cursor_col, w, self.cols);
        self.total_rows = self.cursor_row;
    }
}

/// Returns the display width of a single Unicode scalar using
/// `flan::text_width::display_width`.
fn char_display_width(ch: char) -> usize {
    let mut buf = [0u8; 4];
    flan::text_width::display_width(ch.encode_utf8(&mut buf))
}

/// Advances `(row, col)` by a glyph of display width `w` in a terminal with
/// `cols` columns and VT100/xterm deferred auto-wrap.
fn advance_cell(row: &mut usize, col: &mut usize, w: usize, cols: usize) {
    if w == 0 {
        return;
    }
    if *col >= cols {
        *row += 1;
        *col = 0;
    }
    if w > 1 && *col + w > cols && *col > 0 {
        *row += 1;
        *col = 0;
    }
    *col += w;
}

/// Computes `(end_row, end_col, cur_row, cur_col)` for `prompt + chars` with
/// the logical cursor at `cursor` in a terminal of width `cols`, using
/// `flan::text_width::display_width` so cursor positioning matches Unicode
/// grapheme-cluster widths (including ZWJ emoji sequences and combining marks).
fn layout_cells(
    prompt: &str,
    chars: &[char],
    cursor: usize,
    cols: usize,
) -> (usize, usize, usize, usize) {
    let mut row = 0usize;
    let mut col = 0usize;
    let mut buf = [0u8; 4];
    for ch in prompt.chars() {
        let w = flan::text_width::display_width(ch.encode_utf8(&mut buf));
        advance_cell(&mut row, &mut col, w, cols);
    }
    let mut cur_row = row;
    let mut cur_col = col;
    let mut prefix = String::with_capacity(chars.len() * 2);
    let mut prev_total = 0usize;
    for (idx, &ch) in chars.iter().enumerate() {
        prefix.push(ch);
        let new_total = flan::text_width::display_width(&prefix);
        let w = new_total.saturating_sub(prev_total);
        prev_total = new_total;
        if idx == cursor {
            if (w > 0 && col >= cols) || (w > 1 && col + w > cols && col > 0) {
                cur_row = row + 1;
                cur_col = 0;
            } else {
                cur_row = row;
                cur_col = col;
            }
        }
        advance_cell(&mut row, &mut col, w, cols);
    }
    if cursor >= chars.len() {
        cur_row = row;
        cur_col = col;
    }
    (row, col, cur_row, cur_col)
}

/// Moves the terminal cursor down to the bottom row of a wrapped entry before
/// emitting `\n` on Enter or Ctrl-C.
fn move_below_entry(echo_out: &mut dyn Write, render: &RenderState) {
    if render.cursor_row < render.total_rows {
        let down = render.total_rows - render.cursor_row;
        let _ = write!(echo_out, "\x1b[{down}B");
    }
}

/// Redraws the entire prompt and current entry from the start of row 0,
/// clearing any wrapped rows below before repainting and positioning the
/// cursor at its exact wrapped `(row, col)`.
fn redraw_line(
    echo_out: &mut dyn Write,
    prompt: &str,
    chars: &[char],
    cursor: usize,
    render: &mut RenderState,
) {
    let (end_row, end_col, cur_row, cur_col) = layout_cells(prompt, chars, cursor, render.cols);
    let mut out = String::with_capacity(prompt.len() + chars.len() * 2 + 32);

    if render.cursor_row > 0 {
        out.push_str(&format!("\x1b[{}A", render.cursor_row));
    }
    out.push('\r');

    if render.total_rows > 0 || end_row > 0 {
        out.push_str("\x1b[J");
        out.push_str(prompt);
        for &ch in chars {
            out.push(ch);
        }
    } else {
        out.push_str(prompt);
        for &ch in chars {
            out.push(ch);
        }
        out.push_str("\x1b[K");
    }

    if cursor < chars.len() {
        let up = end_row.saturating_sub(cur_row);
        if up > 0 {
            out.push_str(&format!("\x1b[{up}A"));
        }
        out.push('\r');
        if cur_col > 0 {
            out.push_str(&format!("\x1b[{cur_col}C"));
        }
        render.cursor_row = cur_row;
        render.cursor_col = cur_col;
    } else {
        render.cursor_row = end_row;
        render.cursor_col = end_col;
    }
    render.total_rows = end_row;

    let _ = echo_out.write_all(out.as_bytes());
    let _ = echo_out.flush();
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use super::{LineEditor, PromptRead};

    fn read_str(editor: &mut LineEditor, input: &[u8]) -> (PromptRead, String) {
        read_str_cols(editor, input, 80)
    }

    fn read_str_cols(editor: &mut LineEditor, input: &[u8], cols: usize) -> (PromptRead, String) {
        let mut cur = Cursor::new(input);
        let mut echo = Vec::new();
        let res = editor.read_raw_line(&mut cur, &mut echo, "> ", cols);
        (res, String::from_utf8_lossy(&echo).into_owned())
    }

    #[test]
    fn supports_arrow_editing_ctrl_d_and_drops_unknown_escapes() {
        let mut ed = LineEditor::new();
        // Type "13", Left, "2", Enter => "123".
        let (res, _) = read_str(&mut ed, b"13\x1b[D2\r");
        let PromptRead::Line(bytes) = res else {
            panic!("expected Line");
        };
        assert_eq!(bytes, b"123");

        // Type "123", Left, Ctrl-D, Enter => "12" (deletes char at cursor).
        let (res, _) = read_str(&mut ed, b"123\x1b[D\x04\r");
        let PromptRead::Line(bytes) = res else {
            panic!("expected Line");
        };
        assert_eq!(bytes, b"12");

        // Ctrl-D at end of non-empty entry does nothing.
        let (res, _) = read_str(&mut ed, b"42\x04\r");
        let PromptRead::Line(bytes) = res else {
            panic!("expected Line");
        };
        assert_eq!(bytes, b"42");

        // Unhandled CSI/SS3/Alt/control sequences are dropped cleanly.
        let (res, _) = read_str(&mut ed, b"1\x1b[15~\x1bOP\x1b\r\x1a+2\r");
        let PromptRead::Line(bytes) = res else {
            panic!("expected Line");
        };
        assert_eq!(bytes, b"1+2");
    }

    #[test]
    fn deduplicates_pasted_crlf_into_single_entry() {
        let mut ed = LineEditor::new();
        let mut cur = Cursor::new(b"1\r\n2\r\n");
        let mut echo = Vec::new();
        let PromptRead::Line(first) = ed.read_raw_line(&mut cur, &mut echo, "> ", 80) else {
            panic!("expected first line");
        };
        let PromptRead::Line(second) = ed.read_raw_line(&mut cur, &mut echo, "> ", 80) else {
            panic!("expected second line");
        };
        let PromptRead::Eof = ed.read_raw_line(&mut cur, &mut echo, "> ", 80) else {
            panic!("expected Eof after two CRLF lines");
        };
        assert_eq!(first, b"1");
        assert_eq!(second, b"2");
    }

    #[test]
    fn backspace_over_wide_and_combining_chars_redraws_cleanly() {
        let mut ed = LineEditor::new();
        // "e\u{0301}" + Backspace => keeps base 'e' and redraws cleanly with `\r> e\x1b[K`.
        let (res, echo) = read_str(&mut ed, "e\u{0301}\x7f\r".as_bytes());
        let PromptRead::Line(bytes) = res else {
            panic!("expected Line");
        };
        assert_eq!(bytes, b"e");
        assert!(echo.contains("\r> e\x1b[K"));

        // Moving to Home before a ZWJ emoji cluster ("\u{1f469}\u{200d}\u{1f680}")
        // positions the cursor right after `"> "` (column 2), and moving 1 Left
        // before `x` after the cluster positions at column 4 (2 for `"> "` + 2
        // for the ZWJ cluster, not 4).
        let (res, echo) = read_str(&mut ed, "👩‍🚀\x01\r".as_bytes());
        let PromptRead::Line(bytes) = res else {
            panic!("expected Line");
        };
        assert_eq!(bytes, "👩‍🚀".as_bytes());
        assert!(
            echo.contains("\r> 👩‍🚀\x1b[K\r\x1b[2C"),
            "expected column-2 Home positioning for ZWJ emoji, got: {echo:?}"
        );

        let (res, echo) = read_str(&mut ed, "👩‍🚀x\x1b[D\r".as_bytes());
        let PromptRead::Line(bytes) = res else {
            panic!("expected Line");
        };
        assert_eq!(bytes, "👩‍🚀x".as_bytes());
        assert!(
            echo.contains("\r> 👩‍🚀x\x1b[K\r\x1b[4C"),
            "expected column-4 positioning after 2-cell ZWJ emoji, got: {echo:?}"
        );
    }

    #[test]
    fn history_navigation_recalls_prior_entries_and_draft() {
        let mut ed = LineEditor::new();
        ed.push_history("1 + 1");
        ed.push_history("2 + 2");
        // Type draft "3", Up -> "2 + 2", Up -> "1 + 1", Down -> "2 + 2", Down -> "3".
        let (res, _) = read_str(&mut ed, b"3\x1b[A\x1b[A\x1b[B\x1b[B\r");
        let PromptRead::Line(bytes) = res else {
            panic!("expected Line");
        };
        assert_eq!(bytes, b"3");
    }

    /// Minimal VT100/xterm screen simulator verifying wrapped redraws stay
    /// single-copy and O(N) on wide pastes and mid-line edits.
    fn simulate_terminal(initial_prompt: &str, stream: &str, cols: usize) -> Vec<String> {
        let mut rows: Vec<Vec<char>> = vec![Vec::new()];
        let mut r = 0usize;
        let mut c = 0usize;
        let put_char = |rows: &mut Vec<Vec<char>>, r: &mut usize, c: &mut usize, ch: char| {
            if *c >= cols {
                *r += 1;
                *c = 0;
                if *r >= rows.len() {
                    rows.resize(*r + 1, Vec::new());
                }
            }
            if *c >= rows[*r].len() {
                rows[*r].resize(*c + 1, ' ');
            }
            rows[*r][*c] = ch;
            *c += 1;
        };
        for ch in initial_prompt.chars() {
            put_char(&mut rows, &mut r, &mut c, ch);
        }
        let mut chars = stream.chars().peekable();
        while let Some(ch) = chars.next() {
            match ch {
                '\r' => c = 0,
                '\n' => {
                    r += 1;
                    c = 0;
                    if r >= rows.len() {
                        rows.resize(r + 1, Vec::new());
                    }
                }
                '\x1b' => {
                    if chars.peek() == Some(&'[') {
                        chars.next();
                        let mut num = String::new();
                        let mut cmd = '\0';
                        for next in chars.by_ref() {
                            if next.is_ascii_digit() {
                                num.push(next);
                            } else {
                                cmd = next;
                                break;
                            }
                        }
                        let n: usize = num.parse().unwrap_or(1).max(1);
                        match cmd {
                            'A' => r = r.saturating_sub(n),
                            'B' => {
                                r += n;
                                if r >= rows.len() {
                                    rows.resize(r + 1, Vec::new());
                                }
                            }
                            'C' => c = (c + n).min(cols),
                            'D' => c = c.saturating_sub(n),
                            'K' => {
                                if c < rows[r].len() {
                                    rows[r].truncate(c);
                                }
                            }
                            'J' => {
                                if c < rows[r].len() {
                                    rows[r].truncate(c);
                                }
                                rows.truncate(r + 1);
                            }
                            _ => {}
                        }
                    }
                }
                _ => put_char(&mut rows, &mut r, &mut c, ch),
            }
        }
        rows.into_iter()
            .map(|row| row.into_iter().collect::<String>())
            .filter(|line| !line.is_empty())
            .collect()
    }

    #[test]
    fn wrapped_entries_and_large_utf8_pastes_redraw_without_duplicating_rows() {
        // 1. `"` + 100 `é` + `".length` in 80 columns -> 2 screen rows, no duplicated first row.
        let mut ed = LineEditor::new();
        let entry1 = format!("\"{}\".length", "é".repeat(100));
        let (res1, echo1) = read_str_cols(&mut ed, format!("{entry1}\r").as_bytes(), 80);
        let PromptRead::Line(bytes1) = res1 else {
            panic!("expected Line");
        };
        assert_eq!(bytes1, entry1.as_bytes());
        let screen1 = simulate_terminal("> ", &echo1, 80);
        assert_eq!(screen1.len(), 2, "unexpected wrapped rows: {screen1:?}");
        assert_eq!(screen1.concat(), format!("> {entry1}"));

        // 2. 2,000 `é` paste -> O(N) bytes (no quadratic redraws) and 26 screen rows.
        let entry2 = "é".repeat(2000);
        let (res2, echo2) = read_str_cols(&mut ed, format!("{entry2}\r").as_bytes(), 80);
        let PromptRead::Line(bytes2) = res2 else {
            panic!("expected Line");
        };
        assert_eq!(bytes2, entry2.as_bytes());
        assert!(
            echo2.len() < entry2.len() + 32,
            "2000-é paste emitted {} bytes (should be O(N))",
            echo2.len()
        );
        let screen2 = simulate_terminal("> ", &echo2, 80);
        assert_eq!(
            screen2.len(),
            26,
            "expected 26 wrapped rows, got {}",
            screen2.len()
        );

        // 3. `"aaa...(100)".size`, 6 Lefts, `x`, Enter -> 2 rows, zero duplicate copies.
        let base = format!("\"{}\".size", "a".repeat(100));
        let mut input3 = base.into_bytes();
        for _ in 0..6 {
            input3.extend_from_slice(b"\x1b[D");
        }
        input3.extend_from_slice(b"x\r");
        let (res3, echo3) = read_str_cols(&mut ed, &input3, 80);
        let PromptRead::Line(bytes3) = res3 else {
            panic!("expected Line");
        };
        let expected3 = format!("\"{}x\".size", "a".repeat(100));
        assert_eq!(bytes3, expected3.as_bytes());
        let screen3 = simulate_terminal("> ", &echo3, 80);
        assert_eq!(
            screen3.len(),
            2,
            "mid-line edit duplicated rows: {screen3:?}"
        );
        assert_eq!(screen3.concat(), format!("> {expected3}"));
    }
}
