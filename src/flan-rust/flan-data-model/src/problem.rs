//! System problems and runtime errors raised by data-model, format, and
//! runtime operations.
//!
//! Problem names, payload fields, message templates, and `ends_run` /
//! `self_located` flags are those of the manual's catalog (`docs/flan/errors.md`),
//! whose entries are made from the JavaScript implementation's `ProblemCatalog`
//! (`src/flan-js/error/export/ProblemCatalog.js`) and `ProblemDocs`
//! (`src/flan-js/error/export/ProblemDocs.js`).
//!
//! Each catalog problem is declared once in `define_problems!` with its name
//! (`core.problem.<Name>@1`), whether it ends the run, whether its message
//! carries its own location, its payload fields, and its WTF-8 message
//! template. Message rendering always reads from the problem's
//! [`FabricPickle`] payload via [`render_problem_message`], so a raised error's
//! message and `core:errors`'s `messageOf()` cannot disagree.

use std::collections::BTreeMap;
use std::fmt;

use flan_util::{
    FlanString, FlanStringAtom, FlanStringAtomBuf, LineLocator, Span, content_of_string,
    format_span_location, lone_name_text_of_atom, name_text_of_atom, visible_of_string,
};
use num_bigint::BigInt;

use crate::array::{ArrayItem, FabricArray};
use crate::pickle::FabricPickle;
use crate::record::FabricRecord;
use crate::value::{FabricInt, FabricSymbol, Value};

/// Error returned when constructing a [`RuntimeError`] from a [`Problem`] whose
/// fields violate data-model or catalog constraints.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ProblemError {
    /// A `symbol` field exceeded [`MAX_SYMBOL_LENGTH`] code points.
    SymbolTooLong,
    /// An `int` field exceeded [`MAX_INT_BITS`] magnitude bits.
    IntTooLarge,
    /// A required non-empty string field was empty.
    EmptyField(&'static str),
}

impl fmt::Display for ProblemError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::SymbolTooLong => write!(
                f,
                "problem symbol field exceeds MAX_SYMBOL_LENGTH ({MAX_SYMBOL_LENGTH})"
            ),
            Self::IntTooLarge => {
                write!(f, "problem int field exceeds MAX_INT_BITS ({MAX_INT_BITS})")
            }
            Self::EmptyField(field) => write!(f, "problem field `{field}` must not be empty"),
        }
    }
}

impl std::error::Error for ProblemError {}

/// Maximum length of a `symbol` (or record key), in Unicode code points.
pub const MAX_SYMBOL_LENGTH: usize = 1024;

/// Maximum nesting depth for value equality and ordering traversals.
pub const MAX_COMPARE_DEPTH: usize = 512;

/// Maximum length of an `array`, holes included (`2^32 - 1`).
pub const MAX_ARRAY_LENGTH: usize = u32::MAX as usize;

/// Maximum number of bytes in a Flan `blob` (`2^32 - 1`).
pub const MAX_BLOB_LENGTH: usize = u32::MAX as usize;

/// Maximum bit length of an `int`'s magnitude (`2^19` bits).
pub const MAX_INT_BITS: u64 = 524_288;

/// Maximum length of a `string` in UTF-16 code units (`2^28 - 16`, matching
/// `core:implementation.limits.stringLength`).
pub const MAX_STRING_LENGTH: usize = (1 << 28) - 16;

const PROBLEM_TAG_PREFIX: &str = "core.problem.";
const PROBLEM_TAG_SUFFIX: &str = "@1";

struct CatalogEntry {
    name: &'static str,
    ends_run: bool,
    self_located: bool,
    /// The fields, each with its key and its kind. One which may be absent has two: `Opt`, and
    /// what it is otherwise.
    #[cfg(test)]
    fields: &'static [(&'static str, &'static [&'static str])],
    render: fn(&FabricRecord, &mut FlanStringAtomBuf) -> bool,
}

fn value_as_int(v: &Value) -> Option<&BigInt> {
    match v {
        Value::Int(n) => Some(n.as_bigint()),
        _ => None,
    }
}

fn value_as_symbol(v: &Value) -> Option<&FlanStringAtom> {
    match v {
        Value::Symbol(s) => Some(s.as_atom()),
        _ => None,
    }
}

fn value_as_string(v: &Value) -> Option<&FlanString> {
    match v {
        Value::String(s) => Some(s),
        _ => None,
    }
}

fn value_as_boolean(v: &Value) -> Option<bool> {
    match v {
        Value::Boolean(b) => Some(*b),
        _ => None,
    }
}

fn value_as_non_empty_string(v: &Value) -> Option<&FlanString> {
    match v {
        Value::String(s) if !s.is_empty() => Some(s),
        _ => None,
    }
}

fn value_as_non_empty_symbol(v: &Value) -> Option<&FlanStringAtom> {
    match v {
        Value::Symbol(s) if !s.as_atom().is_empty() => Some(s.as_atom()),
        _ => None,
    }
}

fn value_as_symbols(v: &Value) -> Option<Vec<&FlanStringAtom>> {
    let Value::Array(arr) = v else {
        return None;
    };
    let mut out = Vec::with_capacity(arr.size());
    for item in arr.items() {
        match item {
            ArrayItem::Value {
                value: Value::Symbol(s),
                ..
            } => out.push(s.as_atom()),
            _ => return None,
        }
    }
    if out.is_empty() {
        return None;
    }
    Some(out)
}

fn value_as_strings(v: &Value) -> Option<Vec<&FlanString>> {
    let Value::Array(arr) = v else {
        return None;
    };
    let mut out = Vec::with_capacity(arr.size());
    for item in arr.items() {
        match item {
            ArrayItem::Value {
                value: Value::String(s),
                ..
            } => out.push(s),
            _ => return None,
        }
    }
    if out.is_empty() {
        return None;
    }
    Some(out)
}

/// Maximum integer accepted in span `start` and `length` fields (`2^53 - 1`),
/// matching JS `FabricError.spanOfValue`.
const MAX_SAFE_SPAN_INT: u64 = (1u64 << 53) - 1;

/// Borrowed span extracted from a problem payload record without losing
/// unpaired surrogates in `path`.
#[allow(dead_code)]
struct ExtractedSpan<'a> {
    path: Option<&'a FlanString>,
    start: Option<u64>,
    length: Option<u64>,
}

fn value_as_span(v: &Value) -> Option<ExtractedSpan<'_>> {
    let Value::Record(rec) = v else {
        return None;
    };
    let path = match rec.get(&FlanStringAtom::from("path")) {
        Some(Value::String(s)) => Some(s),
        _ => None,
    };
    let start = match rec.get(&FlanStringAtom::from("start")) {
        Some(Value::Int(n)) => u64::try_from(n.as_bigint())
            .ok()
            .filter(|&x| x <= MAX_SAFE_SPAN_INT),
        _ => None,
    };
    let length = match rec.get(&FlanStringAtom::from("length")) {
        Some(Value::Int(n)) => u64::try_from(n.as_bigint())
            .ok()
            .filter(|&x| x <= MAX_SAFE_SPAN_INT),
        _ => None,
    };
    Some(ExtractedSpan {
        path,
        start,
        length,
    })
}

fn span_to_value(span: Span) -> Value {
    let mut map = BTreeMap::new();
    if let Some(p) = span.path {
        map.insert(FlanStringAtom::from("path"), Value::string(p));
    }
    if let Some(s) = span.start {
        map.insert(FlanStringAtom::from("start"), Value::int(s));
    }
    if let Some(l) = span.length {
        map.insert(FlanStringAtom::from("length"), Value::int(l));
    }
    Value::Record(FabricRecord::from_map(map).expect("span keys are short ASCII identifiers"))
}

fn push_format_name(out: &mut FlanStringAtomBuf, s: &FlanStringAtom) {
    let mut upper = FlanStringAtomBuf::new();
    for cp in s.code_points() {
        if let Some(ch) = char::from_u32(cp) {
            upper.push_char(ch.to_ascii_uppercase());
        } else {
            let _ = upper.push_code_point(cp);
        }
    }
    out.push_str(&content_of_string(&upper.into_atom()));
}

fn push_member_name(out: &mut FlanStringAtomBuf, name: &FlanStringAtom) {
    out.push_str(&name_text_of_atom(name));
}

fn push_lone_name(out: &mut FlanStringAtomBuf, name: &FlanStringAtom) {
    out.push_str(&lone_name_text_of_atom(name));
}

fn push_classes(out: &mut FlanStringAtomBuf, names: &[&FlanStringAtom]) {
    for (i, c) in names.iter().enumerate() {
        if i != 0 {
            out.push_str(match (i + 1 == names.len(), names.len()) {
                (true, 2) => " or ",
                (true, _) => ", or ",
                (false, _) => ", ",
            });
        }
        let first = c.code_point_at(0).and_then(char::from_u32);
        let article = if matches!(first, Some('A' | 'E' | 'I' | 'O' | 'U')) {
            "an `"
        } else {
            "a `"
        };
        out.push_str(article);
        out.push_str(&content_of_string(c));
        out.push_char('`');
    }
}

fn push_word_list(out: &mut FlanStringAtomBuf, words: &[impl AsRef<FlanString>], last: &str) {
    match words.len() {
        0 => {}
        1 => {
            out.push_char('`');
            out.push_str(&content_of_string(words[0].as_ref()));
            out.push_char('`');
        }
        2 => {
            out.push_char('`');
            out.push_str(&content_of_string(words[0].as_ref()));
            out.push_str("` ");
            out.push_str(last);
            out.push_str(" `");
            out.push_str(&content_of_string(words[1].as_ref()));
            out.push_char('`');
        }
        n => {
            for (i, w) in words.iter().enumerate() {
                if i == n - 1 {
                    out.push_str(", ");
                    out.push_str(last);
                    out.push_str(" `");
                } else if i > 0 {
                    out.push_str(", `");
                } else {
                    out.push_char('`');
                }
                out.push_str(&content_of_string(w.as_ref()));
                out.push_char('`');
            }
        }
    }
}

fn push_call(out: &mut FlanStringAtomBuf, callee: &FlanStringAtom, name: &FlanStringAtom) {
    if callee.as_ascii() == Some("function") {
        out.push_char('`');
        out.push_str(&content_of_string(name));
        out.push_str("()`");
    } else {
        out.push_str("`.");
        push_member_name(out, name);
        out.push_str("()`");
    }
}

fn push_subject(
    out: &mut FlanStringAtomBuf,
    callee: &FlanStringAtom,
    name: Option<&FlanStringAtom>,
) -> bool {
    if callee.as_ascii() == Some("function") {
        match name {
            Some(n) => {
                out.push_str("Function `");
                out.push_str(&content_of_string(n));
                out.push_char('`');
            }
            None => out.push_str("Function"),
        }
        true
    } else if let Some(n) = name {
        out.push_str("Method `.");
        push_member_name(out, n);
        out.push_str("()`");
        true
    } else {
        false
    }
}

fn push_opt_start(out: &mut FlanStringAtomBuf, subject: &FlanStringAtom) {
    match subject.as_ascii() {
        Some("keyword") => out.push_str("Keyword argument"),
        Some("print") => out.push_str("Print option"),
        _ => {
            out.push_str("The ");
            out.push_str(&content_of_string(subject));
            out.push_str(" option");
        }
    }
}

fn push_opt_noun(out: &mut FlanStringAtomBuf, subject: &FlanStringAtom) {
    if subject.as_ascii() == Some("keyword") {
        out.push_str("keyword argument");
    } else {
        out.push_str(&content_of_string(subject));
        out.push_str(" option");
    }
}

fn push_opt_word(out: &mut FlanStringAtomBuf, subject: &FlanStringAtom) {
    if subject.as_ascii() != Some("keyword") {
        out.push_str(&content_of_string(subject));
        out.push_char(' ');
    }
}

fn format_extracted_span(s: &ExtractedSpan<'_>) -> Option<String> {
    let span = Span {
        path: s.path.map(FlanString::to_atom),
        start: s.start.and_then(|v| usize::try_from(v).ok()),
        length: s.length.and_then(|v| usize::try_from(v).ok()),
    };
    format_span_location(None, None, &span).filter(|loc| !loc.is_empty())
}

fn unbound_hint(reference: &FlanString) -> &'static str {
    match reference.to_atom().as_ascii() {
        Some("iota") => "; make an `iota` with `intrinsics.iota()`",
        Some("exit") => "; use the vat's own, `intrinsics.exit`",
        Some("core") => {
            "; import what is used from a `core:` source, such as `import { json } from core:dataFormats`"
        }
        Some("globals") => "; use `args`, `argv`, or `env`, as the vat grants them",
        _ => "",
    }
}

macro_rules! field_owned_type {
    (Int) => {
        BigInt
    };
    (Symbol) => {
        FlanStringAtom
    };
    (String) => {
        FlanStringAtom
    };
    (Boolean) => {
        bool
    };
    (Symbols) => {
        Vec<FlanStringAtom>
    };
    (Strings) => {
        Vec<FlanStringAtom>
    };
    (Span) => {
        Span
    };
    (NonEmptyString) => {
        FlanStringAtom
    };
    (NonEmptySymbol) => {
        FlanStringAtom
    };
    (Opt($inner:ident)) => {
        Option<field_owned_type!($inner)>
    };
}

macro_rules! field_borrowed_type {
    (Int, $lt:lifetime) => {
        &$lt BigInt
    };
    (Symbol, $lt:lifetime) => {
        &$lt FlanStringAtom
    };
    (String, $lt:lifetime) => {
        &$lt FlanString
    };
    (Boolean, $lt:lifetime) => {
        bool
    };
    (Symbols, $lt:lifetime) => {
        Vec<&$lt FlanStringAtom>
    };
    (Strings, $lt:lifetime) => {
        Vec<&$lt FlanString>
    };
    (Span, $lt:lifetime) => {
        ExtractedSpan<$lt>
    };
    (NonEmptyString, $lt:lifetime) => {
        &$lt FlanString
    };
    (NonEmptySymbol, $lt:lifetime) => {
        &$lt FlanStringAtom
    };
    (Opt($inner:ident), $lt:lifetime) => {
        Option<field_borrowed_type!($inner, $lt)>
    };
}

macro_rules! field_to_value {
    (Int, $key:expr, $val:expr) => {
        Value::Int(FabricInt::new($val).map_err(|_| ProblemError::IntTooLarge)?)
    };
    (Symbol, $key:expr, $val:expr) => {
        Value::Symbol(FabricSymbol::new($val).map_err(|_| ProblemError::SymbolTooLong)?)
    };
    (String, $key:expr, $val:expr) => {
        Value::string($val)
    };
    (Boolean, $key:expr, $val:expr) => {
        Value::Boolean($val)
    };
    (Symbols, $key:expr, $val:expr) => {{
        if $val.is_empty() {
            return Err(ProblemError::EmptyField($key));
        }
        let mut syms = Vec::with_capacity($val.len());
        for s in $val {
            syms.push(Value::Symbol(
                FabricSymbol::new(s).map_err(|_| ProblemError::SymbolTooLong)?,
            ));
        }
        Value::Array(
            FabricArray::from_values(syms).expect("problem symbol list fits within array limit"),
        )
    }};
    (Strings, $key:expr, $val:expr) => {{
        if $val.is_empty() {
            return Err(ProblemError::EmptyField($key));
        }
        let mut strs = Vec::with_capacity($val.len());
        for s in $val {
            strs.push(Value::string(s));
        }
        Value::Array(
            FabricArray::from_values(strs).expect("problem string list fits within array limit"),
        )
    }};
    (Span, $key:expr, $val:expr) => {
        span_to_value($val)
    };
    (NonEmptyString, $key:expr, $val:expr) => {{
        if $val.is_empty() {
            return Err(ProblemError::EmptyField($key));
        }
        Value::string($val)
    }};
    (NonEmptySymbol, $key:expr, $val:expr) => {{
        if $val.is_empty() {
            return Err(ProblemError::EmptyField($key));
        }
        Value::Symbol(FabricSymbol::new($val).map_err(|_| ProblemError::SymbolTooLong)?)
    }};
}

