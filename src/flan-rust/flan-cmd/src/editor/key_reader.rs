//! Raw-mode terminal input parser (`KeyReader`) and streaming UTF-8 decoder.
//!
//! Ported from `src/flan-js/session-editor/export/KeyReader.js`.

use super::late_reply;

/// One decoded keyboard/terminal event.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum KeyEvent {
    Text(String),
    Paste(String),
    LineStart,
    LineEnd,
    Left,
    Right,
    Up,
    Down,
    WordStart,
    WordEnd,
    Backspace,
    Delete,
    DeleteWordBefore,
    DeleteToLineEnd,
    DeleteToLineStart,
    DeleteOrEnd,
    Interrupt,
    Suspend,
    ClearScreen,
    Enter,
    NewLine,
}

const PASTE_END: &str = "\x1b[201~";
const PASTE_END_PREFIXES: &[&str] = &["\x1b[201", "\x1b[20", "\x1b[2", "\x1b[", "\x1b"];
const OPT_O: &str = "\x1bO";

/// Stateful raw-mode escape-sequence and bracketed-paste parser.
#[derive(Default)]
pub struct KeyReader {
    held: String,
    is_waiting: bool,
    in_paste: bool,
    saw_return: bool,
}

impl KeyReader {
    pub fn new() -> Self {
        Self::default()
    }

    /// Whether what is held is surely the start of a reply of the terminal's, whose
    /// rest may yet be a while in coming.
    pub fn is_replying(&self) -> bool {
        late_reply::is_sure_start(&self.held)
    }

    /// Whether the caller should call [`flush`] if no more input arrives soon.
    pub fn is_waiting(&self) -> bool {
        self.is_waiting
    }

    /// Flushes any held partial escape sequence as typed input (dropping the
    /// leading lone `ESC`).
    pub fn flush(&mut self) -> Vec<KeyEvent> {
        let held = std::mem::take(&mut self.held);
        self.is_waiting = false;
        if held.is_empty() {
            return Vec::new();
        }
        // `held` always starts with single-byte `\x1b`.
        self.read_unheld(&held[1..])
    }

    /// Reads a chunk of decoded UTF-8 terminal input into [`KeyEvent`]s.
    pub fn read(&mut self, text: &str) -> Vec<KeyEvent> {
        let all = if self.held.is_empty() {
            text.to_string()
        } else {
            let mut s = std::mem::take(&mut self.held);
            s.push_str(text);
            s
        };
        self.is_waiting = false;
        self.read_unheld(&all)
    }

    fn hold(&mut self, text: &str, is_waiting: bool) {
        self.held.clear();
        self.held.push_str(text);
        self.is_waiting = is_waiting;
    }

    fn read_unheld(&mut self, text: &str) -> Vec<KeyEvent> {
        let mut events = Vec::new();
        let mut at = 0usize;

        while at < text.len() {
            let rest = &text[at..];

            if self.in_paste {
                at += self.read_paste(rest, &mut events);
            } else if rest.starts_with('\x1b') {
                at += self.read_escape(rest, &mut events);
            } else if rest.starts_with('\n') && self.saw_return {
                self.saw_return = false;
                at += 1;
            } else {
                let first = rest.chars().next().expect("rest is non-empty");
                if first.is_control() {
                    let len = first.len_utf8();
                    self.saw_return = first == '\r';
                    if let Some(ev) = control_key(first) {
                        events.push(ev);
                    }
                    at += len;
                } else {
                    let end = rest
                        .char_indices()
                        .find(|&(_, c)| c.is_control())
                        .map_or(rest.len(), |(i, _)| i);
                    self.saw_return = false;
                    events.push(KeyEvent::Text(rest[..end].to_string()));
                    at += end;
                }
            }
        }

        events
    }

