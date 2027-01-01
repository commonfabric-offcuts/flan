//! Parsing and validation of `* args:` and `* returns:` sections at the end of
//! a function's doc comment (mirroring JS `DocSection`).
//!
//! All of the syntax here is ASCII, and the text around it may have unpaired
//! surrogates. So this goes through the text as WTF-8, as a lexer does, in which a
//! place in a line is as many bytes from its start as in the source.

use flan_ast::{ParamDecl, ParamKind};
use flan_fval1::{SyntaxError, SyntaxLocation};
use flan_util::{FlanStringAtom, FlanStringAtomBuf, visible_of_wtf8_bytes};

use crate::lexer::DocCommentData;
use crate::parser::{ParseError, reference_text_of, variable_text_of};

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
    rest: Vec<u8>,
    line: usize,
    more: Vec<Vec<u8>>,
}

/// Validated `* args:` and `* returns:` section extracted from a doc comment.
#[derive(Clone, Debug)]
pub(crate) struct DocSection {
    prose: Option<FlanStringAtom>,
    args: Option<Vec<DocEntry>>,
    args_line: usize,
    returns_line: Option<usize>,
    returns: Option<FlanStringAtom>,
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
        let text = &*doc.text.to_utf8_bytes();
        let Some(start) = section_start_of(text) else {
            return Ok(None);
        };