macro_rules! field_insert {
    (Opt($inner:ident), $fields:expr, $key:expr, $val:expr) => {
        if let Some(v) = $val {
            $fields.insert(FlanStringAtom::from($key), field_to_value!($inner, $key, v));
        }
    };
    ($kind:ident, $fields:expr, $key:expr, $val:expr) => {
        $fields.insert(
            FlanStringAtom::from($key),
            field_to_value!($kind, $key, $val),
        );
    };
}

macro_rules! value_as {
    (Int, $v:expr) => {
        value_as_int($v)
    };
    (Symbol, $v:expr) => {
        value_as_symbol($v)
    };
    (String, $v:expr) => {
        value_as_string($v)
    };
    (Boolean, $v:expr) => {
        value_as_boolean($v)
    };
    (Symbols, $v:expr) => {
        value_as_symbols($v)
    };
    (Strings, $v:expr) => {
        value_as_strings($v)
    };
    (Span, $v:expr) => {
        value_as_span($v)
    };
    (NonEmptyString, $v:expr) => {
        value_as_non_empty_string($v)
    };
    (NonEmptySymbol, $v:expr) => {
        value_as_non_empty_symbol($v)
    };
}

macro_rules! field_extract {
    (Opt($inner:ident), $rec:expr, $key:expr) => {
        match $rec.get(&FlanStringAtom::from($key)) {
            None => Some(None),
            Some(v) => value_as!($inner, v).map(Some),
        }
    };
    ($kind:ident, $rec:expr, $key:expr) => {
        $rec.get(&FlanStringAtom::from($key))
            .and_then(|v| value_as!($kind, v))
    };
}

macro_rules! opt_flag {
    () => {
        false
    };
    ($val:expr) => {
        $val
    };
}

