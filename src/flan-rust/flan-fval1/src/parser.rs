//! Iterative FVAL1 parser supporting single-value and series documents.
//!
//! Uses an explicit container stack rather than call-stack recursion, enforcing
//! [`FormatLimits::MAX_DEPTH`] (512) cleanly without risking stack overflow.

use std::collections::BTreeMap;

use flan_data_model::{
    FabricArray, FabricMessage, FabricRecord, MAX_SYMBOL_LENGTH, QuantNumber, Value,
};
use flan_util::{
    Base64UrlError, HexError, Wtf8String, decode_base64url, decode_hex, is_identifier, is_tag,
    is_type_tag, is_unquoted_key,
};
use num_bigint::BigInt;

use crate::lexer::{Lexer, RecordKeyToken, Token, TokenKind};
use crate::syntax_error::{MAX_DEPTH, SyntaxError, SyntaxLocation};

/// Parses exactly one FVAL1 value from UTF-8 text.
pub fn parse_value(text: &str, path: Option<&str>) -> Result<Value, SyntaxError> {
    let mut parser = Parser::new(text, path.map(ToOwned::to_owned));
    let val = parser.parse_one(true)?.ok_or_else(|| {
        let (line, col) = parser.lexer.position();
        parser.lexer.error(line, col, "Expected a value.")
    })?;

    let trailing = parser.lexer.next_token()?;
    if trailing.kind != TokenKind::Eof {
        return Err(parser.lexer.error(
            trailing.line,
            trailing.column,
            "Unexpected token after the value.",
        ));
    }
    Ok(val)
}

/// Parses a series of zero or more FVAL1 values from UTF-8 text.
pub fn parse_series(text: &str, path: Option<&str>) -> Result<Vec<Value>, SyntaxError> {
    let mut parser = Parser::new(text, path.map(ToOwned::to_owned));
    let mut values = Vec::new();
    while let Some(val) = parser.parse_one(true)? {
        values.push(val);
    }
    Ok(values)
}

/// Parses exactly one FVAL1 value from raw bytes, checking strict UTF-8 first.
pub fn parse_value_bytes(bytes: &[u8], path: Option<&str>) -> Result<Value, SyntaxError> {
    let text = decode_strict_utf8(bytes, path)?;
    parse_value(text, path)
}

/// Parses a series of FVAL1 values from raw bytes, checking strict UTF-8 first.
pub fn parse_series_bytes(bytes: &[u8], path: Option<&str>) -> Result<Vec<Value>, SyntaxError> {
    let text = decode_strict_utf8(bytes, path)?;
    parse_series(text, path)
}

/// Validates UTF-8 strictly, reporting the 1-based line and column of the
/// first invalid byte sequence.
fn decode_strict_utf8<'a>(bytes: &'a [u8], path: Option<&str>) -> Result<&'a str, SyntaxError> {
    match std::str::from_utf8(bytes) {
        Ok(s) => Ok(s),
        Err(err) => {
            let valid_prefix = std::str::from_utf8(&bytes[..err.valid_up_to()])
                .expect("prefix up to valid_up_to is valid UTF-8");
            let mut tally = flan_util::LineTally::new();
            tally.add_str(valid_prefix);
            let loc = SyntaxLocation {
                path: path.map(ToOwned::to_owned),
                line: Some(tally.line()),
                column: Some(tally.column()),
            };
            Err(SyntaxError::new("Invalid UTF-8 byte sequence.", loc))
        }
    }
}

enum ContainerFrame {
    Array {
        slots: Vec<Option<Value>>,
        open_line: usize,
        open_col: usize,
    },
    Record {
        entries: BTreeMap<Wtf8String, Value>,
        pending_key: Option<Wtf8String>,
        open_line: usize,
        open_col: usize,
    },
    PickleParen {
        tag: Wtf8String,
    },
    PickleDirect {
        tag: Wtf8String,
    },
    Message {
        name: Wtf8String,
        args: Vec<Value>,
        keywords: BTreeMap<Wtf8String, Value>,
        pending_kw: Option<Wtf8String>,
        open_line: usize,
        open_col: usize,
    },
}

struct Parser<'a> {
    lexer: Lexer<'a>,
    stack: Vec<ContainerFrame>,
    depth: usize,
}

impl<'a> Parser<'a> {
    fn new(src: &'a str, path: Option<String>) -> Self {
        Self {
            lexer: Lexer::new(src, path),
            stack: Vec::new(),
            depth: 0,
        }
    }

