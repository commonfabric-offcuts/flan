//! Built-in `core:` import sources (`core:base`, `core:dataFormats`,
//! `core:errors`, `core:implementation`, `core:intrinsics`, `core:tty`, and
//! the naked `core:` namespace) and shared built-in functions, based on the JS
//! reference's `CoreSources`, `FabricDataFormats`, `FabricErrors`,
//! `FabricImplementation`, `FabricTty`, and `src/flan-system/core/tty.flan`.

use std::collections::BTreeMap;

use flan_data_model::{
    FabricRecord, MAX_ARRAY_LENGTH, MAX_COMPARE_DEPTH, MAX_INT_BITS, MAX_SYMBOL_LENGTH, Problem,
    RuntimeError, Value,
};
use flan_fval1::{Layout, MAX_DEPTH};
use flan_tty::{
    ColorDepth, ColorMode, DepthColor, check_palette_record, default_palette_record,
    resolve_palette_record,
};
use flan_util::{Wtf8String, content_of_wtf8, visible_of, visible_of_wtf8};
use num_bigint::BigInt;

use crate::problem_err;
use crate::runtime_value::{
    BuiltinClass, BuiltinFn, ClassObject, DataFormatKind, RuntimeValue, stringify_runtime_debug,
};
use crate::session::EvalError;

/// Guaranteed source expression nesting depth (`FabricImplementation.SOURCE_NESTING_DEPTH`).
const SOURCE_NESTING_DEPTH: u64 = 64;

/// Guaranteed Flan function recursion depth (`FabricImplementation.RECURSION_DEPTH`).
const RECURSION_DEPTH: u64 = 256;

/// Implementation string length figure reported in `core:implementation.limits`.
const IMPLEMENTATION_STRING_LENGTH: u64 = (1u64 << 28) - 16;

/// FVJ1 guarantee constants matching `Fvj1Guarantees`.
const FVJ1_ARRAY_LENGTH: u64 = 1u64 << 24;
const FVJ1_BLOB_LENGTH: u64 = 1u64 << 24;
const FVJ1_INT_BITS: u64 = 1u64 << 19;
const FVJ1_RECORD_PROPERTIES: u64 = 1u64 << 14;
const FVJ1_STRING_LENGTH: u64 = 1u64 << 24;

/// Maximum safe integer for span `start` and `length` (`2^53 - 1`), matching
/// `FabricErrors.#locationOf`.
const MAX_SAFE_SPAN_INT: u64 = (1u64 << 53) - 1;

/// Resolves a `core:` import source by its path (`"base"`, `"dataFormats"`,
/// `"errors"`, `"implementation"`, `"intrinsics"`, `"tty"`, or `""` for the
/// naked `core:` namespace), returning its namespace record or `None` if no
/// such source exists.
pub(crate) fn resolve_core_source(path: &str) -> Option<RuntimeValue> {
    match path {
        "base" => Some(core_base_record()),
        "dataFormats" => Some(core_data_formats_record()),
        "errors" => Some(core_errors_record()),
        "implementation" => Some(core_implementation_record()),
        "intrinsics" => Some(core_intrinsics_record()),
        "tty" => Some(core_tty_record()),
        "" => Some(core_root_record()),
        _ => None,
    }
}

/// Resolves a full `<scheme>:<path>` import source string, returning the
/// namespace record if it is a known `core:` source or `None` otherwise.
pub(crate) fn resolve_import_source(source: &Wtf8String) -> Option<RuntimeValue> {
    let s = source.as_str()?;
    let path = s.strip_prefix("core:")?;
    resolve_core_source(path)
}

/// Looks up a single key on a resolved namespace record (`Data(Record)` or
/// `RuntimeRecord`).
pub(crate) fn lookup_source_binding(
    record: &RuntimeValue,
    key: &Wtf8String,
) -> Option<RuntimeValue> {
    match record {
        RuntimeValue::Data(Value::Record(r)) => r.get(key).cloned().map(RuntimeValue::Data),
        RuntimeValue::RuntimeRecord(m) => m.get(key).cloned(),
        _ => None,
    }
}

fn core_base_record() -> RuntimeValue {
    let mut map = BTreeMap::new();
    for &cls in BuiltinClass::ALL {
        map.insert(
            Wtf8String::from(cls.name()),
            RuntimeValue::Class(ClassObject::Class(cls)),
        );
    }
    RuntimeValue::from_record_map(map).expect("core:base keys fit MAX_SYMBOL_LENGTH")
}

