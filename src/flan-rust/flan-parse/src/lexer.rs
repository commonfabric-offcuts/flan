//! Hand-written lexer for the Flan programming language, aligned with
//! `StatementTokenizer.js` and `flan-fval1`'s literal tokenizers.
//!
//! Tokens store byte offsets for exact error slices and lazy line/column
//! computation via [`SyntaxLocation::from_offset`], plus code-point [`Span`]s
//! for AST nodes and runtime error locations.

use flan_data_model::{MAX_INT_BITS, MAX_SYMBOL_LENGTH, QuantNumber, Value};
use flan_fval1::{SyntaxError, SyntaxLocation};
use flan_util::{
    Span, Wtf8Buf, Wtf8String, decode_base64url, decode_hex, is_unquoted_pickle_tag,
    is_unquoted_tag,
};
use num_bigint::{BigInt, Sign};

/// Flan reserved words from `docs/manual/flan/grammar.md` (`ReservedWords.js`).
const RESERVED_WORDS: &[&str] = &[
    // Values
    "true",
    "false",
    "null",
    "undefined",
    "infinity",
    "nan",
    "void",
    "hole",
    "delete",
    // Statements and keyword forms
    "import",
    "export",
    "unused",
    "const",
    "let",
    "if",
    "else",
    "block",
    "breaker",
    "while",
    "break",
    "continue",
    "fn",
    "return",
    // Errors as values
    "try",
    "catch",
    "finally",
    "throw",
    // Construction and classes
    "new",
    "class",
    "final",
    "public",
    "static",
    "this",
    "extends",
    "super",
    // Operator words
    "as",
    "instanceof",
];

/// Returns `true` if `word` is a Flan reserved word.
pub(crate) fn is_reserved_word(word: &str) -> bool {
    RESERVED_WORDS.contains(&word)
}

/// Token kind produced by the Flan lexer.
#[derive(Clone, Debug)]
pub(crate) enum TokenKind {
    /// End of input.
    Eof,
    /// Identifier or reserved word.
    Ident(String),
    /// `#ident("...")` form, holding the unescaped identifier text.
    IdentForm(Wtf8String),
    /// String literal.
    String(Wtf8String),
    /// Symbol literal (`@foo` or `@"..."`).
    Symbol(Wtf8String),
    /// Integer literal (with whether it had an explicit leading `+` or `-`).
    Int { value: BigInt, signed: bool },
    /// Float literal (with whether it had an explicit leading `+` or `-`).
    Float { value: f64, signed: bool },
    /// Pre-parsed `#0x[...]` or `#b64[...]` / `#base64[...]` blob literal.
    Blob(Vec<u8>),
    /// Pre-parsed `#b64[tag: ...]` or `#0x[tag: ...]` hash literal.
    Hash { tag: Wtf8String, payload: Vec<u8> },
    /// Pre-parsed `#quant[unit: number]` literal.
    Quant {
        unit: Wtf8String,
        value: QuantNumber,
    },
    /// `#tag` starting a pickle literal (`Some` for static tag, `None` for
    /// `#(expr)` computed tag).
    PickleHead(Option<Wtf8String>),
    /// `#.` starting a message literal (deferred).
    HashDot,
    /// `(`
    LParen,
    /// `)`
    RParen,
    /// `[`
    LBracket,
    /// `]`
    RBracket,
    /// `{`
    LBrace,
    /// `}`
    RBrace,
    /// `,`
    Comma,
    /// `;`
    Semicolon,
    /// `.`
    Dot,
    /// `:`
    Colon,
    /// `::`
    ColonColon,
    /// `?`
    Question,
    /// `??`
    QuestionQuestion,
    /// `=>`
    FatArrow,
    /// `=`
    Eq,
    /// `+=`
    PlusEq,
    /// `-=`
    MinusEq,
    /// `*=`
    StarEq,
    /// `/=`
    SlashEq,
    /// `%=`
    PercentEq,
    /// `**=`
    StarStarEq,
    /// `+`
    Plus,
    /// `-`
    Minus,
    /// `*`
    Star,
    /// `/`
    Slash,
    /// `%`
    Percent,
    /// `**`
    StarStar,
    /// `!`
    Bang,
    /// `==`
    EqEq,
    /// `!=`
    BangEq,
    /// `<`
    Lt,
    /// `<=`
    Le,
    /// `>`
    Gt,
    /// `>=`
    Ge,
    /// `<=>`
    Cmp,
    /// `:==:`
    DataEq,
    /// `:!=:`
    DataNe,
    /// `:<:`
    DataLt,
    /// `:<=:`
    DataLe,
    /// `:>:`
    DataGt,
    /// `:>=:`
    DataGe,
    /// `:<=>:`
    DataCmp,
    /// `&&`
    AmpAmp,
    /// `||`
    PipePipe,
    /// Deferred operator/punctuation token (for clear "not supported yet"
    /// diagnostics).
    Deferred(&'static str),
}

impl PartialEq for TokenKind {
    fn eq(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Ident(a), Self::Ident(b)) => a == b,
            (Self::IdentForm(a), Self::IdentForm(b)) => a == b,
            (Self::String(a), Self::String(b)) => a == b,
            (Self::Symbol(a), Self::Symbol(b)) => a == b,
            (
                Self::Int {
                    value: v1,
                    signed: s1,
                },
                Self::Int {
                    value: v2,
                    signed: s2,
                },
            ) => v1 == v2 && s1 == s2,
            (
                Self::Float {
                    value: v1,
                    signed: s1,
                },
                Self::Float {
                    value: v2,
                    signed: s2,
                },
            ) => v1.to_bits() == v2.to_bits() && s1 == s2,
            (Self::Blob(a), Self::Blob(b)) => a == b,
            (
                Self::Hash {
                    tag: t1,
                    payload: p1,
                },
                Self::Hash {
                    tag: t2,
                    payload: p2,
                },
            ) => t1 == t2 && p1 == p2,
            (
                Self::Quant {
                    unit: u1,
                    value: v1,
                },
                Self::Quant {
                    unit: u2,
                    value: v2,
                },
            ) => u1 == u2 && v1.data_equals(v2),
            (Self::PickleHead(a), Self::PickleHead(b)) => a == b,
            (Self::Deferred(a), Self::Deferred(b)) => a == b,
            _ => std::mem::discriminant(self) == std::mem::discriminant(other),
        }
    }
}