    fn check_depth(&self, next_depth: usize, line: usize, col: usize) -> Result<(), SyntaxError> {
        if next_depth > MAX_DEPTH {
            return Err(SyntaxError::past_limit(
                format!("Nesting too deep: more than {MAX_DEPTH} levels."),
                self.lexer.loc(line, col),
            ));
        }
        Ok(())
    }

    /// Parses one top-level value (or returns `Ok(None)` at EOF when
    /// `allow_eof` is `true` and no `fval1:` prefix was seen).
    fn parse_one(&mut self, allow_eof: bool) -> Result<Option<Value>, SyntaxError> {
        let mut saw_prefix = false;
        let first = loop {
            let tok = self.lexer.next_token()?;
            match tok.kind {
                TokenKind::Eof => {
                    if saw_prefix || !allow_eof {
                        return Err(self.lexer.error(tok.line, tok.column, "Expected a value."));
                    }
                    return Ok(None);
                }
                TokenKind::FormatPrefix(name) => {
                    if saw_prefix {
                        return Err(self.lexer.error(
                            tok.line,
                            tok.column,
                            format!("Unexpected format prefix `{name}:`."),
                        ));
                    }
                    if name != "fval1" {
                        return Err(self.lexer.error(
                            tok.line,
                            tok.column,
                            format!("Unknown format prefix: `{name}:`."),
                        ));
                    }
                    saw_prefix = true;
                }
                _ => break tok,
            }
        };

        let mut current: Option<Value> = self.begin_value_from_token(first)?;

        loop {
            if let Some(val) = current.take() {
                let Some(frame) = self.stack.pop() else {
                    return Ok(Some(val));
                };
                current = self.finish_child(frame, val)?;
            } else {
                // We need to parse the next element / property / argument for
                // the top container on `self.stack`.
                let Some(frame) = self.stack.pop() else {
                    unreachable!("current is None only when a container frame is active");
                };
                current = self.step_container(frame)?;
            }
        }
    }

    /// Starts parsing a value from an already-read token. Returns `Some(val)`
    /// for atomic values, or `None` after pushing a container frame onto
    /// `self.stack`.
    fn begin_value_from_token(&mut self, tok: Token) -> Result<Option<Value>, SyntaxError> {
        let (line, col) = (tok.line, tok.column);
        match tok.kind {
            TokenKind::Word(w) => match w.as_str() {
                "null" => Ok(Some(Value::Null)),
                "undefined" => Ok(Some(Value::Undefined)),
                "true" => Ok(Some(Value::Boolean(true))),
                "false" => Ok(Some(Value::Boolean(false))),
                "hole" => {
                    Err(self
                        .lexer
                        .error(line, col, "`hole` is only allowed inside an array."))
                }
                _ => Err(self
                    .lexer
                    .error(line, col, format!("Unexpected token `{w}`."))),
            },
            TokenKind::Int(n) => Ok(Some(Value::Int(n))),
            TokenKind::Float(x) => Ok(Some(Value::Float(x))),
            TokenKind::String(s) => Ok(Some(Value::String(s))),
            TokenKind::At => {
                let sym = self.lexer.read_symbol_after_at(line, col)?;
                self.check_symbol_len(&sym, line, col)?;
                Ok(Some(Value::Symbol(sym)))
            }
            TokenKind::Hash => self.parse_hash_form(line, col),
            TokenKind::HashDot => self.parse_message_head(line, col),
            TokenKind::LBracket => {
                let next_depth = self.depth + 1;
                self.check_depth(next_depth, line, col)?;
                self.depth = next_depth;
                self.stack.push(ContainerFrame::Array {
                    slots: Vec::new(),
                    open_line: line,
                    open_col: col,
                });
                Ok(None)
            }
            TokenKind::LBrace => {
                let next_depth = self.depth + 1;
                self.check_depth(next_depth, line, col)?;
                self.depth = next_depth;
                self.stack.push(ContainerFrame::Record {
                    entries: BTreeMap::new(),
                    pending_key: None,
                    open_line: line,
                    open_col: col,
                });
                Ok(None)
            }
            TokenKind::FormatPrefix(name) => Err(self.lexer.error(
                line,
                col,
                format!("Format prefix `{name}:` is only allowed at the top level."),
            )),
            TokenKind::Eof => Err(self.lexer.error(line, col, "Expected a value.")),
            _ => Err(self.lexer.error(line, col, "Expected a value.")),
        }
    }

