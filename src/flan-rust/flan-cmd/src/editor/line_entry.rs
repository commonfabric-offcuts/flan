//! Canonical line-mode entry accumulator (`LineEntry`) used when `TERM=dumb`
//! or `stdout` is not a terminal.
//!
//! Ported from `src/flan-js/session-editor/export/LineEntry.js`.

use super::KeyAction;
use super::key_reader::KeyEvent;

/// Entry accumulator for a terminal in line mode.
pub struct LineEntry {
    can_add_line: bool,
    text: String,
    is_drawn: bool,
}

impl LineEntry {
    pub fn new(can_add_line: bool) -> Self {
        Self {
            can_add_line,
            text: String::new(),
            is_drawn: false,
        }
    }

    pub fn is_empty(&self) -> bool {
        self.text.is_empty()
    }

    pub fn apply<W: FnMut(&str)>(&mut self, event: KeyEvent, write: &mut W) -> Option<KeyAction> {
        match event {
            KeyEvent::Text(text) => {
                self.text.push_str(&text);
                None
            }
            KeyEvent::NewLine if self.can_add_line => {
                self.text.push('\n');
                write("| ");
                None
            }
            _ => Some(KeyAction::Enter),
        }
    }

    pub fn draw<W: FnMut(&str)>(&mut self, write: &mut W) {
        if !self.is_drawn {
            self.is_drawn = true;
            write("> ");
        }
    }

    pub fn next<W: FnMut(&str)>(&mut self, is_sent: bool, write: &mut W) -> String {
        let text = std::mem::take(&mut self.text);
        self.draw(write);
        if !is_sent {
            write("\n");
        }
        self.is_drawn = false;
        text
    }
}