/// Declares the system problem catalog in one place, generating [`Problem`],
/// its pickle conversion, and the payload-driven [`CATALOG`] table.
macro_rules! define_problems {
    (
        $(
            $(#[$doc:meta])*
            $name:ident {
                $(ends_run: $ends_run:expr,)?
                $(self_located: $self_located:expr,)?
                fields: {
                    $(
                        $(#[$fdoc:meta])*
                        $field:ident : $kind:ident $(($inner:ident))? = $key:literal
                    ),* $(,)?
                },
                render: |$facts:ident, $out:ident| $body:block $(,)?
            }
        ),* $(,)?
    ) => {
        /// Typed builder for system problems (`core.problem.<Name>@1`) raised
        /// by the data model, formats, and evaluator.
        #[derive(Clone, Debug, Eq, PartialEq)]
        pub enum Problem {
            $(
                $(#[$doc])*
                $name {
                    $(
                        $(#[$fdoc])*
                        $field: field_owned_type!($kind $(($inner))?),
                    )*
                },
            )*
        }

        impl Problem {
            /// Converts this problem into its canonical
            /// `#core.problem.<Name>@1 { ... }` [`FabricPickle`], failing
            /// without panicking if any field exceeds data-model or catalog
            /// bounds.
            pub fn try_into_pickle(self) -> Result<FabricPickle, ProblemError> {
                match self {
                    $(
                        Self::$name { $($field),* } => {
                            #[allow(unused_mut)]
                            let mut fields = BTreeMap::new();
                            $(
                                field_insert!($kind $(($inner))?, fields, $key, $field);
                            )*
                            let payload = FabricRecord::from_map(fields)
                                .expect("problem payload keys are short ASCII identifiers");
                            Ok(FabricPickle::new(
                                concat!("core.problem.", stringify!($name), "@1"),
                                Value::Record(payload),
                            )
                            .expect("problem type tag is a short ASCII type tag"))
                        }
                    )*
                }
            }
        }

        const CATALOG: &[CatalogEntry] = &[
            $(
                CatalogEntry {
                    name: stringify!($name),
                    ends_run: opt_flag!($($ends_run)?),
                    self_located: opt_flag!($($self_located)?),
                    #[cfg(test)]
                    fields: &[
                        $(($key, &[stringify!($kind) $(, stringify!($inner))?])),*
                    ],
                    render: |rec: &FabricRecord, $out: &mut FlanStringAtomBuf| -> bool {
                        struct Facts<'a> {
                            $(
                                $field: field_borrowed_type!($kind $(($inner))?, 'a),
                            )*
                            _marker: std::marker::PhantomData<&'a ()>,
                        }
                        $(
                            let Some($field) = field_extract!($kind $(($inner))?, rec, $key) else {
                                return false;
                            };
                        )*
                        let _ = rec;
                        let $facts = Facts {
                            $($field,)*
                            _marker: std::marker::PhantomData,
                        };
                        let _ = &$facts;
                        $body
                        true
                    },
                },
            )*
        ];
    };
}

// Catalog entries adapted from `src/flan-js/error/export/ProblemCatalog.js`
// and `src/flan-js/error/export/ProblemDocs.js`.
define_problems! {
    /// Wrong number of arguments to a method or function.
    ArgCount {
        fields: {
            /// `"method"` or `"function"`.
            callee: Symbol = "callee",
            /// Optional method or function name.
            name: Opt(Symbol) = "name",
            /// Minimum required argument count.
            min: Int = "min",
            /// Maximum allowed argument count (`None` if unbounded).
            max: Opt(Int) = "max",
            /// Actual argument count passed.
            actual: Int = "actual",
        },
        render: |f, out| {
            let one = BigInt::from(1);
            let noun = if *f.min == one { "argument" } else { "arguments" };
            if !push_subject(out, f.callee, f.name) {
                return false;
            }
            match f.max {
                None => {
                    out.push_str(" takes at least ");
                    out.push_str(&f.min.to_string());
                    out.push_char(' ');
                    out.push_str(noun);
                    out.push_str("; got ");
                    out.push_str(&f.actual.to_string());
                    out.push_char('.');
                }
                Some(max) if max == f.min => {
                    out.push_str(" takes ");
                    out.push_str(&f.min.to_string());
                    out.push_char(' ');
                    out.push_str(noun);
                    out.push_str("; got ");
                    out.push_str(&f.actual.to_string());
                    out.push_char('.');
                }
                Some(max) => {
                    out.push_str(" takes ");
                    out.push_str(&f.min.to_string());
                    if *max == f.min + &one {
                        out.push_str(" or ");
                    } else {
                        out.push_str(" through ");
                    }
                    out.push_str(&max.to_string());
                    out.push_str(" arguments; got ");
                    out.push_str(&f.actual.to_string());
                    out.push_char('.');
                }
            }
        },
    },

    /// Argument array contained a hole.
    ArgHasHole {
        fields: {
            /// `"method"` or `"function"`.
            callee: Symbol = "callee",
            /// Method or function name.
            name: Symbol = "name",
            /// 1-based argument index.
            index: Int = "index",
            /// Zero-based index of the hole.
            hole: Int = "hole",
        },
        render: |f, out| {
            out.push_str("Argument ");
            out.push_str(&f.index.to_string());
            out.push_str(" of ");
            push_call(out, f.callee, f.name);
            out.push_str(" must not have holes; index ");
            out.push_str(&f.hole.to_string());
            out.push_str(" is a hole.");
        },
    },

    /// Argument count or index was negative.
    ArgNegative {
        fields: {
            /// `"method"` or `"function"`.
            callee: Symbol = "callee",
            /// Method or function name.
            name: Symbol = "name",
            /// 1-based argument index.
            index: Int = "index",
            /// The negative integer value.
            value: Int = "value",
        },
        render: |f, out| {
            out.push_str("Argument ");
            out.push_str(&f.index.to_string());
            out.push_str(" of ");
            push_call(out, f.callee, f.name);
            out.push_str(" must not be negative; got `");
            out.push_str(&f.value.to_string());
            out.push_str("`.");
        },
    },

    /// Argument was not well-formed.
    ArgNotWellFormed {
        fields: {
            /// `"method"` or `"function"`.
            callee: Symbol = "callee",
            /// Method or function name.
            name: Symbol = "name",
            /// 1-based argument index.
            index: Int = "index",
            /// Description of expected shape.
            expected: NonEmptyString = "expected",
            /// Explanation of the defect.
            why: NonEmptyString = "why",
        },
        render: |f, out| {
            out.push_str("Argument ");
            out.push_str(&f.index.to_string());
            out.push_str(" of ");
            push_call(out, f.callee, f.name);
            out.push_str(" must be ");
            out.push_str(&visible_of_string(f.expected));
            out.push_str(": ");
            out.push_str(&visible_of_string(f.why));
        },
    },

    /// Integer argument was out of range.
    ArgOutOfRange {
        fields: {
            /// `"method"` or `"function"`.
            callee: Symbol = "callee",
            /// Method or function name.
            name: Symbol = "name",
            /// 1-based argument index.
            index: Int = "index",
            /// Minimum permitted value.
            min: Int = "min",
            /// Maximum permitted value.
            max: Int = "max",
            /// Actual value passed.
            value: Int = "value",
        },
        render: |f, out| {
            out.push_str("Argument ");
            out.push_str(&f.index.to_string());
            out.push_str(" of ");
            push_call(out, f.callee, f.name);
            out.push_str(" must be from ");
            out.push_str(&f.min.to_string());
            out.push_str(" to ");
            out.push_str(&f.max.to_string());
            out.push_str("; got `");
            out.push_str(&f.value.to_string());
            out.push_str("`.");
        },
    },

    /// Argument had the wrong class.
    ArgWrongClass {
        fields: {
            /// `"method"` or `"function"`.
            callee: Symbol = "callee",
            /// Method or function name.
            name: Symbol = "name",
            /// 1-based argument index.
            index: Int = "index",
            /// Expected class names.
            expected: Symbols = "expected",
            /// Actual argument class name.
            class_name: Symbol = "className",
        },
        render: |f, out| {
            out.push_str("Argument ");
            out.push_str(&f.index.to_string());
            out.push_str(" of ");
            push_call(out, f.callee, f.name);
            out.push_str(" must be ");
            push_classes(out, &f.expected);
            out.push_str("; got a value of class `");
            out.push_str(&content_of_string(f.class_name));
            out.push_str("`.");
        },
    },

    /// Argument had the wrong value.
    ArgWrongValue {
        fields: {
            /// `"method"` or `"function"`.
            callee: Symbol = "callee",
            /// Method or function name.
            name: Symbol = "name",
            /// 1-based argument index.
            index: Int = "index",
            /// Expected value description.
            expected: NonEmptyString = "expected",
            /// Actual value description.
            actual: NonEmptyString = "actual",
        },
        render: |f, out| {
            out.push_str("Argument ");
            out.push_str(&f.index.to_string());
            out.push_str(" of ");
            push_call(out, f.callee, f.name);
            out.push_str(" must be ");
            out.push_str(&visible_of_string(f.expected));
            out.push_str("; got ");
            out.push_str(&visible_of_string(f.actual));
            out.push_char('.');
        },
    },

    /// A `message` was constructed with an argument array containing a hole.
    ArgsHaveHole {
        fields: {
            /// Zero-based index of the first hole.
            index: Int = "index",
        },
        render: |f, out| {
            out.push_str("Arguments must not have holes; index ");
            out.push_str(&f.index.to_string());
            out.push_str(" is a hole.");
        },
    },

    /// Odd number of arguments to a pair-taking method (`record`, `with`).
    ArgsUnpaired {
        fields: {
            /// `"method"` or `"function"`.
            callee: Symbol = "callee",
            /// Method or function name.
            name: Symbol = "name",
            /// Actual argument count passed.
            actual: Int = "actual",
            /// Whether a single argument is also allowed.
            single: Boolean = "single",
        },
        render: |f, out| {
            if !push_subject(out, f.callee, Some(f.name)) {
                return false;
            }
            if f.single {
                out.push_str(" takes one argument or an even number of them; got ");
            } else {
                out.push_str(" takes an even number of arguments; got ");
            }
            out.push_str(&f.actual.to_string());
            out.push_char('.');
        },
    },

    /// An `array` would exceed [`MAX_ARRAY_LENGTH`] elements.
    ArrayTooLong {
        ends_run: true,
        fields: {
            /// The maximum permitted array length.
            max: Int = "max",
        },
        render: |f, out| {
            out.push_str("Array too long: more than ");
            out.push_str(&f.max.to_string());
            out.push_str(" elements.");
        },
    },

    /// Target of `as` was not a class.
    AsTargetNotClass {
        fields: {
            /// Actual target class name.
            class_name: Symbol = "className",
        },
        render: |f, out| {
            out.push_str("The target of an `as` must be a class; got a value of class `");
            out.push_str(&content_of_string(f.class_name));
            out.push_str("`.");
        },
    },

    /// Conversion method produced a value not of the target class.
    AsWrongResult {
        fields: {
            /// Conversion method name (`op as` or `op as from`).
            method_name: Symbol = "methodName",
            /// Target class name.
            to_class_name: Symbol = "toClassName",
            /// Actual result class name.
            class_name: Symbol = "className",
        },
        render: |f, out| {
            out.push_str("The method `");
            push_lone_name(out, f.method_name);
            out.push_str("` converting to class `");
            out.push_str(&content_of_string(f.to_class_name));
            out.push_str("` produced a value of class `");
            out.push_str(&content_of_string(f.class_name));
            out.push_str("`.");
        },
    },

    /// Breaker invoked after its block/loop/function/program finished.
    BreakerFinished {
        fields: {
            /// Optional breaker name (`break return`, `break break`, `break continue`, `exit`, ...).
            breaker_name: Opt(Symbol) = "breakerName",
        },
        render: |f, out| {
            match f.breaker_name.and_then(|s| s.as_ascii()) {
                Some("break return") => {
                    out.push_str("Cannot return: its function call has finished.");
                }
                Some("break break") => {
                    out.push_str("Cannot `break`: its loop has finished.");
                }
                Some("break continue") => {
                    out.push_str("Cannot `continue`: its loop has finished.");
                }
                Some("exit") => {
                    out.push_str("Cannot exit: the program has finished.");
                }
                _ => {
                    out.push_str("Cannot `break`: its block has finished.");
                }
            }
        },
    },

    /// Getter access on a class that lacks the getter.
    ClassLacksGetter {
        fields: {
            /// Getter name (without `"get "`).
            name: Symbol = "name",
            /// Receiver's class name.
            class_name: Symbol = "className",
        },
        render: |f, out| {
            out.push_str("Cannot get `.");
            push_member_name(out, f.name);
            out.push_str("` of a value of class `");
            out.push_str(&content_of_string(f.class_name));
            out.push_str("`.");
        },
    },

    /// Method call on a class that lacks the method.
    ClassLacksMethod {
        fields: {
            /// Full method name.
            name: Symbol = "name",
            /// Receiver's class name.
            class_name: Symbol = "className",
        },
        render: |f, out| {
            out.push_str("Cannot call `.");
            push_member_name(out, f.name);
            out.push_str("()` on a value of class `");
            out.push_str(&content_of_string(f.class_name));
            out.push_str("`.");
        },
    },

    /// A value of a non-data class cannot be written in `format_name`.
    ClassNotWritable {
        fields: {
            /// Format name (e.g., `"fval1"`).
            format_name: NonEmptySymbol = "formatName",
            /// The offending class name.
            class_name: Symbol = "className",
        },
        render: |f, out| {
            out.push_str("Cannot write a value of class `");
            out.push_str(&content_of_string(f.class_name));
            out.push_str("` as ");
            push_format_name(out, f.format_name);
            out.push_char('.');
        },
    },

    /// The result of a `+` or a `-` of a `char` and an `int` isn't a code point.
    CodePointOutOfRange {
        fields: {
            /// The `int`.
            value: Int = "value",
        },
        render: |f, out| {
            out.push_str("Code point out of range: `");
            out.push_str(&f.value.to_string());
            out.push_str("`.");
        },
    },

    /// Unknown color name in an option or keyword argument.
    ColorUnknown {
        fields: {
            /// Option subject (`"keyword"`, `"print"`, ...).
            subject: NonEmptySymbol = "subject",
            /// Unknown color name.
            name: Symbol = "name",
        },
        render: |f, out| {
            out.push_str("Unknown ");
            push_opt_word(out, f.subject);
            out.push_str("color: `");
            out.push_str(&content_of_string(f.name));
            out.push_str("`.");
        },
    },

    /// An intra-type comparison was given values of two different classes.
    ComparedClassesDiffer {
        fields: {
            /// The left value's class name.
            first_class_name: Symbol = "firstClassName",
            /// The right value's class name.
            second_class_name: Symbol = "secondClassName",
        },
        render: |f, out| {
            out.push_str("Cannot compare a value of class `");
            out.push_str(&content_of_string(f.first_class_name));
            out.push_str("` with one of class `");
            out.push_str(&content_of_string(f.second_class_name));
            out.push_str("`.");
        },
    },

    /// Comparing two values exceeded [`MAX_COMPARE_DEPTH`] levels of nesting.
    ComparedTooDeep {
        ends_run: true,
        fields: {
            /// The maximum permitted nesting depth.
            max: Int = "max",
        },
        render: |f, out| {
            out.push_str("Cannot compare the values: nesting too deep: more than ");
            out.push_str(&f.max.to_string());
            out.push_str(" levels.");
        },
    },

    /// An intra-type comparison was given two `quant` values of different
    /// units.
    ComparedUnitsDiffer {
        fields: {
            /// The left quant's unit.
            first: Symbol = "first",
            /// The right quant's unit.
            second: Symbol = "second",
        },
        render: |f, out| {
            out.push_str("Cannot compare quants of different units: `");
            out.push_str(&content_of_string(f.first));
            out.push_str("`, `");
            out.push_str(&content_of_string(f.second));
            out.push_str("`.");
        },
    },

    /// Reference to a top-level definition before it is evaluated.
    DefinitionNotEvaluated {
        fields: {
            /// The variable's name, as the message shows it.
            reference: String = "reference",
        },
        render: |f, out| {
            out.push_str("Cannot use `");
            out.push_str(&visible_of_string(f.reference));
            out.push_str("` before its definition is evaluated.");
        },
    },

    /// Division or remainder by zero on `int`.
    DivisionByZero {
        fields: {},
        render: |_f, out| {
            out.push_str("Division by zero.");
        },
    },

    /// Engine failure (e.g., stack overflow / evaluation depth limit).
    EngineFailure {
        ends_run: true,
        fields: {
            /// `"stackOverflow"` or `"other"`.
            kind: Symbol = "kind",
            /// Optional detail message for `"other"`.
            message: Opt(NonEmptyString) = "message",
        },
        render: |f, out| {
            if f.kind.as_ascii() == Some("stackOverflow") {
                out.push_str("The engine failed: the stack overflowed.");
            } else if let Some(msg) = f.message {
                out.push_str("The engine failed: ");
                out.push_str(&visible_of_string(msg));
                out.push_char('.');
            } else {
                out.push_str("The engine failed.");
            }
        },
    },

    /// Import from a module which can't be loaded.
    ImportNoModule {
        fields: {
            /// The source, as the import writes it.
            source: String = "source",
            /// The module's whole name, if that is settled.
            module: Opt(String) = "module",
            /// Why it can't be, with a period.
            why: NonEmptyString = "why",
            /// Optional source span.
            span: Opt(Span) = "span",
        },
        render: |f, out| {
            let _ = &f.span;
            out.push_str("Cannot import from `");
            out.push_str(&content_of_string(f.source));
            out.push_char('`');
            if let Some(module) = f.module {
                let whole = format!("project:{}", content_of_string(module));
                if whole != content_of_string(f.source) {
                    out.push_str(&format!(" (`{whole}`)"));
                }
            }
            out.push_str(": ");
            out.push_str(&visible_of_string(f.why));
        },
    },

    /// Export of a module which can't be exported.
    ExportNoModule {
        fields: {
            /// The module's whole name.
            module: String = "module",
            /// Why it can't be, with a period.
            why: NonEmptyString = "why",
            /// Optional source span.
            span: Opt(Span) = "span",
        },
        render: |f, out| {
            let _ = &f.span;
            out.push_str("Cannot export the module `project:");
            out.push_str(&content_of_string(f.module));
            out.push_str("`: ");
            out.push_str(&visible_of_string(f.why));
        },
    },

    /// Reference in a module to something which only the program is granted.
    NotGrantedToModule {
        fields: {
            /// Variable reference text.
            reference: String = "reference",
            /// Optional source span of the reference.
            span: Opt(Span) = "span",
        },
        render: |f, out| {
            let _ = &f.span;
            out.push_str("Unbound variable: `");
            out.push_str(&visible_of_string(f.reference));
            out.push_str("`; a module is granted nothing.");
        },
    },

    /// Something given to a vat's loader by a name which can't be added, or not now.
    ModuleNotAddable {
        fields: {
            /// The whole name.
            name: String = "name",
            /// Why it can't be, with a period.
            why: NonEmptyString = "why",
        },
        render: |f, out| {
            out.push_str("Cannot add `");
            out.push_str(&content_of_string(f.name));
            out.push_str("`: ");
            out.push_str(&visible_of_string(f.why));
        },
    },

    /// Code which a vat has not been given yet.
    CodeNeeded {
        fields: {
            /// The whole name of what's needed next, or absent for the program.
            name: Opt(String) = "name",
            /// What is needed of that, `kind` or `module`, or absent for the program.
            what: Opt(Symbol) = "what",
        },
        render: |f, out| {
            let _ = &f.what;
            match f.name {
                None => out.push_str("The vat has no program yet."),
                Some(name) => {
                    out.push_str("The vat still needs `");
                    out.push_str(&content_of_string(name));
                    out.push_str("`.");
                }
            }
        },
    },

    /// Module whose evaluation failed, or is under way.
    ModuleNotReady {
        fields: {
            /// The module's whole name.
            name: String = "name",
        },
        render: |f, out| {
            out.push_str("The module `");
            out.push_str(&content_of_string(f.name));
            out.push_str("` is not ready: its evaluation has failed, or is not finished.");
        },
    },

    /// Exports asked of a vat which hasn't been initialized.
    VatNotInitialized {
        fields: {},
        render: |_f, out| {
            out.push_str("The vat has not been initialized.");
        },
    },

    /// Path which a vat can't be made of.
    VatNotMade {
        fields: {
            path: String = "path",
            /// What's wrong, with where it is.
            why: NonEmptyString = "why",
        },
        render: |f, out| {
            out.push_str("Cannot make a vat of `");
            out.push_str(&content_of_string(f.path));
            out.push_str("`: ");
            out.push_str(&visible_of_string(f.why));
        },
    },

    /// Second program added to a vat.
    ProgramAlreadyAdded {
        fields: {},
        render: |_f, out| {
            out.push_str("Cannot add a program to a vat which has one.");
        },
    },

    /// Named import of a key absent from its source.
    ImportNoName {
        fields: {
            /// Name of the missing source binding.
            name: Symbol = "name",
            /// Import source (`<scheme>:<path>`).
            source: String = "source",
            /// Optional source span.
            span: Opt(Span) = "span",
        },
        render: |f, out| {
            let _ = &f.span;
            out.push_str("Cannot import `");
            push_lone_name(out, f.name);
            out.push_str("` from `");
            out.push_str(&content_of_string(f.source));
            out.push_str("`: it has no `");
            push_lone_name(out, f.name);
            out.push_str("`.");
        },
    },

    /// Namespace import reference to a name absent from its source.
    ImportNoNamespaceName {
        fields: {
            /// The reference (`<namespace>.<name>`), each part as a name is shown.
            reference: String = "reference",
            /// Name of the missing source binding.
            name: Symbol = "name",
            /// Import source (`<scheme>:<path>`).
            source: String = "source",
            /// Optional source span.
            span: Opt(Span) = "span",
        },
        render: |f, out| {
            let _ = &f.span;
            out.push_str("Cannot import `");
            out.push_str(&visible_of_string(f.reference));
            out.push_str("`: `");
            out.push_str(&content_of_string(f.source));
            out.push_str("` has no `");
            push_lone_name(out, f.name);
            out.push_str("`.");
        },
    },

    /// Import from an unknown source.
    ImportNoSource {
        fields: {
            /// Import source (`<scheme>:<path>`).
            source: String = "source",
            /// Optional source span.
            span: Opt(Span) = "span",
        },
        render: |f, out| {
            let _ = &f.span;
            out.push_str("Cannot import from `");
            out.push_str(&content_of_string(f.source));
            out.push_str("`: no such source.");
        },
    },

    /// Indexing an array, string, or blob with a non-`Int` key.
    IndexNotInt {
        fields: {
            /// Actual key's class name.
            class_name: Symbol = "className",
        },
        render: |f, out| {
            out.push_str("Index must be an `Int`; got a value of class `");
            out.push_str(&content_of_string(f.class_name));
            out.push_str("`.");
        },
    },

    /// A non-finite float (`NaN`, `+inf`, `-inf`) cannot be written as JSON.
    JsonFloatNotWritable {
        fields: {
            /// Rendered float text (`"NaN"`, `"+inf"`, `"-inf"`).
            text: String = "text",
        },
        render: |f, out| {
            out.push_str("Cannot write the float `");
            out.push_str(&visible_of_string(f.text));
            out.push_str("` as JSON.");
        },
    },

    /// An array with holes cannot be written as JSON.
    JsonHolesNotWritable {
        fields: {},
        render: |_f, out| {
            out.push_str("Cannot write an array with holes as JSON.");
        },
    },

    /// An `int`'s magnitude exceeded [`MAX_INT_BITS`] bits.
    IntTooLarge {
        ends_run: true,
        fields: {
            /// The maximum permitted bit length.
            max: Int = "max",
        },
        render: |f, out| {
            out.push_str("`int` too large: more than ");
            out.push_str(&f.max.to_string());
            out.push_str(" bits.");
        },
    },

    /// Required keyword argument was missing.
    KeywordMissing {
        fields: {
            /// `"method"` or `"function"`.
            callee: Symbol = "callee",
            /// Optional method or function name.
            name: Opt(Symbol) = "name",
            /// Missing keyword name.
            key: Symbol = "key",
        },
        render: |f, out| {
            if !push_subject(out, f.callee, f.name) {
                return false;
            }
            out.push_str(" requires the keyword argument `");
            out.push_str(&content_of_string(f.key));
            out.push_str("`.");
        },
    },

    /// Unexpected keyword arguments were passed.
    KeywordUnknown {
        fields: {
            /// `"method"` or `"function"`.
            callee: Symbol = "callee",
            /// Optional method or function name.
            name: Opt(Symbol) = "name",
            /// Unexpected keyword names, in key order.
            keys: Symbols = "keys",
        },
        render: |f, out| {
            if !push_subject(out, f.callee, f.name) {
                return false;
            }
            out.push_str(if f.keys.len() == 1 {
                " does not take the keyword argument "
            } else {
                " does not take the keyword arguments "
            });
            out.push_str(&flan_util::list_of(&f.keys, "and"));
            out.push_char('.');
        },
    },

    /// A method returned an unexpected value or class.
    MethodResult {
        fields: {
            /// Method name.
            method_name: Symbol = "methodName",
            /// Expected description.
            expected: NonEmptyString = "expected",
            /// Actual description.
            actual: NonEmptyString = "actual",
        },
        render: |f, out| {
            out.push_str("The result of `.");
            push_member_name(out, f.method_name);
            out.push_str("()` must be ");
            out.push_str(&visible_of_string(f.expected));
            out.push_str("; got ");
            out.push_str(&visible_of_string(f.actual));
            out.push_char('.');
        },
    },

    /// A `let` variable was used as a type/value guard.
    MutableGuard {
        fields: {
            /// Variable reference text.
            reference: String = "reference",
            /// Optional source span.
            span: Opt(Span) = "span",
        },
        render: |f, out| {
            let _ = &f.span;
            out.push_str("Cannot use `");
            out.push_str(&visible_of_string(f.reference));
            out.push_str("` as a guard: it is a `let` variable.");
        },
    },

    /// Negative exponent on `int ** int`.
    NegativeExponent {
        fields: {
            /// The negative exponent value.
            exponent: Int = "exponent",
        },
        render: |f, out| {
            out.push_str("Exponent must not be negative; got `");
            out.push_str(&f.exponent.to_string());
            out.push_str("`.");
        },
    },

    /// Assignment target is not a `let` variable.
    NotAVariable {
        fields: {
            /// Target reference text.
            reference: String = "reference",
        },
        render: |f, out| {
            out.push_str("Cannot assign to `");
            out.push_str(&visible_of_string(f.reference));
            out.push_str("`: it is not a `let` variable.");
        },
    },

    /// Target of `new` or `instanceof` is not a class.
    NotAClass {
        fields: {
            /// Target's class name.
            class_name: Symbol = "className",
            /// Operator name (`new` or `instanceof`).
            operator: Symbol = "operator",
        },
        render: |f, out| {
            out.push_str("Cannot use `");
            out.push_str(&content_of_string(f.operator));
            out.push_str("` with a value of class `");
            out.push_str(&content_of_string(f.class_name));
            out.push_str("`: it is not a class.");
        },
    },

    /// Value was rejected by a guard (`::`).
    NotAccepted {
        fields: {
            /// Guard's own name if named.
            guard_name: Opt(Symbol) = "guardName",
            /// Rejected value's class name.
            class_name: Symbol = "className",
            /// Optional guard definition span.
            span: Opt(Span) = "span",
        },
        render: |f, out| {
            if let Some(gname) = f.guard_name {
                out.push_str("The value must be accepted by `");
                out.push_str(&content_of_string(gname));
                out.push_str("`; got a value of class `");
                out.push_str(&content_of_string(f.class_name));
                out.push_str("`.");
            } else if let Some(where_loc) = f.span.as_ref().and_then(format_extracted_span) {
                out.push_str("The value must be accepted by the guard made at `");
                out.push_str(&where_loc);
                out.push_str("`; got a value of class `");
                out.push_str(&content_of_string(f.class_name));
                out.push_str("`.");
            } else {
                out.push_str("The value must be accepted by the guard; got a value of class `");
                out.push_str(&content_of_string(f.class_name));
                out.push_str("`.");
            }
        },
    },

    /// Calling a value whose class is not callable.
    NotCallable {
        fields: {
            /// Target's class name.
            class_name: Symbol = "className",
        },
        render: |f, out| {
            out.push_str("Cannot call a value of class `");
            out.push_str(&content_of_string(f.class_name));
            out.push_str("`.");
        },
    },

    /// Value cannot be converted with `as`.
    NotConvertible {
        fields: {
            /// Source value class name.
            class_name: Symbol = "className",
            /// Target class name.
            to_class_name: Symbol = "toClassName",
        },
        render: |f, out| {
            out.push_str("Cannot convert a value of class `");
            out.push_str(&content_of_string(f.class_name));
            out.push_str("` to class `");
            out.push_str(&content_of_string(f.to_class_name));
            out.push_str("`.");
        },
    },

    /// Value cannot be converted exactly with `as`.
    NotConvertibleExactly {
        fields: {
            /// Source value class name.
            class_name: Symbol = "className",
            /// Target class name.
            to_class_name: Symbol = "toClassName",
            /// Explanation of why conversion failed.
            why: NonEmptyString = "why",
        },
        render: |f, out| {
            out.push_str("Cannot convert a value of class `");
            out.push_str(&content_of_string(f.class_name));
            out.push_str("` to class `");
            out.push_str(&content_of_string(f.to_class_name));
            out.push_str("`: ");
            out.push_str(&visible_of_string(f.why));
            out.push_char('.');
        },
    },

    /// Indexing a value whose class is not indexable.
    NotIndexable {
        fields: {
            /// Receiver's class name.
            class_name: Symbol = "className",
        },
        render: |f, out| {
            out.push_str("Cannot index a value of class `");
            out.push_str(&content_of_string(f.class_name));
            out.push_str("`.");
        },
    },

    /// Slicing a value whose class lacks slice operators (`op [..]` / `op [..!]`).
    NotSliceable {
        fields: {
            /// Receiver class name.
            class_name: Symbol = "className",
        },
        render: |f, out| {
            out.push_str("Cannot slice a value of class `");
            out.push_str(&content_of_string(f.class_name));
            out.push_str("`.");
        },
    },

    /// Input text was not well-formed in a data format.
    NotWellFormed {
        self_located: true,
        fields: {
            /// Optional format name (`"fval1"`, etc.).
            format_name: Opt(Symbol) = "formatName",
            /// Non-empty syntax error message without location prefix.
            message: NonEmptyString = "message",
            /// Optional source path.
            path: Opt(String) = "path",
            /// Optional 1-based line number.
            line: Opt(Int) = "line",
            /// Optional 1-based column number.
            column: Opt(Int) = "column",
        },
        render: |f, out| {
            let _ = f.format_name;
            if let Some(line) = f.line {
                let Some(column) = f.column else {
                    return false;
                };
                if let Some(path) = f.path {
                    out.push_str(&visible_of_string(path));
                    out.push_str(":");
                }
                out.push_str(&line.to_string());
                out.push_str(":");
                out.push_str(&column.to_string());
                out.push_str(": ");
            }
            out.push_str(&visible_of_string(f.message));
        },
    },

    /// Calling a method/getter/bracket/slice/call on an `object` that lacks it.
    ObjectLacksMethod {
        fields: {
            /// Form (`"method"`, `"getter"`, `"bracket"`, `"call"`, `"slice"`).
            form: Symbol = "form",
            /// Optional object name (its `iota`'s name).
            object_name: Opt(Symbol) = "objectName",
            /// Optional method/getter name (`None` for `"bracket"` and `"call"`).
            name: Opt(Symbol) = "name",
        },
        render: |f, out| {
            if f.name.is_none() && !matches!(f.form.as_ascii(), Some("bracket" | "call")) {
                return false;
            }
            let lacks = if f.object_name.is_some() {
                ": it has"
            } else {
                " which has"
            };
            let push_obj = |out: &mut FlanStringAtomBuf| match f.object_name {
                Some(on) => {
                    out.push_char('`');
                    out.push_str(&content_of_string(on));
                    out.push_char('`');
                }
                None => out.push_str("an object"),
            };
            match f.form.as_ascii() {
                Some("getter") => {
                    out.push_str("Cannot get `.");
                    if let Some(n) = f.name {
                        push_member_name(out, n);
                    }
                    out.push_str("` of ");
                    push_obj(out);
                    out.push_str(lacks);
                    out.push_str(" no such getter.");
                }
                Some("bracket") => {
                    out.push_str("Cannot index ");
                    push_obj(out);
                    out.push_str(lacks);
                    out.push_str(" no method `op []`.");
                }
                Some("call") => {
                    out.push_str("Cannot call ");
                    push_obj(out);
                    out.push_str(lacks);
                    out.push_str(" no method `op ()`.");
                }
                Some("slice") => {
                    out.push_str("Cannot slice ");
                    push_obj(out);
                    out.push_str(lacks);
                    out.push_str(" no method `");
                    if let Some(n) = f.name {
                        out.push_str(&content_of_string(n));
                    }
                    out.push_str("`.");
                }
                _ => {
                    out.push_str("Cannot call `.");
                    if let Some(n) = f.name {
                        push_member_name(out, n);
                    }
                    out.push_str("()` on ");
                    push_obj(out);
                    out.push_str(lacks);
                    out.push_str(" no such method.");
                }
            }
        },
    },

    /// A binary operator received operands of mismatched classes.
    OperandClassesDiffer {
        fields: {
            /// Operator verb (e.g., `"add"`, `"multiply"`).
            verb: NonEmptyString = "verb",
            /// The left operand's class name.
            first_class_name: Symbol = "firstClassName",
            /// The right operand's class name.
            second_class_name: Symbol = "secondClassName",
        },
        render: |f, out| {
            out.push_str("Cannot ");
            out.push_str(&visible_of_string(f.verb));
            out.push_str(" a value of class `");
            out.push_str(&content_of_string(f.first_class_name));
            out.push_str("` and one of class `");
            out.push_str(&content_of_string(f.second_class_name));
            out.push_str("`.");
        },
    },

    /// An option cannot be combined with another option.
    OptionExcluded {
        fields: {
            /// Option subject (`"keyword"`, `"print"`, ...).
            subject: NonEmptySymbol = "subject",
            /// Option key name.
            key: Symbol = "key",
            /// Conflicting option description.
            other: String = "other",
        },
        render: |f, out| {
            out.push_str("Cannot use the ");
            push_opt_noun(out, f.subject);
            out.push_str(" `");
            out.push_str(&content_of_string(f.key));
            out.push_str("` with `");
            out.push_str(&visible_of_string(f.other));
            out.push_str("`.");
        },
    },

    /// A numeric option was negative.
    OptionNegative {
        fields: {
            /// Option subject (`"keyword"`, `"print"`, ...).
            subject: NonEmptySymbol = "subject",
            /// Option key name.
            key: Symbol = "key",
            /// Actual negative integer.
            value: Int = "value",
        },
        render: |f, out| {
            push_opt_start(out, f.subject);
            out.push_str(" `");
            out.push_str(&content_of_string(f.key));
            out.push_str("` must not be negative; got `");
            out.push_str(&f.value.to_string());
            out.push_str("`.");
        },
    },

    /// An option is not valid for the given format.
    OptionNotForFormat {
        fields: {
            /// Option subject (`"keyword"`, `"print"`, ...).
            subject: NonEmptySymbol = "subject",
            /// Option key name.
            key: Symbol = "key",
            /// Format name.
            format_name: Symbol = "formatName",
        },
        render: |f, out| {
            out.push_str("Cannot use the ");
            push_opt_noun(out, f.subject);
            out.push_str(" `");
            out.push_str(&content_of_string(f.key));
            out.push_str("` with the format `");
            out.push_str(&content_of_string(f.format_name));
            out.push_str("`.");
        },
    },

    /// An option value was not well-formed.
    OptionNotWellFormed {
        fields: {
            /// Option subject (`"keyword"`, `"print"`, ...).
            subject: NonEmptySymbol = "subject",
            /// Option key name.
            key: Symbol = "key",
            /// Expected shape description.
            expected: Opt(NonEmptyString) = "expected",
            /// Defect: a sentence, or a clause if there is no `expected`.
            why: NonEmptyString = "why",
        },
        render: |f, out| {
            let Some(expected) = f.expected else {
                out.push_str("Cannot use ");
                push_opt_noun(out, f.subject);
                out.push_str(" `");
                out.push_str(&content_of_string(f.key));
                out.push_str("`: ");
                out.push_str(&visible_of_string(f.why));
                return true;
            };
            push_opt_start(out, f.subject);
            out.push_str(" `");
            out.push_str(&content_of_string(f.key));
            out.push_str("` must be ");
            out.push_str(&visible_of_string(expected));
            out.push_str(": ");
            out.push_str(&visible_of_string(f.why));
        },
    },

    /// Unknown option keys were supplied.
    OptionUnknown {
        fields: {
            /// Option subject (`"keyword"`, `"print"`, ...).
            subject: NonEmptySymbol = "subject",
            /// Unknown option keys, in key order.
            keys: Symbols = "keys",
        },
        render: |f, out| {
            out.push_str("Unknown ");
            push_opt_noun(out, f.subject);
            if f.keys.len() != 1 {
                out.push_char('s');
            }
            out.push_str(": ");
            out.push_str(&flan_util::list_of(&f.keys, "and"));
            out.push_char('.');
        },
    },

    /// An option received a value of the wrong class.
    OptionWrongClass {
        fields: {
            /// Option subject (`"keyword"`, `"print"`, ...).
            subject: NonEmptySymbol = "subject",
            /// Option key name.
            key: Symbol = "key",
            /// Expected class names.
            expected: Symbols = "expected",
            /// Actual class name.
            class_name: Symbol = "className",
        },
        render: |f, out| {
            push_opt_start(out, f.subject);
            out.push_str(" `");
            out.push_str(&content_of_string(f.key));
            out.push_str("` must be ");
            push_classes(out, &f.expected);
            out.push_str("; got a value of class `");
            out.push_str(&content_of_string(f.class_name));
            out.push_str("`.");
        },
    },

    /// An option received a disallowed value.
    OptionWrongValue {
        fields: {
            /// Option subject (`"keyword"`, `"print"`, ...).
            subject: NonEmptySymbol = "subject",
            /// Option key name.
            key: Symbol = "key",
            /// Expected value description.
            expected: NonEmptyString = "expected",
            /// Actual value description.
            actual: NonEmptyString = "actual",
        },
        render: |f, out| {
            push_opt_start(out, f.subject);
            out.push_str(" `");
            out.push_str(&content_of_string(f.key));
            out.push_str("` must be ");
            out.push_str(&visible_of_string(f.expected));
            out.push_str("; got ");
            out.push_str(&visible_of_string(f.actual));
            out.push_char('.');
        },
    },

    /// Unknown print format name.
    PrintFormatUnknown {
        fields: {
            /// Unknown format name.
            name: Symbol = "name",
        },
        render: |f, out| {
            out.push_str("Unknown print format: `");
            out.push_str(&content_of_string(f.name));
            out.push_str("`.");
        },
    },

    /// Unknown print layout name.
    PrintLayoutUnknown {
        fields: {
            /// Unknown layout name.
            name: Symbol = "name",
        },
        render: |f, out| {
            out.push_str("Unknown print layout: `");
            out.push_str(&content_of_string(f.name));
            out.push_str("`.");
        },
    },

    /// A syntactic part (such as an `if` test) had the wrong class.
    PartWrongClass {
        fields: {
            /// Part description (lowercase initial; capitalized in message).
            part: NonEmptyString = "part",
            /// Expected class names.
            expected: Symbols = "expected",
            /// Actual value's class name.
            class_name: Symbol = "className",
        },
        render: |f, out| {
            let mut cap = FlanStringAtomBuf::new();
            let mut cps = f.part.code_points();
            if let Some(first_cp) = cps.next() {
                if let Some(ch) = char::from_u32(first_cp) {
                    cap.push_char(ch.to_ascii_uppercase());
                } else {
                    let _ = cap.push_code_point(first_cp);
                }
                for cp in cps {
                    let _ = cap.push_code_point(cp);
                }
            }
            out.push_str(&visible_of_string(&cap.into_atom()));
            out.push_str(" must be ");
            push_classes(out, &f.expected);
            out.push_str("; got a value of class `");
            out.push_str(&content_of_string(f.class_name));
            out.push_str("`.");
        },
    },

    /// A quant unit cannot be written in `format_name`.
    QuantUnitNotWritable {
        fields: {
            /// Non-empty format name (e.g., `"fval1"`).
            format_name: NonEmptySymbol = "formatName",
            /// The offending quant unit.
            unit: Symbol = "unit",
        },
        render: |f, out| {
            out.push_str("Cannot write the quant unit `");
            out.push_str(&content_of_string(f.unit));
            out.push_str("` as ");
            push_format_name(out, f.format_name);
            out.push_str(".");
        },
    },

    /// Indexing a record with a key that is neither `Symbol` nor `String`.
    RecordKeyWrongClass {
        fields: {
            /// Actual key's class name.
            class_name: Symbol = "className",
        },
        render: |f, out| {
            out.push_str("Record key must be a `Symbol` or a `String`; got a value of class `");
            out.push_str(&content_of_string(f.class_name));
            out.push_str("`.");
        },
    },

    /// Attempted I/O on a closed stream.
    StreamClosed {
        fields: {
            /// Optional stream name (`stdout`, `stderr`).
            object_name: Opt(Symbol) = "objectName",
            /// `"input"` or `"output"`.
            kind: Symbol = "kind",
        },
        render: |f, out| {
            let is_input = f.kind.as_ascii() == Some("input");
            out.push_str(if is_input {
                "Cannot read from "
            } else {
                "Cannot write to "
            });
            match f.object_name {
                Some(name) => {
                    out.push_char('`');
                    out.push_str(&content_of_string(name));
                    out.push_char('`');
                }
                None => out.push_str(if is_input {
                    "an input stream"
                } else {
                    "an output stream"
                }),
            }
            out.push_str(": it is closed.");
        },
    },

    /// Writing to an output stream failed (`StreamWriteFailed`).
    StreamWriteFailed {
        fields: {
            /// Output stream name (e.g. `stdout`, `stderr`, or a file path), if
            /// known.
            object_name: Opt(Symbol) = "objectName",
            /// Non-empty host error code or reason (e.g. `EBADF`, `ENOSPC`).
            why: NonEmptyString = "why",
        },
        render: |f, out| {
            out.push_str("Cannot write to ");
            if let Some(name) = f.object_name {
                out.push_str("`");
                out.push_str(&content_of_string(name));
                out.push_str("`");
            } else {
                out.push_str("an output stream");
            }
            out.push_str(": ");
            out.push_str(&visible_of_string(f.why));
            out.push_str(".");
        },
    },

    /// A `symbol` or record key exceeded [`MAX_SYMBOL_LENGTH`] code points.
    SymbolTooLong {
        fields: {
            /// The maximum permitted code-point length.
            max: Int = "max",
        },
        render: |f, out| {
            out.push_str("`symbol` too long: more than ");
            out.push_str(&f.max.to_string());
            out.push_str(" code points.");
        },
    },

    /// A pickle or hash tag cannot be written in `format_name`.
    TagNotWritable {
        fields: {
            /// Non-empty format name (e.g., `"fval1"`).
            format_name: NonEmptySymbol = "formatName",
            /// Non-empty tag kind (`"pickle"` or `"hash"`).
            kind: NonEmptySymbol = "kind",
            /// The offending tag.
            tag: Symbol = "tag",
        },
        render: |f, out| {
            out.push_str("Cannot write the ");
            out.push_str(&content_of_string(f.kind));
            out.push_str(" tag `");
            out.push_str(&content_of_string(f.tag));
            out.push_str("` as ");
            push_format_name(out, f.format_name);
            out.push_str(".");
        },
    },

    /// A `throw`'s `cause` keyword argument was not an `Error`.
    ThrowCauseNotError {
        ends_run: true,
        fields: {
            /// Actual value's class name.
            class_name: Symbol = "className",
        },
        render: |f, out| {
            out.push_str("The `cause` of a `throw` must be an `Error`; got a value of class `");
            out.push_str(&content_of_string(f.class_name));
            out.push_str("`.");
        },
    },

    /// Unknown keyword arguments were passed to a `throw`.
    ThrowKeywordUnknown {
        ends_run: true,
        fields: {
            /// Unexpected keyword names, in key order.
            keys: Symbols = "keys",
        },
        render: |f, out| {
            out.push_str(if f.keys.len() == 1 {
                "Cannot use keyword "
            } else {
                "Cannot use keywords "
            });
            out.push_str(&flan_util::list_of(&f.keys, "and"));
            out.push_str(" in a `throw`: it takes only `cause` and `stack`.");
        },
    },

    /// A `throw`'s `stack` keyword argument was not an `Array`.
    ThrowStackNotArray {
        ends_run: true,
        fields: {
            /// Actual value's class name.
            class_name: Symbol = "className",
        },
        render: |f, out| {
            out.push_str("The `stack` of a `throw` must be an `Array`; got a value of class `");
            out.push_str(&content_of_string(f.class_name));
            out.push_str("`.");
        },
    },

    /// A `throw`'s `stack` array was not a well-formed array of stack frames.
    ThrowStackNotWellFormed {
        ends_run: true,
        fields: {
            /// Non-empty explanation, a clause.
            why: NonEmptyString = "why",
        },
        render: |f, out| {
            out.push_str("Cannot use the `stack` of a `throw`: ");
            out.push_str(&visible_of_string(f.why));
        },
    },

    /// A `blob` would exceed [`MAX_BLOB_LENGTH`] bytes.
    BlobTooLong {
        ends_run: true,
        fields: {
            /// The maximum permitted `blob` length.
            max: Int = "max",
        },
        render: |f, out| {
            out.push_str("Blob too long: more than ");
            out.push_str(&f.max.to_string());
            out.push_str(" bytes.");
        },
    },

    /// A `border` palette entry was used without a finite column `width`.
    BorderWithoutWidth {
        fields: {},
        render: |_f, out| {
            out.push_str(
                "Cannot use a `border` palette entry without a print option `width` of a number of columns.",
            );
        },
    },

    /// A `throw` was given a value of the wrong class.
    ThrowWrongValue {
        ends_run: true,
        fields: {
            /// Actual value's class name.
            class_name: Symbol = "className",
            /// Whether this was the braced form `throw { ... }`.
            braced: Boolean = "braced",
        },
        render: |f, out| {
            out.push_str("Cannot throw a value of class `");
            out.push_str(&content_of_string(f.class_name));
            out.push_str("`: ");
            if f.braced {
                out.push_str("the problem of a braced `throw` must be a pickle.");
            } else {
                out.push_str("a `throw` takes an `Error` or a pickle.");
            }
        },
    },

    /// Unknown symbolic `width` option.
    WidthUnknown {
        fields: {
            /// Option subject (`@print`, `@keyword`, ...).
            subject: NonEmptySymbol = "subject",
            /// Unknown width symbol.
            name: Symbol = "name",
        },
        render: |f, out| {
            out.push_str("Unknown ");
            push_opt_word(out, f.subject);
            out.push_str("width: `");
            out.push_str(&content_of_string(f.name));
            out.push_str("`.");
        },
    },

    /// Reference to an unbound variable.
    UnboundVariable {
        fields: {
            /// Variable reference text.
            reference: String = "reference",
            /// Optional source span of the unbound reference.
            span: Opt(Span) = "span",
        },
        render: |f, out| {
            let _ = &f.span;
            out.push_str("Unbound variable: `");
            out.push_str(&visible_of_string(f.reference));
            out.push_char('`');
            out.push_str(unbound_hint(f.reference));
            out.push_char('.');
        },
    },

    /// Printing a string containing an unpaired surrogate.
    UnpairedSurrogateNotPrintable {
        fields: {},
        render: |_f, out| {
            out.push_str("Cannot print a string with an unpaired surrogate.");
        },
    },

    /// Non-optional function produced `void`.
    VoidResult {
        fields: {},
        render: |_f, out| {
            out.push_str("Cannot return `void` from this function.");
        },
    },

    /// Read of a class's variable before the class's construction, or its static
    /// initialization, has assigned it, or an assignment of it by other code before then.
    VariableNotAssigned {
        ends_run: true,
        fields: {
            /// The variable's name, as the message shows it.
            reference: String = "reference",
            /// Whether it is an assignment, and not a read.
            is_assignment: Opt(Boolean) = "assignment",
            /// Whether it is a member class's name.
            is_member_class: Opt(Boolean) = "memberClass",
            /// Whether it is a static variable.
            is_static: Opt(Boolean) = "static",
        },
        render: |f, out| {
            let is_static = f.is_static == Some(true);
            let (word, verb) = match (f.is_member_class == Some(true), is_static) {
                (false, false) => ("instance variable", "assigned"),
                (false, true) => ("static variable", "assigned"),
                (true, false) => ("member class", "made"),
                (true, true) => ("static member class", "made"),
            };
            let is_assignment = f.is_assignment == Some(true);
            out.push_str(if is_assignment {
                "Cannot assign "
            } else {
                "Cannot use "
            });
            out.push_str(word);
            out.push_str(" `");
            out.push_str(&visible_of_string(f.reference));
            out.push_str("` before it is ");
            out.push_str(if is_assignment { "initialized" } else { verb });
            out.push_char('.');
        },
    },

    /// Expression produced `void` where a value was required.
    VoidUsed {
        fields: {
            /// Description of the required-value position.
            use_desc: NonEmptyString = "use",
        },
        render: |f, out| {
            out.push_str("Cannot use an expression which produces `void` as ");
            out.push_str(&visible_of_string(f.use_desc));
            out.push_char('.');
        },
    },

    /// Text exceeded the implementation's maximum string length in UTF-16 code units.
    TextTooLong {
        ends_run: true,
        fields: {
            /// Maximum string length in UTF-16 code units.
            max: Int = "max",
        },
        render: |f, out| {
            out.push_str("Text too long: more than ");
            out.push_str(&f.max.to_string());
            out.push_str(" UTF-16 code units.");
        },
    },

    /// Writing a value exceeded the format's maximum nesting depth.
    WrittenTooDeep {
        ends_run: true,
        fields: {
            /// The maximum permitted nesting depth.
            max: Int = "max",
        },
        render: |f, out| {
            out.push_str("Cannot write the value: nesting too deep: more than ");
            out.push_str(&f.max.to_string());
            out.push_str(" levels.");
        },
    },

    /// Writing a value non-incrementally exceeded the implementation's maximum
    /// string length in UTF-16 code units.
    WrittenTooLong {
        ends_run: true,
        fields: {
            /// Maximum string length in UTF-16 code units.
            max: Int = "max",
        },
        render: |f, out| {
            out.push_str("Cannot write the value: its text would be more than ");
            out.push_str(&f.max.to_string());
            out.push_str(" UTF-16 code units.");
        },
    },

    /// Using an object or class before construction/initialization completed.
    ObjectNotReady {
        ends_run: true,
        fields: {
            /// Class name.
            class_name: Symbol = "className",
            /// Whether static class initialization is incomplete.
            is_static: Opt(Boolean) = "static",
        },
        render: |f, out| {
            if f.is_static == Some(true) {
                out.push_str("Cannot use class `");
                out.push_str(&content_of_string(f.class_name));
                out.push_str("` before its initialization is complete.");
            } else {
                out.push_str("Cannot use an object of class `");
                out.push_str(&content_of_string(f.class_name));
                out.push_str("` before its construction is complete.");
            }
        },
    },

    /// Command-line option missing its required value.
    CommandOptionNeedsValue {
        fields: {
            /// Option spelling.
            option: String = "option",
            /// Description of needed value.
            needs: NonEmptyString = "needs",
        },
        render: |f, out| {
            out.push_char('`');
            out.push_str(&content_of_string(f.option));
            out.push_str("` needs ");
            out.push_str(&visible_of_string(f.needs));
            out.push_char('.');
        },
    },

    /// Command-line option given an invalid choice.
    CommandOptionNotAChoice {
        fields: {
            /// Option spelling.
            option: String = "option",
            /// Supplied value.
            value: String = "value",
            /// Allowed choices.
            choices: Strings = "choices",
        },
        render: |f, out| {
            let _ = f.value;
            out.push_char('`');
            out.push_str(&content_of_string(f.option));
            out.push_str("` takes ");
            push_word_list(out, &f.choices, "or");
            out.push_char('.');
        },
    },

    /// Command-line option given more than once.
    CommandOptionRepeated {
        fields: {
            /// Option spelling.
            option: String = "option",
        },
        render: |f, out| {
            out.push_str("Cannot repeat `");
            out.push_str(&content_of_string(f.option));
            out.push_str("`.");
        },
    },

    /// Command-line option given a value when it takes none (or only specific choices).
    CommandOptionTakesNoValue {
        fields: {
            /// Option spelling.
            option: String = "option",
            /// Optional allowed value choices.
            choices: Opt(Strings) = "choices",
        },
        render: |f, out| {
            out.push_char('`');
            out.push_str(&content_of_string(f.option));
            match f.choices {
                None => out.push_str("` takes no value."),
                Some(choices) => {
                    out.push_str("` takes no value,");
                    for c in &choices[..choices.len() - 1] {
                        out.push_str(" `");
                        out.push_str(&content_of_string(c));
                        out.push_str("`,");
                    }
                    out.push_str(" or `");
                    out.push_str(&content_of_string(choices[choices.len() - 1]));
                    out.push_str("`.");
                }
            }
        },
    },

    /// Unknown command-line option.
    CommandOptionUnknown {
        fields: {
            /// Unrecognized argument text.
            arg: NonEmptyString = "arg",
        },
        render: |f, out| {
            out.push_str("Unknown option: ");
            out.push_str(&content_of_string(f.arg));
        },
    },

    /// Two mutually exclusive command-line options combined.
    CommandOptionsConflict {
        fields: {
            /// First option.
            option1: String = "option1",
            /// Second option.
            option2: String = "option2",
        },
        render: |f, out| {
            out.push_str("Cannot combine `");
            out.push_str(&content_of_string(f.option1));
            out.push_str("` with `");
            out.push_str(&content_of_string(f.option2));
            out.push_str("`.");
        },
    },

    /// Vat ended by its controller.
    EndedByController {
        fields: {},
        render: |_f, out| {
            out.push_str("The vat was ended by its controller.");
        },
    },

    /// Vat ended by `Ctrl-C` in an interactive session, in the middle of a call.
    EndedByInterrupt {
        fields: {},
        render: |_f, out| {
            out.push_str("The vat was ended by an interrupt.");
        },
    },

    /// Child vat exited with a status code.
    Exited {
        fields: {
            /// Exit status.
            status: Int = "status",
        },
        render: |f, out| {
            out.push_str("The vat's program called `exit` with status ");
            out.push_str(&f.status.to_string());
            out.push_char('.');
        },
    },

    /// Failed to open a file.
    FileOpenFailed {
        fields: {
            /// Optional reason.
            why: Opt(NonEmptyString) = "why",
        },
        render: |f, out| {
            match f.why {
                None => out.push_str("Cannot open file."),
                Some(w) => {
                    out.push_str("Cannot open file: ");
                    out.push_str(&visible_of_string(w));
                    out.push_char('.');
                }
            }
        },
    },

    /// Failed to tell what is at a path.
    FileStatFailed {
        fields: {
            /// Optional reason.
            why: Opt(NonEmptyString) = "why",
        },
        render: |f, out| {
            match f.why {
                None => out.push_str("Cannot get file status."),
                Some(w) => {
                    out.push_str("Cannot get file status: ");
                    out.push_str(&visible_of_string(w));
                    out.push_char('.');
                }
            }
        },
    },

    /// Standard FVJ1 pickle tag given an invalid payload.
    Fvj1PayloadInvalid {
        fields: {
            /// Standard pickle tag.
            tag: Symbol = "tag",
            /// Payload problem sentence.
            detail: NonEmptyString = "detail",
        },
        render: |f, out| {
            out.push_str("Cannot write a pickle tagged `");
            out.push_str(&content_of_string(f.tag));
            out.push_str("` as FVJ1: ");
            out.push_str(&visible_of_string(f.detail));
        },
    },

    /// Quant unit has no FVJ1 encoding.
    Fvj1QuantUnitUnsupported {
        fields: {
            /// Unsupported quant unit.
            unit: Symbol = "unit",
            /// Supported quant units.
            units: Symbols = "units",
        },
        render: |f, out| {
            out.push_str("Cannot write a `quant` with the unit `");
            out.push_str(&content_of_string(f.unit));
            out.push_str("` as FVJ1: FVJ1 has a form only for ");
            push_word_list(out, &f.units, "and");
            out.push_char('.');
        },
    },

    /// Quant value is not an `Int` when writing FVJ1.
    Fvj1QuantValueNotInt {
        fields: {
            /// Quant unit.
            unit: Symbol = "unit",
            /// Actual value's class name.
            class_name: Symbol = "className",
        },
        render: |f, out| {
            out.push_str("Cannot write a `quant` with the unit `");
            out.push_str(&content_of_string(f.unit));
            out.push_str("` as FVJ1: expected an `Int`; got a value of class `");
            out.push_str(&content_of_string(f.class_name));
            out.push_str("`.");
        },
    },

    /// Pickle tag collides with FVJ1's quant tag form.
    Fvj1TagIsQuantForm {
        fields: {
            /// Conflicting pickle tag.
            tag: Symbol = "tag",
            /// Corresponding quant unit.
            unit: Symbol = "unit",
        },
        render: |f, out| {
            out.push_str("Cannot write a pickle tagged `");
            out.push_str(&content_of_string(f.tag));
            out.push_str("` as FVJ1: the tag is FVJ1's form of a `quant`, written `#quant(");
            out.push_str(&content_of_string(f.unit));
            out.push_str(": <int>)`.");
        },
    },

    /// Pickle tag collides with a reserved FVJ1 standard type tag.
    Fvj1TagIsStandardType {
        fields: {
            /// Conflicting pickle tag.
            tag: Symbol = "tag",
        },
        render: |f, out| {
            out.push_str("Cannot write a pickle tagged `");
            out.push_str(&content_of_string(f.tag));
            out.push_str("` as FVJ1: the tag conflicts with an FVJ1 standard type.");
        },
    },

    /// Callback given to a higher-order function/method returned an invalid result.
    GivenFunctionResult {
        fields: {
            /// Callee kind (`method` or `function`).
            callee: Symbol = "callee",
            /// Method or function name.
            name: Symbol = "name",
            /// Expected result description.
            expected: NonEmptyString = "expected",
            /// Actual result description.
            actual: NonEmptyString = "actual",
        },
        render: |f, out| {
            out.push_str("The result of the function given to ");
            push_call(out, f.callee, f.name);
            out.push_str(" must be ");
            out.push_str(&visible_of_string(f.expected));
            out.push_str("; got ");
            out.push_str(&visible_of_string(f.actual));
            out.push_char('.');
        },
    },

    /// Unknown hash algorithm name.
    HashAlgorithmUnknown {
        fields: {
            /// Algorithm name.
            algorithm: Symbol = "algorithm",
        },
        render: |f, out| {
            out.push_str("Unknown hash algorithm: `");
            out.push_str(&content_of_string(f.algorithm));
            out.push_str("`.");
        },
    },

    /// Input stream read past a mark's byte limit.
    MarkLimitExceeded {
        fields: {
            /// Byte limit.
            limit: Int = "limit",
        },
        render: |f, out| {
            out.push_str("Cannot read past a mark's limit of ");
            out.push_str(&f.limit.to_string());
            if *f.limit == BigInt::from(1u8) {
                out.push_str(" byte.");
            } else {
                out.push_str(" bytes.");
            }
        },
    },

    /// Attempted to rewind to a released stream mark.
    MarkReleased {
        fields: {},
        render: |_f, out| {
            out.push_str("Cannot rewind to a released mark.");
        },
    },

    /// Class cannot be instantiated with `new`.
    NotConstructable {
        fields: {
            /// Class name.
            class_name: Symbol = "className",
        },
        render: |f, out| {
            out.push_str("Cannot make an instance of class `");
            out.push_str(&content_of_string(f.class_name));
            out.push_str("` with `new`.");
        },
    },

    /// Subclass attempted to override a `final` method.
    MethodNotOverridable {
        fields: {
            /// Subclass name.
            class_name: Symbol = "className",
            /// Method name.
            name: Symbol = "name",
            /// Superclass name.
            superclass_name: Symbol = "superclassName",
            /// Whether the method is static.
            is_static: Opt(Boolean) = "static",
        },
        render: |f, out| {
            out.push_str("Cannot override final ");
            if f.is_static == Some(true) {
                out.push_str("static ");
            }
            out.push_str("method `");
            push_lone_name(out, f.name);
            out.push_str("` of class `");
            out.push_str(&content_of_string(f.superclass_name));
            out.push_str("` in class `");
            out.push_str(&content_of_string(f.class_name));
            out.push_str("`.");
        },
    },

    /// Attempted to reap a vat that is not a child of this vat.
    NotAChildVat {
        fields: {},
        render: |_f, out| {
            out.push_str("Cannot reap a vat which is not one of this vat's children.");
        },
    },

    /// Attempted to extend a final or sealed class.
    NotExtendable {
        fields: {
            /// Class name.
            class_name: Symbol = "className",
            /// Whether the class is sealed rather than final.
            sealed: Opt(Boolean) = "sealed",
        },
        render: |f, out| {
            out.push_str("Cannot extend class `");
            out.push_str(&content_of_string(f.class_name));
            if f.sealed == Some(true) {
                out.push_str("`: it is sealed.");
            } else {
                out.push_str("`: it is final.");
            }
        },
    },

    /// Value's class cannot be hashed with the requested algorithm.
    NotHashable {
        fields: {
            /// Value's class name.
            class_name: Symbol = "className",
            /// Hash algorithm name.
            algorithm: Symbol = "algorithm",
        },
        render: |f, out| {
            out.push_str("Cannot hash a value of class `");
            out.push_str(&content_of_string(f.class_name));
            out.push_str("` with `");
            out.push_str(&content_of_string(f.algorithm));
            out.push_str("`.");
        },
    },

    /// Generic read failure.
    ReadFailed {
        fields: {
            /// Non-empty failure reason.
            why: NonEmptyString = "why",
        },
        render: |f, out| {
            out.push_str("Cannot read: ");
            out.push_str(&visible_of_string(f.why));
            out.push_char('.');
        },
    },

    /// Unknown read split name.
    ReadSplitUnknown {
        fields: {
            /// Split name.
            name: Symbol = "name",
        },
        render: |f, out| {
            out.push_str("Unknown read split: `");
            out.push_str(&content_of_string(f.name));
            out.push_str("`.");
        },
    },

    /// Slice bound is not an `Int`.
    SliceBoundNotInt {
        fields: {
            /// Bound name (`start` or `end`).
            bound: NonEmptySymbol = "bound",
            /// Actual value's class name.
            class_name: Symbol = "className",
        },
        render: |f, out| {
            out.push_str("Slice ");
            out.push_str(&content_of_string(f.bound));
            out.push_str(" must be an `Int`; got a value of class `");
            out.push_str(&content_of_string(f.class_name));
            out.push_str("`.");
        },
    },

    /// Slice end is less than its start.
    SliceEndBeforeStart {
        fields: {
            /// Start index.
            start: Int = "start",
            /// End index.
            end: Int = "end",
        },
        render: |f, out| {
            out.push_str("Slice end must not be less than its start (`");
            out.push_str(&f.start.to_string());
            out.push_str("`); got `");
            out.push_str(&f.end.to_string());
            out.push_str("`.");
        },
    },

    /// Slice start is negative.
    SliceStartNegative {
        fields: {
            /// Negative start index.
            start: Int = "start",
        },
        render: |f, out| {
            out.push_str("Slice start must not be negative; got `");
            out.push_str(&f.start.to_string());
            out.push_str("`.");
        },
    },

    /// A string or name with a split surrogate pair cannot be hashed under
    /// `algorithm`.
    SplitSurrogatePairNotHashable {
        fields: {
            /// Hash algorithm name (e.g., `"fid1"`).
            algorithm: Symbol = "algorithm",
        },
        render: |f, out| {
            out.push_str("Cannot hash a string with a split surrogate pair with `");
            out.push_str(&content_of_string(f.algorithm));
            out.push_str("`.");
        },
    },

    /// A string or name with a split surrogate pair cannot be written in
    /// `format_name`.
    SplitSurrogatePairNotWritable {
        fields: {
            /// Non-empty format name (e.g., `"json"` or `"fvj1"`).
            format_name: NonEmptySymbol = "formatName",
        },
        render: |f, out| {
            out.push_str("Cannot write a string with a split surrogate pair as ");
            push_format_name(out, f.format_name);
            out.push_char('.');
        },
    },

    /// `.reader()` called on a non-rewindable stream.
    StreamNotRewindable {
        fields: {},
        render: |_f, out| {
            out.push_str(
                "Method `.reader()` needs a `RewindableInputStream`: wrap the stream with `new RewindableInputStream(stream)`, or use `.readToEnd()`.",
            );
        },
    },

    /// Input stream read failure.
    StreamReadFailed {
        fields: {
            /// Optional named stream (`stdin`).
            object_name: Opt(Symbol) = "objectName",
            /// Failure reason.
            why: NonEmptyString = "why",
        },
        render: |f, out| {
            out.push_str("Cannot read from ");
            match f.object_name {
                None => out.push_str("an input stream"),
                Some(name) => {
                    out.push_char('`');
                    out.push_str(&content_of_string(name));
                    out.push_char('`');
                }
            }
            out.push_str(": ");
            out.push_str(&visible_of_string(f.why));
            out.push_char('.');
        },
    },

    /// Input stream or reader read after a read was stopped.
    StreamReadStopped {
        fields: {
            /// Optional named stream.
            object_name: Opt(Symbol) = "objectName",
            /// Stream kind (`reader` or `rewindable`).
            kind: Symbol = "kind",
        },
        render: |f, out| {
            let what = if f.kind.as_ascii() == Some("reader") {
                "this reader"
            } else {
                "this rewindable stream"
            };
            out.push_str("Cannot read from ");
            out.push_str(what);
            if let Some(name) = f.object_name {
                out.push_str(" of `");
                out.push_str(&content_of_string(name));
                out.push_char('`');
            }
            out.push_str(": a read of it was stopped. Make a new one.");
        },
    },

    /// `super` call to a method not on the superclass.
    SuperLacksMethod {
        fields: {
            /// Superclass name.
            class_name: Symbol = "className",
            /// Method or getter name.
            name: Symbol = "name",
        },
        render: |f, out| {
            out.push_str("Cannot call `super.");
            if let Some(getter_name) = f.name.strip_prefix("get ") {
                push_member_name(out, &getter_name);
            } else {
                push_member_name(out, f.name);
                out.push_str("()");
            }
            out.push_str("`: class `");
            out.push_str(&content_of_string(f.class_name));
            out.push_str("` has no such method.");
        },
    },

    /// Template `.interpolate()` piece/hole count mismatch.
    TemplateHoleCount {
        fields: {
            /// Number of pieces.
            pieces: Int = "pieces",
            /// Number of holes.
            holes: Int = "holes",
        },
        render: |f, out| {
            out.push_str("Method `.interpolate()` needs one more piece than holes; got ");
            out.push_str(&f.pieces.to_string());
            out.push_str(" and ");
            out.push_str(&f.holes.to_string());
            out.push_char('.');
        },
    },

    /// Template `array` directive received an array with a hole.
    TemplateArrayHasHole {
        fields: {
            /// 1-based template hole number.
            template_hole: Int = "templateHole",
            /// Index of the first hole.
            hole: Int = "hole",
        },
        render: |f, out| {
            out.push_str("Template hole ");
            out.push_str(&f.template_hole.to_string());
            out.push_str(": keyword `array` needs an `array` with no holes; index ");
            out.push_str(&f.hole.to_string());
            out.push_str(" is a hole.");
        },
    },

    /// Template `array` directive's `map` returned `void`.
    TemplateArrayMapVoid {
        fields: {
            /// 1-based template hole number.
            template_hole: Int = "templateHole",
            /// Element index.
            index: Int = "index",
        },
        render: |f, out| {
            out.push_str("Template hole ");
            out.push_str(&f.template_hole.to_string());
            out.push_str(": keyword `array`'s `map` must give a value; got `void` for index ");
            out.push_str(&f.index.to_string());
            out.push_char('.');
        },
    },

    /// Template `array` directive received a non-Array value.
    TemplateArrayNotArray {
        fields: {
            /// 1-based template hole number.
            template_hole: Int = "templateHole",
            /// Actual value's class name.
            class_name: Symbol = "className",
        },
        render: |f, out| {
            out.push_str("Template hole ");
            out.push_str(&f.template_hole.to_string());
            out.push_str(": keyword `array` needs an `Array`; got a value of class `");
            out.push_str(&content_of_string(f.class_name));
            out.push_str("`.");
        },
    },

    /// Template literal piece contains an invalid escape sequence.
    TemplateEscapeNotWellFormed {
        fields: {
            /// 0-based piece index.
            piece: Int = "piece",
            /// Explanation sentence.
            why: NonEmptyString = "why",
        },
        render: |f, out| {
            out.push_str("Template piece ");
            out.push_str(&f.piece.to_string());
            out.push_str(" has an invalid escape: ");
            out.push_str(&visible_of_string(f.why));
        },
    },

    /// Unknown keyword arguments on a template hole or directive.
    TemplateKeywordUnknown {
        fields: {
            /// 1-based template hole number.
            template_hole: Int = "templateHole",
            /// Optional directive name.
            directive: Opt(Symbol) = "directive",
            /// Unknown keyword names, in key order.
            keys: Symbols = "keys",
        },
        render: |f, out| {
            out.push_str("Template hole ");
            out.push_str(&f.template_hole.to_string());
            out.push_str(": ");
            match f.directive {
                None => out.push_str("a hole without a directive"),
                Some(d) => {
                    out.push_str("directive `");
                    out.push_str(&content_of_string(d));
                    out.push_char('`');
                }
            }
            out.push_str(if f.keys.len() == 1 {
                " does not take the keyword argument "
            } else {
                " does not take the keyword arguments "
            });
            out.push_str(&flan_util::list_of(&f.keys, "and"));
            out.push_char('.');
        },
    },

    /// Template `maxWidth` is less than `minWidth`.
    TemplateMaxBelowMin {
        fields: {
            /// 1-based template hole number.
            template_hole: Int = "templateHole",
            /// Minimum width.
            min: Int = "min",
            /// Maximum width.
            max: Int = "max",
        },
        render: |f, out| {
            out.push_str("Template hole ");
            out.push_str(&f.template_hole.to_string());
            out.push_str(": keyword argument `maxWidth` must not be less than `minWidth` (`");
            out.push_str(&f.min.to_string());
            out.push_str("`); got `");
            out.push_str(&f.max.to_string());
            out.push_str("`.");
        },
    },

    /// Template `quote` directive received a non-String value.
    TemplateQuoteNotString {
        fields: {
            /// 1-based template hole number.
            template_hole: Int = "templateHole",
            /// Actual value's class name.
            class_name: Symbol = "className",
        },
        render: |f, out| {
            out.push_str("Template hole ");
            out.push_str(&f.template_hole.to_string());
            out.push_str(": directive `quote` needs a `String` or a `Char`; got a value of class `");
            out.push_str(&content_of_string(f.class_name));
            out.push_str("`.");
        },
    },

    /// Unknown template directive name.
    TemplateUnknownDirective {
        fields: {
            /// 1-based template hole number.
            template_hole: Int = "templateHole",
            /// Directive name.
            directive: Symbol = "directive",
        },
        render: |f, out| {
            out.push_str("Template hole ");
            out.push_str(&f.template_hole.to_string());
            out.push_str(": unknown directive `");
            out.push_str(&content_of_string(f.directive));
            out.push_str("`.");
        },
    },

    /// Call into a vat which is itself waiting on a call into another.
    VatBlocked {
        fields: {},
        render: |_f, out| {
            out.push_str("Cannot call into a vat which is waiting on a call of its own.");
        },
    },

    /// Operation attempted on an ended vat.
    VatEnded {
        fields: {
            /// Reason sentence.
            reason: NonEmptyString = "reason",
        },
        render: |f, out| {
            out.push_str("The vat has ended: ");
            out.push_str(&visible_of_string(f.reason));
        },
    },

    /// Attempted to initialize a vat twice.
    VatAlreadyInitialized {
        fields: {},
        render: |_f, out| {
            out.push_str("Cannot initialize a vat twice.");
        },
    },

    /// Vat initialization failed.
    VatInitFailed {
        fields: {},
        render: |_f, out| {
            out.push_str("The vat's initialization did not complete.");
        },
    },

    /// Attempted to reap a vat that has not ended.
    VatNotEnded {
        fields: {},
        render: |_f, out| {
            out.push_str("Cannot reap a vat which has not ended.");
        },
    },
}

fn lookup_catalog(tag: &FlanStringAtom) -> Option<&'static CatalogEntry> {
    let tag_str = tag.as_ascii()?;
    let name = tag_str
        .strip_prefix(PROBLEM_TAG_PREFIX)?
        .strip_suffix(PROBLEM_TAG_SUFFIX)?;
    CATALOG.iter().find(|entry| entry.name == name)
}

/// Returns whether `tag` names a catalog problem whose message carries its own
/// location (for example `core.problem.NotWellFormed@1`), so an error report
/// omits any outer span location.
pub fn is_self_located_tag(tag: &FlanStringAtom) -> bool {
    lookup_catalog(tag).is_some_and(|e| e.self_located)
}

/// Renders a problem pickle's catalog message from its payload facts, in WTF-8
/// (preserving unpaired surrogates).
///
/// Returns `None` if `problem` is not a known `core.problem.<Name>@1` problem,
/// its payload is not a `record`, or any required or present field is missing
/// or of the wrong kind. Callers implementing `core:errors`'s `messageOf()`
/// fall back to the pickle's compact `debug` form on `None`.
pub fn render_problem_message(problem: &FabricPickle) -> Option<FlanStringAtom> {
    let entry = lookup_catalog(problem.tag())?;
    let Value::Record(record) = problem.payload() else {
        return None;
    };
    let mut out = FlanStringAtomBuf::new();
    if (entry.render)(record, &mut out) {
        Some(out.into_atom())
    } else {
        None
    }
}

#[derive(Clone, Debug)]
struct RuntimeErrorInner {
    problem: FabricPickle,
    span: Option<Span>,
    ends_run: bool,
}

/// A runtime error carrying a problem [`FabricPickle`] (either a catalog
/// `core.problem.<Name>@1` problem or an arbitrary thrown pickle) and an
/// optional source [`Span`].
///
/// The payload is boxed so `Result<T, RuntimeError>` stays small on the stack
/// (16 bytes for `Result<bool, RuntimeError>`).
#[derive(Clone, Debug)]
pub struct RuntimeError {
    inner: Box<RuntimeErrorInner>,
}

impl RuntimeError {
    /// Creates a runtime error from a typed catalog [`Problem`], returning an
    /// error instead of panicking if any field exceeds data-model or catalog
    /// limits.
    pub fn try_new(problem: Problem) -> Result<Self, ProblemError> {
        Ok(Self::from_pickle(problem.try_into_pickle()?))
    }

    /// Creates a runtime error for a system-raised [`FabricPickle`], deriving
    /// `ends_run` from the catalog when the tag is a known system problem.
    ///
    /// User `throw` statements must use [`RuntimeError::thrown`] instead so
    /// thrown pickles never end the run.
    pub fn from_pickle(problem: FabricPickle) -> Self {
        let ends_run = lookup_catalog(problem.tag()).is_some_and(|e| e.ends_run);
        Self {
            inner: Box::new(RuntimeErrorInner {
                problem,
                span: None,
                ends_run,
            }),
        }
    }

    /// Creates a runtime error for a user-thrown [`FabricPickle`].
    ///
    /// A thrown value never ends the run, even if its tag matches a system
    /// catalog problem that ends the run when raised by the runtime. Whether
    /// the error is self-located still follows the pickle's tag.
    pub fn thrown(problem: FabricPickle) -> Self {
        Self {
            inner: Box::new(RuntimeErrorInner {
                problem,
                span: None,
                ends_run: false,
            }),
        }
    }

    /// Marks this error as ending the run even when its catalog problem does
    /// not (for example, a syntax error raised past an implementation limit,
    /// or an engine stack overflow).
    pub fn ending_run(mut self) -> Self {
        self.inner.ends_run = true;
        self
    }

    /// Attaches `span` if this error does not already carry one and `span` is
    /// non-empty (carries at least one of `path`, `start`, or `length`).
    pub fn with_span(mut self, span: Span) -> Self {
        self.set_span(span);
        self
    }

    /// Does what [`Self::with_span`] does, in place.
    pub fn set_span(&mut self, span: Span) {
        if self.inner.span.is_none()
            && (span.path.is_some() || span.start.is_some() || span.length.is_some())
        {
            self.inner.span = Some(span);
        }
    }

    /// Replaces this error's span with `span` (for relocating an error that
    /// arose inside system Flan to the program's call site, or clearing it if
    /// there is no non-built-in frame).
    pub fn with_replaced_span(mut self, span: Option<Span>) -> Self {
        self.inner.span = span;
        self
    }

    /// Creates a `SymbolTooLong` error for [`MAX_SYMBOL_LENGTH`].
    pub fn symbol_too_long() -> Self {
        Self::try_new(Problem::SymbolTooLong {
            max: BigInt::from(MAX_SYMBOL_LENGTH),
        })
        .expect("MAX_SYMBOL_LENGTH fits within MAX_INT_BITS")
    }

    /// Creates an `ArrayTooLong` error for [`MAX_ARRAY_LENGTH`].
    pub fn array_too_long() -> Self {
        Self::try_new(Problem::ArrayTooLong {
            max: BigInt::from(MAX_ARRAY_LENGTH),
        })
        .expect("MAX_ARRAY_LENGTH fits within MAX_INT_BITS")
    }

    /// Creates a `BlobTooLong` error for [`MAX_BLOB_LENGTH`].
    pub fn blob_too_long() -> Self {
        Self::try_new(Problem::BlobTooLong {
            max: BigInt::from(MAX_BLOB_LENGTH),
        })
        .expect("MAX_BLOB_LENGTH fits within MAX_INT_BITS")
    }

    /// Creates an `IntTooLarge` error for [`MAX_INT_BITS`].
    pub fn int_too_large() -> Self {
        Self::try_new(Problem::IntTooLarge {
            max: BigInt::from(MAX_INT_BITS),
        })
        .expect("MAX_INT_BITS fits within MAX_INT_BITS")
    }

    /// Returns the underlying problem [`FabricPickle`].
    pub fn problem(&self) -> &FabricPickle {
        &self.inner.problem
    }

    /// Returns the optional source [`Span`].
    pub fn span(&self) -> Option<&Span> {
        self.inner.span.as_ref()
    }

    /// Returns whether this error ends the run (cannot be caught by `try`).
    pub fn ends_run(&self) -> bool {
        self.inner.ends_run
    }

    /// Returns whether this error's catalog problem carries its own location,
    /// so no outer span should be prefixed when reporting it.
    pub fn is_self_located(&self) -> bool {
        lookup_catalog(self.inner.problem.tag()).is_some_and(|e| e.self_located)
    }

    /// Returns whether this error's catalog problem is about how a call was
    /// made (`ArgCount`, `ArgsUnpaired`, `KeywordMissing`, or
    /// `KeywordUnknown`), matching JS `ProblemCatalog.isOfCall()`.
    pub fn is_of_call(&self) -> bool {
        lookup_catalog(self.inner.problem.tag()).is_some_and(|e| {
            matches!(
                e.name,
                "ArgCount" | "ArgsUnpaired" | "KeywordMissing" | "KeywordUnknown"
            )
        })
    }

    /// Renders this error's catalog message from its pickle payload in WTF-8,
    /// or `None` if the pickle is not a well-formed catalog problem (in which
    /// case hosts format it via `flan_fval1::message_of` into its compact
    /// `debug` form).
    pub fn message(&self) -> Option<FlanStringAtom> {
        render_problem_message(&self.inner.problem)
    }

    /// Formats the error's outer span location by `locator`, that of the source
    /// whose path is `source_path` (or `<path>@<start>+<length>` when `locator` is
    /// `None` or the span isn't in it), returning `None` for self-located problems
    /// or errors without a span.
    pub fn format_location(
        &self,
        locator: Option<&LineLocator<'_>>,
        source_path: Option<&FlanStringAtom>,
    ) -> Option<String> {
        if self.is_self_located() {
            return None;
        }
        let span = self.inner.span.as_ref()?;
        if span.path.is_none() && span.start.is_none() && span.length.is_none() {
            return None;
        }
        format_span_location(locator, source_path, span).filter(|loc| !loc.is_empty())
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use flan_util::{FlanStringAtom, LineLocator, Span};
    use num_bigint::BigInt;

    use super::{
        CATALOG, MAX_COMPARE_DEPTH, MAX_INT_BITS, MAX_SYMBOL_LENGTH, Problem, ProblemError,
        RuntimeError, render_problem_message,
    };
    use crate::pickle::FabricPickle;
    use crate::record::FabricRecord;
    use crate::value::Value;

    #[test]
    fn renders_catalog_problems_from_payload_and_preserves_surrogates() {
        let classes = RuntimeError::try_new(Problem::ComparedClassesDiffer {
            first_class_name: FlanStringAtom::from("Point"),
            second_class_name: FlanStringAtom::from("Int"),
        })
        .unwrap();
        assert_eq!(
            classes.problem().tag().as_ascii(),
            Some("core.problem.ComparedClassesDiffer@1")
        );
        assert!(!classes.ends_run());
        assert!(!classes.is_self_located());
        assert_eq!(
            classes
                .message()
                .as_ref()
                .and_then(FlanStringAtom::as_ascii),
            Some("Cannot compare a value of class `Point` with one of class `Int`.")
        );

        let with_span = classes.with_span(Span {
            path: Some("program".into()),
            start: Some(0),
            length: Some(6),
        });
        assert_eq!(
            with_span.format_location(Some(&LineLocator::new("1 == 1.0")), Some(&"program".into())),
            Some("program:1:1-6".to_string())
        );

        // Non-graphic code points and unpaired surrogates in symbol facts are
        // escaped per `MessageText.contentOf()`.
        let lone_lead = FlanStringAtom::from_code_points([0x1b, 0x9b, 0x2028, 0xd800]).unwrap();
        let units = RuntimeError::try_new(Problem::ComparedUnitsDiffer {
            first: lone_lead,
            second: FlanStringAtom::from("s"),
        })
        .unwrap();
        assert_eq!(
            units.message().as_ref().and_then(FlanStringAtom::as_ascii),
            Some("Cannot compare quants of different units: `\\e\\u{9b,2028,d800}`, `s`.")
        );

        // Int facts accept negative values and arbitrary bignums from payloads.
        let huge: BigInt = "1000000000000000000000000000000".parse().unwrap();
        let mut neg_map = BTreeMap::new();
        neg_map.insert(FlanStringAtom::from("max"), Value::int(-1));
        let neg_pickle = FabricPickle::new(
            "core.problem.SymbolTooLong@1",
            Value::Record(FabricRecord::from_map(neg_map).unwrap()),
        )
        .unwrap();
        assert_eq!(
            render_problem_message(&neg_pickle)
                .as_ref()
                .and_then(FlanStringAtom::as_ascii),
            Some("`symbol` too long: more than -1 code points.")
        );

        let huge_err = RuntimeError::try_new(Problem::SymbolTooLong { max: huge }).unwrap();
        assert_eq!(
            huge_err
                .message()
                .as_ref()
                .and_then(FlanStringAtom::as_ascii),
            Some("`symbol` too long: more than 1000000000000000000000000000000 code points.")
        );

        let sym = RuntimeError::symbol_too_long();
        assert!(!sym.ends_run());
        assert_eq!(
            sym.message().as_ref().and_then(FlanStringAtom::as_ascii),
            Some(format!("`symbol` too long: more than {MAX_SYMBOL_LENGTH} code points.").as_str())
        );

        let deep = RuntimeError::try_new(Problem::ComparedTooDeep {
            max: BigInt::from(MAX_COMPARE_DEPTH),
        })
        .unwrap();
        assert!(deep.ends_run());
        assert_eq!(
            deep.message().as_ref().and_then(FlanStringAtom::as_ascii),
            Some("Cannot compare the values: nesting too deep: more than 512 levels.")
        );

        let hole = RuntimeError::try_new(Problem::ArgsHaveHole {
            index: BigInt::from(2),
        })
        .unwrap();
        assert_eq!(
            hole.message().as_ref().and_then(FlanStringAtom::as_ascii),
            Some("Arguments must not have holes; index 2 is a hole.")
        );

        let not_wf = RuntimeError::try_new(Problem::NotWellFormed {
            format_name: Some(FlanStringAtom::from("fval1")),
            message: FlanStringAtom::from("Expected a value."),
            path: Some(FlanStringAtom::from("input.fval1")),
            line: Some(BigInt::from(2)),
            column: Some(BigInt::from(5)),
        })
        .unwrap()
        .with_span(Span {
            path: None,
            start: Some(0),
            length: Some(1),
        });
        assert!(not_wf.is_self_located());
        // Self-located problems do not get an outer span prefix.
        assert_eq!(
            not_wf.format_location(Some(&LineLocator::new("x")), Some(&"program".into())),
            None
        );

        let arg_err = RuntimeError::try_new(Problem::ArgWrongClass {
            callee: FlanStringAtom::from("method"),
            name: FlanStringAtom::from("repeat"),
            index: BigInt::from(1),
            expected: vec![FlanStringAtom::from("Int")],
            class_name: FlanStringAtom::from("String"),
        })
        .unwrap();
        assert_eq!(
            arg_err
                .message()
                .as_ref()
                .and_then(FlanStringAtom::as_ascii),
            Some("Argument 1 of `.repeat()` must be an `Int`; got a value of class `String`.")
        );

        let tag_err = RuntimeError::try_new(Problem::TagNotWritable {
            format_name: FlanStringAtom::from("fval1"),
            kind: FlanStringAtom::from("pickle"),
            tag: FlanStringAtom::from("BadTag"),
        })
        .unwrap();
        assert_eq!(
            tag_err
                .message()
                .as_ref()
                .and_then(FlanStringAtom::as_ascii),
            Some("Cannot write the pickle tag `BadTag` as FVAL1.")
        );

        let unbound = RuntimeError::try_new(Problem::UnboundVariable {
            reference: FlanStringAtom::from("iota"),
            span: None,
        })
        .unwrap();
        assert_eq!(
            unbound
                .message()
                .as_ref()
                .and_then(FlanStringAtom::as_ascii),
            Some("Unbound variable: `iota`; make an `iota` with `intrinsics.iota()`.")
        );

        let unit_err = RuntimeError::try_new(Problem::QuantUnitNotWritable {
            format_name: FlanStringAtom::from("fval1"),
            unit: FlanStringAtom::from("bad unit"),
        })
        .unwrap();
        assert_eq!(
            unit_err
                .message()
                .as_ref()
                .and_then(FlanStringAtom::as_ascii),
            Some("Cannot write the quant unit `bad unit` as FVAL1.")
        );

        let write_deep = RuntimeError::try_new(Problem::WrittenTooDeep {
            max: BigInt::from(512),
        })
        .unwrap();
        assert!(write_deep.ends_run());
        assert_eq!(
            write_deep
                .message()
                .as_ref()
                .and_then(FlanStringAtom::as_ascii),
            Some("Cannot write the value: nesting too deep: more than 512 levels.")
        );

        // `StreamWriteFailed` renders with and without `objectName`.
        let write_named = RuntimeError::try_new(Problem::StreamWriteFailed {
            object_name: Some(FlanStringAtom::from("stdout")),
            why: FlanStringAtom::from("EBADF"),
        })
        .unwrap();
        assert!(!write_named.ends_run());
        assert_eq!(
            write_named
                .message()
                .as_ref()
                .and_then(FlanStringAtom::as_ascii),
            Some("Cannot write to `stdout`: EBADF.")
        );
        let write_anon = RuntimeError::try_new(Problem::StreamWriteFailed {
            object_name: None,
            why: FlanStringAtom::from("ENOSPC"),
        })
        .unwrap();
        assert_eq!(
            write_anon
                .message()
                .as_ref()
                .and_then(FlanStringAtom::as_ascii),
            Some("Cannot write to an output stream: ENOSPC.")
        );

        // `Throw*` catalog problems all end the run and render verbatim.
        let throw_unbraced = RuntimeError::try_new(Problem::ThrowWrongValue {
            class_name: FlanStringAtom::from("Int"),
            braced: false,
        })
        .unwrap();
        assert!(throw_unbraced.ends_run());
        assert_eq!(
            throw_unbraced
                .message()
                .as_ref()
                .and_then(FlanStringAtom::as_ascii),
            Some("Cannot throw a value of class `Int`: a `throw` takes an `Error` or a pickle.")
        );
        let throw_braced = RuntimeError::try_new(Problem::ThrowWrongValue {
            class_name: FlanStringAtom::from("Error"),
            braced: true,
        })
        .unwrap();
        assert!(throw_braced.ends_run());
        assert_eq!(
            throw_braced
                .message()
                .as_ref()
                .and_then(FlanStringAtom::as_ascii),
            Some(
                "Cannot throw a value of class `Error`: the problem of a braced `throw` must be a pickle."
            )
        );
        let throw_cause = RuntimeError::try_new(Problem::ThrowCauseNotError {
            class_name: FlanStringAtom::from("Int"),
        })
        .unwrap();
        assert!(throw_cause.ends_run());
        assert_eq!(
            throw_cause
                .message()
                .as_ref()
                .and_then(FlanStringAtom::as_ascii),
            Some("The `cause` of a `throw` must be an `Error`; got a value of class `Int`.")
        );
        let throw_stack = RuntimeError::try_new(Problem::ThrowStackNotArray {
            class_name: FlanStringAtom::from("Int"),
        })
        .unwrap();
        assert!(throw_stack.ends_run());
        assert_eq!(
            throw_stack
                .message()
                .as_ref()
                .and_then(FlanStringAtom::as_ascii),
            Some("The `stack` of a `throw` must be an `Array`; got a value of class `Int`.")
        );
        let throw_wf = RuntimeError::try_new(Problem::ThrowStackNotWellFormed {
            why: FlanStringAtom::from("it has a hole at index 0."),
        })
        .unwrap();
        assert!(throw_wf.ends_run());
        assert_eq!(
            throw_wf
                .message()
                .as_ref()
                .and_then(FlanStringAtom::as_ascii),
            Some("Cannot use the `stack` of a `throw`: it has a hole at index 0.")
        );
        let throw_kw = RuntimeError::try_new(Problem::ThrowKeywordUnknown {
            keys: vec![FlanStringAtom::from("foo")],
        })
        .unwrap();
        assert!(throw_kw.ends_run());
        assert_eq!(
            throw_kw
                .message()
                .as_ref()
                .and_then(FlanStringAtom::as_ascii),
            Some("Cannot use keyword `foo` in a `throw`: it takes only `cause` and `stack`.")
        );
        let throw_kws = RuntimeError::try_new(Problem::ThrowKeywordUnknown {
            keys: vec![FlanStringAtom::from("aa"), FlanStringAtom::from("zz")],
        })
        .unwrap();
        assert_eq!(
            throw_kws
                .message()
                .as_ref()
                .and_then(FlanStringAtom::as_ascii),
            Some(
                "Cannot use keywords `aa` and `zz` in a `throw`: it takes only `cause` and `stack`."
            )
        );

        // Fallible construction never panics on oversized symbols, oversized ints,
        // or empty required strings.
        let over_sym = FlanStringAtom::from("a".repeat(MAX_SYMBOL_LENGTH + 1));
        assert_eq!(
            RuntimeError::try_new(Problem::ComparedClassesDiffer {
                first_class_name: over_sym,
                second_class_name: FlanStringAtom::from("Int"),
            })
            .unwrap_err(),
            ProblemError::SymbolTooLong
        );
        let over_int = BigInt::from(1u8) << MAX_INT_BITS;
        assert_eq!(
            RuntimeError::try_new(Problem::SymbolTooLong { max: over_int }).unwrap_err(),
            ProblemError::IntTooLarge
        );
        assert_eq!(
            RuntimeError::try_new(Problem::StreamWriteFailed {
                object_name: None,
                why: FlanStringAtom::empty(),
            })
            .unwrap_err(),
            ProblemError::EmptyField("why")
        );
        assert_eq!(
            RuntimeError::try_new(Problem::NotWellFormed {
                format_name: None,
                message: FlanStringAtom::empty(),
                path: None,
                line: None,
                column: None,
            })
            .unwrap_err(),
            ProblemError::EmptyField("message")
        );
        assert_eq!(
            RuntimeError::try_new(Problem::QuantUnitNotWritable {
                format_name: FlanStringAtom::empty(),
                unit: FlanStringAtom::from("m"),
            })
            .unwrap_err(),
            ProblemError::EmptyField("formatName")
        );
        assert_eq!(
            RuntimeError::try_new(Problem::TagNotWritable {
                format_name: FlanStringAtom::from("fval1"),
                kind: FlanStringAtom::empty(),
                tag: FlanStringAtom::from("BadTag"),
            })
            .unwrap_err(),
            ProblemError::EmptyField("kind")
        );
    }

    #[test]
    fn falls_back_on_unknown_pickles_and_malformed_facts_and_supports_ends_run_override() {
        let missing = FabricPickle::new(
            "core.problem.SymbolTooLong@1",
            Value::Record(FabricRecord::empty()),
        )
        .unwrap();
        assert_eq!(render_problem_message(&missing), None);

        let mut bad_kind = BTreeMap::new();
        bad_kind.insert(FlanStringAtom::from("max"), Value::string("1024"));
        let wrong_kind = FabricPickle::new(
            "core.problem.SymbolTooLong@1",
            Value::Record(FabricRecord::from_map(bad_kind).unwrap()),
        )
        .unwrap();
        assert_eq!(render_problem_message(&wrong_kind), None);

        // Wrong optional field kind -> None.
        let mut bad_opt = BTreeMap::new();
        bad_opt.insert(FlanStringAtom::from("message"), Value::string("bad"));
        bad_opt.insert(FlanStringAtom::from("line"), Value::string("1"));
        let wrong_opt = FabricPickle::new(
            "core.problem.NotWellFormed@1",
            Value::Record(FabricRecord::from_map(bad_opt).unwrap()),
        )
        .unwrap();
        assert_eq!(render_problem_message(&wrong_opt), None);

        // `NotWellFormed` with `line` but no `column` falls back to compact debug.
        let mut line_no_col = BTreeMap::new();
        line_no_col.insert(FlanStringAtom::from("message"), Value::string("Oops."));
        line_no_col.insert(FlanStringAtom::from("line"), Value::int(1));
        let no_col_pickle = FabricPickle::new(
            "core.problem.NotWellFormed@1",
            Value::Record(FabricRecord::from_map(line_no_col).unwrap()),
        )
        .unwrap();
        assert_eq!(render_problem_message(&no_col_pickle), None);

        // Empty required non-empty strings/symbols fall back to None.
        let mut empty_msg = BTreeMap::new();
        empty_msg.insert(FlanStringAtom::from("message"), Value::string(""));
        let empty_msg_pickle = FabricPickle::new(
            "core.problem.NotWellFormed@1",
            Value::Record(FabricRecord::from_map(empty_msg).unwrap()),
        )
        .unwrap();
        assert_eq!(render_problem_message(&empty_msg_pickle), None);

        let mut empty_fmt = BTreeMap::new();
        empty_fmt.insert(
            FlanStringAtom::from("formatName"),
            Value::symbol("").unwrap(),
        );
        empty_fmt.insert(FlanStringAtom::from("unit"), Value::symbol("m").unwrap());
        let empty_fmt_pickle = FabricPickle::new(
            "core.problem.QuantUnitNotWritable@1",
            Value::Record(FabricRecord::from_map(empty_fmt).unwrap()),
        )
        .unwrap();
        assert_eq!(render_problem_message(&empty_fmt_pickle), None);

        let mut empty_kind = BTreeMap::new();
        empty_kind.insert(
            FlanStringAtom::from("formatName"),
            Value::symbol("fval1").unwrap(),
        );
        empty_kind.insert(FlanStringAtom::from("kind"), Value::symbol("").unwrap());
        empty_kind.insert(FlanStringAtom::from("tag"), Value::symbol("x").unwrap());
        let empty_kind_pickle = FabricPickle::new(
            "core.problem.TagNotWritable@1",
            Value::Record(FabricRecord::from_map(empty_kind).unwrap()),
        )
        .unwrap();
        assert_eq!(render_problem_message(&empty_kind_pickle), None);

        // Non-record payload -> None.
        let non_rec = FabricPickle::new("core.problem.SymbolTooLong@1", Value::int(1024)).unwrap();
        assert_eq!(render_problem_message(&non_rec), None);

        // Arbitrary user-thrown pickle.
        let mut oops = BTreeMap::new();
        oops.insert(FlanStringAtom::from("x"), Value::int(1));
        let user_pickle = FabricPickle::new(
            "my.Oops@1",
            Value::Record(FabricRecord::from_map(oops).unwrap()),
        )
        .unwrap();
        let err = RuntimeError::from_pickle(user_pickle).ending_run();
        assert_eq!(err.message(), None);
        assert!(err.ends_run());

        // A user-thrown pickle never ends the run, even when its tag matches a
        // system problem that ends the run when raised by the runtime.
        let mut limit_map = BTreeMap::new();
        limit_map.insert(FlanStringAtom::from("max"), Value::int(1));
        let limit_pickle = FabricPickle::new(
            "core.problem.ArrayTooLong@1",
            Value::Record(FabricRecord::from_map(limit_map).unwrap()),
        )
        .unwrap();
        let raised = RuntimeError::from_pickle(limit_pickle.clone());
        assert!(raised.ends_run());
        let thrown = RuntimeError::thrown(limit_pickle);
        assert!(!thrown.ends_run());
        assert!(!thrown.is_self_located());
        assert_eq!(
            thrown.message().as_ref().and_then(FlanStringAtom::as_ascii),
            Some("Array too long: more than 1 elements.")
        );

        // A span record with invalid fields drops those fields instead of
        // rejecting the whole problem, and preserves unpaired surrogates in path.
        let mut bad_span = BTreeMap::new();
        bad_span.insert(FlanStringAtom::from("start"), Value::int(-1));
        bad_span.insert(FlanStringAtom::from("length"), Value::string("bad"));
        let mut bad_path = flan_util::FlanStringAtomBuf::new();
        bad_path.push_str("a");
        bad_path.push_code_point(0xd800).unwrap();
        bad_span.insert(
            FlanStringAtom::from("path"),
            Value::string(bad_path.into_atom()),
        );
        let mut unbound_facts = BTreeMap::new();
        unbound_facts.insert(FlanStringAtom::from("reference"), Value::string("a"));
        unbound_facts.insert(
            FlanStringAtom::from("span"),
            Value::Record(FabricRecord::from_map(bad_span).unwrap()),
        );
        let unbound_pickle = FabricPickle::new(
            "core.problem.UnboundVariable@1",
            Value::Record(FabricRecord::from_map(unbound_facts).unwrap()),
        )
        .unwrap();
        assert_eq!(
            render_problem_message(&unbound_pickle)
                .as_ref()
                .and_then(FlanStringAtom::as_ascii),
            Some("Unbound variable: `a`.")
        );

        // Non-record `span` still falls back.
        let mut non_rec_span = BTreeMap::new();
        non_rec_span.insert(FlanStringAtom::from("reference"), Value::string("a"));
        non_rec_span.insert(FlanStringAtom::from("span"), Value::int(1));
        let non_rec_pickle = FabricPickle::new(
            "core.problem.UnboundVariable@1",
            Value::Record(FabricRecord::from_map(non_rec_span).unwrap()),
        )
        .unwrap();
        assert_eq!(render_problem_message(&non_rec_pickle), None);

        // Missing conditional fields and empty filled strings/lists fall back.
        let mut arg_no_name = BTreeMap::new();
        arg_no_name.insert(
            FlanStringAtom::from("callee"),
            Value::symbol("method").unwrap(),
        );
        arg_no_name.insert(FlanStringAtom::from("min"), Value::int(1));
        arg_no_name.insert(FlanStringAtom::from("actual"), Value::int(2));
        let arg_no_name_pickle = FabricPickle::new(
            "core.problem.ArgCount@1",
            Value::Record(FabricRecord::from_map(arg_no_name).unwrap()),
        )
        .unwrap();
        assert_eq!(render_problem_message(&arg_no_name_pickle), None);

        let mut wf_no_col = BTreeMap::new();
        wf_no_col.insert(FlanStringAtom::from("line"), Value::int(1));
        wf_no_col.insert(FlanStringAtom::from("message"), Value::string("Oops."));
        let wf_no_col_pickle = FabricPickle::new(
            "core.problem.NotWellFormed@1",
            Value::Record(FabricRecord::from_map(wf_no_col).unwrap()),
        )
        .unwrap();
        assert_eq!(render_problem_message(&wf_no_col_pickle), None);

        let mut obj_no_name = BTreeMap::new();
        obj_no_name.insert(
            FlanStringAtom::from("form"),
            Value::symbol("getter").unwrap(),
        );
        obj_no_name.insert(
            FlanStringAtom::from("objectName"),
            Value::symbol("o").unwrap(),
        );
        let obj_no_name_pickle = FabricPickle::new(
            "core.problem.ObjectLacksMethod@1",
            Value::Record(FabricRecord::from_map(obj_no_name).unwrap()),
        )
        .unwrap();
        assert_eq!(render_problem_message(&obj_no_name_pickle), None);

        let mut empty_part = BTreeMap::new();
        empty_part.insert(FlanStringAtom::from("part"), Value::string(""));
        empty_part.insert(
            FlanStringAtom::from("expected"),
            Value::Array(
                crate::array::FabricArray::from_values(vec![Value::symbol("Boolean").unwrap()])
                    .unwrap(),
            ),
        );
        empty_part.insert(
            FlanStringAtom::from("className"),
            Value::symbol("Int").unwrap(),
        );
        let empty_part_pickle = FabricPickle::new(
            "core.problem.PartWrongClass@1",
            Value::Record(FabricRecord::from_map(empty_part).unwrap()),
        )
        .unwrap();
        assert_eq!(render_problem_message(&empty_part_pickle), None);

        let mut empty_expected = BTreeMap::new();
        empty_expected.insert(
            FlanStringAtom::from("callee"),
            Value::symbol("method").unwrap(),
        );
        empty_expected.insert(FlanStringAtom::from("name"), Value::symbol("f").unwrap());
        empty_expected.insert(FlanStringAtom::from("index"), Value::int(1));
        empty_expected.insert(
            FlanStringAtom::from("expected"),
            Value::Array(crate::array::FabricArray::from_values(vec![]).unwrap()),
        );
        empty_expected.insert(
            FlanStringAtom::from("className"),
            Value::symbol("Int").unwrap(),
        );
        let empty_expected_pickle = FabricPickle::new(
            "core.problem.ArgWrongClass@1",
            Value::Record(FabricRecord::from_map(empty_expected).unwrap()),
        )
        .unwrap();
        assert_eq!(render_problem_message(&empty_expected_pickle), None);

        // Initial capitalization in `PartWrongClass` is ASCII-only (`ß`, `é`,
        // `𐐨` stay unchanged; `a` becomes `A`).
        for (part, expected_prefix) in [
            ("ß", "ß must be a `String`; got a value of class `Int`."),
            (
                "élan",
                "élan must be a `String`; got a value of class `Int`.",
            ),
            ("𐐨x", "𐐨x must be a `String`; got a value of class `Int`."),
            ("arg", "Arg must be a `String`; got a value of class `Int`."),
        ] {
            let mut m = BTreeMap::new();
            m.insert(FlanStringAtom::from("part"), Value::string(part));
            m.insert(
                FlanStringAtom::from("expected"),
                Value::Array(
                    crate::array::FabricArray::from_values(vec![Value::symbol("String").unwrap()])
                        .unwrap(),
                ),
            );
            m.insert(
                FlanStringAtom::from("className"),
                Value::symbol("Int").unwrap(),
            );
            let p = FabricPickle::new(
                "core.problem.PartWrongClass@1",
                Value::Record(FabricRecord::from_map(m).unwrap()),
            )
            .unwrap();
            assert_eq!(render_problem_message(&p), Some(expected_prefix.into()));
        }

        // Format name uppercasing is ASCII-only (`ßfval1` -> `ßFVAL1`).
        let mut fmt_map = BTreeMap::new();
        fmt_map.insert(
            FlanStringAtom::from("formatName"),
            Value::symbol("ßfval1").unwrap(),
        );
        fmt_map.insert(FlanStringAtom::from("unit"), Value::symbol("px").unwrap());
        let fmt_pickle = FabricPickle::new(
            "core.problem.QuantUnitNotWritable@1",
            Value::Record(FabricRecord::from_map(fmt_map).unwrap()),
        )
        .unwrap();
        assert_eq!(
            render_problem_message(&fmt_pickle),
            Some("Cannot write the quant unit `px` as ßFVAL1.".into())
        );

        // Split surrogate pair problems render as expected and reject empty `formatName`.
        let split_hash = RuntimeError::try_new(Problem::SplitSurrogatePairNotHashable {
            algorithm: FlanStringAtom::from("fid1"),
        })
        .unwrap();
        assert_eq!(
            split_hash
                .message()
                .as_ref()
                .and_then(FlanStringAtom::as_ascii),
            Some("Cannot hash a string with a split surrogate pair with `fid1`.")
        );
        let split_write_json = RuntimeError::try_new(Problem::SplitSurrogatePairNotWritable {
            format_name: FlanStringAtom::from("json"),
        })
        .unwrap();
        assert_eq!(
            split_write_json
                .message()
                .as_ref()
                .and_then(FlanStringAtom::as_ascii),
            Some("Cannot write a string with a split surrogate pair as JSON.")
        );
        let split_write_fvj1 = RuntimeError::try_new(Problem::SplitSurrogatePairNotWritable {
            format_name: FlanStringAtom::from("fvj1"),
        })
        .unwrap();
        assert_eq!(
            split_write_fvj1
                .message()
                .as_ref()
                .and_then(FlanStringAtom::as_ascii),
            Some("Cannot write a string with a split surrogate pair as FVJ1.")
        );
        let mut empty_fmt = BTreeMap::new();
        empty_fmt.insert(
            FlanStringAtom::from("formatName"),
            Value::symbol("").unwrap(),
        );
        let empty_fmt_pickle = FabricPickle::new(
            "core.problem.SplitSurrogatePairNotWritable@1",
            Value::Record(FabricRecord::from_map(empty_fmt).unwrap()),
        )
        .unwrap();
        assert_eq!(render_problem_message(&empty_fmt_pickle), None);
    }

    /// Gets the quoted texts at the start of some JavaScript, joined, where a `+` joins them.
    fn js_text(mut js: &str) -> String {
        let mut text = String::new();
        loop {
            js = js.trim_start();
            let quote = js.chars().next().expect("a text begins");
            assert!(quote == '\'' || quote == '`', "not a text: {js:.40}");
            let (part, rest) = js[1..].split_once(quote).expect("the text ends");
            text.push_str(part);
            match rest.trim_start().strip_prefix('+') {
                Some(after) => js = after,
                None => return text,
            }
        }
    }

    /// The catalog of the JavaScript implementation is read from its source, in which each problem's
    /// entry begins with its name and its fields: `['VatNotMade', 'path:string why:string+',`.
    #[test]
    fn declares_the_problems_and_fields_which_the_javascript_catalog_does() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../flan-js/error/export/ProblemCatalog.js"
        );
        let js = std::fs::read_to_string(path).expect("the JavaScript catalog can be read");
        let (_, arg_fields) = js.split_once("const argFields =").expect("it's there");
        let arg_fields = js_text(arg_fields);
        let js_entries: BTreeMap<&str, Vec<String>> = js
            .split("\n      ['")
            .skip(1)
            .map(|entry| {
                let (name, rest) = entry.split_once("',").expect("a name ends");
                let fields = js_text(rest).replace("${argFields}", &arg_fields);
                let mut fields: Vec<_> = fields.split_whitespace().map(str::to_string).collect();
                fields.sort();
                (name, fields)
            })
            .collect();

        let entries: BTreeMap<&str, Vec<String>> = CATALOG
            .iter()
            .map(|entry| {
                let fields = entry.fields.iter().map(|(key, kinds)| {
                    let (mark, kind) = match kinds {
                        ["Opt", kind] => ("?", *kind),
                        [kind] => ("", *kind),
                        other => panic!("not a field's kinds: {other:?}"),
                    };
                    let kind = match kind {
                        "Int" => "int",
                        "Symbol" => "symbol",
                        "String" => "string",
                        "Boolean" => "boolean",
                        "Span" => "span",
                        // A list may never be empty.
                        "Symbols" => "symbols+",
                        "Strings" => "strings+",
                        "NonEmptySymbol" => "symbol+",
                        "NonEmptyString" => "string+",
                        other => panic!("no such kind: {other}"),
                    };
                    format!("{key}{mark}:{kind}")
                });
                let mut fields: Vec<_> = fields.collect();
                fields.sort();
                (entry.name, fields)
            })
            .collect();

        assert_eq!(entries.len(), CATALOG.len());
        for (name, fields) in &entries {
            assert_eq!(Some(fields), js_entries.get(name), "the fields of `{name}`");
        }
        assert!(entries.keys().eq(js_entries.keys()), "the same problems");
    }
}