fn core_data_formats_record() -> RuntimeValue {
    let mut map = BTreeMap::new();
    for &df in DataFormatKind::ALL {
        map.insert(Wtf8String::from(df.name()), RuntimeValue::DataFormat(df));
    }
    RuntimeValue::from_record_map(map).expect("core:dataFormats keys fit MAX_SYMBOL_LENGTH")
}

fn core_errors_record() -> RuntimeValue {
    let mut map = BTreeMap::new();
    map.insert(
        Wtf8String::from("locationOf"),
        RuntimeValue::BuiltinFn(BuiltinFn::ErrorsLocationOf),
    );
    map.insert(
        Wtf8String::from("messageOf"),
        RuntimeValue::BuiltinFn(BuiltinFn::ErrorsMessageOf),
    );
    RuntimeValue::from_record_map(map).expect("core:errors keys fit MAX_SYMBOL_LENGTH")
}

fn core_implementation_record() -> RuntimeValue {
    let mut build = BTreeMap::new();
    build.insert(Wtf8String::from("name"), Value::string("flan-rust"));
    build.insert(
        Wtf8String::from("version"),
        Value::string(env!("CARGO_PKG_VERSION")),
    );

    let mut fvj1 = BTreeMap::new();
    fvj1.insert(
        Wtf8String::from("arrayLength"),
        Value::int(FVJ1_ARRAY_LENGTH),
    );
    fvj1.insert(Wtf8String::from("blobLength"), Value::int(FVJ1_BLOB_LENGTH));
    fvj1.insert(Wtf8String::from("intBits"), Value::int(FVJ1_INT_BITS));
    fvj1.insert(Wtf8String::from("nestingDepth"), Value::int(MAX_DEPTH));
    fvj1.insert(
        Wtf8String::from("recordProperties"),
        Value::int(FVJ1_RECORD_PROPERTIES),
    );
    fvj1.insert(
        Wtf8String::from("stringLength"),
        Value::int(FVJ1_STRING_LENGTH),
    );
    fvj1.insert(
        Wtf8String::from("symbolLength"),
        Value::int(MAX_SYMBOL_LENGTH),
    );

    let mut limits = BTreeMap::new();
    limits.insert(
        Wtf8String::from("arrayLength"),
        Value::int(MAX_ARRAY_LENGTH),
    );
    limits.insert(
        Wtf8String::from("comparisonDepth"),
        Value::int(MAX_COMPARE_DEPTH),
    );
    limits.insert(
        Wtf8String::from("fvj1"),
        Value::Record(FabricRecord::from_map(fvj1).expect("fvj1 keys fit MAX_SYMBOL_LENGTH")),
    );
    limits.insert(Wtf8String::from("intBits"), Value::int(MAX_INT_BITS));
    limits.insert(Wtf8String::from("nestingDepth"), Value::int(MAX_DEPTH));
    limits.insert(
        Wtf8String::from("recursionDepth"),
        Value::int(RECURSION_DEPTH),
    );
    limits.insert(
        Wtf8String::from("sourceNestingDepth"),
        Value::int(SOURCE_NESTING_DEPTH),
    );
    limits.insert(
        Wtf8String::from("stringLength"),
        Value::int(IMPLEMENTATION_STRING_LENGTH),
    );
    limits.insert(
        Wtf8String::from("symbolLength"),
        Value::int(MAX_SYMBOL_LENGTH),
    );

    let mut root = BTreeMap::new();
    root.insert(
        Wtf8String::from("build"),
        Value::Record(FabricRecord::from_map(build).expect("build keys fit MAX_SYMBOL_LENGTH")),
    );
    root.insert(
        Wtf8String::from("limits"),
        Value::Record(FabricRecord::from_map(limits).expect("limits keys fit MAX_SYMBOL_LENGTH")),
    );
    RuntimeValue::Data(Value::Record(
        FabricRecord::from_map(root).expect("implementation keys fit MAX_SYMBOL_LENGTH"),
    ))
}