/// A single lexed token with its byte offsets, code-point [`Span`], and
/// whether a line break occurred between the previous token and this one.
#[derive(Clone, Debug)]
pub(crate) struct Token {
    pub(crate) kind: TokenKind,
    pub(crate) byte_start: usize,
    pub(crate) byte_end: usize,
    pub(crate) span: Span,
    pub(crate) had_newline_before: bool,
}

impl Token {
    /// Returns the raw source text of this token.
    pub(crate) fn raw<'a>(&self, src: &'a str) -> &'a str {
        &src[self.byte_start..self.byte_end]
    }
}

/// Returns `true` if `source` appears to have an unclosed delimiter (`(`, `[`,
/// `{`), an unclosed multi-line string (`"""`), or an unclosed `/*` block
/// comment — used by interactive sessions to prompt for continuation lines.
pub fn is_incomplete_input(source: &str) -> bool {
    let bytes = source.as_bytes();
    let mut i = 0usize;
    let mut parens = 0usize;
    let mut brackets = 0usize;
    let mut braces = 0usize;

    while i < bytes.len() {
        let b = bytes[i];
        // Line comment `// ...`
        if b == b'/' && bytes.get(i + 1) == Some(&b'/') {
            i += 2;
            while i < bytes.len() && bytes[i] != b'\n' && bytes[i] != b'\r' {
                i += 1;
            }
            continue;
        }
        // Block comment `/* ... */`
        if b == b'/' && bytes.get(i + 1) == Some(&b'*') {
            i += 2;
            let mut closed = false;
            while i + 1 < bytes.len() {
                if bytes[i] == b'*' && bytes[i + 1] == b'/' {
                    i += 2;
                    closed = true;
                    break;
                }
                i += 1;
            }
            if !closed {
                return true;
            }
            continue;
        }
        // Multi-line string `"""` (or more quotes)
        if b == b'"' && bytes.get(i + 1) == Some(&b'"') && bytes.get(i + 2) == Some(&b'"') {
            let mut q = 0usize;
            while i + q < bytes.len() && bytes[i + q] == b'"' {
                q += 1;
            }
            i += q;
            while i < bytes.len() && bytes[i] != b'\n' && bytes[i] != b'\r' {
                i += 1;
            }
            let mut closed = false;
            while i < bytes.len() {
                if bytes[i] == b'"' {
                    let mut run = 0usize;
                    while i + run < bytes.len() && bytes[i + run] == b'"' {
                        run += 1;
                    }
                    if run == q {
                        i += run;
                        closed = true;
                        break;
                    }
                    i += run;
                } else {
                    i += 1;
                }
            }
            if !closed {
                return true;
            }
            continue;
        }
        // Single-line string `"..."`
        if b == b'"' {
            i += 1;
            while i < bytes.len() {
                match bytes[i] {
                    b'\\' => i = (i + 2).min(bytes.len()),
                    b'"' => {
                        i += 1;
                        break;
                    }
                    b'\n' | b'\r' => break,
                    _ => i += 1,
                }
            }
            continue;
        }
        match b {
            b'(' => parens += 1,
            b')' => parens = parens.saturating_sub(1),
            b'[' => brackets += 1,
            b']' => brackets = brackets.saturating_sub(1),
            b'{' => braces += 1,
            b'}' => braces = braces.saturating_sub(1),
            _ => {}
        }
        i += 1;
    }

    parens > 0 || brackets > 0 || braces > 0
}

/// Tokenizes `source` into a complete `Vec<Token>` ending with `TokenKind::Eof`.
pub(crate) fn tokenize(source: &str, path: Option<&str>) -> Result<Vec<Token>, SyntaxError> {
    let mut lexer = FlanLexer::new(source, path);
    let mut tokens = Vec::new();
    loop {
        let tok = lexer.next_token()?;
        let is_eof = matches!(tok.kind, TokenKind::Eof);
        tokens.push(tok);
        if is_eof {
            break;
        }
    }
    Ok(tokens)
}

struct FlanLexer<'a> {
    src: &'a str,
    bytes: &'a [u8],
    pos: usize,
    cp_pos: usize,
    path: Option<&'a str>,
    prev_ended_operand: bool,
}

impl<'a> FlanLexer<'a> {
    fn new(src: &'a str, path: Option<&'a str>) -> Self {
        Self {
            src,
            bytes: src.as_bytes(),
            pos: 0,
            cp_pos: 0,
            path,
            prev_ended_operand: false,
        }
    }

    #[cold]
    fn loc_at(&self, byte_offset: usize) -> SyntaxLocation {
        SyntaxLocation::from_offset(self.src, self.path, byte_offset)
    }

    #[cold]
    fn err(&self, byte_offset: usize, msg: impl Into<String>) -> SyntaxError {
        SyntaxError::new(msg, self.loc_at(byte_offset))
    }

    #[cold]
    fn limit_err(&self, byte_offset: usize, msg: impl Into<String>) -> SyntaxError {
        SyntaxError::past_limit(msg, self.loc_at(byte_offset))
    }

