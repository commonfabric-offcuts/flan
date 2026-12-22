//! Non-canonical raw-mode interactive line editor for the `flan` session.
//!
//! Supports intra-line cursor movement (`Left`/`Right`, `Home`/`End`,
//! `Ctrl-A`/`Ctrl-E`, word movement), editing (`Backspace`, `Delete`,
//! `Ctrl-D`, `Ctrl-K`, `Ctrl-U`, `Ctrl-W`, `Ctrl-L`), `Up`/`Down` entry
//! history, CRLF deduplication on paste, full-line redraw for wide characters
//! and combining marks, and clean consumption of unrecognized escape sequences
//! and control bytes so raw terminal escapes never leak into an entry.

use std::collections::VecDeque;
#[cfg(test)]
use std::io::Read;
use std::io::{self, Write};
use std::time::Duration;

/// Maximum length (in Unicode characters, inclusive of `ESC` and terminator)
/// of a late OSC 11 or DA1 terminal reply dropped at the prompt.
const LATE_REPLY_MAX_CHARS: usize = 64;

/// Maximum inter-byte gap allowed while assembling a late OSC 11 or DA1
/// terminal reply at the prompt.
const LATE_REPLY_GAP_TIMEOUT: Duration = Duration::from_millis(25);

/// Result of a timed single-byte read from [`PromptInput`].
pub enum TimedRead {
    Byte(u8),
    Timeout,
    Eof,
}

/// Input source for [`LineEditor::read_raw_line`], supporting both blocking
/// reads and short timed reads for the 25 ms late-reply gap limit.
pub trait PromptInput {
    fn read_byte(&mut self) -> io::Result<Option<u8>>;
    fn read_byte_timeout(&mut self, timeout: Duration) -> io::Result<TimedRead>;
}

/// Adapter wrapping any [`Read`] as a [`PromptInput`] without timed waits
/// (used by in-memory tests).
#[cfg(test)]
pub struct BlockingInput<'a, R: Read>(pub &'a mut R);

#[cfg(test)]
impl<R: Read> PromptInput for BlockingInput<'_, R> {
    fn read_byte(&mut self) -> io::Result<Option<u8>> {
        read_one_byte(self.0)
    }

    fn read_byte_timeout(&mut self, _timeout: Duration) -> io::Result<TimedRead> {
        match read_one_byte(self.0)? {
            Some(b) => Ok(TimedRead::Byte(b)),
            None => Ok(TimedRead::Eof),
        }
    }
}

/// Outcome of reading one entry from the interactive prompt.
pub enum PromptRead {
    Line(Vec<u8>),
    Eof,
    ClearLine,
    EmptyCtrlC,
    IoError(io::Error),
}

/// Maximum number of entries kept in interactive session history.
const MAX_HISTORY_ENTRIES: usize = 1000;

/// Maximum total byte length of entries kept in interactive session history.
const MAX_HISTORY_BYTES: usize = 1024 * 1024;

/// Persistent editor state across entries in one interactive session.
#[derive(Default)]
pub struct LineEditor {
    history: VecDeque<String>,
    history_bytes: usize,
    /// Whether the previous raw-mode entry ended on `\r`, so an immediately
    /// following `\n` (from pasted CRLF) is consumed without submitting a
    /// spurious empty entry.
    last_was_cr: bool,
    /// Whether the editor is currently inside a bracketed paste (`ESC [ 200 ~`
    /// through `ESC [ 201 ~`), during which late OSC 11 / DA1 replies are read
    /// as typed rather than dropped.
    in_bracketed_paste: bool,
    /// Bytes pushed back for literal typed processing (e.g., an overlong,
    /// slow, or non-OSC-11 escape sequence that must be read as typed).
    replay: VecDeque<u8>,
}

impl LineEditor {
    pub fn new() -> Self {
        Self::default()
    }