fn core_intrinsics_record() -> RuntimeValue {
    let mut map = BTreeMap::new();
    map.insert(
        Wtf8String::from("intrinsics"),
        RuntimeValue::standard_intrinsics(),
    );
    RuntimeValue::from_record_map(map).expect("core:intrinsics keys fit MAX_SYMBOL_LENGTH")
}

fn core_tty_record() -> RuntimeValue {
    let mut palettes = BTreeMap::new();
    palettes.insert(
        Wtf8String::from("dark"),
        default_palette_record(ColorMode::Dark),
    );
    palettes.insert(
        Wtf8String::from("light"),
        default_palette_record(ColorMode::Light),
    );
    let default_palettes = RuntimeValue::Data(Value::Record(
        FabricRecord::from_map(palettes).expect("palette keys fit MAX_SYMBOL_LENGTH"),
    ));

    let mut map = BTreeMap::new();
    map.insert(Wtf8String::from("defaultPalettes"), default_palettes);
    map.insert(
        Wtf8String::from("modeOf"),
        RuntimeValue::BuiltinFn(BuiltinFn::TtyModeOf),
    );
    map.insert(
        Wtf8String::from("overlayPalette"),
        RuntimeValue::BuiltinFn(BuiltinFn::TtyOverlayPalette),
    );
    map.insert(
        Wtf8String::from("resolvePalette"),
        RuntimeValue::BuiltinFn(BuiltinFn::TtyResolvePalette),
    );
    RuntimeValue::from_record_map(map).expect("core:tty keys fit MAX_SYMBOL_LENGTH")
}

fn core_root_record() -> RuntimeValue {
    let mut map = BTreeMap::new();
    map.insert(Wtf8String::from("base"), core_base_record());
    map.insert(Wtf8String::from("dataFormats"), core_data_formats_record());
    map.insert(Wtf8String::from("errors"), core_errors_record());
    map.insert(
        Wtf8String::from("implementation"),
        core_implementation_record(),
    );
    map.insert(Wtf8String::from("intrinsics"), core_intrinsics_record());
    map.insert(Wtf8String::from("tty"), core_tty_record());
    RuntimeValue::from_record_map(map).expect("core: keys fit MAX_SYMBOL_LENGTH")
}

// ---------------------------------------------------------------------------
// Built-in function dispatch (`core:errors`, `core:tty`)
// ---------------------------------------------------------------------------

fn fn_check_no_keywords(
    name: &'static str,
    keywords: &BTreeMap<Wtf8String, RuntimeValue>,
) -> Result<(), EvalError> {
    if let Some(key) = keywords.keys().next() {
        return Err(EvalError::Runtime(problem_err(Problem::KeywordUnknown {
            callee: Wtf8String::from("function"),
            name: Some(Wtf8String::from(name)),
            key: key.clone(),
        })));
    }
    Ok(())
}

fn fn_check_arity(
    name: &'static str,
    min: usize,
    max: usize,
    actual: usize,
) -> Result<(), EvalError> {
    if actual < min || actual > max {
        return Err(EvalError::Runtime(problem_err(Problem::ArgCount {
            callee: Wtf8String::from("function"),
            name: Some(Wtf8String::from(name)),
            min: BigInt::from(min),
            max: Some(BigInt::from(max)),
            actual: BigInt::from(actual),
        })));
    }
    Ok(())
}

