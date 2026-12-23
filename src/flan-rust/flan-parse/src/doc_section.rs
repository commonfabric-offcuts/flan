//! Parsing and validation of `* args:` and `* returns:` sections at the end of
//! a function's doc comment (mirroring JS `DocSection`).

use flan_ast::{ParamDecl, ParamKind};
use flan_fval1::{SyntaxError, SyntaxLocation};
use flan_util::visible_of;

use crate::lexer::DocCommentData;
use crate::parser::{ParseError, reference_text_of};

/// Why the parse can tell that a function always produces `void`.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum VoidReason {
    Constructor,
    VoidResultGuard,
    NoResult,
    VoidBody,
}

#[derive(Clone, Debug)]
struct DocEntry {
    rest: String,
    line: usize,
    more: Vec<String>,
}

/// Validated `* args:` and `* returns:` section extracted from a doc comment.
#[derive(Clone, Debug)]
pub(crate) struct DocSection {
    prose: Option<String>,
    args: Option<Vec<DocEntry>>,
    args_line: usize,
    returns_line: Option<usize>,
    returns: Option<String>,
    line_starts: Vec<usize>,
    fallback_pos: usize,
}

impl DocSection {
    /// Parses and checks the form of the `* args:` / `* returns:` section at
    /// the end of `doc`, if any.
    pub(crate) fn from_doc(
        doc: &DocCommentData,
        doc_pos: usize,
        loc_at: &impl Fn(usize) -> SyntaxLocation,
    ) -> Result<Option<Self>, ParseError> {
        let Some(start) = section_start_of(&doc.text) else {
            return Ok(None);
        };

        let first = doc.text[..start].bytes().filter(|&b| b == b'\n').count();
        let tail = &doc.text[start..];
        let mut lines: Vec<&str> = tail.split('\n').collect();
        // The doc comment text ends with `\n`, so split ends with `""`.
        if lines.last() == Some(&"") {
            lines.pop();
        }

        let locate = |line: usize, byte_col: usize| -> SyntaxLocation {
            let offset = doc
                .line_starts
                .get(line)
                .map(|&s| s + byte_col)
                .unwrap_or(doc_pos);
            loc_at(offset)
        };

        let mut args: Option<Vec<DocEntry>> = None;
        let mut args_line = 0usize;
        let mut returns_line: Option<usize> = None;
        let mut returns_lines: Vec<String> = Vec::new();
        // `None` = not in a part; `Some(true)` = in `* returns:`; `Some(false)` = in last arg entry.
        let mut active_part: Option<bool> = None;
        let mut indentation = 0usize;
        let mut blanks = 0usize;

        for (index, &line_text) in lines.iter().enumerate() {
            let line = first + index;

            if is_blank(line_text) {
                blanks += 1;
                continue;
            }

            let spaces = line_text.bytes().take_while(|&b| b == b' ').count();
            let part = if spaces == 0 {
                parse_part_header(line_text)
            } else {
                None
            };

            if let Some((word, after)) = part {
                active_part = None;
                blanks = 0;
                if word == "args" {
                    if args.is_some() || returns_line.is_some() {
                        return Err(ParseError::Syntax(Box::new(SyntaxError::new(
                            "Unexpected `* args:`; a doc comment has at most one, before any `* returns:`.",
                            locate(line, 2),
                        ))));
                    }
                    if !is_blank(after) {
                        let non_ws_offset = after
                            .bytes()
                            .take_while(|&b| b == b' ' || b == b'\t')
                            .count();
                        let col = line_text.len() - after.len() + non_ws_offset;
                        return Err(ParseError::Syntax(Box::new(SyntaxError::new(
                            "Expected a line break after `* args:`; each argument's entry goes on a line of its own after it.",
                            locate(line, col),
                        ))));
                    }
                    args = Some(Vec::new());
                    args_line = line;
                } else {
                    if returns_line.is_some() {
                        return Err(ParseError::Syntax(Box::new(SyntaxError::new(
                            "Unexpected `* returns:`; a doc comment has at most one.",
                            locate(line, 2),
                        ))));
                    }
                    if is_blank(after) {
                        return Err(ParseError::Syntax(Box::new(SyntaxError::new(
                            "Expected text after `* returns:`.",
                            locate(line, line_text.len()),
                        ))));
                    }
                    returns_line = Some(line);
                    returns_lines.push(trimmed(after).to_string());
                    active_part = Some(true);
                    indentation = 2;
                }
            } else if let Some(ref mut arg_list) = args
                && returns_line.is_none()
                && spaces == 2
                && line_text[2..].starts_with("* ")
            {
                active_part = Some(false);
                blanks = 0;
                indentation = 4;
                arg_list.push(DocEntry {
                    rest: line_text[4..].to_string(),
                    line,
                    more: Vec::new(),
                });
            } else if let Some(is_returns) = active_part
                && spaces >= indentation
            {
                let target: &mut Vec<String> = if is_returns {
                    &mut returns_lines
                } else {
                    &mut args
                        .as_mut()
                        .expect("args exists")
                        .last_mut()
                        .expect("entry exists")
                        .more
                };
                for _ in 0..blanks {
                    target.push(String::new());
                }
                blanks = 0;
                target.push(
                    line_text[indentation..]
                        .trim_end_matches([' ', '\t'])
                        .to_string(),
                );
            } else if line_text.as_bytes().get(spaces) == Some(&b'\t') {
                return Err(ParseError::Syntax(Box::new(SyntaxError::new(
                    "Cannot indent a line of a doc comment's `* args:` or `* returns:` section with a tab; indent it with spaces.",
                    locate(line, spaces),
                ))));
            } else if spaces == 0 {
                return Err(ParseError::Syntax(Box::new(SyntaxError::new(
                    "Unexpected text after a doc comment's `* args:` or `* returns:` section, which ends the doc comment.",
                    locate(line, 0),
                ))));
            } else if returns_line.is_some() {
                return Err(ParseError::Syntax(Box::new(SyntaxError::new(
                    "A line of the text of `* returns:` must be indented by at least two spaces.",
                    locate(line, 0),
                ))));
            } else {
                let more = if active_part.is_some() {
                    ", or a line of an entry's text, indented by four"
                } else {
                    ""
                };
                return Err(ParseError::Syntax(Box::new(SyntaxError::new(
                    format!(
                        "Expected an entry of `* args:`, `* <name>: <text>` indented by two spaces{more}."
                    ),
                    locate(line, spaces),
                ))));
            }
        }

        let prose_raw = strip_trailing_blank_lines(&doc.text[..start]);
        let prose = if prose_raw.bytes().all(|b| matches!(b, b' ' | b'\t' | b'\n')) {
            None
        } else {
            Some(prose_raw)
        };
        let returns = returns_line.map(|_| format!("{}\n", returns_lines.join("\n")));

        Ok(Some(Self {
            prose,
            args,
            args_line,
            returns_line,
            returns,
            line_starts: doc.line_starts.clone(),
            fallback_pos: doc_pos,
        }))
    }