    /// Records a non-empty entry in bounded session history (deduplicating
    /// immediate repeats).
    pub fn push_history(&mut self, entry: &str) {
        if entry.is_empty()
            || entry.len() > MAX_HISTORY_BYTES
            || self.history.back().map(String::as_str) == Some(entry)
        {
            return;
        }
        self.history_bytes += entry.len();
        self.history.push_back(entry.to_string());
        while self.history.len() > MAX_HISTORY_ENTRIES || self.history_bytes > MAX_HISTORY_BYTES {
            if let Some(old) = self.history.pop_front() {
                self.history_bytes -= old.len();
            } else {
                break;
            }
        }
    }

    /// Reads one entry in non-canonical raw mode, handling editing keys,
    /// history, late-reply filtering (OSC 11 / DA1 within 64 chars and 25 ms),
    /// escape sequences, and display-width-aware wrapped redraws.
    pub fn read_raw_line<I: PromptInput>(
        &mut self,
        reader: &mut I,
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
            let (b, from_replay) = if let Some(b) = self.replay.pop_front() {
                (b, true)
            } else {
                match reader.read_byte() {
                    Ok(Some(b)) => (b, false),
                    Ok(None) => {
                        if chars.is_empty() {
                            return PromptRead::Eof;
                        }
                        let line: String = chars.into_iter().collect();
                        return PromptRead::Line(line.into_bytes());
                    }
                    Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                    Err(e) => return PromptRead::IoError(e),
                }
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
                            if cursor == chars.len()
                                && ch_w > 0
                                && append_stays_separate_cluster(&chars, ch, ch_w)
                            {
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
                0x1b if !from_replay => {
                    // Escape sequence (late OSC 11 / DA1 reply, bracketed
                    // paste marker, CSI/SS3 editing key, or Alt+<key>).
                    match read_escape_key(reader, self.in_bracketed_paste) {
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
                        Ok(EscapeKey::PasteStart) => {
                            self.in_bracketed_paste = true;
                        }
                        Ok(EscapeKey::PasteEnd) => {
                            self.in_bracketed_paste = false;
                        }
                        Ok(EscapeKey::Replay(bytes)) => {
                            for byte in bytes.into_iter().rev() {
                                self.replay.push_front(byte);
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
    /// Reads raw bytes up to and including `\n` (or EOF) when raw terminal mode
    /// is not active, optionally dropping late OSC 11 and DA1 terminal replies
    /// within the shared 64-character / 25 ms prompt rule when `stdin` is a
    /// terminal.
    pub fn read_cooked_line<I: PromptInput, F: FnMut() -> bool>(
        &mut self,
        reader: &mut I,
        buf: &mut Vec<u8>,
        filter_late_replies: bool,
        mut check_sigint: F,
    ) -> PromptRead {
        buf.clear();
        loop {
            let (b, from_replay) = if let Some(b) = self.replay.pop_front() {
                (b, true)
            } else {
                match reader.read_byte() {
                    Ok(Some(b)) => (b, false),
                    Ok(None) => {
                        if buf.is_empty() {
                            return PromptRead::Eof;
                        }
                        return PromptRead::Line(std::mem::take(buf));
                    }
                    Err(e) if e.kind() == io::ErrorKind::Interrupted => {
                        if check_sigint() {
                            let was_empty = buf.is_empty();
                            buf.clear();
                            self.replay.clear();
                            return if was_empty {
                                PromptRead::EmptyCtrlC
                            } else {
                                PromptRead::ClearLine
                            };
                        }
                        continue;
                    }
                    Err(e) => return PromptRead::IoError(e),
                }
            };

            if filter_late_replies && b == 0x1b && !from_replay {
                match scan_cooked_escape(reader, self.in_bracketed_paste) {
                    Ok(EscapeKey::Ignored) => continue,
                    Ok(EscapeKey::PasteStart) => {
                        self.in_bracketed_paste = true;
                        continue;
                    }
                    Ok(EscapeKey::PasteEnd) => {
                        self.in_bracketed_paste = false;
                        continue;
                    }
                    Ok(EscapeKey::Replay(bytes)) => {
                        for byte in bytes.into_iter().rev() {
                            self.replay.push_front(byte);
                        }
                        continue;
                    }
                    Ok(_) => continue,
                    Err(e) if e.kind() == io::ErrorKind::Interrupted => {
                        if check_sigint() {
                            let was_empty = buf.is_empty();
                            buf.clear();
                            self.replay.clear();
                            return if was_empty {
                                PromptRead::EmptyCtrlC
                            } else {
                                PromptRead::ClearLine
                            };
                        }
                        buf.push(b);
                        continue;
                    }
                    Err(e) => return PromptRead::IoError(e),
                }
            }

            buf.push(b);
            if b == b'\n' {
                return PromptRead::Line(std::mem::take(buf));
            }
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
    PasteStart,
    PasteEnd,
    /// Bytes to replay as ordinary typed input (without re-entering escape
    /// parsing on the replayed bytes).
    Replay(Vec<u8>),
    Ignored,
}

#[cfg(test)]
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

/// Counts how many UTF-8 characters (leading/ASCII bytes) are represented by
/// `buf`.
fn utf8_char_count(buf: &[u8]) -> usize {
    buf.iter().filter(|&&b| (b & 0xc0) != 0x80).count()
}

/// Scans a DA1 reply candidate (`ESC [ ? [0-9;]* c`, <= 64 chars, <= 25 ms
/// gap) starting after `ESC [ ?`. Returns `Ok(None)` when a complete reply was
/// consumed and should be dropped, or `Ok(Some(bytes))` with the prefix to
/// replay as typed input.
fn scan_da1_reply<I: PromptInput>(reader: &mut I) -> io::Result<Option<Vec<u8>>> {
    let mut buf = vec![0x1b, b'[', b'?'];
    loop {
        if buf.len() >= LATE_REPLY_MAX_CHARS {
            return Ok(Some(buf));
        }
        match reader.read_byte_timeout(LATE_REPLY_GAP_TIMEOUT)? {
            TimedRead::Byte(b'c') => return Ok(None),
            TimedRead::Byte(b) if b.is_ascii_digit() || b == b';' => buf.push(b),
            TimedRead::Byte(b) => {
                buf.push(b);
                return Ok(Some(buf));
            }
            TimedRead::Timeout | TimedRead::Eof => return Ok(Some(buf)),
        }
    }
}

/// Scans an OSC 11 reply candidate (`ESC ] 1 1 ; ... (BEL | ESC \)`, <= 64
/// characters, <= 25 ms gap) starting after `ESC ]`. Returns `Ok(None)` when a
/// complete reply was consumed and should be dropped, or `Ok(Some(bytes))` with
/// the prefix to replay as typed input.
fn scan_osc11_reply<I: PromptInput>(reader: &mut I) -> io::Result<Option<Vec<u8>>> {
    let mut buf = vec![0x1b, b']'];
    for &expected in b"11;" {
        match reader.read_byte_timeout(LATE_REPLY_GAP_TIMEOUT)? {
            TimedRead::Byte(b) if b == expected => buf.push(b),
            TimedRead::Byte(b) => {
                buf.push(b);
                return Ok(Some(buf));
            }
            TimedRead::Timeout | TimedRead::Eof => return Ok(Some(buf)),
        }
    }
    let mut prev_esc = false;
    loop {
        match reader.read_byte_timeout(LATE_REPLY_GAP_TIMEOUT)? {
            TimedRead::Byte(b) => {
                buf.push(b);
                let chars = utf8_char_count(&buf);
                if chars > LATE_REPLY_MAX_CHARS || buf.len() > LATE_REPLY_MAX_CHARS * 4 {
                    return Ok(Some(buf));
                }
                if b == 0x07 {
                    return Ok(None);
                }
                if prev_esc {
                    if b == b'\\' {
                        return Ok(None);
                    }
                    return Ok(Some(buf));
                }
                prev_esc = b == 0x1b;
                if chars == LATE_REPLY_MAX_CHARS {
                    // Still unterminated at 64 chars; any terminator would push
                    // the reply past 64 characters.
                    return Ok(Some(buf));
                }
            }
            TimedRead::Timeout | TimedRead::Eof => return Ok(Some(buf)),
        }
    }
}

/// Scans `ESC` in cooked mode, dropping only late OSC 11 / DA1 replies (outside
/// bracketed paste) and replaying every other byte sequence verbatim.
fn scan_cooked_escape<I: PromptInput>(
    reader: &mut I,
    in_bracketed_paste: bool,
) -> io::Result<EscapeKey> {
    let second = match reader.read_byte_timeout(LATE_REPLY_GAP_TIMEOUT)? {
        TimedRead::Byte(b) => b,
        TimedRead::Timeout | TimedRead::Eof => return Ok(EscapeKey::Replay(vec![0x1b])),
    };

    if in_bracketed_paste {
        if second == b'[' {
            let mut buf = vec![0x1b, b'['];
            for &expected in b"201~" {
                match reader.read_byte_timeout(LATE_REPLY_GAP_TIMEOUT)? {
                    TimedRead::Byte(b) if b == expected => buf.push(b),
                    TimedRead::Byte(b) => {
                        buf.push(b);
                        return Ok(EscapeKey::Replay(buf));
                    }
                    TimedRead::Timeout | TimedRead::Eof => return Ok(EscapeKey::Replay(buf)),
                }
            }
            return Ok(EscapeKey::PasteEnd);
        }
        return Ok(EscapeKey::Replay(vec![0x1b, second]));
    }

    match second {
        b'[' => {
            let third = match reader.read_byte_timeout(LATE_REPLY_GAP_TIMEOUT)? {
                TimedRead::Byte(b) => b,
                TimedRead::Timeout | TimedRead::Eof => {
                    return Ok(EscapeKey::Replay(vec![0x1b, b'[']));
                }
            };
            if third == b'?' {
                return Ok(match scan_da1_reply(reader)? {
                    None => EscapeKey::Ignored,
                    Some(buf) => EscapeKey::Replay(buf),
                });
            }
            if third == b'2' {
                let mut buf = vec![0x1b, b'[', b'2'];
                for &expected in b"00~" {
                    match reader.read_byte_timeout(LATE_REPLY_GAP_TIMEOUT)? {
                        TimedRead::Byte(b) if b == expected => buf.push(b),
                        TimedRead::Byte(b) => {
                            buf.push(b);
                            return Ok(EscapeKey::Replay(buf));
                        }
                        TimedRead::Timeout | TimedRead::Eof => return Ok(EscapeKey::Replay(buf)),
                    }
                }
                return Ok(EscapeKey::PasteStart);
            }
            Ok(EscapeKey::Replay(vec![0x1b, b'[', third]))
        }
        b']' => Ok(match scan_osc11_reply(reader)? {
            None => EscapeKey::Ignored,
            Some(buf) => EscapeKey::Replay(buf),
        }),
        // `Opt-Enter` is `Enter` in line mode, where an entry is one line.
        b'\n' => Ok(EscapeKey::Replay(vec![b'\n'])),
        _ => Ok(EscapeKey::Replay(vec![0x1b, second])),
    }
}

/// Parses an escape sequence starting after `0x1b` (`ESC`).
///
/// Late terminal replies follow the shared Flan prompt rule:
/// * Outside bracketed paste, an OSC 11 reply (`ESC ] 1 1 ; ... BEL` or
///   `ESC ] 1 1 ; ... ESC \`) or a DA1 reply (`ESC [ ? [0-9;]* c`) of at most
///   64 characters with at most 25 ms between pieces is dropped whole.
/// * Any reply inside a bracketed paste, longer than 64 characters, with a gap
///   over 25 ms between pieces, or any other OSC sequence is replayed so its
///   characters are read as typed.
fn read_escape_key<I: PromptInput>(
    reader: &mut I,
    in_bracketed_paste: bool,
) -> io::Result<EscapeKey> {
    let second = match reader.read_byte_timeout(LATE_REPLY_GAP_TIMEOUT)? {
        TimedRead::Byte(b) => b,
        TimedRead::Timeout | TimedRead::Eof => return Ok(EscapeKey::Ignored),
    };

    if in_bracketed_paste {
        // Inside a bracketed paste, only recognize the paste-end marker
        // `ESC [ 2 0 1 ~`; replay everything else (including OSC 11 and DA1
        // replies) as typed text.
        if second == b'[' {
            let mut buf = vec![0x1b, b'['];
            const END_REST: &[u8] = b"201~";
            for &expected in END_REST {
                match reader.read_byte_timeout(LATE_REPLY_GAP_TIMEOUT)? {
                    TimedRead::Byte(b) if b == expected => buf.push(b),
                    TimedRead::Byte(b) => {
                        buf.push(b);
                        return Ok(EscapeKey::Replay(buf));
                    }
                    TimedRead::Timeout | TimedRead::Eof => return Ok(EscapeKey::Replay(buf)),
                }
            }
            return Ok(EscapeKey::PasteEnd);
        }
        return Ok(EscapeKey::Replay(vec![0x1b, second]));
    }

    match second {
        b'[' => {
            let third = match reader.read_byte_timeout(LATE_REPLY_GAP_TIMEOUT)? {
                TimedRead::Byte(b) => b,
                TimedRead::Timeout | TimedRead::Eof => {
                    return Ok(EscapeKey::Replay(vec![0x1b, b'[']));
                }
            };
            if third == b'?' {
                // DA1 reply candidate: `ESC [ ? [0-9;]* c`, <= 64 chars, <= 25 ms gap.
                return Ok(match scan_da1_reply(reader)? {
                    None => EscapeKey::Ignored,
                    Some(buf) => EscapeKey::Replay(buf),
                });
            }

            // Ordinary CSI key sequence: `ESC [` + params/intermediates + final.
            let mut params = Vec::new();
            let final_byte = if (0x40..=0x7e).contains(&third) {
                third
            } else if (0x20..=0x3f).contains(&third) {
                params.push(third);
                loop {
                    let Some(b) = reader.read_byte()? else {
                        return Ok(EscapeKey::Ignored);
                    };
                    if (0x40..=0x7e).contains(&b) {
                        break b;
                    }
                    if params.len() < 32 {
                        params.push(b);
                    }
                    if !(0x20..=0x3f).contains(&b) {
                        return Ok(EscapeKey::Ignored);
                    }
                }
            } else {
                return Ok(EscapeKey::Ignored);
            };
            let key = match (params.as_slice(), final_byte) {
                (b"", b'A') => EscapeKey::Up,
                (b"", b'B') => EscapeKey::Down,
                (b"", b'C') => EscapeKey::Right,
                (b"", b'D') => EscapeKey::Left,
                (b"", b'H') | (b"1", b'~') | (b"7", b'~') => EscapeKey::Home,
                (b"", b'F') | (b"4", b'~') | (b"8", b'~') => EscapeKey::End,
                (b"3", b'~') => EscapeKey::Delete,
                (b"200", b'~') => EscapeKey::PasteStart,
                (b"201", b'~') => EscapeKey::PasteEnd,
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
            let Some(third) = reader.read_byte()? else {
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
            // Only OSC 11 replies (`ESC ] 1 1 ; ... (BEL | ESC \)`) of at most
            // 64 characters with <= 25 ms gaps are dropped; any other OSC
            // sequence is replayed as typed.
            Ok(match scan_osc11_reply(reader)? {
                None => EscapeKey::Ignored,
                Some(buf) => EscapeKey::Replay(buf),
            })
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

/// Returns `true` when appending `ch` (with standalone width `ch_w > 0`) to
/// `chars` adds exactly `ch_w` columns without joining the preceding cluster
/// (such as ZWJ emoji `👩‍💻`, skin-tone modifiers, keycap sequences, Hangul
/// Jamo, or regional indicator pairs).
fn append_stays_separate_cluster(chars: &[char], ch: char, ch_w: usize) -> bool {
    if chars.is_empty() {
        return true;
    }
    // Regional indicator pairs depend on run parity; redraw them cleanly.
    if ('\u{1f1e6}'..='\u{1f1ff}').contains(&ch) {
        return false;
    }
    // Measure a bounded trailing window (at most 52 scalars, stopping at an
    // ASCII scalar that cannot start a keycap sequence) so ordinary long pastes
    // stay O(N) while every ZWJ / modifier / keycap join is detected.
    const MAX_TAIL_CHARS: usize = 52;
    let min_start = chars.len().saturating_sub(MAX_TAIL_CHARS);
    let mut start = chars.len();
    while start > min_start {
        let prev = chars[start - 1];
        if prev.is_ascii() && !matches!(prev, '#' | '*' | '0'..='9') {
            break;
        }
        start -= 1;
    }
    if start == chars.len() {
        return true;
    }
    let mut tail: String = chars[start..].iter().collect();
    let before_w = flan::text_width::display_width(&tail);
    tail.push(ch);
    let after_w = flan::text_width::display_width(&tail);
    after_w == before_w + ch_w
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
/// the logical cursor at `cursor` in a terminal of width `cols` in a single
/// linear pass over `flan::text_width::cells`, matching Unicode grapheme
/// cluster widths (including ZWJ emoji sequences and combining marks).
fn layout_cells(
    prompt: &str,
    chars: &[char],
    cursor: usize,
    cols: usize,
) -> (usize, usize, usize, usize) {
    let mut row = 0usize;
    let mut col = 0usize;
    for cell in flan::text_width::cells(prompt) {
        advance_cell(&mut row, &mut col, cell.width, cols);
    }
    let mut cur_row = row;
    let mut cur_col = col;
    let line: String = chars.iter().collect();
    let mut char_idx = 0usize;
    for cell in flan::text_width::cells(&line) {
        let cell_chars = cell.text.chars().count();
        let w = cell.width;
        if cursor == char_idx {
            if (w > 0 && col >= cols) || (w > 1 && col + w > cols && col > 0) {
                cur_row = row + 1;
                cur_col = 0;
            } else {
                cur_row = row;
                cur_col = col;
            }
        }
        advance_cell(&mut row, &mut col, w, cols);
        if cursor > char_idx && cursor < char_idx + cell_chars {
            cur_row = row;
            cur_col = col;
        }
        char_idx += cell_chars;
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
    use std::time::Duration;

    use super::{BlockingInput, LineEditor, PromptInput, PromptRead, TimedRead};

    fn read_str(editor: &mut LineEditor, input: &[u8]) -> (PromptRead, String) {
        read_str_cols(editor, input, 80)
    }

    fn read_str_cols(editor: &mut LineEditor, input: &[u8], cols: usize) -> (PromptRead, String) {
        let mut cur = Cursor::new(input);
        let mut inp = BlockingInput(&mut cur);
        let mut echo = Vec::new();
        let res = editor.read_raw_line(&mut inp, &mut echo, "> ", cols);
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
        let mut inp = BlockingInput(&mut cur);
        let mut echo = Vec::new();
        let PromptRead::Line(first) = ed.read_raw_line(&mut inp, &mut echo, "> ", 80) else {
            panic!("expected first line");
        };
        let PromptRead::Line(second) = ed.read_raw_line(&mut inp, &mut echo, "> ", 80) else {
            panic!("expected second line");
        };
        let PromptRead::Eof = ed.read_raw_line(&mut inp, &mut echo, "> ", 80) else {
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

    #[test]
    fn late_reply_rule_drops_valid_osc11_da1_and_keeps_overlong_slow_other_and_pasted() {
        // 1. Late OSC 11 and DA1 replies (<= 64 chars) are dropped whole, keeping
        //    typed text before and after intact.
        let mut ed = LineEditor::new();
        let (res, _) = read_str(
            &mut ed,
            b"10 * \x1b]11;rgb:1010/1010/1010\x1b\\\x1b[?62;c1 + 1\r",
        );
        let PromptRead::Line(bytes) = res else {
            panic!("expected Line");
        };
        assert_eq!(bytes, b"10 * 1 + 1");

        // 2. Exactly 64-char OSC 11 reply (BEL) is dropped; 65-char is read as typed.
        let payload_58 = "a".repeat(58);
        let osc_64 = format!("x\x1b]11;{payload_58}\x07y\r");
        let (res, _) = read_str(&mut ed, osc_64.as_bytes());
        let PromptRead::Line(bytes) = res else {
            panic!("expected Line");
        };
        assert_eq!(bytes, b"xy");

        let payload_59 = "a".repeat(59);
        let osc_65 = format!("x\x1b]11;{payload_59}\x07y\r");
        let (res, _) = read_str(&mut ed, osc_65.as_bytes());
        let PromptRead::Line(bytes) = res else {
            panic!("expected Line");
        };
        assert_eq!(bytes, format!("x]11;{payload_59}y").into_bytes());

        // 3. Exactly 64-char DA1 reply is dropped; 65-char DA1 is read as typed.
        let digits_60 = "1".repeat(60);
        let da1_64 = format!("x\x1b[?{digits_60}cy\r");
        let (res, _) = read_str(&mut ed, da1_64.as_bytes());
        let PromptRead::Line(bytes) = res else {
            panic!("expected Line");
        };
        assert_eq!(bytes, b"xy");

        let digits_61 = "1".repeat(61);
        let da1_65 = format!("x\x1b[?{digits_61}cy\r");
        let (res, _) = read_str(&mut ed, da1_65.as_bytes());
        let PromptRead::Line(bytes) = res else {
            panic!("expected Line");
        };
        assert_eq!(bytes, format!("x[?{digits_61}cy").into_bytes());

        // 4. Other OSC sequences (not OSC 11) are read as typed.
        let (res, _) = read_str(&mut ed, b"x\x1b]0;title\x07y\r");
        let PromptRead::Line(bytes) = res else {
            panic!("expected Line");
        };
        assert_eq!(bytes, b"x]0;titley");

        // 5. Replies inside a bracketed paste are read as typed.
        let (res, _) = read_str(
            &mut ed,
            b"\x1b[200~\x1b]11;rgb:1010/1010/1010\x07\x1b[?62;c\x1b[201~\r",
        );
        let PromptRead::Line(bytes) = res else {
            panic!("expected Line");
        };
        assert_eq!(bytes, b"]11;rgb:1010/1010/1010[?62;c");

        // 6. Gap > 25 ms between pieces causes the reply to be read as typed.
        struct GappedInput {
            events: std::collections::VecDeque<Option<u8>>, // None => simulated >25 ms timeout
        }
        impl PromptInput for GappedInput {
            fn read_byte(&mut self) -> std::io::Result<Option<u8>> {
                while let Some(ev) = self.events.pop_front() {
                    if let Some(b) = ev {
                        return Ok(Some(b));
                    }
                }
                Ok(None)
            }
            fn read_byte_timeout(&mut self, _timeout: Duration) -> std::io::Result<TimedRead> {
                match self.events.pop_front() {
                    Some(Some(b)) => Ok(TimedRead::Byte(b)),
                    Some(None) => Ok(TimedRead::Timeout),
                    None => Ok(TimedRead::Eof),
                }
            }
        }
        let mut events = std::collections::VecDeque::new();
        for &b in b"x\x1b]11;rgb:" {
            events.push_back(Some(b));
        }
        events.push_back(None); // > 25 ms gap
        for &b in b"1010/1010/1010\x07y\r" {
            events.push_back(Some(b));
        }
        let mut gapped = GappedInput { events };
        let mut echo = Vec::new();
        let res = ed.read_raw_line(&mut gapped, &mut echo, "> ", 80);
        let PromptRead::Line(bytes) = res else {
            panic!("expected Line");
        };
        assert_eq!(bytes, b"x]11;rgb:1010/1010/1010y");
    }

    #[test]
    fn zwj_emoji_append_and_backspace_at_wrap_boundary_stay_single_row() {
        // In 10 columns, prompt `"> "` (2) + 6 ASCII `'a'` (6) + `"👩‍💻"` (2)
        // fills row 0 cleanly (total 10 columns, 0 wraps). Appending `"👩‍💻"`
        // must NOT charge 4 columns (2 + 2) and falsely wrap to row 1, so a
        // following Backspace must stay on row 0 without emitting `\x1b[1A`.
        let mut ed = LineEditor::new();
        let mut input = Vec::new();
        input.extend_from_slice(b"aaaaaa");
        input.extend_from_slice("👩‍💻".as_bytes());
        input.push(0x7f); // Backspace drops `💻`
        input.push(b'\r');
        let (res, echo) = read_str_cols(&mut ed, &input, 10);
        let PromptRead::Line(bytes) = res else {
            panic!("expected Line");
        };
        assert_eq!(bytes, "aaaaaa👩\u{200d}".as_bytes());
        assert!(
            !echo.contains("\x1b[1A"),
            "ZWJ emoji at exact wrap boundary falsely wrapped to row 1: {echo:?}"
        );

        // Long line redraw is linear and finishes cleanly.
        let long_chars: Vec<char> = "é".repeat(5_000).chars().collect();
        let (end_row, end_col, cur_row, cur_col) =
            super::layout_cells("> ", &long_chars, 2_500, 80);
        assert_eq!((end_row, end_col), (62, 42));
        assert_eq!((cur_row, cur_col), (31, 22));
    }

    #[test]
    fn cooked_prompt_filters_late_replies_and_keeps_other_escapes() {
        let mut ed = LineEditor::new();
        let mut cur = Cursor::new(b"1\x1b[?1;2c+2\n");
        let mut inp = BlockingInput(&mut cur);
        let mut buf = Vec::new();
        let PromptRead::Line(bytes) = ed.read_cooked_line(&mut inp, &mut buf, true, || false)
        else {
            panic!("expected Line");
        };
        assert_eq!(bytes, b"1+2\n");

        // Unrelated escape sequence in cooked mode is preserved verbatim.
        let mut cur = Cursor::new(b"1\x1b]0;title\x07+2\n");
        let mut inp = BlockingInput(&mut cur);
        let PromptRead::Line(bytes) = ed.read_cooked_line(&mut inp, &mut buf, true, || false)
        else {
            panic!("expected Line");
        };
        assert_eq!(bytes, b"1\x1b]0;title\x07+2\n");
    }

    #[test]
    fn history_is_bounded_by_entry_count_and_byte_size() {
        let mut ed = LineEditor::new();
        for i in 0..2_500 {
            ed.push_history(&format!("fn f(x) => x + {i}"));
        }
        assert_eq!(ed.history.len(), super::MAX_HISTORY_ENTRIES);
        assert_eq!(
            ed.history.front().map(String::as_str),
            Some("fn f(x) => x + 1500")
        );
        assert_eq!(
            ed.history.back().map(String::as_str),
            Some("fn f(x) => x + 2499")
        );

        let mut ed_bytes = LineEditor::new();
        let big = "x".repeat(200_000);
        for i in 0..10 {
            ed_bytes.push_history(&format!("{i}:{big}"));
        }
        assert!(ed_bytes.history_bytes <= super::MAX_HISTORY_BYTES);
        assert!(ed_bytes.history.len() <= 5);
    }
}