    fn peek_byte(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn peek_byte_at(&self, delta: usize) -> Option<u8> {
        self.bytes.get(self.pos + delta).copied()
    }

    fn peek_char(&self) -> Option<char> {
        self.src[self.pos..].chars().next()
    }

    fn bump_char(&mut self) -> Option<char> {
        let ch = self.peek_char()?;
        self.pos += ch.len_utf8();
        self.cp_pos += 1;
        Some(ch)
    }

    fn bump_ascii(&mut self, count: usize) {
        self.pos += count;
        self.cp_pos += count;
    }

    fn consume_line_break(&mut self) -> bool {
        match self.peek_byte() {
            Some(b'\n') => {
                self.bump_ascii(1);
                true
            }
            Some(b'\r') => {
                if self.peek_byte_at(1) == Some(b'\n') {
                    self.bump_ascii(2);
                } else {
                    self.bump_ascii(1);
                }
                true
            }
            _ => false,
        }
    }

    fn skip_ws_and_comments(&mut self) -> Result<bool, SyntaxError> {
        let mut saw_newline = false;
        loop {
            match self.peek_byte() {
                Some(b' ' | b'\t') => self.bump_ascii(1),
                Some(b'\n' | b'\r') => {
                    self.consume_line_break();
                    saw_newline = true;
                }
                Some(b'/') if self.peek_byte_at(1) == Some(b'/') => {
                    self.bump_ascii(2);
                    while let Some(b) = self.peek_byte() {
                        if b == b'\n' || b == b'\r' {
                            break;
                        }
                        self.bump_char();
                    }
                }
                Some(b'/') if self.peek_byte_at(1) == Some(b'*') => {
                    let start_pos = self.pos;
                    self.bump_ascii(2);
                    let mut closed = false;
                    while let Some(ch) = self.peek_char() {
                        if ch == '*' && self.peek_byte_at(1) == Some(b'/') {
                            self.bump_ascii(2);
                            closed = true;
                            break;
                        }
                        // Note: per StatementTokenizer.js, a line break inside
                        // a block comment is skipped with the comment and does
                        // NOT terminate a statement.
                        self.bump_char();
                    }
                    if !closed {
                        return Err(self.err(start_pos, "Unterminated block comment."));
                    }
                }
                _ => break,
            }
        }
        Ok(saw_newline)
    }

    fn make_tok(
        &mut self,
        kind: TokenKind,
        start_byte: usize,
        start_cp: usize,
        had_newline_before: bool,
    ) -> Token {
        self.prev_ended_operand = token_ends_operand(&kind);
        let len_cp = self.cp_pos.saturating_sub(start_cp);
        let span = Span {
            path: self.path.map(str::to_string),
            start: Some(start_cp),
            length: Some(len_cp),
        };
        Token {
            kind,
            byte_start: start_byte,
            byte_end: self.pos,
            span,
            had_newline_before,
        }
    }

    fn next_token(&mut self) -> Result<Token, SyntaxError> {
        if self.pos == 0 && self.src.starts_with('\u{feff}') {
            return Err(self.err(0, "Unexpected character: `\\u{feff}`."));
        }
        let had_nl = self.skip_ws_and_comments()?;
        let start_byte = self.pos;
        let start_cp = self.cp_pos;

        let Some(b) = self.peek_byte() else {
            return Ok(self.make_tok(TokenKind::Eof, start_byte, start_cp, had_nl));
        };

        // Check `---` doc comment opening (deferred).
        if b == b'-' && self.peek_byte_at(1) == Some(b'-') && self.peek_byte_at(2) == Some(b'-') {
            return Err(self.err(start_byte, "Doc comments are not supported yet."));
        }

        // Check signed number literal when previous token did NOT end an
        // operand (per StatementTokenizer.js).
        if (b == b'+' || b == b'-')
            && !self.prev_ended_operand
            && let Some(next) = self.peek_byte_at(1)
        {
            if next.is_ascii_digit() {
                let kind = self.lex_number(start_byte)?;
                return Ok(self.make_tok(kind, start_byte, start_cp, had_nl));
            }
            if self.src[self.pos + 1..].starts_with("infinity")
                && !is_ident_continue_byte(self.peek_byte_at(9))
            {
                let neg = b == b'-';
                self.bump_ascii(9);
                let value = if neg {
                    f64::NEG_INFINITY
                } else {
                    f64::INFINITY
                };
                return Ok(self.make_tok(
                    TokenKind::Float {
                        value,
                        signed: true,
                    },
                    start_byte,
                    start_cp,
                    had_nl,
                ));
            }
            if self.src[self.pos + 1..].starts_with("nan")
                && !is_ident_continue_byte(self.peek_byte_at(4))
            {
                self.bump_ascii(4);
                return Ok(self.make_tok(
                    TokenKind::Float {
                        value: f64::NAN,
                        signed: true,
                    },
                    start_byte,
                    start_cp,
                    had_nl,
                ));
            }
        }

        // Numbers starting with ASCII digit.
        if b.is_ascii_digit() {
            let kind = self.lex_number(start_byte)?;
            return Ok(self.make_tok(kind, start_byte, start_cp, had_nl));
        }

        // Strings (single-line or multi-line).
        if b == b'"' {
            let s = self.lex_string()?;
            return Ok(self.make_tok(TokenKind::String(s), start_byte, start_cp, had_nl));
        }

        // Templates (deferred).
        if b == b'`' {
            self.bump_ascii(1);
            return Ok(self.make_tok(TokenKind::Deferred("`"), start_byte, start_cp, had_nl));
        }

        // Symbols (`@foo` or `@"..."`).
        if b == b'@' {
            let sym = self.lex_symbol(start_byte)?;
            return Ok(self.make_tok(TokenKind::Symbol(sym), start_byte, start_cp, had_nl));
        }

        // `#` forms: `#0x[...]`, `#b64[...]`, `#base64[...]`, `#quant[...]`,
        // `#ident("...")`, `#.` (message), `#tag`, `#(...)`.
        if b == b'#' {
            let kind = self.lex_hash_form(start_byte)?;
            return Ok(self.make_tok(kind, start_byte, start_cp, had_nl));
        }

        // Identifiers and keywords.
        if b.is_ascii_alphabetic() || b == b'_' {
            let word = self.lex_ident_word();
            let kind = match word.as_str() {
                "infinity" => TokenKind::Float {
                    value: f64::INFINITY,
                    signed: false,
                },
                "nan" => TokenKind::Float {
                    value: f64::NAN,
                    signed: false,
                },
                _ => TokenKind::Ident(word),
            };
            return Ok(self.make_tok(kind, start_byte, start_cp, had_nl));
        }

        // Punctuation and operators (longest match first, matching
        // `StatementTokenizer.PUNCTUATION_SET`).
        let rest = &self.src[self.pos..];
        let (kind, len) = if rest.starts_with(":<=>:") {
            (TokenKind::DataCmp, 5)
        } else if rest.starts_with(":==:") {
            (TokenKind::DataEq, 4)
        } else if rest.starts_with(":!=:") {
            (TokenKind::DataNe, 4)
        } else if rest.starts_with(":<=:") {
            (TokenKind::DataLe, 4)
        } else if rest.starts_with(":>=:") {
            (TokenKind::DataGe, 4)
        } else if rest.starts_with(":<:") {
            (TokenKind::DataLt, 3)
        } else if rest.starts_with(":>:") {
            (TokenKind::DataGt, 3)
        } else if rest.starts_with("<=>") {
            (TokenKind::Cmp, 3)
        } else if rest.starts_with("**=") {
            (TokenKind::StarStarEq, 3)
        } else if rest.starts_with("<<=") {
            (TokenKind::Deferred("<<="), 3)
        } else if rest.starts_with(">>=") {
            (TokenKind::Deferred(">>="), 3)
        } else if rest.starts_with("...") {
            (TokenKind::Deferred("..."), 3)
        } else if rest.starts_with("..!") {
            (TokenKind::Deferred("..!"), 3)
        } else if rest.starts_with("..") {
            (TokenKind::Deferred(".."), 2)
        } else if rest.starts_with("::") {
            (TokenKind::ColonColon, 2)
        } else if rest.starts_with("??") {
            (TokenKind::QuestionQuestion, 2)
        } else if rest.starts_with("=>") {
            (TokenKind::FatArrow, 2)
        } else if rest.starts_with("==") {
            (TokenKind::EqEq, 2)
        } else if rest.starts_with("!=") {
            (TokenKind::BangEq, 2)
        } else if rest.starts_with("<=") {
            (TokenKind::Le, 2)
        } else if rest.starts_with(">=") {
            (TokenKind::Ge, 2)
        } else if rest.starts_with("<<") {
            (TokenKind::Deferred("<<"), 2)
        } else if rest.starts_with(">>") {
            (TokenKind::Deferred(">>"), 2)
        } else if rest.starts_with("&&") {
            (TokenKind::AmpAmp, 2)
        } else if rest.starts_with("||") {
            (TokenKind::PipePipe, 2)
        } else if rest.starts_with("**") {
            (TokenKind::StarStar, 2)
        } else if rest.starts_with("+=") {
            (TokenKind::PlusEq, 2)
        } else if rest.starts_with("-=") {
            (TokenKind::MinusEq, 2)
        } else if rest.starts_with("*=") {
            (TokenKind::StarEq, 2)
        } else if rest.starts_with("/=") {
            (TokenKind::SlashEq, 2)
        } else if rest.starts_with("%=") {
            (TokenKind::PercentEq, 2)
        } else if rest.starts_with("&=") {
            (TokenKind::Deferred("&="), 2)
        } else if rest.starts_with("^=") {
            (TokenKind::Deferred("^="), 2)
        } else if rest.starts_with("|=") {
            (TokenKind::Deferred("|="), 2)
        } else {
            match b {
                b'(' => (TokenKind::LParen, 1),
                b')' => (TokenKind::RParen, 1),
                b'[' => (TokenKind::LBracket, 1),
                b']' => (TokenKind::RBracket, 1),
                b'{' => (TokenKind::LBrace, 1),
                b'}' => (TokenKind::RBrace, 1),
                b',' => (TokenKind::Comma, 1),
                b';' => (TokenKind::Semicolon, 1),
                b'.' => (TokenKind::Dot, 1),
                b':' => (TokenKind::Colon, 1),
                b'?' => (TokenKind::Question, 1),
                b'=' => (TokenKind::Eq, 1),
                b'+' => (TokenKind::Plus, 1),
                b'-' => (TokenKind::Minus, 1),
                b'*' => (TokenKind::Star, 1),
                b'/' => (TokenKind::Slash, 1),
                b'%' => (TokenKind::Percent, 1),
                b'!' => (TokenKind::Bang, 1),
                b'<' => (TokenKind::Lt, 1),
                b'>' => (TokenKind::Gt, 1),
                b'&' => (TokenKind::Deferred("&"), 1),
                b'^' => (TokenKind::Deferred("^"), 1),
                b'|' => (TokenKind::Deferred("|"), 1),
                b'~' => (TokenKind::Deferred("~"), 1),
                _ => {
                    let ch = self.peek_char().unwrap_or('?');
                    return Err(self.err(
                        start_byte,
                        format!("Unexpected character: `{}`.", format_char_for_error(ch)),
                    ));
                }
            }
        };

        self.bump_ascii(len);
        Ok(self.make_tok(kind, start_byte, start_cp, had_nl))
    }

    fn lex_ident_word(&mut self) -> String {
        let start = self.pos;
        while let Some(b) = self.peek_byte() {
            if b.is_ascii_alphanumeric() || b == b'_' {
                self.bump_ascii(1);
            } else {
                break;
            }
        }
        self.src[start..self.pos].to_string()
    }

    fn lex_symbol(&mut self, start_byte: usize) -> Result<Wtf8String, SyntaxError> {
        self.bump_ascii(1); // '@'
        let sym = if self.peek_byte() == Some(b'"') {
            self.lex_string()?
        } else {
            let text_start = self.pos;
            while let Some(b) = self.peek_byte() {
                if b.is_ascii_alphanumeric() || b == b'_' || b == b'.' || b == b'@' {
                    self.bump_ascii(1);
                } else {
                    break;
                }
            }
            let text = &self.src[text_start..self.pos];
            if text.is_empty() || !is_unquoted_tag(text) {
                return Err(self.err(start_byte, format!("Invalid symbol: `@{text}`.")));
            }
            Wtf8String::from(text)
        };
        if sym.code_point_len() > MAX_SYMBOL_LENGTH {
            return Err(self.err(
                start_byte,
                format!("`symbol` too long: more than {MAX_SYMBOL_LENGTH} code points."),
            ));
        }
        Ok(sym)
    }

    fn lex_hash_form(&mut self, start_byte: usize) -> Result<TokenKind, SyntaxError> {
        self.bump_ascii(1); // '#'
        match self.peek_byte() {
            Some(b'.') => {
                self.bump_ascii(1);
                Ok(TokenKind::HashDot)
            }
            Some(b'(') => Ok(TokenKind::PickleHead(None)),
            Some(b'"') => {
                let tag = self.lex_string()?;
                if tag.code_point_len() > MAX_SYMBOL_LENGTH {
                    return Err(self.err(
                        start_byte,
                        format!("`symbol` too long: more than {MAX_SYMBOL_LENGTH} code points."),
                    ));
                }
                Ok(TokenKind::PickleHead(Some(tag)))
            }
            Some(b) if b.is_ascii_alphanumeric() || b == b'_' => {
                let rest = &self.src[self.pos..];
                if rest.starts_with("0x[") {
                    self.bump_ascii(3);
                    return self.lex_bracket_bytes(true, start_byte);
                }
                if rest.starts_with("b64[") {
                    self.bump_ascii(4);
                    return self.lex_bracket_bytes(false, start_byte);
                }
                if rest.starts_with("base64[") {
                    self.bump_ascii(7);
                    return self.lex_bracket_bytes(false, start_byte);
                }
                if rest.starts_with("quant[") {
                    self.bump_ascii(6);
                    return self.lex_quant(start_byte);
                }
                if rest.starts_with("ident(") {
                    self.bump_ascii(6);
                    self.skip_ws_and_comments()?;
                    if self.peek_byte() != Some(b'"') {
                        return Err(self.err(self.pos, "Expected a string literal."));
                    }
                    let name = self.lex_string()?;
                    self.skip_ws_and_comments()?;
                    if self.peek_byte() != Some(b')') {
                        return Err(self.err(self.pos, "Expected `)`."));
                    }
                    self.bump_ascii(1);
                    return Ok(TokenKind::IdentForm(name));
                }
                // Static pickle tag `#Tag@1` or `#com.example.Tag`.
                let tag_start = self.pos;
                while let Some(ch) = self.peek_byte() {
                    if ch.is_ascii_alphanumeric() || ch == b'_' || ch == b'.' || ch == b'@' {
                        self.bump_ascii(1);
                    } else {
                        break;
                    }
                }
                let text = &self.src[tag_start..self.pos];
                if !is_unquoted_pickle_tag(text) {
                    return Err(self.err(tag_start, format!("Invalid tag: `{text}`.")));
                }
                Ok(TokenKind::PickleHead(Some(Wtf8String::from(text))))
            }
            _ => Err(self.err(start_byte, "Expected a tag after `#`.")),
        }
    }

    fn lex_bracket_bytes(
        &mut self,
        is_hex: bool,
        start_byte: usize,
    ) -> Result<TokenKind, SyntaxError> {
        self.skip_ws_and_comments()?;
        let saved_pos = self.pos;
        let saved_cp = self.cp_pos;

        let tag = match self.try_lex_tag_colon()? {
            Some(t) => Some(t),
            None => {
                self.pos = saved_pos;
                self.cp_pos = saved_cp;
                None
            }
        };

        let mut digits = String::new();
        let digits_pos = self.pos;
        loop {
            self.skip_ws_and_comments()?;
            match self.peek_byte() {
                Some(b']') => {
                    self.bump_ascii(1);
                    break;
                }
                Some(b) => {
                    let ch_pos = self.pos;
                    let ch = self.bump_char().unwrap();
                    if b.is_ascii() {
                        digits.push(ch);
                    } else {
                        return Err(self.err(
                            ch_pos,
                            format!("Unexpected character: `{}`.", format_char_for_error(ch)),
                        ));
                    }
                }
                None => {
                    return Err(self.err(start_byte, "Expected `]`."));
                }
            }
        }

        let payload = if is_hex {
            decode_hex(&digits).map_err(|e| self.err(digits_pos, e.to_string()))?
        } else {
            for ch in digits.chars() {
                if ch == '+' || ch == '/' {
                    return Err(self.err(
                        digits_pos,
                        format!(
                            "Invalid base64 payload: `{ch}` is a standard base64 character; base64url uses `-` and `_`."
                        ),
                    ));
                }
                if ch == '=' {
                    return Err(self.err(
                        digits_pos,
                        "Invalid base64 payload: Padding is not allowed.",
                    ));
                }
            }
            decode_base64url(&digits)
                .map_err(|e| self.err(digits_pos, format!("Invalid base64 payload: {e}")))?
        };

        match tag {
            Some(tag) => Ok(TokenKind::Hash { tag, payload }),
            None => Ok(TokenKind::Blob(payload)),
        }
    }

    fn try_lex_tag_colon(&mut self) -> Result<Option<Wtf8String>, SyntaxError> {
        let tag_pos = self.pos;
        let tag = if self.peek_byte() == Some(b'"') {
            self.lex_string()?
        } else {
            let start = self.pos;
            while let Some(b) = self.peek_byte() {
                if b.is_ascii_alphanumeric() || b == b'_' || b == b'.' || b == b'@' {
                    self.bump_ascii(1);
                } else {
                    break;
                }
            }
            let text = &self.src[start..self.pos];
            if text.is_empty() {
                return Ok(None);
            }
            Wtf8String::from(text)
        };
        self.skip_ws_and_comments()?;
        if self.peek_byte() != Some(b':') {
            return Ok(None);
        }
        self.bump_ascii(1);
        if tag.code_point_len() > MAX_SYMBOL_LENGTH {
            return Err(self.err(
                tag_pos,
                format!("`symbol` too long: more than {MAX_SYMBOL_LENGTH} code points."),
            ));
        }
        Ok(Some(tag))
    }

    fn lex_quant(&mut self, start_byte: usize) -> Result<TokenKind, SyntaxError> {
        self.skip_ws_and_comments()?;
        let unit = self
            .try_lex_tag_colon()?
            .ok_or_else(|| self.err(self.pos, "Expected a quant unit."))?;
        self.skip_ws_and_comments()?;
        let num_pos = self.pos;
        let value = match self.peek_byte() {
            Some(b'+' | b'-') => {
                if self.src[self.pos + 1..].starts_with("infinity")
                    && !is_ident_continue_byte(self.peek_byte_at(9))
                {
                    let neg = self.peek_byte() == Some(b'-');
                    self.bump_ascii(9);
                    QuantNumber::Float(if neg {
                        f64::NEG_INFINITY
                    } else {
                        f64::INFINITY
                    })
                } else if self.src[self.pos + 1..].starts_with("nan")
                    && !is_ident_continue_byte(self.peek_byte_at(4))
                {
                    self.bump_ascii(4);
                    QuantNumber::Float(f64::NAN)
                } else {
                    match self.lex_number(num_pos)? {
                        TokenKind::Int { value, .. } => {
                            QuantNumber::checked_int(value).expect("lexed int within MAX_INT_BITS")
                        }
                        TokenKind::Float { value, .. } => QuantNumber::Float(value),
                        _ => unreachable!(),
                    }
                }
            }
            Some(b) if b.is_ascii_digit() => match self.lex_number(num_pos)? {
                TokenKind::Int { value, .. } => {
                    QuantNumber::checked_int(value).expect("lexed int within MAX_INT_BITS")
                }
                TokenKind::Float { value, .. } => QuantNumber::Float(value),
                _ => unreachable!(),
            },
            Some(_)
                if self.src[self.pos..].starts_with("infinity")
                    && !is_ident_continue_byte(self.peek_byte_at(8)) =>
            {
                self.bump_ascii(8);
                QuantNumber::Float(f64::INFINITY)
            }
            Some(_)
                if self.src[self.pos..].starts_with("nan")
                    && !is_ident_continue_byte(self.peek_byte_at(3)) =>
            {
                self.bump_ascii(3);
                QuantNumber::Float(f64::NAN)
            }
            _ => {
                return Err(self.err(num_pos, "Expected a number."));
            }
        };
        self.skip_ws_and_comments()?;
        if self.peek_byte() != Some(b']') {
            return Err(self.err(start_byte, "Expected `]`."));
        }
        self.bump_ascii(1);
        Ok(TokenKind::Quant { unit, value })
    }

    fn lex_number(&mut self, start_byte: usize) -> Result<TokenKind, SyntaxError> {
        let mut signed = false;
        let mut neg = false;
        if let Some(b @ (b'+' | b'-')) = self.peek_byte() {
            signed = true;
            neg = b == b'-';
            self.bump_ascii(1);
        }

        // Hex (`0x...`) or binary (`0b...`) integer literal.
        if self.peek_byte() == Some(b'0') && matches!(self.peek_byte_at(1), Some(b'x' | b'b')) {
            let is_hex = self.peek_byte_at(1) == Some(b'x');
            self.bump_ascii(2);
            let digits = self.read_radix_digits(is_hex, start_byte)?;
            let radix = if is_hex { 16 } else { 2 };
            let bits_per_digit = if is_hex { 4u64 } else { 1u64 };
            let sig = digits.trim_start_matches('0');
            if (sig.len() as u64).saturating_mul(bits_per_digit) > MAX_INT_BITS + bits_per_digit {
                return Err(self.limit_err(
                    start_byte,
                    format!("`int` too large: more than {MAX_INT_BITS} bits."),
                ));
            }
            let mag = BigInt::parse_bytes(digits.as_bytes(), radix).ok_or_else(|| {
                self.err(
                    start_byte,
                    format!("Invalid number: `{}`.", &self.src[start_byte..self.pos]),
                )
            })?;
            if mag.bits() > MAX_INT_BITS {
                return Err(self.limit_err(
                    start_byte,
                    format!("`int` too large: more than {MAX_INT_BITS} bits."),
                ));
            }
            let val = if neg {
                BigInt::from_biguint(Sign::Minus, mag.into_parts().1)
            } else {
                mag
            };
            return Ok(TokenKind::Int { value: val, signed });
        }

        // Decimal integer or float.
        let int_digits = self.read_decimal_digits(start_byte)?;
        let mut is_float = false;
        let mut frac_digits = String::new();
        let mut exp_part = String::new();

        // Fractional part: `.` followed by digit (not `..` slice or `.method`).
        if self.peek_byte() == Some(b'.')
            && self.peek_byte_at(1).is_some_and(|d| d.is_ascii_digit())
        {
            is_float = true;
            self.bump_ascii(1);
            frac_digits = self.read_decimal_digits(start_byte)?;
        }

        if matches!(self.peek_byte(), Some(b'e' | b'E')) {
            is_float = true;
            self.bump_ascii(1);
            exp_part.push('e');
            if let Some(s @ (b'+' | b'-')) = self.peek_byte() {
                exp_part.push(s as char);
                self.bump_ascii(1);
            }
            let ed = self.read_decimal_digits(start_byte)?;
            exp_part.push_str(&ed);
        }

        if is_ident_continue_byte(self.peek_byte()) {
            while is_ident_continue_byte(self.peek_byte()) {
                self.bump_ascii(1);
            }
            return Err(self.err(
                start_byte,
                format!("Invalid number: `{}`.", &self.src[start_byte..self.pos]),
            ));
        }

        if !is_float {
            let sig = int_digits.trim_start_matches('0');
            if sig.len() > 157_827 {
                return Err(self.limit_err(
                    start_byte,
                    format!("`int` too large: more than {MAX_INT_BITS} bits."),
                ));
            }
            let mag = BigInt::parse_bytes(int_digits.as_bytes(), 10).ok_or_else(|| {
                self.err(
                    start_byte,
                    format!("Invalid number: `{}`.", &self.src[start_byte..self.pos]),
                )
            })?;
            if mag.bits() > MAX_INT_BITS {
                return Err(self.limit_err(
                    start_byte,
                    format!("`int` too large: more than {MAX_INT_BITS} bits."),
                ));
            }
            let val = if neg {
                BigInt::from_biguint(Sign::Minus, mag.into_parts().1)
            } else {
                mag
            };
            return Ok(TokenKind::Int { value: val, signed });
        }

        let mut text = String::new();
        if neg {
            text.push('-');
        }
        text.push_str(&int_digits);
        if !frac_digits.is_empty() {
            text.push('.');
            text.push_str(&frac_digits);
        }
        text.push_str(&exp_part);

        let raw = &self.src[start_byte..self.pos];
        let value: f64 = text
            .parse()
            .map_err(|_| self.err(start_byte, format!("Invalid number: `{raw}`.")))?;
        if value.is_infinite() {
            return Err(self.err(start_byte, format!("Number out of range: `{raw}`.")));
        }
        let all_zero =
            int_digits.bytes().all(|b| b == b'0') && frac_digits.bytes().all(|b| b == b'0');
        if !all_zero && value == 0.0 {
            return Err(self.err(start_byte, format!("Number out of range: `{raw}`.")));
        }

        Ok(TokenKind::Float { value, signed })
    }

    fn read_radix_digits(
        &mut self,
        is_hex: bool,
        start_byte: usize,
    ) -> Result<String, SyntaxError> {
        let mut digits = String::new();
        let mut last_underscore = false;
        while let Some(b) = self.peek_byte() {
            if b == b'_' {
                if digits.is_empty() || last_underscore {
                    return Err(self.err(
                        start_byte,
                        format!("Invalid number: `{}`.", &self.src[start_byte..self.pos]),
                    ));
                }
                last_underscore = true;
                self.bump_ascii(1);
            } else if (is_hex && b.is_ascii_hexdigit()) || (!is_hex && matches!(b, b'0' | b'1')) {
                last_underscore = false;
                digits.push(b as char);
                self.bump_ascii(1);
            } else {
                break;
            }
        }
        if digits.is_empty() || last_underscore || is_ident_continue_byte(self.peek_byte()) {
            while is_ident_continue_byte(self.peek_byte()) {
                self.bump_ascii(1);
            }
            return Err(self.err(
                start_byte,
                format!("Invalid number: `{}`.", &self.src[start_byte..self.pos]),
            ));
        }
        Ok(digits)
    }

    fn read_decimal_digits(&mut self, start_byte: usize) -> Result<String, SyntaxError> {
        let mut digits = String::new();
        let mut last_underscore = false;
        while let Some(b) = self.peek_byte() {
            if b == b'_' {
                if digits.is_empty() || last_underscore {
                    return Err(self.err(
                        start_byte,
                        format!("Invalid number: `{}`.", &self.src[start_byte..self.pos]),
                    ));
                }
                last_underscore = true;
                self.bump_ascii(1);
            } else if b.is_ascii_digit() {
                last_underscore = false;
                digits.push(b as char);
                self.bump_ascii(1);
            } else {
                break;
            }
        }
        if digits.is_empty() || last_underscore {
            return Err(self.err(
                start_byte,
                format!("Invalid number: `{}`.", &self.src[start_byte..self.pos]),
            ));
        }
        Ok(digits)
    }

    fn lex_string(&mut self) -> Result<Wtf8String, SyntaxError> {
        let mut quotes = 0usize;
        while self.peek_byte_at(quotes) == Some(b'"') {
            quotes += 1;
        }
        if quotes >= 3 {
            return self.lex_multiline_string(quotes);
        }
        // Single-line string `"..."`.
        self.bump_ascii(1);
        let mut buf = Wtf8Buf::new();
        loop {
            match self.peek_char() {
                None | Some('\n' | '\r') => {
                    return Err(self.err(self.pos, "Unterminated string."));
                }
                Some('"') => {
                    self.bump_ascii(1);
                    return Ok(buf.into_string());
                }
                Some('\\') => {
                    self.lex_escape(&mut buf)?;
                }
                Some(ch) if ((ch as u32) < 0x20 && ch != '\t') || ch == '\x7f' => {
                    return Err(self.err(
                        self.pos,
                        format!(
                            "Control character `\\u{{{:x}}}` in a string must be escaped.",
                            ch as u32
                        ),
                    ));
                }
                Some(ch) => {
                    self.bump_char();
                    buf.push_char(ch);
                }
            }
        }
    }

    fn lex_multiline_string(&mut self, quotes: usize) -> Result<Wtf8String, SyntaxError> {
        self.bump_ascii(quotes);
        if !self.consume_line_break() {
            return if self.pos >= self.bytes.len() {
                Err(self.err(self.pos, "Unterminated string."))
            } else {
                Err(self.err(
                    self.pos,
                    "Expected a line break after the opening quotes of a multi-line string.",
                ))
            };
        }

        // Scan ahead to find closing indentation.
        let content_start = self.pos;
        let content_cp = self.cp_pos;
        let closing_indent = self.scan_multiline_indent(quotes);
        self.pos = content_start;
        self.cp_pos = content_cp;

        let mut buf = Wtf8Buf::new();
        let mut has_lines = false;
        let mut owes_newline = false;

        loop {
            let line_pos = self.pos;
            let indent_start = self.pos;
            while matches!(self.peek_byte(), Some(b' ' | b'\t')) {
                self.bump_ascii(1);
            }
            let leading = &self.src[indent_start..self.pos];
            let lead_pos = self.pos;
            let has_dash = self.peek_byte() == Some(b'-') && self.peek_byte_at(1) == Some(b'"');
            let quote_pos = lead_pos + usize::from(has_dash);
            let mut run = 0usize;
            while self.bytes.get(quote_pos + run) == Some(&b'"') {
                run += 1;
            }

            if run >= 3 {
                if run == quotes {
                    let advance = (quote_pos + run) - self.pos;
                    self.bump_ascii(advance);
                    if has_dash {
                        if !has_lines {
                            return Err(self.err(
                                lead_pos,
                                "Cannot use `-` to end a multi-line string with no lines.",
                            ));
                        }
                        if !owes_newline {
                            return Err(self.err(
                                lead_pos,
                                "Cannot use `-` to end a multi-line string whose last line ends with `\\`.",
                            ));
                        }
                        owes_newline = false;
                    }
                    if owes_newline {
                        buf.push_char('\n');
                    }
                    return Ok(buf.into_string());
                }
                let begins = if has_dash {
                    format!("`-` and {run} quotes")
                } else {
                    format!("{run} quotes")
                };
                return Err(self.err(
                    lead_pos,
                    format!(
                        "Cannot begin a line of a multi-line string with {begins}; the string opens with {quotes}."
                    ),
                ));
            }

            if owes_newline {
                buf.push_char('\n');
            }
            has_lines = true;

            // Blank line (empty or whitespace-only) contributes empty line
            // unless whitespace exceeds closing indentation.
            if matches!(self.peek_byte(), Some(b'\n' | b'\r')) {
                if let Some(indent) = closing_indent
                    && let Some(extra) = leading.strip_prefix(indent)
                {
                    buf.push_str(extra);
                }
                self.consume_line_break();
                owes_newline = true;
                continue;
            }

            if self.pos >= self.bytes.len() {
                return Err(self.err(self.pos, "Unterminated string."));
            }

            if let Some(indent) = closing_indent {
                if let Some(extra) = leading.strip_prefix(indent) {
                    buf.push_str(extra);
                } else {
                    return Err(self.err(
                        line_pos,
                        "A line of a multi-line string must match the indentation of its closing quotes.",
                    ));
                }
            } else {
                buf.push_str(leading);
            }

            owes_newline = self.lex_multiline_line_rest(&mut buf)?;
        }
    }

    fn scan_multiline_indent(&mut self, quotes: usize) -> Option<&'a str> {
        loop {
            let indent_start = self.pos;
            while matches!(self.peek_byte(), Some(b' ' | b'\t')) {
                self.pos += 1;
            }
            let indent = &self.src[indent_start..self.pos];
            let has_dash = self.peek_byte() == Some(b'-') && self.peek_byte_at(1) == Some(b'"');
            let q_pos = self.pos + usize::from(has_dash);
            let mut run = 0usize;
            while self.bytes.get(q_pos + run) == Some(&b'"') {
                run += 1;
            }
            if run == quotes {
                return Some(indent);
            }
            while self.pos < self.bytes.len()
                && self.bytes[self.pos] != b'\n'
                && self.bytes[self.pos] != b'\r'
            {
                self.pos += 1;
            }
            if !self.consume_line_break() {
                return None;
            }
        }
    }