fn fn_arg_class(
    name: &'static str,
    index: usize,
    expected: &[&'static str],
    actual: &RuntimeValue,
) -> EvalError {
    EvalError::Runtime(problem_err(Problem::ArgWrongClass {
        callee: Wtf8String::from("function"),
        name: Wtf8String::from(name),
        index: BigInt::from(index),
        expected: expected.iter().map(|&s| Wtf8String::from(s)).collect(),
        class_name: Wtf8String::from(actual.class_name().as_ref()),
    }))
}

fn fn_arg_not_well_formed(
    name: &'static str,
    index: usize,
    expected: &'static str,
    why: impl Into<String>,
) -> EvalError {
    EvalError::Runtime(problem_err(Problem::ArgNotWellFormed {
        callee: Wtf8String::from("function"),
        name: Wtf8String::from(name),
        index: BigInt::from(index),
        expected: Wtf8String::from(expected),
        why: Wtf8String::from(why.into()),
    }))
}

fn fn_arg_wrong_value(
    name: &'static str,
    index: usize,
    expected: impl Into<String>,
    actual: impl Into<String>,
) -> EvalError {
    EvalError::Runtime(problem_err(Problem::ArgWrongValue {
        callee: Wtf8String::from("function"),
        name: Wtf8String::from(name),
        index: BigInt::from(index),
        expected: Wtf8String::from(expected.into()),
        actual: Wtf8String::from(actual.into()),
    }))
}

/// Calls one of the built-in shared functions from `core:errors` or `core:tty`.
pub(crate) fn call_builtin_fn(
    func: BuiltinFn,
    args: &[RuntimeValue],
    keywords: &BTreeMap<Wtf8String, RuntimeValue>,
) -> Result<Option<RuntimeValue>, EvalError> {
    let name = func.name();
    fn_check_no_keywords(name, keywords)?;
    match func {
        BuiltinFn::ErrorsMessageOf => {
            fn_check_arity(name, 1, 1, args.len())?;
            call_errors_message_of(&args[0])
        }
        BuiltinFn::ErrorsLocationOf => {
            fn_check_arity(name, 1, 2, args.len())?;
            call_errors_location_of(&args[0], args.get(1))
        }
        BuiltinFn::TtyModeOf => {
            fn_check_arity(name, 1, 1, args.len())?;
            call_tty_mode_of(&args[0])
        }
        BuiltinFn::TtyOverlayPalette => {
            fn_check_arity(name, 2, 2, args.len())?;
            call_tty_overlay_palette(&args[0], &args[1])
        }
        BuiltinFn::TtyResolvePalette => {
            fn_check_arity(name, 2, 2, args.len())?;
            call_tty_resolve_palette(&args[0], &args[1])
        }
    }
}

/// Renders a problem pickle's message (`FabricError.messageOf`).
pub(crate) fn problem_message_of(problem: &RuntimeValue) -> Result<String, EvalError> {
    match problem {
        RuntimeValue::Data(Value::Pickle(p)) => {
            let err = RuntimeError::thrown(p.clone());
            if let Some(msg) = err.message() {
                return Ok(msg.to_string_lossy().into_owned());
            }
            let compact = stringify_runtime_debug(problem, Layout::Compact)?;
            Ok(visible_of(&compact))
        }
        RuntimeValue::RuntimePickle(_) => {
            let compact = stringify_runtime_debug(problem, Layout::Compact)?;
            Ok(visible_of(&compact))
        }
        _ => Err(fn_arg_class("messageOf", 1, &["Pickle"], problem)),
    }
}

fn call_errors_message_of(arg: &RuntimeValue) -> Result<Option<RuntimeValue>, EvalError> {
    let target = match arg {
        RuntimeValue::Error(err) => &err.problem,
        other => other,
    };
    let msg = problem_message_of(target)?;
    Ok(Some(RuntimeValue::Data(Value::String(Wtf8String::from(
        msg,
    )))))
}

fn position_of_wtf8(text: &Wtf8String, index: usize) -> (usize, usize) {
    let mut line = 1usize;
    let mut column = 1usize;
    let mut count = 0usize;
    let mut prev = 0u32;
    for cp in text.code_points() {
        if count == index {
            break;
        }
        if cp == b'\n' as u32 && prev == b'\r' as u32 {
            // Second half of `\r\n`.
        } else if cp == b'\n' as u32 || cp == b'\r' as u32 {
            line += 1;
            column = 1;
        } else {
            column += 1;
        }
        prev = cp;
        count += 1;
    }
    (line, column)
}

fn call_errors_location_of(
    span_arg: &RuntimeValue,
    text_arg: Option<&RuntimeValue>,
) -> Result<Option<RuntimeValue>, EvalError> {
    let name = "locationOf";
    let lookup_field = |key: &str| -> Option<RuntimeValue> {
        let k = Wtf8String::from(key);
        match span_arg {
            RuntimeValue::Data(Value::Record(r)) => r.get(&k).cloned().map(RuntimeValue::Data),
            RuntimeValue::RuntimeRecord(m) => m.get(&k).cloned(),
            _ => None,
        }
    };
    if !matches!(
        span_arg,
        RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_)
    ) {
        return Err(fn_arg_class(name, 1, &["Record"], span_arg));
    }
    let text_val = match text_arg {
        None => None,
        Some(RuntimeValue::Data(Value::String(s))) => Some(s),
        Some(other) => return Err(fn_arg_class(name, 2, &["String"], other)),
    };

    let parse_span_int = |key: &str| -> Result<Option<usize>, EvalError> {
        let Some(val) = lookup_field(key) else {
            return Ok(None);
        };
        let RuntimeValue::Data(Value::Int(ref n)) = val else {
            return Err(fn_arg_not_well_formed(
                name,
                1,
                "a span record",
                format!("`{key}` must be an `int`, not negative."),
            ));
        };
        let bi = n.as_bigint();
        if bi.sign() == num_bigint::Sign::Minus {
            return Err(fn_arg_not_well_formed(
                name,
                1,
                "a span record",
                format!("`{key}` must be an `int`, not negative."),
            ));
        }
        let max_safe = BigInt::from(MAX_SAFE_SPAN_INT);
        if bi > &max_safe {
            return Err(fn_arg_not_well_formed(
                name,
                1,
                "a span record",
                format!("`{key}` too large: more than {MAX_SAFE_SPAN_INT}."),
            ));
        }
        let v = u64::try_from(bi)
            .ok()
            .and_then(|u| usize::try_from(u).ok())
            .unwrap_or(usize::MAX);
        Ok(Some(v))
    };

    let start = parse_span_int("start")?;
    let length = parse_span_int("length")?;
    let path = match lookup_field("path") {
        None => None,
        Some(RuntimeValue::Data(Value::String(ref s))) => Some(s.clone()),
        Some(_) => {
            return Err(fn_arg_not_well_formed(
                name,
                1,
                "a span record",
                "`path` must be a `string`.",
            ));
        }
    };

    let where_str = path.as_ref().map(visible_of_wtf8);
    let prefix = where_str.as_deref().unwrap_or("");
    let len = length.unwrap_or(0);

    let formatted = match (text_val, start) {
        (None, None) => where_str,
        (None, Some(s)) => {
            if len > 0 {
                Some(format!("{prefix}@{s}+{len}"))
            } else {
                Some(format!("{prefix}@{s}"))
            }
        }
        (Some(_), None) => where_str,
        (Some(text), Some(s)) => {
            let (sl, sc) = position_of_wtf8(text, s);
            let at = format!("{sl}:{sc}");
            let head = match &where_str {
                None => at,
                Some(w) => format!("{w}:{at}"),
            };
            if len <= 1 {
                Some(head)
            } else {
                let (el, ec) = position_of_wtf8(text, s.saturating_add(len - 1));
                if el == sl {
                    Some(format!("{head}-{ec}"))
                } else {
                    Some(format!("{head}-{el}:{ec}"))
                }
            }
        }
    };

    Ok(formatted.map(|s| RuntimeValue::Data(Value::String(Wtf8String::from(s)))))
}