    fn read_escape(&mut self, rest: &str, events: &mut Vec<KeyEvent>) -> usize {
        self.saw_return = false;

        let reply = late_reply::length_at(rest);
        if reply != 0 {
            return reply;
        }
        if late_reply::is_start(rest) || rest == OPT_O {
            self.hold(rest, true);
            return rest.len();
        }

        if let Some(seq_len) = match_escape_sequence(rest) {
            let body = &rest[1..seq_len];
            if body == "[200~" {
                self.in_paste = true;
            } else if let Some(ev) = sequence_key(body) {
                events.push(ev);
            }
            return seq_len;
        }

        if is_sequence_start(rest) {
            self.hold(rest, false);
            return rest.len();
        }

        // A lone Escape before something that does not start a sequence.
        1
    }

    fn read_paste(&mut self, rest: &str, events: &mut Vec<KeyEvent>) -> usize {
        let end = rest.find(PASTE_END);
        let (raw_text, used) = if let Some(pos) = end {
            self.in_paste = false;
            (&rest[..pos], pos + PASTE_END.len())
        } else {
            let mut text_slice = rest;
            for &prefix in PASTE_END_PREFIXES {
                if let Some(before) = rest.strip_suffix(prefix) {
                    text_slice = before;
                    self.hold(prefix, false);
                    break;
                }
            }
            (text_slice, rest.len())
        };

        if !raw_text.is_empty() {
            let skip = usize::from(self.saw_return && raw_text.starts_with('\n'));
            self.saw_return = raw_text.ends_with('\r');
            let normalized = normalize_paste_newlines(&raw_text[skip..]);
            if !normalized.is_empty() {
                events.push(KeyEvent::Paste(normalized));
            }
        }

        if end.is_some() {
            self.saw_return = false;
        }

        used
    }
}

fn control_key(ch: char) -> Option<KeyEvent> {
    Some(match ch {
        '\x01' => KeyEvent::LineStart,
        '\x02' => KeyEvent::Left,
        '\x03' => KeyEvent::Interrupt,
        '\x04' => KeyEvent::DeleteOrEnd,
        '\x05' => KeyEvent::LineEnd,
        '\x06' => KeyEvent::Right,
        '\x08' | '\x7f' => KeyEvent::Backspace,
        '\n' | '\r' => KeyEvent::Enter,
        '\x0b' => KeyEvent::DeleteToLineEnd,
        '\x0c' => KeyEvent::ClearScreen,
        '\x0e' => KeyEvent::Down,
        '\x10' => KeyEvent::Up,
        '\x15' => KeyEvent::DeleteToLineStart,
        '\x17' => KeyEvent::DeleteWordBefore,
        '\x1a' => KeyEvent::Suspend,
        _ => return None,
    })
}

fn sequence_key(after_esc: &str) -> Option<KeyEvent> {
    Some(match after_esc {
        "[A" | "OA" => KeyEvent::Up,
        "[B" | "OB" => KeyEvent::Down,
        "[C" | "OC" => KeyEvent::Right,
        "[D" | "OD" => KeyEvent::Left,
        "[F" | "OF" | "[4~" | "[8~" => KeyEvent::LineEnd,
        "[H" | "OH" | "[1~" | "[7~" => KeyEvent::LineStart,
        "[3~" => KeyEvent::Delete,
        "[1;3C" | "[1;5C" | "f" => KeyEvent::WordEnd,
        "[1;3D" | "[1;5D" | "b" => KeyEvent::WordStart,
        "\x08" | "\x7f" => KeyEvent::DeleteWordBefore,
        "\r" | "\n" | "[13;2u" | "[13;3u" | "[27;2;13~" | "[27;3;13~" => KeyEvent::NewLine,
        _ => return None,
    })
}

