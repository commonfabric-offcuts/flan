//! Interactive session line editor (`EntryEditor`, `KeyReader`, `LineEntry`,
//! `LineReader`).
//!
//! Ported from `src/flan-js/session-editor/`.

mod buffer;
mod cells;
mod history;
mod key_reader;
mod late_reply;
mod layout;
mod line_entry;
mod line_reader;
mod view;

use std::time::Duration;

use buffer::EntryBuffer;
pub use history::{EntryHistory, js_trim};
pub use key_reader::{KeyEvent, KeyReader, Utf8StreamDecoder};
pub use line_entry::LineEntry;
pub use line_reader::LineReader;
pub use view::{EntryView, ScreenSize};

/// How long to wait for the rest of what may be the start of an escape sequence.
const ESC_TIMEOUT: Duration = Duration::from_millis(25);

/// How long to wait for the rest of what is surely the start of a reply of the
/// terminal's.
const REPLY_TIMEOUT: Duration = Duration::from_secs(1);

/// Session-level action requested by a non-edit key.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KeyAction {
    Enter,
    Interrupt,
    End,
    Suspend,
}

/// Raw-mode multi-line interactive entry editor matching
/// `src/flan-js/session-editor/export/EntryEditor.js`.
#[derive(Default)]
pub struct EntryEditor {
    buffer: EntryBuffer,
    history: EntryHistory,
    /// Index in `history` (latest = `0`), or `None` for the new entry.
    history_index: Option<usize>,
    /// Draft text saved while browsing history.
    new_text: String,
    view: EntryView,
}

impl EntryEditor {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_empty(&self) -> bool {
        self.buffer.text().is_empty()
    }

    /// Applies a single key event to the entry, returning a [`KeyAction`] if
    /// the key is for the session loop rather than an edit.
    pub fn apply<W: FnMut(&str)>(&mut self, event: KeyEvent, write: &mut W) -> Option<KeyAction> {
        match event {
            KeyEvent::Backspace => self.buffer.delete_before(),
            KeyEvent::Delete => self.buffer.delete_after(),
            KeyEvent::DeleteToLineEnd => self.buffer.delete_to_line_end(),
            KeyEvent::DeleteToLineStart => self.buffer.delete_to_line_start(),
            KeyEvent::DeleteWordBefore => self.buffer.delete_word_before(),
            KeyEvent::Left => self.buffer.move_left(),
            KeyEvent::LineEnd => self.buffer.move_to_line_end(),
            KeyEvent::LineStart => self.buffer.move_to_line_start(),
            KeyEvent::NewLine => self.buffer.insert("\n"),
            KeyEvent::Paste(text) | KeyEvent::Text(text) => self.buffer.insert(&text),
            KeyEvent::Right => self.buffer.move_right(),
            KeyEvent::WordEnd => self.buffer.move_to_word_end(),
            KeyEvent::WordStart => self.buffer.move_to_word_start(),
            KeyEvent::ClearScreen => self.view.clear_screen(write),
            KeyEvent::DeleteOrEnd => {
                if self.is_empty() {
                    return Some(KeyAction::End);
                }
                self.buffer.delete_after();
            }
            KeyEvent::Down => {
                if !self.buffer.move_down()
                    && let Some(idx) = self.history_index
                {
                    let target = idx.checked_sub(1);
                    self.go_to_history(target);
                }
            }
            KeyEvent::Up => {
                if !self.buffer.move_up() {
                    let target = Some(self.history_index.map_or(0, |i| i + 1));
                    self.go_to_history(target);
                }
            }
            KeyEvent::Enter => return Some(KeyAction::Enter),
            KeyEvent::Interrupt => return Some(KeyAction::Interrupt),
            KeyEvent::Suspend => return Some(KeyAction::Suspend),
        }
        None
    }

    /// Draws the current entry at `size`.
    pub fn draw<W: FnMut(&str)>(&mut self, size: ScreenSize, write: &mut W) {
        self.view.draw(
            self.buffer.text(),
            self.buffer.cursor(),
            self.buffer.clean_prefix(),
            size,
            write,
        );
        self.buffer.mark_clean();
    }

    /// Leaves the entire entry on screen with the cursor below it.
    pub fn leave<W: FnMut(&str)>(&mut self, size: ScreenSize, write: &mut W) {
        self.draw(size, write);
        self.view.finish(write);
    }

    /// Leaves the entry on screen, records it in history if `is_sent`, resets
    /// the buffer for the next entry, and returns the finished entry text.
    pub fn next<W: FnMut(&str)>(
        &mut self,
        is_sent: bool,
        size: ScreenSize,
        write: &mut W,
    ) -> String {
        let text = self.buffer.text().to_string();
        self.leave(size, write);

        if is_sent {
            self.history.add(&text);
        }

        self.buffer = EntryBuffer::new();
        self.history_index = None;
        self.new_text.clear();
        text
    }

    fn go_to_history(&mut self, target: Option<usize>) {
        if let Some(idx) = target
            && idx >= self.history.len()
        {
            return;
        }
        if self.history_index.is_none() {
            self.new_text = self.buffer.text().to_string();
        }
        self.history_index = target;
        let next_text = match target {
            None => self.new_text.clone(),
            Some(idx) => self.history.get(idx).unwrap_or("").to_string(),
        };
        self.buffer.set_text(next_text);
    }
}

/// Unified raw-mode or line-mode input reader for the interactive session loop.
pub enum InputReader {
    Raw(KeyReader),
    Line(LineReader),
}