    fn lex_multiline_line_rest(&mut self, buf: &mut Wtf8Buf) -> Result<bool, SyntaxError> {
        loop {
            match self.peek_char() {
                None => return Err(self.err(self.pos, "Unterminated string.")),
                Some('\n' | '\r') => {
                    self.consume_line_break();
                    return Ok(true);
                }
                Some('\\') => {
                    if matches!(self.peek_byte_at(1), Some(b'\n' | b'\r')) {
                        self.bump_ascii(1);
                        self.consume_line_break();
                        return Ok(false);
                    }
                    self.lex_escape(buf)?;
                }
                Some(ch) if ((ch as u32) < 0x20 && ch != '\t') || ch == '\x7f' => {
                    return Err(self.err(
                        self.pos,
                        format!(
                            "Control character `\\u{{{:x}}}` in a string must be escaped.",
                            ch as u32
                        ),
                    ));
                }
                Some(ch) => {
                    self.bump_char();
                    buf.push_char(ch);
                }
            }
        }
    }

    fn lex_escape(&mut self, buf: &mut Wtf8Buf) -> Result<(), SyntaxError> {
        let esc_pos = self.pos;
        self.bump_ascii(1); // '\'
        match self.peek_char() {
            Some('"') => {
                self.bump_ascii(1);
                buf.push_char('"');
            }
            Some('\\') => {
                self.bump_ascii(1);
                buf.push_char('\\');
            }
            Some('n') => {
                self.bump_ascii(1);
                buf.push_char('\n');
            }
            Some('r') => {
                self.bump_ascii(1);
                buf.push_char('\r');
            }
            Some('t') => {
                self.bump_ascii(1);
                buf.push_char('\t');
            }
            Some('e') => {
                self.bump_ascii(1);
                buf.push_char('\x1b');
            }
            Some('u') => {
                self.bump_ascii(1);
                if self.peek_byte() != Some(b'{') {
                    return Err(self.err(esc_pos, "Expected `{` after `\\u`."));
                }
                self.bump_ascii(1);
                let first = self.scan_hex_slice();
                if first.is_empty() {
                    return Err(self.err(esc_pos, "Invalid `\\u{...}` escape."));
                }
                if self.peek_byte() == Some(b'}') {
                    self.bump_ascii(1);
                    return self.push_unicode_hex(first, esc_pos, buf);
                }
                let mut hexes = vec![first];
                loop {
                    while self.peek_byte() == Some(b' ') {
                        self.bump_ascii(1);
                    }
                    if self.peek_byte() != Some(b',') {
                        return Err(self.err(esc_pos, "Invalid `\\u{...}` escape."));
                    }
                    self.bump_ascii(1);
                    while self.peek_byte() == Some(b' ') {
                        self.bump_ascii(1);
                    }
                    let hex = self.scan_hex_slice();
                    if hex.is_empty() {
                        return Err(self.err(esc_pos, "Invalid `\\u{...}` escape."));
                    }
                    hexes.push(hex);
                    if self.peek_byte() == Some(b'}') {
                        self.bump_ascii(1);
                        break;
                    }
                }
                for hex in hexes {
                    self.push_unicode_hex(hex, esc_pos, buf)?;
                }
            }
            None | Some('\n' | '\r') => {
                return Err(self.err(self.pos, "Unterminated string."));
            }
            Some(ch) => {
                self.bump_char();
                return Err(self.err(
                    esc_pos,
                    format!("Invalid escape: `\\{}`.", format_char_for_error(ch)),
                ));
            }
        }
        Ok(())
    }