    pub(crate) fn prose(&self) -> Option<&str> {
        self.prose.as_deref()
    }

    pub(crate) fn returns(&self) -> Option<&str> {
        self.returns.as_deref()
    }

    fn locate(
        &self,
        line: usize,
        byte_col: usize,
        loc_at: &impl Fn(usize) -> SyntaxLocation,
    ) -> SyntaxLocation {
        let offset = self
            .line_starts
            .get(line)
            .map(|&s| s + byte_col)
            .unwrap_or(self.fallback_pos);
        loc_at(offset)
    }

    /// Checks `* args:` entries against `params` and returns the per-parameter
    /// doc strings (`None` for placeholders, or `None` overall if there is no
    /// `* args:` section).
    pub(crate) fn check_args(
        &self,
        params: &[ParamDecl],
        loc_at: &impl Fn(usize) -> SyntaxLocation,
    ) -> Result<Option<Vec<Option<String>>>, ParseError> {
        let Some(ref entries) = self.args else {
            return Ok(None);
        };

        let named: Vec<&ParamDecl> = params.iter().filter(|p| p.name.is_some()).collect();
        if named.is_empty() {
            return Err(ParseError::Syntax(Box::new(SyntaxError::new(
                "Cannot use `* args:` in the doc comment of a function with no argument which binds a name.",
                self.locate(self.args_line, 2, loc_at),
            ))));
        }

        let names: Vec<String> = named
            .iter()
            .map(|p| reference_text_of(p.name.as_ref().expect("named param")))
            .collect();
        let mut texts: Vec<String> = Vec::with_capacity(entries.len());

        for (at, entry) in entries.iter().enumerate() {
            let Some(name) = names.get(at) else {
                let got = entry_name(&entry.rest);
                let last = names.last().expect("non-empty named params");
                return Err(ParseError::Syntax(Box::new(SyntaxError::new(
                    format!(
                        "Unexpected entry `{}` in `* args:`; the function's last argument is `{last}`.",
                        visible_of(&got)
                    ),
                    self.locate(entry.line, 4, loc_at),
                ))));
            };

            let prefix_with_colon = format!("{name}:");
            if !entry.rest.starts_with(&prefix_with_colon) {
                return Err(self.name_error(
                    named[at],
                    &names,
                    at,
                    &entry.rest,
                    entry.line,
                    loc_at,
                ));
            }

            let first_line = trimmed(&entry.rest[name.len() + 1..]);
            if first_line.is_empty() {
                return Err(ParseError::Syntax(Box::new(SyntaxError::new(
                    format!("Expected text after `{name}:` in `* args:`."),
                    self.locate(entry.line, 4 + entry.rest.len(), loc_at),
                ))));
            }

            let mut full = String::from(first_line);
            for line in &entry.more {
                full.push('\n');
                full.push_str(line);
            }
            full.push('\n');
            texts.push(full);
        }

        if entries.len() < names.len() {
            let missing = &names[entries.len()];
            return Err(ParseError::Syntax(Box::new(SyntaxError::new(
                format!(
                    "A doc comment's `* args:` must list every argument; it has no entry for `{missing}`."
                ),
                self.locate(self.args_line, 2, loc_at),
            ))));
        }

        let mut next = 0usize;
        let mapped = params
            .iter()
            .map(|p| {
                if p.name.is_none() {
                    None
                } else {
                    let s = std::mem::take(&mut texts[next]);
                    next += 1;
                    Some(s)
                }
            })
            .collect();
        Ok(Some(mapped))
    }