impl InputReader {
    /// How long after what was read last to call [`Self::flush`], if nothing more is
    /// read. It's `None` if there is no need to.
    pub fn flush_timeout(&self) -> Option<Duration> {
        let (is_waiting, is_replying) = match self {
            Self::Raw(r) => (r.is_waiting(), r.is_replying()),
            Self::Line(r) => (r.is_waiting(), r.is_replying()),
        };
        is_waiting.then_some(if is_replying {
            REPLY_TIMEOUT
        } else {
            ESC_TIMEOUT
        })
    }

    pub fn read(&mut self, text: &str) -> Vec<KeyEvent> {
        match self {
            Self::Raw(r) => r.read(text),
            Self::Line(r) => r.read(text),
        }
    }

    pub fn flush(&mut self) -> Vec<KeyEvent> {
        match self {
            Self::Raw(r) => r.flush(),
            Self::Line(r) => r.flush(),
        }
    }
}

/// Unified raw-mode or line-mode entry controller for the interactive session
/// loop.
pub enum SessionEntry {
    Raw(EntryEditor),
    Line(LineEntry),
}

impl SessionEntry {
    pub fn is_empty(&self) -> bool {
        match self {
            Self::Raw(e) => e.is_empty(),
            Self::Line(e) => e.is_empty(),
        }
    }

    pub fn apply<W: FnMut(&str)>(&mut self, event: KeyEvent, write: &mut W) -> Option<KeyAction> {
        match self {
            Self::Raw(e) => e.apply(event, write),
            Self::Line(e) => e.apply(event, write),
        }
    }

    pub fn draw<W: FnMut(&str)>(&mut self, size: ScreenSize, write: &mut W) {
        match self {
            Self::Raw(e) => e.draw(size, write),
            Self::Line(e) => e.draw(write),
        }
    }

    pub fn leave<W: FnMut(&str)>(&mut self, size: ScreenSize, write: &mut W) {
        match self {
            Self::Raw(e) => e.leave(size, write),
            Self::Line(_) => {}
        }
    }