    fn scan_hex_slice(&mut self) -> &'a str {
        let start = self.pos;
        while self.peek_byte().is_some_and(|b| b.is_ascii_hexdigit()) {
            self.bump_ascii(1);
        }
        &self.src[start..self.pos]
    }

    fn push_unicode_hex(
        &self,
        hex: &str,
        esc_pos: usize,
        buf: &mut Wtf8Buf,
    ) -> Result<(), SyntaxError> {
        let cp = u32::from_str_radix(hex, 16)
            .ok()
            .filter(|&v| v <= 0x10_FFFF)
            .ok_or_else(|| {
                self.err(esc_pos, format!("Code point out of range: `\\u{{{hex}}}`."))
            })?;
        buf.push_code_point(cp)
            .map_err(|_| self.err(esc_pos, format!("Code point out of range: `\\u{{{hex}}}`.")))
    }
}

fn is_ident_continue_byte(b: Option<u8>) -> bool {
    matches!(b, Some(c) if c.is_ascii_alphanumeric() || c == b'_')
}

/// Formats a character for error messages (escaping non-graphic characters as
/// `\u{...}` to match `FlanSyntaxError`).
fn format_char_for_error(ch: char) -> String {
    let cp = ch as u32;
    if ch.is_control()
        || matches!(
            cp,
            0x00a0 | 0x00ad | 0x2000..=0x200f | 0x2028..=0x202f | 0xfeff | 0xfff9..=0xfffb
        )
    {
        format!("\\u{{{cp:x}}}")
    } else {
        ch.to_string()
    }
}

