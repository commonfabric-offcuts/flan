//! System problems and runtime errors raised by data-model, format, and
//! runtime operations.
//!
//! Each catalog problem is declared once in `define_problems!` with its name
//! (`core.problem.<Name>@1`), whether it ends the run, whether its message
//! carries its own location, its payload fields, and its WTF-8 message
//! template. Message rendering always reads from the problem's
//! [`FabricPickle`] payload via [`render_problem_message`], so a raised error's
//! message and `core:errors`'s `messageOf()` cannot disagree.

use std::collections::BTreeMap;

use flan_util::{
    Span, Wtf8Buf, Wtf8String, content_of_wtf8, format_span_location, name_text_of_wtf8,
    visible_of_wtf8,
};
use num_bigint::BigInt;

use crate::array::{ArrayItem, FabricArray};
use crate::pickle::FabricPickle;
use crate::record::FabricRecord;
use crate::value::{FabricInt, FabricSymbol, Value};

/// Maximum length of a `symbol` (or record key), in Unicode code points.
pub const MAX_SYMBOL_LENGTH: usize = 1024;

/// Maximum nesting depth for value equality and ordering traversals.
pub const MAX_COMPARE_DEPTH: usize = 512;

/// Maximum length of an `array`, holes included (`2^32 - 1`).
pub const MAX_ARRAY_LENGTH: usize = u32::MAX as usize;

/// Maximum bit length of an `int`'s magnitude (`2^19` bits).
pub const MAX_INT_BITS: u64 = 524_288;

const PROBLEM_TAG_PREFIX: &str = "core.problem.";
const PROBLEM_TAG_SUFFIX: &str = "@1";

struct CatalogEntry {
    name: &'static str,
    ends_run: bool,
    self_located: bool,
    render: fn(&FabricRecord, &mut Wtf8Buf) -> bool,
}

fn value_as_int(v: &Value) -> Option<&BigInt> {
    match v {
        Value::Int(n) => Some(n.as_bigint()),
        _ => None,
    }
}

fn value_as_symbol(v: &Value) -> Option<&Wtf8String> {
    match v {
        Value::Symbol(s) => Some(s.as_wtf8()),
        _ => None,
    }
}