    /// Parses `#0x[...]`, `#base64[...]`, `#quant[...]`, or `#TypeTag@1 ...`.
    fn parse_hash_form(&mut self, line: usize, col: usize) -> Result<Option<Value>, SyntaxError> {
        let head = self.lexer.read_hash_head(line, col)?;
        match head.as_str() {
            "0x" => Ok(Some(self.parse_blob_or_hash(true, line, col)?)),
            "base64" => Ok(Some(self.parse_blob_or_hash(false, line, col)?)),
            "quant" => Ok(Some(self.parse_quant(line, col)?)),
            _ => {
                if !is_type_tag(&head) {
                    return Err(self.lexer.error(
                        line,
                        col,
                        format!("Invalid pickle type tag: `{head}`."),
                    ));
                }
                let tag = Wtf8String::from(head);
                self.check_symbol_len(&tag, line, col)?;

                let next_depth = self.depth + 1;
                self.check_depth(next_depth, line, col)?;

                let payload_tok = self.lexer.next_token()?;
                match payload_tok.kind {
                    TokenKind::LParen => {
                        self.depth = next_depth;
                        self.stack.push(ContainerFrame::PickleParen { tag });
                        let inner_tok = self.lexer.next_token()?;
                        self.begin_value_from_token(inner_tok)
                    }
                    TokenKind::LBracket | TokenKind::LBrace => {
                        self.depth = next_depth;
                        self.stack.push(ContainerFrame::PickleDirect { tag });
                        self.begin_value_from_token(payload_tok)
                    }
                    _ => Err(self.lexer.error(
                        payload_tok.line,
                        payload_tok.column,
                        "Expected `(`, `[`, or `{` after pickle tag.",
                    )),
                }
            }
        }
    }

    /// Parses `#0x[...]` or `#base64[...]` (either a `blob` or a `hash` if a
    /// `<tag>:` precedes the digits).
    fn parse_blob_or_hash(
        &mut self,
        is_hex: bool,
        line: usize,
        col: usize,
    ) -> Result<Value, SyntaxError> {
        let lbr = self.lexer.next_token()?;
        if lbr.kind != TokenKind::LBracket {
            return Err(self.lexer.error(lbr.line, lbr.column, "Expected `[`."));
        }

        let body = self.lexer.read_bracketed_digits(lbr.line, lbr.column)?;
        if let Some((raw_tag, raw_digits)) = body.split_once(':') {
            if !is_tag(raw_tag) {
                return Err(self
                    .lexer
                    .error(line, col, format!("Invalid hash tag: `{raw_tag}`.")));
            }
            let tag = Wtf8String::from(raw_tag);
            self.check_symbol_len(&tag, line, col)?;
            let bytes = self.decode_bytes(raw_digits, is_hex, line, col)?;
            return Ok(Value::Hash {
                tag,
                payload: bytes.into(),
            });
        }

        let bytes = self.decode_bytes(&body, is_hex, line, col)?;
        Ok(Value::blob(bytes))
    }

    fn decode_bytes(
        &self,
        digits: &str,
        is_hex: bool,
        line: usize,
        col: usize,
    ) -> Result<Vec<u8>, SyntaxError> {
        if is_hex {
            decode_hex(digits).map_err(|e| match e {
                HexError::OddLength => {
                    self.lexer
                        .error(line, col, format!("Odd number of hex digits: `{digits}`."))
                }
                HexError::BadCharacter(_) => {
                    self.lexer
                        .error(line, col, format!("Invalid hex digits: `{digits}`."))
                }
            })
        } else {
            // Check `+`, `/`, and `=` before length, per `docs/manual/flan/errors.md`.
            for ch in digits.chars() {
                if ch == '+' || ch == '/' {
                    return Err(self.lexer.error(
                        line,
                        col,
                        format!(
                            "Invalid base64 payload: `{ch}` is a standard base64 character; base64url uses `-` and `_`."
                        ),
                    ));
                }
            }
            if digits.contains('=') {
                return Err(self.lexer.error(
                    line,
                    col,
                    "Invalid base64 payload: Padding is not allowed.",
                ));
            }
            decode_base64url(digits).map_err(|e| match e {
                Base64UrlError::BadLength => self.lexer.error(
                    line,
                    col,
                    "Invalid base64 payload: Invalid base64url length.",
                ),
                Base64UrlError::NonCanonical => self.lexer.error(
                    line,
                    col,
                    "Invalid base64 payload: Non-canonical base64url: leftover bits are not zero.",
                ),
                Base64UrlError::BadCharacter(ch) => self.lexer.error(
                    line,
                    col,
                    format!("Invalid base64 payload: Invalid base64url character: `{ch}`."),
                ),
            })
        }
    }

