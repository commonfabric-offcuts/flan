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
    /// history, escape sequences, and display-width-aware redraws.
    pub fn read_raw_line<R: Read>(
        &mut self,
        reader: &mut R,
        echo_out: &mut dyn Write,
        prompt: &str,
    ) -> PromptRead {
        let mut chars: Vec<char> = Vec::new();
        let mut cursor = 0usize; // char index in `chars`
        let mut history_idx = self.history.len();
        let mut saved_draft: Option<Vec<char>> = None;
        let mut utf8_pending: Vec<u8> = Vec::new();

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
                            chars.insert(cursor, ch);
                            cursor += 1;
                            redraw_line(echo_out, prompt, &chars, cursor);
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
                    // current line and advance to a fresh line, matching JS.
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
                        redraw_line(echo_out, prompt, &chars, cursor);
                    }
                }
                b'\r' => {
                    self.last_was_cr = true;
                    let _ = echo_out.write_all(b"\n");
                    let _ = echo_out.flush();
                    let line: String = chars.into_iter().collect();
                    return PromptRead::Line(line.into_bytes());
                }
                b'\n' => {
                    let _ = echo_out.write_all(b"\n");
                    let _ = echo_out.flush();
                    let line: String = chars.into_iter().collect();
                    return PromptRead::Line(line.into_bytes());
                }
                0x01 => {
                    // Ctrl-A (Home)
                    if cursor > 0 {
                        cursor = 0;
                        redraw_line(echo_out, prompt, &chars, cursor);
                    }
                }
                0x02 => {
                    // Ctrl-B (Left)
                    if cursor > 0 {
                        cursor -= 1;
                        redraw_line(echo_out, prompt, &chars, cursor);
                    }
                }
                0x05 => {
                    // Ctrl-E (End)
                    if cursor < chars.len() {
                        cursor = chars.len();
                        redraw_line(echo_out, prompt, &chars, cursor);
                    }
                }
                0x06 => {
                    // Ctrl-F (Right)
                    if cursor < chars.len() {
                        cursor += 1;
                        redraw_line(echo_out, prompt, &chars, cursor);
                    }
                }
                0x0b => {
                    // Ctrl-K (kill to end of line)
                    if cursor < chars.len() {
                        chars.truncate(cursor);
                        redraw_line(echo_out, prompt, &chars, cursor);
                    }
                }
                0x0c => {
                    // Ctrl-L (clear screen and redraw)
                    let _ = echo_out.write_all(b"\x1b[2J\x1b[H");
                    redraw_line(echo_out, prompt, &chars, cursor);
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
                    );
                }
                0x15 => {
                    // Ctrl-U (kill from start of line to cursor)
                    if cursor > 0 {
                        chars.drain(..cursor);
                        cursor = 0;
                        redraw_line(echo_out, prompt, &chars, cursor);
                    }
                }
                0x17 => {
                    // Ctrl-W (kill previous word)
                    if cursor > 0 {
                        let new_cur = prev_word_start(&chars, cursor);
                        chars.drain(new_cur..cursor);
                        cursor = new_cur;
                        redraw_line(echo_out, prompt, &chars, cursor);
                    }
                }
                0x7f | 0x08 => {
                    // Backspace
                    if cursor > 0 {
                        cursor -= 1;
                        chars.remove(cursor);
                        redraw_line(echo_out, prompt, &chars, cursor);
                    }
                }
                0x1b => {
                    // Escape sequence (CSI, SS3, OSC, or Alt+<key>).
                    match read_escape_key(reader) {
                        Ok(EscapeKey::Left) => {
                            if cursor > 0 {
                                cursor -= 1;
                                redraw_line(echo_out, prompt, &chars, cursor);
                            }
                        }
                        Ok(EscapeKey::Right) => {
                            if cursor < chars.len() {
                                cursor += 1;
                                redraw_line(echo_out, prompt, &chars, cursor);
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
                            );
                        }
                        Ok(EscapeKey::Home) => {
                            if cursor > 0 {
                                cursor = 0;
                                redraw_line(echo_out, prompt, &chars, cursor);
                            }
                        }
                        Ok(EscapeKey::End) => {
                            if cursor < chars.len() {
                                cursor = chars.len();
                                redraw_line(echo_out, prompt, &chars, cursor);
                            }
                        }
                        Ok(EscapeKey::Delete) => {
                            if cursor < chars.len() {
                                chars.remove(cursor);
                                redraw_line(echo_out, prompt, &chars, cursor);
                            }
                        }
                        Ok(EscapeKey::WordLeft) => {
                            let new_cur = prev_word_start(&chars, cursor);
                            if new_cur != cursor {
                                cursor = new_cur;
                                redraw_line(echo_out, prompt, &chars, cursor);
                            }
                        }
                        Ok(EscapeKey::WordRight) => {
                            let new_cur = next_word_end(&chars, cursor);
                            if new_cur != cursor {
                                cursor = new_cur;
                                redraw_line(echo_out, prompt, &chars, cursor);
                            }
                        }
                        Ok(EscapeKey::Ignored) => {}
                        Err(e) => return PromptRead::IoError(e),
                    }
                }
                b'\t' => {
                    chars.insert(cursor, '\t');
                    cursor += 1;
                    redraw_line(echo_out, prompt, &chars, cursor);
                }
                0x20..=0x7e => {
                    let ch = b as char;
                    if cursor == chars.len() {
                        chars.push(ch);
                        cursor += 1;
                        let _ = echo_out.write_all(&[b]);
                        let _ = echo_out.flush();
                    } else {
                        chars.insert(cursor, ch);
                        cursor += 1;
                        redraw_line(echo_out, prompt, &chars, cursor);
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

    fn history_up(
        &self,
        chars: &mut Vec<char>,
        cursor: &mut usize,
        history_idx: &mut usize,
        saved_draft: &mut Option<Vec<char>>,
        echo_out: &mut dyn Write,
        prompt: &str,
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
        redraw_line(echo_out, prompt, chars, *cursor);
    }

    fn history_down(
        &self,
        chars: &mut Vec<char>,
        cursor: &mut usize,
        history_idx: &mut usize,
        saved_draft: &mut Option<Vec<char>>,
        echo_out: &mut dyn Write,
        prompt: &str,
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
        redraw_line(echo_out, prompt, chars, *cursor);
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

/// Approximate terminal column width of a character for cursor positioning
/// during single-line redraws.
fn char_display_width(ch: char) -> usize {
    let cp = ch as u32;
    if ch.is_control()
        || matches!(
            cp,
            0x0300..=0x036f
                | 0x1ab0..=0x1aff
                | 0x1dc0..=0x1dff
                | 0x200b..=0x200f
                | 0x202a..=0x202e
                | 0x2060..=0x206f
                | 0x20d0..=0x20ff
                | 0xfe00..=0xfe0f
                | 0xfe20..=0xfe2f
                | 0xfeff
                | 0xe0100..=0xe01ef
        )
    {
        return 0;
    }
    if matches!(
        cp,
        0x1100..=0x115f
            | 0x2329..=0x232a
            | 0x2e80..=0x303e
            | 0x3041..=0x33ff
            | 0x3400..=0x4dbf
            | 0x4e00..=0xa4cf
            | 0xac00..=0xd7a3
            | 0xf900..=0xfaff
            | 0xfe10..=0xfe19
            | 0xfe30..=0xfe6f
            | 0xff01..=0xff60
            | 0xffe0..=0xffe6
            | 0x1f300..=0x1faff
            | 0x20000..=0x3fffd
    ) {
        return 2;
    }
    1
}

/// Redraws the entire prompt and current line from column 0, clearing to the
/// end of the line so backspace over wide glyphs or combining marks never
/// leaves half-erased cells or blanks base characters.
fn redraw_line(echo_out: &mut dyn Write, prompt: &str, chars: &[char], cursor: usize) {
    let mut out = String::with_capacity(prompt.len() + chars.len() * 2 + 16);
    out.push('\r');
    out.push_str(prompt);
    for &ch in chars {
        out.push(ch);
    }
    out.push_str("\x1b[K");
    let suffix_width: usize = chars[cursor..]
        .iter()
        .map(|&ch| char_display_width(ch))
        .sum();
    if suffix_width > 0 {
        out.push_str(&format!("\x1b[{suffix_width}D"));
    }
    let _ = echo_out.write_all(out.as_bytes());
    let _ = echo_out.flush();
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use super::{LineEditor, PromptRead};

    fn read_str(editor: &mut LineEditor, input: &[u8]) -> (PromptRead, String) {
        let mut cur = Cursor::new(input);
        let mut echo = Vec::new();
        let res = editor.read_raw_line(&mut cur, &mut echo, "> ");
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
        let PromptRead::Line(first) = ed.read_raw_line(&mut cur, &mut echo, "> ") else {
            panic!("expected first line");
        };
        let PromptRead::Line(second) = ed.read_raw_line(&mut cur, &mut echo, "> ") else {
            panic!("expected second line");
        };
        let PromptRead::Eof = ed.read_raw_line(&mut cur, &mut echo, "> ") else {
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
}