fn value_as_string(v: &Value) -> Option<&Wtf8String> {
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

fn value_as_symbols(v: &Value) -> Option<Vec<&Wtf8String>> {
    let Value::Array(arr) = v else {
        return None;
    };
    let mut out = Vec::with_capacity(arr.size());
    for item in arr.items() {
        match item {
            ArrayItem::Value {
                value: Value::Symbol(s),
                ..
            } => out.push(s.as_wtf8()),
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
    path: Option<&'a Wtf8String>,
    start: Option<u64>,
    length: Option<u64>,
}

fn value_as_span(v: &Value) -> Option<ExtractedSpan<'_>> {
    let Value::Record(rec) = v else {
        return None;
    };
    let path = match rec.get(&Wtf8String::from("path")) {
        Some(Value::String(s)) => Some(s),
        _ => None,
    };
    let start = match rec.get(&Wtf8String::from("start")) {
        Some(Value::Int(n)) => u64::try_from(n.as_bigint())
            .ok()
            .filter(|&x| x <= MAX_SAFE_SPAN_INT),
        _ => None,
    };
    let length = match rec.get(&Wtf8String::from("length")) {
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
        map.insert(Wtf8String::from("path"), Value::string(p));
    }
    if let Some(s) = span.start {
        map.insert(Wtf8String::from("start"), Value::int(s));
    }
    if let Some(l) = span.length {
        map.insert(Wtf8String::from("length"), Value::int(l));
    }
    Value::Record(FabricRecord::from_map(map).expect("span keys are short ASCII identifiers"))
}

fn push_format_name(out: &mut Wtf8Buf, s: &Wtf8String) {
    let mut upper = Wtf8Buf::new();
    for cp in s.code_points() {
        if let Some(ch) = char::from_u32(cp) {
            for u in ch.to_uppercase() {
                upper.push_char(u);
            }
        } else {
            let _ = upper.push_code_point(cp);
        }
    }
    out.push_str(&content_of_wtf8(&upper.into_string()));
}

fn push_member_name(out: &mut Wtf8Buf, name: &Wtf8String) {
    out.push_str(&name_text_of_wtf8(name));
}

fn push_classes(out: &mut Wtf8Buf, names: &[&Wtf8String]) {
    for (i, c) in names.iter().enumerate() {
        if i != 0 {
            out.push_str(" or ");
        }
        let article = if matches!(c.as_bytes().first(), Some(b'A' | b'E' | b'I' | b'O' | b'U')) {
            "an `"
        } else {
            "a `"
        };
        out.push_str(article);
        out.push_str(&content_of_wtf8(c));
        out.push_char('`');
    }
}

fn push_call(out: &mut Wtf8Buf, callee: &Wtf8String, name: &Wtf8String) {
    if callee.as_str() == Some("function") {
        out.push_char('`');
        out.push_str(&content_of_wtf8(name));
        out.push_str("()`");
    } else {
        out.push_str("`.");
        push_member_name(out, name);
        out.push_str("()`");
    }
}

fn push_subject(out: &mut Wtf8Buf, callee: &Wtf8String, name: Option<&Wtf8String>) -> bool {
    if callee.as_str() == Some("function") {
        match name {
            Some(n) => {
                out.push_str("Function `");
                out.push_str(&content_of_wtf8(n));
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

fn push_option_start(out: &mut Wtf8Buf, subject: &Wtf8String) {
    match subject.as_str() {
        Some("keyword") => out.push_str("Keyword argument"),
        Some("print") => out.push_str("Print option"),
        _ => {
            out.push_str("The ");
            out.push_str(&content_of_wtf8(subject));
            out.push_str(" option");
        }
    }
}

fn push_option_noun(out: &mut Wtf8Buf, subject: &Wtf8String) {
    if subject.as_str() == Some("keyword") {
        out.push_str("keyword argument");
    } else {
        out.push_str(&content_of_wtf8(subject));
        out.push_str(" option");
    }
}

fn push_subject_word(out: &mut Wtf8Buf, subject: &Wtf8String) {
    if subject.as_str() != Some("keyword") {
        out.push_str(&content_of_wtf8(subject));
        out.push_char(' ');
    }
}

fn format_extracted_span(s: &ExtractedSpan<'_>) -> Option<String> {
    let span = Span {
        path: s.path.map(visible_of_wtf8),
        start: s.start.and_then(|v| usize::try_from(v).ok()),
        length: s.length.and_then(|v| usize::try_from(v).ok()),
    };
    format_span_location(None, None, &span).filter(|loc| !loc.is_empty())
}

fn unbound_hint(reference: &Wtf8String) -> &'static str {
    match reference.as_str() {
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
        Wtf8String
    };
    (String) => {
        Wtf8String
    };
    (Boolean) => {
        bool
    };
    (Symbols) => {
        Vec<Wtf8String>
    };
    (Span) => {
        Span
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
        &$lt Wtf8String
    };
    (String, $lt:lifetime) => {
        &$lt Wtf8String
    };
    (Boolean, $lt:lifetime) => {
        bool
    };
    (Symbols, $lt:lifetime) => {
        Vec<&$lt Wtf8String>
    };
    (Span, $lt:lifetime) => {
        ExtractedSpan<$lt>
    };
    (Opt($inner:ident), $lt:lifetime) => {
        Option<field_borrowed_type!($inner, $lt)>
    };
}

macro_rules! field_to_value {
    (Int, $val:expr) => {
        Value::Int(FabricInt::new($val).expect("problem int field fits within MAX_INT_BITS"))
    };
    (Symbol, $val:expr) => {
        Value::Symbol(
            FabricSymbol::new($val).expect("problem symbol field fits within MAX_SYMBOL_LENGTH"),
        )
    };
    (String, $val:expr) => {
        Value::String($val)
    };
    (Boolean, $val:expr) => {
        Value::Boolean($val)
    };
    (Symbols, $val:expr) => {
        Value::Array(FabricArray::from_values(
            $val.into_iter()
                .map(|s| {
                    Value::Symbol(
                        FabricSymbol::new(s)
                            .expect("problem symbol field fits within MAX_SYMBOL_LENGTH"),
                    )
                })
                .collect(),
        ))
    };
    (Span, $val:expr) => {
        span_to_value($val)
    };
}

macro_rules! field_insert {
    (Opt($inner:ident), $fields:expr, $key:expr, $val:expr) => {
        if let Some(v) = $val {
            $fields.insert(Wtf8String::from($key), field_to_value!($inner, v));
        }
    };
    ($kind:ident, $fields:expr, $key:expr, $val:expr) => {
        $fields.insert(Wtf8String::from($key), field_to_value!($kind, $val));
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
    (Span, $v:expr) => {
        value_as_span($v)
    };
}

macro_rules! field_extract {
    (Opt($inner:ident), $rec:expr, $key:expr) => {
        match $rec.get(&Wtf8String::from($key)) {
            None => Some(None),
            Some(v) => value_as!($inner, v).map(Some),
        }
    };
    ($kind:ident, $rec:expr, $key:expr) => {
        $rec.get(&Wtf8String::from($key))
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
            /// `#core.problem.<Name>@1 { ... }` [`FabricPickle`].
            fn into_pickle(self) -> FabricPickle {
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
                            FabricPickle::new(
                                concat!("core.problem.", stringify!($name), "@1"),
                                Value::Record(payload),
                            )
                            .expect("problem type tag is a short ASCII type tag")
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
                    render: |rec: &FabricRecord, $out: &mut Wtf8Buf| -> bool {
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
            /// Expected form phrase.
            expected: String = "expected",
            /// Reason why the value is not well-formed.
            why: String = "why",
        },
        render: |f, out| {
            out.push_str("Argument ");
            out.push_str(&f.index.to_string());
            out.push_str(" of ");
            push_call(out, f.callee, f.name);
            out.push_str(" must be ");
            out.push_str(&visible_of_wtf8(f.expected));
            out.push_str(": ");
            out.push_str(&visible_of_wtf8(f.why));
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
            out.push_str(&content_of_wtf8(f.class_name));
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
            expected: String = "expected",
            /// Actual value description.
            actual: String = "actual",
        },
        render: |f, out| {
            out.push_str("Argument ");
            out.push_str(&f.index.to_string());
            out.push_str(" of ");
            push_call(out, f.callee, f.name);
            out.push_str(" must be ");
            out.push_str(&visible_of_wtf8(f.expected));
            out.push_str("; got ");
            out.push_str(&visible_of_wtf8(f.actual));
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
            out.push_str(&content_of_wtf8(f.class_name));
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
            push_member_name(out, f.method_name);
            out.push_str("` converting to class `");
            out.push_str(&content_of_wtf8(f.to_class_name));
            out.push_str("` produced a value of class `");
            out.push_str(&content_of_wtf8(f.class_name));
            out.push_str("`.");
        },
    },

    /// Palette `border` entry used without print option `width`.
    BorderWithoutWidth {
        fields: {},
        render: |_f, out| {
            out.push_str("Cannot use a `border` palette entry without a print option `width` of a number of columns.");
        },
    },

    /// Breaker invoked after its block/loop/function/program finished.
    BreakerFinished {
        fields: {
            /// Optional breaker name (`break return`, `break break`, `break continue`, `exit`, ...).
            breaker_name: Opt(Symbol) = "breakerName",
        },
        render: |f, out| {
            match f.breaker_name.and_then(|s| s.as_str()) {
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
            out.push_str(&content_of_wtf8(f.class_name));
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
            out.push_str(&content_of_wtf8(f.class_name));
            out.push_str("`.");
        },
    },

    /// A value of a non-data class cannot be written in `format_name`.
    ClassNotWritable {
        fields: {
            /// Format name (e.g., `"fval1"`).
            format_name: Symbol = "formatName",
            /// The offending class name.
            class_name: Symbol = "className",
        },
        render: |f, out| {
            if f.format_name.is_empty() {
                return false;
            }
            out.push_str("Cannot write a value of class `");
            out.push_str(&content_of_wtf8(f.class_name));
            out.push_str("` as ");
            push_format_name(out, f.format_name);
            out.push_char('.');
        },
    },

    /// Unknown color option name.
    ColorUnknown {
        fields: {
            /// Option subject (`print`, `keyword`, etc.).
            subject: Symbol = "subject",
            /// Unknown color name.
            name: Symbol = "name",
        },
        render: |f, out| {
            out.push_str("Unknown ");
            push_subject_word(out, f.subject);
            out.push_str("color: `");
            out.push_str(&content_of_wtf8(f.name));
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
            out.push_str(&content_of_wtf8(f.first_class_name));
            out.push_str("` with one of class `");
            out.push_str(&content_of_wtf8(f.second_class_name));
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
            out.push_str(&content_of_wtf8(f.first));
            out.push_str("`, `");
            out.push_str(&content_of_wtf8(f.second));
            out.push_str("`.");
        },
    },

    /// Reference to a top-level definition before it is evaluated.
    DefinitionNotEvaluated {
        fields: {
            /// The reference, as a program writes it.
            reference: String = "reference",
        },
        render: |f, out| {
            out.push_str("Cannot use `");
            out.push_str(&visible_of_wtf8(f.reference));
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
        fields: {
            /// `"stackOverflow"` or `"other"`.
            kind: Symbol = "kind",
            /// Optional detail message for `"other"`.
            message: Opt(String) = "message",
        },
        render: |f, out| {
            if f.message.is_some_and(Wtf8String::is_empty) {
                return false;
            }
            if f.kind.as_str() == Some("stackOverflow") {
                out.push_str("The engine failed: the stack overflowed.");
            } else if let Some(msg) = f.message {
                out.push_str("The engine failed: ");
                out.push_str(&visible_of_wtf8(msg));
                out.push_char('.');
            } else {
                out.push_str("The engine failed.");
            }
        },
    },

    /// Callback function passed to a method returned an invalid result.
    GivenFunctionResult {
        fields: {
            /// `"method"` or `"function"`.
            callee: Symbol = "callee",
            /// Method or function name.
            name: Symbol = "name",
            /// Expected result description.
            expected: String = "expected",
            /// Actual result description.
            actual: String = "actual",
        },
        render: |f, out| {
            out.push_str("The result of the function given to ");
            push_call(out, f.callee, f.name);
            out.push_str(" must be ");
            out.push_str(&visible_of_wtf8(f.expected));
            out.push_str("; got ");
            out.push_str(&visible_of_wtf8(f.actual));
            out.push_char('.');
        },
    },

    /// Named import of a name absent from its source.
    ImportNoName {
        fields: {
            /// Missing name.
            name: Symbol = "name",
            /// Import source (`<scheme>:<path>`).
            source: String = "source",
            /// Optional source span.
            span: Opt(Span) = "span",
        },
        render: |f, out| {
            let _ = &f.span;
            out.push_str("Cannot import `");
            push_member_name(out, f.name);
            out.push_str("` from `");
            out.push_str(&content_of_wtf8(f.source));
            out.push_str("`: it has no `");
            push_member_name(out, f.name);
            out.push_str("`.");
        },
    },

    /// Namespace import reference to a name absent from its source.
    ImportNoNamespaceName {
        fields: {
            /// The reference, as a program writes it (`<namespace>.<name>`).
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
            out.push_str(&visible_of_wtf8(f.reference));
            out.push_str("`: `");
            out.push_str(&content_of_wtf8(f.source));
            out.push_str("` has no `");
            push_member_name(out, f.name);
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
            out.push_str(&content_of_wtf8(f.source));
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
            out.push_str(&content_of_wtf8(f.class_name));
            out.push_str("`.");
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
            push_subject(out, f.callee, f.name);
            out.push_str(" requires the keyword argument `");
            out.push_str(&content_of_wtf8(f.key));
            out.push_str("`.");
        },
    },

    /// Unexpected keyword argument was passed.
    KeywordUnknown {
        fields: {
            /// `"method"` or `"function"`.
            callee: Symbol = "callee",
            /// Optional method or function name.
            name: Opt(Symbol) = "name",
            /// Unexpected keyword name.
            key: Symbol = "key",
        },
        render: |f, out| {
            push_subject(out, f.callee, f.name);
            out.push_str(" takes no keyword argument `");
            out.push_str(&content_of_wtf8(f.key));
            out.push_str("`.");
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
            out.push_str(&visible_of_wtf8(f.reference));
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
            out.push_str("Cannot bind `");
            out.push_str(&visible_of_wtf8(f.reference));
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
            out.push_str(&content_of_wtf8(f.operator));
            out.push_str("` with a value of class `");
            out.push_str(&content_of_wtf8(f.class_name));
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
                out.push_str(&content_of_wtf8(gname));
                out.push_str("`; got a value of class `");
                out.push_str(&content_of_wtf8(f.class_name));
                out.push_str("`.");
            } else if let Some(where_loc) = f.span.as_ref().and_then(format_extracted_span) {
                out.push_str("The value must be accepted by the guard made at `");
                out.push_str(&where_loc);
                out.push_str("`; got a value of class `");
                out.push_str(&content_of_wtf8(f.class_name));
                out.push_str("`.");
            } else {
                out.push_str("The value must be accepted by the guard; got a value of class `");
                out.push_str(&content_of_wtf8(f.class_name));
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
            out.push_str(&content_of_wtf8(f.class_name));
            out.push_str("`.");
        },
    },

    /// Class cannot be constructed with `new`.
    NotConstructable {
        fields: {
            /// Target class name.
            class_name: Symbol = "className",
        },
        render: |f, out| {
            out.push_str("Cannot make an instance of class `");
            out.push_str(&content_of_wtf8(f.class_name));
            out.push_str("` with `new`.");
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
            out.push_str(&content_of_wtf8(f.class_name));
            out.push_str("` to class `");
            out.push_str(&content_of_wtf8(f.to_class_name));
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
            why: String = "why",
        },
        render: |f, out| {
            out.push_str("Cannot convert a value of class `");
            out.push_str(&content_of_wtf8(f.class_name));
            out.push_str("` to class `");
            out.push_str(&content_of_wtf8(f.to_class_name));
            out.push_str("`: ");
            out.push_str(&visible_of_wtf8(f.why));
            out.push_char('.');
        },
    },

    /// A method returned an unexpected value or class.
    MethodResult {
        fields: {
            /// Method name.
            method_name: Symbol = "methodName",
            /// Expected description.
            expected: String = "expected",
            /// Actual description.
            actual: String = "actual",
        },
        render: |f, out| {
            out.push_str("The result of `.");
            push_member_name(out, f.method_name);
            out.push_str("()` must be ");
            out.push_str(&visible_of_wtf8(f.expected));
            out.push_str("; got ");
            out.push_str(&visible_of_wtf8(f.actual));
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
            out.push_str(&content_of_wtf8(f.class_name));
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
            out.push_str(&content_of_wtf8(f.class_name));
            out.push_str("`.");
        },
    },

    /// Input text was not well-formed in a data format.
    NotWellFormed {
        self_located: true,
        fields: {
            /// Optional format name (`"fval1"`, etc.).
            format_name: Opt(Symbol) = "formatName",
            /// Syntax error message without location prefix.
            message: String = "message",
            /// Optional source path.
            path: Opt(String) = "path",
            /// Optional 1-based line number.
            line: Opt(Int) = "line",
            /// Optional 1-based column number.
            column: Opt(Int) = "column",
        },
        render: |f, out| {
            let _ = f.format_name;
            if f.message.is_empty() {
                return false;
            }
            if let Some(line) = f.line {
                let Some(column) = f.column else {
                    return false;
                };
                if let Some(path) = f.path {
                    out.push_str(&visible_of_wtf8(path));
                    out.push_str(":");
                }
                out.push_str(&line.to_string());
                out.push_str(":");
                out.push_str(&column.to_string());
                out.push_str(": ");
            }
            out.push_str(&visible_of_wtf8(f.message));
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
            if f.name.is_none() && !matches!(f.form.as_str(), Some("bracket" | "call")) {
                return false;
            }
            let lacks = if f.object_name.is_some() {
                ": it has"
            } else {
                " which has"
            };
            let push_obj = |out: &mut Wtf8Buf| match f.object_name {
                Some(on) => {
                    out.push_char('`');
                    out.push_str(&content_of_wtf8(on));
                    out.push_char('`');
                }
                None => out.push_str("an object"),
            };
            match f.form.as_str() {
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
                        out.push_str(&content_of_wtf8(n));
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
            verb: String = "verb",
            /// The left operand's class name.
            first_class_name: Symbol = "firstClassName",
            /// The right operand's class name.
            second_class_name: Symbol = "secondClassName",
        },
        render: |f, out| {
            if f.verb.is_empty() {
                return false;
            }
            out.push_str("Cannot ");
            out.push_str(&visible_of_wtf8(f.verb));
            out.push_str(" a value of class `");
            out.push_str(&content_of_wtf8(f.first_class_name));
            out.push_str("` and one of class `");
            out.push_str(&content_of_wtf8(f.second_class_name));
            out.push_str("`.");
        },
    },

    /// Option excluded by another option.
    OptionExcluded {
        fields: {
            /// Option subject (`print`, `keyword`, etc.).
            subject: Symbol = "subject",
            /// Option key.
            key: Symbol = "key",
            /// Conflicting option description.
            other: String = "other",
        },
        render: |f, out| {
            out.push_str("Cannot use the ");
            push_option_noun(out, f.subject);
            out.push_str(" `");
            out.push_str(&content_of_wtf8(f.key));
            out.push_str("` with `");
            out.push_str(&visible_of_wtf8(f.other));
            out.push_str("`.");
        },
    },

    /// Option value was negative.
    OptionNegative {
        fields: {
            /// Option subject (`print`, `keyword`, etc.).
            subject: Symbol = "subject",
            /// Option key.
            key: Symbol = "key",
            /// Negative value.
            value: Int = "value",
        },
        render: |f, out| {
            push_option_start(out, f.subject);
            out.push_str(" `");
            out.push_str(&content_of_wtf8(f.key));
            out.push_str("` must not be negative; got `");
            out.push_str(&f.value.to_string());
            out.push_str("`.");
        },
    },

    /// Option not supported for format.
    OptionNotForFormat {
        fields: {
            /// Option subject.
            subject: Symbol = "subject",
            /// Option key.
            key: Symbol = "key",
            /// Format name.
            format_name: Symbol = "formatName",
        },
        render: |f, out| {
            out.push_str("Cannot use the ");
            push_option_noun(out, f.subject);
            out.push_str(" `");
            out.push_str(&content_of_wtf8(f.key));
            out.push_str("` with the format `");
            out.push_str(&content_of_wtf8(f.format_name));
            out.push_str("`.");
        },
    },

    /// Option was not well-formed.
    OptionNotWellFormed {
        fields: {
            /// Option subject.
            subject: Symbol = "subject",
            /// Option key.
            key: Symbol = "key",
            /// Expected form.
            expected: String = "expected",
            /// Explanation.
            why: String = "why",
        },
        render: |f, out| {
            push_option_start(out, f.subject);
            out.push_str(" `");
            out.push_str(&content_of_wtf8(f.key));
            out.push_str("` must be ");
            out.push_str(&visible_of_wtf8(f.expected));
            out.push_str(": ");
            out.push_str(&visible_of_wtf8(f.why));
        },
    },

    /// Unknown option key.
    OptionUnknown {
        fields: {
            /// Option subject.
            subject: Symbol = "subject",
            /// Option key.
            key: Symbol = "key",
        },
        render: |f, out| {
            out.push_str("Unknown ");
            push_option_noun(out, f.subject);
            out.push_str(": `");
            out.push_str(&content_of_wtf8(f.key));
            out.push_str("`.");
        },
    },

    /// Option had wrong class.
    OptionWrongClass {
        fields: {
            /// Option subject.
            subject: Symbol = "subject",
            /// Option key.
            key: Symbol = "key",
            /// Expected class names.
            expected: Symbols = "expected",
            /// Actual class name.
            class_name: Symbol = "className",
        },
        render: |f, out| {
            push_option_start(out, f.subject);
            out.push_str(" `");
            out.push_str(&content_of_wtf8(f.key));
            out.push_str("` must be ");
            push_classes(out, &f.expected);
            out.push_str("; got a value of class `");
            out.push_str(&content_of_wtf8(f.class_name));
            out.push_str("`.");
        },
    },

    /// Option had wrong value.
    OptionWrongValue {
        fields: {
            /// Option subject.
            subject: Symbol = "subject",
            /// Option key.
            key: Symbol = "key",
            /// Expected description.
            expected: String = "expected",
            /// Actual description.
            actual: String = "actual",
        },
        render: |f, out| {
            push_option_start(out, f.subject);
            out.push_str(" `");
            out.push_str(&content_of_wtf8(f.key));
            out.push_str("` must be ");
            out.push_str(&visible_of_wtf8(f.expected));
            out.push_str("; got ");
            out.push_str(&visible_of_wtf8(f.actual));
            out.push_char('.');
        },
    },

    /// A syntactic part (such as an `if` test) had the wrong class.
    PartWrongClass {
        fields: {
            /// Part description (lowercase initial; capitalized in message).
            part: String = "part",
            /// Expected class names.
            expected: Symbols = "expected",
            /// Actual value's class name.
            class_name: Symbol = "className",
        },
        render: |f, out| {
            if f.part.is_empty() {
                return false;
            }
            let mut cap = Wtf8Buf::new();
            let mut cps = f.part.code_points();
            if let Some(first_cp) = cps.next() {
                if let Some(ch) = char::from_u32(first_cp) {
                    for u in ch.to_uppercase() {
                        cap.push_char(u);
                    }
                } else {
                    let _ = cap.push_code_point(first_cp);
                }
                for cp in cps {
                    let _ = cap.push_code_point(cp);
                }
            }
            out.push_str(&visible_of_wtf8(&cap.into_string()));
            out.push_str(" must be ");
            push_classes(out, &f.expected);
            out.push_str("; got a value of class `");
            out.push_str(&content_of_wtf8(f.class_name));
            out.push_str("`.");
        },
    },

    /// Unknown print format name.
    PrintFormatUnknown {
        fields: {
            /// Format name.
            name: Symbol = "name",
        },
        render: |f, out| {
            out.push_str("Unknown print format: `");
            out.push_str(&content_of_wtf8(f.name));
            out.push_str("`.");
        },
    },

    /// Unknown print layout name.
    PrintLayoutUnknown {
        fields: {
            /// Layout name.
            name: Symbol = "name",
        },
        render: |f, out| {
            out.push_str("Unknown print layout: `");
            out.push_str(&content_of_wtf8(f.name));
            out.push_str("`.");
        },
    },

    /// A quant unit cannot be written in `format_name`.
    QuantUnitNotWritable {
        fields: {
            /// Format name (e.g., `"fval1"`).
            format_name: Symbol = "formatName",
            /// The offending quant unit.
            unit: Symbol = "unit",
        },
        render: |f, out| {
            if f.format_name.is_empty() {
                return false;
            }
            out.push_str("Cannot write the quant unit `");
            out.push_str(&content_of_wtf8(f.unit));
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
            out.push_str(&content_of_wtf8(f.class_name));
            out.push_str("`.");
        },
    },

    /// Slice bound was not an `Int`.
    SliceBoundNotInt {
        fields: {
            /// `"start"` or `"end"`.
            bound: Symbol = "bound",
            /// Actual class name.
            class_name: Symbol = "className",
        },
        render: |f, out| {
            out.push_str("Slice ");
            out.push_str(&content_of_wtf8(f.bound));
            out.push_str(" must be an `Int`; got a value of class `");
            out.push_str(&content_of_wtf8(f.class_name));
            out.push_str("`.");
        },
    },

    /// Slice end was less than start.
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

    /// Slice start was negative.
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

    /// Opening a file failed.
    FileOpenFailed {
        fields: {
            /// Optional OS error code or detail (`ENOENT`, `EACCES`, ...).
            why: Opt(String) = "why",
        },
        render: |f, out| {
            match f.why {
                Some(why) => {
                    if why.is_empty() {
                        return false;
                    }
                    out.push_str("Cannot open file: ");
                    out.push_str(&visible_of_wtf8(why));
                    out.push_char('.');
                }
                None => out.push_str("Cannot open file."),
            }
        },
    },

    /// Reading from a file or input failed.
    ReadFailed {
        fields: {
            /// OS error code or detail (`EIO`, `EISDIR`, ...).
            why: String = "why",
        },
        render: |f, out| {
            if f.why.is_empty() {
                return false;
            }
            out.push_str("Cannot read: ");
            out.push_str(&visible_of_wtf8(f.why));
            out.push_char('.');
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
            let is_input = f.kind.as_str() == Some("input");
            out.push_str(if is_input {
                "Cannot read from "
            } else {
                "Cannot write to "
            });
            match f.object_name {
                Some(name) => {
                    out.push_char('`');
                    out.push_str(&content_of_wtf8(name));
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
            /// Format name (e.g., `"fval1"`).
            format_name: Symbol = "formatName",
            /// Tag kind (`"pickle"` or `"hash"`).
            kind: Symbol = "kind",
            /// The offending tag.
            tag: Symbol = "tag",
        },
        render: |f, out| {
            if f.format_name.is_empty() || f.kind.is_empty() {
                return false;
            }
            out.push_str("Cannot write the ");
            out.push_str(&content_of_wtf8(f.kind));
            out.push_str(" tag `");
            out.push_str(&content_of_wtf8(f.tag));
            out.push_str("` as ");
            push_format_name(out, f.format_name);
            out.push_str(".");
        },
    },

    /// `.interpolate()` pieces/holes count mismatch.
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

    /// Template `array` option received an array with a hole.
    TemplateArrayHasHole {
        fields: {
            /// Index of the first hole.
            hole: Int = "hole",
        },
        render: |f, out| {
            out.push_str("Template keyword `array` needs an `array` with no holes; index ");
            out.push_str(&f.hole.to_string());
            out.push_str(" is a hole.");
        },
    },

    /// Template `array` option's `map` function returned `void`.
    TemplateArrayMapVoid {
        fields: {
            /// Element index.
            index: Int = "index",
        },
        render: |f, out| {
            out.push_str("Template keyword `array`'s `map` must give a value; got `void` for index ");
            out.push_str(&f.index.to_string());
            out.push_char('.');
        },
    },

    /// Template `array` option used with a non-`Array` hole value.
    TemplateArrayNotArray {
        fields: {
            /// Actual class name.
            class_name: Symbol = "className",
        },
        render: |f, out| {
            out.push_str("Template keyword `array` needs an `Array`; got a value of class `");
            out.push_str(&content_of_wtf8(f.class_name));
            out.push_str("`.");
        },
    },

    /// Template piece contained an invalid backslash escape.
    TemplateEscapeNotWellFormed {
        fields: {
            /// 0-based piece index.
            piece: Int = "piece",
            /// Syntax reason.
            why: String = "why",
        },
        render: |f, out| {
            out.push_str("Template piece ");
            out.push_str(&f.piece.to_string());
            out.push_str(" has an invalid escape: ");
            out.push_str(&visible_of_wtf8(f.why));
        },
    },

    /// Unknown keyword argument on a template hole.
    TemplateKeywordUnknown {
        fields: {
            /// Optional directive name.
            directive: Opt(Symbol) = "directive",
            /// Unknown keyword name.
            key: Symbol = "key",
        },
        render: |f, out| {
            match f.directive {
                Some(d) => {
                    out.push_str("Template directive `");
                    out.push_str(&content_of_wtf8(d));
                    out.push_char('`');
                }
                None => out.push_str("A template hole without a directive"),
            }
            out.push_str(" takes no keyword argument `");
            out.push_str(&content_of_wtf8(f.key));
            out.push_str("`.");
        },
    },

    /// Template `maxWidth` was less than `minWidth`.
    TemplateMaxBelowMin {
        fields: {
            /// Minimum width.
            min: Int = "min",
            /// Maximum width.
            max: Int = "max",
        },
        render: |f, out| {
            out.push_str("Keyword argument `maxWidth` must not be less than `minWidth` (`");
            out.push_str(&f.min.to_string());
            out.push_str("`); got `");
            out.push_str(&f.max.to_string());
            out.push_str("`.");
        },
    },

    /// Template `quote` directive used on a non-`String`.
    TemplateQuoteNotString {
        fields: {
            /// Actual class name.
            class_name: Symbol = "className",
        },
        render: |f, out| {
            out.push_str("Template directive `quote` needs a `String`; got a value of class `");
            out.push_str(&content_of_wtf8(f.class_name));
            out.push_str("`.");
        },
    },

    /// Unknown template directive name.
    TemplateUnknownDirective {
        fields: {
            /// Directive name.
            directive: Symbol = "directive",
        },
        render: |f, out| {
            out.push_str("Unknown template directive: `");
            out.push_str(&content_of_wtf8(f.directive));
            out.push_str("`.");
        },
    },

    /// Text exceeded maximum UTF-16 code unit limit.
    TextTooLong {
        ends_run: true,
        fields: {
            /// Maximum UTF-16 code units.
            max: Int = "max",
        },
        render: |f, out| {
            out.push_str("Text too long: more than ");
            out.push_str(&f.max.to_string());
            out.push_str(" UTF-16 code units.");
        },
    },

    /// `throw` `cause` option was not an `Error`.
    ThrowCauseNotError {
        ends_run: true,
        fields: {
            /// Actual class name.
            class_name: Symbol = "className",
        },
        render: |f, out| {
            out.push_str("The `cause` of a `throw` must be an `Error`; got a value of class `");
            out.push_str(&content_of_wtf8(f.class_name));
            out.push_str("`.");
        },
    },

    /// Unknown keyword in braced `throw`.
    ThrowKeywordUnknown {
        ends_run: true,
        fields: {
            /// Unknown keyword name.
            key: Symbol = "key",
        },
        render: |f, out| {
            out.push_str("Cannot use keyword `");
            out.push_str(&content_of_wtf8(f.key));
            out.push_str("` in a `throw`: it takes only `cause` and `stack`.");
        },
    },

    /// `throw` `stack` option was not an `Array`.
    ThrowStackNotArray {
        ends_run: true,
        fields: {
            /// Actual class name.
            class_name: Symbol = "className",
        },
        render: |f, out| {
            out.push_str("The `stack` of a `throw` must be an `Array`; got a value of class `");
            out.push_str(&content_of_wtf8(f.class_name));
            out.push_str("`.");
        },
    },

    /// `throw` `stack` option was not a well-formed array of stack frames.
    ThrowStackNotWellFormed {
        ends_run: true,
        fields: {
            /// Reason why stack is invalid.
            why: String = "why",
        },
        render: |f, out| {
            out.push_str("The `stack` of a `throw` must be an `array` of stack frames: ");
            out.push_str(&visible_of_wtf8(f.why));
        },
    },

    /// `throw` given wrong value class.
    ThrowWrongValue {
        ends_run: true,
        fields: {
            /// Actual class name.
            class_name: Symbol = "className",
            /// Whether the `throw` was braced.
            braced: Boolean = "braced",
        },
        render: |f, out| {
            out.push_str("Cannot throw a value of class `");
            out.push_str(&content_of_wtf8(f.class_name));
            out.push_str("`: ");
            if f.braced {
                out.push_str("the problem of a braced `throw` must be a pickle.");
            } else {
                out.push_str("a `throw` takes an `Error` or a pickle.");
            }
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
            out.push_str(&visible_of_wtf8(f.reference));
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

    /// Expression produced `void` where a value was required.
    VoidUsed {
        fields: {
            /// Description of the required-value position.
            use_desc: String = "use",
        },
        render: |f, out| {
            if f.use_desc.is_empty() {
                return false;
            }
            out.push_str("Cannot use an expression which produces `void` as ");
            out.push_str(&visible_of_wtf8(f.use_desc));
            out.push_char('.');
        },
    },

    /// Unknown width option name.
    WidthUnknown {
        fields: {
            /// Option subject (`print`, `keyword`, etc.).
            subject: Symbol = "subject",
            /// Unknown width name.
            name: Symbol = "name",
        },
        render: |f, out| {
            out.push_str("Unknown ");
            push_subject_word(out, f.subject);
            out.push_str("width: `");
            out.push_str(&content_of_wtf8(f.name));
            out.push_str("`.");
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

    /// Writing a value exceeded the format's maximum text length.
    WrittenTooLong {
        ends_run: true,
        fields: {
            /// Maximum UTF-16 code units.
            max: Int = "max",
        },
        render: |f, out| {
            out.push_str("Cannot write the value: its text would be more than ");
            out.push_str(&f.max.to_string());
            out.push_str(" UTF-16 code units.");
        },
    },
}

fn lookup_catalog(tag: &Wtf8String) -> Option<&'static CatalogEntry> {
    let tag_str = tag.as_str()?;
    let name = tag_str
        .strip_prefix(PROBLEM_TAG_PREFIX)?
        .strip_suffix(PROBLEM_TAG_SUFFIX)?;
    CATALOG.iter().find(|entry| entry.name == name)
}

/// Renders a problem pickle's catalog message from its payload facts, in WTF-8
/// (preserving unpaired surrogates).
///
/// Returns `None` if `problem` is not a known `core.problem.<Name>@1` problem,
/// its payload is not a `record`, or any required or present field is missing
/// or of the wrong kind. Callers implementing `core:errors`'s `messageOf()`
/// fall back to the pickle's compact `debug` form on `None`.
pub fn render_problem_message(problem: &FabricPickle) -> Option<Wtf8String> {
    let entry = lookup_catalog(problem.tag())?;
    let Value::Record(record) = problem.payload() else {
        return None;
    };
    let mut out = Wtf8Buf::new();
    if (entry.render)(record, &mut out) {
        Some(out.into_string())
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
    /// Creates a runtime error from a typed catalog [`Problem`].
    pub fn new(problem: Problem) -> Self {
        Self::from_pickle(problem.into_pickle())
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

    /// Attaches `span` if this error does not already carry one.
    pub fn with_span(mut self, span: Span) -> Self {
        if self.inner.span.is_none() {
            self.inner.span = Some(span);
        }
        self
    }

    /// Creates a `SymbolTooLong` error for [`MAX_SYMBOL_LENGTH`].
    pub fn symbol_too_long() -> Self {
        Self::new(Problem::SymbolTooLong {
            max: BigInt::from(MAX_SYMBOL_LENGTH),
        })
    }

    /// Creates an `ArrayTooLong` error for [`MAX_ARRAY_LENGTH`].
    pub fn array_too_long() -> Self {
        Self::new(Problem::ArrayTooLong {
            max: BigInt::from(MAX_ARRAY_LENGTH),
        })
    }

    /// Creates an `IntTooLarge` error for [`MAX_INT_BITS`].
    pub fn int_too_large() -> Self {
        Self::new(Problem::IntTooLarge {
            max: BigInt::from(MAX_INT_BITS),
        })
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

    /// Renders this error's catalog message from its pickle payload in WTF-8,
    /// or `None` if the pickle is not a well-formed catalog problem (in which
    /// case hosts format it via `flan_fval1::message_of` into its compact
    /// `debug` form).
    pub fn message(&self) -> Option<Wtf8String> {
        render_problem_message(&self.inner.problem)
    }

    /// Formats the error's outer span location against `text` (or
    /// `<path>@<start>+<length>` when `text` is `None`), returning `None` for
    /// self-located problems or errors without a span.
    pub fn format_location(
        &self,
        text: Option<&str>,
        default_path: Option<&str>,
    ) -> Option<String> {
        if self.is_self_located() {
            return None;
        }
        let span = self.inner.span.as_ref()?;
        format_span_location(text, default_path, span).filter(|loc| !loc.is_empty())
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use flan_util::{Span, Wtf8String};
    use num_bigint::BigInt;

    use super::{
        MAX_COMPARE_DEPTH, MAX_SYMBOL_LENGTH, Problem, RuntimeError, render_problem_message,
    };
    use crate::pickle::FabricPickle;
    use crate::record::FabricRecord;
    use crate::value::Value;

    #[test]
    fn renders_catalog_problems_from_payload_and_preserves_wtf8() {
        let classes = RuntimeError::new(Problem::ComparedClassesDiffer {
            first_class_name: Wtf8String::from("Point"),
            second_class_name: Wtf8String::from("Int"),
        });
        assert_eq!(
            classes.problem().tag().as_str(),
            Some("core.problem.ComparedClassesDiffer@1")
        );
        assert!(!classes.ends_run());
        assert!(!classes.is_self_located());
        assert_eq!(
            classes.message().as_ref().and_then(Wtf8String::as_str),
            Some("Cannot compare a value of class `Point` with one of class `Int`.")
        );

        let with_span = classes.with_span(Span {
            path: None,
            start: Some(0),
            length: Some(6),
        });
        assert_eq!(
            with_span.format_location(Some("1 == 1.0"), Some("program")),
            Some("program:1:1-6".to_string())
        );

        // Non-graphic code points and unpaired surrogates in symbol facts are
        // escaped per `MessageText.contentOf()`.
        let lone_lead = Wtf8String::from_code_points([0x1b, 0x9b, 0x2028, 0xd800]).unwrap();
        let units = RuntimeError::new(Problem::ComparedUnitsDiffer {
            first: lone_lead,
            second: Wtf8String::from("s"),
        });
        assert_eq!(
            units.message().as_ref().and_then(Wtf8String::as_str),
            Some("Cannot compare quants of different units: `\\e\\u{9b,2028,d800}`, `s`.")
        );

        let sym = RuntimeError::symbol_too_long();
        assert!(!sym.ends_run());
        assert_eq!(
            sym.message().as_ref().and_then(Wtf8String::as_str),
            Some(format!("`symbol` too long: more than {MAX_SYMBOL_LENGTH} code points.").as_str())
        );

        let deep = RuntimeError::new(Problem::ComparedTooDeep {
            max: BigInt::from(MAX_COMPARE_DEPTH),
        });
        assert!(deep.ends_run());

        let not_wf = RuntimeError::new(Problem::NotWellFormed {
            format_name: Some(Wtf8String::from("fval1")),
            message: Wtf8String::from("Expected a value."),
            path: Some(Wtf8String::from("input.fval1")),
            line: Some(BigInt::from(2)),
            column: Some(BigInt::from(5)),
        })
        .with_span(Span {
            path: None,
            start: Some(0),
            length: Some(1),
        });
        assert!(not_wf.is_self_located());
        // Self-located problems do not get an outer span prefix.
        assert_eq!(not_wf.format_location(Some("x"), Some("program")), None);

        let arg_err = RuntimeError::new(Problem::ArgWrongClass {
            callee: Wtf8String::from("method"),
            name: Wtf8String::from("repeat"),
            index: BigInt::from(1),
            expected: vec![Wtf8String::from("Int")],
            class_name: Wtf8String::from("String"),
        });
        assert_eq!(
            arg_err.message().as_ref().and_then(Wtf8String::as_str),
            Some("Argument 1 of `.repeat()` must be an `Int`; got a value of class `String`.")
        );

        let unbound = RuntimeError::new(Problem::UnboundVariable {
            reference: Wtf8String::from("iota"),
            span: None,
        });
        assert_eq!(
            unbound.message().as_ref().and_then(Wtf8String::as_str),
            Some("Unbound variable: `iota`; make an `iota` with `intrinsics.iota()`.")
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
        bad_kind.insert(Wtf8String::from("max"), Value::string("1024"));
        let wrong_kind = FabricPickle::new(
            "core.problem.SymbolTooLong@1",
            Value::Record(FabricRecord::from_map(bad_kind).unwrap()),
        )
        .unwrap();
        assert_eq!(render_problem_message(&wrong_kind), None);

        let mut oops = BTreeMap::new();
        oops.insert(Wtf8String::from("x"), Value::int(1));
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
        limit_map.insert(Wtf8String::from("max"), Value::int(1));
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
            thrown.message().as_ref().and_then(Wtf8String::as_str),
            Some("Array too long: more than 1 elements.")
        );

        // A span record with invalid fields drops those fields instead of
        // rejecting the whole problem, and preserves unpaired surrogates in path.
        let mut bad_span = BTreeMap::new();
        bad_span.insert(Wtf8String::from("start"), Value::int(-1));
        bad_span.insert(Wtf8String::from("length"), Value::string("bad"));
        let mut bad_path = flan_util::Wtf8Buf::new();
        bad_path.push_str("a");
        bad_path.push_code_point(0xd800).unwrap();
        bad_span.insert(
            Wtf8String::from("path"),
            Value::String(bad_path.into_string()),
        );
        let mut unbound_facts = BTreeMap::new();
        unbound_facts.insert(Wtf8String::from("reference"), Value::string("a"));
        unbound_facts.insert(
            Wtf8String::from("span"),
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
                .and_then(Wtf8String::as_str),
            Some("Unbound variable: `a`.")
        );

        // Non-record `span` still falls back.
        let mut non_rec_span = BTreeMap::new();
        non_rec_span.insert(Wtf8String::from("reference"), Value::string("a"));
        non_rec_span.insert(Wtf8String::from("span"), Value::int(1));
        let non_rec_pickle = FabricPickle::new(
            "core.problem.UnboundVariable@1",
            Value::Record(FabricRecord::from_map(non_rec_span).unwrap()),
        )
        .unwrap();
        assert_eq!(render_problem_message(&non_rec_pickle), None);

        // #199: missing conditional fields and empty filled strings/lists fall back.
        let mut arg_no_name = BTreeMap::new();
        arg_no_name.insert(Wtf8String::from("callee"), Value::symbol("method").unwrap());
        arg_no_name.insert(Wtf8String::from("min"), Value::int(1));
        arg_no_name.insert(Wtf8String::from("actual"), Value::int(2));
        let arg_no_name_pickle = FabricPickle::new(
            "core.problem.ArgCount@1",
            Value::Record(FabricRecord::from_map(arg_no_name).unwrap()),
        )
        .unwrap();
        assert_eq!(render_problem_message(&arg_no_name_pickle), None);

        let mut wf_no_col = BTreeMap::new();
        wf_no_col.insert(Wtf8String::from("line"), Value::int(1));
        wf_no_col.insert(Wtf8String::from("message"), Value::string("Oops."));
        let wf_no_col_pickle = FabricPickle::new(
            "core.problem.NotWellFormed@1",
            Value::Record(FabricRecord::from_map(wf_no_col).unwrap()),
        )
        .unwrap();
        assert_eq!(render_problem_message(&wf_no_col_pickle), None);

        let mut obj_no_name = BTreeMap::new();
        obj_no_name.insert(Wtf8String::from("form"), Value::symbol("getter").unwrap());
        obj_no_name.insert(Wtf8String::from("objectName"), Value::symbol("o").unwrap());
        let obj_no_name_pickle = FabricPickle::new(
            "core.problem.ObjectLacksMethod@1",
            Value::Record(FabricRecord::from_map(obj_no_name).unwrap()),
        )
        .unwrap();
        assert_eq!(render_problem_message(&obj_no_name_pickle), None);

        let mut empty_part = BTreeMap::new();
        empty_part.insert(Wtf8String::from("part"), Value::string(""));
        empty_part.insert(
            Wtf8String::from("expected"),
            Value::Array(crate::array::FabricArray::from_values(vec![
                Value::symbol("Boolean").unwrap(),
            ])),
        );
        empty_part.insert(Wtf8String::from("className"), Value::symbol("Int").unwrap());
        let empty_part_pickle = FabricPickle::new(
            "core.problem.PartWrongClass@1",
            Value::Record(FabricRecord::from_map(empty_part).unwrap()),
        )
        .unwrap();
        assert_eq!(render_problem_message(&empty_part_pickle), None);

        let mut empty_expected = BTreeMap::new();
        empty_expected.insert(Wtf8String::from("callee"), Value::symbol("method").unwrap());
        empty_expected.insert(Wtf8String::from("name"), Value::symbol("f").unwrap());
        empty_expected.insert(Wtf8String::from("index"), Value::int(1));
        empty_expected.insert(
            Wtf8String::from("expected"),
            Value::Array(crate::array::FabricArray::from_values(vec![])),
        );
        empty_expected.insert(Wtf8String::from("className"), Value::symbol("Int").unwrap());
        let empty_expected_pickle = FabricPickle::new(
            "core.problem.ArgWrongClass@1",
            Value::Record(FabricRecord::from_map(empty_expected).unwrap()),
        )
        .unwrap();
        assert_eq!(render_problem_message(&empty_expected_pickle), None);
    }
}