    /// Parses `#quant[unit: number]`.
    fn parse_quant(&mut self, line: usize, col: usize) -> Result<Value, SyntaxError> {
        let lbr = self.lexer.next_token()?;
        if lbr.kind != TokenKind::LBracket {
            return Err(self.lexer.error(lbr.line, lbr.column, "Expected `[`."));
        }

        let unit_tok = self.lexer.next_token()?;
        let (unit_str, u_line, u_col) = match unit_tok.kind {
            TokenKind::FormatPrefix(name) => {
                // `unit:` with no space before `:` was scanned as FormatPrefix.
                (name, unit_tok.line, unit_tok.column)
            }
            TokenKind::Word(w) => {
                let colon = self.lexer.next_token()?;
                if colon.kind != TokenKind::Colon {
                    return Err(self.lexer.error(colon.line, colon.column, "Expected `:`."));
                }
                (w, unit_tok.line, unit_tok.column)
            }
            _ => {
                return Err(self.lexer.error(
                    unit_tok.line,
                    unit_tok.column,
                    "Expected a quant unit.",
                ));
            }
        };

        if !is_tag(&unit_str) {
            return Err(self.lexer.error(
                u_line,
                u_col,
                format!("Invalid quant unit: `{unit_str}`."),
            ));
        }
        let unit = Wtf8String::from(unit_str);
        self.check_symbol_len(&unit, u_line, u_col)?;

        let num_tok = self.lexer.next_token()?;
        let qval = match num_tok.kind {
            TokenKind::Int(n) => QuantNumber::Int(n),
            TokenKind::Float(x) => QuantNumber::Float(x),
            _ => {
                return Err(self.lexer.error(
                    num_tok.line,
                    num_tok.column,
                    "Expected an `int` or `float` value in `#quant[...]`. ",
                ));
            }
        };

        let rbr = self.lexer.next_token()?;
        if rbr.kind != TokenKind::RBracket {
            return Err(self.lexer.error(rbr.line, rbr.column, "Expected `]`."));
        }

        let _ = (line, col);
        Ok(Value::Quant { unit, value: qval })
    }

    /// Parses `#.name(` and pushes a `Message` frame (2 levels of depth).
    fn parse_message_head(
        &mut self,
        line: usize,
        col: usize,
    ) -> Result<Option<Value>, SyntaxError> {
        let name_tok = self.lexer.next_token()?;
        let name = match name_tok.kind {
            TokenKind::Word(w) if is_identifier(&w) => Wtf8String::from(w),
            TokenKind::String(s) => s,
            _ => {
                return Err(self.lexer.error(
                    name_tok.line,
                    name_tok.column,
                    "Expected a message name after `#.`.",
                ));
            }
        };
        self.check_symbol_len(&name, name_tok.line, name_tok.column)?;

        let lparen = self.lexer.next_token()?;
        if lparen.kind != TokenKind::LParen {
            return Err(self
                .lexer
                .error(lparen.line, lparen.column, "Expected `(`."));
        }

        let next_depth = self.depth + 2;
        self.check_depth(next_depth, line, col)?;
        self.depth = next_depth;

        self.stack.push(ContainerFrame::Message {
            name,
            args: Vec::new(),
            keywords: BTreeMap::new(),
            pending_kw: None,
            open_line: lparen.line,
            open_col: lparen.column,
        });
        Ok(None)
    }