/// Matches `KeyReader.#SEQUENCE_REGEX` at the start of `rest` (which starts
/// with `\x1b`), returning the matched byte length.
fn match_escape_sequence(rest: &str) -> Option<usize> {
    let after = rest.strip_prefix('\x1b')?;
    let bytes = after.as_bytes();
    let &first = bytes.first()?;

    if first == b'[' {
        // CSI (except private `?` sequences, which are never keys):
        // `ESC [ (?!?) [0-?]* [ -/]* [@-~]`.
        let mut i = 1usize;
        if bytes.get(i) == Some(&b'?') {
            return None;
        }
        while i < bytes.len() && (0x30..=0x3f).contains(&bytes[i]) {
            i += 1;
        }
        while i < bytes.len() && (0x20..=0x2f).contains(&bytes[i]) {
            i += 1;
        }
        if i < bytes.len() && (0x40..=0x7e).contains(&bytes[i]) {
            return Some(1 + i + 1);
        }
        return None;
    }

    if first == b'O' {
        let ch = after[1..].chars().next()?;
        if !ch.is_control() {
            return Some(2 + ch.len_utf8());
        }
        return None;
    }

    if matches!(first, 0x08 | 0x7f | b'\r' | b'\n') {
        return Some(2);
    }

    let ch = after.chars().next()?;
    if !ch.is_control() && ch != '[' && ch != ']' && ch != 'O' {
        return Some(1 + ch.len_utf8());
    }

    None
}

/// Matches `KeyReader.#SEQUENCE_START_REGEX`:
/// `^\x1b\[(?!\?)[0-?]{1,32}[ -/]{0,8}$`.
fn is_sequence_start(rest: &str) -> bool {
    let Some(body) = rest.strip_prefix("\x1b[") else {
        return false;
    };
    let bytes = body.as_bytes();
    if bytes.is_empty() || bytes[0] == b'?' {
        return false;
    }
    let mut p = 0usize;
    while p < bytes.len() && (0x30..=0x3f).contains(&bytes[p]) {
        p += 1;
    }
    if p == 0 || p > 32 {
        return false;
    }
    let mut inter = 0usize;
    while p + inter < bytes.len() && (0x20..=0x2f).contains(&bytes[p + inter]) {
        inter += 1;
    }
    inter <= 8 && p + inter == bytes.len()
}

fn normalize_paste_newlines(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\r' {
            if chars.peek() == Some(&'\n') {
                chars.next();
            }
            out.push('\n');
        } else {
            out.push(ch);
        }
    }
    out
}

/// Incremental UTF-8 byte decoder matching Node's `StringDecoder('utf-8')`:
/// holds incomplete multi-byte sequences across chunk boundaries and replaces
/// invalid bytes with U+FFFD.
#[derive(Default)]
pub struct Utf8StreamDecoder {
    pending: Vec<u8>,
}

impl Utf8StreamDecoder {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn write(&mut self, chunk: &[u8]) -> String {
        if self.pending.is_empty()
            && let Ok(s) = std::str::from_utf8(chunk)
        {
            return s.to_string();
        }

        let mut buf = std::mem::take(&mut self.pending);
        buf.extend_from_slice(chunk);

        let mut out = String::new();
        let mut at = 0usize;
        while at < buf.len() {
            match std::str::from_utf8(&buf[at..]) {
                Ok(valid) => {
                    out.push_str(valid);
                    break;
                }
                Err(e) => {
                    let valid_len = e.valid_up_to();
                    if valid_len > 0 {
                        // SAFETY: `from_utf8` guaranteed `at..at + valid_len` is valid UTF-8.
                        let valid = std::str::from_utf8(&buf[at..at + valid_len]).unwrap();
                        out.push_str(valid);
                        at += valid_len;
                    }
                    if let Some(err_len) = e.error_len() {
                        out.push('\u{fffd}');
                        at += err_len;
                    } else {
                        // Incomplete valid UTF-8 sequence at end of buffer; keep
                        // for the next chunk.
                        self.pending.extend_from_slice(&buf[at..]);
                        break;
                    }
                }
            }
        }
        out
    }

    pub fn finish(&mut self) -> String {
        if self.pending.is_empty() {
            String::new()
        } else {
            self.pending.clear();
            "\u{fffd}".to_string()
        }
    }
}