/// Whether `kind` ends an operand so a directly following `+` or `-` is the
/// binary operator rather than the sign of a number literal (matching
/// `StatementTokenizer.#endsOperand`).
fn token_ends_operand(kind: &TokenKind) -> bool {
    matches!(
        kind,
        TokenKind::Ident(_)
            | TokenKind::IdentForm(_)
            | TokenKind::String(_)
            | TokenKind::Symbol(_)
            | TokenKind::Int { .. }
            | TokenKind::Float { .. }
            | TokenKind::Blob(_)
            | TokenKind::Hash { .. }
            | TokenKind::Quant { .. }
            | TokenKind::RParen
            | TokenKind::RBracket
            | TokenKind::RBrace
    )
}

/// Converts a token's value directly if it is a standalone data literal.
pub(crate) fn literal_value_of(kind: &TokenKind) -> Option<Value> {
    match kind {
        TokenKind::Ident(w) => match w.as_str() {
            "null" => Some(Value::Null),
            "undefined" => Some(Value::Undefined),
            "true" => Some(Value::Boolean(true)),
            "false" => Some(Value::Boolean(false)),
            _ => None,
        },
        TokenKind::Int { value, .. } => Value::checked_int(value.clone()).ok(),
        TokenKind::Float { value, .. } => Some(Value::Float(*value)),
        TokenKind::String(s) => Some(Value::String(s.clone())),
        TokenKind::Symbol(s) => Value::symbol(s.clone()).ok(),
        TokenKind::Blob(b) => Some(Value::blob(b.clone())),
        TokenKind::Hash { tag, payload } => Value::hash(tag.clone(), payload.clone()).ok(),
        TokenKind::Quant { unit, value } => Value::quant(unit.clone(), value.clone()).ok(),
        _ => None,
    }
}