    /// Steps an active container on the stack to read its next item or close
    /// it.
    fn step_container(&mut self, mut frame: ContainerFrame) -> Result<Option<Value>, SyntaxError> {
        match frame {
            ContainerFrame::Array {
                ref mut slots,
                open_line,
                open_col,
            } => {
                let tok = self.lexer.next_token()?;
                if tok.kind == TokenKind::RBracket {
                    if !slots.is_empty() {
                        // A trailing comma led us back into `step_container`
                        // when `slots` was already non-empty.
                        return Err(self.lexer.error(
                            tok.line,
                            tok.column,
                            "Trailing comma not allowed.",
                        ));
                    }
                    self.depth -= 1;
                    return Ok(Some(Value::Array(FabricArray::empty())));
                }
                if tok.kind == TokenKind::Eof {
                    return Err(self
                        .lexer
                        .error(open_line, open_col, "Expected `,` or `]`."));
                }

                // Handle `hole` and `hole * N`.
                if let TokenKind::Word(ref w) = tok.kind
                    && w == "hole"
                {
                    let count = if self.lexer.peek_is_byte(b'*')? {
                        let _star = self.lexer.next_token()?;
                        let cnt_tok = self.lexer.next_token()?;
                        match cnt_tok.kind {
                            TokenKind::Int(n) => {
                                if n <= BigInt::from(0) {
                                    return Err(self.lexer.error(
                                        cnt_tok.line,
                                        cnt_tok.column,
                                        "Hole count must be a positive integer.",
                                    ));
                                }
                                let count_u: usize = n.try_into().map_err(|_| {
                                    SyntaxError::past_limit(
                                        "Hole count too large.",
                                        self.lexer.loc(cnt_tok.line, cnt_tok.column),
                                    )
                                })?;
                                count_u
                            }
                            _ => {
                                return Err(self.lexer.error(
                                    cnt_tok.line,
                                    cnt_tok.column,
                                    "Hole count must be a positive integer.",
                                ));
                            }
                        }
                    } else {
                        1
                    };

                    for _ in 0..count {
                        slots.push(None);
                    }
                    return self.after_array_element(frame);
                }

                self.stack.push(frame);
                self.begin_value_from_token(tok)
            }

            ContainerFrame::Record {
                ref entries,
                ref mut pending_key,
                open_line,
                open_col,
            } => {
                let key_tok = self.lexer.next_record_key_or_end()?;
                let (key, k_line, k_col) = match key_tok {
                    RecordKeyToken::RBrace { line, column } => {
                        if !entries.is_empty() {
                            return Err(self.lexer.error(
                                line,
                                column,
                                "Trailing comma not allowed.",
                            ));
                        }
                        self.depth -= 1;
                        return Ok(Some(Value::Record(FabricRecord::empty())));
                    }
                    RecordKeyToken::Eof { .. } => {
                        return Err(self
                            .lexer
                            .error(open_line, open_col, "Unterminated record."));
                    }
                    RecordKeyToken::Quoted { key, line, column } => (key, line, column),
                    RecordKeyToken::Unquoted { text, line, column } => {
                        if !is_unquoted_key(&text) {
                            return Err(self.lexer.error(
                                line,
                                column,
                                format!("Invalid record key: `{text}`."),
                            ));
                        }
                        (Wtf8String::from(text), line, column)
                    }
                };

                self.check_symbol_len(&key, k_line, k_col)?;
                if entries.contains_key(&key) {
                    return Err(self.lexer.error(
                        k_line,
                        k_col,
                        format!("Duplicate record key: `{}`.", key.to_string_lossy()),
                    ));
                }

                let colon = self.lexer.next_token()?;
                if colon.kind != TokenKind::Colon {
                    return Err(self.lexer.error(colon.line, colon.column, "Expected `:`."));
                }

                *pending_key = Some(key);
                self.stack.push(frame);
                let val_tok = self.lexer.next_token()?;
                self.begin_value_from_token(val_tok)
            }

            ContainerFrame::Message {
                ref args,
                ref keywords,
                ref mut pending_kw,
                open_line,
                open_col,
                ..
            } => {
                let tok = self.lexer.next_token()?;
                if tok.kind == TokenKind::RParen {
                    if !args.is_empty() || !keywords.is_empty() {
                        return Err(self.lexer.error(
                            tok.line,
                            tok.column,
                            "Trailing comma not allowed.",
                        ));
                    }
                    let ContainerFrame::Message {
                        name,
                        args,
                        keywords,
                        ..
                    } = frame
                    else {
                        unreachable!()
                    };
                    self.depth -= 2;
                    let rec = FabricRecord::from_map(keywords)
                        .map_err(|e| self.lexer.error(open_line, open_col, e.to_string()))?;
                    let msg = FabricMessage::new(name, FabricArray::from_values(args), rec)
                        .map_err(|e| self.lexer.error(open_line, open_col, e.to_string()))?;
                    return Ok(Some(Value::message(msg)));
                }
                if tok.kind == TokenKind::Eof {
                    return Err(self.lexer.error(
                        open_line,
                        open_col,
                        "Unterminated message argument list.",
                    ));
                }

                // Check for keyword argument (`ident: val` or `"str": val`).
                let kw_candidate = match &tok.kind {
                    TokenKind::FormatPrefix(name) => Some((Wtf8String::from(name.as_str()), true)),
                    TokenKind::Word(w) if is_identifier(w) && self.lexer.peek_is_byte(b':')? => {
                        Some((Wtf8String::from(w.as_str()), false))
                    }
                    TokenKind::String(s) if self.lexer.peek_is_byte(b':')? => {
                        Some((s.clone(), false))
                    }
                    _ => None,
                };

                if let Some((kw, colon_already_consumed)) = kw_candidate {
                    self.check_symbol_len(&kw, tok.line, tok.column)?;
                    if !colon_already_consumed {
                        let _colon = self.lexer.next_token()?;
                    }
                    if keywords.contains_key(&kw) {
                        return Err(self.lexer.error(
                            tok.line,
                            tok.column,
                            format!("Duplicate keyword argument: `{}`.", kw.to_string_lossy()),
                        ));
                    }
                    *pending_kw = Some(kw);
                    self.stack.push(frame);
                    let val_tok = self.lexer.next_token()?;
                    return self.begin_value_from_token(val_tok);
                }

                if !keywords.is_empty() {
                    return Err(self.lexer.error(
                        tok.line,
                        tok.column,
                        "Positional argument cannot follow keyword argument.",
                    ));
                }

                self.stack.push(frame);
                self.begin_value_from_token(tok)
            }

            ContainerFrame::PickleParen { .. } | ContainerFrame::PickleDirect { .. } => {
                unreachable!("pickle frames always expect a finished child value")
            }
        }
    }