    /// Checks `* returns:` against whether the function always produces `void`.
    pub(crate) fn check_returns(
        &self,
        void_reason: Option<VoidReason>,
        loc_at: &impl Fn(usize) -> SyntaxLocation,
    ) -> Result<(), ParseError> {
        if let (Some(line), Some(reason)) = (self.returns_line, void_reason) {
            let what = match reason {
                VoidReason::Constructor => "a constructor",
                VoidReason::VoidResultGuard => "a function whose result guard is `:: void`",
                VoidReason::NoResult => "a function whose body has no result",
                VoidReason::VoidBody => "a function whose body is `void`",
            };
            return Err(ParseError::Syntax(Box::new(SyntaxError::new(
                format!(
                    "Cannot use `* returns:` in the doc comment of {what}, which always produces `void`."
                ),
                self.locate(line, 2, loc_at),
            ))));
        }
        Ok(())
    }

    fn name_error(
        &self,
        param: &ParamDecl,
        names: &[String],
        at: usize,
        rest: &str,
        line: usize,
        loc_at: &impl Fn(usize) -> SyntaxLocation,
    ) -> ParseError {
        let name = &names[at];
        let written = trimmed(rest);
        if let Some(after) = written.strip_prefix(name.as_str())
            && (after.is_empty() || matches!(after.as_bytes()[0], b' ' | b'\t' | b':'))
        {
            return ParseError::Syntax(Box::new(SyntaxError::new(
                format!(
                    "The entry of `{name}` in `* args:` must be written `* {name}: <text>`, with the name right after the `* ` and the `:` right after the name."
                ),
                self.locate(line, 2, loc_at),
            )));
        }

        let got = entry_name(rest);
        let bare = bare_name(&got);
        let got_at = names.iter().position(|n| n == &got);
        let param_key = match &param.kind {
            ParamKind::Keyword { key } | ParamKind::OptionalKeyword { key } => key.as_str(),
            _ => None,
        };

        let shown = visible_of(&got);
        let msg = if bare == name && got != *name {
            format!(
                "Expected the argument `{name}` in `* args:`, by its name alone; got `{shown}`."
            )
        } else if param_key.is_some_and(|k| k == got) {
            format!(
                "Expected the argument `{name}` in `* args:`, by the name it binds, not its keyword; got `{shown}`."
            )
        } else if let Some(idx) = got_at {
            if idx > at {
                format!(
                    "Expected the argument `{name}` in `* args:`; got `{shown}`, which comes after it."
                )
            } else {
                format!(
                    "Expected the argument `{name}` in `* args:`; got `{shown}`, which has an entry already."
                )
            }
        } else {
            format!("Expected the argument `{name}` in `* args:`; got `{shown}`.")
        };

        ParseError::Syntax(Box::new(SyntaxError::new(
            msg,
            self.locate(line, 4, loc_at),
        )))
    }
}