    pub fn next<W: FnMut(&str)>(
        &mut self,
        is_sent: bool,
        size: ScreenSize,
        write: &mut W,
    ) -> String {
        match self {
            Self::Raw(e) => e.next(is_sent, size, write),
            Self::Line(e) => e.next(is_sent, write),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::history::{MAX_BYTES, MAX_COUNT};
    use super::{
        ESC_TIMEOUT, EntryEditor, EntryHistory, InputReader, KeyAction, KeyEvent, KeyReader,
        LineEntry, LineReader, REPLY_TIMEOUT, ScreenSize, Utf8StreamDecoder,
    };

    /// Rust port of `src/flan-js/session-editor/test/TestScreen.js` verifying
    /// exact terminal screen rendering, deferred wrap, tmux-style erase-below,
    /// resize reflow, and cluster integrity.
    struct TestScreen {
        columns: usize,
        rows: usize,
        lines: Vec<Vec<String>>,
        wrapped: Vec<bool>,
        row: usize,
        column: usize,
    }

    impl TestScreen {
        fn new(columns: usize, rows: usize) -> Self {
            let blank = vec![" ".to_string(); columns];
            Self {
                columns,
                rows,
                lines: vec![blank; rows],
                wrapped: vec![false; rows],
                row: 0,
                column: 0,
            }
        }

        fn size(&self) -> ScreenSize {
            ScreenSize {
                columns: self.columns,
                rows: self.rows,
            }
        }

        fn shown(&self) -> String {
            let cursor_line = self.lines.len() - self.rows + self.row;
            let mut rendered = Vec::with_capacity(self.lines.len());
            for (i, line) in self.lines.iter().enumerate() {
                let s = if i == cursor_line {
                    let before: String = line[..self.column].concat();
                    let after: String = line[self.column..].concat();
                    format!("{before}▏{after}")
                } else {
                    line.concat()
                };
                rendered.push(s.trim_end().to_string());
            }
            rendered.join("\n").trim_end().to_string()
        }

        fn resize(&mut self, columns: usize) {
            let old = std::mem::take(&mut self.lines);
            let old_wrapped = std::mem::take(&mut self.wrapped);
            let cursor_line = old.len() - self.rows + self.row;
            let mut new_cursor: Option<usize> = None;
            let mut cells: Vec<String> = Vec::new();

            self.columns = columns;

            for (i, line) in old.into_iter().enumerate() {
                let cursor_at = if i == cursor_line {
                    Some(cells.len() + self.column)
                } else {
                    None
                };
                cells.extend(line);

                if old_wrapped[i] {
                    if cursor_at.is_some() {
                        new_cursor = cursor_at;
                    }
                    continue;
                }

                let start = self.lines.len();
                let at = cursor_at.or(new_cursor);
                let length = cells
                    .iter()
                    .rposition(|c| c != " ")
                    .map_or(1, |pos| pos + 1);

                let mut j = 0usize;
                while j < length {
                    let end = (j + columns).min(cells.len());
                    let mut row_cells: Vec<String> = cells[j..end].to_vec();
                    row_cells.resize(columns, " ".to_string());
                    self.lines.push(row_cells);
                    self.wrapped.push(j + columns < length);
                    j += columns;
                }

                if let Some(at_pos) = at {
                    self.row = start + (at_pos / columns);
                    self.column = at_pos % columns;
                    new_cursor = None;
                }

                cells.clear();
            }

            while self.lines.len() < self.rows {
                self.lines.push(vec![" ".to_string(); self.columns]);
                self.wrapped.push(false);
            }

            while self.lines.len() > self.rows
                && self.row < self.lines.len() - 1
                && self
                    .lines
                    .last()
                    .is_some_and(|l| l.iter().all(|c| c == " "))
            {
                self.lines.pop();
                self.wrapped.pop();
            }

            self.row -= self.lines.len() - self.rows;
        }

        fn write(&mut self, text: &str) {
            for cell in flan::text_width::cells(text) {
                if cell.text.starts_with('\x1b') {
                    self.control(cell.text);
                } else if cell.text == "\r" {
                    self.column = 0;
                } else if cell.text == "\n" {
                    self.line_feed();
                } else if cell.text == "\r\n" {
                    self.column = 0;
                    self.line_feed();
                } else {
                    self.print(cell.text, cell.width);
                }
            }
        }

        fn control(&mut self, seq: &str) {
            let body = seq
                .strip_prefix("\x1b[")
                .unwrap_or_else(|| panic!("Unexpected sequence: {seq:?}"));
            let final_ch = body
                .chars()
                .last()
                .unwrap_or_else(|| panic!("Unexpected sequence: {seq:?}"));
            let digits = &body[..body.len() - final_ch.len_utf8()];
            assert!(
                digits.bytes().all(|b| b.is_ascii_digit()),
                "Unexpected sequence: {seq:?}"
            );
            let count: usize = if digits.is_empty() {
                1
            } else {
                digits.parse().unwrap()
            };
            let first = self.lines.len() - self.rows;

            match final_ch {
                'A' => self.row = self.row.saturating_sub(count),
                'B' => self.row = (self.row + count).min(self.rows - 1),
                'C' => self.column = (self.column + count).min(self.columns - 1),
                'H' => {
                    self.row = 0;
                    self.column = 0;
                }
                'J' => {
                    let is_all = digits == "2";
                    if !is_all && self.row == 0 && self.column == 0 {
                        for _ in 0..self.rows {
                            self.lines.push(vec![" ".to_string(); self.columns]);
                            self.wrapped.push(false);
                        }
                        return;
                    }
                    let start_row = if is_all { 0 } else { self.row };
                    for i in start_row..self.rows {
                        let from = if is_all || i > self.row {
                            0
                        } else {
                            self.column
                        };
                        for cell in &mut self.lines[first + i][from..] {
                            *cell = " ".to_string();
                        }
                    }
                }
                'K' => {
                    let from = self.column.min(self.columns - 1);
                    for cell in &mut self.lines[first + self.row][from..] {
                        *cell = " ".to_string();
                    }
                }
                _ => panic!("Unexpected sequence: {seq:?}"),
            }
        }

        fn line_feed(&mut self) {
            if self.row == self.rows - 1 {
                self.lines.push(vec![" ".to_string(); self.columns]);
                self.wrapped.push(false);
            } else {
                self.row += 1;
            }
        }

        fn print(&mut self, cell: &str, width: usize) {
            assert!(
                !cell.chars().any(char::is_control),
                "Unexpected character: {cell:?}"
            );
            if self.column + width > self.columns {
                let idx = self.lines.len() - self.rows + self.row;
                self.wrapped[idx] = true;
                self.column = 0;
                self.line_feed();
            }

            let idx = self.lines.len() - self.rows + self.row;
            let before = self.lines[idx][..self.column]
                .iter()
                .rev()
                .find(|c| !c.is_empty())
                .map_or(" ", String::as_str);
            let combined = format!("{before}{cell}");
            assert_ne!(
                flan::text_width::cells(&combined).count(),
                1,
                "Joins what is before it: {cell:?}"
            );

            self.lines[idx][self.column] = cell.to_string();
            if width == 2 {
                self.lines[idx][self.column + 1] = String::new();
            }
            self.column += width;
        }
    }

    struct Bench {
        editor: EntryEditor,
        keys: KeyReader,
        screen: TestScreen,
        sent: Vec<String>,
    }

    impl Bench {
        fn new(columns: usize, rows: usize) -> Self {
            let mut screen = TestScreen::new(columns, rows);
            let mut editor = EntryEditor::new();
            let size = screen.size();
            editor.draw(size, &mut |s| screen.write(s));
            Self {
                editor,
                keys: KeyReader::new(),
                screen,
                sent: Vec::new(),
            }
        }

        fn shown(&self) -> String {
            self.screen.shown()
        }

        fn type_chunks(&mut self, chunks: &[&str]) -> &mut Self {
            for &chunk in chunks {
                for event in self.keys.read(chunk) {
                    let size = self.screen.size();
                    let action = self.editor.apply(event, &mut |s| self.screen.write(s));
                    if action == Some(KeyAction::Enter) {
                        let entry = self.editor.next(true, size, &mut |s| self.screen.write(s));
                        self.sent.push(entry);
                    }
                }
                let size = self.screen.size();
                self.editor.draw(size, &mut |s| self.screen.write(s));
            }
            self
        }
    }

    fn key_splits(s: &str) -> Vec<(&str, &str)> {
        s.char_indices()
            .skip(1)
            .map(|(i, _)| s.split_at(i))
            .collect()
    }

    fn keys_of(chunks: &[&str]) -> Vec<KeyEvent> {
        let mut reader = KeyReader::new();
        let mut events = Vec::new();
        for &c in chunks {
            events.extend(reader.read(c));
        }
        events.extend(reader.flush());
        events
    }

    fn split_typed_keys(s: &str) -> Vec<&str> {
        let mut out = Vec::new();
        let mut at = 0usize;
        while at < s.len() {
            let rest = &s[at..];
            if rest.starts_with("\x1b[") && rest.len() >= 3 {
                out.push(&rest[..3]);
                at += 3;
            } else if rest.starts_with('\x1b') {
                let mut chars = rest.chars();
                chars.next();
                let len = 1 + chars.next().map_or(0, char::len_utf8);
                out.push(&rest[..len]);
                at += len;
            } else {
                let len = rest.chars().next().unwrap().len_utf8();
                out.push(&rest[..len]);
                at += len;
            }
        }
        out
    }

    #[test]
    fn key_reader_parses_all_manual_keys_splits_pastes_and_late_replies() {
        assert_eq!(
            keys_of(&["13\x1b[D2\r"]),
            vec![
                KeyEvent::Text("13".into()),
                KeyEvent::Left,
                KeyEvent::Text("2".into()),
                KeyEvent::Enter,
            ]
        );
        assert_eq!(
            keys_of(&["a👩‍🚀é\x7f"]),
            vec![KeyEvent::Text("a👩‍🚀é".into()), KeyEvent::Backspace]
        );

        let table: &[(&[&str], KeyEvent)] = &[
            (
                &["\x01", "\x1b[H", "\x1bOH", "\x1b[1~", "\x1b[7~"],
                KeyEvent::LineStart,
            ),
            (
                &["\x05", "\x1b[F", "\x1bOF", "\x1b[4~", "\x1b[8~"],
                KeyEvent::LineEnd,
            ),
            (&["\x02", "\x1b[D", "\x1bOD"], KeyEvent::Left),
            (&["\x06", "\x1b[C", "\x1bOC"], KeyEvent::Right),
            (&["\x10", "\x1b[A", "\x1bOA"], KeyEvent::Up),
            (&["\x0e", "\x1b[B", "\x1bOB"], KeyEvent::Down),
            (&["\x1bb", "\x1b[1;3D", "\x1b[1;5D"], KeyEvent::WordStart),
            (&["\x1bf", "\x1b[1;3C", "\x1b[1;5C"], KeyEvent::WordEnd),
            (&["\x08", "\x7f"], KeyEvent::Backspace),
            (&["\x1b[3~"], KeyEvent::Delete),
            (
                &["\x17", "\x1b\x7f", "\x1b\x08"],
                KeyEvent::DeleteWordBefore,
            ),
            (&["\x0b"], KeyEvent::DeleteToLineEnd),
            (&["\x15"], KeyEvent::DeleteToLineStart),
            (&["\x04"], KeyEvent::DeleteOrEnd),
            (&["\x03"], KeyEvent::Interrupt),
            (&["\x1a"], KeyEvent::Suspend),
            (&["\x0c"], KeyEvent::ClearScreen),
            (&["\r", "\n"], KeyEvent::Enter),
            (
                &[
                    "\x1b\r",
                    "\x1b\n",
                    "\x1b[13;2u",
                    "\x1b[13;3u",
                    "\x1b[27;2;13~",
                    "\x1b[27;3;13~",
                ],
                KeyEvent::NewLine,
            ),
        ];

        for &(seqs, ref expected) in table {
            for &seq in seqs {
                let wrapped = format!("a{seq}b");
                assert_eq!(
                    keys_of(&[&wrapped]),
                    vec![
                        KeyEvent::Text("a".into()),
                        expected.clone(),
                        KeyEvent::Text("b".into())
                    ],
                    "seq={seq:?}"
                );
                for (before, after) in key_splits(seq) {
                    assert_eq!(
                        keys_of(&[before, after]),
                        vec![expected.clone()],
                        "split ({before:?}, {after:?})"
                    );
                }
            }
        }

        // Drops keys with no meaning (Tab, Ctrl-G, F1, F5, Insert, Shift-Left, Opt-x, Opt-🍮).
        for seq in [
            "\t",
            "\x07",
            "\x1bOP",
            "\x1b[15~",
            "\x1b[2~",
            "\x1b[1;2D",
            "\x1bx",
            "\x1b🍮",
        ] {
            let wrapped = format!("a{seq}b");
            assert_eq!(
                keys_of(&[&wrapped]),
                vec![KeyEvent::Text("a".into()), KeyEvent::Text("b".into())],
                "unknown seq={seq:?}"
            );
        }

        // CRLF deduplication.
        assert_eq!(
            keys_of(&["1\r\n2\r\n"]),
            vec![
                KeyEvent::Text("1".into()),
                KeyEvent::Enter,
                KeyEvent::Text("2".into()),
                KeyEvent::Enter,
            ]
        );
        assert_eq!(keys_of(&["\r", "\n"]), vec![KeyEvent::Enter]);
        assert_eq!(
            keys_of(&["\r\r\n\n"]),
            vec![KeyEvent::Enter, KeyEvent::Enter, KeyEvent::Enter]
        );

        // Bracketed paste preserves everything literally except CRLF/CR -> LF.
        let paste = "\x1b[200~a\r\nb\rc\nd\t\x03\x1b[A\x1b]11;rgb:0/0/0\x07\x1b[201~";
        let expected_paste = "a\nb\nc\nd\t\x03\x1b[A\x1b]11;rgb:0/0/0\x07";
        assert_eq!(
            keys_of(&[&format!("{paste}\r")]),
            vec![KeyEvent::Paste(expected_paste.into()), KeyEvent::Enter]
        );
        for (before, after) in key_splits(paste) {
            let evs = keys_of(&[before, after]);
            let mut joined = String::new();
            for ev in evs {
                match ev {
                    KeyEvent::Paste(p) => joined.push_str(&p),
                    other => panic!("unexpected event in split paste: {other:?}"),
                }
            }
            assert_eq!(joined, expected_paste);
        }

        // Late OSC 11 and DA1 replies dropped whole, however split.
        for reply in [
            "\x1b]11;rgb:1e1e/1e1e/1e1e\x07",
            "\x1b]11;rgb:f/f/f\x1b\\",
            "\x1b]11;\x07",
            "\x1b[?62;22c",
        ] {
            let wrapped = format!("10 * {reply}1");
            assert_eq!(
                keys_of(&[&wrapped]),
                vec![KeyEvent::Text("10 * ".into()), KeyEvent::Text("1".into())]
            );
            for (before, after) in key_splits(reply) {
                assert_eq!(keys_of(&[before, after]), Vec::new());
            }
        }

        // Overlong (>64 chars) or non-OSC11/non-DA1 sequences are read as typed.
        let long = format!("]11;{}", "x".repeat(60));
        assert_eq!(
            keys_of(&[&format!("\x1b{long}\x07")]),
            vec![KeyEvent::Text(long.clone())]
        );
        assert_eq!(
            keys_of(&[
                &format!("\x1b{}", &long[..40]),
                &format!("{}\x07", &long[40..])
            ]),
            vec![KeyEvent::Text(long)]
        );
        assert_eq!(
            keys_of(&["\x1b]2;title\x07"]),
            vec![KeyEvent::Text("]2;title".into())]
        );
        assert_eq!(keys_of(&["\x1b[?6x"]), vec![KeyEvent::Text("[?6x".into())]);
        assert_eq!(
            keys_of(&["\x1b]11;rgb\x1b[A"]),
            vec![KeyEvent::Text("]11;rgb".into()), KeyEvent::Up]
        );

        // `is_waiting` and `flush`.
        let mut reader = KeyReader::new();
        for (input, waiting, flushed_texts) in [
            ("a", false, &[][..]),
            ("\x1b", true, &[][..]),
            ("\x1b[", true, &["["][..]),
            ("\x1bO", true, &["O"][..]),
            ("\x1b]11;rgb:", true, &["]11;rgb:"][..]),
            ("\x1b[?62;", true, &["[?62;"][..]),
            ("\x1b[20", false, &["[20"][..]),
            ("\x1b[200~\x1b[20", false, &[][..]),
        ] {
            reader.read(input);
            assert_eq!(reader.is_waiting(), waiting, "input={input:?}");
            if !input.contains('~') {
                let flushed: Vec<String> = reader
                    .flush()
                    .into_iter()
                    .map(|e| match e {
                        KeyEvent::Text(t) => t,
                        other => panic!("unexpected flushed event: {other:?}"),
                    })
                    .collect();
                let expected: Vec<String> =
                    flushed_texts.iter().map(|s| (*s).to_string()).collect();
                assert_eq!(flushed, expected, "input={input:?}");
                assert!(!reader.is_waiting());
            }
        }
    }

    #[test]
    fn waits_long_only_for_the_rest_of_what_is_surely_a_reply() {
        let raw = || InputReader::Raw(KeyReader::new());
        let line = || InputReader::Line(LineReader::new());
        let short = Some(ESC_TIMEOUT);
        let long = Some(REPLY_TIMEOUT);
        for (input, of_raw, of_line) in [
            ("a", None, None),
            ("\x1b", short, short),
            ("\x1b[", short, short),
            ("\x1bO", short, None),
            ("\x1b[20", None, None),
            ("\x1b]11", short, short),
            ("\x1b]11;", long, long),
            ("\x1b]11;rgb", long, long),
            ("\x1b]11;rgb:f/f/f\x1b", long, long),
            ("\x1b[?", long, long),
            ("\x1b[?62;1", long, long),
            ("\x1b[?62;1c", None, None),
            ("1\x1b[?62;1", long, long),
        ] {
            for (mut reader, expected) in [(raw(), of_raw), (line(), of_line)] {
                reader.read(input);
                assert_eq!(reader.flush_timeout(), expected, "input={input:?}");
            }
        }
    }

    #[test]
    fn entry_editor_editing_clusters_words_multiline_wrapping_viewport_and_resize() {
        const UP: &str = "\x1b[A";
        const DOWN: &str = "\x1b[B";
        const RIGHT: &str = "\x1b[C";
        const LEFT: &str = "\x1b[D";

        let cases = [
            ("13⇠2", "> 12▏3"),
            ("abc⇠⇠⇢X", "> abX▏c"),
            ("abc\x01X\x05Y", "> XabcY▏"),
            ("abc⇠\x7f", "> a▏c"),
            ("abc\x01\x04", "> ▏bc"),
            ("abc\x04", "> abc▏"),
            ("abc⇠\x0b", "> ab▏"),
            ("abc⇠\x15", "> ▏c"),
            ("\x7f\x15\x17⇠a", "> a▏"),
            // Words as specified in `docs/tools/flan.md`.
            ("foo.bar_1(x)\x17", "> foo.bar_1(▏"),
            ("foo.bar_1(\x17", "> foo.▏"),
            ("a é中\x17", "> a ▏"),
            ("foo.bar  \x1bbX", "> foo.X▏bar"),
            ("foo.bar\x01\x1bfX", "> fooX▏.bar"),
            ("a.b\x01\x1bf\x1bfX", "> a.bX▏"),
            // Grapheme clusters as indivisible units.
            ("a👩‍🚀b⇠⇠X", "> aX▏👩‍🚀b"),
            ("👍🏻b⇠a\x05z", "> 👍🏻abz▏"),
            ("🇦🇺\x7fb", "> b▏"),
            ("é\x7f", "> ▏"),
            ("中文字⇠⇠\x7f", "> ▏文字"),
            ("中\x01\x04", "> ▏"),
        ];

        for (typed, expected) in cases {
            let keys = typed.replace('⇠', LEFT).replace('⇢', RIGHT);
            assert_eq!(
                Bench::new(20, 8).type_chunks(&[&keys]).shown(),
                expected,
                "single-read case {typed:?}"
            );
            let split = split_typed_keys(&keys);
            assert_eq!(
                Bench::new(20, 8).type_chunks(&split).shown(),
                expected,
                "split-key case {typed:?}"
            );
        }

        // Multi-line editing.
        let mut bench = Bench::new(20, 8);
        bench.type_chunks(&["one\x1b\rtwo\x1b\rthree", UP]);
        assert_eq!(bench.shown(), "> one\n| two▏\n| three");
        assert_eq!(
            bench.type_chunks(&["\x01X"]).shown(),
            "> one\n| X▏two\n| three"
        );
        assert_eq!(bench.type_chunks(&["\x0b"]).shown(), "> one\n| X▏\n| three");
        assert_eq!(bench.type_chunks(&["\x15"]).shown(), "> one\n| ▏\n| three");
        assert_eq!(bench.type_chunks(&["\x7f"]).shown(), "> one▏\n| three");
        assert_eq!(bench.type_chunks(&["\x04"]).shown(), "> one▏three");
        bench.type_chunks(&["\r"]);
        assert_eq!(bench.sent, vec!["onethree"]);

        // Vertical column preservation across wide characters.
        let mut bench = Bench::new(20, 8);
        bench.type_chunks(&["\x1b[200~abcdef\n中文\nx\x1b[201~"]);
        assert_eq!(bench.type_chunks(&[UP]).shown(), "> abcdef\n| ▏中文\n| x");
        assert_eq!(
            bench.type_chunks(&[RIGHT, UP]).shown(),
            "> ab▏cdef\n| 中文\n| x"
        );
        assert_eq!(
            bench.type_chunks(&["\x05", DOWN]).shown(),
            "> abcdef\n| 中文▏\n| x"
        );
        assert_eq!(bench.type_chunks(&[DOWN]).shown(), "> abcdef\n| 中文\n| x▏");

        // Pasted tab and control characters render at tab stops and `^X`.
        let mut bench = Bench::new(20, 8);
        bench.type_chunks(&["\x1b[200~a\tb\x1b[A\x07\x1b[201~"]);
        assert_eq!(bench.shown(), "> a     b^[[A^G▏");
        bench.type_chunks(&["\r"]);
        assert_eq!(bench.sent, vec!["a\tb\x1b[A\x07"]);

        // Wrapping at screen edge.
        let mut bench = Bench::new(10, 8);
        assert_eq!(bench.type_chunks(&["12345678"]).shown(), "> 12345678\n▏");
        assert_eq!(bench.type_chunks(&["9"]).shown(), "> 12345678\n9▏");
        assert_eq!(bench.type_chunks(&["\x7f"]).shown(), "> 12345678\n▏");
        assert_eq!(bench.type_chunks(&["\x7f"]).shown(), "> 1234567▏");
        assert_eq!(bench.type_chunks(&["8", LEFT]).shown(), "> 1234567▏8");
        assert_eq!(bench.type_chunks(&["\r"]).shown(), "> 12345678\n> ▏");
        assert_eq!(
            bench.type_chunks(&["12345678\r"]).shown(),
            "> 12345678\n> 12345678\n> ▏"
        );

        // Whole grapheme cluster wrapping, including split skin-tone join.
        assert_eq!(
            Bench::new(10, 8)
                .type_chunks(&["12345", "👩‍🚀", "b", "c"])
                .shown(),
            "> 12345👩‍🚀b\nc▏"
        );
        assert_eq!(
            Bench::new(10, 8)
                .type_chunks(&["123456", "👍", "🏻", "b"])
                .shown(),
            "> 123456👍🏻\nb▏"
        );

        // Entry taller than screen shows sliding viewport, then whole entry on Enter.
        let mut bench = Bench::new(10, 4);
        bench.type_chunks(&["\x1b[200~a\nb\nc\nd\ne\nf\x1b[201~"]);
        assert_eq!(bench.shown(), "| c\n| d\n| e\n| f▏");
        assert_eq!(bench.type_chunks(&["\x7f"]).shown(), "| c\n| d\n| e\n| ▏");
        assert_eq!(bench.type_chunks(&[UP, UP]).shown(), "| c\n| ▏d\n| e\n|");
        assert_eq!(bench.type_chunks(&[UP, UP]).shown(), "| ▏b\n| c\n| d\n| e");
        assert_eq!(bench.type_chunks(&[UP]).shown(), "> ▏a\n| b\n| c\n| d");
        assert_eq!(
            bench.type_chunks(&["\r"]).shown(),
            "> a\n| b\n| c\n| d\n| e\n|\n> ▏"
        );

        // Window resize reflow matches direct rendering at final width.
        let paste_mid = format!("\x1b[200~aa\n{}\ncc\x1b[201~", "b".repeat(25));
        let typed = ["1\r", paste_mid.as_str(), UP, RIGHT];
        for widths in [
            &[10usize][..],
            &[40][..],
            &[12, 33, 7][..],
            &[27][..],
            &[9, 20][..],
        ] {
            let mut bench = Bench::new(20, 14);
            bench.type_chunks(&typed);
            let mut direct = Bench::new(*widths.last().unwrap(), 14);
            direct.type_chunks(&typed);
            for &w in widths {
                bench.screen.resize(w);
                let size = bench.screen.size();
                bench.editor.draw(size, &mut |s| bench.screen.write(s));
            }
            assert_eq!(bench.shown(), direct.shown(), "widths={widths:?}");
            assert_eq!(
                bench.type_chunks(&["X\r"]).shown(),
                direct.type_chunks(&["X\r"]).shown(),
                "after edit widths={widths:?}"
            );
        }

        // Ctrl-L clears screen and draws entry at top.
        assert_eq!(
            Bench::new(20, 8)
                .type_chunks(&["1\r", "23", LEFT, "\x0c"])
                .shown(),
            "> 2▏3"
        );

        // Fast ASCII append writes only appended characters.
        let mut written = String::new();
        let mut ed = EntryEditor::new();
        let size = ScreenSize {
            columns: 80,
            rows: 24,
        };
        ed.draw(size, &mut |s| written.push_str(s));
        written.clear();
        for text in ["ab", "c"] {
            ed.apply(KeyEvent::Text(text.into()), &mut |s| written.push_str(s));
            ed.draw(size, &mut |s| written.push_str(s));
        }
        assert_eq!(written, "abc");

        // Long 70,000-char entry draws no row twice.
        let long_paste = format!("\x1b[200~\"{}\"\x1b[201~", "x".repeat(70_000));
        let mut bench = Bench::new(80, 24);
        bench.type_chunks(&[&long_paste, LEFT, "\x7f", "\r"]);
        assert_eq!(bench.sent, vec![format!("\"{}\"", "x".repeat(69_999))]);
        assert_eq!(bench.shown().split('\n').count(), 877);
    }

    #[test]
    fn entry_editor_history_navigation_and_bounds() {
        const UP: &str = "\x1b[A";
        const DOWN: &str = "\x1b[B";

        let mut bench = Bench::new(20, 20);
        bench.type_chunks(&["1\r", "22\r", "3\r", "2"]);
        assert!(bench.type_chunks(&[UP]).shown().ends_with("> 3▏"));
        assert!(bench.type_chunks(&[UP]).shown().ends_with("> 22▏"));
        assert!(bench.type_chunks(&[UP]).shown().ends_with("> 1▏"));
        assert!(bench.type_chunks(&[UP]).shown().ends_with("> 1▏"));
        assert!(bench.type_chunks(&[DOWN, DOWN]).shown().ends_with("> 3▏"));
        assert!(bench.type_chunks(&[DOWN]).shown().ends_with("> 2▏"));
        assert!(bench.type_chunks(&[DOWN]).shown().ends_with("> 2▏"));

        // Multi-line history entry navigates lines before moving to older entry.
        let mut bench = Bench::new(20, 20);
        bench.type_chunks(&["1\r", "2\x1b\r3\r", UP]);
        assert!(bench.shown().ends_with("\n> 2\n| 3▏"));
        assert!(bench.type_chunks(&[UP]).shown().ends_with("\n> 2▏\n| 3"));
        assert!(bench.type_chunks(&[UP]).shown().ends_with("\n> 1▏"));

        // EntryHistory bounds: blank, duplicates, count, and UTF-8 bytes.
        let mut hist = EntryHistory::new();
        hist.add("");
        hist.add(" \t\n\u{feff} ");
        assert_eq!(hist.len(), 0);
        hist.add("a");
        hist.add("a");
        hist.add("b");
        hist.add("a");
        assert_eq!(hist.as_vec(), vec!["a", "b", "a"]);

        // Entry > 1 MiB alone is ignored without dropping older entries.
        let huge = "x".repeat(MAX_BYTES + 1);
        hist.add(&huge);
        assert_eq!(hist.as_vec(), vec!["a", "b", "a"]);

        let mut count_hist = EntryHistory::new();
        for i in 0..1500 {
            count_hist.add(&format!("e{i}"));
        }
        assert_eq!(count_hist.len(), MAX_COUNT);
        assert_eq!(count_hist.get(0), Some("e1499"));
        assert_eq!(count_hist.get(MAX_COUNT - 1), Some("e500"));

        let mut byte_hist = EntryHistory::new();
        let big = "x".repeat(200_000);
        for i in 0..10 {
            byte_hist.add(&format!("{i}:{big}"));
        }
        assert!(byte_hist.total_bytes() <= MAX_BYTES);
        assert!(byte_hist.len() <= 5);
    }

    #[test]
    fn line_reader_and_line_entry_handle_lines_opt_enter_and_late_replies() {
        let read_all = |chunks: &[&str]| {
            let mut reader = LineReader::new();
            let mut out = Vec::new();
            for &c in chunks {
                out.extend(reader.read(c));
            }
            out.extend(reader.flush());
            out
        };

        assert_eq!(
            read_all(&["a\tb\n\n"]),
            vec![
                KeyEvent::Text("a\tb".into()),
                KeyEvent::Enter,
                KeyEvent::Enter,
            ]
        );
        assert_eq!(
            read_all(&["1\r\n2\r", "\n3"]),
            vec![
                KeyEvent::Text("1".into()),
                KeyEvent::Enter,
                KeyEvent::Text("2".into()),
                KeyEvent::Enter,
                KeyEvent::Text("3".into()),
            ]
        );
        assert_eq!(
            read_all(&["x\x1b[A\x07\n"]),
            vec![
                KeyEvent::Text("x".into()),
                KeyEvent::Text("\x1b[A\x07".into()),
                KeyEvent::Enter,
            ]
        );
        assert_eq!(
            read_all(&["a\x1b\nb"]),
            vec![
                KeyEvent::Text("a".into()),
                KeyEvent::NewLine,
                KeyEvent::Text("b".into()),
            ]
        );
        assert_eq!(read_all(&["\x1b", "\r"]), vec![KeyEvent::NewLine]);
        assert_eq!(
            read_all(&["1\x1b]11;rgb:0/0/0\x07\x1b[?62;", "22c2\n"]),
            vec![
                KeyEvent::Text("1".into()),
                KeyEvent::Text("2".into()),
                KeyEvent::Enter,
            ]
        );
        assert_eq!(
            read_all(&["\x1b]11;rgb:"]),
            vec![KeyEvent::Text("\x1b]11;rgb:".into())]
        );

        let drive = |can_add_line: bool, typed: &str| {
            let mut reader = LineReader::new();
            let mut entry = LineEntry::new(can_add_line);
            let mut sent = Vec::new();
            let mut written = String::new();
            entry.draw(&mut |s| written.push_str(s));
            for ev in reader.read(typed) {
                if entry.apply(ev, &mut |s| written.push_str(s)) == Some(KeyAction::Enter) {
                    sent.push(entry.next(true, &mut |s| written.push_str(s)));
                }
                entry.draw(&mut |s| written.push_str(s));
            }
            (sent, written)
        };

        assert_eq!(
            drive(true, "1\n2 +\x1b\n3\n"),
            (vec!["1".into(), "2 +\n3".into()], "> > | > ".into())
        );
        assert_eq!(
            drive(false, "1\x1b\n2\n"),
            (vec!["1".into(), "2".into()], "> > > ".into())
        );

        let mut written = String::new();
        let mut entry = LineEntry::new(true);
        entry.apply(KeyEvent::Text("a".into()), &mut |s| written.push_str(s));
        assert!(!entry.is_empty());
        assert_eq!(entry.next(false, &mut |s| written.push_str(s)), "a");
        assert!(entry.is_empty());
        assert_eq!(written, "> \n");
    }

    #[test]
    fn utf8_stream_decoder_handles_split_multibyte_and_invalid_bytes() {
        let mut dec = Utf8StreamDecoder::new();
        let emoji = "🍮".as_bytes();
        assert_eq!(dec.write(&emoji[..2]), "");
        assert_eq!(dec.write(&emoji[2..]), "🍮");
        assert_eq!(dec.write(b"a\xffb"), "a\u{fffd}b");
        assert_eq!(dec.write(&[0xe2, 0x80]), "");
        assert_eq!(dec.finish(), "\u{fffd}");
    }

    #[test]
    fn large_chunked_paste_lays_out_linear_bytes_and_matches_full_layout() {
        use super::layout::EntryLayout;

        let size = ScreenSize {
            columns: 80,
            rows: 24,
        };

        // 1. Deterministic linear-work bound across 1 KiB chunks for single-line
        //    ASCII, 80-column multi-line ASCII, and wide CJK text.
        for (name, payload) in [
            ("one-line-ascii", "x".repeat(100_000)),
            (
                "multiline-80col",
                format!("{}\n", "y".repeat(79)).repeat(1250),
            ),
            ("cjk-wide", "漢".repeat(20_000)),
        ] {
            let mut editor = EntryEditor::new();
            let mut sink = |_s: &str| {};
            editor.draw(size, &mut sink);

            let mut total_laid_out = 0usize;
            let mut at = 0usize;
            while at < payload.len() {
                let mut end = (at + 1024).min(payload.len());
                while !payload.is_char_boundary(end) {
                    end -= 1;
                }
                editor.apply(KeyEvent::Paste(payload[at..end].to_string()), &mut sink);
                editor.draw(size, &mut sink);
                total_laid_out += editor.view.last_laid_out_bytes();
                at = end;
            }

            // A quadratic relayout over ~100 chunks would process ~50x the
            // payload (~5 MB for 100 KB). Incremental layout must stay O(N).
            assert!(
                total_laid_out <= payload.len() * 2,
                "{name}: laid out {total_laid_out} bytes for {}-byte paste (not linear)",
                payload.len()
            );

            // Final incremental layout must equal a fresh full layout exactly.
            let full = EntryLayout::new(editor.buffer.text(), editor.buffer.cursor(), size.columns);
            let inc = editor.view.layout_for_test().expect("layout present");
            assert_eq!(
                inc.rows, full.rows,
                "{name}: rows diverged from full layout"
            );
            assert_eq!(
                inc.cursor, full.cursor,
                "{name}: cursor diverged from full layout"
            );
        }

        // 2. Subtle cluster-joining and narrow-wrap boundary edits match full
        //    layout after every single chunk and edit.
        let narrow = ScreenSize {
            columns: 6,
            rows: 5,
        };
        let mut editor = EntryEditor::new();
        let mut sink = |_s: &str| {};
        editor.draw(narrow, &mut sink);
        let steps = [
            KeyEvent::Paste("1234e".into()),
            KeyEvent::Paste("\u{0301}漢".into()),
            KeyEvent::Paste("🇦".into()),
            KeyEvent::Paste("🇺\t".into()),
            KeyEvent::Paste("ab\ncd".into()),
            KeyEvent::Paste("efghij".into()),
            KeyEvent::Backspace,
            KeyEvent::Backspace,
            KeyEvent::Left,
            KeyEvent::Left,
            KeyEvent::Left,
            KeyEvent::Paste("\u{0301}".into()),
            KeyEvent::Delete,
            KeyEvent::LineStart,
            KeyEvent::Backspace,
            KeyEvent::LineEnd,
            KeyEvent::Paste("漢漢漢".into()),
        ];
        for (idx, ev) in steps.into_iter().enumerate() {
            editor.apply(ev, &mut sink);
            editor.draw(narrow, &mut sink);
            let full =
                EntryLayout::new(editor.buffer.text(), editor.buffer.cursor(), narrow.columns);
            let inc = editor.view.layout_for_test().expect("layout present");
            assert_eq!(inc.rows, full.rows, "step {idx}: rows diverged");
            assert_eq!(inc.cursor, full.cursor, "step {idx}: cursor diverged");
        }
    }
}