fn call_tty_mode_of(arg: &RuntimeValue) -> Result<Option<RuntimeValue>, EvalError> {
    let name = "modeOf";
    let mode = match arg {
        RuntimeValue::Data(v @ (Value::String(_) | Value::Record(_))) => {
            let dc = DepthColor::from_value(v)
                .map_err(|why| fn_arg_not_well_formed(name, 1, "a color", why))?;
            dc.rgb().color_mode()
        }
        RuntimeValue::RuntimeRecord(m) => {
            let why = check_runtime_depth_color_error(m);
            return Err(fn_arg_not_well_formed(name, 1, "a color", why));
        }
        other => return Err(fn_arg_class(name, 1, &["String", "Record"], other)),
    };
    let sym = match mode {
        ColorMode::Light => "light",
        ColorMode::Dark => "dark",
    };
    Ok(Some(RuntimeValue::Data(
        Value::symbol(sym).expect("mode symbol fits MAX_SYMBOL_LENGTH"),
    )))
}

fn check_runtime_depth_color_error(m: &BTreeMap<Wtf8String, RuntimeValue>) -> String {
    for (k, v) in m {
        let member_val = match v {
            RuntimeValue::Data(dv) => Some(dv),
            _ => None,
        };
        match k.as_str() {
            Some("ansi16") => {
                if !matches!(
                    member_val,
                    Some(Value::String(s))
                        if s.as_str().and_then(flan_tty::Color::parse)
                            .is_some_and(|c| matches!(c, flan_tty::Color::Ansi16(_)))
                ) {
                    return "Invalid color: `ansi16` must be a standard color name.".to_string();
                }
            }
            Some("xterm256") => {
                if !matches!(
                    member_val,
                    Some(Value::String(s))
                        if s.as_str().and_then(flan_tty::Color::parse)
                            .is_some_and(|c| matches!(c, flan_tty::Color::Xterm256(_)))
                ) {
                    return "Invalid color: `xterm256` must be an `xterm<N>` index, `xterm0` through `xterm255`.".to_string();
                }
            }
            Some("rgb") => {
                if !matches!(
                    member_val,
                    Some(Value::String(s))
                        if s.as_str().and_then(flan_tty::Color::parse)
                            .is_some_and(|c| matches!(c, flan_tty::Color::Rgb(_)))
                ) {
                    return "Invalid color: `rgb` must be an RGB value (`#` and three or six hex digits).".to_string();
                }
            }
            _ => {
                return format!("Invalid color: unknown depth `{}`.", content_of_wtf8(k));
            }
        }
    }
    "Invalid color: no depth given.".to_string()
}

