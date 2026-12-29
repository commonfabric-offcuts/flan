//! Line-mode input reader (`LineReader`) for `TERM=dumb` or non-TTY stdout.
//!
//! Ported from `src/flan-js/session-editor/export/LineReader.js`.

use super::key_reader::KeyEvent;
use super::late_reply;

/// Stateful reader for canonical line-mode input: drops late OSC 11 / DA1
/// replies, splits lines on `\r` / `\n` / `\r\n`, and recognizes `Opt-Enter`
/// (`\x1b\r`, `\x1b\n`) as [`KeyEvent::NewLine`].
#[derive(Default)]
pub struct LineReader {
    held: String,
    saw_return: bool,
}

impl LineReader {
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
        !self.held.is_empty()
    }

    /// Flushes any held partial late-reply prefix verbatim as text.
    pub fn flush(&mut self) -> Vec<KeyEvent> {
        let held = std::mem::take(&mut self.held);
        if held.is_empty() {
            Vec::new()
        } else {
            vec![KeyEvent::Text(held)]
        }
    }

    /// Reads a chunk of decoded UTF-8 input into [`KeyEvent`]s.
    pub fn read(&mut self, text: &str) -> Vec<KeyEvent> {
        let all = if self.held.is_empty() {
            text.to_string()
        } else {
            let mut s = std::mem::take(&mut self.held);
            s.push_str(text);
            s
        };

        let mut events = Vec::new();
        let mut at = 0usize;

        while at < all.len() {
            let rest = &all[at..];
            let reply = late_reply::length_at(rest);
            if reply != 0 {
                at += reply;
                continue;
            }
            if late_reply::is_start(rest) {
                self.held.push_str(rest);
                break;
            }

            if rest.starts_with("\x1b\r") || rest.starts_with("\x1b\n") {
                events.push(KeyEvent::NewLine);
                self.saw_return = false;
                at += 2;
            } else if rest.starts_with('\r') {
                events.push(KeyEvent::Enter);
                self.saw_return = true;
                at += 1;
            } else if rest.starts_with('\n') {
                if !self.saw_return {
                    events.push(KeyEvent::Enter);
                }
                self.saw_return = false;
                at += 1;
            } else {
                // Consume the first char (even if `\x1b`) plus all following
                // chars up to the next `\r`, `\n`, or `\x1b`.
                let first_len = rest.chars().next().expect("rest is non-empty").len_utf8();
                let tail_end = rest[first_len..]
                    .find(['\r', '\n', '\x1b'])
                    .map_or(rest.len(), |i| first_len + i);
                events.push(KeyEvent::Text(rest[..tail_end].to_string()));
                self.saw_return = false;
                at += tail_end;
            }
        }

        events
    }
}