    /// Incorporates a freshly parsed child `val` into `frame`, either closing
    /// the container (`Ok(Some(finished))`) or pushing it back (`Ok(None)`).
    fn finish_child(
        &mut self,
        mut frame: ContainerFrame,
        val: Value,
    ) -> Result<Option<Value>, SyntaxError> {
        match frame {
            ContainerFrame::Array { ref mut slots, .. } => {
                slots.push(Some(val));
                self.after_array_element(frame)
            }
            ContainerFrame::Record {
                ref mut entries,
                ref mut pending_key,
                ..
            } => {
                let key = pending_key.take().expect("pending_key set before value");
                entries.insert(key, val);
                let next = self.lexer.next_token()?;
                match next.kind {
                    TokenKind::Comma => {
                        self.stack.push(frame);
                        Ok(None)
                    }
                    TokenKind::RBrace => {
                        let ContainerFrame::Record { entries, .. } = frame else {
                            unreachable!()
                        };
                        self.depth -= 1;
                        let rec = FabricRecord::from_map(entries)
                            .map_err(|e| self.lexer.error(next.line, next.column, e.to_string()))?;
                        Ok(Some(Value::Record(rec)))
                    }
                    _ => Err(self
                        .lexer
                        .error(next.line, next.column, "Expected `,` or `}`.")),
                }
            }
            ContainerFrame::PickleParen { tag, .. } => {
                let close = self.lexer.next_token()?;
                if close.kind != TokenKind::RParen {
                    return Err(self.lexer.error(close.line, close.column, "Expected `)`."));
                }
                self.depth -= 1;
                let pickle = Value::pickle(tag, val)
                    .map_err(|e| self.lexer.error(close.line, close.column, e.to_string()))?;
                Ok(Some(pickle))
            }
            ContainerFrame::PickleDirect { tag } => {
                self.depth -= 1;
                let pickle = Value::pickle(tag, val).expect("parsed tag already validated");
                Ok(Some(pickle))
            }
            ContainerFrame::Message {
                ref mut args,
                ref mut keywords,
                ref mut pending_kw,
                ..
            } => {
                if let Some(kw) = pending_kw.take() {
                    keywords.insert(kw, val);
                } else {
                    args.push(val);
                }
                let next = self.lexer.next_token()?;
                match next.kind {
                    TokenKind::Comma => {
                        self.stack.push(frame);
                        Ok(None)
                    }
                    TokenKind::RParen => {
                        let ContainerFrame::Message {
                            name,
                            args,
                            keywords,
                            ..
                        } = frame
                        else {
                            unreachable!()
                        };
                        self.depth -= 2;
                        let rec = FabricRecord::from_map(keywords)
                            .map_err(|e| self.lexer.error(next.line, next.column, e.to_string()))?;
                        let msg = FabricMessage::new(name, FabricArray::from_values(args), rec)
                            .map_err(|e| self.lexer.error(next.line, next.column, e.to_string()))?;
                        Ok(Some(Value::message(msg)))
                    }
                    _ => Err(self
                        .lexer
                        .error(next.line, next.column, "Expected `,` or `)`.")),
                }
            }
        }
    }