/// Validates a palette argument (supporting both pure-data `Record` and
/// `RuntimeRecord`) matching `src/flan-system/core/tty.flan`'s `checkPalette()`.
fn validate_palette_arg<'a>(
    fn_name: &'static str,
    index: usize,
    arg: &'a RuntimeValue,
) -> Result<&'a Value, EvalError> {
    match arg {
        RuntimeValue::Data(v @ Value::Record(_)) => {
            check_palette_record(v)
                .map_err(|why| fn_arg_not_well_formed(fn_name, index, "a palette record", why))?;
            Ok(v)
        }
        RuntimeValue::RuntimeRecord(map) => {
            // Walk in the exact same 3-pass order as `tty.flan` to produce the
            // exact error message for non-data members inside a palette record.
            for style in map.values() {
                match style {
                    RuntimeValue::Data(Value::Record(sr)) => {
                        for (k, member) in sr.iter() {
                            if matches!(k.as_str(), Some("color" | "background"))
                                && !matches!(member, Value::Null)
                                && let Err(why) = DepthColor::from_value(member)
                            {
                                return Err(fn_arg_not_well_formed(
                                    fn_name,
                                    index,
                                    "a palette record",
                                    why,
                                ));
                            }
                        }
                    }
                    RuntimeValue::RuntimeRecord(sm) => {
                        for (k, member) in sm.iter() {
                            if matches!(k.as_str(), Some("color" | "background"))
                                && !matches!(member, RuntimeValue::Data(Value::Null))
                            {
                                let why = match member {
                                    RuntimeValue::Data(v) => match DepthColor::from_value(v) {
                                        Ok(_) => continue,
                                        Err(e) => e,
                                    },
                                    RuntimeValue::RuntimeRecord(dm) => {
                                        check_runtime_depth_color_error(dm.as_ref())
                                    }
                                    other => format!(
                                        "Invalid color: a value of class `{}` is not a color.",
                                        other.class_name()
                                    ),
                                };
                                return Err(fn_arg_not_well_formed(
                                    fn_name,
                                    index,
                                    "a palette record",
                                    why,
                                ));
                            }
                        }
                    }
                    _ => {}
                }
            }
            for style in map.values() {
                if matches!(style, RuntimeValue::Data(Value::Null)) {
                    continue;
                }
                match style {
                    RuntimeValue::Data(Value::Record(sr)) => {
                        for (k, member) in sr.iter() {
                            match k.as_str() {
                                Some("bold" | "dim") => {
                                    if !matches!(member, Value::Boolean(_) | Value::Null) {
                                        return Err(fn_arg_not_well_formed(
                                            fn_name,
                                            index,
                                            "a palette record",
                                            format!(
                                                "`{}` must be a `Boolean` or a `Null`.",
                                                k.as_str().unwrap()
                                            ),
                                        ));
                                    }
                                }
                                Some("color" | "background") => {}
                                _ => {
                                    return Err(fn_arg_not_well_formed(
                                        fn_name,
                                        index,
                                        "a palette record",
                                        format!(
                                            "`style` has unrecognized option `{}`.",
                                            content_of_wtf8(k)
                                        ),
                                    ));
                                }
                            }
                        }
                    }
                    RuntimeValue::RuntimeRecord(sm) => {
                        for (k, member) in sm.iter() {
                            match k.as_str() {
                                Some("bold" | "dim") => {
                                    if !matches!(
                                        member,
                                        RuntimeValue::Data(Value::Boolean(_) | Value::Null)
                                    ) {
                                        return Err(fn_arg_not_well_formed(
                                            fn_name,
                                            index,
                                            "a palette record",
                                            format!(
                                                "`{}` must be a `Boolean` or a `Null`.",
                                                k.as_str().unwrap()
                                            ),
                                        ));
                                    }
                                }
                                Some("color" | "background") => {}
                                _ => {
                                    return Err(fn_arg_not_well_formed(
                                        fn_name,
                                        index,
                                        "a palette record",
                                        format!(
                                            "`style` has unrecognized option `{}`.",
                                            content_of_wtf8(k)
                                        ),
                                    ));
                                }
                            }
                        }
                    }
                    _ => {
                        return Err(fn_arg_not_well_formed(
                            fn_name,
                            index,
                            "a palette record",
                            "`style` must be a `Record` or a `Null`.",
                        ));
                    }
                }
            }
            for k in map.keys() {
                if k.as_str()
                    .and_then(flan_tty::PaletteKey::from_name)
                    .is_none()
                {
                    return Err(fn_arg_not_well_formed(
                        fn_name,
                        index,
                        "a palette record",
                        format!("Unknown span kind: `{}`.", content_of_wtf8(k)),
                    ));
                }
            }
            unreachable!("RuntimeRecord always holds at least one non-data value")
        }
        other => Err(fn_arg_class(fn_name, index, &["Record"], other)),
    }
}