        let (before, tail) = text.split_at(start);
        let first = before.iter().filter(|&&b| b == b'\n').count();
        let mut lines: Vec<&[u8]> = lines_of(tail).collect();
        // The doc comment text ends with `\n`, so the last line is empty.
        if lines.last().is_some_and(|line| line.is_empty()) {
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
        let mut returns_lines: Vec<Vec<u8>> = Vec::new();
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

            let spaces = count_leading(line_text, |b| b == b' ');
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
                        let non_ws_offset = count_leading(after, is_blank_byte);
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
                    returns_lines.push(trimmed(after).to_vec());
                    active_part = Some(true);
                    indentation = 2;
                }
            } else if let Some(ref mut arg_list) = args
                && returns_line.is_none()
                && spaces == 2
                && line_text[2..].starts_with(b"* ")
            {
                active_part = Some(false);
                blanks = 0;
                indentation = 4;
                arg_list.push(DocEntry {
                    rest: line_text[4..].to_vec(),
                    line,
                    more: Vec::new(),
                });
            } else if let Some(is_returns) = active_part
                && spaces >= indentation
            {
                let target: &mut Vec<Vec<u8>> = if is_returns {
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
                    target.push(Vec::new());
                }
                blanks = 0;
                target.push(trimmed_end(&line_text[indentation..]).to_vec());
            } else if line_text.get(spaces) == Some(&b'\t') {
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

        let prose = strip_trailing_blank_lines(before);
        let has_prose = !prose.iter().all(|&b| is_blank_byte(b) || b == b'\n');
        let prose = has_prose.then(|| FlanStringAtom::from_utf8_bytes(prose));
        let returns = returns_line.map(|_| text_of_lines(&returns_lines));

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

    pub(crate) fn prose(&self) -> Option<&FlanStringAtom> {
        self.prose.as_ref()
    }

    pub(crate) fn returns(&self) -> Option<&FlanStringAtom> {
        self.returns.as_ref()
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
    ) -> Result<Option<Vec<Option<FlanStringAtom>>>, ParseError> {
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
        let mut texts: Vec<FlanStringAtom> = Vec::with_capacity(entries.len());

        for (at, entry) in entries.iter().enumerate() {
            let Some(name) = names.get(at) else {
                let got = entry_name(&entry.rest);
                let last = named.last().expect("non-empty named params");
                let last = variable_text_of(last.name.as_ref().expect("named param"));
                return Err(ParseError::Syntax(Box::new(SyntaxError::new(
                    format!(
                        "Unexpected entry `{}` in `* args:`; the function's last argument is `{last}`.",
                        visible_of_wtf8_bytes(&got)
                    ),
                    self.locate(entry.line, 4, loc_at),
                ))));
            };

            let after_name = entry.rest.strip_prefix(name.as_bytes());
            let Some(text) = after_name.and_then(|after| after.strip_prefix(b":")) else {
                return Err(self.name_error(
                    named[at],
                    &names,
                    at,
                    &entry.rest,
                    entry.line,
                    loc_at,
                ));
            };

            let first_line = trimmed(text);
            if first_line.is_empty() {
                return Err(ParseError::Syntax(Box::new(SyntaxError::new(
                    format!("Expected text after `{name}:` in `* args:`."),
                    self.locate(entry.line, 4 + entry.rest.len(), loc_at),
                ))));
            }

            let mut lines = vec![first_line];
            lines.extend(entry.more.iter().map(Vec::as_slice));
            texts.push(text_of_lines(&lines));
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
        rest: &[u8],
        line: usize,
        loc_at: &impl Fn(usize) -> SyntaxLocation,
    ) -> ParseError {
        let name = &names[at];
        let written = trimmed(rest);
        if let Some(after) = written.strip_prefix(name.as_bytes())
            && matches!(after.first(), None | Some(b' ' | b'\t' | b':'))
        {
            let shown = variable_text_of(param.name.as_ref().expect("named param"));
            return ParseError::Syntax(Box::new(SyntaxError::new(
                format!(
                    "The entry of `{shown}` in `* args:` must be written `* {name}: <text>`, with the name right after the `* ` and the `:` right after the name."
                ),
                self.locate(line, 2, loc_at),
            )));
        }

        let got = entry_name(rest);
        let bare = bare_name(&got);
        let got_at = names.iter().position(|n| n.as_bytes() == got);
        let param_key = match &param.kind {
            ParamKind::Keyword { key } | ParamKind::OptionalKeyword { key } => Some(key),
            _ => None,
        };

        let shown = visible_of_wtf8_bytes(&got);
        let msg = if bare == name.as_bytes() && got != bare {
            format!(
                "Expected the argument `{name}` in `* args:`, by its name alone; got `{shown}`."
            )
        } else if param_key.is_some_and(|k| *k.to_utf8_bytes() == *got) {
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

/// Returns the text of lines, each of which has a newline after it.
fn text_of_lines(lines: &[impl AsRef<[u8]>]) -> FlanStringAtom {
    let mut text = FlanStringAtomBuf::new();
    for line in lines {
        text.push_utf8_bytes(line.as_ref());
        text.push_char('\n');
    }
    text.into_atom()
}

fn lines_of(text: &[u8]) -> impl Iterator<Item = &[u8]> {
    text.split(|&b| b == b'\n')
}

fn count_leading(text: &[u8], is_counted: impl Fn(u8) -> bool) -> usize {
    text.iter().take_while(|&&b| is_counted(b)).count()
}

fn strip_trailing_blank_lines(prefix: &[u8]) -> &[u8] {
    // Mirrors JS `text.slice(0, start).replace(/\n(?:[\t ]*\n)*$/, '\n')`.
    if !prefix.ends_with(b"\n") {
        return prefix;
    }
    let mut end = prefix.len();
    loop {
        // Check if the line immediately preceding `end` (which ends at `\n`) is blank.
        let before_nl = end - 1;
        let line_start = prefix[..before_nl]
            .iter()
            .rposition(|&b| b == b'\n')
            .map_or(0, |i| i + 1);
        if line_start > 0 && is_blank(&prefix[line_start..before_nl]) {
            end = line_start;
        } else {
            break;
        }
    }
    &prefix[..end]
}

fn is_blank_byte(b: u8) -> bool {
    b == b' ' || b == b'\t'
}

fn is_blank(s: &[u8]) -> bool {
    s.iter().all(|&b| is_blank_byte(b))
}

fn trimmed_start(s: &[u8]) -> &[u8] {
    &s[count_leading(s, is_blank_byte)..]
}

fn trimmed_end(s: &[u8]) -> &[u8] {
    let end = s.iter().rposition(|&b| !is_blank_byte(b));
    &s[..end.map_or(0, |i| i + 1)]
}

fn trimmed(s: &[u8]) -> &[u8] {
    trimmed_end(trimmed_start(s))
}

fn parse_part_header(line: &[u8]) -> Option<(&'static str, &[u8])> {
    if let Some(after) = line.strip_prefix(b"* args:") {
        Some(("args", after))
    } else if let Some(after) = line.strip_prefix(b"* returns:") {
        Some(("returns", after))
    } else {
        None
    }
}

fn split_arg_prefix(s: &[u8]) -> (&[u8], &[u8]) {
    let prefix_len = if s.starts_with(b"...:") {
        4
    } else if s.starts_with(b"...") {
        3
    } else if s.starts_with(b":?") {
        2
    } else if s.starts_with(b":") || s.starts_with(b"?") {
        1
    } else {
        return (b"", s);
    };
    s.split_at(prefix_len + count_leading(&s[prefix_len..], is_blank_byte))
}

fn bare_name(name: &[u8]) -> &[u8] {
    split_arg_prefix(name).1
}

fn match_ident_form(s: &[u8]) -> Option<&[u8]> {
    let mut i = 0usize;
    for part in [b"#ident".as_slice(), b"(", b"\""] {
        i += count_leading(&s[i..], is_blank_byte);
        if !s[i..].starts_with(part) {
            return None;
        }
        i += part.len();
    }
    while i < s.len() {
        match s[i] {
            b'"' => {
                i += 1;
                i += count_leading(&s[i..], is_blank_byte);
                return (s.get(i) == Some(&b')')).then(|| &s[..=i]);
            }
            // The byte after it is the character it escapes, or the first of its.
            b'\\' => i += 2,
            _ => i += 1,
        }
    }
    None
}

fn entry_name(rest: &[u8]) -> Vec<u8> {
    let (prefix, after) = split_arg_prefix(trimmed_start(rest));
    let name = match_ident_form(after)
        .unwrap_or_else(|| &after[..count_leading(after, |b| !is_blank_byte(b) && b != b':')]);
    [prefix, name].concat()
}

fn fence_run(line: &[u8]) -> Option<(u8, usize, usize)> {
    let spaces = count_leading(line, |b| b == b' ');
    if spaces > 3 {
        return None;
    }
    let ch = *line.get(spaces)?;
    if ch != b'`' && ch != b'~' {
        return None;
    }
    let run_len = count_leading(&line[spaces..], |b| b == ch);
    if run_len >= 3 {
        Some((ch, run_len, spaces + run_len))
    } else {
        None
    }
}

fn section_start_of(text: &[u8]) -> Option<usize> {
    let mut fence: Option<(u8, usize)> = None;
    let mut at = 0usize;
    for line in lines_of(text) {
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
        } else if parse_part_header(line).is_some() {
            return Some(at);
        }
        at += line.len() + 1;
    }
    None
}

#[cfg(test)]
mod tests {
    use flan_ast::Statement;
    use flan_util::{FlanStringAtom, FlanStringAtomBuf};

    use crate::{ParseMode, ParseOptions, ScopeBindings, parse_program_string_with_options};

    /// Returns a text with half of a surrogate pair for each `H`, and the other
    /// half for each `L`.
    fn with_halves(text: &str) -> FlanStringAtom {
        let mut out = FlanStringAtomBuf::new();
        for c in text.chars() {
            let cp = match c {
                'H' => 0xd83d,
                'L' => 0xde00,
                _ => u32::from(c),
            };
            out.push_code_point(cp).unwrap();
        }
        out.into_atom()
    }

    /// A program with no unpaired surrogate can have its docs kept through
    /// `--debug-ast=docs`. Nothing but this shows the docs of one which has some.
    #[test]
    fn keeps_the_surrogates_of_docs() {
        let source = "---\nFile H.\n---\n\n---\n  H\n \tHL é\n---\nunused const x = 1\n\
                      ---\nHL😀\n\n* args:\n  * a: \t H L \n     LH \n\n    b\n* returns: L\n  H\n---\n\
                      unused fn f(a, -) => a";
        let options = ParseOptions {
            keep_docs: true,
            ..Default::default()
        };
        let program = parse_program_string_with_options(
            &with_halves(source),
            None,
            ParseMode::Program,
            &ScopeBindings::new(),
            &ScopeBindings::new(),
            options,
        )
        .unwrap();
        let doc_of = |text| Some(with_halves(text));

        assert_eq!(program.doc, doc_of("File H.\n"));
        let [Statement::Const(var), Statement::Fn(func)] = &program.statements[..] else {
            panic!("expected a `const` and a function");
        };
        assert_eq!(var.doc, doc_of("  H\n \tHL é\n"));
        assert_eq!(func.doc, doc_of("HL😀\n"));
        assert_eq!(func.params[0].doc, doc_of("H L\n LH\n\nb\n"));
        assert_eq!(func.params[1].doc, None);
        assert_eq!(func.result_doc, doc_of("L\nH\n"));
    }
}