    fn after_array_element(&mut self, frame: ContainerFrame) -> Result<Option<Value>, SyntaxError> {
        let next = self.lexer.next_token()?;
        match next.kind {
            TokenKind::Comma => {
                self.stack.push(frame);
                Ok(None)
            }
            TokenKind::RBracket => {
                let ContainerFrame::Array { slots, .. } = frame else {
                    unreachable!()
                };
                self.depth -= 1;
                Ok(Some(Value::Array(FabricArray::from_slots(slots))))
            }
            _ => Err(self
                .lexer
                .error(next.line, next.column, "Expected `,` or `]`.")),
        }
    }

    fn check_symbol_len(&self, s: &Wtf8String, line: usize, col: usize) -> Result<(), SyntaxError> {
        if s.code_point_len() > MAX_SYMBOL_LENGTH {
            return Err(self.lexer.error(
                line,
                col,
                format!(
                    "Symbol too long: {} code points (max {MAX_SYMBOL_LENGTH}).",
                    s.code_point_len()
                ),
            ));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use flan_data_model::{FabricArray, Value};

    use super::{parse_series, parse_value, parse_value_bytes};
    use crate::syntax_error::MAX_DEPTH;
    use crate::writer::{Layout, stringify_debug, stringify_fval1};

    #[test]
    fn round_trips_all_14_types() {
        let input = r#"{
  arr: [
    1,
    hole,
    2,
    hole * 3,
    "hello"
  ],
  blob: #0x[01020304 05060708],
  bools: [
    true,
    false
  ],
  floats: [
    -0.0,
    0.0,
    1.0,
    1e+21,
    5e-324,
    infinity,
    -infinity,
    nan
  ],
  hash: #base64[fid1: AAAA],
  int: 123456789012345678901234567890,
  msg: #.round(
    2,
    mode: @half
  ),
  nil: null,
  pickle: #MyType@1 {
    x: 42
  },
  quant: #quant[durationNsec: 100],
  sym: @com.example.Tag@2,
  undef: undefined
}"#;
        let val = parse_value(input, Some("test.fval")).unwrap();
        let indented = stringify_fval1(&val, Layout::Indented, false).unwrap();
        assert_eq!(indented, input);