fn strip_trailing_blank_lines(prefix: &str) -> String {
    // Mirrors JS `text.slice(0, start).replace(/\n(?:[\t ]*\n)*$/, '\n')`.
    if !prefix.ends_with('\n') {
        return prefix.to_string();
    }
    let mut end = prefix.len();
    loop {
        // Check if the line immediately preceding `end` (which ends at `\n`) is blank.
        let before_nl = end - 1;
        let line_start = prefix[..before_nl].rfind('\n').map(|i| i + 1).unwrap_or(0);
        if line_start > 0 && is_blank(&prefix[line_start..before_nl]) {
            end = line_start;
        } else {
            break;
        }
    }
    prefix[..end].to_string()
}

fn is_blank(s: &str) -> bool {
    s.bytes().all(|b| b == b' ' || b == b'\t')
}

fn trimmed(s: &str) -> &str {
    s.trim_matches(|c| c == ' ' || c == '\t')
}

fn parse_part_header(line: &str) -> Option<(&'static str, &str)> {
    if let Some(after) = line.strip_prefix("* args:") {
        Some(("args", after))
    } else if let Some(after) = line.strip_prefix("* returns:") {
        Some(("returns", after))
    } else {
        None
    }
}

fn strip_arg_prefix(s: &str) -> (&str, &str) {
    let prefix_len = if s.starts_with("...:") {
        4
    } else if s.starts_with("...") {
        3
    } else if s.starts_with(":?") {
        2
    } else if s.starts_with(':') || s.starts_with('?') {
        1
    } else {
        return ("", s);
    };
    let rest = &s[prefix_len..];
    let ws = rest
        .bytes()
        .take_while(|&b| b == b' ' || b == b'\t')
        .count();
    (&s[..prefix_len + ws], &rest[ws..])
}

fn bare_name(name: &str) -> &str {
    strip_arg_prefix(name).1
}

fn match_ident_form(s: &str) -> Option<&str> {
    let after = s.strip_prefix("#ident")?;
    let mut i = 6usize;
    while matches!(s.as_bytes().get(i), Some(b' ' | b'\t')) {
        i += 1;
    }
    if s.as_bytes().get(i) != Some(&b'(') {
        let _ = after;
        return None;
    }
    i += 1;
    while matches!(s.as_bytes().get(i), Some(b' ' | b'\t')) {
        i += 1;
    }
    if s.as_bytes().get(i) != Some(&b'"') {
        return None;
    }
    i += 1;
    let bytes = s.as_bytes();
    while i < bytes.len() {
        match bytes[i] {
            b'"' => {
                i += 1;
                while matches!(bytes.get(i), Some(b' ' | b'\t')) {
                    i += 1;
                }
                if bytes.get(i) == Some(&b')') {
                    return Some(&s[..=i]);
                }
                return None;
            }
            b'\\' => {
                if i + 1 >= bytes.len() || bytes[i + 1] == b'\n' {
                    return None;
                }
                i += 2;
            }
            b'\n' => return None,
            _ => i += 1,
        }
    }
    None
}

fn entry_name(rest: &str) -> String {
    let written = rest.trim_start_matches([' ', '\t']);
    let (prefix, after) = strip_arg_prefix(written);
    let name = if let Some(ident) = match_ident_form(after) {
        ident
    } else {
        let end = after.find([' ', '\t', ':']).unwrap_or(after.len());
        &after[..end]
    };
    format!("{prefix}{name}")
}

fn fence_run(line: &str) -> Option<(u8, usize, usize)> {
    let spaces = line.bytes().take_while(|&b| b == b' ').count();
    if spaces > 3 {
        return None;
    }
    let ch = *line.as_bytes().get(spaces)?;
    if ch != b'`' && ch != b'~' {
        return None;
    }
    let run_len = line[spaces..].bytes().take_while(|&b| b == ch).count();
    if run_len >= 3 {
        Some((ch, run_len, spaces + run_len))
    } else {
        None
    }
}

fn section_start_of(text: &str) -> Option<usize> {
    let mut fence: Option<(u8, usize)> = None;
    let mut at = 0usize;
    while at < text.len() {
        let end = text[at..].find('\n').map(|i| at + i).unwrap_or(text.len());
        let line = &text[at..end];
        if let Some((f_ch, f_len)) = fence {
            if let Some((r_ch, r_len, r_end)) = fence_run(line)
                && r_ch == f_ch
                && r_len >= f_len
                && is_blank(&line[r_end..])
            {
                fence = None;
            }
        } else if let Some((r_ch, r_len, _)) = fence_run(line) {
            fence = Some((r_ch, r_len));
        } else if line.starts_with("* args:") || line.starts_with("* returns:") {
            return Some(at);
        }
        at = if end < text.len() {
            end + 1
        } else {
            text.len()
        };
    }
    None
}