fn call_tty_resolve_palette(
    palette_arg: &RuntimeValue,
    depth_arg: &RuntimeValue,
) -> Result<Option<RuntimeValue>, EvalError> {
    let name = "resolvePalette";
    let palette_val = validate_palette_arg(name, 1, palette_arg)?;
    let RuntimeValue::Data(Value::Symbol(sym)) = depth_arg else {
        return Err(fn_arg_class(name, 2, &["Symbol"], depth_arg));
    };
    let depth = match sym.as_str() {
        Some("ansi16") => ColorDepth::Ansi16,
        Some("xterm256") => ColorDepth::Xterm256,
        Some("rgb") => ColorDepth::Rgb,
        _ => {
            let sym_text = stringify_runtime_debug(depth_arg, Layout::Compact)?;
            return Err(fn_arg_wrong_value(
                name,
                2,
                "`@ansi16`, `@xterm256`, or `@rgb`",
                format!("`{sym_text}`"),
            ));
        }
    };
    let resolved = resolve_palette_record(palette_val, depth)
        .map_err(|why| fn_arg_not_well_formed(name, 1, "a palette record", why))?;
    Ok(Some(RuntimeValue::Data(resolved)))
}

fn call_tty_overlay_palette(
    palette_arg: &RuntimeValue,
    overrides_arg: &RuntimeValue,
) -> Result<Option<RuntimeValue>, EvalError> {
    let name = "overlayPalette";
    let Value::Record(base_rec) = validate_palette_arg(name, 1, palette_arg)? else {
        unreachable!("validated Record")
    };
    let Value::Record(over_rec) = validate_palette_arg(name, 2, overrides_arg)? else {
        unreachable!("validated Record")
    };

    let mut result: BTreeMap<Wtf8String, Value> = base_rec
        .iter()
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    for (span_key, style_val) in over_rec.iter() {
        if matches!(style_val, Value::Null) {
            result.remove(span_key);
            continue;
        }
        let Value::Record(over_style) = style_val else {
            unreachable!("validated style is Record or Null")
        };
        let mut props: BTreeMap<Wtf8String, Value> = match result.get(span_key) {
            Some(Value::Record(existing)) => existing
                .iter()
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect(),
            _ => BTreeMap::new(),
        };
        for (prop_key, prop_val) in over_style.iter() {
            if matches!(prop_val, Value::Null) {
                props.remove(prop_key);
            } else {
                props.insert(prop_key.clone(), prop_val.clone());
            }
        }
        result.insert(
            span_key.clone(),
            Value::Record(FabricRecord::from_map(props)?),
        );
    }
    Ok(Some(RuntimeValue::Data(Value::Record(
        FabricRecord::from_map(result)?,
    ))))
}