        let compact = stringify_fval1(&val, Layout::Compact, false).unwrap();
        let reparsed = parse_value(&compact, Some("test.fval")).unwrap();
        assert!(val.data_equals(&reparsed).unwrap());
    }

    #[test]
    fn parses_fval1_prefix_comments_and_series() {
        let src = "// header\nfval1: 1 /* mid */ 2-3 fval1: [4][5]";
        let vals = parse_series(src, Some("series.fval")).unwrap();
        assert_eq!(vals.len(), 5);
        assert_eq!(
            stringify_fval1(&vals[0], Layout::Compact, true).unwrap(),
            "fval1:1"
        );
        assert_eq!(
            stringify_fval1(&vals[0], Layout::Indented, true).unwrap(),
            "fval1: 1"
        );
        assert_eq!(
            stringify_fval1(&vals[1], Layout::Compact, false).unwrap(),
            "2"
        );
        assert_eq!(
            stringify_fval1(&vals[2], Layout::Compact, false).unwrap(),
            "-3"
        );
        assert_eq!(
            stringify_fval1(&vals[3], Layout::Compact, false).unwrap(),
            "[4]"
        );
        assert_eq!(
            stringify_fval1(&vals[4], Layout::Compact, false).unwrap(),
            "[5]"
        );
    }

    #[test]
    fn parses_and_writes_multiline_strings_and_surrogates() {
        let src = "\"\"\"\n  first\n  \"quoted\"\n  -\"\"\"";
        let val = parse_value(src, None).unwrap();
        assert_eq!(
            stringify_fval1(&val, Layout::Compact, false).unwrap(),
            "\"first\\n\\\"quoted\\\"\""
        );
        assert_eq!(
            stringify_fval1(&val, Layout::Indented, false).unwrap(),
            "\"\"\"\n  first\n  \"quoted\"\n  -\"\"\""
        );

        // Surrogate merging matches `conformance/fval1/types/string/string-conversions/source-11.fval`.
        let surr = parse_value("\"\\u{d83d, de00}\\u{dc00}\\u{d800}\"", None).unwrap();
        assert_eq!(
            stringify_fval1(&surr, Layout::Compact, false).unwrap(),
            "\"😀\\u{dc00,d800}\""
        );
    }

    #[test]
    fn parses_and_writes_hex_and_binary_ints_and_numbers() {
        assert_eq!(
            stringify_fval1(
                &parse_value("0xff_00", None).unwrap(),
                Layout::Compact,
                false
            )
            .unwrap(),
            "65280"
        );
        assert_eq!(
            stringify_fval1(
                &parse_value("-0b1010_0101", None).unwrap(),
                Layout::Compact,
                false
            )
            .unwrap(),
            "-165"
        );
        assert_eq!(
            stringify_fval1(
                &parse_value("+1_000.000", None).unwrap(),
                Layout::Compact,
                false
            )
            .unwrap(),
            "1000.0"
        );
    }

    #[test]
    fn iterative_nesting_depth_handles_512_and_rejects_513() {
        let depth = MAX_DEPTH;
        let ok_src = format!("{}1{}", "[".repeat(depth), "]".repeat(depth));
        let val = parse_value(&ok_src, None).unwrap();
        assert_eq!(
            stringify_fval1(&val, Layout::Compact, false).unwrap(),
            ok_src
        );

        let too_deep = format!("{}1{}", "[".repeat(depth + 1), "]".repeat(depth + 1));
        let err = parse_value(&too_deep, Some("stdin")).unwrap_err();
        assert!(err.ends_run);
        assert!(err.to_string().contains("512"));

        // `debug` writes past 512 without error.
        let deep_val = Value::Array(FabricArray::from_values(vec![val]));
        assert!(stringify_fval1(&deep_val, Layout::Compact, false).is_err());
        assert_eq!(
            stringify_debug(&deep_val, Layout::Compact).unwrap(),
            too_deep
        );
    }

    #[test]
    fn debug_writes_non_fval1_tags() {
        let p_draft = Value::pickle("com.example.Draft", Value::int(1)).unwrap();
        assert!(stringify_fval1(&p_draft, Layout::Compact, false).is_err());
        assert_eq!(
            stringify_debug(&p_draft, Layout::Compact).unwrap(),
            "#com.example.Draft(1)"
        );

        let p_bare = Value::pickle("widget", Value::int(1)).unwrap();
        assert_eq!(
            stringify_debug(&p_bare, Layout::Compact).unwrap(),
            "#\"widget\"(1)"
        );

        let h_odd = Value::hash("x-y", vec![0]).unwrap();
        assert!(stringify_fval1(&h_odd, Layout::Compact, false).is_err());
        assert_eq!(
            stringify_debug(&h_odd, Layout::Indented).unwrap(),
            "#base64[\"x-y\": AA]"
        );
    }

    #[test]
    fn rejects_malformed_fval1_and_invalid_utf8() {
        assert!(parse_value("[1, ]", Some("stdin")).is_err());
        assert!(parse_value("{ a: 1, a: 2 }", None).is_err());
        assert!(parse_value("01", None).is_err());
        assert!(parse_value("1e400", None).is_err());
        assert!(parse_value("1e-400", None).is_err());
        assert!(parse_value("fval2: 1", None).is_err());
        assert!(parse_value("#widget(1)", None).is_err());
        assert!(parse_value("\"\"\"\n-\"\"\"", None).is_err());
        // UTF-8 BOM is rejected as unexpected character.
        assert!(parse_value_bytes(&[0xef, 0xbb, 0xbf, b'1'], Some("bom.fval")).is_err());
        // Invalid UTF-8 byte sequence is rejected with location.
        let err = parse_value_bytes(&[b'1', b'\n', 0xff], Some("bad.fval")).unwrap_err();
        assert_eq!(
            err.to_string(),
            "bad.fval:2:1: Invalid UTF-8 byte sequence."
        );

        // Base64url checks `+`/`/` and `=` before length, matching errors.md.
        let pad_err = parse_value("#base64[AAAA=]", Some("stdin")).unwrap_err();
        assert_eq!(
            pad_err.message,
            "Invalid base64 payload: Padding is not allowed."
        );
        let std_err = parse_value("#base64[a+b=]", Some("stdin")).unwrap_err();
        assert_eq!(
            std_err.message,
            "Invalid base64 payload: `+` is a standard base64 character; base64url uses `-` and `_`."
        );
    }
}
