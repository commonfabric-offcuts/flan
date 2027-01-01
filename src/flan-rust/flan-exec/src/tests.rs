//! Comprehensive unit tests for `flan-exec`: core language semantics,
//! functions/closures/guards/operators, checkpoint undo by cell identity, iterative
//! cycle-collecting GC, how much stack is taken, and earlier-entry source lookup.

use std::collections::HashMap;
use std::io::{self, Write};
use std::sync::{Arc, Mutex};

use flan_data_model::Value;
use flan_fval1::Layout;
use flan_parse::ParseMode;
use flan_util::LineLocator;

use crate::runtime_value::stringify_runtime_debug;
use crate::stack::{on_evaluator_stack, spawn_evaluator};
use crate::{EvalError, RuntimeValue, Session};

#[derive(Clone, Default)]
struct SharedBuf(Arc<Mutex<Vec<u8>>>);

impl SharedBuf {
    fn take_string(&self) -> String {
        String::from_utf8(self.0.lock().unwrap().clone()).unwrap()
    }
}

impl Write for SharedBuf {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn new_session() -> (Session, SharedBuf) {
    let out = SharedBuf::default();
    let err = SharedBuf::default();
    let session = Session::with_streams(
        Box::new(out.clone()),
        false,
        None,
        Box::new(err),
        false,
        None,
    );
    (session, out)
}

fn eval_debug(src: &str, mode: ParseMode) -> (Option<String>, String) {
    let (mut session, out) = new_session();
    let res = session
        .eval(src, Some("program"), mode)
        .unwrap_or_else(|e| {
            panic!(
                "eval failed on `{src}`: {}",
                session.format_error(&e, Some(src), Some("program"))
            )
        });
    let rendered = res.map(|v| stringify_runtime_debug(&v, Layout::Compact).unwrap());
    (rendered, out.take_string())
}

fn eval_err_msg(src: &str, mode: ParseMode) -> String {
    let (mut session, _) = new_session();
    let err = session
        .eval(src, Some("e"), mode)
        .expect_err("expected error");
    session.format_error(&err, Some(src), Some("e"))
}

// ---------------------------------------------------------------------------
// Core language semantics
// ---------------------------------------------------------------------------

#[test]
fn evaluates_metaclasses_object_ordering_and_floats() {
    assert_eq!(
        eval_debug("Int.class", ParseMode::Eval).0.as_deref(),
        Some("#Class(\"metaclass Int\")")
    );
    assert_eq!(
        eval_debug("Int.class.class", ParseMode::Eval).0.as_deref(),
        Some("#Class(Class)")
    );
    assert_eq!(
        eval_debug("Any.class.superclass", ParseMode::Eval)
            .0
            .as_deref(),
        Some("#Class(Class)")
    );
    assert_eq!(
        eval_debug("Int.class.superclass", ParseMode::Eval)
            .0
            .as_deref(),
        Some("#Class(\"metaclass Value\")")
    );
    assert_eq!(
        eval_debug("stdout < Int", ParseMode::Eval).0.as_deref(),
        Some("true")
    );
    assert_eq!(
        eval_debug("0.49999999999999994.round()", ParseMode::Eval)
            .0
            .as_deref(),
        Some("0.0")
    );
    assert_eq!(
        eval_debug("4503599627370497.0.round()", ParseMode::Eval)
            .0
            .as_deref(),
        Some("4503599627370497.0")
    );
    assert_eq!(
        eval_debug("(-1.0) ** infinity", ParseMode::Eval)
            .0
            .as_deref(),
        Some("nan")
    );
    assert_eq!(
        eval_debug("nan ** 0.0", ParseMode::Eval).0.as_deref(),
        Some("1.0")
    );
    assert_eq!(
        eval_debug("1.7976931348623157e308 ** 0.5", ParseMode::Eval)
            .0
            .as_deref(),
        Some("1.3407807929942596e+154")
    );
}

#[test]
fn reports_exact_spans_for_block_results_non_ascii_and_not_a_class() {
    let (mut session, _) = new_session();

    let src = "if ({ const x = Object; => x }) { => 1 }";
    let err = session.eval(src, Some("p"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        session.format_error(&err, Some(src), Some("p")),
        "p:1:5-30: A test must be a `Boolean`; got a value of class `\"metaclass Object\"`."
    );

    let src2 = "\"a😀b\"[1.5]";
    let err2 = session.eval(src2, Some("p"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        session.format_error(&err2, Some(src2), Some("p")),
        "p:1:1-10: Index must be an `Int`; got a value of class `Float`."
    );

    let src3 = "1.\"op new\"()";
    let err3 = session.eval(src3, Some("p"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        session.format_error(&err3, Some(src3), Some("p")),
        "p:1:1-12: Cannot use `new` with a value of class `Int`: it is not a class."
    );

    let src4 = "7.0 % 2 % 2";
    let err4 = session.eval(src4, Some("p"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        session.format_error(&err4, Some(src4), Some("p")),
        "p:1:1-7: Cannot take the remainder of a value of class `Float` and one of class `Int`."
    );
    let src5 = "[1 && 1]";
    let err5 = session.eval(src5, Some("p"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        session.format_error(&err5, Some(src5), Some("p")),
        "p:1:2: A test must be a `Boolean`; got a value of class `Int`."
    );
    let src6 = "1 + @a ";
    let err6 = session.eval(src6, Some("p"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        session.format_error(&err6, Some(src6), Some("p")),
        "p:1:1-6: Cannot add a value of class `Int` and one of class `Symbol`."
    );
    let src7 = "const x = 1 + @a // c\nx";
    let err7 = session.eval(src7, Some("p"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        session.format_error(&err7, Some(src7), Some("p")),
        "p:1:11-16: Cannot add a value of class `Int` and one of class `Symbol`."
    );
}

#[test]
fn evaluates_computed_pickle_payload_before_tag_check_and_locates_long_record_key() {
    let (mut session, out) = new_session();

    let src1 = "#({ stdout.printStr(\"t\"); => \"x\" })({ stdout.printStr(\"p\"); => 1 })";
    let e1 = session.eval(src1, Some("p"), ParseMode::Eval).unwrap_err();
    assert_eq!(out.take_string(), "tp");
    assert!(
        session
            .format_error(&e1, Some(src1), Some("p"))
            .contains("Pickle tag must be a `Symbol`; got a value of class `String`.")
    );

    let src2 = "#(`x`)(1 + @a)";
    let e2 = session.eval(src2, Some("p"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        session.format_error(&e2, Some(src2), Some("p")),
        "p:1:8-13: Cannot add a value of class `Int` and one of class `Symbol`."
    );

    let long_key = "x".repeat(1025);
    let src3 = format!("{{ (`{long_key}`): 1 }}");
    let e3 = session.eval(&src3, Some("p"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        session.format_error(&e3, Some(&src3), Some("p")),
        "p:1:1-1036: `symbol` too long: more than 1024 code points."
    );
}

#[test]
fn repl_tracks_underscore_implicit_let_and_rollback() {
    let (mut session, _) = new_session();
    assert!(
        session
            .eval("_", Some("repl"), ParseMode::Repl)
            .unwrap()
            .is_none()
    );
    let v = session
        .eval("10 + 5", Some("repl"), ParseMode::Repl)
        .unwrap()
        .unwrap();
    assert_eq!(stringify_runtime_debug(&v, Layout::Compact).unwrap(), "15");
    let v = session
        .eval("_ * 2", Some("repl"), ParseMode::Repl)
        .unwrap()
        .unwrap();
    assert_eq!(stringify_runtime_debug(&v, Layout::Compact).unwrap(), "30");
    assert!(
        session
            .eval("x = 1", Some("repl"), ParseMode::Repl)
            .unwrap()
            .is_none()
    );
    assert!(
        session
            .eval("x = 2; const y = 9; 1 / 0", Some("repl"), ParseMode::Repl)
            .is_err()
    );
    let v = session
        .eval("x", Some("repl"), ParseMode::Repl)
        .unwrap()
        .unwrap();
    assert_eq!(stringify_runtime_debug(&v, Layout::Compact).unwrap(), "2");
    assert!(session.eval("y", Some("repl"), ParseMode::Repl).is_err());
    assert!(
        session
            .eval("x = 99; 2 ** 600000", Some("repl"), ParseMode::Repl)
            .is_err()
    );
    let v = session
        .eval("x", Some("repl"), ParseMode::Repl)
        .unwrap()
        .unwrap();
    assert_eq!(stringify_runtime_debug(&v, Layout::Compact).unwrap(), "2");
}

#[test]
fn evaluates_deep_flat_chains() {
    let handle = spawn_evaluator(|| {
        let add_chain = vec!["1"; 50_000].join(" + ");
        let (res, _) = eval_debug(&add_chain, ParseMode::Eval);
        assert_eq!(res.as_deref(), Some("50000"));

        let pow_chain = vec!["1"; 50_000].join(" ** ");
        let (res, _) = eval_debug(&pow_chain, ParseMode::Eval);
        assert_eq!(res.as_deref(), Some("1"));
    })
    .expect("the thread starts");
    handle
        .join()
        .expect("the thread evaluated 50k chains cleanly");
}

#[test]
fn if_and_boolean_test_errors_locate_whole_operand() {
    assert_eq!(
        eval_err_msg("{ 1; const v = @b; => v } || true", ParseMode::Eval),
        "e:1:1-25: A test must be a `Boolean`; got a value of class `Symbol`."
    );
    assert_eq!(
        eval_err_msg("true && { 1; const v = @b; => v }", ParseMode::Eval),
        "e:1:9-33: A test must be a `Boolean`; got a value of class `Symbol`."
    );
    assert_eq!(
        eval_err_msg("if ({ 1; const v = @b; => v }) { => 1 }", ParseMode::Eval),
        "e:1:5-29: A test must be a `Boolean`; got a value of class `Symbol`."
    );
    assert_eq!(
        eval_err_msg("{ 1; =>? intrinsics.iota().name } || true", ParseMode::Eval),
        "e:1:1-33: Cannot use an expression which produces `void` as a test."
    );
    assert_eq!(
        eval_err_msg("1.\"\\e\\u{9b,2028,feff}\\t\\u{d800}\"()", ParseMode::Eval),
        "e:1:1-34: Cannot call `.\"\\e\\u{9b,2028,feff}\\t\\u{d800}\"()` on a value of class `Int`."
    );
    assert_eq!(
        eval_err_msg("1.\"\\e\\u{9b,2028,feff}\\t\\u{d800}\"", ParseMode::Eval),
        "e:1:1-32: Cannot get `.\"\\e\\u{9b,2028,feff}\\t\\u{d800}\"` of a value of class `Int`."
    );
    assert_eq!(
        eval_err_msg(
            "#ident(\"\\e\\u{9b,2028,feff}\\t\\u{d800}\")",
            ParseMode::Eval
        ),
        "e:1:1-38: Unbound variable: `\"\\e\\u{9b,2028,feff}\\t\\u{d800}\"`."
    );
    assert_eq!(
        eval_err_msg("!{ 1; const v = @b; => v }", ParseMode::Eval),
        "e:1:1-26: Cannot call `.\"op !\"()` on a value of class `Symbol`."
    );
}

#[test]
fn runtime_array_equality_record_stretches_and_hole_run_spans() {
    let eval_with_out = |src: &str| {
        let (mut session, out) = new_session();
        let res = session
            .eval(src, Some("e"), ParseMode::Eval)
            .map_err(|e| session.format_error(&e, Some(src), Some("e")));
        (res, out.take_string())
    };

    let deep = format!("{}1{}", "[".repeat(512), "]".repeat(512));
    let eq_src = format!(
        "const x = {deep}; const y = {deep}; [stdout, hole, x, 1] :==: [stdout, 1, y, hole]"
    );
    let (res, _) = eval_with_out(&eq_src);
    assert!(
        res.unwrap_err()
            .contains("Cannot compare the values: nesting too deep: more than 512 levels."),
        "expected nesting error when comparing index 2 before noticing hole at index 3"
    );

    let long_key = "a".repeat(1025);
    let rec_side_effect = format!("{{ (`{long_key}`): 1, b: {{ stdout.printStr(\"b\"); => 1 }} }}");
    let (res, printed) = eval_with_out(&rec_side_effect);
    assert_eq!(printed, "b");
    assert_eq!(
        res.unwrap_err(),
        "e:1:1-1071: `symbol` too long: more than 1024 code points."
    );

    let rec_stretch = format!("{{ (`{long_key}`): 1, b: 2 }}");
    let (res, _) = eval_with_out(&rec_stretch);
    assert_eq!(
        res.unwrap_err(),
        "e:1:1-1042: `symbol` too long: more than 1024 code points."
    );

    let rec_pieces = format!("{{ (`{long_key}`): 1, ...{{ b: 2 }}, c: 3 }}");
    let (res, _) = eval_with_out(&rec_pieces);
    assert_eq!(
        res.unwrap_err(),
        "e:1:3-1034: `symbol` too long: more than 1024 code points."
    );

    let (res, _) = eval_with_out("const n = 4294967295; [(1), hole * n]");
    assert_eq!(
        res.unwrap_err(),
        "e:1:23-37: Array too long: more than 4294967295 elements."
    );
    let (res, _) = eval_with_out("const n = 4294967295; [hole * n, hole * 1]");
    assert_eq!(
        res.unwrap_err(),
        "e:1:23-42: Array too long: more than 4294967295 elements."
    );
    let (res, printed) = eval_with_out(
        "const n = 4294967295; [hole * n, hole * 1, { stdout.printStr(\"x\"); => 1 }]",
    );
    assert_eq!(printed, "x");
    assert_eq!(
        res.unwrap_err(),
        "e:1:23-74: Array too long: more than 4294967295 elements."
    );
    let (res, _) = eval_with_out("const n = 4294967296; [1, hole * n]");
    assert_eq!(
        res.unwrap_err(),
        "e:1:27-34: Array too long: more than 4294967295 elements."
    );
}

#[test]
fn evaluates_string_display_width() {
    assert_eq!(
        eval_debug("\"\".displayWidth", ParseMode::Eval)
            .0
            .as_deref(),
        Some("0")
    );
    assert_eq!(
        eval_debug("\"hello\".displayWidth", ParseMode::Eval)
            .0
            .as_deref(),
        Some("5")
    );
    assert_eq!(
        eval_debug("\"世界\".displayWidth", ParseMode::Eval)
            .0
            .as_deref(),
        Some("4")
    );
    assert_eq!(
        eval_debug("\"e\\u{0301}\".displayWidth", ParseMode::Eval)
            .0
            .as_deref(),
        Some("1")
    );
    assert_eq!(
        eval_debug(
            "\"\\u{1f600}\\u{1f1fa}\\u{1f1f8}\".displayWidth",
            ParseMode::Eval
        )
        .0
        .as_deref(),
        Some("4")
    );
    assert_eq!(
        eval_debug("\"\\u{d800}\".displayWidth", ParseMode::Eval)
            .0
            .as_deref(),
        Some("0")
    );
    assert_eq!(
        eval_debug("\"\\u{1b}[31mhi\\u{1b}[0m\".displayWidth", ParseMode::Eval)
            .0
            .as_deref(),
        Some("2")
    );
}

#[test]
fn void_form_names_multiline_debug_and_float_pow() {
    let (mut session, _) = new_session();
    let val = session
        .eval("[stdout, \"a\\nb\"]", Some("e"), ParseMode::Eval)
        .unwrap()
        .unwrap();
    let stdout_compact = stringify_runtime_debug(
        &session
            .eval("stdout", Some("e"), ParseMode::Eval)
            .unwrap()
            .unwrap(),
        Layout::Compact,
    )
    .unwrap();
    let debug = stringify_runtime_debug(&val, Layout::Indented).unwrap();
    assert_eq!(
        debug,
        format!("[\n  {stdout_compact},\n  \"\"\"\n    a\n    b\n    -\"\"\"\n]")
    );

    assert!(
        eval_err_msg("(\"a\"[5]).\"op []\"(1)", ParseMode::Eval).ends_with(
            "Cannot use an expression which produces `void` as the receiver of a bracket form."
        )
    );
    assert!(
        eval_err_msg("(\"a\"[5]).\"get length\"()", ParseMode::Eval).ends_with(
            "Cannot use an expression which produces `void` as the receiver of a getter call."
        )
    );
    assert!(
        eval_err_msg("(\"a\"[5]).\"op [..]\"(0, 1)", ParseMode::Eval).ends_with(
            "Cannot use an expression which produces `void` as the receiver of a slice form."
        )
    );
    assert!(
        eval_err_msg("(\"a\"[5]).\"op ()\"(1)", ParseMode::Eval)
            .ends_with("Cannot use an expression which produces `void` as the receiver of a call.")
    );
    assert!(
        eval_err_msg("\"abc\".\"op []\"(\"a\"[5])", ParseMode::Eval)
            .ends_with("Cannot use an expression which produces `void` as a bracket key.")
    );
    assert!(
        eval_err_msg("\"abc\".\"op [..]\"(\"a\"[5], 1)", ParseMode::Eval)
            .ends_with("Cannot use an expression which produces `void` as a slice bound.")
    );

    let (pow_debug, _) = eval_debug("1988580363009869.0 ** 0.3125", ParseMode::Eval);
    assert_eq!(pow_debug.as_deref(), Some("60366.32440738044"));
}

#[test]
fn changed_copies_preserve_same_value_and_compare_replacements_past_limit() {
    on_evaluator_stack(|| {
        let wrap = |inner: &str, depth: usize| -> String {
            let mut s = String::with_capacity(inner.len() + depth * 2);
            for _ in 0..depth {
                s.push('[');
            }
            s.push_str(inner);
            for _ in 0..depth {
                s.push(']');
            }
            s
        };

        let deep_a = wrap("a", 512);
        let deep_b = wrap("b", 512);
        for (setup, expr) in [
            ("const a = [1];", "const b = a.append();"),
            ("const a = [1];", "const b = a.concat([]);"),
            ("const a = [1];", "const b = [].concat(a);"),
            ("const a = [1];", "const b = a.with(0, 1);"),
            ("const a = [1, hole];", "const b = a.without(1);"),
            ("const a = [1];", "const b = a.without();"),
            ("const a = [1];", "const b = a.overlay([hole]);"),
            ("const a = [1];", "const b = [hole].overlay(a);"),
            ("const a = [1];", "const b = a.overlay([1]);"),
            ("const a = { k: 1 };", "const b = a.with(@k, 1);"),
            ("const a = { k: 1 };", "const b = a.without(@missing);"),
            ("const a = { k: 1 };", "const b = a.overlay({});"),
            ("const a = { k: 1 };", "const b = {}.overlay(a);"),
            ("const a = [stdout];", "const b = a.append();"),
            ("const a = [stdout];", "const b = a.with(0, stdout);"),
            ("const a = [stdout];", "const b = a.overlay([stdout]);"),
            ("const a = { s: stdout };", "const b = a.with(@s, stdout);"),
            ("const a = { s: stdout };", "const b = a.without(@other);"),
            ("const a = { s: stdout };", "const b = {}.overlay(a);"),
        ] {
            let src = format!("{setup} {expr} => {deep_a} :==: {deep_b}");
            let (res, _) = eval_debug(&src, ParseMode::Program);
            assert_eq!(res.as_deref(), Some("true"), "failed on `{src}`");
        }

        let deep_zero = wrap("0", 512);
        for src in [
            format!("const x = {deep_zero}; const y = {deep_zero}; => [[x]].with(0, [y]).size"),
            format!("const x = {deep_zero}; const y = {deep_zero}; => [[x]].overlay([[y]]).size"),
            format!(
                "const x = {deep_zero}; const y = {deep_zero}; => {{ a: [x] }}.with(@a, [y]).size"
            ),
            format!(
                "const x = {deep_zero}; const y = {deep_zero}; => [[x], stdout].with(0, [y]).size"
            ),
        ] {
            assert!(
                eval_err_msg(&src, ParseMode::Program).ends_with(
                    "Cannot compare the values: nesting too deep: more than 512 levels."
                )
            );
        }

        let src_len_change = format!(
            "const x = {deep_zero}; const y = {deep_zero}; => [[x]].with(0, [y], 1, 2).length"
        );
        assert_eq!(
            eval_debug(&src_len_change, ParseMode::Program).0.as_deref(),
            Some("2")
        );
        let src_first_differs = format!(
            "const x = {deep_zero}; const y = {deep_zero}; => {{ a: 1, b: [x] }}.with(@a, 2, @b, [y]).size"
        );
        assert_eq!(
            eval_debug(&src_first_differs, ParseMode::Program)
                .0
                .as_deref(),
            Some("2")
        );
        let src_reordered = format!(
            "const x = {deep_zero}; const y = {deep_zero}; => {{ a: 1, b: [x] }}.with(@a, 1, @b, [y], @a, 2).size"
        );
        assert_eq!(
            eval_debug(&src_reordered, ParseMode::Program).0.as_deref(),
            Some("2")
        );
    });
}

#[test]
fn output_stream_surfaces_write_flush_and_broken_pipe_errors() {
    struct FailOnWrite;
    impl Write for FailOnWrite {
        fn write(&mut self, _buf: &[u8]) -> io::Result<usize> {
            Err(io::Error::from_raw_os_error(9)) // EBADF
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    struct FailOnlyOnFlush;
    impl Write for FailOnlyOnFlush {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            Ok(buf.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Err(io::Error::from_raw_os_error(28)) // ENOSPC
        }
    }

    struct BrokenPipeWriter;
    impl Write for BrokenPipeWriter {
        fn write(&mut self, _buf: &[u8]) -> io::Result<usize> {
            Err(io::Error::new(io::ErrorKind::BrokenPipe, "EPIPE"))
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    let mut s1 = Session::with_streams(
        Box::new(FailOnWrite),
        false,
        None,
        Box::new(SharedBuf::default()),
        false,
        None,
    );
    let err1 = s1
        .eval(
            "stdout.writeBytes(#0x[41])",
            Some("program"),
            ParseMode::Eval,
        )
        .unwrap_err();
    assert!(!err1.ends_run());
    assert_eq!(
        s1.format_error(&err1, Some("stdout.writeBytes(#0x[41])"), Some("program")),
        "program:1:1-26: Cannot write to `stdout`: EBADF."
    );

    let mut s2 = Session::with_streams(
        Box::new(FailOnlyOnFlush),
        false,
        None,
        Box::new(SharedBuf::default()),
        false,
        None,
    );
    let err2 = s2
        .eval("stdout.printStr(\"hi\")", Some("program"), ParseMode::Eval)
        .unwrap_err();
    assert!(!err2.ends_run());
    assert_eq!(
        s2.format_error(&err2, Some("stdout.printStr(\"hi\")"), Some("program")),
        "program:1:1-21: Cannot write to `stdout`: ENOSPC."
    );

    let mut s3 = Session::with_streams(
        Box::new(BrokenPipeWriter),
        false,
        None,
        Box::new(SharedBuf::default()),
        false,
        None,
    );
    let err3 = s3
        .eval("stdout.printStr(\"hi\")", Some("program"), ParseMode::Eval)
        .unwrap_err();
    assert!(matches!(err3, EvalError::ReaderGone));
    assert!(err3.ends_run());
}

#[test]
fn enforces_tag_place_and_reserved_reference_words() {
    assert_eq!(
        eval_debug("#a.b(1).tag", ParseMode::Eval).0.as_deref(),
        Some("@a.b")
    );
    assert_eq!(
        eval_debug("#quant(a.b: 1).unit", ParseMode::Eval)
            .0
            .as_deref(),
        Some("@a.b")
    );
    for (src, expected) in [
        ("{ a.b: 1 }", "e:1:3: Invalid record key: `a.b`."),
        ("{ a: 1, b.c: 2 }", "e:1:9: Invalid record key: `b.c`."),
        ("#base64 a.b", "e:1:9: Unexpected token `a`; expected `[`."),
        (
            "#base64 a.b@1",
            "e:1:9: Unexpected token `a`; expected `[`.",
        ),
        ("#0x a.b", "e:1:5: Unexpected token `a`; expected `[`."),
        ("#0x Aa.b: [", "e:1:5: Unexpected token `Aa`; expected `[`."),
        ("#quant a.b", "e:1:8: Unexpected token `a`; expected `(`."),
        (
            "#T@1 a.b",
            "e:1:6: Unexpected token `a`; expected `(`, `[`, or `{`.",
        ),
        (
            "#T@1 a.b@1",
            "e:1:6: Unexpected token `a`; expected `(`, `[`, or `{`.",
        ),
    ] {
        assert_eq!(
            eval_err_msg(src, ParseMode::Eval),
            expected,
            "wrong error for `{src}`"
        );
    }

    assert_eq!(flan_parse::reference_text_of(&"class this".into()), "this");
    assert_eq!(
        flan_parse::reference_text_of(&"class class".into()),
        "class"
    );
    for word in ["this", "super", "class", "import"] {
        assert_eq!(
            flan_parse::reference_text_of(&word.into()),
            format!("#ident(\"{word}\")")
        );
    }
    assert_eq!(
        flan_parse::reference_text_of(&"break this".into()),
        "#ident(\"break this\")"
    );

    for (name, expected) in [
        ("a", "a"),
        ("a b", "\"a b\""),
        ("import", "\"import\""),
        ("class this", "this"),
        ("break k", "breaker k"),
        ("break a b", "breaker #ident(\"a b\")"),
        ("break if", "breaker #ident(\"if\")"),
        ("break break", "\"break break\""),
    ] {
        assert_eq!(flan_parse::variable_text_of(&name.into()), expected);
    }
}

// ---------------------------------------------------------------------------
// Functions, captures, guards, operators, messages, GC, rollback, spans
// ---------------------------------------------------------------------------

#[test]
fn functions_closures_params_return_and_mutual_recursion() {
    // Basic arrow & block functions, `.name`, `.iota.name`, debug formatting.
    assert_eq!(
        eval_debug(
            "fn add(a, b) => a + b; => [add(2, 3), add.name, add.iota.name, add.class.name]",
            ParseMode::Eval
        )
        .0
        .as_deref(),
        Some("[5,@add,\"add\",@Function]")
    );
    assert_eq!(
        eval_debug(
            "const f = fn (x) => x; => [f(7), f.name, f.iota.name?]",
            ParseMode::Eval
        )
        .0
        .as_deref(),
        Some("[7,@\"(anonymous)\",false]")
    );
    assert_eq!(
        eval_debug("fn named() => 1; => named", ParseMode::Eval)
            .0
            .as_deref(),
        Some("#Function(named)")
    );
    assert_eq!(
        eval_debug("fn (x) => x", ParseMode::Eval).0.as_deref(),
        Some("#Function(10)")
    );

    // Optional, rest, keyword, optional keyword, keyword rest, placeholders, spreads, computed keywords.
    assert_eq!(
        eval_debug(
            "fn f(a, ?b, ...rest, k: kv, :?opt, ...: more) => [a, b ?? 0, rest, kv, opt ?? @none, more]\n\
             const key = @dyn\n\
             => f(...[1, 2, 3, 4], k: 10, (key): 99, ...: { extra: @ok, k: 20 })",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[1,2,[3,4],20,@none,{dyn:99,extra:@ok}]")
    );
    assert_eq!(
        eval_debug(
            "fn p(-, ?-, ...-, req: -, opt: ?-, ...: -) => @ok\n\
             => p(1, 2, 3, req: 4, extra: 5)",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("@ok")
    );

    // `return`, `return expr`, `return ?expr`.
    assert_eq!(
        eval_debug(
            "fn sign(n) {\n\
               if (n < 0) { return @neg }\n\
               if (n == 0) { return @zero }\n\
               return @pos\n\
             }\n\
             => [sign(-3), sign(0), sign(9)]",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[@neg,@zero,@pos]")
    );
    assert_eq!(
        eval_debug(
            "fn maybe(flag) {\n\
               if (flag) { return }\n\
               return ?void\n\
             }\n\
             => [maybe(true)?, maybe(false)?]",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[false,false]")
    );

    // Standalone self-recursion, and an outer variable of an anonymous function's `.name` + closures over mutable `let` (promoted to Cell).
    assert_eq!(
        eval_debug(
            "const fact = fn f(n) => (n <= 1) ? 1 : n * f(n - 1)\n\
             const #ident(\"(anonymous)\") = fact\n\
             const anonFact = fn (n) => #ident(\"(anonymous)\")(n)\n\
             => [fact(6), anonFact(6)]",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[720,720]")
    );
    assert_eq!(
        eval_debug(
            "fn makeCounter(start) {\n\
               let n = start\n\
               => fn (step) { n += step; => n }\n\
             }\n\
             const c = makeCounter(10)\n\
             => [c(1), c(5), c(2)]",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[11,16,18]")
    );

    // Mutual recursion (`FuncsRun`).
    assert_eq!(
        eval_debug(
            "fn isEven(n :: Int) :: Boolean => (n == 0) ? true : isOdd(n - 1)\n\
             fn isOdd(n :: Int) :: Boolean => (n == 0) ? false : isEven(n - 1)\n\
             => [isEven(10), isOdd(10), isEven(7), isOdd(7)]",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[true,false,false,true]")
    );

    // `op ()` method call and `ApplyMessage`.
    assert_eq!(
        eval_debug(
            "fn mul(a, b) => a * b\n\
             const m = #.\"op ()\"(6, 7)\n\
             => [mul.\"op ()\"(3, 4), mul(*m)]",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[12,42]")
    );

    // Function arity / keyword errors.
    assert_eq!(
        eval_err_msg("fn add(a, b) => a + b; => add(1)", ParseMode::Eval),
        "e:1:27-32: Function `add` takes 2 arguments; got 1."
    );
    assert_eq!(
        eval_err_msg("fn kw(a: x) => x; => kw()", ParseMode::Eval),
        "e:1:22-25: Function `kw` requires the keyword argument `a`."
    );
    assert_eq!(
        eval_err_msg("fn kw(a: x) => x; => kw(a: 1, b: 2)", ParseMode::Eval),
        "e:1:22-35: Function `kw` does not take the keyword argument `b`."
    );

    // Stack overflow limit (`MAX_CALL_DEPTH = 512`, `ends_run: true`).
    let (mut s, _) = new_session();
    let src = "fn inf(n) => inf(n + 1); => inf(0)";
    let err = s.eval(src, Some("e"), ParseMode::Eval).unwrap_err();
    assert!(err.ends_run());
    assert!(
        s.format_error(&err, Some(src), Some("e"))
            .contains("The engine failed: the stack overflowed.")
    );
}

#[test]
fn guards_on_const_let_params_results_and_evaluation_order() {
    // Dynamic guard naming a sibling function in a `FuncsRun`.
    assert_eq!(
        eval_debug(
            "fn f(a :: g) { => a }; fn g(x) { => x }; => f == f",
            ParseMode::Eval
        )
        .0
        .as_deref(),
        Some("true")
    );

    // `const` & `let` guards (initial + subsequent assignment + compound assignment).
    assert_eq!(
        eval_debug(
            "const a :: Int = 1\n\
             let b :: Int = 2\n\
             b += 3\n\
             let c :: ?String\n\
             const c0 = c?\n\
             c = \"hi\"\n\
             => [a, b, c0, c]",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[1,5,false,\"hi\"]")
    );
    assert_eq!(
        eval_err_msg("const a :: Int = \"no\"; => a", ParseMode::Eval),
        "e:1:12-14: The value must be accepted by `Int`; got a value of class `String`."
    );
    assert_eq!(
        eval_err_msg("let b :: Int = 1; b = \"no\"; => b", ParseMode::Eval),
        "e:1:19-26: The value must be accepted by `Int`; got a value of class `String`."
    );

    // Guarded `let` rejects bad assignment without mutating cell (REPL check).
    let (mut s, _) = new_session();
    s.eval("let n :: Int = 42", Some("entry1"), ParseMode::Repl)
        .unwrap();
    let err = s
        .eval("n = \"bad\"", Some("entry2"), ParseMode::Repl)
        .unwrap_err();
    assert!(!err.ends_run());
    assert_eq!(
        s.format_error(&err, Some("n = \"bad\""), Some("entry2")),
        "entry2:1:1-9: The value must be accepted by `Int`; got a value of class `String`."
    );
    let v = s
        .eval("n", Some("entry3"), ParseMode::Repl)
        .unwrap()
        .unwrap();
    assert_eq!(stringify_runtime_debug(&v, Layout::Compact).unwrap(), "42");

    // Parameter guards (including placeholder and `unused`, skipping omitted optional).
    assert_eq!(
        eval_debug(
            "fn f(x :: Int, - :: Boolean, unused z :: Symbol, y :: ?String) :: Int => (y? ? x + 1 : x)\n\
             => [f(10, true, @a), f(10, false, @b, \"hi\")]",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[10,11]")
    );
    assert_eq!(
        eval_err_msg("fn f(- :: Int) => 1; => f(\"x\")", ParseMode::Eval),
        "e:1:25-30: The value must be accepted by `Int`; got a value of class `String`."
    );

    // Result guards (`:: G`, `:: ?G`, `:: void`, `VoidResult` located at result guard).
    assert_eq!(
        eval_err_msg("fn bad(x) :: Int => x; => bad(\"oops\")", ParseMode::Eval),
        "e:1:14-16: The value must be accepted by `Int`; got a value of class `String`."
    );
    assert_eq!(
        eval_err_msg(
            "fn maybe(flag) :: Int { if (flag) { return 7 } }; => maybe(false)",
            ParseMode::Eval,
        ),
        "e:1:19-21: Cannot return `void` from this function."
    );
    assert_eq!(
        eval_debug(
            "fn opt(flag) :: ?Int { if (flag) { return 7 } }; => [opt(true), opt(false)?]",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[7,false]")
    );
    assert_eq!(
        eval_debug(
            "let total = 0\n\
             fn add(n :: Int) :: void { if (n <= 0) { return }; total += n }\n\
             add(3); add(-1); add(4)\n\
             => total",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("7")
    );
}

#[test]
fn operators_as_instanceof_bitwise_wrangler_presence_and_messages() {
    // Bitwise operators and compound bitwise assignments.
    assert_eq!(
        eval_debug(
            "let x = 0b1100\n\
             x &= 0b1010\n\
             x |= 0b0011\n\
             x ^= 0b0101\n\
             x <<= 2\n\
             x >>= 1\n\
             => [x, ~5, ~-6, -5 >> 1, 1 << -1]",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[28,-6,5,-3,0]")
    );

    // `as` coercions and `instanceof` + `Class.accepts`/`assertAccepts`.
    assert_eq!(
        eval_debug(
            "[\n\
               5 as Float,\n\
               4.0 as Int,\n\
               (-0.0) as Int,\n\
               \"a😀b\" as Array,\n\
               [#char(\"a\"), #char(\"😀\"), #char(\"b\")] as String,\n\
               \"a b\" as Symbol,\n\
               @a as String,\n\
               #0x[01ff] as Array,\n\
               [1, 255] as Blob,\n\
               { b: 2, a: 1 } as Array,\n\
               [{ key: @x, value: 1 }] as Record,\n\
               1 instanceof Int,\n\
               1 instanceof Value,\n\
               1 instanceof Object,\n\
               Int.accepts(1),\n\
               Int.accepts(1.0)\n\
             ]",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some(
            "[5.0,4,0,[#char(\"a\"),#char(\"😀\"),#char(\"b\")],\"a😀b\",@\"a b\",\"a\",[1,255],#0x[01ff],[{key:@a,value:1},{key:@b,value:2}],{x:1},true,true,false,true,false]"
        )
    );
    assert_eq!(
        eval_err_msg("9007199254740993 as Float", ParseMode::Eval),
        "e:1:1-25: Cannot convert a value of class `Int` to class `Float`: `9007199254740993` is too large to be exact."
    );
    assert_eq!(
        eval_err_msg("2.7 as Int", ParseMode::Eval),
        "e:1:1-10: Cannot convert a value of class `Float` to class `Int`: `2.7` is not integral."
    );
    assert_eq!(
        eval_err_msg("1 instanceof 5", ParseMode::Eval),
        "e:1:1-14: Cannot use `instanceof` with a value of class `Int`: it is not a class."
    );
    assert_eq!(
        eval_err_msg("Int.assertAccepts(\"a\")", ParseMode::Eval),
        "e:1:1-22: The value must be accepted by `Int`; got a value of class `String`."
    );

    // `??`, `expr?`, ternary.
    assert_eq!(
        eval_debug(
            "[void ?? void ?? 42, (void)?, (0)?, true ? 1 : 2, false ? 1 : 2]",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[42,false,true,1,2]")
    );

    // `MessageLiteral`, `intrinsics.message`, `ApplyMessage`, runtime messages with objects.
    assert_eq!(
        eval_debug(
            "const name = @with\n\
             const msg = #.(name)(@b, 2)\n\
             const rmsg = #.hold(stdout, k: Int)\n\
             => [{ a: 1 }(*msg), msg.name, msg.args, rmsg.args.length, rmsg.keywords[@k] == Int, intrinsics.message(@m, [1], { a: 2 }) == #.m(1, a: 2)]",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[{a:1,b:2},@with,[@b,2],1,true,true]")
    );
    assert_eq!(
        eval_err_msg(
            "fn f(...xs) => xs; => f(...[1, hole, ...[2]])",
            ParseMode::Eval
        ),
        "e:1:28-44: Arguments must not have holes; index 1 is a hole."
    );
}

#[test]
fn checkpoint_rollback_by_cell_identity_covers_captured_private_aliased_and_shadowed_lets() {
    let (mut s, _) = new_session();

    // 1. Top-level `let` mutated through a closure.
    s.eval("let x = 0", Some("entry1"), ParseMode::Repl)
        .unwrap();
    s.eval("fn setX() { x = 9 }", Some("entry2"), ParseMode::Repl)
        .unwrap();
    let err = s
        .eval("setX(); 2 ** 524288", Some("entry3"), ParseMode::Repl)
        .unwrap_err();
    assert!(err.ends_run());
    let v = s
        .eval("x", Some("entry4"), ParseMode::Repl)
        .unwrap()
        .unwrap();
    assert_eq!(stringify_runtime_debug(&v, Layout::Compact).unwrap(), "0");

    // 2. Private local captured `let` (not in top-level map at all!).
    s.eval(
        "const pair = { let n = 10; => [fn (v) { n = v }, fn () => n] }",
        Some("entry5"),
        ParseMode::Repl,
    )
    .unwrap();
    // Mutate twice (aliased writes) then trigger `ends_run` -> must restore first pre-entry value `10`!
    let err = s
        .eval(
            "pair[0](20); pair[0](30); 2 ** 524288",
            Some("entry6"),
            ParseMode::Repl,
        )
        .unwrap_err();
    assert!(err.ends_run());
    let v = s
        .eval("pair[1]()", Some("entry7"), ParseMode::Repl)
        .unwrap()
        .unwrap();
    assert_eq!(stringify_runtime_debug(&v, Layout::Compact).unwrap(), "10");

    // 3. Shadowed `let` name: outer captured cell still rolled back!
    let err = s
        .eval(
            "{ let x = 50; setX(); x = 60; x; 2 ** 524288 }",
            Some("entry8"),
            ParseMode::Repl,
        )
        .unwrap_err();
    assert!(err.ends_run());
    let v = s
        .eval("x", Some("entry9"), ParseMode::Repl)
        .unwrap()
        .unwrap();
    assert_eq!(stringify_runtime_debug(&v, Layout::Compact).unwrap(), "0");

    // 4. Catchable error (`1 / 0`) preserves mutations while discarding new decls.
    let err = s
        .eval(
            "setX(); pair[0](77); const uncommitted = 1; 1 / 0",
            Some("entry10"),
            ParseMode::Repl,
        )
        .unwrap_err();
    assert!(!err.ends_run());
    let v = s
        .eval("[x, pair[1]()]", Some("entry11"), ParseMode::Repl)
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&v, Layout::Compact).unwrap(),
        "[9,77]"
    );
    assert!(
        s.eval("uncommitted", Some("entry12"), ParseMode::Repl)
            .is_err()
    );
}

#[test]
fn cycle_collecting_gc_bounds_heap_while_keeping_escaped_mutual_closures_live() {
    let (mut s, _) = new_session();

    // Escape a mutually recursive pair into top-level REPL bindings.
    s.eval(
        "fn isEven(n) => (n == 0) ? true : isOdd(n - 1)\n\
         fn isOdd(n) => (n == 0) ? false : isEven(n - 1)",
        Some("entry1"),
        ParseMode::Repl,
    )
    .unwrap();

    // Run 10,000 iterations creating local self-recursive functions AND mutable
    // closure-cell cycles in one program!
    let mut body = String::with_capacity(10_000 * 64);
    for _ in 0..10_000 {
        body.push_str("{ fn step() { => 1 }; step(); let ?c; fn cyc() => c; c = cyc; cyc() };\n");
    }
    body.push_str("=> 1");
    let res = s
        .eval(&body, Some("entry2"), ParseMode::Repl)
        .unwrap()
        .unwrap();
    assert_eq!(stringify_runtime_debug(&res, Layout::Compact).unwrap(), "1");

    // Heap live counts must stay strictly bounded O(1) (well below 10,000!).
    let (live_funcs, live_cells) = s.live_heap_counts();
    assert!(
        live_funcs < 2048,
        "expected bounded live_funcs after GC, got {live_funcs}"
    );
    assert!(
        live_cells < 2048,
        "expected bounded live_cells after GC, got {live_cells}"
    );

    // Escaped mutually recursive functions remain intact and callable.
    let v = s
        .eval(
            "[isEven(12), isOdd(12), isEven(9)]",
            Some("entry3"),
            ParseMode::Repl,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&v, Layout::Compact).unwrap(),
        "[true,false,false]"
    );
}

/// A guard can be made of guards, and so on, with no call of a function in between.
#[test]
fn guards_of_guards_stop_before_the_end_of_the_stack() {
    let src = r#"
import { arrayOf, exact } from core:guards
let guard = exact(1)
let value = 1
let i = 0
while (i < 100000) { guard = arrayOf(guard); value = [value]; i += 1 }
=> guard.accepts(value)
"#;
    let thread = std::thread::Builder::new().stack_size(2 << 20).spawn(|| {
        crate::declare_stack(2 << 20);
        eval_err_msg(src, ParseMode::Program)
    });
    let message = thread.expect("the thread starts").join().expect("it ends");
    assert_eq!(message, "The engine failed: the stack overflowed.");
}

/// A program can run out of calls, or out of the machine's stack, which only a very long or deep
/// expression does. What it and others see of that is the same.
#[test]
fn running_out_of_stack_is_seen_the_same_however_it_comes() {
    // This is enough for all the calls which a vat can make, also in a debug build, but not for
    // the chain.
    const STACK_BYTES: usize = 8 << 20;
    let work = || {
        crate::declare_stack(STACK_BYTES);
        let chain = format!("fn go() => {}", vec!["1"; 20_000].join(" + "));
        for go in ["fn go() => 1 + go()", &chain] {
            let what = &go[..19];
            // In the program itself, nothing catches it, and no `finally` is run.
            let (mut session, out) = new_session();
            let src = format!(
                "{go}\ntry {{ go() }} catch (unused e) {{ stdout.printStr(\"caught\") }} finally {{ stdout.printStr(\"finally\") }}"
            );
            let err = session.eval(&src, None, ParseMode::Program).unwrap_err();
            let shown = session.format_error(&err, Some(&src), None);
            assert_eq!(shown, "The engine failed: the stack overflowed.", "{what}");
            assert_eq!(out.take_string(), "", "{what}");

            // In a session, the next entry works, and has what the ones before left.
            let (mut session, _) = new_session();
            let mut entry = |src: &str| session.eval(src, None, ParseMode::Repl);
            entry("let n = 1").expect("a value");
            entry(&format!("{go}\nn = 2; go()")).expect_err("no stack");
            let n = entry("n").expect("a value").expect("non-void");
            assert_eq!(
                stringify_runtime_debug(&n, Layout::Compact).unwrap(),
                "1",
                "{what}"
            );

            // In a vat, it ends only that vat, and the call into the vat is an
            // error.
            let src = format!(
                r#"
import {{ flanCode }} from core:dataFormats
const vat = vats.make(flanCode.parse("""
  {go}
  fn main() => fn () => try {{ => go() }} catch (unused e) {{ => 0 }}
"""))
const f = vat.init()
const problems = [1, 2].map(fn (-, -) => try {{ => f() }} catch (e) {{ => e.problem }})
=> [...problems, vat.endReason]
"#
            );
            let (val, _) = eval_debug(&src, ParseMode::Program);
            let ended =
                r#"#core.problem.VatEnded@1{reason:"The engine failed: the stack overflowed."}"#;
            let reason = "#core.problem.EngineFailure@1{kind:@stackOverflow}";
            assert_eq!(
                val.unwrap(),
                format!("[{ended},{ended},{reason}]"),
                "{what}"
            );
        }
    };
    let thread = std::thread::Builder::new().stack_size(STACK_BYTES);
    let result = thread.spawn(work).expect("the thread starts").join();
    result.expect("the work ends");
}

/// Holds how many bytes of the machine's stack a call of a Flan function takes, for each shape of
/// recursion in the table under "Recursion depth" of `docs/limits.md`, and some more. How deeply
/// Flan can nest on a given stack depends on these. On WASM, where the host may give just 2 MiB,
/// nothing else makes sure that the manual's guarantee holds.
///
/// **When this fails**, look first for a method of the evaluator which the compiler has come to
/// merge into another, so that each call takes the stack of both. A small change somewhere else can
/// cause that. `#[inline(never)]` keeps two apart, and what a method needs only now and then is
/// better off in one of its own. If it's a new compiler, or what's new is worth its bytes in every
/// call, write what's measured here instead: the test shows it with `--nocapture`.
#[test]
fn calls_take_no_more_of_the_stack_than_they_should() {
    /// What each may take beyond what's written here. A method which is merged into another adds
    /// more than this in a release build, and a good deal more in a debug build.
    const MARGIN: usize = if cfg!(debug_assertions) { 400 } else { 100 };

    // What each took when it was last measured: on ARM in a release and in a debug build, and on
    // x86-64 in the same. The release build is without link-time optimization, as
    // `scripts/dev-test` makes it.
    let shapes = [
        (
            "fn f(n) => (n == 0) ? 0 : f(n - 1)",
            [2064, 6640, 1984, 6128],
        ),
        (
            "fn f(n) { => (n == 0) ? 0 : f(n - 1) }",
            [2752, 9200, 2640, 8448],
        ),
        (
            "fn f(n) { => if (n == 0) { => 0 } else { => f(n - 1) } }",
            [3440, 11760, 3296, 10768],
        ),
        (
            "fn f(n) { if (n == 0) { return 0 }; return f(n - 1) }",
            [3392, 10576, 3216, 9680],
        ),
        (
            "fn f(n) { if (n == 0) { return 1 }; return n * f(n - 1) }",
            [4432, 13808, 4192, 12608],
        ),
        (
            "fn f(n) { if (n != 0) { const m = n - 1; return f(m) }; return 0 }",
            [4736, 15440, 4464, 14080],
        ),
        (
            "fn f(n) { while (true) { if (n == 0) { return 0 }; return f(n - 1) } }",
            [7344, 24368, 6928, 22128],
        ),
        (
            "class C { public f(n) { if (n == 0) { return 0 }; return this.f(n - 1) } }; const c = new C(); fn f(n) => c.f(n)",
            [3824, 11568, 3664, 10624],
        ),
        (
            "fn f(n) => (n == 0) ? 0 : [0].map(fn (-, -) => f(n - 1))[0]",
            [6528, 25504, 6240, 23440],
        ),
        (
            "fn f(n) { if (n == 0) { return 0 }; try { return f(n - 1) } finally { void } }",
            [5280, 16064, 4960, 14720],
        ),
    ];
    let column =
        usize::from(cfg!(debug_assertions)) + 2 * usize::from(cfg!(target_arch = "x86_64"));

    on_evaluator_stack(move || {
        for (shape, measured) in shapes {
            let taken = |depth: usize| {
                let src = format!("{shape}\n=> f({depth})");
                crate::stack::stack_taken(|| {
                    eval_debug(&src, ParseMode::Program);
                })
            };
            let bytes = (taken(250) - taken(50)) / 200;
            println!("{bytes:6}, where it was {:6}  {shape}", measured[column]);
            assert!(
                bytes <= measured[column] + MARGIN,
                "a call takes {bytes} bytes, where it took {}: {shape}",
                measured[column]
            );
        }
    });
}

#[test]
fn runs_10k_statement_function_and_deep_guarded_calls() {
    let handle = spawn_evaluator(|| {
        // 10,000-statement flat function body.
        let mut src = String::from("fn big() :: Int {\n  let n = 0\n");
        for _ in 0..10_000 {
            src.push_str("  n += 1\n");
        }
        src.push_str("  => n\n}\n=> big()");
        let (res, _) = eval_debug(&src, ParseMode::Eval);
        assert_eq!(res.as_deref(), Some("10000"));

        // Deep guarded calls (300 levels deep, well under MAX_CALL_DEPTH=512).
        let deep_guarded =
            "fn down(n :: Int) :: Int => (n == 0) ? 0 : down(n - 1) + 1\n=> down(300)";
        let (res, _) = eval_debug(deep_guarded, ParseMode::Eval);
        assert_eq!(res.as_deref(), Some("300"));
    })
    .expect("the thread starts");
    handle
        .join()
        .expect("the thread ran 10k statements and 300-deep guarded calls cleanly");
}

#[test]
fn formats_errors_in_earlier_repl_entries_with_line_and_column() {
    let (mut s, _) = new_session();

    let e1 = "fn g() { => 1 / 0 }";
    s.eval(e1, Some("entry1"), ParseMode::Repl).unwrap();

    let e2 = "g()";
    let err = s.eval(e2, Some("entry2"), ParseMode::Repl).unwrap_err();
    assert_eq!(
        s.format_error(&err, Some(e2), Some("entry2")),
        "entry1:1:13-17: Division by zero."
    );

    // Result guard failure inside an earlier-entry function also locates back to its defining entry.
    let e3 = "fn bad(x) :: Int => x";
    s.eval(e3, Some("entry3"), ParseMode::Repl).unwrap();

    let e4 = "bad(\"oops\")";
    let err2 = s.eval(e4, Some("entry4"), ParseMode::Repl).unwrap_err();
    assert_eq!(
        s.format_error(&err2, Some(e4), Some("entry4")),
        "entry3:1:14-16: The value must be accepted by `Int`; got a value of class `String`."
    );
}

#[test]
fn named_blocks_breakers_while_try_throw_and_exit() {
    // Named blocks, `breaker <name>`, cross-closure break/return, and `BreakerFinished`.
    assert_eq!(
        eval_debug(
            "block done {\n\
               const f = fn () { break done @fromClosure }\n\
               f()\n\
               => @unreachable\n\
             }",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("@fromClosure")
    );
    assert_eq!(
        eval_debug(
            "let saved = null\n\
             block k { saved = breaker k }\n\
             => try { saved.break(2) } catch (e) { => e.problem }",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("#core.problem.BreakerFinished@1{breakerName:@\"break k\"}")
    );
    assert_eq!(
        eval_debug(
            "let saved = null\n\
             fn f() { saved = #ident(\"break return\"); return 1 }\n\
             f()\n\
             => try { saved.break(2) } catch (e) { => e.problem }",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("#core.problem.BreakerFinished@1{breakerName:@\"break return\"}")
    );

    // `while`, `break`, `continue`, and `try`/`catch`/`finally` ordering + overrides.
    assert_eq!(
        eval_debug(
            "let log = []\n\
             let i = 0\n\
             const out = while (i < 5) {\n\
               i += 1\n\
               if (i == 2) { continue }\n\
               try {\n\
                 if (i == 4) { break @stopped }\n\
                 log = log.append(i)\n\
               } finally {\n\
                 log = log.append(-i)\n\
               }\n\
             }\n\
             => [out, log]",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[@stopped,[1,-1,3,-3,-4]]")
    );
    assert_eq!(
        eval_debug(
            "block k { try { break k 1 } finally { break k 2 } }",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("2")
    );

    // `throw` (unbraced, braced with `cause`/`stack`, rethrow preserving stack, RuntimePickle).
    assert_eq!(
        eval_debug(
            "const e1 = try { => [1][@x] } catch (e) { => e }\n\
             const e2 = try { throw { #my.Wrap@1(@outer), cause: e1, stack: [] } } catch (e) { => e }\n\
             => [e2.problem, e2.cause.problem, e2.stack, e1.cause?]",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[#my.Wrap@1(@outer),#core.problem.IndexNotInt@1{className:@Symbol},[],false]")
    );
    assert_eq!(
        eval_debug(
            "const f = fn () => 42\n\
             => try { throw #my.WithFn@1(f) } catch (e) { => (e.problem.payload)() }",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("42")
    );

    // Stack capture across named/anonymous calls and result-guard failure inside callee.
    assert_eq!(
        eval_debug(
            "fn inner() { throw #a@1(1) }\n\
             const mid = fn () { return inner() }\n\
             fn outer() { return mid() }\n\
             => try { => outer() } catch (e) { => [e.stack.length, e.stack[0][@name], e.stack[1][@name]?, e.stack[2][@name], e.stack[3][@name]?] }",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[4,@inner,false,@outer,false]")
    );
    assert_eq!(
        eval_debug(
            "fn bad() :: Int { => \"nope\" }\n\
             => try { => bad() } catch (e) { => [e.stack.length, e.stack[0][@name]] }",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[2,@bad]")
    );

    // `ends_run` errors bypass both `catch` and `finally` and roll back REPL checkpoints.
    let (mut s, out) = new_session();
    s.eval("let x = 10", Some("e1"), ParseMode::Repl).unwrap();
    let err = s
        .eval(
            "x = 99; try { throw 5 } catch { stdout.printStr(\"NO1\") } finally { stdout.printStr(\"NO2\") }",
            Some("e2"),
            ParseMode::Repl,
        )
        .unwrap_err();
    assert!(err.ends_run());
    assert!(out.0.lock().unwrap().is_empty());
    let rolled = s.eval("x", Some("e3"), ParseMode::Repl).unwrap().unwrap();
    assert_eq!(
        stringify_runtime_debug(&rolled, Layout::Compact).unwrap(),
        "10"
    );

    // `intrinsics.exit.break` ends the run at once, bypassing `catch` and `finally`,
    // and returns `EvalError::Exit` while preserving prior output.
    let (mut s, out) = new_session();
    let exit_err = s
        .eval(
            "try { stdout.printStr(\"PRE\"); intrinsics.exit.break(7) } catch { stdout.printStr(\"NO\") } finally { stdout.printStr(\"FIN\") }",
            Some("prog"),
            ParseMode::Eval,
        )
        .unwrap_err();
    assert!(matches!(exit_err, EvalError::Exit(7)));
    assert_eq!(
        String::from_utf8(out.0.lock().unwrap().clone()).unwrap(),
        "PRE"
    );
}

#[test]
fn runs_deep_try_finally_and_while_loop_with_bounded_gc() {
    let handle = spawn_evaluator(|| {
        // 2,000 nested `try`/`finally` blocks unwinding via `throw`.
        let depth = 2_000usize;
        let mut src = String::from("let n = 0\ntry {\n");
        for _ in 0..depth {
            src.push_str("try { ");
        }
        src.push_str("throw #my.Deep@1(0)");
        for _ in 0..depth {
            src.push_str(" } finally { n += 1 }");
        }
        src.push_str("\n} catch (unused e) {}\n=> n");
        let (res, _) = eval_debug(&src, ParseMode::Eval);
        assert_eq!(res.as_deref(), Some("2000"));

        // Tight `while` loop creating 10,000 closure-cell cycles keeps heap bounded.
        let (mut s, _) = new_session();
        let loop_src = "\
                let i = 0\n\
                while (i < 10000) {\n\
                  let ?c\n\
                  fn cyc() => c\n\
                  c = cyc\n\
                  cyc()\n\
                  i += 1\n\
                }\n\
                => i";
        let val = s
            .eval(loop_src, Some("prog"), ParseMode::Eval)
            .unwrap()
            .unwrap();
        assert_eq!(
            stringify_runtime_debug(&val, Layout::Compact).unwrap(),
            "10000"
        );
        let (live_funcs, live_cells) = s.live_heap_counts();
        assert!(
            live_funcs < 2048,
            "expected bounded live_funcs after while-loop GC, got {live_funcs}"
        );
        assert!(
            live_cells < 2048,
            "expected bounded live_cells after while-loop GC, got {live_cells}"
        );
    })
    .expect("the thread starts");
    handle
        .join()
        .expect("the thread ran deep try/finally and bounded while loop cleanly");
}

#[test]
fn return_breaker_is_a_breaker_and_stack_overflow_is_unlocated() {
    let (mut s, _) = new_session();

    // Active `#ident("break return")` is a `Breaker` whose `.break(val)` returns
    // from its enclosing function even through a nested closure.
    let v = s
        .eval(
            "fn f() { const b = #ident(\"break return\"); const g = fn () { b.break(5) }; g(); return 1 }; => f()",
            Some("program"),
            ParseMode::Eval,
        )
        .unwrap()
        .unwrap();
    assert_eq!(stringify_runtime_debug(&v, Layout::Compact).unwrap(), "5");

    // Its class is `Breaker`, and calling `.break()` after the call finishes fails
    // with `BreakerFinished`.
    let cls = s
        .eval(
            "fn f() { const b = #ident(\"break return\"); return b }; => f().class.name",
            Some("program"),
            ParseMode::Eval,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&cls, Layout::Compact).unwrap(),
        "@Breaker"
    );

    let late_src = "fn f() { if (false) { return }; => #ident(\"break return\") }; => f().break(1)";
    let err = s
        .eval(late_src, Some("program"), ParseMode::Eval)
        .unwrap_err();
    assert_eq!(
        s.format_error(&err, Some(late_src), Some("program")),
        "program:1:65-76: Cannot return: its function call has finished."
    );

    // Stack overflow carries no source location in eval or session mode.
    let ovf_src = "(fn f(n) => f(n + 1))(0)";
    let ovf_err = s
        .eval(ovf_src, Some("program"), ParseMode::Eval)
        .unwrap_err();
    let ovf_msg = s.format_error(&ovf_err, Some(ovf_src), Some("program"));
    assert!(
        ovf_msg.starts_with("The engine failed"),
        "expected unlocated stack overflow, got {ovf_msg:?}"
    );
    let repl_ovf = s
        .eval(ovf_src, Some("entry1"), ParseMode::Repl)
        .unwrap_err();
    let repl_msg = s.format_error(&repl_ovf, Some(ovf_src), Some("entry1"));
    assert!(
        repl_msg.starts_with("The engine failed"),
        "expected unlocated REPL stack overflow, got {repl_msg:?}"
    );
}

#[test]
fn reports_void_used_descriptions_error_extents_and_styled_print_str() {
    let (mut s, _) = new_session();

    for (src, expected) in [
        (
            "#.m({}[@a])",
            "program:1:5-10: Cannot use an expression which produces `void` as a message argument.",
        ),
        (
            "#.m(k: {}[@a])",
            "program:1:8-13: Cannot use an expression which produces `void` as a keyword argument.",
        ),
        (
            "fn f(k: x) => x; const r = {}; => f(k: r[@a])",
            "program:1:40-44: Cannot use an expression which produces `void` as a keyword argument.",
        ),
        (
            "fn f(...xs) => xs; => f(1, {}[@a])",
            "program:1:28-33: Cannot use an expression which produces `void` as a call argument.",
        ),
        (
            "fn f(...xs) => xs; => f(1, ?void, {}[@a])",
            "program:1:35-40: Cannot use an expression which produces `void` as a method argument.",
        ),
        (
            "fn f(...xs) => xs; => f(?1, {}[@a])",
            "program:1:29-34: Cannot use an expression which produces `void` as a method argument.",
        ),
        (
            "fn f(...xs) => xs; => f(...[1], {}[@a])",
            "program:1:33-38: Cannot use an expression which produces `void` as a method argument.",
        ),
        (
            "fn f(...xs) => xs; => f(...{}[@a])",
            "program:1:28-33: Cannot use an expression which produces `void` as a method argument.",
        ),
        (
            "fn f(...: ks) => ks; => f(k: ?void, j: {}[@a])",
            "program:1:40-45: Cannot use an expression which produces `void` as a method argument.",
        ),
        (
            "fn f(...: ks) => ks; => f(...: {}, j: {}[@a])",
            "program:1:39-44: Cannot use an expression which produces `void` as a method argument.",
        ),
        (
            "#.m(?void, {}[@a])",
            "program:1:12-17: Cannot use an expression which produces `void` as a method argument.",
        ),
        (
            "const s = @m; => #.(s)({}[@a])",
            "program:1:24-29: Cannot use an expression which produces `void` as a method argument.",
        ),
        (
            "[1].\"op []\"({}[@a])",
            "program:1:13-18: Cannot use an expression which produces `void` as a bracket key.",
        ),
        (
            "[1].\"op []\"(?void, {}[@a])",
            "program:1:20-25: Cannot use an expression which produces `void` as a method argument.",
        ),
        (
            "fn v() {}; => v()(*#.\"get size\"())",
            "program:1:15-34: Cannot use an expression which produces `void` as the receiver of a getter call.",
        ),
        (
            "fn v() {}; const m = #.\"get size\"(); => v()(*m)",
            "program:1:41-47: Cannot use an expression which produces `void` as the receiver of an applied message.",
        ),
        (
            "fn v() {}; => [1](*v())",
            "program:1:20-22: Cannot use an expression which produces `void` as a message to apply.",
        ),
        (
            "5 as 7",
            "program:1:1-6: The target of an `as` must be a class; got a value of class `Int`.",
        ),
        (
            "=> intrinsics.\"infix instanceof\"(1, 2)",
            "program:1:4-38: Cannot use `instanceof` with a value of class `Int`: it is not a class.",
        ),
        (
            "=> intrinsics.\"infix as\"(1, 2)",
            "program:1:4-30: The target of an `as` must be a class; got a value of class `Int`.",
        ),
        (
            "\"a\" as Int",
            "program:1:1-10: Cannot convert a value of class `String` to class `Int`.",
        ),
        (
            "(fn f(...xs) => xs)(...[1, hole, ...[]])",
            "program:1:24-39: Arguments must not have holes; index 1 is a hole.",
        ),
        (
            "=> block k { => (break k) }",
            "program:1:4-27: Cannot use an expression which produces `void` as the result of this block.",
        ),
        (
            "const x = block k { => (break k) }; => x",
            "program:1:11-34: Cannot use an expression which produces `void` as the value of a `const`.",
        ),
        (
            "(fn f(a) => a)(block k { => (break k) })",
            "program:1:16-39: Cannot use an expression which produces `void` as a call argument.",
        ),
        (
            "block #ident(\"if\") { break if }",
            "program:1:28: Cannot use `if` as a name: it is a reserved word.",
        ),
        (
            "fn f() :: Int { if (true) { throw #a@1 {} } }",
            "program:1:15: Cannot give a result guard to a function whose body has no result.",
        ),
        (
            "fn f() :: Int { block b { throw #a@1 {} } }",
            "program:1:15: Cannot give a result guard to a function whose body has no result.",
        ),
        (
            "fn f() :: Int { try { throw #a@1 {} } catch { unused const x = 1 } }",
            "program:1:15: Cannot give a result guard to a function whose body has no result.",
        ),
    ] {
        let err = s.eval(src, Some("program"), ParseMode::Eval).unwrap_err();
        assert_eq!(
            s.format_error(&err, Some(src), Some("program")),
            expected,
            "for source {src:?}"
        );
    }

    // Plainly-throwing function bodies are allowed with named result guards.
    for (src, expected) in [
        (
            "fn stub() :: Int { throw #a@1 {} }; => try { => stub() } catch (e) { => e.problem }",
            "#a@1{}",
        ),
        (
            "fn stub(c) :: Int { if (c) { throw #a@1 {} } else { throw #b@1 {} } }; => try { => stub(false) } catch (e) { => e.problem }",
            "#b@1{}",
        ),
        (
            "fn stub() :: Int { try { throw #a@1 {} } finally { unused const x = 1 } }; => try { => stub() } catch (e) { => e.problem }",
            "#a@1{}",
        ),
        (
            "fn stub() :: Int { try { unused const x = 1 } finally { throw #c@1 {} } }; => try { => stub() } catch (e) { => e.problem }",
            "#c@1{}",
        ),
    ] {
        assert_eq!(
            eval_debug(src, ParseMode::Eval).0.as_deref(),
            Some(expected),
            "for source {src:?}"
        );
    }

    // `printStr(..., style:)` writes plain text for `{}` and SGR sequences for styled text.
    let (res, out) = eval_debug(
        "stdout.printStr(\"hi\", style: {}); stdout.printStr(\"!\", style: { bold: true })",
        ParseMode::Eval,
    );
    assert_eq!(res, None);
    assert_eq!(out, "hi\x1b[1m!\x1b[0m");
}

#[test]
fn standard_core_intrinsics_is_shared_without_iota_or_exit() {
    let (mut s, _) = new_session();

    // `core:intrinsics` and `core:` -> `intrinsics[@intrinsics]` expose the same
    // shared standard `Intrinsics` object (negative sequence), distinct from the
    // vat's own `intrinsics`.
    let v = s
        .eval(
            "import { intrinsics: std1 } from core:intrinsics\n\
             import { intrinsics: ns } from core:\n\
             const std2 = ns[@intrinsics]\n\
             => [std1 :==: std2, std1 :!=: intrinsics, std1.iota.sequence < 0, intrinsics.iota.sequence >= 0, std1.class == base.Intrinsics]",
            Some("program"),
            ParseMode::Eval,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&v, Layout::Compact).unwrap(),
        "[true,true,true,true,true]"
    );

    // Standard `core:intrinsics` lacks `.iota()` and `.exit`.
    let iota_src = "import { intrinsics: stdI } from core:intrinsics; => stdI.iota()";
    let err = s
        .eval(iota_src, Some("program"), ParseMode::Eval)
        .unwrap_err();
    assert_eq!(
        s.format_error(&err, Some(iota_src), Some("program")),
        "program:1:54-64: Cannot call `.iota()` on `intrinsics`: it has no such method."
    );

    let exit_src = "import { intrinsics: stdI } from core:intrinsics; => stdI.exit";
    let err = s
        .eval(exit_src, Some("program"), ParseMode::Eval)
        .unwrap_err();
    assert_eq!(
        s.format_error(&err, Some(exit_src), Some("program")),
        "program:1:54-62: Cannot get `.exit` of `intrinsics`: it has no such getter."
    );
}

#[test]
fn imports_namespaces_core_sources_and_repl_persistence() {
    let (mut s, _) = new_session();

    // Named imports, aliases, namespace imports, string member names, naked `core:`,
    // `core:errors`, `core:implementation`, and `core:tty`.
    let v = s
        .eval(
            "import { json, fval1: fv } from core:dataFormats\n\
             import fmts from core:dataFormats\n\
             import { errors: errRec, base: baseRec } from core:\n\
             => [\n\
               json :==: fmts.\"json\",\n\
               fv :==: dataFormats.fval1,\n\
               errRec[@messageOf] :==: errors.messageOf,\n\
               baseRec[@DataFormat] :==: base.DataFormat,\n\
               errors.messageOf(#core.problem.DivisionByZero@1 {}),\n\
               errors.locationOf({ path: \"a.flan\", start: 0, length: 4 }),\n\
               implementation.build[@name],\n\
               tty.modeOf(\"#000000\"),\n\
               tty.modeOf(\"#ffffff\")\n\
             ]",
            Some("program"),
            ParseMode::Eval,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&v, Layout::Compact).unwrap(),
        "[true,true,true,true,\"Division by zero.\",\"a.flan@0+4\",\"flan-rust\",@dark,@light]"
    );

    // REPL persists both named and namespace imports across entries and allows
    // inner block shadowing.
    s.eval(
        "import { json } from core:dataFormats\nimport fmts from core:dataFormats",
        Some("entry1"),
        ParseMode::Repl,
    )
    .unwrap();
    let r = s
        .eval(
            "[json.parse(\"[1, true]\"), fmts.json :==: json, { const fmts = @local; => fmts }]",
            Some("entry2"),
            ParseMode::Repl,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&r, Layout::Compact).unwrap(),
        "[[1.0,true],true,@local]"
    );

    // Unknown source / member errors and unsupported `core:options`.
    let bad_src = "import { a } from core:nope; => a";
    let err = s
        .eval(bad_src, Some("program"), ParseMode::Eval)
        .unwrap_err();
    assert_eq!(
        s.format_error(&err, Some(bad_src), Some("program")),
        "program:1:1-27: Cannot import from `core:nope`: no such source."
    );

    let bad_key = "import fmts from core:dataFormats; => fmts.yaml";
    let err = s
        .eval(bad_key, Some("program"), ParseMode::Eval)
        .unwrap_err();
    assert_eq!(
        s.format_error(&err, Some(bad_key), Some("program")),
        "program:1:39-47: Cannot import `fmts.yaml`: `core:dataFormats` has no `yaml`."
    );

    let parse_val = s
        .eval(
            "import { parse } from core:options; => parse",
            Some("program"),
            ParseMode::Eval,
        )
        .unwrap();
    assert!(matches!(parse_val, Some(RuntimeValue::Function(_))));
}

#[test]
fn data_formats_parse_write_options_utf8_blob_and_paths_with_surrogates() {
    let (mut s, out) = new_session();

    // JSON, JSONC, FVJ1, FVAL1, and string parsing and writing with indent/layout.
    let v = s
        .eval(
            "import { fval1, fvj1, json, jsonc, string } from core:dataFormats\n\
             fval1.write(stdout, { a: [1, @s] }, indent: 4)\n\
             => [\n\
               json.parse(\"{\\\"x\\\": [1, true, null]}\"),\n\
               jsonc.parse(\"/* c */ [1.5] // end\\n\"),\n\
               fvj1.parse(\"fvj1:{\\\"/Symbol@1\\\":\\\"ok\\\"}\"),\n\
               fval1.parse(#0x[5b312c20325d]),\n\
               string.parse(\"hi\\n\")\n\
             ]",
            Some("program"),
            ParseMode::Eval,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&v, Layout::Compact).unwrap(),
        "[{x:[1.0,true,null]},[1.5],@ok,[1,2],\"hi\\n\"]"
    );
    assert_eq!(
        String::from_utf8(out.0.lock().unwrap().clone()).unwrap(),
        "{\n    a: [\n        1,\n        @s\n    ]\n}\n"
    );

    // Invalid UTF-8 `Blob` reports `NotWellFormed` with exact byte offset and
    // 1-based line:column.
    let bad_utf8 = "try { dataFormats.json.parse(#0x[610a62ff]) } catch (e) { => e.problem }";
    let prob = s
        .eval(bad_utf8, Some("program"), ParseMode::Eval)
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&prob, Layout::Compact).unwrap(),
        "#core.problem.NotWellFormed@1{column:2,formatName:@json,line:2,message:\"Invalid UTF-8 byte sequence at byte 3.\",path:\"(text)\"}"
    );

    // Unpaired surrogates in `path` and string input are preserved.
    let path_src = "try { dataFormats.fval1.parse(\"\\u{d800}\", path: \"p\\u{dc00}\") } catch (e) { => [e.problem.payload[@path], e.problem.payload[@formatName]] }";
    let path_res = s
        .eval(path_src, Some("program"), ParseMode::Eval)
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&path_res, Layout::Compact).unwrap(),
        "[\"p\\u{dc00}\",@fval1]"
    );

    // `indent` with `layout: @compact` raises `OptionExcluded`.
    let excl = "try { dataFormats.fval1.write(stdout, [1], indent: 4, layout: @compact) } catch (e) { => e.problem }";
    let excl_res = s
        .eval(excl, Some("program"), ParseMode::Eval)
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&excl_res, Layout::Compact).unwrap(),
        "#core.problem.OptionExcluded@1{key:@indent,other:\"layout: @compact\",subject:@keyword}"
    );
}

#[test]
fn parses_and_writes_deep_json_and_fvj1_iteratively_on_1mib_stack() {
    let handle = std::thread::Builder::new()
        .stack_size(1024 * 1024)
        .spawn(|| {
            let (mut s, out) = new_session();

            // 512 nested arrays in JSON and FVJ1 parse and write cleanly on a 1 MiB stack.
            let depth_512 = format!("{}1{}", "[".repeat(512), "]".repeat(512));
            let json_src = format!(
                "const v = dataFormats.json.parse(\"{depth_512}\")\n\
                 dataFormats.json.write(stdout, v, layout: @compact)\n\
                 const v2 = dataFormats.fvj1.parse(\"fvj1:{depth_512}\")\n\
                 dataFormats.fvj1.write(stdout, v2)\n\
                 => v == v2"
            );
            let ok = s
                .eval(&json_src, Some("program"), ParseMode::Eval)
                .unwrap()
                .unwrap();
            assert_eq!(
                stringify_runtime_debug(&ok, Layout::Compact).unwrap(),
                "true"
            );
            let written = String::from_utf8(out.0.lock().unwrap().clone()).unwrap();
            assert!(written.contains(&depth_512));

            // 513 nested arrays reject with uncatchable (`ends_run`) `NotWellFormed`.
            let depth_513 = format!("{}1{}", "[".repeat(513), "]".repeat(513));
            let too_deep = format!("dataFormats.json.parse(\"{depth_513}\")");
            let err = s
                .eval(&too_deep, Some("program"), ParseMode::Eval)
                .unwrap_err();
            assert!(err.ends_run());
            assert_eq!(
                s.format_error(&err, Some(&too_deep), Some("program")),
                "(text):1:513: Nesting too deep: more than 512 levels."
            );

            // FVJ1 513 nested arrays include exact column location `(text):1:518`.
            let fvj1_too_deep = format!("dataFormats.fvj1.parse(\"fvj1:{depth_513}\")");
            let err = s
                .eval(&fvj1_too_deep, Some("program"), ParseMode::Eval)
                .unwrap_err();
            assert!(err.ends_run());
            assert_eq!(
                s.format_error(&err, Some(&fvj1_too_deep), Some("program")),
                "(text):1:518: Nesting too deep: more than 512 levels."
            );
        })
        .expect("the thread starts");
    handle
        .join()
        .expect("1 MiB thread parsed and wrote 512-deep JSON/FVJ1 cleanly");
}

#[test]
fn data_format_incremental_writes_messages_core_guards_and_string_limit() {
    let (mut s, out) = new_session();

    // `incrementalWrites: true` streams `[1.5,` before failing on `Int`.
    let src =
        "dataFormats.json.write(stdout, [1.5, Int], layout: @compact, incrementalWrites: true)";
    let err = s.eval(src, Some("program"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        s.format_error(&err, Some(src), Some("program")),
        "program:1:1-85: Cannot write a value of class `\"metaclass Int\"` as JSON."
    );
    assert_eq!(
        String::from_utf8(out.0.lock().unwrap().clone()).unwrap(),
        "[1.5,"
    );

    // `core:guards` and `core:`'s `guards` resolve to the built-in guards namespace.
    for src in [
        "import g from core:guards; g.exact",
        "import { guards } from core:; guards",
        "import c from core:; c.guards",
    ] {
        assert!(
            s.eval(src, Some("program"), ParseMode::Eval).is_ok(),
            "expected Ok for {src:?}"
        );
    }

    // `.hash()` on a data format checks arity, works with `@flan`, and rejects `@fid1`.
    let err = s
        .eval("dataFormats.debug.hash()", Some("program"), ParseMode::Eval)
        .unwrap_err();
    assert_eq!(
        s.format_error(&err, Some("dataFormats.debug.hash()"), Some("program")),
        "program:1:1-24: Method `.hash()` takes 1 argument; got 0."
    );
    let df_hash = s
        .eval(
            "dataFormats.debug.hash(@flan).tag",
            Some("program"),
            ParseMode::Eval,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&df_hash, Layout::Compact).unwrap(),
        "@flan"
    );

    // Exact messages and check ordering.
    for (src, expected) in [
        (
            "dataFormats.fvj1.parse(\"42\")",
            "(text):1:1: Expected the `fvj1:` prefix.",
        ),
        (
            "dataFormats.fval1.write(stdout, Int)",
            "program:1:1-36: Cannot write a value of class `\"metaclass Int\"` as FVAL1.",
        ),
        (
            "dataFormats.json.parse(\"x\")",
            "(text):1:1: Unexpected word: `x`.",
        ),
        (
            "dataFormats.jsonc.parse(\"x\")",
            "(text):1:1: Unexpected word: `x`.",
        ),
        (
            "dataFormats.fvj1.parse(\"fvj1:x\")",
            "(text):1:6: Unexpected word: `x`.",
        ),
        (
            "dataFormats.debug.write(stdout, k: 1)",
            "program:1:1-37: Method `.write()` takes 2 arguments; got 1.",
        ),
        (
            "import a from nope:x; dataFormats.nope; a.b",
            "program:1:23-38: Cannot import `dataFormats.nope`: `core:dataFormats` has no `nope`.",
        ),
    ] {
        let err = s.eval(src, Some("program"), ParseMode::Eval).unwrap_err();
        assert_eq!(
            s.format_error(&err, Some(src), Some("program")),
            expected,
            "for source {src:?}"
        );
    }

    // `limits.stringLength` (268,435,440) is enforced on string literals.
    let limit = flan_data_model::MAX_STRING_LENGTH;
    assert_eq!(limit, 268_435_440);
    assert_eq!(
        eval_debug("implementation.limits[@stringLength]", ParseMode::Eval)
            .0
            .as_deref(),
        Some("268435440")
    );
    let mut over_lit = String::with_capacity(limit + 3);
    over_lit.push('"');
    for _ in 0..=limit {
        over_lit.push('a');
    }
    over_lit.push('"');
    let err = s
        .eval(&over_lit, Some("program"), ParseMode::Eval)
        .unwrap_err();
    assert!(err.ends_run());
    assert_eq!(
        s.format_error(&err, Some(&over_lit), Some("program")),
        "Text too long: more than 268435440 UTF-16 code units."
    );
}

#[test]
fn array_spreads_and_indexed_entries() {
    assert_eq!(
        eval_debug("[...[1, 2], ...[3, hole, 4]]", ParseMode::Eval)
            .0
            .as_deref(),
        Some("[1,2,3,hole,4]")
    );
    assert_eq!(
        eval_debug("[...\"a😀\", ...#0x[01ff]]", ParseMode::Eval)
            .0
            .as_deref(),
        Some("[#char(\"a\"),#char(\"😀\"),1,255]")
    );
    assert_eq!(
        eval_debug("[...{ b: 2, a: 1 }]", ParseMode::Eval)
            .0
            .as_deref(),
        Some("[{key:@a,value:1},{key:@b,value:2}]")
    );
    assert_eq!(
        eval_debug("[1, 2, 0: 10, (1 + 2): 40]", ParseMode::Eval)
            .0
            .as_deref(),
        Some("[10,2,hole,40]")
    );
    assert_eq!(
        eval_debug("[1, 2, 3, 1: hole, 2: ?void, (0): ?9]", ParseMode::Eval)
            .0
            .as_deref(),
        Some("[9,hole,3]")
    );
}

#[test]
fn array_and_record_spreads_preserve_same_value_identity() {
    let src = r#"
        fn nest(value, n) {
            let result = value
            let i = 0
            while (i < n) {
                result = [result]
                i += 1
            }
            => result
        }
        fn same(v, w) => nest(v, 512) :==: nest(w, 512)
        const a = [1, hole, 2]
        const r = { a: 1, b: 2 }
        => [
            same(a, [...a]),
            same(a, [...a, ...[]]),
            same(a, [...[], ...a]),
            same(a, [...a, ?void]),
            same(r, { ...r }),
            same(r, { ...r, ...{} }),
            same(r, { ...{}, ...r }),
            same(r, { ...r, c: ?void }),
            same(r, { ...r, c: delete })
        ]
    "#;
    assert_eq!(
        eval_debug(src, ParseMode::Eval).0.as_deref(),
        Some("[true,true,true,true,true,true,true,true,true]")
    );
}

#[test]
fn spread_conversion_and_void_errors_locate_operand() {
    let (mut s, _) = new_session();

    let src1 = "[...(2 + 3)]";
    let err1 = s.eval(src1, Some("program"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        s.format_error(&err1, Some(src1), Some("program")),
        "program:1:6-10: Cannot convert a value of class `Int` to class `Array`."
    );

    let src2 = "{ ...`x` }";
    let err2 = s.eval(src2, Some("program"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        s.format_error(&err2, Some(src2), Some("program")),
        "program:1:6-8: Cannot convert a value of class `String` to class `Record`."
    );

    let src3 = "[...{}[@a]]";
    let err3 = s.eval(src3, Some("program"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        s.format_error(&err3, Some(src3), Some("program")),
        "program:1:5-10: Cannot use an expression which produces `void` as a method argument."
    );

    let src4 = "{ ...{}[@a] }";
    let err4 = s.eval(src4, Some("program"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        s.format_error(&err4, Some(src4), Some("program")),
        "program:1:6-11: Cannot use an expression which produces `void` as a method argument."
    );
}

#[test]
fn record_spreads_and_shorthand() {
    assert_eq!(
        eval_debug(
            "const a = 1; const ?b = void; const r = { a: 0, c: 3 }; => { ...r, :a, :?b, d: 4 }",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("{a:1,c:3,d:4}")
    );
    assert_eq!(
        eval_debug("const a = 1; const ?b = 2; => { :a, :?b }", ParseMode::Eval)
            .0
            .as_deref(),
        Some("{a:1,b:2}")
    );
}

#[test]
fn array_string_and_blob_slices_and_bound_errors() {
    assert_eq!(
        eval_debug("[10, 20, 30, 40][1..2]", ParseMode::Eval)
            .0
            .as_deref(),
        Some("[20,30]")
    );
    assert_eq!(
        eval_debug("[10, 20, 30, 40][1..!3]", ParseMode::Eval)
            .0
            .as_deref(),
        Some("[20,30]")
    );
    assert_eq!(
        eval_debug("[10, 20, 30, 40][..1]", ParseMode::Eval)
            .0
            .as_deref(),
        Some("[10,20]")
    );
    assert_eq!(
        eval_debug("[10, 20, 30, 40][..!2]", ParseMode::Eval)
            .0
            .as_deref(),
        Some("[10,20]")
    );
    assert_eq!(
        eval_debug("[10, 20, 30, 40][2..]", ParseMode::Eval)
            .0
            .as_deref(),
        Some("[30,40]")
    );
    assert_eq!(
        eval_debug("[10, 20, 30, 40][2..!]", ParseMode::Eval)
            .0
            .as_deref(),
        Some("[30,40]")
    );
    assert_eq!(
        eval_debug("[1, hole * 3, 2][1..4]", ParseMode::Eval)
            .0
            .as_deref(),
        Some("[hole*3,2]")
    );
    assert_eq!(
        eval_debug("[1, 2][5..10]", ParseMode::Eval).0.as_deref(),
        Some("[]")
    );
    assert_eq!(
        eval_debug("\"a😀b\"[1..2]", ParseMode::Eval).0.as_deref(),
        Some("\"😀b\"")
    );
    assert_eq!(
        eval_debug("\"a😀b\"[..!2]", ParseMode::Eval).0.as_deref(),
        Some("\"a😀\"")
    );
    assert_eq!(
        eval_debug("\"a\\u{d800}b\"[1..!2]", ParseMode::Eval)
            .0
            .as_deref(),
        Some("\"\\u{d800}\"")
    );
    assert_eq!(
        eval_debug("#0x[0a0b0c0d][1..2]", ParseMode::Eval)
            .0
            .as_deref(),
        Some("#0x[0b0c]")
    );
    assert_eq!(
        eval_debug("#0x[0a0b0c0d][..!2]", ParseMode::Eval)
            .0
            .as_deref(),
        Some("#0x[0a0b]")
    );
    assert_eq!(
        eval_debug("#0x[0a0b0c0d][2..]", ParseMode::Eval)
            .0
            .as_deref(),
        Some("#0x[0c0d]")
    );

    let (mut s, _) = new_session();
    let s1 = "[1, 2][\"a\"..1]";
    let e1 = s.eval(s1, Some("program"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        s.format_error(&e1, Some(s1), Some("program")),
        "program:1:1-14: Slice start must be an `Int`; got a value of class `String`."
    );
    let s2 = "[1, 2][-1..1]";
    let e2 = s.eval(s2, Some("program"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        s.format_error(&e2, Some(s2), Some("program")),
        "program:1:1-13: Slice start must not be negative; got `-1`."
    );
    let s3 = "[1, 2][2..1]";
    let e3 = s.eval(s3, Some("program"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        s.format_error(&e3, Some(s3), Some("program")),
        "program:1:1-12: Slice end must not be less than its start (`2`); got `1`."
    );
}

#[test]
fn string_search_and_split_code_point_semantics() {
    assert_eq!(
        eval_debug("\"a😀b\".startsWith(#char(\"a\"))", ParseMode::Eval)
            .0
            .as_deref(),
        Some("true")
    );
    assert_eq!(
        eval_debug("\"a😀b\".endsWith(#char(\"b\"))", ParseMode::Eval)
            .0
            .as_deref(),
        Some("true")
    );
    assert_eq!(
        eval_debug("\"😀\".startsWith(#char(\"\\u{d83d}\"))", ParseMode::Eval)
            .0
            .as_deref(),
        Some("false")
    );
    assert_eq!(
        eval_debug("\"a😀b😀c\".locate(#char(\"😀\"))", ParseMode::Eval)
            .0
            .as_deref(),
        Some("1")
    );
    assert_eq!(
        eval_debug(
            "\"a😀b😀c\".locate(#char(\"😀\"), from: 2)",
            ParseMode::Eval
        )
        .0
        .as_deref(),
        Some("3")
    );
    assert_eq!(
        eval_debug(
            "\"a😀b😀c\".locateLast(#char(\"😀\"), from: 2)",
            ParseMode::Eval
        )
        .0
        .as_deref(),
        Some("1")
    );
    assert_eq!(
        eval_debug("\"a😀b\".locateSeq(\"😀b\")", ParseMode::Eval)
            .0
            .as_deref(),
        Some("1")
    );
    assert_eq!(
        eval_debug("\"abc\".locateSeq(\"\", from: 2)", ParseMode::Eval)
            .0
            .as_deref(),
        Some("2")
    );
    assert_eq!(
        eval_debug("\"abc\".locateLastSeq(\"bc\", from: 1)", ParseMode::Eval)
            .0
            .as_deref(),
        Some("1")
    );
    assert_eq!(
        eval_debug("\"a,b,,c\".split(\",\")", ParseMode::Eval)
            .0
            .as_deref(),
        Some("[\"a\",\"b\",\"\",\"c\"]")
    );
    assert_eq!(
        eval_debug("\"a😀b\".split(\"\")", ParseMode::Eval)
            .0
            .as_deref(),
        Some("[\"a\",\"😀\",\"b\"]")
    );
    assert_eq!(
        eval_debug("\"\".split(\"\")", ParseMode::Eval).0.as_deref(),
        Some("[]")
    );
}

#[test]
fn string_split_takes_a_char_as_the_string_of_it() {
    for (src, expected) in [
        (r#"",a,,b,".split(#char(","))"#, r#"["","a","","b",""]"#),
        (r#""ab".split(#char(","))"#, r#"["ab"]"#),
        (r#""".split(#char(","))"#, r#"[""]"#),
        (r#""a😀b".split(#char("😀"))"#, r#"["a","b"]"#),
        (r#""a😀b".split(#char("\u{d83d}"))"#, r#"["a😀b"]"#),
        (r#""a\u{d83d}b".split(#char("\u{d83d}"))"#, r#"["a","b"]"#),
    ] {
        let (value, _) = eval_debug(src, ParseMode::Eval);
        assert_eq!(value.as_deref(), Some(expected), "{src}");
    }

    // The storage of a string changes with its length and with what is in it.
    for unit in ["a,", "é,b", "😀,,", "\\u{d83d},"] {
        for count in [1, 20, 200, 3000] {
            let src = format!(
                "let s = \"\"; let i = 0; while (i < {count}) {{ s = s.concat(\"{unit}\"); i += 1 }}; \
                 const c = s[0]; => [s.split(#char(\",\")) == s.split(\",\"), \
                 s.split(c) == s.split(c as String), s.split(c).length]"
            );
            let (value, _) = eval_debug(&src, ParseMode::Eval);
            let expected = format!("[true,true,{}]", count + 1);
            assert_eq!(value, Some(expected), "{count} of {unit}");
        }
    }
}

#[test]
fn arrays_changed_at_several_places_at_once() {
    for (src, expected) in [
        // Slots with others between them, in no order, and past the end.
        ("[0, 1, 2, 3, 4].with(3, @c, 1, @a)", "[0,@a,2,@c,4]"),
        ("[0, 1, 2, 3, 4].without(4, 2)", "[0,1,hole,3,hole]"),
        ("[0].with(4, @e, 2, @c)", "[0,hole,@c,hole,@e]"),
        ("[0, 1, 2, 3].overlay([hole, @b, hole, @d])", "[0,@b,2,@d]"),
        // Only longer, by holes.
        ("[0, 1].overlay([hole * 4])", "[0,1,hole*2]"),
        ("[0, 1].overlay([@a, hole * 3])", "[@a,1,hole*2]"),
        ("[0, 1].without(3)", "[0,1,hole*2]"),
        // Holes in each of what is put together.
        (
            "[hole, 1].concat([hole, 2, hole], [hole])",
            "[hole,1,hole,2,hole*2]",
        ),
        ("[hole * 3].concat([hole], [0])", "[hole*4,0]"),
    ] {
        let value = eval_debug(&format!("=> {src}"), ParseMode::Program).0;
        assert_eq!(value.as_deref(), Some(expected), "{src}");
    }
}

#[test]
fn array_slices_and_searches_from_every_index() {
    // `items` has the slots which the array should have. A function makes an
    // array one of objects as well as of data.
    let src = r#"
const f = fn () => 1;
let wrong = [];
let checked = 0;
fn check(items) {
  const len = items.length;
  let from = 0;
  while (from <= len) {
    let to = from;
    while (to <= len) {
      const slice = items[from..!to];
      let same = slice.length == (to - from);
      let i = from;
      while (i < to) {
        if ((slice[i - from] ?? @hole) :!=: (items[i] ?? @hole)) { same = false };
        i += 1
      };
      if (!same) { wrong = [...wrong, [from, to]] };
      checked += 1;
      to += 1
    };
    let at = from;
    while ((at < len) && ((items[at] ?? @hole) :!=: 1)) { at += 1 };
    const expected = (at < len) ? at : @none;
    if (((items.locate(1, :from) ?? @none) :!=: expected)
        || ((items.locateSeq([1], :from) ?? @none) :!=: expected)) {
      wrong = [...wrong, from]
    };
    // The last one at `from` or before it.
    let last = from;
    while ((last >= 0) && ((items[last] ?? @hole) :!=: 1)) { last -= 1 };
    const expectedLast = (last >= 0) ? last : @none;
    if (((items.locateLast(1, :from) ?? @none) :!=: expectedLast)
        || ((items.locateLastSeq([1], :from) ?? @none) :!=: expectedLast)) {
      wrong = [...wrong, [from, @last]]
    };
    from += 1
  }
}
check([]);
check([1, 2, 1, 3]);
check([f, 1, 2, 1, f]);
check([hole * 2, 1, hole * 3, 2, 1, hole * 2]);
check([hole * 2, 1, hole * 3, f, 1, hole * 2]);
=> [wrong, checked]
"#;
    assert_eq!(
        eval_debug(src, ParseMode::Program).0.as_deref(),
        Some("[[],169]")
    );
}

#[test]
fn changes_at_many_places_are_as_changes_one_at_a_time() {
    // Every `step`th slot of an array gets an element, one of the other kind, or a hole; and so
    // do some past its end.
    let src = r#"
const f = fn () => 1
let long = []
while (long.length < 100) { long = long.append(long.length) }
let wrong = []
let checked = 0
[[], [f], [7], long[..3], long, long.map(fn (-, -) => f), [f, ...long, hole * 40, ...long, f, hole], intrinsics.emptyArray(70)].forEach(fn (k, xs) => ?{
  [1, 2, 3, 7, 33, 50].forEach(fn (-, step) => ?{
    [f, 5].forEach(fn (-, value) => ?{
      let changes = []
      let indexes = []
      let overlay = []
      let changed = xs
      let cut = xs
      let at = step - 1
      while (at < (xs.length + 9)) {
        changes = changes.append(at, value)
        indexes = indexes.append(at)
        overlay = overlay.with(at, value)
        changed = changed.with(at, value)
        cut = cut.without(at)
        at += step
      }
      if ((xs.with(...changes) :!=: changed) || (xs.overlay(overlay) :!=: changed)) { wrong = wrong.append([k, step]) }
      if (xs.without(...indexes) :!=: cut) { wrong = wrong.append([k, step, @without]) }
      // The changes may come in any order.
      if (xs.without(...indexes[1..], ...indexes[..1]) :!=: cut) { wrong = wrong.append([k, step, @order]) }
      checked += 1
    })
  })
})
// What makes an array longer may be only holes.
const grown = [[f], [1], long, [f, ...long]].map(fn (-, xs) => {
  => xs.overlay(intrinsics.emptyArray(xs.length + 1)) :==: [...xs, hole]
})
=> [wrong, checked, grown]
"#;
    let (val, _) = eval_debug(src, ParseMode::Program);
    assert_eq!(val.unwrap(), "[[],96,[true,true,true,true]]");
}

#[test]
fn blob_and_array_search_methods() {
    assert_eq!(
        eval_debug("#0x[01020302].startsWith(1)", ParseMode::Eval)
            .0
            .as_deref(),
        Some("true")
    );
    assert_eq!(
        eval_debug("#0x[01020302].endsWith(2)", ParseMode::Eval)
            .0
            .as_deref(),
        Some("true")
    );
    assert_eq!(
        eval_debug("#0x[01020302].startsWithSeq(#0x[0102])", ParseMode::Eval)
            .0
            .as_deref(),
        Some("true")
    );
    assert_eq!(
        eval_debug("#0x[01020302].endsWithSeq(#0x[0302])", ParseMode::Eval)
            .0
            .as_deref(),
        Some("true")
    );
    assert_eq!(
        eval_debug("#0x[01020302].locate(2)", ParseMode::Eval)
            .0
            .as_deref(),
        Some("1")
    );
    assert_eq!(
        eval_debug("#0x[01020302].locate(2, from: 2)", ParseMode::Eval)
            .0
            .as_deref(),
        Some("3")
    );
    assert_eq!(
        eval_debug("#0x[01020302].locateLast(2, from: 2)", ParseMode::Eval)
            .0
            .as_deref(),
        Some("1")
    );
    assert_eq!(
        eval_debug("#0x[01020302].locateSeq(#0x[0203])", ParseMode::Eval)
            .0
            .as_deref(),
        Some("1")
    );
    assert_eq!(
        eval_debug(
            "#0x[01020302].locateLastSeq(#0x[0203], from: 1)",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("1")
    );
    assert_eq!(
        eval_debug("[1, hole, 2, 1].startsWith(1)", ParseMode::Eval)
            .0
            .as_deref(),
        Some("true")
    );
    assert_eq!(
        eval_debug("[hole, 1].startsWith(1)", ParseMode::Eval)
            .0
            .as_deref(),
        Some("false")
    );
    assert_eq!(
        eval_debug(
            "[1, 2, 3, 2, 3].locateSeq([2, 3], from: 2)",
            ParseMode::Eval
        )
        .0
        .as_deref(),
        Some("3")
    );
    assert_eq!(
        eval_debug(
            "[1, 2, 3, 2, 3].locateLastSeq([2, 3], from: 2)",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("1")
    );
    assert_eq!(
        eval_debug("[1, hole, 2].locate(2)", ParseMode::Eval)
            .0
            .as_deref(),
        Some("2")
    );
    assert_eq!(
        eval_debug("[1, hole, 2, 1].locateLast(1, from: 2)", ParseMode::Eval)
            .0
            .as_deref(),
        Some("0")
    );
}

#[test]
fn collection_foreach_map_filter_and_nonlocal_escapes() {
    assert_eq!(
        eval_debug(
            "let sum = 0; [10, hole, 30].forEach(fn (i, v) { sum += i + v }); => sum",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("42")
    );
    assert_eq!(
        eval_debug(
            "[1, hole, 3, 4].map(fn (i, v) => ?(v == 3 ? void : i + v))",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[1,hole*2,7]")
    );
    assert_eq!(
        eval_debug(
            "[1, hole, 2, 3, 4].filter(fn (-, v) => (v % 2) == 0)",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[2,4]")
    );
    assert_eq!(
        eval_debug(
            "{ a: 1, b: 2, c: 3 }.map(fn (k, v) => ?(k == @b ? void : v * 10))",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("{a:10,c:30}")
    );
    assert_eq!(
        eval_debug(
            "{ a: 1, b: 2, c: 3 }.filter(fn (-, v) => v != 2)",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("{a:1,c:3}")
    );
    assert_eq!(
        eval_debug(
            "\"ab\".map(fn (i, -) => i == 0 ? #char(\"\\u{d83d}\") : #char(\"\\u{de00}\"))",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("\"\\u{d83d,de00}\"")
    );
    assert_eq!(
        eval_debug("#0x[010203].map(fn (i, b) => b + i)", ParseMode::Eval)
            .0
            .as_deref(),
        Some("#0x[010305]")
    );
    assert_eq!(
        eval_debug(
            "block done { [1, 2, 3, 4].forEach(fn (i, v) { if (v == 3) { break done i } }); => -1 }",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("2")
    );
    assert_eq!(
        eval_debug(
            "try { [1, 7, 9].forEach(fn (-, v) { if (v > 5) { throw #test.Found@1(v) } }); => 0 } catch (e) { => e.problem.payload }",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("7")
    );
}

#[test]
fn collection_callback_validation_errors() {
    let (mut s, _) = new_session();

    let s1 = "[1].map(5)";
    let e1 = s.eval(s1, Some("program"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        s.format_error(&e1, Some(s1), Some("program")),
        "program:1:1-10: Argument 1 of `.map()` must be a value which can be called; got a value of class `Int`."
    );

    let s2 = "[1].filter(fn (-, -) => 1)";
    let e2 = s.eval(s2, Some("program"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        s.format_error(&e2, Some(s2), Some("program")),
        "program:1:1-26: The result of the function given to `.filter()` must be a `Boolean`; got a value of class `Int`."
    );

    let s3 = "\"a\".map(fn (-, -) => \"ab\")";
    let e3 = s.eval(s3, Some("program"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        s.format_error(&e3, Some(s3), Some("program")),
        "program:1:1-26: The result of the function given to `.map()` must be a `Char`; got a value of class `String`."
    );

    let s4 = "#0x[01].map(fn (-, -) => 256)";
    let e4 = s.eval(s4, Some("program"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        s.format_error(&e4, Some(s4), Some("program")),
        "program:1:1-29: The result of the function given to `.map()` must be an `int` from 0 to 255; got `256`."
    );
}

#[test]
fn string_map_enforces_max_string_length_utf16_bound() {
    let max = flan_data_model::MAX_STRING_LENGTH;
    // 134,217,720 emoji = 268,435,440 UTF-16 code units fits exactly.
    assert_eq!(
        crate::higher_order::check_string_map_utf16_bound(max - 2, 0x1F600).unwrap(),
        max
    );
    // One more emoji (268,435,442 UTF-16 code units) fails with `TextTooLong` (`ends_run`).
    let err = crate::higher_order::check_string_map_utf16_bound(max, 0x1F600).unwrap_err();
    assert!(err.ends_run());
    assert_eq!(
        err.format_with_source(None, None),
        "Text too long: more than 268435440 UTF-16 code units."
    );
}

#[test]
fn a_blob_in_pieces_does_as_one_made_at_once() {
    // Of ASCII, so that it can be parsed too. No two of the three parts fit in one piece.
    let hex: String = (0..3000)
        .map(|i| format!("{:02x}", 0x30 + i % 10))
        .collect();
    let whole = format!("#0x[{hex}]");
    let pieces = format!(
        "#0x[{}].concat(#0x[{}], #0x[{}])",
        &hex[..2000],
        &hex[2000..4000],
        &hex[4000..]
    );
    for expr in [
        "b",
        "b.hash(@flan)",
        "b.hash(@fid1)",
        "b.hash(@sha256)",
        "b as Array",
        "b.map(fn (i, x) => (x + i) % 256)",
        "{ let n = 0; b.forEach(fn (i, x) { n = ((n * 31) + (x * i)) % 1000003 }); => n }",
        "`$fval1{b}`",
        "`$fvj1{b}`",
        "string.parse(b)",
        "[b.startsWithSeq(b[0..!2500]), b.endsWithSeq(b[500..]), b.endsWithSeq(b[0..!5])]",
        "[b.locateSeq(b[995..!1005]), b.locateLastSeq(b[995..!1005])]",
    ] {
        let eval = |blob: &str| {
            let src = format!(
                "import {{ string }} from core:dataFormats; \
                 unused const u = string; const b = {blob}; => {expr}"
            );
            eval_debug(&src, ParseMode::Program).0.unwrap()
        };
        assert_eq!(eval(&pieces), eval(&whole), "{expr}");
    }
}

#[test]
fn a_blob_is_held_to_its_longest() {
    let grow = "let b = #0x[00]; let i = 0; while (i < 31) { b = b.concat(b); i += 1 }";
    let longest = format!("{grow}; const c = b.concat(b[1..])");
    let length = eval_debug(&format!("{longest}; => c.length"), ParseMode::Program).0;
    assert_eq!(length.as_deref(), Some("4294967295"));

    for (made, joined) in [
        (grow, "b.concat(b)"),
        (&longest, "c.append(1)"),
        (&longest, "#0x[].concat(c, c)"),
    ] {
        // No `catch` gets it.
        let src = format!("{made}; try {{ {joined} }} catch {{ void }}");
        let message = eval_err_msg(&src, ParseMode::Program);
        assert!(
            message.ends_with(": Blob too long: more than 4294967295 bytes."),
            "{message}"
        );
    }
}

#[test]
fn templates_enforce_max_string_length_utf16_bound() {
    let max = flan_data_model::MAX_STRING_LENGTH;

    // Each is a piece of a template's result: 40 UTF-16 code units.
    let pieces: [&[u32]; 4] = [&[0x61; 40], &[0xe9; 40], &[0x1f600; 20], &{
        let mut pairs = [0xd83d; 40];
        pairs
            .iter_mut()
            .skip(1)
            .step_by(2)
            .for_each(|cp| *cp = 0xde00);
        pairs
    }];

    // ASCII text which is as long as a text may be, or one code unit shorter.
    let mut long = flan_util::FlanString::from("a".repeat(max / 16));
    for _ in 0..4 {
        long = long.join(&long);
    }

    for cps in pieces {
        let piece = flan_util::FlanStringAtom::from_code_points(cps.iter().copied()).unwrap();
        let push = |units: usize| {
            let before = long.slice_code_points(0, units);
            let mut buf = flan_util::FlanStringBuf::default();
            crate::templates::push_checked_utf16(&mut buf, &before)
                .and_then(|()| crate::templates::push_checked_utf16(&mut buf, &piece))
                .map(|()| buf.into_string())
        };

        let text = push(max - 40).unwrap();
        assert_eq!(text.utf16_len(), max);
        assert!(text.has_at(&piece, max - 40));
        let err = push(max - 39).unwrap_err();
        assert!(err.ends_run());
        assert_eq!(
            err.format_with_source(None, None),
            "Text too long: more than 268435440 UTF-16 code units."
        );
    }
}

// What takes text as UTF-8 takes any text which has no surrogate, and not only
// ASCII, which is all that `FlanStringAtom::as_ascii()` gives.
#[test]
fn takes_text_which_is_not_ascii_as_utf8() {
    let printed = |src: &str| eval_debug(src, ParseMode::Program).1;
    let value = |src: &str| eval_debug(src, ParseMode::Eval).0.unwrap();
    let error = |src: &str| eval_err_msg(src, ParseMode::Eval);

    // Printing.
    assert_eq!(printed(r#"stdout.printStr("é漢😀")"#), "é漢😀");
    assert_eq!(
        printed(r#"stdout.printStr("é漢", style: { bold: true })"#),
        "\x1b[1mé漢\x1b[0m"
    );
    assert_eq!(
        error(r#"stdout.printStr("é\u{d800}")"#),
        "e:1:1-28: Cannot print a string with an unpaired surrogate."
    );

    // A path: this `FileSystem` has no files, so the path was taken as good.
    assert!(!error(r#"fileSystem.openRead("é")"#).contains("EILSEQ"));
    assert!(error(r#"fileSystem.openRead("é\u{d800}")"#).contains("EILSEQ"));

    // The path of an error's frame, which is matched with that of the program.
    let (mut session, _) = new_session();
    let src = "try { => 1.x() } catch (e) { throw e }";
    let err = session.eval(src, Some("ñ"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        session.format_error(&err, Some(src), Some("ñ")),
        "ñ:1:10-14: Cannot call `.x()` on a value of class `Int`."
    );

    // Members' names.
    assert_eq!(
        error(r#"[1]."get é"()"#),
        r#"e:1:1-13: Cannot get `."é"` of a value of class `Array`."#
    );
    let class = r#"class C { public go() { return super."get é"() } }; => new C().go()"#;
    assert!(
        error(class).ends_with(r#": Cannot call `super."é"`: class `Object` has no such method."#)
    );

    assert_eq!(
        error(r#"block #ident("é") { break #ident("é") 1 }; => 2"#),
        concat!(
            r#"e:1:21: Cannot `break #ident("é")` with a value out of `block #ident("é")`, "#,
            "whose value is not used."
        )
    );

    // Long text, which is hashed in pieces.
    assert_eq!(
        value(r#"=> `${"", minWidth: 9000}`.map(fn (-, -) => #char("漢")).hash(@fid1)"#),
        "#base64[fid1:7Javc357doO8DOU1e7dHXMBT6Sd6-OefEYADETzDdgY]"
    );

    // How an error names a use of `void`, by the method's name.
    let void = "Cannot use an expression which produces `void` as";
    assert_eq!(
        error(r#"([1][5])."é"()"#),
        format!("e:1:1-14: {void} the receiver of a method call.")
    );
    assert_eq!(
        error(r#"([1][5])."é""#),
        format!("e:1:1-12: {void} the receiver of a getter call.")
    );
    assert_eq!(
        error(r#"[1]."é"([1][5])"#),
        format!("e:1:9-14: {void} a method argument.")
    );

    // An AST node's tag.
    assert!(
        error(r#"vats.make(#"core.flan.ast.é@1"(null))"#)
            .ends_with("Unknown Flan AST type `core.flan.ast.é@1`.")
    );

    // Source text, as a string and as a `blob`, and its path.
    let formats = "import { fval1, fvj1, json, string } from core:dataFormats; ";
    assert_eq!(
        value(&format!(
            r#"{formats}=> [
                fval1.parse("[\"é\u{{d800}}\"]"), json.parse("\"é\u{{d800}}\""),
                fvj1.parse("fvj1:\"é\u{{d800}}\""), string.parse("é\u{{d800}}"),
                fval1.parse(#0x[22c3a922]), json.parse(#0x[22c3a922]), string.parse(#0x[c3a9])]"#
        )),
        r#"[["é\u{d800}"],"é\u{d800}","é\u{d800}","é\u{d800}","é","é","é"]"#
    );
    let program = "import { flanCode } from core:dataFormats; => flanCode.parse";
    for halves in ["", r"\u{d800,dc00}"] {
        let at = if halves.is_empty() { 5 } else { 7 };
        assert_eq!(
            error(&format!(r#"{program}("\"é{halves}\" ]", path: "ñ")"#)),
            format!("ñ:1:{at}: Unmatched `]`.")
        );
        assert_eq!(
            value(&format!(
                r#"{program}("\"é{halves}\"", form: @expression).payload[@body].payload[@value]"#
            )),
            format!(r#""é{halves}""#)
        );
    }
}

#[test]
fn template_literals_multiline_and_non_ascii_text() {
    assert_eq!(eval_debug("``", ParseMode::Eval).0.as_deref(), Some("\"\""));
    assert_eq!(
        eval_debug("`é`", ParseMode::Eval).0.as_deref(),
        Some("\"é\"")
    );
    assert_eq!(
        eval_debug("`café 😀 ${\"日本語\"} — ß`", ParseMode::Eval)
            .0
            .as_deref(),
        Some("\"café 😀 日本語 — ß\"")
    );
    assert_eq!(
        eval_debug("```\n  é 日本語 ${1}\n  😀 café\n  -```", ParseMode::Eval)
            .0
            .as_deref(),
        Some("\"é 日本語 1\\n😀 café\"")
    );
    assert_eq!(
        eval_debug("const x = 42; => `val=${x}, $$ and $`ok`", ParseMode::Eval,)
            .0
            .as_deref(),
        Some("\"val=42, $ and `ok\"")
    );
    assert_eq!(
        eval_debug(
            "{ const intrinsics = 1; => `n=${intrinsics}` }",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("\"n=1\"")
    );
    assert_eq!(
        eval_debug("`[${?void}]`", ParseMode::Eval).0.as_deref(),
        Some("\"[]\"")
    );
    assert_eq!(
        eval_debug("```\n  line ${1}\n  line 2\n  -```", ParseMode::Eval)
            .0
            .as_deref(),
        Some("\"line 1\\nline 2\"")
    );
    assert_eq!(
        eval_debug("```$$\n  $literal $${1 + 1}\n  -```", ParseMode::Eval)
            .0
            .as_deref(),
        Some("\"$literal 2\"")
    );
}

#[test]
fn template_directives_widths_and_truncation() {
    assert_eq!(
        eval_debug("`$quote{\"a\\nb\"}`", ParseMode::Eval)
            .0
            .as_deref(),
        Some("\"\\\"a\\\\nb\\\"\"")
    );
    assert_eq!(
        eval_debug("`$json{{ a: 1.5 }}`", ParseMode::Eval)
            .0
            .as_deref(),
        Some("\"{\\\"a\\\":1.5}\"")
    );
    assert_eq!(
        eval_debug("`$fval1{[1, 2], indent: 2}`", ParseMode::Eval)
            .0
            .as_deref(),
        Some("\"[\\n  1,\\n  2\\n]\"")
    );
    assert_eq!(
        eval_debug("`${\"hi\", minWidth: 5}`", ParseMode::Eval)
            .0
            .as_deref(),
        Some("\"hi   \"")
    );
    assert_eq!(
        eval_debug("`${\"a字b\", maxWidth: 2}`", ParseMode::Eval)
            .0
            .as_deref(),
        Some("\"a\"")
    );
    assert_eq!(
        eval_debug(
            "const s = \"\\u{1f469}\\u{200d}\\u{1f680}x\\u{d800}\"; => `${s, maxWidth: 2}`",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("\"\u{1f469}\u{200d}\u{1f680}\"")
    );
    assert_eq!(
        eval_debug(
            "const s = \"\\e]0;\\u{d800}\\u{7}ab\\e[31mcd\"; => `${s, maxWidth: 2}`",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("\"\\e]0;\\u{d800,7}ab\\e[31m\"")
    );
}

#[test]
fn template_array_keyword_spread_and_interpolate() {
    assert_eq!(
        eval_debug(
            "`${[1, 2, 3], array: { sep: \", \", lastSep: \" and \", open: \"[\", close: \"]\", map: fn (i, v) => `${i}=${v}` }}`",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("\"[0=1, 1=2 and 2=3]\"")
    );
    assert_eq!(
        eval_debug(
            "`${[], array: { sep: \",\", empty: \"none\" }}`",
            ParseMode::Eval
        )
        .0
        .as_deref(),
        Some("\"none\"")
    );
    assert_eq!(
        eval_debug(
            "const kw = { minWidth: 4, maxWidth: 4 }; => `${\"abcdef\", ...: kw}`",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("\"abcd\"")
    );
    assert_eq!(
        eval_debug(
            "import { intrinsics: std } from core:intrinsics; => std.interpolate([\"a=\", \"!\"], { value: 7 })",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("\"a=7!\"")
    );
    assert_eq!(
        eval_debug("intrinsics.interpolate([\"a\"])", ParseMode::Eval)
            .0
            .as_deref(),
        Some("\"a\"")
    );
}

#[test]
fn template_directive_and_print_option_errors() {
    let (mut s, _) = new_session();

    let s1 = "`${\"x\", minWidth: 5, maxWidth: 2}`";
    let e1 = s.eval(s1, Some("program"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        s.format_error(&e1, Some(s1), Some("program")),
        "program:1:1-34: Template hole 1: keyword argument `maxWidth` must not be less than `minWidth` (`5`); got `2`."
    );

    let s2 = "`$bogus{1}`";
    let e2 = s.eval(s2, Some("program"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        s.format_error(&e2, Some(s2), Some("program")),
        "program:1:1-11: Template hole 1: unknown directive `bogus`."
    );

    let s3 = "`${1, nope: 2}`";
    let e3 = s.eval(s3, Some("program"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        s.format_error(&e3, Some(s3), Some("program")),
        "program:1:1-15: Template hole 1: a hole without a directive does not take the keyword argument `nope`."
    );

    let s4 = "`$quote{1}`";
    let e4 = s.eval(s4, Some("program"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        s.format_error(&e4, Some(s4), Some("program")),
        "program:1:1-11: Template hole 1: directive `quote` needs a `String` or a `Char`; got a value of class `Int`."
    );

    let s5 = "`a $fval1{1, width: 4} b`";
    let e5 = s.eval(s5, Some("program"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        s.format_error(&e5, Some(s5), Some("program")),
        "program:1:1-25: Print option `width` must be an integer from 50 through 10000, or `@none`; got 4."
    );
}

#[test]
fn runs_nested_higher_order_and_template_map_callbacks() {
    let handle = spawn_evaluator(|| {
        let (mut s, _) = new_session();
        // Nested `Array.map` inside template `array: { map }` inside `while`
        // loop across thousands of iterations: exercises calls from built-ins,
        // and bounded GC heap collection.
        let src = r#"
                let total = 0
                let i = 0
                while (i < 500) {
                    const xs = [1, 2, 3, 4].map(fn (idx, v) => v + (idx * 2))
                    const ys = xs.filter(fn (-, v) => (v % 2) == 0)
                    const text = `${ys, array: { sep: ",", map: fn (-, v) => `${v * 2}` }}`
                    total += text.length
                    i += 1
                }
                => total
            "#;
        let res = s
            .eval(src, Some("program"), ParseMode::Eval)
            .expect("iterative higher-order + template loop succeeds")
            .unwrap();
        assert_eq!(
            stringify_runtime_debug(&res, Layout::Compact).unwrap(),
            "2000"
        );
        let (live_funcs, live_cells) = s.live_heap_counts();
        assert!(
            live_funcs < 2048,
            "expected bounded live_funcs after GC, got {live_funcs}"
        );
        assert!(
            live_cells < 2048,
            "expected bounded live_cells after GC, got {live_cells}"
        );
    })
    .expect("the thread starts");
    handle
        .join()
        .expect("the thread ran higher-order + template callbacks cleanly");
}

#[test]
fn call_spread_arg_errors_locate_at_call_span() {
    let (mut s, _) = new_session();
    let src = "intrinsics.\"infix instanceof\"(...[1, 2])";
    let err = s.eval(src, Some("program"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        s.format_error(&err, Some(src), Some("program")),
        "program:1:1-40: Cannot use `instanceof` with a value of class `Int`: it is not a class."
    );

    // Built-in error locations on literal stretches, template hole keywords,
    // non-callable callbacks/guards, and missing `templateHole` in `messageOf`.
    for (src, expected) in [
        (
            "const r = {}; => { ...r, a: 1, (0 + 1): 2, ...r }",
            "program:1:26-41: Argument 3 of `.record()` must be a `Symbol` or a `String`; got a value of class `Int`.",
        ),
        (
            "const r = {}; => { ...r, (0 + 1): ?2, ...r }",
            "program:1:26-36: Argument 1 of `.with()` must be a `Symbol` or a `String`; got a value of class `Int`.",
        ),
        (
            "const r = {}; => { ...r, (0 + 1): delete, ...r }",
            "program:1:20-40: Argument 1 of `.without()` must be a `Symbol` or a `String`; got a value of class `Int`.",
        ),
        (
            "const r = []; => [...r, hole * `a`, ...r]",
            "program:1:25-34: Argument 1 of `.emptyArray()` must be an `Int`; got a value of class `String`.",
        ),
        (
            "const r = []; => [...r, 0: 1, (`x`): 1, 2: hole]",
            "program:1:19-38: Argument 3 of `.with()` must be an `Int`; got a value of class `String`.",
        ),
        (
            "`${1, a: 2, (1 + 2): 4}`",
            "program:1:2-23: Argument 3 of `.record()` must be a `Symbol` or a `String`; got a value of class `Int`.",
        ),
        (
            "`${1, ...: {}, (1 + 2): 4}`",
            "program:1:16-25: Argument 1 of `.record()` must be a `Symbol` or a `String`; got a value of class `Int`.",
        ),
        (
            "`${1, (1 + 2): ?4}`",
            "program:1:2-18: Argument 1 of `.with()` must be a `Symbol` or a `String`; got a value of class `Int`.",
        ),
        (
            "class Inert {}; => [].map(Inert)",
            "program:1:20-32: Argument 1 of `.map()` must be a value which can be called; got a value of class `\"metaclass Inert\"`.",
        ),
        (
            "import { from } from core:guards; class Inert {}; => from(Inert)",
            "program:1:54-64: Argument 1 of `from()` must be a value which can be called; got a value of class `\"metaclass Inert\"`.",
        ),
    ] {
        let err = s.eval(src, Some("program"), ParseMode::Eval).unwrap_err();
        assert_eq!(
            s.format_error(&err, Some(src), Some("program")),
            expected,
            "for source {src:?}"
        );
    }

    assert_eq!(
        eval_debug(
            "import { messageOf } from core:errors; => messageOf(#core.problem.TemplateQuoteNotString@1 { className: @Int })",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("\"#core.problem.TemplateQuoteNotString@1{className:@Int}\"")
    );
}

#[test]
fn escape_with_no_value_leaves_results_which_need_one() {
    for src in [
        "=> (block k { => if (true) { => (break k) } else { => 1 } }) ?? @none",
        "=> (block k { => try { => (break k) } catch { => 1 } }) ?? @none",
        "=> (block k { => try { => { break k } } catch { => 1 } }) ?? @none",
        "=> (block k { => try { => (break k ?void) } catch { => 1 } }) ?? @none",
        "=> (block k { => try { if (true) { (break k) }; => 1 } catch { => 1 } }) ?? @none",
        "=> (while (true) { [1, (break)] }) ?? @none",
        "fn f() { => try { => (return) } catch { => 1 } }; => f() ?? @none",
        "fn f() { => { => [1, (return)] } }; => f() ?? @none",
        "fn f(x) => x ? (return) : 1; => f(true) ?? @none",
    ] {
        let (result, _) = eval_debug(src, ParseMode::Eval);
        assert_eq!(result.as_deref(), Some("@none"), "for source {src:?}");
    }
}

#[test]
fn fvj1_writes_each_run_of_holes_before_an_object() {
    let (mut s, out) = new_session();
    let src = "dataFormats.fvj1.write(stdout, [1.5, hole * 50, null, hole, 2.5, Int], incrementalWrites: true)";
    let err = s.eval(src, Some("program"), ParseMode::Eval).unwrap_err();
    let message = s.format_error(&err, Some(src), Some("program"));
    assert!(message.contains("`\"metaclass Int\"`"), "{message}");
    let written = String::from_utf8(out.0.lock().unwrap().clone()).unwrap();
    assert_eq!(written, r#"fvj1:[1.5,{"/hole":50},null,{"/hole":1},2.5,"#);
}

#[test]
fn arrays_of_any_number_of_objects_cross_between_vats() {
    // Each object is a `Forwarder` on the other side, and is itself when it comes back.
    let src = r#"
import { flanCode } from core:dataFormats
const far = vats.make(flanCode.parse("fn main() => fn (xs) => [xs, xs.map(fn (-, x) => x.class.name)]")).init()
let mixed = []
let plain = []
let wrong = []
let i = 0
while (i < 70) {
  mixed = mixed.append(fn () => 1, i)
  plain = plain.append(fn () => 1)
  i += 1
  [mixed, plain, [hole, ...plain, hole * 40]].forEach(fn (-, xs) => ?{
    const got = far(xs)
    const expected = xs.map(fn (-, x) => (x instanceof Int) ? @Int : @Forwarder)
    if (got :!=: [xs, expected]) { wrong = wrong.append(i) }
  })
}
=> wrong
"#;
    let (val, _) = eval_debug(src, ParseMode::Program);
    assert_eq!(val.unwrap(), "[]");
}

#[test]
fn json_write_checks_array_elements_and_holes_in_index_order() {
    let (mut s, out) = new_session();

    // `[1, hole]` reports `Int` before the hole at index 1.
    let src1 = "dataFormats.json.write(stdout, [1, hole])";
    let err1 = s.eval(src1, Some("program"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        s.format_error(&err1, Some(src1), Some("program")),
        "program:1:1-41: Cannot write a value of class `Int` as JSON."
    );

    // `[1.5, hole]` streams `[1.5,` under `incrementalWrites: true`, then reports holes.
    let src2 =
        "dataFormats.json.write(stdout, [1.5, hole], layout: @compact, incrementalWrites: true)";
    let err2 = s.eval(src2, Some("program"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        s.format_error(&err2, Some(src2), Some("program")),
        "program:1:1-86: Cannot write an array with holes as JSON."
    );
    assert_eq!(
        String::from_utf8(out.0.lock().unwrap().clone()).unwrap(),
        "[1.5,"
    );

    // Indented, the break and the indentation before the hole are written too, whether the
    // array is data or not.
    for array in ["[1.5, hole]", "[1.5, hole, Int]"] {
        out.0.lock().unwrap().clear();
        let src = format!("dataFormats.json.write(stdout, {array}, incrementalWrites: true)");
        s.eval(&src, Some("program"), ParseMode::Eval).unwrap_err();
        assert_eq!(
            String::from_utf8(out.0.lock().unwrap().clone()).unwrap(),
            "[\n  1.5,\n  "
        );
    }

    // Runtime array `[Int, hole]` also checks index 0 before the hole.
    let src3 = "dataFormats.json.write(stdout, [Int, hole])";
    let err3 = s.eval(src3, Some("program"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        s.format_error(&err3, Some(src3), Some("program")),
        "program:1:1-43: Cannot write a value of class `\"metaclass Int\"` as JSON."
    );
}

#[test]
fn fval1_ast_prefix_accepts_only_fval1_whitespace() {
    let (mut s, _) = new_session();

    // Space, tab, newline, and carriage return before `fval1:` route to the
    // serialized-AST path and evaluate the program.
    let ws_src =
        "\t\n\r fval1: #core.flan.ast.Program@1 { body: #core.flan.ast.Literal@1 { value: 4 } }";
    let val = s
        .eval(ws_src, Some("program"), ParseMode::Eval)
        .expect("serialized fval1: AST with FVAL1 whitespace succeeds");
    assert!(matches!(
        val,
        Some(RuntimeValue::Data(Value::Int(ref n))) if n.as_bigint() == &num_bigint::BigInt::from(4)
    ));

    // U+00A0 (no-break space) before `fval1:` is not FVAL1 whitespace, so it is
    // parsed as Flan source and rejected as an unexpected character.
    let nbsp_src =
        "\u{a0}fval1: #core.flan.ast.Program@1 { body: #core.flan.ast.Literal@1 { value: 5 } }";
    let err = s
        .eval(nbsp_src, Some("program"), ParseMode::Eval)
        .unwrap_err();
    assert_eq!(
        s.format_error(&err, Some(nbsp_src), Some("program")),
        "program:1:1: Unexpected character: `\\u{a0}`."
    );
}

#[test]
fn fval1_ast_runtime_edges_and_span_formatting() {
    let (mut s, _) = new_session();

    // `VarSet { opt: true }` on a non-`?` `let` rejects `void` without a
    // synthetic `program:` prefix when spanless.
    let void_let = "fval1: #core.flan.ast.Program@1 { body: #core.flan.ast.Block@1 { vars: [#core.flan.ast.VarDef@1 { name: @x, expr: #core.flan.ast.Literal@1 { value: 1 }, mutable: true }], statements: [#core.flan.ast.VarSet@1 { name: @x, expr: #core.flan.ast.Block@1 { statements: [] }, opt: true }], result: #core.flan.ast.VarRef@1 { name: @x } } }";
    let err = s
        .eval(void_let, Some("program"), ParseMode::Eval)
        .unwrap_err();
    assert_eq!(
        s.format_error(&err, None, Some("program")),
        "Cannot use an expression which produces `void` as the value of a variable not declared with `?`."
    );

    // `VarSet` on an immutable binding reports `NotAVariable` without a
    // synthetic location prefix.
    let const_set = "fval1: #core.flan.ast.Program@1 { body: #core.flan.ast.Block@1 { vars: [#core.flan.ast.VarDef@1 { name: @x, expr: #core.flan.ast.Literal@1 { value: 1 } }], statements: [#core.flan.ast.VarSet@1 { name: @x, expr: #core.flan.ast.Literal@1 { value: 2 } }], result: #core.flan.ast.VarRef@1 { name: @x } } }";
    let err = s
        .eval(const_set, Some("program"), ParseMode::Eval)
        .unwrap_err();
    assert_eq!(
        s.format_error(&err, None, Some("program")),
        "Cannot assign to `x`: it is not a `let` variable."
    );

    // A class constructor without `resultOpt: true` still permits a `void`
    // body, and a root span's path is inherited by child spans that lack one.
    let ctor_ok = "fval1: #core.flan.ast.Program@1 { body: #core.flan.ast.Block@1 { funcs: [#core.flan.ast.Class@1 { name: @C, superclass: #core.flan.ast.VarRef@1 { name: @Object }, instanceConstructor: #core.flan.ast.Function@1 { args: [], expr: #core.flan.ast.Block@1 { statements: [#core.flan.ast.SuperConstruct@1 { args: #core.flan.ast.Literal@1 { value: [] } }] } }, staticConstructor: #core.flan.ast.Function@1 { args: [], expr: #core.flan.ast.Block@1 { statements: [] } } }], statements: [], result: #core.flan.ast.Call@1 { target: #core.flan.ast.VarRef@1 { name: @C }, message: #core.flan.ast.Message@1 { name: @\"op new\", args: [] } } } }";
    s.eval(ctor_ok, Some("program"), ParseMode::Eval)
        .expect("constructor without resultOpt succeeds on void body");

    let rooted_err = "fval1: #core.flan.ast.Program@1 { body: #core.flan.ast.VarRef@1 { name: @nope, span: { start: 5, length: 4 } }, span: { path: \"from-root.flan\" } }";
    let err = s
        .eval(rooted_err, Some("stdin"), ParseMode::Program)
        .unwrap_err();
    assert_eq!(
        s.format_error(&err, None, Some("stdin")),
        "from-root.flan@5+4: Unbound variable: `nope`."
    );
}

#[test]
fn return_breaker_slot_is_not_reused_and_arrow_fn_does_not_hijack_outer_binding() {
    // 1. Referring to `#ident("break return")` inside an inner block must not
    //    let a subsequent sibling binding (`const x = 3`) reuse its slot.
    let src1 = r#"
fn f() {
  if (false) { return #ident("break return") }
  const x = 3
  => [x, #ident("break return").class.name]
}
=> f()
"#;
    assert_eq!(
        eval_debug(src1, ParseMode::Program).0.as_deref(),
        Some("[3,@Breaker]")
    );

    // 2. An arrow-body function has no `break return` block, so calling
    //    `.break(3)` on a captured `const #ident("break return") = 1` must
    //    fail with a missing-method error instead of returning `3`.
    let src2 = r#"
const #ident("break return") = 1
fn f() => #ident("break return").break(3)
=> f()
"#;
    assert!(
        eval_err_msg(src2, ParseMode::Program)
            .ends_with("Cannot call `.break()` on a value of class `Int`."),
        "got: {}",
        eval_err_msg(src2, ParseMode::Program)
    );
}

#[test]
fn intrinsics_message_preserves_container_identity_and_validates_keywords_before_holes() {
    on_evaluator_stack(|| {
        let wrap = |inner: &str, depth: usize| -> String {
            let mut s = String::with_capacity(inner.len() + depth * 2);
            for _ in 0..depth {
                s.push('[');
            }
            s.push_str(inner);
            for _ in 0..depth {
                s.push(']');
            }
            s
        };

        // Container identity at 512 wrappers (`:==:` succeeds only via Arc identity).
        let deep_a = wrap("a", 512);
        let deep_m_args = wrap("m.args", 512);
        let deep_kw = wrap("kw", 512);
        let deep_m_kw = wrap("m.keywords", 512);

        for src in [
            format!(
                "const a = [1]; const m = intrinsics.message(@m, a); => {deep_a} :==: {deep_m_args}"
            ),
            format!(
                "const kw = {{ k: 1 }}; const m = intrinsics.message(@m, [], kw); => {deep_kw} :==: {deep_m_kw}"
            ),
            format!(
                "const a = [Int]; const m = intrinsics.message(@m, a); => {deep_a} :==: {deep_m_args}"
            ),
            format!(
                "const kw = {{ k: Int }}; const m = intrinsics.message(@m, [], kw); => {deep_kw} :==: {deep_m_kw}"
            ),
            format!(
                "const m = #.foo(Int, k: Int); => {deep_m_args} :==: {deep_m_args} && {deep_m_kw} :==: {deep_m_kw}"
            ),
        ] {
            assert_eq!(
                eval_debug(&src, ParseMode::Program).0.as_deref(),
                Some("true"),
                "failed container identity check: {src}"
            );
        }

        // Keywords class check precedes hole scanning in `args`.
        let err = eval_err_msg("intrinsics.message(@m, [hole], 1)", ParseMode::Eval);
        assert!(
            err.ends_with("Keyword arguments must be a `Record`; got a value of class `Int`."),
            "expected keywords class error before hole error, got: {err}"
        );
    });
}

#[test]
fn sparse_huge_arrays_reject_holes_without_dense_allocation() {
    let err_blob = eval_err_msg("intrinsics.emptyArray(4294967295) as Blob", ParseMode::Eval);
    assert!(
        err_blob.contains("element 0 is a hole"),
        "expected hole error for huge sparse array as Blob, got: {err_blob}"
    );

    let err_msg = eval_err_msg(
        "intrinsics.message(@m, intrinsics.emptyArray(4294967295))",
        ParseMode::Eval,
    );
    assert!(
        err_msg.contains("hole") && err_msg.contains("0"),
        "expected hole error for huge sparse array in intrinsics.message, got: {err_msg}"
    );
}

#[test]
fn collection_changes_keep_order_and_holes() {
    for (value, change, expected) in [
        // The last record which has a key gives its value.
        (
            "{ a: 1, b: 1 }",
            "x.overlay({ a: 2 }, { b: 3 })",
            "{a:2,b:3}",
        ),
        (
            "{ a: 1, b: Int }",
            "x.overlay({ b: 2 }, { b: 3 })",
            "{a:1,b:3}",
        ),
        (
            "{ a: 1, b: 1 }",
            "x.overlay({ a: Int }, { c: 3 })",
            "{a:#Class(Int),b:1,c:3}",
        ),
        ("{ a: 1, b: 1 }", "x.with(@a, 2)", "{a:2,b:1}"),
        ("{ a: 1, b: 1 }", "x.with(@a, Int)", "{a:#Class(Int),b:1}"),
        ("{ a: Int, b: 1 }", "x.with(@a, 2)", "{a:2,b:1}"),
        ("{ a: Int, b: 1 }", "x.without(@a)", "{b:1}"),
        // `map` keeps holes, wherever they are.
        (
            "[1, 2]",
            "[...intrinsics.emptyArray(2), ...x, ...intrinsics.emptyArray(3)].map(fn (i, y) => i + y)",
            "[hole*2,3,5,hole*3]",
        ),
        (
            "[1, 2]",
            "x.concat(intrinsics.emptyArray(1)).map(fn (unused i, y) => y)",
            "[1,2,hole]",
        ),
        // `filter` leaves them out, even if it keeps every element.
        (
            "[1, 2]",
            "x.concat(intrinsics.emptyArray(1), x).filter(fn (unused i, unused y) => true)",
            "[1,2,1,2]",
        ),
        (
            "[1, Int]",
            "x.concat(intrinsics.emptyArray(1)).filter(fn (unused i, unused y) => true)",
            "[1,#Class(Int)]",
        ),
    ] {
        let src = format!("const change = fn (x) => {change}\n=> change({value})");
        let (rendered, _) = eval_debug(&src, ParseMode::Program);
        assert_eq!(rendered.as_deref(), Some(expected), "{src}");
    }
}

#[test]
fn array_walks_keep_what_they_hold_through_a_collection_at_every_allocation() {
    // In each, nothing but the walk refers to the array it walks, or to what
    // it has collected so far, and the functions called allocate.
    let make = r#"
        const make = fn (n) => fn () => (fn () => n)()
        const holes = intrinsics.emptyArray(2)
    "#;
    let cases = [
        (
            r#"
                let sum = 0
                [make(1), make(2), ...holes, make(3)].forEach(fn (i, f) { sum += f() * (i + 1) })
                => sum
            "#,
            "20",
        ),
        (
            r#"
                const makeNext = fn (i, f) => make(i + ((i == 0) ? f : f()))
                const call = fn (unused i, f) => f()
                => [7, make(1), make(2), ...holes, make(3)].map(makeNext).map(call)
            "#,
            "[7,2,4,hole*2,8]",
        ),
        (
            r#"
                const call = fn (unused i, f) => f()
                const isKept = fn (unused i, f) => f() != 2
                => [make(1), make(2), ...holes, make(3), make(4)].filter(isKept).map(call)
            "#,
            "[1,3,4]",
        ),
        (
            r#"
                class C { const f; constructor(n) { f = make(n) }; public get() => f() }
                fn inside(x) => (x instanceof Function) ? x() : (x instanceof C) ? x.get() : inside(x[0])
                => [make(1), [make(2)], new C(3), ...holes, [[new C(4)]]].map(fn (-, x) => inside(x))
            "#,
            "[1,2,3,hole*2,4]",
        ),
    ];

    for (body, expected) in cases {
        let (mut session, _) = new_session();
        session.set_gc_mode_for_test(crate::heap::TestGcMode::ForceEveryAlloc);
        let src = format!("{make}{body}");
        let res = session
            .eval(&src, Some("program"), ParseMode::Program)
            .unwrap_or_else(|e| panic!("{}", session.format_error(&e, Some(&src), None)))
            .expect("non-void");
        let rendered = stringify_runtime_debug(&res, Layout::Compact).unwrap();
        assert_eq!(rendered, expected, "{body}");
    }
}

#[test]
fn a_string_cut_from_wide_text_does_as_any_other() {
    // Each use takes the string `s`, which is all ASCII, and long enough for a
    // slice to share the storage of what it's cut from.
    let uses = [
        ("a_name_of_thirty_characters_xx", "s as Symbol"),
        (
            "a_name_of_thirty_characters_xx",
            "(s as Symbol) == @a_name_of_thirty_characters_xx",
        ),
        ("a_name_of_thirty_characters_xx", "{ (s): 1 }"),
        (
            "a_name_of_thirty_characters_xx",
            "{ a_name_of_thirty_characters_xx: 1 }[s]",
        ),
        (
            "a_name_of_thirty_characters_xx",
            "{ a: 1 }.with(s, 2).without(s)",
        ),
        (
            "a_name_of_thirty_characters_xx",
            "[s, s.length, s == \"a_name_of_thirty_characters_xx\"]",
        ),
        (
            "a_name_of_thirty_characters_xx",
            "[\"a_name_of_thirty_characters_xx\"].locate(s)",
        ),
        (
            "a_name_of_thirty_characters_xx",
            "[s.hash(@fid1), s.hash(@flan)]",
        ),
        (
            "a_name_of_thirty_characters_xx",
            "`${s}${s}` == \"a_name_of_thirty_characters_xxa_name_of_thirty_characters_xx\"",
        ),
        (
            "a_name_of_thirty_characters_xx",
            "messageOf(new Error(#core.problem.UnboundVariable@1 { reference: s }))",
        ),
        (
            "a_name_of_thirty_characters_xx",
            "fval1.parse(\"[1\", path: s)",
        ),
        (
            "[1, 2, { a_name: 3, b_name: 4 }]",
            "[fval1.parse(s), flanCode.parse(s)]",
        ),
        ("[1, 2, 3, 4, 5, 6, 7, 8, 9, 10]", "json.parse(s)"),
        (
            "import { json } from core:dataFormats",
            "flanCode.parse(\"json\", prelude: s)",
        ),
        (
            "core:aNameOfMoreThanTwentyTwoCharacters",
            "vats.make(#core.flan.ast.Program@1 { body: #core.flan.ast.Block@1 { statements: [] }, imports: [#core.flan.ast.Import@1 { source: s, namespace: @x }] })",
        ),
        ("  a line\\n  and another line  \\n", "`${s, trim: true}`"),
        (
            "#112233 is not a color, being too long",
            "resolvePalette({ int: { color: s } }, @ansi16)",
        ),
    ];

    for (text, body) in uses {
        let run = |s: &str| {
            let src = format!(
                "import {{ messageOf }} from core:errors\n\
                 import {{ flanCode, fval1, json }} from core:dataFormats\n\
                 import {{ resolvePalette }} from core:tty\n\
                 const cut = fn (s) => `猫${{s}}`[1..]\n\
                 const use = fn (s) => {body}\n\
                 unused const all = [cut, flanCode, fval1, json, resolvePalette]\n\
                 => try {{ => `${{use({s})}}` }} catch (e) {{ => messageOf(e) }}"
            );
            eval_debug(&src, ParseMode::Program).0
        };
        let plain = run(&format!("\"{text}\""));
        assert_eq!(run(&format!("cut(\"{text}\")")), plain, "{body}");
    }
}

#[test]
fn slices_keep_what_they_show_through_a_collection_at_every_allocation() {
    // Each slice is all that refers to the functions in it, and calling one
    // allocates. What a slice shares but doesn't show may be collected.
    let src = r#"
        const make = fn (n) => fn () => (fn () => n)()
        const call = fn (unused i, f) => f()
        let rest = [
          1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20
        ].map(fn (unused i, n) => make(n))
        const inner = rest[1..][0..!18]
        let sums = []
        while (rest.length > 0) {
          let sum = 0
          rest.forEach(fn (unused i, f) { sum += f() })
          sums = [...sums, sum]
          rest = rest[1..]
        }
        => [sums, inner.map(call), inner[1..].map(call)]
    "#;
    let (mut session, _) = new_session();
    session.set_gc_mode_for_test(crate::heap::TestGcMode::ForceEveryAlloc);
    let res = session
        .eval(src, Some("program"), ParseMode::Program)
        .unwrap_or_else(|e| panic!("{}", session.format_error(&e, Some(src), None)))
        .expect("non-void");
    assert_eq!(
        stringify_runtime_debug(&res, Layout::Compact).unwrap(),
        "[[210,209,207,204,200,195,189,182,174,165,155,144,132,119,105,90,74,57,39,20],\
         [2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19],\
         [3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19]]"
    );
}

#[test]
fn visiting_methods_find_each_element_of_a_long_array() {
    // Arrays of data and with an object, dense and with holes at either end and in the middle.
    // What each method finds is what an index does.
    let src = r#"
let long = []
while (long.length < 70) { long = long.append(long.length * 2) }
let looked = 0
[long, long.append(Int), [Int, ...long]].forEach(fn (-, whole) => ?{
  const others = [[hole, ...whole], [...whole, hole * 40, ...whole, hole], whole.without(0, 31, 32, 33, 69)]
  [whole, ...others].forEach(fn (-, a) => ?{
    let seen = []
    a.forEach(fn (i, x) => ?{
      seen = seen.append(i)
      if (a[i] :!=: x) { throw #forEach@1(i) }
    })
    if (seen != a.keys()) { throw #forEach@1(seen) }
    looked += seen.length
    if (a.map(fn (i, -) => a[i]) :!=: a) { throw #map@1(a) }
    if (a.filter(fn (i, -) => i >= 35) :!=: a[35..].filter(fn (-, -) => true)) { throw #filter@1(a) }
  })
})
=> looked
"#;
    let (val, _) = eval_debug(src, ParseMode::Program);
    let expected: usize = [70, 71, 71].iter().map(|n| n + n + 2 * n + n - 5).sum();
    assert_eq!(val.unwrap(), expected.to_string());
}

#[test]
fn gc_traces_shared_runtime_container_dag_once_per_collection() {
    let (mut s, _) = new_session();
    // Build a 25-level diamond DAG holding `Int` (2^25 = 33.5M paths, 26 unique
    // `RuntimeArrayObject`s), then allocate 1,050 short-lived
    // functions to trigger GC.
    let mut prog = String::from("let x = Int\n");
    for _ in 0..25 {
        prog.push_str("x = [x, x]\n");
    }
    prog.push_str("fn make() => fn() => 1\n");
    for _ in 0..1050 {
        prog.push_str("make()\n");
    }
    prog.push_str("=> x.length\n");

    let res = s
        .eval(&prog, Some("dag.flan"), ParseMode::Program)
        .expect("DAG program should succeed quickly");
    assert_eq!(
        stringify_runtime_debug(&res.unwrap(), Layout::Compact).unwrap(),
        "2"
    );
    let steps = s.last_gc_trace_steps();
    assert!(
        steps > 0 && steps < 5_000,
        "expected O(V) GC trace steps for 25-deep diamond DAG, got {steps}"
    );
}

#[test]
fn gc_traces_what_versions_of_an_array_share_once_per_collection() {
    // Keeps each of the arrays which it makes on the way to a long one, whose elements are
    // functions and numbers by turns. All of them together have about a million functions.
    const COUNT: usize = 2_000;
    let (mut s, _) = new_session();
    let src = format!(
        "fn make(n) => fn () => n
         let x = []
         let all = []
         while (all.length < {COUNT}) {{
           x = x.append(make(all.length), 0)
           all = all.append(x)
         }}
         let i = 0
         while (i < 2_000) {{ i = make(i + 1)() }}
         => [all[{COUNT} - 1].size, all[500][998](), x[0]()]"
    );
    let val = s.eval(&src, None, ParseMode::Program).unwrap().unwrap();
    let text = stringify_runtime_debug(&val, Layout::Compact).unwrap();
    assert_eq!(text, format!("[{},499,0]", 2 * COUNT));

    // Each has a piece of its own, of up to 32 elements, and a few parts of its tree.
    let steps = s.last_gc_trace_steps();
    assert!(steps > COUNT && steps < 32 * COUNT, "{steps}");
}

#[test]
fn repl_session_prunes_unused_entry_sources_while_keeping_live_function_sources() {
    let (mut s, _) = new_session();

    // 500 constant-only entries retain 0 sources.
    for i in 1..=500 {
        let path = format!("entry{i}");
        let res = s
            .eval("1 + 2", Some(&path), ParseMode::Repl)
            .expect("constant entry succeeds");
        assert!(res.is_some());
    }
    assert_eq!(
        s.retained_source_count(),
        0,
        "constant-only entries must not retain source text"
    );

    // Live function retains its entry source so errors resolve line:column.
    s.eval(
        "let f = fn() { => 1 / 0 }",
        Some("entry501"),
        ParseMode::Repl,
    )
    .expect("fn entry succeeds");
    assert_eq!(s.retained_source_count(), 1);
    let err = s
        .eval("f()", Some("entry502"), ParseMode::Repl)
        .unwrap_err();
    assert_eq!(
        s.format_error(&err, Some("f()"), Some("entry502")),
        "entry501:1:19-23: Division by zero."
    );

    // Overwriting `f` and triggering GC reclaims `entry501`'s source too.
    s.eval("f = 0", Some("entry503"), ParseMode::Repl)
        .expect("overwrite f");
    for i in 504..=1600 {
        let path = format!("entry{i}");
        s.eval("fn() => 1", Some(&path), ParseMode::Repl)
            .expect("short-lived fn");
    }
    // Clear `_` so the last short-lived fn is also collectable, then trigger GC.
    s.eval("1", Some("entry1601"), ParseMode::Repl)
        .expect("clear _");
    for i in 1602..=2700 {
        let path = format!("entry{i}");
        s.eval("{ (fn() => 1)(); => 0 }", Some(&path), ParseMode::Repl)
            .expect("trigger gc");
    }
    assert!(
        s.retained_source_count() < 1024,
        "retained sources must stay bounded by live heap, got {}",
        s.retained_source_count()
    );
    assert!(
        !s.has_retained_source("entry501"),
        "collected function entry `entry501` must be pruned"
    );
}

#[test]
fn record_literals_compare_no_values() {
    let wrap = |inner: &str, depth: usize| -> String {
        let mut s = String::with_capacity(inner.len() + depth * 2);
        for _ in 0..depth {
            s.push('[');
        }
        s.push_str(inner);
        for _ in 0..depth {
            s.push(']');
        }
        s
    };
    let deep_zero = wrap("0", 512);
    for src in [
        format!("const x = {deep_zero}; const y = {deep_zero}; => {{ a: [x], a: ?[y] }}.size"),
        format!(
            "const x = {deep_zero}; const y = {deep_zero}; => {{ a: [x], b: delete, a: [y] }}.size"
        ),
    ] {
        let (got, _) = eval_debug(&src, ParseMode::Program);
        assert_eq!(got.as_deref(), Some("1"), "failed for: {src}");
    }
}

#[test]
fn runtime_pickle_catalog_rendering_stack_paths_with_surrogates_cached_stack_and_initial_iotas() {
    on_evaluator_stack(|| {
        // 1. Runtime pickle with an extra non-data field still renders through the
        //    catalog (`#core.problem.DivisionByZero@1 { extra: Int }` -> "Division by zero.").
        let msg = eval_err_msg(
            "throw #core.problem.DivisionByZero@1 { extra: Int }",
            ParseMode::Eval,
        );
        assert!(
            msg.ends_with(": Division by zero."),
            "expected catalog rendering for runtime pickle, got: {msg}"
        );

        // 1b. Self-located `NotWellFormed@1` falling back to its compact debug form
        //     must NOT prepend a `program:...:` throw-site prefix.
        let nwf_msg = eval_err_msg(
            r#"throw #core.problem.NotWellFormed@1 { message: "Oops.", line: 1, extra: Int }"#,
            ParseMode::Eval,
        );
        assert_eq!(
            nwf_msg,
            r#"#core.problem.NotWellFormed@1{extra:#Class(Int),line:1,message:"Oops."}"#
        );

        // 2. Stack frame path containing an unpaired surrogate preserves `\u{d800}`
        //    both when thrown directly and when caught and rethrown.
        let direct_src = r#"throw { #a@1(1), stack: [{ span: { path: "\u{d800}", start: 0 } }] }"#;
        let direct_msg = eval_err_msg(direct_src, ParseMode::Eval);
        assert_eq!(direct_msg, r"\u{d800}@0: #a@1(1)");

        let rethrow_src = r#"
try {
  throw { #a@1(1), stack: [{ span: { path: "\u{d800}", start: 0 } }] }
} catch (e) {
  throw e
}
"#;
        let rethrow_msg = eval_err_msg(rethrow_src, ParseMode::Program);
        assert_eq!(rethrow_msg, r"\u{d800}@0: #a@1(1)");

        // 3. Repeated reads of a raw error's `.stack` return the exact same Array
        //    value (`Arc` identity, surviving 512 array wrappers under `:==:`).
        let wrap = |inner: &str, depth: usize| -> String {
            let mut s = String::with_capacity(inner.len() + depth * 2);
            for _ in 0..depth {
                s.push('[');
            }
            s.push_str(inner);
            for _ in 0..depth {
                s.push(']');
            }
            s
        };
        let deep_s = wrap("e.stack", 512);
        let stack_id_src = format!("=> try {{ 1 / 0 }} catch (e) {{ => {deep_s} :==: {deep_s} }}");
        assert_eq!(
            eval_debug(&stack_id_src, ParseMode::Program).0.as_deref(),
            Some("true")
        );

        // 4. Initial iota sequence numbers are as the manual's page on `iota` has them.
        assert_eq!(
        eval_debug(
            "[intrinsics.iota.sequence, stdout.iota.sequence, stderr.iota.sequence, intrinsics.exit.iota.sequence, intrinsics.iota().sequence]",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[0,7,5,1,10]")
    );
    });
}

#[test]
fn fvj1_message_keywords_validation_standard_pickles_and_message_writer() {
    // `Message@1` keywords decoding to non-record must return catchable
    // `NotWellFormed` at the keywords column (never panic!).
    let (res1, _) = eval_debug(
        r#"try { => dataFormats.fvj1.parse("fvj1:{\"/Message@1\":{\"args\":[],\"keywords\":{\"/Symbol@1\":\"s\"},\"name\":\"m\"}}") } catch (e) { => [e.problem.tag, e.problem.payload[@column], e.problem.payload[@message]] }"#,
        ParseMode::Eval,
    );
    assert_eq!(
        res1.as_deref(),
        Some(
            r#"[@core.problem.NotWellFormed@1,42,"Bad state for `Message@1`: `keywords` must be a record."]"#
        )
    );

    let (res2, _) = eval_debug(
        r#"try { => dataFormats.fvj1.parse("fvj1:{\"/Message@1\":{\"args\":[],\"keywords\":{\"/quote\":5},\"name\":\"m\"}}") } catch (e) { => [e.problem.tag, e.problem.payload[@column], e.problem.payload[@message]] }"#,
        ParseMode::Eval,
    );
    assert_eq!(
        res2.as_deref(),
        Some(
            r#"[@core.problem.NotWellFormed@1,42,"Bad state for `Message@1`: `keywords` must be a record."]"#
        )
    );

    // Standard pickle tags (`KeyPair@1` and `Unavailable@1`) validated on both
    // parse and write.
    let (kp_ok, _) = eval_debug(
        r#"dataFormats.fvj1.parse("fvj1:{\"/KeyPair@1\":{\"algorithm\":\"Ed25519\",\"privateKey\":{\"/Bytes@1\":\"Aw\"},\"publicKey\":{\"/Bytes@1\":\"AQI\"}}}")"#,
        ParseMode::Eval,
    );
    assert_eq!(
        kp_ok.as_deref(),
        Some(r#"#KeyPair@1{algorithm:"Ed25519",privateKey:#0x[03],publicKey:#0x[0102]}"#)
    );

    let (kp_bad_parse, _) = eval_debug(
        r#"try { => dataFormats.fvj1.parse("fvj1:{\"/KeyPair@1\":{}}") } catch (e) { => e.problem.payload[@message] }"#,
        ParseMode::Eval,
    );
    assert_eq!(
        kp_bad_parse.as_deref(),
        Some(r#""Bad state for `KeyPair@1`: missing property `algorithm`.""#)
    );

    let (unavail_bad_parse, _) = eval_debug(
        r#"try { => dataFormats.fvj1.parse("fvj1:{\"/Unavailable@1\":{}}") } catch (e) { => e.problem.payload[@message] }"#,
        ParseMode::Eval,
    );
    assert_eq!(
        unavail_bad_parse.as_deref(),
        Some(r#""Bad state for `Unavailable@1`: missing property `reason`.""#)
    );

    let (unavail_err_kind, _) = eval_debug(
        r#"try { => dataFormats.fvj1.parse("fvj1:{\"/Unavailable@1\":{\"reason\":\"error\"}}") } catch (e) { => e.problem.payload[@message] }"#,
        ParseMode::Eval,
    );
    assert_eq!(
        unavail_err_kind.as_deref(),
        Some(
            r#""Bad state for `Unavailable@1`: Unavailable reason `error` requires an error kind.""#
        )
    );

    assert_eq!(
        eval_err_msg(
            "dataFormats.fvj1.write(stdout, #Unavailable@1 {})",
            ParseMode::Eval
        ),
        "e:1:1-49: Cannot write a pickle tagged `Unavailable@1` as FVJ1: missing property `reason`."
    );
    assert_eq!(
        eval_err_msg(
            "dataFormats.fvj1.write(stdout, #KeyPair@1(1))",
            ParseMode::Eval
        ),
        "e:1:1-45: Cannot write a pickle tagged `KeyPair@1` as FVJ1: expected a `Record`; got a value of class `Int`."
    );
    assert_eq!(
        eval_err_msg(
            "dataFormats.fvj1.write(stdout, #EpochDay@1(7))",
            ParseMode::Eval
        ),
        "e:1:1-46: Cannot write a pickle tagged `EpochDay@1` as FVJ1: the tag is FVJ1's form of a `quant`, written `#quant(epochDay: <int>)`."
    );

    // Message writer uses ordinary record/array frames (`/quote` for literal
    // `/`-keyed keywords; the error for `#.foo(Int)` names `metaclass Int`).
    let (_, out_msg) = eval_debug(
        r#"dataFormats.fvj1.write(stdout, intrinsics.message(@foo, [], {"/a": true}))"#,
        ParseMode::Eval,
    );
    assert_eq!(
        out_msg,
        "fvj1:{\"/Message@1\":{\"args\":[],\"keywords\":{\"/quote\":{\"/a\":true}},\"name\":\"foo\"}}\n"
    );
    assert_eq!(
        eval_err_msg(
            "dataFormats.fvj1.write(stdout, #.foo(Int))",
            ParseMode::Eval
        ),
        "e:1:1-42: Cannot write a value of class `\"metaclass Int\"` as FVJ1."
    );
}

#[test]
fn fval1_wtf8_token_order_mixed_depth_json_diagnostics_version_tty_and_catalog() {
    // WTF-8 FVAL1 parsing reads in token order (no surrogate prescan).
    let err_arr = eval_err_msg(
        r#"try { => dataFormats.fval1.parse("[hole * 4294967296] \u{d800}") } catch (e) { => e.problem }"#,
        ParseMode::Eval,
    );
    assert_eq!(
        err_arr,
        "(text):1:9: Array too long: more than 4294967295 elements."
    );

    let (err_q, _) = eval_debug(
        r#"try { => dataFormats.fval1.parse("? \u{d800}") } catch (e) { => [e.problem.payload[@column], e.problem.payload[@message]] }"#,
        ParseMode::Eval,
    );
    assert_eq!(
        err_q.as_deref(),
        Some(r#"[1,"Unexpected character: `?`."]"#)
    );

    // Mixed runtime/data trees carry nesting depth across boundary in both
    // orders at depths 511, 512, 513.
    let err_512_first = eval_err_msg(
        "import dataFormats from core:dataFormats; let v = 0; let i = 0; while (i < 512) { v = [v]; i += 1 }; => try { dataFormats.fval1.write(stdout, [v, Int], layout: @compact); => 0 } catch { => 7 }",
        ParseMode::Program,
    );
    assert!(
        err_512_first
            .ends_with(": Cannot write the value: nesting too deep: more than 512 levels."),
        "expected uncaught WrittenTooDeep, got: {err_512_first}"
    );
    let (res_511_first, _) = eval_debug(
        "import dataFormats from core:dataFormats; let v = 0; let i = 0; while (i < 511) { v = [v]; i += 1 }; => try { dataFormats.fval1.write(stdout, [v, Int], layout: @compact); => 0 } catch { => 7 }",
        ParseMode::Program,
    );
    assert_eq!(res_511_first.as_deref(), Some("7"));
    let (res_int_first, _) = eval_debug(
        "import dataFormats from core:dataFormats; let v = 0; let i = 0; while (i < 512) { v = [v]; i += 1 }; => try { dataFormats.fval1.write(stdout, [Int, v], layout: @compact); => 0 } catch { => 7 }",
        ParseMode::Program,
    );
    assert_eq!(res_int_first.as_deref(), Some("7"));

    // `core:tty`'s `resolvePalette` and `overlayPalette` are numbered outside
    // the vat's sequence, both via `core:tty` and via naked `core:`.
    let (tty_direct, _) = eval_debug(
        "import { resolvePalette, overlayPalette } from core:tty; => [resolvePalette.iota :<: intrinsics.iota, overlayPalette.iota :<: intrinsics.iota]",
        ParseMode::Program,
    );
    assert_eq!(tty_direct.as_deref(), Some("[true,true]"));

    let (tty_naked, _) = eval_debug(
        "import { tty } from core:; import { resolvePalette } from core:tty; => [tty[@resolvePalette].iota :<: intrinsics.iota, tty[@overlayPalette].iota :<: intrinsics.iota, tty[@resolvePalette] :==: resolvePalette]",
        ParseMode::Program,
    );
    assert_eq!(tty_naked.as_deref(), Some("[true,true,true]"));

    // JSON/JSONC diagnostics match `docs/flan/errors.md`.
    for (input, exp_col, exp_msg) in [
        ("01", 1, "Invalid number: `01`."),
        ("\"a", 3, "Unterminated string."),
        ("\"a\\", 3, "Unterminated string."),
        ("\"\\x\"", 2, "Invalid escape: `\\x`."),
        (
            "\"\\u12\"",
            2,
            "Invalid `\\u` escape; four hex digits must follow.",
        ),
        (
            "\"a\nb\"",
            3,
            "Control character in a string must be escaped.",
        ),
    ] {
        let escaped = flan_fval1::internal::escape_string_content(
            &flan_util::FlanStringAtom::from(input),
            false,
        );
        let src = format!(
            r#"try {{ => dataFormats.json.parse("{escaped}", path: "p.json") }} catch (e) {{ => [e.problem.payload[@path], e.problem.payload[@column], e.problem.payload[@message]] }}"#
        );
        let (got, _) = eval_debug(&src, ParseMode::Eval);
        let expected_esc = flan_fval1::internal::escape_string_content(
            &flan_util::FlanStringAtom::from(exp_msg),
            false,
        );
        assert_eq!(
            got.as_deref(),
            Some(format!(r#"["p.json",{exp_col},"{expected_esc}"]"#).as_str()),
            "mismatch for JSON input {input:?}"
        );
    }

    // `core:implementation.build[@version]` matches the release version.
    let (ver, _) = eval_debug(
        "import { build } from core:implementation; => build[@version]",
        ParseMode::Program,
    );
    assert_eq!(
        ver.as_deref(),
        Some(format!("\"{}\"", env!("FLAN_VERSION")).as_str())
    );

    // `core:errors.messageOf` uses shared runtime-pickle projection and
    // complete catalog (including `IoFailed`).
    let (msg_div, _) = eval_debug(
        "errors.messageOf(#core.problem.DivisionByZero@1 { extra: Int })",
        ParseMode::Eval,
    );
    assert_eq!(msg_div.as_deref(), Some("\"Division by zero.\""));

    let (msg_read, _) = eval_debug(
        r#"errors.messageOf(#core.problem.IoFailed@1 { code: @EIO, operation: @read })"#,
        ParseMode::Eval,
    );
    assert_eq!(msg_read.as_deref(), Some("\"Cannot read: EIO.\""));
}

#[test]
fn map_and_record_literal_identity_sparse_template_pieces_and_hole_key_escapes() {
    let wrap_512 = "fn N(v) { let x = v; let i = 0; while (i < 512) { x = [x]; i += 1 }; => x }";

    // `map` preserves container identity for every value kind (nested data
    // containers, `intrinsics`, `OutputStream`, `Message`, `Pickle`, `Blob`,
    // `Quant`), without ever performing a structural comparison.
    for expr in [
        "const a = [[1]]; => N(a) :==: N(a.map(fn (-, v) => v))",
        "const a = [intrinsics]; => N(a) :==: N(a.map(fn (-, v) => v))",
        "const r = { k: [1] }; => N(r) :==: N(r.map(fn (-, v) => v))",
        "const a = [stdout]; => N(a) :==: N(a.map(fn (-, v) => v))",
        "const a = [#.foo(1), #t@1(1), #0x[aa], #quant(m: 1)]; => N(a) :==: N(a.map(fn (-, v) => v))",
        "const d = N(1); const a = [d]; => N(a) :==: N(a.map(fn (-, v) => v))",
    ] {
        let src = format!("{wrap_512}; {expr}");
        let (got, _) = eval_debug(&src, ParseMode::Eval);
        assert_eq!(got.as_deref(), Some("true"), "failed for: {expr}");
    }

    // Returning a freshly built equal element MUST allocate a new outer
    // container (so comparing inside `N(...)` hits `ComparedTooDeep`), while
    // `map` itself never raises `ComparedTooDeep` even for 512-deep elements.
    for expr in [
        "const a = [[1]]; => N(a) :==: N(a.map(fn (-, -) => [1]))",
        "const r = { k: [1] }; => N(r) :==: N(r.map(fn (-, -) => [1]))",
    ] {
        let src = format!("{wrap_512}; {expr}");
        let err = eval_err_msg(&src, ParseMode::Eval);
        assert!(
            err.contains("Cannot compare the values: nesting too deep: more than 512 levels."),
            "expected ComparedTooDeep for {expr}, got: {err}"
        );
    }
    let (deep_mapped, _) = eval_debug(
        &format!("{wrap_512}; const a = [N(1)]; const b = a.map(fn (-, -) => N(1)); => b.length"),
        ParseMode::Eval,
    );
    assert_eq!(deep_mapped.as_deref(), Some("1"));

    // A record literal is a call of `.overlay()`, which gives the one record
    // which has properties, or else a new one.
    for expr in [
        "const r = { a: 1 }; const b = { ...r }; => N(r) :==: N(b)",
        "const r = { a: 1 }; const b = { ...r, a: ?void, ...{} }; => N(r) :==: N(b)",
        "const r = { a: 1 }; const b = { z: delete, ...r, b: delete }; => N(r) :==: N(b)",
    ] {
        let src = format!("{wrap_512}; {expr}");
        let (got, _) = eval_debug(&src, ParseMode::Eval);
        assert_eq!(got.as_deref(), Some("true"), "failed for: {expr}");
    }
    for expr in [
        "const r = { a: 1 }; const b = { ...r, a: 1 }; => N(r) :==: N(b)",
        "const r = { a: 1 }; const v = 1; const b = { ...r, a: v }; => N(r) :==: N(b)",
        "const r = { a: 1 }; const b = { ...r, ...r }; => N(r) :==: N(b)",
    ] {
        let src = format!("{wrap_512}; {expr}");
        let err = eval_err_msg(&src, ParseMode::Eval);
        assert!(
            err.contains("Cannot compare the values: nesting too deep: more than 512 levels."),
            "expected ComparedTooDeep for {expr}, got: {err}"
        );
    }

    // `cook_pieces` must not preallocate from sparse logical `len`.
    let sparse_err = eval_err_msg(
        "intrinsics.interpolate(intrinsics.emptyArray(4294967295), {})",
        ParseMode::Eval,
    );
    assert_eq!(
        sparse_err,
        "e:1:1-61: Argument 1 of `.interpolate()` must be an array of `string`s; got a hole at index 0."
    );

    // Unknown hole keys use `content_of_string` so ESC renders as `\e` rather than `\u{1b}`.
    let esc_key_err = eval_err_msg(
        r#"intrinsics.interpolate(["", ""], { "\u{1b}": 1 })"#,
        ParseMode::Eval,
    );
    assert!(
        esc_key_err.contains(r#"a record with the key `\e`"#),
        "expected \\e escape in unknown hole key error, got: {esc_key_err}"
    );
}

#[test]
fn spread_holes_message_identity_and_source_pruning() {
    on_evaluator_stack(|| {
        // A hole in a spread after other positional arguments reports whole-list index and
        // argument-list span (`(` through `)`) on calls, while a single spread on a call locates at
        // the spread operand; message literals always locate at the whole literal (as a call of
        // `intrinsics.message(...)`).
        assert_eq!(
            eval_err_msg("{a:1}.with(@b, ...[hole, ...[]])", ParseMode::Eval),
            "e:1:11-32: Arguments must not have holes; index 1 is a hole."
        );
        assert_eq!(
            eval_err_msg(
                "fn f(a, -) => a; => f(1, ...[hole, ...[]])",
                ParseMode::Eval
            ),
            "e:1:22-42: Arguments must not have holes; index 1 is a hole."
        );
        assert_eq!(
            eval_err_msg("#.m(1, ...[hole, ...[]])", ParseMode::Eval),
            "e:1:1-24: Arguments must not have holes; index 1 is a hole."
        );
        assert_eq!(
            eval_err_msg("#.m(1, 2, ...[3, hole, ...[]])", ParseMode::Eval),
            "e:1:1-30: Arguments must not have holes; index 3 is a hole."
        );
        assert_eq!(
            eval_err_msg("#.m(...[hole, ...[]])", ParseMode::Eval),
            "e:1:1-21: Arguments must not have holes; index 0 is a hole."
        );
        assert_eq!(
            eval_err_msg("#.(@m)(...[hole, ...[]])", ParseMode::Eval),
            "e:1:1-24: Arguments must not have holes; index 0 is a hole."
        );
        assert_eq!(
            eval_err_msg("#.(@m)(1, ...[hole, ...[]])", ParseMode::Eval),
            "e:1:1-27: Arguments must not have holes; index 1 is a hole."
        );
        assert_eq!(
            eval_err_msg(
                "fn f(a, -) => a; => f(1, ...intrinsics.emptyArray(4294967294))",
                ParseMode::Eval,
            ),
            "e:1:22-62: Arguments must not have holes; index 1 is a hole."
        );

        // `#.m(...a).args`, `#.m(...a, ...[]).args`, `#.m(?void, ...a).args`, and
        // `#.m(...: k).keywords` preserve `a` and `k` themselves (same value past depth 512).
        let wrap_512 = "fn N(v, n) => (n == 0) ? v : N([v], n - 1); fn W(v) => N(N(v, 256), 256)";
        for expr in [
            "const a = [[1]]; => W(a) :==: W(#.m(...a).args)",
            "const a = [[1]]; => W(a) :==: W(#.m(...a, x: 1).args)",
            "const a = [[1]]; => W(a) :==: W(#.m(...a, ...[]).args)",
            "const a = [[1]]; => W(a) :==: W(#.m(?void, ...a).args)",
            "const a = [[1]]; => W(a) :==: W(#.m(...[], ...a).args)",
            "const k = { x: [1] }; => W(k) :==: W(#.m(...: k).keywords)",
            "const k = { x: [1] }; => W(k) :==: W(#.m(...: k, ...: {}).keywords)",
            "const k = { x: 1 }.without(@x); => W(k) :==: W(intrinsics.message(@m, [], k).keywords)",
            "const a = [[1]]; const k = { x: [1] }; const m = #.m(...a, ...: k); => [W(a) :==: W(m.args), W(k) :==: W(m.keywords)]",
        ] {
            let src = format!("{wrap_512}; {expr}");
            let (got, _) = eval_debug(&src, ParseMode::Eval);
            let expected = if expr.ends_with(']') {
                "[true,true]"
            } else {
                "true"
            };
            assert_eq!(got.as_deref(), Some(expected), "failed for: {expr}");
        }
        // `#.m(...: k)` lowers to `intrinsics.message(@m, [], {}.overlay(k as Record))`,
        // and `{}.overlay(empty)` returns its `{}` receiver rather than `empty`, so
        // an empty `k` is not the same object as `#.m(...: k).keywords` (matches JS).
        assert_eq!(
            eval_err_msg(
                &format!(
                    "{wrap_512}; const k = {{ x: 1 }}.without(@x); => W(k) :==: W(#.m(...: k).keywords)"
                ),
                ParseMode::Eval,
            ),
            "e:1:110-142: Cannot compare the values: nesting too deep: more than 512 levels."
        );

        // Keyword arguments build as the record literal of the same entries (`record()`,
        // whole-stretch evaluation order, 1,025-code-point computed key spans, and `?void` omitting
        // length check).
        assert_eq!(
            eval_err_msg("#.m((@j): 3, (0 + 1): 3)", ParseMode::Eval),
            "e:1:4-24: Argument 3 of `.record()` must be a `Symbol` or a `String`; got a value of class `Int`."
        );
        assert_eq!(
            eval_err_msg("#.m(k: 1, (0 + 1): 1)", ParseMode::Eval),
            "e:1:4-21: Argument 3 of `.record()` must be a `Symbol` or a `String`; got a value of class `Int`."
        );
        assert_eq!(
            eval_err_msg("#.m((0 + 1): 3, j: (1/0))", ParseMode::Eval),
            "e:1:21-23: Division by zero."
        );
        let long_key = "a".repeat(1025);
        assert_eq!(
            eval_err_msg(&format!("#.m((`{long_key}`): 1)"), ParseMode::Eval),
            "e:1:4-1037: `symbol` too long: more than 1024 code points."
        );
        assert_eq!(
            eval_err_msg(&format!("#.m((`{long_key}`): 1, k: ?2)"), ParseMode::Eval),
            "e:1:5-1036: `symbol` too long: more than 1024 code points."
        );
        assert_eq!(
            eval_err_msg(&format!("#.m(k: 1, (`{long_key}`): 1)"), ParseMode::Eval),
            "e:1:4-1043: `symbol` too long: more than 1024 code points."
        );
        assert_eq!(
            eval_err_msg(&format!("#.m((\"{long_key}\"): ?1)"), ParseMode::Eval),
            "e:1:4-1038: `symbol` too long: more than 1024 code points."
        );
        assert_eq!(
            eval_debug(&format!("#.m((\"{long_key}\"): ?void)"), ParseMode::Eval)
                .0
                .as_deref(),
            Some("#.m()")
        );

        // Built-in method argument errors locate at the whole call, including with
        // optional arguments, spreads, keyword spreads, and parenthesized args.
        assert_eq!(
            eval_err_msg("{a: 1}.with(?1)", ParseMode::Eval),
            "e:1:1-15: Argument 1 of `.with()` must be a `Symbol` or a `String`; got a value of class `Int`."
        );
        assert_eq!(
            eval_err_msg("{a: 1}.with(?void, 42, 2)", ParseMode::Eval),
            "e:1:1-25: Argument 1 of `.with()` must be a `Symbol` or a `String`; got a value of class `Int`."
        );
        assert_eq!(
            eval_err_msg("{a: 1}.with(?void, 42)", ParseMode::Eval),
            "e:1:1-22: Argument 1 of `.with()` must be a `Symbol` or a `String`; got a value of class `Int`."
        );
        assert_eq!(
            eval_err_msg("{a: 1}.with(42, 2, ...: {})", ParseMode::Eval),
            "e:1:1-27: Argument 1 of `.with()` must be a `Symbol` or a `String`; got a value of class `Int`."
        );
        assert_eq!(
            eval_err_msg(
                "const r = { n: 1 }; => {a: 1}.with(?r[@n], 2)",
                ParseMode::Eval
            ),
            "e:1:24-45: Argument 1 of `.with()` must be a `Symbol` or a `String`; got a value of class `Int`."
        );
        assert_eq!(
            eval_err_msg("{a: 1}.with(?void, (42), 2)", ParseMode::Eval),
            "e:1:1-27: Argument 1 of `.with()` must be a `Symbol` or a `String`; got a value of class `Int`."
        );
        assert_eq!(
            eval_err_msg("{a: 1}.with((1), 2, ?void)", ParseMode::Eval),
            "e:1:1-26: Argument 1 of `.with()` must be a `Symbol` or a `String`; got a value of class `Int`."
        );
        assert_eq!(
            eval_err_msg("{a: 1}.with(?void, 42, (2))", ParseMode::Eval),
            "e:1:1-27: Argument 1 of `.with()` must be a `Symbol` or a `String`; got a value of class `Int`."
        );
        assert_eq!(
            eval_err_msg("[1].concat((1), ?void)", ParseMode::Eval),
            "e:1:1-22: Argument 1 of `.concat()` must be an `Array`; got a value of class `Int`."
        );
        assert_eq!(
            eval_err_msg("{a: 1}.with(((42)), 2, ?void)", ParseMode::Eval),
            "e:1:1-29: Argument 1 of `.with()` must be a `Symbol` or a `String`; got a value of class `Int`."
        );
        assert_eq!(
            eval_err_msg("{a: 1}.with(( 1 ), 2, ?void)", ParseMode::Eval),
            "e:1:1-28: Argument 1 of `.with()` must be a `Symbol` or a `String`; got a value of class `Int`."
        );
        assert_eq!(
            eval_err_msg("intrinsics.record((1), 2, ...[])", ParseMode::Eval),
            "e:1:1-32: Argument 1 of `.record()` must be a `Symbol` or a `String`; got a value of class `Int`."
        );
        assert_eq!(
            eval_err_msg("{a: 1}.with((42), 2)", ParseMode::Eval),
            "e:1:1-20: Argument 1 of `.with()` must be a `Symbol` or a `String`; got a value of class `Int`."
        );

        // Every unknown keyword is reported, in code-point key order, joined
        // with `list_of`.
        assert_eq!(
            eval_err_msg("fn f() => 1; f(k: 1, j: 2)", ParseMode::Eval),
            "e:1:14-26: Function `f` does not take the keyword arguments `j` and `k`."
        );
        assert_eq!(
            eval_err_msg("fn f() => 1; f(z: 1, k: 2, a: 3)", ParseMode::Eval),
            "e:1:14-32: Function `f` does not take the keyword arguments `a`, `k`, and `z`."
        );
        assert_eq!(
            eval_err_msg("fn f(a: x) => x; f(k: 1, a: 1, j: 2)", ParseMode::Eval),
            "e:1:18-36: Function `f` does not take the keyword arguments `j` and `k`."
        );
        assert_eq!(
            eval_err_msg("(fn () => 1)(k: 1, j: 2)", ParseMode::Eval),
            "e:1:1-24: Function does not take the keyword arguments `j` and `k`."
        );
        assert_eq!(
            eval_err_msg("[1].concat(k: 1, j: 2)", ParseMode::Eval),
            "e:1:1-22: Method `.concat()` does not take the keyword arguments `j` and `k`."
        );
        assert_eq!(
            eval_err_msg(
                r#"fn f() => 1; f("b\tc": 1, "a b": 2, "😀": 3, "\u{ffff}": 4)"#,
                ParseMode::Eval,
            ),
            r#"e:1:14-58: Function `f` does not take the keyword arguments `"a b"`, `"b\tc"`, `"\u{ffff}"`, and `"😀"`."#
        );
        assert_eq!(
            eval_err_msg(
                r#""abc".locate("b", zz: 1, from: 0, aa: 2)"#,
                ParseMode::Eval
            ),
            "e:1:1-40: Method `.locate()` does not take the keyword arguments `aa` and `zz`."
        );
        assert_eq!(
            eval_err_msg(r#"`${1, zz: 1, minWidth: 2, aa: 3}`"#, ParseMode::Eval),
            "e:1:1-33: Template hole 1: a hole without a directive does not take the keyword arguments `aa` and `zz`."
        );
        assert_eq!(
            eval_err_msg(
                r#"`$quote{1, zz: 1, layout: @compact, aa: 2}`"#,
                ParseMode::Eval
            ),
            "e:1:1-43: Template hole 1: directive `quote` does not take the keyword arguments `aa`, `layout`, and `zz`."
        );
        assert_eq!(
            eval_err_msg(
                r#"`$json{1, zz: 1, layout: @compact, aa: 2}`"#,
                ParseMode::Eval
            ),
            "e:1:1-42: Template hole 1: directive `json` does not take the keyword arguments `aa` and `zz`."
        );
        assert_eq!(
            eval_err_msg(
                r#"`${[1, 2], array: {sep: ",", zz: 1, aa: 2}}`"#,
                ParseMode::Eval,
            ),
            "e:1:1-44: Cannot use keyword argument `array`: it has unknown keys, `aa` and `zz`."
        );
        assert_eq!(
            eval_err_msg(
                r#"intrinsics.interpolate(["", ""], {value: 1, zz: 2, aa: 3})"#,
                ParseMode::Eval,
            ),
            "e:1:1-58: Argument 2 of `.interpolate()` must be a record of a hole's `value`, `name`, and `keywords`; got a record with the keys `aa` and `zz`."
        );

        // Many keyword arguments build in O(N log N) without quadratic record
        // rebuilds.
        let many_kws: String = (0..1_000)
            .map(|i| format!("k{i}: {i}"))
            .collect::<Vec<_>>()
            .join(", ");
        let (got, _) = eval_debug(&format!("#.m({many_kws}).keywords.size"), ParseMode::Eval);
        assert_eq!(got.as_deref(), Some("1000"));
        let many_opt_kws: String = (0..1_000)
            .map(|i| format!("k{i}: ?{i}"))
            .collect::<Vec<_>>()
            .join(", ");
        let (got, _) = eval_debug(
            &format!("fn f(...: r) => r.size; => f({many_opt_kws})"),
            ParseMode::Eval,
        );
        assert_eq!(got.as_deref(), Some("1000"));

        // `SourceStore.entries` drops dead `Weak` keys when error pins are cleared so repeated
        // erroring REPL entries do not accumulate dead entries.
        let (mut s, _) = new_session();
        for i in 1..=500 {
            let entry = format!("entry{i}");
            let err = s.eval("1 / 0", Some(&entry), ParseMode::Repl).unwrap_err();
            assert!(
                s.format_error(&err, Some("1 / 0"), Some(&entry))
                    .contains("Division by zero.")
            );
        }
        assert!(
            s.source_map_len() <= 1,
            "expected at most the latest pinned error in source map, got {}",
            s.source_map_len()
        );
        s.eval("1 + 1", Some("entry501"), ParseMode::Repl).unwrap();
        assert_eq!(
            s.source_map_len(),
            0,
            "source map must drop dead weak entries once error pin is cleared"
        );

        // An `Error` keeps the text of the entry which made it, which is dropped with the
        // `Error`, though no garbage is collected.
        s.eval(
            "let e = new Error(#a@1 [0])",
            Some("made0"),
            ParseMode::Repl,
        )
        .unwrap();
        for i in 1..=500 {
            s.eval("1", Some(&format!("other{i}")), ParseMode::Repl)
                .unwrap();
        }
        let err = s
            .eval("throw e", Some("thrower"), ParseMode::Repl)
            .unwrap_err();
        assert_eq!(
            s.format_error(&err, Some("throw e"), Some("thrower")),
            "made0:1:9-27: #a@1[0]"
        );
        for i in 1..=500 {
            let (path, text) = (format!("made{i}"), format!("e = new Error(#a@1 [{i}])"));
            s.eval(&text, Some(&path), ParseMode::Repl).unwrap();
        }
        assert!(
            s.source_map_len() <= 64,
            "expected bounded source_map_len after 500 errors, got {}",
            s.source_map_len()
        );

        // Reassigning/replacing functions across thousands of REPL entries keeps live heap counts
        // and retained sources strictly bounded.
        let (mut s2, _) = new_session();
        s2.eval("let f = fn (x) => x", Some("entry0"), ParseMode::Repl)
            .unwrap();
        for i in 1..=3_000 {
            let entry = format!("entry{i}");
            let src = format!("f = fn (x) => x + {i}");
            s2.eval(&src, Some(&entry), ParseMode::Repl).unwrap();
        }
        let (live_funcs, live_cells) = s2.live_heap_counts();
        assert!(
            live_funcs <= 1024,
            "expected bounded live_funcs after 3000 redefinitions, got {live_funcs}"
        );
        assert_eq!(live_cells, 1);
        assert!(
            s2.source_map_len() <= 1024,
            "expected bounded source_map_len after 3000 redefinitions, got {}",
            s2.source_map_len()
        );
        for i in 3_001..=6_000 {
            let entry = format!("entry{i}");
            let src = format!("fn (x) => x + {i}");
            s2.eval(&src, Some(&entry), ParseMode::Repl).unwrap();
        }
        let (live_funcs2, _) = s2.live_heap_counts();
        assert!(
            live_funcs2 <= 1024,
            "expected bounded live_funcs after 3000 anon fns, got {live_funcs2}"
        );
        assert!(
            s2.source_map_len() <= 1024,
            "expected bounded source_map_len after 3000 anon fns, got {}",
            s2.source_map_len()
        );
    });
}

#[test]
fn nonexistent_methods_report_method_missing() {
    assert_eq!(
        eval_err_msg(r#"stdout.print("a")"#, ParseMode::Eval),
        "e:1:1-17: Cannot call `.print()` on `stdout`: it has no such method."
    );
    assert_eq!(
        eval_err_msg("stdout.printValue(1)", ParseMode::Eval),
        "e:1:1-20: Cannot call `.printValue()` on `stdout`: it has no such method."
    );
    assert_eq!(
        eval_err_msg(r#"intrinsics.template("a")"#, ParseMode::Eval),
        "e:1:1-24: Cannot call `.template()` on `intrinsics`: it has no such method."
    );
}

#[test]
fn arity_is_checked_before_unknown_keywords_and_arg_class() {
    assert_eq!(
        eval_err_msg(
            "import { messageOf } from core:errors; => messageOf(k: 1, j: 2)",
            ParseMode::Eval,
        ),
        "e:1:43-63: Function `messageOf` takes 1 argument; got 0."
    );
    assert_eq!(
        eval_err_msg(
            "import { locationOf } from core:errors; => locationOf(k: 1)",
            ParseMode::Eval,
        ),
        "e:1:44-59: Function `locationOf` takes 1 or 2 arguments; got 0."
    );
    assert_eq!(
        eval_err_msg(
            "import { modeOf } from core:tty; => modeOf(1, 2, k: 1)",
            ParseMode::Eval,
        ),
        "e:1:37-54: Function `modeOf` takes 1 argument; got 2."
    );
    assert_eq!(
        eval_err_msg(
            "import { overlayPalette } from core:tty; => overlayPalette(k: 1)",
            ParseMode::Eval,
        ),
        "e:1:45-64: Function `overlayPalette` takes 2 arguments; got 0."
    );
    assert_eq!(
        eval_err_msg(
            "import { resolvePalette } from core:tty; => resolvePalette(k: 1)",
            ParseMode::Eval,
        ),
        "e:1:45-64: Function `resolvePalette` takes 2 arguments; got 0."
    );
    assert_eq!(
        eval_err_msg("block b { (breaker b).break(1, 2, k: 1) }", ParseMode::Eval),
        "e:1:11-39: Method `.break()` takes 0 or 1 arguments; got 2."
    );
    assert_eq!(
        eval_err_msg(r#""abc".locate(1, zz: 2)"#, ParseMode::Eval),
        "e:1:1-22: Method `.locate()` does not take the keyword argument `zz`."
    );
    assert_eq!(
        eval_err_msg(r#""abc".locate(1, from: "bad")"#, ParseMode::Eval),
        "e:1:1-28: Argument 1 of `.locate()` must be a `Char`; got a value of class `Int`."
    );
    assert_eq!(
        eval_err_msg("intrinsics.interpolate(zz: 1, aa: 2)", ParseMode::Eval),
        "e:1:1-36: Method `.interpolate()` does not take the keyword arguments `aa` and `zz`."
    );
    assert_eq!(
        eval_err_msg("intrinsics.interpolate()", ParseMode::Eval),
        "e:1:1-24: Method `.interpolate()` takes at least 1 argument; got 0."
    );
}

#[test]
fn new_expression_and_error_construction() {
    assert_eq!(
        eval_debug("new Error(#a@1(1)).problem", ParseMode::Eval)
            .0
            .as_deref(),
        Some("#a@1(1)")
    );
    assert_eq!(
        eval_debug("new Error(#a@1(1)).cause", ParseMode::Eval).0,
        None
    );
    assert_eq!(
        eval_debug("new Error(#a@1(1), stack: []).stack", ParseMode::Eval)
            .0
            .as_deref(),
        Some("[]")
    );
    assert_eq!(
        eval_debug(
            "const inner = new Error(#b@1(2)); => new Error(#a@1(1), cause: inner).cause.problem",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("#b@1(2)")
    );
    assert_eq!(
        eval_debug(
            "const e = new Error(#a@1(1)); => [e instanceof Error, e instanceof Object, e.class == Error]",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[true,true,true]")
    );
    assert_eq!(
        eval_err_msg("new Int()", ParseMode::Eval),
        "e:1:1-9: Cannot make an instance of class `Int` with `new`."
    );
    assert_eq!(
        eval_err_msg("new Error()", ParseMode::Eval),
        "e:1:1-11: Method `.\"op new\"()` takes 1 argument; got 0."
    );
    assert_eq!(
        eval_err_msg("new Error(1)", ParseMode::Eval),
        "e:1:1-12: Argument 1 of `.\"op new\"()` must be a `Pickle`; got a value of class `Int`."
    );
    assert_eq!(
        eval_err_msg("new Error(#a@1(1), cause: 1)", ParseMode::Eval),
        "e:1:1-28: Keyword argument `cause` must be an `Error`; got a value of class `Int`."
    );
    assert_eq!(
        eval_err_msg("new Error(#a@1(1), bad: 1)", ParseMode::Eval),
        "e:1:1-26: Method `.\"op new\"()` does not take the keyword argument `bad`."
    );
    assert_eq!(
        eval_err_msg("new Error(#a@1(1), cause: 1, z: 1, b: 1)", ParseMode::Eval),
        "e:1:1-40: Method `.\"op new\"()` does not take the keyword arguments `b` and `z`."
    );
    assert_eq!(
        eval_err_msg("new Error(#a@1(1), stack: 1, cause: 1)", ParseMode::Eval),
        "e:1:1-38: Keyword argument `cause` must be an `Error`; got a value of class `Int`."
    );
}

#[test]
fn user_classes_core_methods_operators_helpers_and_closures() {
    assert_eq!(
        eval_debug(
            "class Point { const x; const y; constructor(x, y) {}; public sum() => x + y; public \"get xy\"() => [x, y] }; const p = new Point(3, 4); => [p.sum(), p.xy, p instanceof Point, p instanceof Object, p.class == Point]",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[7,[3,4],true,true,true]")
    );

    // Operators: unary, binary, index, slice, call, compound assignment.
    assert_eq!(
        eval_debug(
            "class V { const n; constructor(n) {}; public \"op +\"(?o) => (o?) ? new V(n + o.val()) : new V(n); public \"op -\"(?o) => (o?) ? new V(n - o.val()) : new V(-n); public \"op *\"(o) => new V(n * o); public \"op !\"() => n == 0; public \"op ~\"() => ~n; public \"op []\"(i) => n + i; public \"op [..]\"(a, b) => [n, a, b]; public \"op [..!]\"(a, b) => [n, a, b]; public \"op ()\"(x, :?k) => n + x + (k ?? 0); public val() => n }; let v = new V(10); v += new V(5); => [(+v).val(), (-v).val(), (v * 2).val(), !v, ~v, v[3], v[1..2], v[1..!2], v(7, k: 3)]",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[15,-15,30,false,-16,18,[15,1,2],[15,1,2],25]")
    );

    // Helpers, outer `let` capture mutation, closures, and nested classes.
    assert_eq!(
        eval_debug(
            "let outer = 0; class C { let n; constructor(n) { outer += n }; fn bump(d) { n += d; return n }; public go() { const f = fn (k) { outer += 1; return bump(k) }; return [f(2), f(3), outer] } }; => new C(10).go()",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[12,15,12]")
    );
    assert_eq!(
        eval_debug(
            "class Outer { const x; constructor(x) {}; public makeInner(y) { class Inner { const z = x + y; public get() => z }; return new Inner() } }; => new Outer(10).makeInner(5).get()",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("15")
    );

    // Mutual recursion between `fn` and `class` in a run.
    assert_eq!(
        eval_debug(
            "fn make(n) => new Node(n); class Node { const n; constructor(n) {}; public next() => (n > 0) ? make(n - 1) : this; public val() => n }; => make(3).next().next().next().val()",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("0")
    );

    // Anonymous class and `ApplyMessage`.
    assert_eq!(
        eval_debug(
            "const K = class { public add(x, :y) => x + y; public \"get v\"() => 42 }; const k = new K(); => [K.name, k.class.name, k(*#.add(3, y: 4)), k(*#.\"get v\"())]",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[@\"(anonymous)\",@\"(anonymous)\",7,42]")
    );
}

#[test]
fn custom_assert_accepts_guards_run_iteratively_in_all_positions() {
    let prelude = "class Pos { public assertAccepts(v) { if (!(v instanceof Int) || (v <= 0)) { throw #my.NotPos@1(v) } } }; const P = new Pos();";
    assert_eq!(
        eval_debug(
            &format!(
                "{prelude} const a :: P = 5; let b :: P = 1; b = 2; fn f(x :: P) :: P => x + 1; class Box {{ const v :: P; let w :: P = 3; constructor(v) {{}}; public set(n :: P) :: P {{ w = n; return v + w }} }}; const bx = new Box(4); => [a, b, f(10), bx.set(6)]"
            ),
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[5,2,11,10]")
    );
    assert_eq!(
        eval_debug(
            &format!(
                "{prelude} fn f(x) :: P => x; => [try {{ const a :: P = -1; => a }} catch (e) {{ => e.problem }}, try {{ => f(-2) }} catch (e) {{ => e.problem }}]"
            ),
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[#my.NotPos@1(-1),#my.NotPos@1(-2)]")
    );
    assert_eq!(
        eval_debug(
            &format!(
                "{prelude} class C {{ let x :: P; constructor(x) {{}}; public set(v) {{ x = v }}; public get() => x }}; const c = new C(1); => try {{ c.set(-3); => c.get() }} catch (e) {{ => [e.problem, c.get()] }}"
            ),
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[#my.NotPos@1(-3),1]")
    );
}

#[test]
fn user_coercion_spreads_callable_hofs_and_readiness() {
    // Custom `op as` in `as`, array/record/call/keyword/template spreads.
    assert_eq!(
        eval_debug(
            "class Seq { const items; constructor(items) {}; public \"op as\"(cls) => ?((cls == Array) ? items : void) }; const s = new Seq([1, 2, 3]); fn sum(a, b, c) => a + b + c; => [[0, ...s, 4], sum(...s)]",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[[0,1,2,3,4],6]")
    );
    assert_eq!(
        eval_debug(
            "class Opts { const r; constructor(r) {}; public \"op as\"(cls) => ?((cls == Record) ? r : void) }; const o = new Opts({ a: 1, b: 2 }); fn f(:a, :b) => a + b; => [{ c: 3, ...o }, f(...: o), `${10, ...: new Opts({ minWidth: 4 })}`]",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[{a:1,b:2,c:3},3,\"10  \"]")
    );
    assert_eq!(
        eval_debug(
            "class BadAs { public \"op as\"(unused cls) => 42 }; => try { => new BadAs() as String } catch (e) { => e.problem.tag }",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("@core.problem.AsWrongResult@1")
    );

    // Callable user objects in collection HOFs and templates.
    assert_eq!(
        eval_debug(
            "class Add { const k; constructor(k) {}; public \"op ()\"(i, v) => v + k + i }; const a = new Add(10); => [[1, 2, 3].map(a), `${[1, 2], array: { map: a, sep: \",\" }}`]",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("[[11,13,15],\"11,13\"]")
    );

    // Readiness: `ObjectNotReady` ends run even inside `try/catch`, while
    // universal `Object` methods, `instanceof`, and same-class `as` succeed.
    assert!(
        eval_err_msg(
            "class A { constructor() { unused const r = try { => this.m() } catch { => 0 } }; public m() => 1 }; new A()",
            ParseMode::Eval,
        )
        .contains("Cannot use an object of class `A` before its construction is complete.")
    );
    assert_eq!(
        eval_debug(
            "class A { constructor() { unused const c = this.class; unused const i = this.iota; unused const ok = (this == this) && (this instanceof A) && ((this as A) :==: this) }; public ok() => true }; => new A().ok()",
            ParseMode::Eval,
        )
        .0
        .as_deref(),
        Some("true")
    );
}

#[test]
fn host_debug_state_rendering_cycles_repl_rollback_and_gc() {
    let (mut s, _) = new_session();

    // Host `debug` renders sorted non-void ivar state, while `dataFormats.debug`
    // omits state.
    let val = s
        .eval(
            "class Point { unused const y = 4; unused let ?z; unused const x = 3 }; => new Point()",
            Some("state.flan"),
            ParseMode::Program,
        )
        .expect("construct Point")
        .expect("result value");
    let seq = val.object_iota().expect("Point has iota").id;
    assert_eq!(
        stringify_runtime_debug(&val, Layout::Compact).unwrap(),
        format!("#Point({seq})")
    );
    assert_eq!(
        s.stringify_debug_with_state(&val, Layout::Compact).unwrap(),
        format!("#Point({seq}) {{x:3,y:4}}")
    );

    // Cyclic user object state renders cleanly with a `#1=` label.
    let loop_val = s
        .eval(
            "class Loop { unused const self = this }; => new Loop()",
            Some("loop.flan"),
            ParseMode::Program,
        )
        .expect("construct Loop")
        .expect("loop value");
    let loop_seq = loop_val.object_iota().expect("Loop has iota").id;
    assert_eq!(
        s.stringify_debug_with_state(&loop_val, Layout::Compact)
            .unwrap(),
        format!("#1=#Loop({loop_seq}) {{self:#1}}")
    );

    // REPL persistence and rollback of mutated instance variables on failed entry.
    let (mut repl, _) = new_session();
    repl.eval(
        "class Counter { let n = 0; public inc() { n += 1; return n }; public val() => n }",
        Some("e1"),
        ParseMode::Repl,
    )
    .expect("define class");
    repl.eval("const c = new Counter()", Some("e2"), ParseMode::Repl)
        .expect("construct counter");
    let v1 = repl
        .eval("c.inc()", Some("e3"), ParseMode::Repl)
        .expect("inc 1")
        .unwrap();
    assert_eq!(stringify_runtime_debug(&v1, Layout::Compact).unwrap(), "1");
    // Normal catchable error keeps prior mutations; `ends_run` error (`ObjectNotReady`)
    // rolls back mutations to pre-existing instance variable cells.
    assert!(
        repl.eval("c.inc(); 1 / 0", Some("e4"), ParseMode::Repl)
            .is_err()
    );
    let v2 = repl
        .eval("c.val()", Some("e5"), ParseMode::Repl)
        .expect("val after catchable error")
        .unwrap();
    assert_eq!(stringify_runtime_debug(&v2, Layout::Compact).unwrap(), "2");
    assert!(
        repl.eval(
            "c.inc(); class Bad { constructor() { this.m() }; public m() => 1 }; new Bad()",
            Some("e6"),
            ParseMode::Repl,
        )
        .is_err()
    );
    let v3 = repl
        .eval("c.val()", Some("e7"), ParseMode::Repl)
        .expect("val after ends_run rollback")
        .unwrap();
    assert_eq!(stringify_runtime_debug(&v3, Layout::Compact).unwrap(), "2");

    // GC collects cyclic user objects in a loop so live count stays bounded.
    let (mut gc_s, _) = new_session();
    let res = gc_s
        .eval(
            "class Node { unused const self = this }; let i = 0; while (i < 1500) { new Node(); i += 1 }; => i",
            Some("gc.flan"),
            ParseMode::Program,
        )
        .expect("gc loop")
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&res, Layout::Compact).unwrap(),
        "1500"
    );
    let (_, live_objs) = gc_s.live_user_counts();
    assert!(
        live_objs < 600,
        "expected cyclic user objects to be collected, still live: {live_objs}"
    );
}

#[test]
fn user_class_inheritance_super_final_and_multi_level_state() {
    // 1. Multi-level inheritance, method override, dynamic `this` dispatch,
    //    `super.<name>(...)`, `super.<getter>`, `super` inside nested closures
    //    and nested classes, and `super` on default `Object` / `op as`.
    let src = r#"
class Base {
  const name
  constructor(name) {}
  public label() => name
  public tag() => [this.label(), name]
  public "get kind"() => @base
  public "op +"(n) => [name, n]
  public "op as"(cls) => ?((cls == String) ? `base:${name}` : void)
}
class Mid extends Base {
  const extra
  constructor(name, extra) {
    super(name)
  }
  public label() => `${super.label()}:${extra}`
  public "get kind"() => [super.kind, @mid]
  public closureSuper() {
    const f = fn () => [super.label(), super.kind]
    return f()
  }
  public nestedSuper() {
    class Inner extends Base {
      public label() => `${super.label()}!`
    }
    return [super.label(), new Inner(@in).label()]
  }
  public "op +"(n) => [...super."op +"(n), extra]
  public "op as"(cls) => ?((cls == String) ? `mid:${super."op as"(String)}` : super."op as"(cls))
}
class Leaf extends Mid {}
const x = new Leaf(@root, 7)
=> [
  x.label(),
  x.tag(),
  x.kind,
  x.closureSuper(),
  x.nestedSuper(),
  x + 9,
  x as String,
  x instanceof Leaf,
  x instanceof Mid,
  x instanceof Base,
  x instanceof Object,
  Leaf.superclass == Mid,
  Mid.superclass == Base,
  Base.superclass == Object
]
"#;
    assert_eq!(
        eval_debug(src, ParseMode::Program).0.as_deref(),
        Some(
            "[\"@root:7\",[\"@root:7\",@root],[@base,@mid],[@root,@base],[@root,\"@in!\"],[@root,9,7],\"mid:base:@root\",true,true,true,true,true,true,true]"
        )
    );

    // 2. Default `op as` on `super` bypasses own class's override and returns `void`.
    let default_as = r#"
class A {
  public "op as"(cls) => ?((cls == Int) ? 42 : super."op as"(cls))
}
const a = new A()
=> [a as Int, (a."op as"(String))?, a."op as"(Object)?]
"#;
    assert_eq!(
        eval_debug(default_as, ParseMode::Program).0.as_deref(),
        Some("[42,false,false]")
    );

    // 3. Explicit `super(...)` span propagation through intermediate pass-through
    //    subclass, transparent simple-constructor skipping in `e.stack`, and
    //    synthesized `super()` attributing to the non-simple constructor span.
    let err = eval_err_msg(
        "class A { unused const n; constructor(n) {} }; class B extends A {}; class C extends B { constructor() { super() } }; => new C()",
        ParseMode::Eval,
    );
    assert_eq!(err, "e:1:106-112: Function takes 1 argument; got 0.");

    // Simple pass-through `B` between `C` (`super(1, k: 2)`) and `A` must not
    // truncate `e.stack` before `new C(1)`.
    assert_eq!(
        eval_debug(
            r#"
class A { unused const x; constructor(x) {} }
class B extends A {}
class C extends B { constructor(x) { super(x, k: 2) } }
=> try { => new C(1) } catch (e) { => e.stack.length }
"#,
            ParseMode::Program,
        )
        .0
        .as_deref(),
        Some("2")
    );

    // Non-simple constructor with synthesized `super()` reports `ctor_span`
    // as frame 0 and `new B(1)` as frame 1 (matching JS `BlockExec`).
    assert_eq!(
        eval_debug(
            r#"
class A { unused const x; constructor(x) {} }
class B extends A {
  unused const y
  constructor(p) { y = p }
}
=> try { => new B(1) } catch (e) { => [e.stack.length, e.stack[0][@span][@start] != e.stack[1][@span][@start]] }
"#,
            ParseMode::Program,
        )
        .0
        .as_deref(),
        Some("[2,true]")
    );

    // 4. `super.class` and `super.m()` before construction completes both end the run.
    for unready_src in [
        "class A { public m() => 1 }; class B extends A { unused const v = super.m() }; new B()",
        "class A {}; class B extends A { unused const v = super.class }; new B()",
        "class A { constructor() { this.m() }; public m() => 1 }; class B extends A {}; new B()",
    ] {
        let (mut s, _) = new_session();
        let err = s
            .eval(unready_src, Some("ready.flan"), ParseMode::Program)
            .unwrap_err();
        assert!(err.ends_run(), "expected ends_run for `{unready_src}`");
        let msg = s.format_error(&err, Some(unready_src), Some("ready.flan"));
        assert!(
            msg.contains("Cannot use an object of class `B` before its construction is complete."),
            "got: {msg}"
        );
    }

    // 5. `final` method inheritance & override rejection (direct and indirect).
    let final_err = eval_err_msg(
        "class A { final public f() => 1 }; class B extends A {}; unused class C extends B { public f() => 2 }",
        ParseMode::Eval,
    );
    assert!(
        final_err.ends_with("Cannot override final method `f` of class `A` in class `C`."),
        "got: {final_err}"
    );

    // 6. Multi-level host `debug` state rendering with repeated private ivars,
    //    including a subclass `const ?x = void` that still qualifies the superclass's `x`.
    let (mut s, _) = new_session();
    let v = s
        .eval(
            r#"
class A { unused const x; constructor(x) {} }
class B extends A { unused const x; unused const y = 3; constructor(a, x) { super(a) } }
=> new B(1, 2)
"#,
            Some("state.flan"),
            ParseMode::Program,
        )
        .expect("construct B")
        .expect("value");
    let seq = v.object_iota().expect("iota").id;
    assert_eq!(
        s.stringify_debug_with_state(&v, Layout::Compact).unwrap(),
        format!("#B({seq}) {{\"A.x\":1,x:2,y:3}}")
    );

    let v_opt = s
        .eval(
            r#"
class A { unused const x = 1 }
class B extends A { unused const ?x = void }
=> new B()
"#,
            Some("state2.flan"),
            ParseMode::Program,
        )
        .expect("construct B opt")
        .expect("value");
    let seq2 = v_opt.object_iota().expect("iota").id;
    assert_eq!(
        s.stringify_debug_with_state(&v_opt, Layout::Compact)
            .unwrap(),
        format!("#B({seq2}) {{\"A.x\":1}}")
    );
}

#[test]
fn missing_operators_on_user_objects_and_classes_match_js_problems() {
    // Binary operators (and compound assignments and `intrinsics."infix ..."`)
    // go through `FabricIntrinsics.#callBinary`, which reports `ClassLacksMethod`
    // ("on a value of class `C`"), whereas direct method/getter/unary/bracket/
    // slice/call forms go through `MethodCaller`, which reports `ObjectLacksMethod`
    // ("on `C`: it has no such method").
    let src = r#"
import { messageOf } from core:errors
class C {}
const o = new C()
=> [
  try { => o + 1 } catch (e) { => messageOf(e) },
  try { => o - 1 } catch (e) { => messageOf(e) },
  try { => o * 1 } catch (e) { => messageOf(e) },
  try { => o / 1 } catch (e) { => messageOf(e) },
  try { => o % 1 } catch (e) { => messageOf(e) },
  try { => o ** 1 } catch (e) { => messageOf(e) },
  try { => o << 1 } catch (e) { => messageOf(e) },
  try { => o >> 1 } catch (e) { => messageOf(e) },
  try { => o & 1 } catch (e) { => messageOf(e) },
  try { => o ^ 1 } catch (e) { => messageOf(e) },
  try { => o | 1 } catch (e) { => messageOf(e) },
  try { let x = o; x += 1 } catch (e) { => messageOf(e) },
  try { => intrinsics."infix +"(o, 1) } catch (e) { => messageOf(e) },
  try { => C + 1 } catch (e) { => messageOf(e) },
  try { => C << 1 } catch (e) { => messageOf(e) },
  try { => o."op +"(1) } catch (e) { => messageOf(e) },
  try { => -o } catch (e) { => messageOf(e) },
  try { => !o } catch (e) { => messageOf(e) },
  try { => ~o } catch (e) { => messageOf(e) },
  try { => +o } catch (e) { => messageOf(e) },
  try { => o[1] } catch (e) { => messageOf(e) },
  try { => o[0..1] } catch (e) { => messageOf(e) },
  try { => o() } catch (e) { => messageOf(e) },
  try { => -C } catch (e) { => messageOf(e) },
  try { => C[1] } catch (e) { => messageOf(e) },
  try { => C() } catch (e) { => messageOf(e) }
]
"#;
    let (res, _) = eval_debug(src, ParseMode::Program);
    let expected = concat!(
        "[",
        r#""Cannot call `.\"op +\"()` on a value of class `C`.","#,
        r#""Cannot call `.\"op -\"()` on a value of class `C`.","#,
        r#""Cannot call `.\"op *\"()` on a value of class `C`.","#,
        r#""Cannot call `.\"op /\"()` on a value of class `C`.","#,
        r#""Cannot call `.\"op %\"()` on a value of class `C`.","#,
        r#""Cannot call `.\"op **\"()` on a value of class `C`.","#,
        r#""Cannot call `.\"op <<\"()` on a value of class `C`.","#,
        r#""Cannot call `.\"op >>\"()` on a value of class `C`.","#,
        r#""Cannot call `.\"op &\"()` on a value of class `C`.","#,
        r#""Cannot call `.\"op ^\"()` on a value of class `C`.","#,
        r#""Cannot call `.\"op |\"()` on a value of class `C`.","#,
        r#""Cannot call `.\"op +\"()` on a value of class `C`.","#,
        r#""Cannot call `.\"op +\"()` on a value of class `C`.","#,
        r#""Cannot call `.\"op +\"()` on a value of class `\"metaclass C\"`.","#,
        r#""Cannot call `.\"op <<\"()` on a value of class `\"metaclass C\"`.","#,
        r#""Cannot call `.\"op +\"()` on `C`: it has no such method.","#,
        r#""Cannot call `.\"op -\"()` on `C`: it has no such method.","#,
        r#""Cannot call `.\"op !\"()` on `C`: it has no such method.","#,
        r#""Cannot call `.\"op ~\"()` on `C`: it has no such method.","#,
        r#""Cannot call `.\"op +\"()` on `C`: it has no such method.","#,
        r#""Cannot index `C`: it has no method `op []`.","#,
        r#""Cannot slice `C`: it has no method `op [..]`.","#,
        r#""Cannot call `C`: it has no method `op ()`.","#,
        r#""Cannot call `.\"op -\"()` on `C`: it has no such method.","#,
        r#""Cannot index `C`: it has no method `op []`.","#,
        r#""Cannot call `C`: it has no method `op ()`.""#,
        "]"
    );
    assert_eq!(res.as_deref(), Some(expected));

    // `intrinsics."infix +"` and `intrinsics."infix as"` dispatch to user-defined
    // `op +` and `op as` methods when present.
    assert_eq!(
        eval_debug(
            r#"
class Box {
  const n
  constructor(n) {}
  public "op +"(x) => n + x
  public "op as"(cls) => ?((cls == Int) ? n : void)
}
const b = new Box(10)
=> [intrinsics."infix +"(b, 5), intrinsics."infix as"(b, Int)]
"#,
            ParseMode::Program,
        )
        .0
        .as_deref(),
        Some("[15,10]")
    );
}

#[test]
fn static_members_inheritance_operators_and_metaclass_surfaces() {
    let src = r#"
import { Class } from core:base
class Base {
  const ?tag
  static const K = 10
  static let count = 0
  static { count += 1 }
  constructor(?tag) {}
  static fn helper(x) => K + x
  static final public id() => this.name
  static public bump(d) { count += d; => count }
  static public "get total"() => count
  static public "op ()"(x, ?y) => helper(y ?? x)
  static public "op +"(x) => K + x
  static public "op as from"(x) => new (this)(x)
  public "get tag"() => tag ?? @none
  public fromInst() => [class.K, class.count, class.helper(2), class.total, class(*#.bump(3))]
}
class Sub extends Base {
  static const K = 20
  static public bump(d) => super.bump(d * 2)
  static public subK() => K
}
const b = new Base()
const s = new Sub()
=> [
  Base.id(), Sub.id(),
  Base.total, Sub.total,
  Base.bump(1), Sub.bump(1),
  Sub.subK(),
  Base(5), Sub(5),
  [1, 2].map(Base),
  Base + 7,
  (99 as Base).tag,
  (99 as Sub).tag,
  (99 as Sub) instanceof Sub,
  b.fromInst(),
  s.fromInst(),
  Base.class.name,
  Sub.class.superclass == Base.class,
  Base.class instanceof Class
]
"#;
    let (res, _) = eval_debug(src, ParseMode::Program);
    assert_eq!(
        res.as_deref(),
        Some(
            "[@Base,@Sub,1,1,2,3,20,15,15,[11,12],17,99,99,true,[10,2,12,2,5],[10,3,12,5,8],@\"metaclass Base\",true,true]"
        )
    );

    // Overriding a `static final` method fails with `MethodNotOverridable`.
    let (mut s, _) = new_session();
    let bad = "class A { static final public m() => 1 }; unused class B extends A { static public m() => 2 }";
    let err = s.eval(bad, Some("p"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        s.format_error(&err, Some(bad), Some("p")),
        "p:1:50-93: Cannot override final static method `m` of class `A` in class `B`."
    );
}

#[test]
fn member_classes_readiness_spans_and_static_frames() {
    // Instance member classes capture per-instance state; static member classes
    // share outer static state and initialize in text order.
    let src = r#"
class Outer {
  const x
  static const S = 100
  constructor(x) {}
  class Inst {
    const y
    constructor(y) {}
    public val() => [x, y, Outer.S]
  }
  static class SInner {
    static const V = S + 1
    static public val() => [V, Outer.S]
  }
  public makeInst(y) => new Inst(y)
  public instClass() => Inst
  static public sval() => SInner.val()
}
const o1 = new Outer(1)
const o2 = new Outer(2)
const i1 = o1.makeInst(10)
const i2 = o2.makeInst(20)
=> [
  i1.val(),
  i2.val(),
  o1.instClass() == o1.instClass(),
  o1.instClass() == o2.instClass(),
  i1 instanceof o1.instClass(),
  i1 instanceof o2.instClass(),
  Outer.sval()
]
"#;
    let (res, _) = eval_debug(src, ParseMode::Program);
    assert_eq!(
        res.as_deref(),
        Some("[[1,10,100],[2,20,100],true,false,true,false,[101,100]]")
    );

    // Unready class `StaticRef` is located at the read (`class.T`), not the call.
    for (prog, expected_loc) in [
        (
            "unused class A { static const T = 1; unused static const S = new A().f(); public f() => class.T }",
            "p:1:89-95",
        ),
        (
            "unused class A { static const T = 1; unused static const S = new A().f(); public f() => class.T + 1 }",
            "p:1:89-95",
        ),
        (
            "unused class A { static const T = 1; unused static const S = new A().f(); public f() { return class.T } }",
            "p:1:95-101",
        ),
        (
            "unused class A { static const T = 1; unused static const S = new A().f(); public f() { const x = class.T; return x } }",
            "p:1:98-104",
        ),
    ] {
        let (mut sess, _) = new_session();
        let err = sess.eval(prog, Some("p"), ParseMode::Eval).unwrap_err();
        assert!(err.ends_run(), "expected ends_run for `{prog}`");
        assert_eq!(
            sess.format_error(&err, Some(prog), Some("p")),
            format!("{expected_loc}: Cannot use class `A` before its initialization is complete.")
        );
    }

    // Static block stack frames use the defining class's span as call site.
    let frame_prog = r#"
import { locationOf } from core:errors
fn fail() { throw #a@1(1) }
class Static {
  static { if (this.name == @Under) { fail() } }
}
fn defineUnder() {
  class Under extends Static { }
  return Under
}
=> try { => defineUnder() } catch (e) { => e.stack.map(fn (-, f) => locationOf(f[@span])) }
"#;
    let (res, _) = eval_debug(frame_prog, ParseMode::Program);
    let rendered = res.expect("stack result");
    assert_eq!(
        rendered,
        r#"["program@52+13","program@121+6","program@155+30","program@215+13"]"#
    );
}

#[test]
fn core_guards_constructors_deep_nesting_and_errors() {
    // All 5 constructors, naming precedence, flattening, unwrapping, user guards.
    let (res, _) = eval_debug(
        r#"
        import { arrayOf, exact, from, oneOf, union } from core:guards
        const e = exact(@ok)
        const u = union(Int, String)
        const o = oneOf(1, 2, 1)
        const a = arrayOf(u)
        fn isEven(n) => (n instanceof Int) && ((n % 2) == 0)
        const p = from(isEven)
        => [
          e.accepts(@ok),
          e.accepts(@no),
          union(Int, Int) == Int,
          union(u, Int) == u,
          o.accepts(2),
          o.accepts(3),
          a.accepts([1, "x"]),
          a.accepts([1, hole]),
          p.name,
          p.accepts(4),
          p.accepts(3)
        ]
        "#,
        ParseMode::Program,
    );
    assert_eq!(
        res.unwrap(),
        r#"[true,false,true,true,true,false,true,false,@isEven,true,false]"#
    );

    // Deeply nested `arrayOf` and `union`.
    let handle = spawn_evaluator(|| {
        let (res, _) = eval_debug(
            r#"
                import { arrayOf, exact, union } from core:guards
                let g = Int
                let val = 7
                let i = 0
                while (i < 400) {
                  g = arrayOf(g)
                  val = [val]
                  i += 1
                }
                let u = exact(0)
                let j = 1
                while (j < 200) {
                  u = union(u, exact(j))
                  j += 1
                }
                => [g.accepts(val), u.accepts(199), u.accepts(200)]
                "#,
            ParseMode::Program,
        );
        assert_eq!(res.unwrap(), "[true,true,false]");
    })
    .unwrap();
    handle.join().unwrap();
}

#[test]
fn system_flan_modules_core_options_core_tty_sys_and_loader_errors() {
    // `core:options` and `core:tty` (Flan part) use fixed system iotas, consume
    // zero vat iotas, strip module frames on errors, and renumber escaping errors.
    let (res, _) = eval_debug(
        r#"
        import { parse } from core:options
        import { defaultPalettes, modeOf, overlayPalette, resolvePalette } from core:tty
        const before = intrinsics.iota().sequence
        const parsed = parse({ options: { v: { long: "verbose", short: "v", repeat: @all } } }, ["-vv", "x"])
        const pal = resolvePalette(overlayPalette(defaultPalettes[@dark], { int: { color: "magenta" } }), @ansi16)
        const after = intrinsics.iota().sequence
        const err = try { => resolvePalette(1, @rgb) } catch (e) { => e }
        const afterErr = intrinsics.iota().sequence
        => [
          parse.iota.sequence,
          modeOf.iota.sequence,
          overlayPalette.iota.sequence,
          resolvePalette.iota.sequence,
          after - before,
          err.iota.sequence - after,
          afterErr - after,
          parsed[@options][@v],
          pal[@int][@color]
        ]
        "#,
        ParseMode::Program,
    );
    assert_eq!(res.unwrap(), r#"[-8,-7,-6,-5,1,1,2,2,"magenta"]"#);

    // User code cannot import `sys:` modules.
    let (mut s, _) = new_session();
    let bad_sys = "import { raise } from sys:moduleErrors; => raise";
    let err = s
        .eval(bad_sys, Some("program"), ParseMode::Eval)
        .unwrap_err();
    assert_eq!(
        s.format_error(&err, Some(bad_sys), Some("program")),
        "program:1:1-38: Cannot import from `sys:moduleErrors`: no such source."
    );

    // Every embedded `core:` and `sys:` module loads cleanly into the session.
    assert!(!crate::system_modules::EMBEDDED_CORE.is_empty());
    assert!(!crate::system_modules::EMBEDDED_SYS.is_empty());
    for (scheme, table) in [
        ("core", crate::system_modules::EMBEDDED_CORE),
        ("sys", crate::system_modules::EMBEDDED_SYS),
    ] {
        for &(name, _) in table {
            let rec = s
                .load_system_module_for_test(scheme, name)
                .unwrap_or_else(|e| panic!("failed to load {scheme}:{name}: {e}"))
                .unwrap_or_else(|| panic!("{scheme}:{name} missing"));
            assert!(matches!(
                rec,
                RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_)
            ));
        }
    }

    // Loader detects cycles, free variables, duplicate built-ins, and missing exports.
    let mut cycle_overrides = HashMap::new();
    cycle_overrides.insert(
        ("sys".to_string(), "cycA".to_string()),
        "import { b } from sys:cycB\nexport const a = b\n".to_string(),
    );
    cycle_overrides.insert(
        ("sys".to_string(), "cycB".to_string()),
        "import { a } from sys:cycA\nexport const b = a\n".to_string(),
    );
    s.set_module_overrides(cycle_overrides);
    let cyc_err = s
        .load_system_module_for_test("sys", "cycA")
        .unwrap_err()
        .format_with_source(None, None);
    assert!(
        cyc_err.contains("cycle of imports"),
        "expected cycle error, got: {cyc_err}"
    );

    let mut free_overrides = HashMap::new();
    free_overrides.insert(
        ("sys".to_string(), "badFree".to_string()),
        "export const x = stdout\n".to_string(),
    );
    s.set_module_overrides(free_overrides);
    let free_err = s
        .load_system_module_for_test("sys", "badFree")
        .unwrap_err()
        .format_with_source(None, None);
    assert!(
        free_err.contains("stdout"),
        "expected free-variable error, got: {free_err}"
    );

    let mut dup_overrides = HashMap::new();
    dup_overrides.insert(
        ("core".to_string(), "tty".to_string()),
        "export fn modeOf(x) => x\n".to_string(),
    );
    s.set_module_overrides(dup_overrides);
    let dup_err = s
        .load_system_module_for_test("core", "tty")
        .unwrap_err()
        .format_with_source(None, None);
    assert!(
        dup_err.contains("already has it built in"),
        "expected built-in collision error, got: {dup_err}"
    );
}

struct ChunkedByteSource {
    chunks: std::collections::VecDeque<Result<Vec<u8>, crate::StreamReadError>>,
    reads: Arc<std::sync::atomic::AtomicUsize>,
    closed: Arc<std::sync::atomic::AtomicBool>,
}

impl crate::ByteSource for ChunkedByteSource {
    fn read(&mut self, buf: &mut [u8]) -> Result<usize, crate::StreamReadError> {
        self.reads.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let Some(front) = self.chunks.front_mut() else {
            return Ok(0);
        };
        match front {
            Err(_) => {
                let err = self.chunks.pop_front().unwrap().unwrap_err();
                Err(err)
            }
            Ok(data) => {
                let take = buf.len().min(data.len());
                buf[..take].copy_from_slice(&data[..take]);
                if take == data.len() {
                    self.chunks.pop_front();
                } else {
                    data.drain(..take);
                }
                Ok(take)
            }
        }
    }

    fn close(&mut self) -> Result<(), crate::CloseError> {
        self.closed.store(true, std::sync::atomic::Ordering::SeqCst);
        Ok(())
    }
}

fn session_with_stdin(
    chunks: Vec<Result<Vec<u8>, crate::StreamReadError>>,
    stdin_closed: bool,
) -> (
    Session,
    Arc<std::sync::atomic::AtomicUsize>,
    Arc<std::sync::atomic::AtomicBool>,
) {
    let reads = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let closed = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let src = ChunkedByteSource {
        chunks: chunks.into_iter().collect(),
        reads: Arc::clone(&reads),
        closed: Arc::clone(&closed),
    };
    let sess = Session::with_grants(crate::HostGrants {
        stdin_source: Box::new(src),
        stdin_is_tty: false,
        stdin_closed,
        file_opener: Arc::new(crate::NoFileOpener),
        stdout_writer: crate::IoStreamWriter::boxed(Box::new(Vec::<u8>::new())),
        stdout_is_tty: false,
        stdout_cols: None,
        stderr_writer: crate::IoStreamWriter::boxed(Box::new(Vec::<u8>::new())),
        stderr_is_tty: false,
        stderr_cols: None,
        terminal: None,
        args: Vec::new(),
        argv: Vec::new(),
        env: std::collections::BTreeMap::new(),
    });
    (sess, reads, closed)
}

#[test]
fn input_stream_and_rewindable_multi_block_limits_and_errors() {
    // Multi-block (> 150 KiB) mark, rewind, release, and huge BigInt count.
    let big = vec![b'a'; 150_000];
    let (mut sess, _, closed) = session_with_stdin(vec![Ok(big)], false);
    let val = sess
        .eval(
            r#"
            import { RewindableInputStream } from core:base
            const r = new RewindableInputStream(stdin)
            const m = r.mark()
            const b1 = r.readBytes(140000)
            m.rewind()
            const b2 = r.readBytes(140000)
            m.release()
            const rest = r.readBytes(1000000000000000000000000000000)
            const eof0 = r.readBytes(0)
            const eof1 = r.readBytes(1) ?? @end
            r.close()
            => [b1.length, b2.length, rest.length, eof0.length, eof1, r.location]
            "#,
            Some("t"),
            ParseMode::Program,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&val, Layout::Compact).unwrap(),
        "[140000,140000,10000,0,@end,{byte:150000,column:150001,line:1}]"
    );
    assert!(closed.load(std::sync::atomic::Ordering::SeqCst));

    // Read error propagates as catchable `IoFailed` and mark limit leaves cursor intact.
    let (mut sess2, _, _) = session_with_stdin(
        vec![
            Ok(b"ab".to_vec()),
            Err(crate::StreamReadError::failed("EIO")),
        ],
        false,
    );
    let val2 = sess2
        .eval(
            r#"
            import { RewindableInputStream } from core:base
            const r = new RewindableInputStream(stdin)
            const m = r.mark(maxBytes: 1)
            const e1 = try { => r.readBytes(2) } catch (e) { => e.problem }
            const locAfterFail = r.location
            const b1 = r.readBytes(1)
            m.release()
            const b2 = r.readByte()
            const e2 = try { => r.readByte() } catch (e) { => e.problem }
            => [e1, locAfterFail, b1, b2, e2]
            "#,
            Some("t"),
            ParseMode::Program,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&val2, Layout::Compact).unwrap(),
        "[#core.problem.MarkLimitExceeded@1{limit:1},{byte:0,column:1,line:1},#0x[61],98,#core.problem.IoFailed@1{code:@EIO,objectName:@stdin,operation:@read}]"
    );
}

#[test]
fn format_readers_slow_chunks_split_crlf_and_utf8_locations() {
    // Slow chunked source: fval1.reader returns `123` on chunk 1 without pulling chunk 2.
    let (mut sess, reads, _) = session_with_stdin(
        vec![
            Ok(b"123 ".to_vec()),
            Ok(b"{\"a\":1}\r".to_vec()),
            Ok(b"\nx\x00y\x00".to_vec()),
        ],
        false,
    );
    let first = sess
        .eval(
            r#"
            import { RewindableInputStream } from core:base
            import { fval1, json, string } from core:dataFormats
            const r = new RewindableInputStream(stdin)
            const f = fval1.reader(r)
            const j = json.reader(r)
            const lt = string.reader(r, split: @newlineTerminated)
            const ns = string.reader(r, split: @nullSeparated)
            => f.read()
            "#,
            Some("e1"),
            ParseMode::Repl,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&first, Layout::Compact).unwrap(),
        "123"
    );
    assert_eq!(
        reads.load(std::sync::atomic::Ordering::SeqCst),
        1,
        "must not pull chunk 2 while returning 123"
    );

    let rest = sess
        .eval(
            r#"[j.read(), lt.read(), ns.read(), ns.read(), ns.read(), ns.read() ?? @end]"#,
            Some("e2"),
            ParseMode::Repl,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&rest, Layout::Compact).unwrap(),
        "[{a:1.0},\"\\r\\n\",\"x\",\"y\",\"\",@end]"
    );

    // Split `\r\n` and split invalid UTF-8 across chunks in string.reader(split: @newlineSeparated).
    let (mut sess2, _, _) = session_with_stdin(
        vec![
            Ok(b"a\r".to_vec()),
            Ok(b"\nb\xc3".to_vec()),
            Ok(b"\x20c".to_vec()),
        ],
        false,
    );
    let res2 = sess2
        .eval(
            r#"
            import { RewindableInputStream } from core:base
            import { string } from core:dataFormats
            import { messageOf } from core:errors
            const r = new RewindableInputStream(stdin)
            const s = string.reader(r)
            const l1 = s.read()
            const err = try { => s.read() } catch (e) { => messageOf(e) }
            => [l1, err]
            "#,
            Some("t"),
            ParseMode::Program,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&res2, Layout::Compact).unwrap(),
        "[\"a\",\"(stdin):2:2: Invalid UTF-8 byte sequence at byte 4.\"]"
    );
}

#[test]
fn file_system_open_read_write_and_repl_ends_run_rollback() {
    #[derive(Default)]
    struct MockFsState {
        files: std::collections::BTreeMap<String, Vec<u8>>,
        closed_writes: Vec<String>,
        closed_reads: Vec<String>,
    }

    struct MockOpener(Arc<std::sync::Mutex<MockFsState>>);

    struct MockRead {
        name: String,
        data: Vec<u8>,
        pos: usize,
        fs: Arc<std::sync::Mutex<MockFsState>>,
    }

    impl crate::ByteSource for MockRead {
        fn read(&mut self, buf: &mut [u8]) -> Result<usize, crate::StreamReadError> {
            let rem = &self.data[self.pos..];
            let take = rem.len().min(buf.len());
            buf[..take].copy_from_slice(&rem[..take]);
            self.pos += take;
            Ok(take)
        }

        fn close(&mut self) -> Result<(), crate::CloseError> {
            self.fs.lock().unwrap().closed_reads.push(self.name.clone());
            Ok(())
        }
    }

    struct MockWrite {
        name: String,
        fs: Arc<std::sync::Mutex<MockFsState>>,
    }

    impl crate::StreamWriter for MockWrite {
        fn write_text(&mut self, bytes: &[u8]) -> Result<(), crate::StreamWriteError> {
            self.fs
                .lock()
                .unwrap()
                .files
                .entry(self.name.clone())
                .or_default()
                .extend_from_slice(bytes);
            Ok(())
        }

        fn flush(&mut self) -> Result<(), crate::StreamWriteError> {
            Ok(())
        }

        fn close(&mut self) -> Result<(), crate::CloseError> {
            self.fs
                .lock()
                .unwrap()
                .closed_writes
                .push(self.name.clone());
            Ok(())
        }
    }

    impl crate::FileOpener for MockOpener {
        fn open_read(
            &self,
            path: &flan_util::FlanString,
        ) -> Result<Box<dyn crate::ByteSource>, crate::FileOpenError> {
            let key = path.to_string_lossy().into_owned();
            let data = self
                .0
                .lock()
                .unwrap()
                .files
                .get(&key)
                .cloned()
                .ok_or_else(|| crate::FileOpenError::new(Some("ENOENT".to_string())))?;
            Ok(Box::new(MockRead {
                name: key,
                data,
                pos: 0,
                fs: Arc::clone(&self.0),
            }))
        }

        fn open_write(
            &self,
            path: &flan_util::FlanString,
            append: bool,
        ) -> Result<Box<dyn crate::StreamWriter>, crate::FileOpenError> {
            let key = path.to_string_lossy().into_owned();
            if !append {
                self.0.lock().unwrap().files.insert(key.clone(), Vec::new());
            } else {
                self.0.lock().unwrap().files.entry(key.clone()).or_default();
            }
            Ok(Box::new(MockWrite {
                name: key,
                fs: Arc::clone(&self.0),
            }))
        }

        fn kind_of(
            &self,
            path: &flan_util::FlanString,
        ) -> Result<Option<crate::FileKind>, crate::FileOpenError> {
            let key = path.to_string_lossy().into_owned();
            let is_there = self.0.lock().unwrap().files.contains_key(&key);
            Ok(is_there.then_some(crate::FileKind::File))
        }

        fn sub_directory(
            &self,
            _path: &flan_util::FlanString,
            _follow_links: bool,
        ) -> Result<Arc<dyn crate::FileOpener>, crate::FileOpenError> {
            Ok(Arc::new(MockOpener(Arc::clone(&self.0))))
        }
    }

    let state = Arc::new(std::sync::Mutex::new(MockFsState::default()));
    let mut sess = Session::with_grants(crate::HostGrants {
        stdin_source: Box::new(crate::EmptyByteSource),
        stdin_is_tty: false,
        stdin_closed: false,
        file_opener: Arc::new(MockOpener(Arc::clone(&state))),
        stdout_writer: crate::IoStreamWriter::boxed(Box::new(Vec::<u8>::new())),
        stdout_is_tty: false,
        stdout_cols: None,
        stderr_writer: crate::IoStreamWriter::boxed(Box::new(Vec::<u8>::new())),
        stderr_is_tty: false,
        stderr_cols: None,
        terminal: None,
        args: Vec::new(),
        argv: Vec::new(),
        env: std::collections::BTreeMap::new(),
    });

    // Entry 1 opens `keep.txt` and leaves it open.
    sess.eval(
        r#"const keep = fileSystem.openWrite("keep.txt"); keep.printStr("a")"#,
        Some("entry1"),
        ParseMode::Repl,
    )
    .unwrap();

    // Entry 2 opens `rolled.txt` and then hits an `ends_run` error (stack overflow).
    let err = sess
        .eval(
            r#"const bad = fileSystem.openWrite("rolled.txt"); bad.printStr("x"); fn f() => f(); f()"#,
            Some("entry2"),
            ParseMode::Repl,
        )
        .unwrap_err();
    assert!(err.ends_run());

    // `rolled.txt` was closed on rollback, while `keep.txt` remains open and usable.
    assert_eq!(state.lock().unwrap().closed_writes, vec!["rolled.txt"]);
    sess.eval(r#"keep.printStr("b")"#, Some("entry3"), ParseMode::Repl)
        .unwrap();

    // `stat()` tells of a file which is there, and gives `void` for one which
    // isn't.
    let kinds = sess
        .eval(
            r#"[fileSystem.stat("keep.txt"), fileSystem.stat("none.txt") ?? @none]"#,
            Some("stat"),
            ParseMode::Repl,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&kinds, Layout::Compact).unwrap(),
        "[{type:@file},@none]"
    );

    // Append mode preserves existing content and `openRead` reads it back.
    let read_back = sess
        .eval(
            r#"
            const ap = fileSystem.openWrite("keep.txt", append: true)
            ap.printStr("c")
            ap.close()
            => fileSystem.openRead("keep.txt").readAll()
            "#,
            Some("entry4"),
            ParseMode::Repl,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&read_back, Layout::Compact).unwrap(),
        "#0x[616263]"
    );

    // A file opened by way of a limited `fileSystem` is closed too.
    sess.eval(
        r#"fileSystem.subDirectory("x").openWrite("limited.txt").printStr("d")"#,
        Some("entry5"),
        ParseMode::Repl,
    )
    .unwrap();

    assert!(sess.finish().is_empty());
    assert!(
        state
            .lock()
            .unwrap()
            .closed_writes
            .contains(&"limited.txt".to_string())
    );
    assert!(
        state
            .lock()
            .unwrap()
            .closed_writes
            .contains(&"keep.txt".to_string())
    );
    assert!(
        state
            .lock()
            .unwrap()
            .closed_reads
            .contains(&"keep.txt".to_string())
    );
}

#[test]
fn file_system_fails_for_a_path_no_file_can_have_without_asking_opener() {
    struct PanickingOpener;

    impl crate::FileOpener for PanickingOpener {
        fn open_read(
            &self,
            path: &flan_util::FlanString,
        ) -> Result<Box<dyn crate::ByteSource>, crate::FileOpenError> {
            panic!("opener should not be asked to read: {:?}", path);
        }

        fn open_write(
            &self,
            path: &flan_util::FlanString,
            _append: bool,
        ) -> Result<Box<dyn crate::StreamWriter>, crate::FileOpenError> {
            panic!("opener should not be asked to write: {:?}", path);
        }

        fn kind_of(
            &self,
            path: &flan_util::FlanString,
        ) -> Result<Option<crate::FileKind>, crate::FileOpenError> {
            panic!("opener should not be asked about: {:?}", path);
        }

        fn sub_directory(
            &self,
            path: &flan_util::FlanString,
            _follow_links: bool,
        ) -> Result<Arc<dyn crate::FileOpener>, crate::FileOpenError> {
            panic!("opener should not be asked for a directory: {:?}", path);
        }
    }

    let mut sess = Session::with_grants(crate::HostGrants {
        stdin_source: Box::new(crate::EmptyByteSource),
        stdin_is_tty: false,
        stdin_closed: false,
        file_opener: Arc::new(PanickingOpener),
        stdout_writer: crate::IoStreamWriter::boxed(Box::new(Vec::<u8>::new())),
        stdout_is_tty: false,
        stdout_cols: None,
        stderr_writer: crate::IoStreamWriter::boxed(Box::new(Vec::<u8>::new())),
        stderr_is_tty: false,
        stderr_cols: None,
        terminal: None,
        args: Vec::new(),
        argv: Vec::new(),
        env: std::collections::BTreeMap::new(),
    });

    for prog in [
        r#"fileSystem.openRead("\u{d83d}")"#,
        r#"fileSystem.openRead("a\u{de00}b")"#,
        r#"fileSystem.openWrite("\u{de00}\u{d83d}")"#,
        r#"fileSystem.openWrite("x/\u{d83d}/y", append: true)"#,
        r#"fileSystem.openWrite("\u{d83d}x", append: 1)"#,
    ] {
        let err = sess.eval(prog, Some("test"), ParseMode::Eval).unwrap_err();
        assert_eq!(
            err.to_string(),
            format!("test@0+{}: Cannot open file: EILSEQ.", prog.len()),
            "program: {prog}"
        );
    }

    let prog = r#"fileSystem.stat("a\u{de00}b")"#;
    let err = sess.eval(prog, Some("test"), ParseMode::Eval).unwrap_err();
    assert_eq!(
        err.to_string(),
        format!("test@0+{}: Cannot get file status: EILSEQ.", prog.len())
    );

    for (prog, message) in [
        (r#"openRead("a\u{0}b")"#, "Cannot open file: EINVAL."),
        (r#"openWrite("\u{0}")"#, "Cannot open file: EINVAL."),
        (
            r#"openWrite("x/\u{0}", append: true)"#,
            "Cannot open file: EINVAL.",
        ),
        (r#"openWrite("\u{0}\u{d83d}")"#, "Cannot open file: EILSEQ."),
        (r#"openRead("")"#, "Cannot open file: ENOENT."),
        (r#"openWrite("")"#, "Cannot open file: ENOENT."),
        (
            r#"openWrite("", append: true)"#,
            "Cannot open file: ENOENT.",
        ),
        (r#"subDirectory("")"#, "Cannot get file status: ENOENT."),
        (r#"stat("a\u{0}b")"#, "Cannot get file status: EINVAL."),
        (
            r#"subDirectory("a\u{0}b")"#,
            "Cannot get file status: EINVAL.",
        ),
    ] {
        for files in ["fileSystem", "fileSystem.readOnly()"] {
            let prog = format!("{files}.{prog}");
            let err = sess.eval(&prog, Some("test"), ParseMode::Eval).unwrap_err();
            assert_eq!(
                err.to_string(),
                format!("test@0+{}: {message}", prog.len()),
                "program: {prog}"
            );
        }
    }

    // There is nothing at an empty path, which isn't a failure of `stat()`.
    for prog in [
        r#"fileSystem.stat("")"#,
        r#"fileSystem.readOnly().stat("")"#,
    ] {
        let result = sess.eval(prog, Some("test"), ParseMode::Eval).unwrap();
        assert!(result.is_none(), "program: {prog}");
    }
}

#[test]
fn deeply_nested_static_classes_fail_orderly_with_stack_overflow() {
    let depth = 600usize;
    let mut src = String::from("unused class Root { ");
    for i in 0..depth {
        src.push_str(&format!("unused static class C{i} {{ "));
    }
    src.push_str("unused class Leaf {}");
    for _ in 0..=depth {
        src.push_str(" }");
    }
    let (mut s, _) = new_session();
    let err = s
        .eval(&src, Some("deep.flan"), ParseMode::Program)
        .expect_err("600 nested static classes overflow call stack cleanly");
    assert!(
        err.format_with_source(Some(&LineLocator::new(&src)), Some(&"deep.flan".into()))
            .contains("The engine failed: the stack overflowed."),
        "expected stack overflow failure, got: {}",
        err.format_with_source(Some(&LineLocator::new(&src)), Some(&"deep.flan".into()))
    );
}

#[test]
fn interrupt_source_stops_infinite_loop_bypasses_try_finally_and_restores_checkpoint() {
    use std::sync::atomic::{AtomicBool, Ordering};

    struct TriggeringSource {
        flag: Arc<AtomicBool>,
    }

    impl crate::ByteSource for TriggeringSource {
        fn read(&mut self, _buf: &mut [u8]) -> Result<usize, crate::StreamReadError> {
            self.flag.store(true, Ordering::SeqCst);
            Ok(0)
        }
    }

    let flag = Arc::new(AtomicBool::new(false));
    let mut sess = Session::with_grants(crate::HostGrants {
        stdin_source: Box::new(TriggeringSource {
            flag: Arc::clone(&flag),
        }),
        stdin_is_tty: false,
        stdin_closed: false,
        file_opener: Arc::new(crate::NoFileOpener),
        stdout_writer: crate::IoStreamWriter::boxed(Box::new(Vec::<u8>::new())),
        stdout_is_tty: false,
        stdout_cols: None,
        stderr_writer: crate::IoStreamWriter::boxed(Box::new(Vec::<u8>::new())),
        stderr_is_tty: false,
        stderr_cols: None,
        terminal: None,
        args: Vec::new(),
        argv: Vec::new(),
        env: std::collections::BTreeMap::new(),
    });
    sess.set_interrupt_source(Some(crate::InterruptSource::Shared(Arc::clone(&flag))));

    sess.eval("let a = 1; let b = 10", Some("entry1"), ParseMode::Repl)
        .unwrap();

    // Trigger the interrupt flag from a background thread while the VM spins
    // in `while (true) {}` inside `try / catch / finally`.
    let flag_for_thread = Arc::clone(&flag);
    let handle = std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(15));
        flag_for_thread.store(true, Ordering::SeqCst);
    });

    let err = sess
        .eval(
            "a = 99; let c = 5; try { while (true) {} } catch { a = 77 } finally { b = 20 }",
            Some("entry2"),
            ParseMode::Repl,
        )
        .expect_err("infinite loop must be interrupted");
    handle.join().unwrap();

    assert!(matches!(err, EvalError::Interrupted));
    assert!(err.ends_run());
    assert_eq!(err.to_string(), "Interrupted.");

    flag.store(false, Ordering::SeqCst);
    let check = sess
        .eval("[a, b]", Some("entry3"), ParseMode::Repl)
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&check, Layout::Compact).unwrap(),
        "[1,10]"
    );

    // `c` was never committed.
    let unbound = sess
        .eval("c", Some("entry4"), ParseMode::Repl)
        .expect_err("interrupted entry declaration must not commit");
    assert!(!unbound.ends_run());
}

#[test]
fn interrupted_stream_read_aborts_rewindable_and_reader_while_keeping_plain_stdin_open() {
    struct ScriptedSource {
        steps: std::collections::VecDeque<Result<Vec<u8>, crate::StreamReadError>>,
    }

    impl crate::ByteSource for ScriptedSource {
        fn read(&mut self, buf: &mut [u8]) -> Result<usize, crate::StreamReadError> {
            match self.steps.pop_front() {
                None => Ok(0),
                Some(Err(e)) => Err(e),
                Some(Ok(bytes)) => {
                    let take = buf.len().min(bytes.len());
                    buf[..take].copy_from_slice(&bytes[..take]);
                    if take < bytes.len() {
                        self.steps.push_front(Ok(bytes[take..].to_vec()));
                    }
                    Ok(take)
                }
            }
        }
    }

    let source = ScriptedSource {
        steps: std::collections::VecDeque::from([
            Ok(b"first\n".to_vec()),
            Err(crate::StreamReadError::Interrupted),
            Ok(b"after\n".to_vec()),
            Err(crate::StreamReadError::Interrupted),
            Ok(b"42\n".to_vec()),
            Err(crate::StreamReadError::Interrupted),
            Ok(b"z".to_vec()),
        ]),
    };

    let mut sess = Session::with_grants(crate::HostGrants {
        stdin_source: Box::new(source),
        stdin_is_tty: false,
        stdin_closed: false,
        file_opener: Arc::new(crate::NoFileOpener),
        stdout_writer: crate::IoStreamWriter::boxed(Box::new(Vec::<u8>::new())),
        stdout_is_tty: false,
        stdout_cols: None,
        stderr_writer: crate::IoStreamWriter::boxed(Box::new(Vec::<u8>::new())),
        stderr_is_tty: false,
        stderr_cols: None,
        terminal: None,
        args: Vec::new(),
        argv: Vec::new(),
        env: std::collections::BTreeMap::new(),
    });

    // 1. Read "first" through string reader over RewindableInputStream(stdin).
    let first = sess
        .eval(
            "const sIn = new base.RewindableInputStream(stdin); const rIn = dataFormats.string.reader(sIn); rIn.read()",
            Some("entry1"),
            ParseMode::Repl,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&first, Layout::Compact).unwrap(),
        "\"first\""
    );

    // 2. Interrupt during `rIn.read()` bypasses `try/catch` and stops `rIn` & `sIn`.
    let err = sess
        .eval(
            "try { rIn.read() } catch { => 0 }",
            Some("entry2"),
            ParseMode::Repl,
        )
        .expect_err("interrupted read must bypass catch");
    assert!(matches!(err, EvalError::Interrupted));

    // 3. Subsequent `rIn.read()` and `sIn.readByte()` both fail with `StreamReadStopped`.
    let r_err = sess
        .eval("rIn.read()", Some("entry3"), ParseMode::Repl)
        .expect_err("aborted reader must fail");
    assert_eq!(
        r_err.format_with_source(
            Some(&LineLocator::new("rIn.read()")),
            Some(&"entry3".into())
        ),
        "entry3:1:1-10: Cannot read from this reader of `stdin`: a read of it was stopped. Make a new one."
    );
    let s_err = sess
        .eval("sIn.readByte()", Some("entry4"), ParseMode::Repl)
        .expect_err("aborted rewindable stream must fail");
    assert_eq!(
        s_err.format_with_source(
            Some(&LineLocator::new("sIn.readByte()")),
            Some(&"entry4".into())
        ),
        "entry4:1:1-14: Cannot read from this rewindable stream of `stdin`: a read of it was stopped. Make a new one."
    );

    // 4. Plain `stdin` stays open for a fresh wrapper and reader.
    let after = sess
        .eval(
            "dataFormats.string.reader(new base.RewindableInputStream(stdin)).read()",
            Some("entry5"),
            ParseMode::Repl,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&after, Layout::Compact).unwrap(),
        "\"after\""
    );

    // 5. Value format reader (`fval1`) interrupted mid-read marks reader & stream stopped.
    sess.eval(
        "const s2 = new base.RewindableInputStream(stdin); const r2 = dataFormats.fval1.reader(s2)",
        Some("entry6"),
        ParseMode::Repl,
    )
    .unwrap();
    assert!(matches!(
        sess.eval("r2.read()", Some("entry7"), ParseMode::Repl),
        Err(EvalError::Interrupted)
    ));
    let r2_err = sess
        .eval("r2.read()", Some("entry8"), ParseMode::Repl)
        .expect_err("aborted fval1 reader must fail");
    assert!(
        r2_err
            .to_string()
            .contains("Cannot read from this reader of `stdin`: a read of it was stopped.")
    );
    let v42 = sess
        .eval(
            "dataFormats.fval1.reader(new base.RewindableInputStream(stdin)).read()",
            Some("entry9"),
            ParseMode::Repl,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&v42, Layout::Compact).unwrap(),
        "42"
    );

    // 6. Direct `stdin.readByte()` interrupted keeps `stdin` open.
    assert!(matches!(
        sess.eval("stdin.readByte()", Some("entry10"), ParseMode::Repl),
        Err(EvalError::Interrupted)
    ));
    let z = sess
        .eval("stdin.readByte()", Some("entry11"), ParseMode::Repl)
        .unwrap()
        .unwrap();
    assert_eq!(stringify_runtime_debug(&z, Layout::Compact).unwrap(), "122");
}

#[test]
fn builtin_stack_frames_rules_and_location_of_error() {
    // Errors in built-in methods, functions, operators, and literals have the
    // built-in frame first; `locationOf(e)` locates at the first non-built-in
    // frame (or `void` for `NotWellFormed` / all-built-in stacks).
    let src = r#"
import { locationOf } from core:errors
import { arrayOf, from } from core:guards
import { modeOf } from core:tty
import { parse } from core:options
import { fval1 } from core:dataFormats

fn summary(f) {
  => try { f() } catch (e) {
    const frames = e.stack.map(fn (-, fr) => [
      fr[@builtIn]?,
      fr[@name] ?? @"(none)",
      fr[@builtIn]? ? fr[@span][@path] : "user"
    ])
    const end = frames.locate([false, @summary, "user"]) ?? frames.length
    => [locationOf(e)?, frames[..!end]]
  }
}

class Bad {
  public "op +"(-) { throw #b@1(1) }
  public "op as"(-) { throw #b@1(2) }
  public accepts(-) { throw #b@1(3) }
  public assertAccepts(-) { throw #b@1(4) }
}
const bad = new Bad()
const gArrBad = arrayOf(bad)
const gFromPred = from(fn pred(-) { throw #b@1(5) })
const gPredGuard = from(fn p(unused y :: Int) => true)
fn inMap(-, x :: gArrBad) => x
fn directBad(x :: bad) => x
fn one(x) => x

=> [
  summary(fn () => [1].with(@a, 1)),
  summary(fn () => modeOf(5)),
  summary(fn () => modeOf()),
  summary(fn () => fval1.parse("[")),
  summary(fn () => 1 + "a"),
  summary(fn () => true + 1),
  summary(fn () => !1),
  summary(fn () => intrinsics.record(@a)),
  summary(fn () => new Int(1)),
  summary(fn () => new (1)()),
  summary(fn () => [1].map(one)),
  summary(fn () => [1].map(modeOf)),
  summary(fn () => [[1]].map(inMap)),
  summary(fn () => directBad(1)),
  summary(fn () => bad + 1),
  summary(fn () => [...bad]),
  summary(fn () { const x :: gFromPred = 1; => x }),
  summary(fn () { const x :: gPredGuard = "a"; => x }),
  summary(fn () => parse({ options: {} }, 5)),
  summary(fn () => parse(5)),
  summary(fn () => (1).hash(@bogus)),
  summary(fn () => (1).hash()),
  summary(fn () => debugger.inspect(1, nope: 1)),
  summary(fn () => debugger.inspect(1, layout: @bogus)),
  summary(fn () => debugger.format.write(1, 2)),
  summary(fn () => terminal.queryBackground(1))
]
"#;
    let out = eval_debug(src, ParseMode::Eval).0.unwrap();
    assert_eq!(
        out,
        concat!(
            "[",
            "[true,[[true,@with,\"core:base\"],[false,@\"(none)\",\"user\"]]],",
            "[true,[[true,@modeOf,\"core:tty\"],[false,@\"(none)\",\"user\"]]],",
            "[true,[[false,@\"(none)\",\"user\"]]],",
            "[false,[[true,@parse,\"core:base\"],[false,@\"(none)\",\"user\"]]],",
            "[true,[[true,@\"infix +\",\"core:base\"],[false,@\"(none)\",\"user\"]]],",
            "[true,[[true,@\"infix +\",\"core:base\"],[false,@\"(none)\",\"user\"]]],",
            "[true,[[false,@\"(none)\",\"user\"]]],",
            "[true,[[false,@\"(none)\",\"user\"]]],",
            "[true,[[true,@\"op new\",\"core:base\"],[false,@\"(none)\",\"user\"]]],",
            "[true,[[false,@\"(none)\",\"user\"]]],",
            "[true,[[true,@map,\"core:base\"],[false,@\"(none)\",\"user\"]]],",
            "[true,[[true,@map,\"core:base\"],[false,@\"(none)\",\"user\"]]],",
            "[true,[[false,@accepts,\"user\"],[true,@assertAccepts,\"core:base\"],[true,@map,\"core:base\"],[false,@\"(none)\",\"user\"]]],",
            "[true,[[false,@assertAccepts,\"user\"],[false,@\"(none)\",\"user\"]]],",
            "[true,[[false,@\"op +\",\"user\"],[true,@\"infix +\",\"core:base\"],[false,@\"(none)\",\"user\"]]],",
            "[true,[[false,@\"op as\",\"user\"],[true,@\"infix as\",\"core:base\"],[false,@\"(none)\",\"user\"]]],",
            "[true,[[false,@pred,\"user\"],[true,@assertAccepts,\"core:base\"],[false,@\"(none)\",\"user\"]]],",
            "[true,[[true,@assertAccepts,\"core:base\"],[false,@\"(none)\",\"user\"]]],",
            "[true,[[true,@parse,\"core:options\"],[false,@\"(none)\",\"user\"]]],",
            "[true,[[false,@\"(none)\",\"user\"]]],",
            "[true,[[true,@hash,\"core:base\"],[false,@\"(none)\",\"user\"]]],",
            "[true,[[false,@\"(none)\",\"user\"]]],",
            "[true,[[false,@\"(none)\",\"user\"]]],",
            "[true,[[true,@inspect,\"core:base\"],[false,@\"(none)\",\"user\"]]],",
            "[true,[[true,@write,\"core:base\"],[false,@\"(none)\",\"user\"]]],",
            "[true,[[false,@\"(none)\",\"user\"]]]",
            "]"
        )
    );

    // `builtIn` validation in `new Error(..., stack: ...)` and braced `throw`.
    assert_eq!(
        eval_err_msg(
            "new Error(#a@1(1), stack: [{ builtIn: false, span: {} }])",
            ParseMode::Eval,
        ),
        "e:1:1-57: Cannot use keyword argument `stack`: the `builtIn` of its element at index 0 must be `true`; got `false`."
    );
    assert_eq!(
        eval_err_msg(
            "new Error(#a@1(1), stack: [{ builtIn: 1, span: {} }])",
            ParseMode::Eval,
        ),
        "e:1:1-53: Cannot use keyword argument `stack`: the `builtIn` of its element at index 0 must be `true`; got a value of class `Int`."
    );
    assert_eq!(
        eval_err_msg(
            "throw { #a@1(1), stack: [{ builtIn: true, span: { path: \"core:base\" } }] }",
            ParseMode::Eval,
        ),
        "#a@1(1)"
    );
    // Uncaught error thrown in system Flan locates at the program's call site.
    assert_eq!(
        eval_err_msg(
            "import { parse } from core:options; fn f() => parse(5, []); => f()",
            ParseMode::Eval,
        ),
        "e:1:47-58: Argument 1 of `parse()` must be an options description: The description must be a `Record`."
    );
    // Synchronous result-guard error in `try` does not double-pop `call_stack`.
    assert_eq!(
        eval_debug(
            "class Bad { public assertAccepts() {} }; const b = new Bad(); fn f() :: b => 1; => try { => f() } catch (e) { => e.stack[0][@name] }",
            ParseMode::Eval,
        )
        .0
        .unwrap(),
        "@f"
    );
}

// Where a batch of a value written as it is made ends depends only on its text, so that
// it is the same in the JS (see `TextBatcher` there, and its test).
#[test]
fn incremental_writes_are_in_batches_of_as_many_characters_as_fit() {
    #[derive(Default)]
    struct Log {
        writes: Vec<String>,
        is_bad: bool,
    }

    struct LogWriter(Arc<std::sync::Mutex<Log>>);

    impl crate::StreamWriter for LogWriter {
        fn write_text(&mut self, bytes: &[u8]) -> Result<(), crate::StreamWriteError> {
            let mut log = self.0.lock().unwrap();
            if log.is_bad {
                return Err(crate::StreamWriteError::failed("EBADF"));
            }
            log.writes.push(String::from_utf8(bytes.to_vec()).unwrap());
            Ok(())
        }
        fn flush(&mut self) -> Result<(), crate::StreamWriteError> {
            Ok(())
        }
    }

    const SIZE: usize = 65_536;

    let log = Arc::new(std::sync::Mutex::new(Log::default()));
    let mut sess = Session::with_grants(crate::HostGrants {
        stdin_source: Box::new(crate::EmptyByteSource),
        stdin_is_tty: false,
        stdin_closed: false,
        file_opener: Arc::new(crate::NoFileOpener),
        stdout_writer: Box::new(LogWriter(Arc::clone(&log))),
        stdout_is_tty: false,
        stdout_cols: None,
        stderr_writer: crate::IoStreamWriter::boxed(Box::new(Vec::<u8>::new())),
        stderr_is_tty: false,
        stderr_cols: None,
        terminal: None,
        args: Vec::new(),
        argv: Vec::new(),
        env: std::collections::BTreeMap::new(),
    });

    for text in [
        "a",
        "\u{e9}",
        "\u{6f22}",
        "\u{1f600}",
        "a\u{e9}\u{6f22}\u{1f600}",
    ] {
        for options in [
            "layout: @compact",
            "layout: @indented",
            "width: 70, palette: { string: { bold: true } }",
        ] {
            let prog = format!(
                "let s = \"{text}\"; while (s.length < 50000) {{ s = `${{s}}${{s}}` }}; \
                 dataFormats.fval1.write(stdout, [s, 1, [s], {{}}], incrementalWrites: true, {options})"
            );
            log.lock().unwrap().writes.clear();
            sess.eval(&prog, Some("t"), ParseMode::Eval).unwrap();

            let writes = std::mem::take(&mut log.lock().unwrap().writes);
            assert!(writes.len() > 1, "{prog}");
            for pair in writes.windows(2) {
                let next = pair[1].chars().next().unwrap();
                assert!(pair[0].len() <= SIZE, "{prog}");
                assert!(pair[0].len() + next.len_utf8() > SIZE, "{prog}");
            }
            let last = writes.last().unwrap();
            assert!(last.len() <= SIZE && last.ends_with('\n'), "{prog}");
        }
    }

    // What comes after a failure is dropped.
    let prog = "let s = \"a\"; while (s.length < 50000) { s = `${s}${s}` }; \
                dataFormats.fval1.write(stdout, [s, s, s], incrementalWrites: true)";
    log.lock().unwrap().is_bad = true;
    sess.eval(prog, Some("t"), ParseMode::Eval).unwrap_err();
    log.lock().unwrap().is_bad = false;
    sess.eval("stdout.printStr(\"x\")", Some("t"), ParseMode::Eval)
        .unwrap();
    assert_eq!(log.lock().unwrap().writes, ["x"]);
}

#[test]
fn debugger_terminal_and_print_str_style_behavior_and_error_order() {
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct MockTerminal {
        present: bool,
        present_calls: Arc<AtomicUsize>,
        query_calls: Arc<AtomicUsize>,
        colors: std::sync::Mutex<std::collections::VecDeque<Option<(u8, u8, u8)>>>,
    }

    impl crate::TerminalFacility for MockTerminal {
        fn is_present(&self) -> bool {
            self.present_calls.fetch_add(1, Ordering::SeqCst);
            self.present
        }

        fn query_background(&self) -> Option<(u8, u8, u8)> {
            self.query_calls.fetch_add(1, Ordering::SeqCst);
            self.colors.lock().unwrap().pop_front().flatten()
        }
    }

    let present_calls = Arc::new(AtomicUsize::new(0));
    let query_calls = Arc::new(AtomicUsize::new(0));
    let term = Arc::new(MockTerminal {
        present: true,
        present_calls: Arc::clone(&present_calls),
        query_calls: Arc::clone(&query_calls),
        colors: std::sync::Mutex::new(std::collections::VecDeque::from([
            Some((0x01, 0x0a, 0xff)),
            None,
        ])),
    });
    let stdout_buf = Arc::new(std::sync::Mutex::new(Vec::<u8>::new()));
    struct SharedBuf(Arc<std::sync::Mutex<Vec<u8>>>);
    impl crate::StreamWriter for SharedBuf {
        fn write_text(&mut self, bytes: &[u8]) -> Result<(), crate::StreamWriteError> {
            self.0.lock().unwrap().extend_from_slice(bytes);
            Ok(())
        }
        fn flush(&mut self) -> Result<(), crate::StreamWriteError> {
            Ok(())
        }
    }

    let mut sess = Session::with_grants(crate::HostGrants {
        stdin_source: Box::new(crate::EmptyByteSource),
        stdin_is_tty: false,
        stdin_closed: false,
        file_opener: Arc::new(crate::NoFileOpener),
        stdout_writer: Box::new(SharedBuf(Arc::clone(&stdout_buf))),
        stdout_is_tty: false,
        stdout_cols: None,
        stderr_writer: crate::IoStreamWriter::boxed(Box::new(Vec::<u8>::new())),
        stderr_is_tty: false,
        stderr_cols: None,
        terminal: Some(term),
        args: Vec::new(),
        argv: Vec::new(),
        env: std::collections::BTreeMap::new(),
    });

    // Terminal presence is cached; each queryBackground() asks anew and formats hex.
    let term_res = sess
        .eval(
            "=> [terminal.isPresent, terminal.isPresent, terminal.queryBackground(), terminal.queryBackground() ?? @none, terminal.iota.sequence, debugger.iota.sequence, debugger.format.iota.sequence, debugger.format.name]",
            Some("t"),
            ParseMode::Program,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&term_res, Layout::Compact).unwrap(),
        "[true,true,\"#010aff\",@none,8,2,3,@debuggerFormat]"
    );
    assert_eq!(present_calls.load(Ordering::SeqCst), 1);
    assert_eq!(query_calls.load(Ordering::SeqCst), 2);

    // Absent terminal never calls query_background().
    let absent_present = Arc::new(AtomicUsize::new(0));
    let absent_query = Arc::new(AtomicUsize::new(0));
    let mut absent_sess = Session::with_grants(crate::HostGrants {
        stdin_source: Box::new(crate::EmptyByteSource),
        stdin_is_tty: false,
        stdin_closed: false,
        file_opener: Arc::new(crate::NoFileOpener),
        stdout_writer: crate::IoStreamWriter::boxed(Box::new(Vec::<u8>::new())),
        stdout_is_tty: false,
        stdout_cols: None,
        stderr_writer: crate::IoStreamWriter::boxed(Box::new(Vec::<u8>::new())),
        stderr_is_tty: false,
        stderr_cols: None,
        terminal: Some(Arc::new(MockTerminal {
            present: false,
            present_calls: Arc::clone(&absent_present),
            query_calls: Arc::clone(&absent_query),
            colors: std::sync::Mutex::new(std::collections::VecDeque::from([Some((1, 2, 3))])),
        })),
        args: Vec::new(),
        argv: Vec::new(),
        env: std::collections::BTreeMap::new(),
    });
    let absent_res = absent_sess
        .eval(
            "=> [terminal.queryBackground() ?? @none, terminal.isPresent]",
            Some("t"),
            ParseMode::Program,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&absent_res, Layout::Compact).unwrap(),
        "[@none,false]"
    );
    assert_eq!(absent_present.load(Ordering::SeqCst), 1);
    assert_eq!(absent_query.load(Ordering::SeqCst), 0);

    // Debugger shows user-defined object state while dataFormats.debug omits it.
    let dbg_res = sess
        .eval(
            r#"
            import { debug } from core:dataFormats
            class Box {
              unused const v
              constructor(v) {}
            }
            const b = new Box(42)
            const s = debugger.inspect(b, layout: @compact)
            debugger.inspectTo(b, stdout, layout: @compact)
            debugger.format.write(stdout, b, layout: @compact, incrementalWrites: true)
            debug.write(stdout, b, layout: @compact)
            => [s, b.iota.sequence]
            "#,
            Some("t"),
            ParseMode::Program,
        )
        .unwrap()
        .unwrap();
    let dbg_str = stringify_runtime_debug(&dbg_res, Layout::Compact).unwrap();
    assert!(dbg_str.contains("#Box(") && dbg_str.contains("{v:42}"));
    let out_str = String::from_utf8(stdout_buf.lock().unwrap().clone()).unwrap();
    let lines: Vec<&str> = out_str.lines().collect();
    assert_eq!(lines.len(), 3);
    assert_eq!(lines[0], lines[1]);
    assert!(lines[0].contains("{v:42}"));
    assert!(!lines[2].contains("{v:42}"));

    // printStr(style:) handles RuntimeRecord errors and closed-stream precedence.
    let style_err = sess
        .eval(
            r#"
            import { messageOf } from core:errors
            const r1 = try { stdout.printStr("x", style: { florp: stdout }); => @ok } catch (e) { => messageOf(e) }
            const r2 = try { stdout.printStr("x", style: { color: stdout }); => @ok } catch (e) { => messageOf(e) }
            const r3 = try { stdout.printStr("x", style: { bold: stdout }); => @ok } catch (e) { => messageOf(e) }
            stdout.close()
            const r4 = try { stdout.printStr("x", style: { florp: 1 }); => @ok } catch (e) { => messageOf(e) }
            const r5 = try { debugger.inspectTo(1, stdout, width: 10); => @ok } catch (e) { => messageOf(e) }
            const r6 = try { debugger.format.write(stdout, 1, layout: @compact, indent: 4); => @ok } catch (e) { => messageOf(e) }
            => [r1, r2, r3, r4, r5, r6]
            "#,
            Some("t"),
            ParseMode::Program,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&style_err, Layout::Compact).unwrap(),
        concat!(
            "[",
            "\"Print option `style` must be a style record: `style` has unrecognized option `florp`.\",",
            "\"Print option `style` must be a style record: Invalid color: must be one color, as a string; got a value of class `OutputStream`.\",",
            "\"Print option `style` must be a style record: `bold` must be a `Boolean` or a `Null`.\",",
            "\"Cannot write to `stdout`: it is closed.\",",
            "\"Cannot write to `stdout`: it is closed.\",",
            "\"Cannot use the keyword argument `indent` with `layout: @compact`.\"",
            "]"
        )
    );

    // Cyclic object and class state in `debugger` raises an uncatchable
    // `EngineFailure` (`ends_run`), while shared non-cyclic objects succeed.
    let (mut cyc_sess, _) = new_session();
    let obj_cycle_err = cyc_sess
        .eval(
            r#"
            class H { let held = null; public set(h) { held = h; => [held].length } }
            const h = new H()
            unused const n = h.set(h)
            => debugger.inspect(h, layout: @compact)
            "#,
            Some("obj-cycle.flan"),
            ParseMode::Program,
        )
        .unwrap()
        .unwrap();
    let obj_cycle_str = stringify_runtime_debug(&obj_cycle_err, Layout::Compact).unwrap();
    assert!(
        obj_cycle_str.starts_with("\"#1=#H(") && obj_cycle_str.ends_with(") {held:#1}\""),
        "expected labeled cyclic object, got: {obj_cycle_str}"
    );

    let cls_cycle_val = cyc_sess
        .eval(
            r#"
            class C { static let self = null; static public set(c) { self = c; => [self].length } }
            unused const n = C.set(C)
            => debugger.inspect(C, layout: @compact)
            "#,
            Some("cls-cycle.flan"),
            ParseMode::Program,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&cls_cycle_val, Layout::Compact).unwrap(),
        "\"#1=#Class(C) {self:#1}\""
    );

    let dag_val = cyc_sess
        .eval(
            r#"
            class Leaf { unused const v; constructor(v) {} }
            class Pair { unused const a; unused const b; constructor(a, b) {} }
            const leaf = new Leaf(9)
            const pair = new Pair(leaf, leaf)
            => debugger.inspect([pair, leaf, { x: pair }], layout: @compact)
            "#,
            Some("dag.flan"),
            ParseMode::Program,
        )
        .unwrap()
        .unwrap();
    let dag_str = stringify_runtime_debug(&dag_val, Layout::Compact).unwrap();
    assert!(
        dag_str.matches("{v:9}").count() == 1
            && dag_str.contains("#1=#Pair(")
            && dag_str.contains("#2=#Leaf(")
            && dag_str.contains(",b:#2},#2,{x:#1}]"),
        "expected labeled DAG with leaf state written once, got: {dag_str}"
    );
}

#[test]
fn result_guard_and_frame_exit_errors_unwind_cleanly_across_catch_and_finally() {
    let (mut s, _) = new_session();

    // Exact reproducer: non-guard result guard caught across call frames must
    // not double-pop `call_stack`, and works across `catch`, `finally`, `return`,
    // `return_breaker`, `void` results, throwing guards, and nested depths.
    let val = s
        .eval(
            r#"
            const FnG = fn (x) => x
            const IntG = 42
            class NoAssert {}
            const ObjG = new NoAssert()
            class ThrowG { public assertAccepts(v) { throw #test.GuardBoom@1(v) } }
            const BoomG = new ThrowG()

            let log = []
            fn runDepth(depth, f) {
              => try {
                => if (depth <= 0) {
                  => f()
                } else {
                  => runDepth(depth - 1, f)
                }
              } finally {
                log = [...log, depth]
              }
            }
            fn show(depth, f) {
              log = []
              => try {
                => [@ok, runDepth(depth, f), log]
              } catch (e) {
                => [@err, e.problem, e.stack.length, log]
              }
            }

            fn retVoid(?x) :: Int => ?x
            fn retVoidNoGuard(?x) => ?x
            fn retByReturn(x) :: FnG { return x }
            fn retByBreaker(x) :: FnG {
              if (false) { return x }
              const b = #ident("break return")
              b.break(x)
              => x
            }
            fn retWithFinally(x) :: FnG {
              try { return x } finally { log = [...log, @calleeFin] }
            }

            => [
              show(0, fn () => (fn (x) :: FnG => x)(2)),
              show(2, fn () => (fn (x) :: IntG => x)(2)),
              show(2, fn () => (fn (x) :: ObjG => x)(2)),
              show(2, fn () => (fn (x) :: BoomG => x)(9)),
              show(2, fn () => (fn (x) :: Int => x)("bad")),
              show(2, fn () => retVoid()),
              show(2, fn () => retVoidNoGuard()),
              show(1, fn () => retByReturn(2)),
              show(1, fn () => retByBreaker(2)),
              show(1, fn () => retWithFinally(2))
            ]
            "#,
            Some("result-guard-unwind.flan"),
            ParseMode::Program,
        )
        .expect("all caught result-guard unwind cases succeed")
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&val, Layout::Compact).unwrap(),
        concat!(
            "[",
            "[@err,#core.problem.ObjectLacksMethod@1{form:@method,name:@assertAccepts},5,[0]],",
            "[@err,#core.problem.ClassLacksMethod@1{className:@Int,name:@assertAccepts},7,[0,1,2]],",
            "[@err,#core.problem.ObjectLacksMethod@1{form:@method,name:@assertAccepts,objectName:@NoAssert},7,[0,1,2]],",
            "[@err,#test.GuardBoom@1(9),8,[0,1,2]],",
            "[@err,#core.problem.NotAccepted@1{className:@String,guardName:@Int},7,[0,1,2]],",
            "[@err,#core.problem.VoidResult@1{},7,[0,1,2]],",
            "[@err,#core.problem.VoidUsed@1{use:\"the result of this function\"},6,[0,1,2]],",
            "[@err,#core.problem.ObjectLacksMethod@1{form:@method,name:@assertAccepts},6,[0,1]],",
            "[@err,#core.problem.ObjectLacksMethod@1{form:@method,name:@assertAccepts},6,[0,1]],",
            "[@err,#core.problem.ObjectLacksMethod@1{form:@method,name:@assertAccepts},6,[@calleeFin,0,1]]",
            "]"
        )
    );

    // Stack overflow inside a result guard ends the run without catching or
    // running `finally`, and without panicking.
    let ovf_err = s
        .eval(
            r#"
            class InfG { public assertAccepts(v) => this.assertAccepts(v) }
            const G = new InfG()
            fn f(x) :: G => x
            => try {
              => try {
                => f(1)
              } finally {
                throw #test.ShouldNotRun@1 {}
              }
            } catch (unused e) {
              => @caught
            }
            "#,
            Some("result-guard-overflow.flan"),
            ParseMode::Program,
        )
        .unwrap_err();
    let EvalError::Runtime(re) = ovf_err else {
        panic!("expected Runtime EngineFailure, got {ovf_err:?}");
    };
    assert!(re.ends_run(), "stack overflow must end the run: {re:?}");
    assert!(
        re.span().is_none(),
        "stack overflow must be unlocated: {re:?}"
    );
    assert_eq!(
        re.problem().tag().as_ascii(),
        Some("core.problem.EngineFailure@1")
    );
}

#[test]
fn spanless_ast_error_locations_and_pathless_stacks() {
    let run_err = |ast: &str| -> String {
        let (mut sess, _) = new_session();
        let err = sess
            .eval(ast, Some("program"), ParseMode::Eval)
            .expect_err("expected runtime/check error");
        sess.format_error(&err, None, Some("program"))
    };
    let run_ok = |ast: &str| -> String {
        let (mut sess, _) = new_session();
        let val = sess
            .eval(ast, Some("program"), ParseMode::Eval)
            .expect("expected success")
            .expect("expected value");
        stringify_runtime_debug(&val, Layout::Compact).unwrap()
    };

    // B1: Error in spanless call locates at enclosing Function.
    assert_eq!(
        run_err(
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "nowhere", start: 0, length: 90 }, body: #core.flan.ast.Block@1 { funcs: [ #core.flan.ast.Function@1 { span: { start: 7, length: 20 }, name: @f, args: [], expr: #core.flan.ast.Call@1 { target: #core.flan.ast.Literal@1 { value: [1] }, message: #core.flan.ast.Message@1 { name: @"op []", args: [ #core.flan.ast.Literal@1 { value: @x } ] } } } ], statements: [], result: #core.flan.ast.Call@1 { target: #core.flan.ast.VarRef@1 { name: @f }, message: #core.flan.ast.Message@1 { name: @"op ()", args: [] } } } }"#
        ),
        "nowhere@7+20: Index must be an `Int`; got a value of class `Symbol`."
    );

    // B2: Error in spanless call locates at Program when nothing nearer has a span.
    assert_eq!(
        run_err(
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "nowhere", start: 0, length: 90 }, body: #core.flan.ast.Call@1 { target: #core.flan.ast.Literal@1 { value: [1] }, message: #core.flan.ast.Message@1 { name: @"op []", args: [ #core.flan.ast.Literal@1 { value: @x } ] } } }"#
        ),
        "nowhere@0+90: Index must be an `Int`; got a value of class `Symbol`."
    );

    // B3: Caught error locates first non-built-in frame at enclosing Try; handler
    // and finally also inherit Try's span.
    assert_eq!(
        run_ok(
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "nowhere", start: 0, length: 90 }, body: #core.flan.ast.Try@1 { span: { start: 7, length: 20 }, body: #core.flan.ast.Call@1 { target: #core.flan.ast.Literal@1 { value: [1] }, message: #core.flan.ast.Message@1 { name: @"op []", args: [ #core.flan.ast.Literal@1 { value: @x } ] } }, catchArg: #core.flan.ast.Arg@1 { kind: @required, name: @e }, handler: #core.flan.ast.Call@1 { target: #core.flan.ast.VarRef@1 { name: @e }, message: #core.flan.ast.Message@1 { name: @"get stack", args: [] } } } }"#
        ),
        r#"[{builtIn:true,name:@"op []",span:{path:"core:base"}},{span:{length:20,path:"nowhere",start:7}}]"#
    );
    assert_eq!(
        run_err(
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, body: #core.flan.ast.Try@1 { span: { start: 7, length: 20 }, body: #core.flan.ast.Call@1 { target: #core.flan.ast.Literal@1 { value: [1] }, message: #core.flan.ast.Message@1 { name: @"op []", args: [ #core.flan.ast.Literal@1 { value: @x } ] } }, catchArg: #core.flan.ast.Arg@1 { kind: @required, name: @e, unused: true }, handler: #core.flan.ast.Call@1 { target: #core.flan.ast.Literal@1 { value: [1] }, message: #core.flan.ast.Message@1 { name: @"op []", args: [ #core.flan.ast.Literal@1 { value: @y } ] } } } }"#
        ),
        "p@7+20: Index must be an `Int`; got a value of class `Symbol`."
    );
    assert_eq!(
        run_err(
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, body: #core.flan.ast.Try@1 { span: { start: 7, length: 20 }, body: #core.flan.ast.Literal@1 { value: 1 }, finally: #core.flan.ast.Call@1 { target: #core.flan.ast.Literal@1 { value: [1] }, message: #core.flan.ast.Message@1 { name: @"op []", args: [ #core.flan.ast.Literal@1 { value: @y } ] } } } }"#
        ),
        "p@7+20: Index must be an `Int`; got a value of class `Symbol`."
    );

    // B4: Spanless Function locates at its defining enclosing Block, not the Call.
    assert_eq!(
        run_err(
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, body: #core.flan.ast.Block@1 { statements: [], result: #core.flan.ast.Call@1 { span: { start: 30, length: 40 }, target: #core.flan.ast.Block@1 { span: { start: 7, length: 20 }, statements: [], result: #core.flan.ast.Function@1 { args: [], expr: #core.flan.ast.Call@1 { target: #core.flan.ast.Literal@1 { value: [1] }, message: #core.flan.ast.Message@1 { name: @"op []", args: [#core.flan.ast.Literal@1 { value: @x }] } } } }, message: #core.flan.ast.Message@1 { name: @"op ()", args: [] } } } }"#
        ),
        "p@7+20: Index must be an `Int`; got a value of class `Symbol`."
    );

    // B5: Message, VoidWrangler (including last operand), IsVoid, and IsPresent
    // each locate spanless errors inside them.
    assert_eq!(
        run_err(
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, body: #core.flan.ast.Message@1 { span: { start: 7, length: 20 }, name: @m, args: [#core.flan.ast.Call@1 { target: #core.flan.ast.Literal@1 { value: [1] }, message: #core.flan.ast.Message@1 { name: @"op []", args: [#core.flan.ast.Literal@1 { value: @x }] } }] } }"#
        ),
        "p@7+20: Index must be an `Int`; got a value of class `Symbol`."
    );
    assert_eq!(
        run_err(
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, body: #core.flan.ast.VoidWrangler@1 { span: { start: 7, length: 20 }, operands: [#core.flan.ast.Block@1 { statements: [] }, #core.flan.ast.Call@1 { target: #core.flan.ast.Literal@1 { value: [1] }, message: #core.flan.ast.Message@1 { name: @"op []", args: [#core.flan.ast.Literal@1 { value: @x }] } }] } }"#
        ),
        "p@7+20: Index must be an `Int`; got a value of class `Symbol`."
    );
    assert_eq!(
        run_err(
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, body: #core.flan.ast.IsVoid@1 { span: { start: 7, length: 20 }, expr: #core.flan.ast.Call@1 { target: #core.flan.ast.Literal@1 { value: [1] }, message: #core.flan.ast.Message@1 { name: @"op []", args: [#core.flan.ast.Literal@1 { value: @x }] } } } }"#
        ),
        "p@7+20: Index must be an `Int`; got a value of class `Symbol`."
    );
    assert_eq!(
        run_err(
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, body: #core.flan.ast.Call@1 { span: { start: 3, length: 30 }, target: #core.flan.ast.IsVoid@1 { span: { start: 7, length: 20 }, expr: #core.flan.ast.Call@1 { target: #core.flan.ast.Literal@1 { value: [1] }, message: #core.flan.ast.Message@1 { name: @"op []", args: [#core.flan.ast.Literal@1 { value: @x }] } } }, message: #core.flan.ast.Message@1 { name: @"op !", args: [] } } }"#
        ),
        "p@7+20: Index must be an `Int`; got a value of class `Symbol`."
    );

    // A (spanless StaticRef): falls back to enclosing Function, not caller Call.
    assert_eq!(
        run_err(
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, imports: [#core.flan.ast.Import@1 { source: "core:base", bindings: [{ key: @Object, name: @Object }] }], body: #core.flan.ast.Block@1 { funcs: [#core.flan.ast.Class@1 { name: @A, unused: true, superclass: #core.flan.ast.VarRef@1 { name: @Object }, staticVars: [#core.flan.ast.ClassVar@1 { name: @T }, #core.flan.ast.ClassVar@1 { name: @S, unused: true }], staticConstructor: #core.flan.ast.Function@1 { args: [], expr: #core.flan.ast.Block@1 { statements: [#core.flan.ast.VarSet@1 { name: @T, expr: #core.flan.ast.Literal@1 { value: 1 } }, #core.flan.ast.VarSet@1 { name: @S, expr: #core.flan.ast.Call@1 { span: { start: 40, length: 10 }, target: #core.flan.ast.Call@1 { target: #core.flan.ast.VarRef@1 { name: @A }, message: #core.flan.ast.Message@1 { name: @"op new", args: [] } }, message: #core.flan.ast.Message@1 { name: @f, args: [] } } }] } }, instanceConstructor: #core.flan.ast.Function@1 { args: [], expr: #core.flan.ast.Block@1 { statements: [#core.flan.ast.SuperConstruct@1 { args: #core.flan.ast.Literal@1 { value: [] } }] } }, instanceMethods: [#core.flan.ast.Function@1 { span: { start: 60, length: 15 }, name: @f, args: [], expr: #core.flan.ast.StaticRef@1 { target: #core.flan.ast.VarRef@1 { name: @A }, name: @T } }] }], statements: [] } }"#
        ),
        "p@60+15: Cannot use class `A` before its initialization is complete."
    );

    // C1 & C2: Result guard with no span uses `expr` (not caller's Block).
    assert_eq!(
        run_ok(
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, imports: [#core.flan.ast.Import@1 { source: "core:base", bindings: [{ key: @String, name: @String }] }], body: #core.flan.ast.Block@1 { funcs: [#core.flan.ast.Function@1 { name: @f, args: [], resultGuard: #core.flan.ast.VarRef@1 { name: @String }, expr: #core.flan.ast.Literal@1 { span: { start: 20, length: 1 }, value: 5 } }], statements: [], result: #core.flan.ast.Try@1 { body: #core.flan.ast.Block@1 { span: { start: 30, length: 12 }, statements: [], result: #core.flan.ast.Call@1 { span: { start: 35, length: 3 }, target: #core.flan.ast.VarRef@1 { name: @f }, message: #core.flan.ast.Message@1 { name: @"op ()", args: [] } } }, catchArg: #core.flan.ast.Arg@1 { kind: @required, name: @e }, handler: #core.flan.ast.Call@1 { target: #core.flan.ast.VarRef@1 { name: @e }, message: #core.flan.ast.Message@1 { name: @"get stack", args: [] } } } } }"#
        ),
        r#"[{name:@f,span:{length:1,path:"p",start:20}},{span:{length:3,path:"p",start:35}}]"#
    );
    assert_eq!(
        run_err(
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, imports: [#core.flan.ast.Import@1 { source: "core:base", bindings: [{ key: @Int, name: @Int }] }], body: #core.flan.ast.Block@1 { funcs: [#core.flan.ast.Function@1 { name: @f, args: [], resultGuard: #core.flan.ast.VarRef@1 { name: @Int }, expr: #core.flan.ast.Literal@1 { span: { start: 20, length: 3 }, value: "x" } }], statements: [], result: #core.flan.ast.Call@1 { target: #core.flan.ast.VarRef@1 { name: @f }, message: #core.flan.ast.Message@1 { name: @"op ()", args: [] } } } }"#
        ),
        "p@20+3: The value must be accepted by `Int`; got a value of class `String`."
    );

    // C3: Wrong argument count to `new` through pass-through default
    // constructors locates at the Block around `new`, not the Class definition.
    assert_eq!(
        run_err(
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, imports: [#core.flan.ast.Import@1 { source: "core:base", bindings: [{ key: @Object, name: @Object }] }], body: #core.flan.ast.Block@1 { funcs: [ #core.flan.ast.Class@1 { span: { start: 50, length: 30 }, instanceConstructor: #core.flan.ast.Function@1 { args: [ #core.flan.ast.Arg@1 { kind: @rest, name: @"new args" }, #core.flan.ast.Arg@1 { kind: @keywordRest, name: @"new keywords" } ], expr: #core.flan.ast.Block@1 { statements: [ #core.flan.ast.SuperConstruct@1 { args: #core.flan.ast.VarRef@1 { name: @"new args" }, keywords: #core.flan.ast.VarRef@1 { name: @"new keywords" } } ] }}, name: @A, staticConstructor: #core.flan.ast.Function@1 { args: [], expr: #core.flan.ast.Block@1 { statements: [] }}, superclass: #core.flan.ast.VarRef@1 { name: @Object } } ], result: #core.flan.ast.Block@1 { span: { start: 7, length: 20 }, statements: [], result: #core.flan.ast.Call@1 { message: #core.flan.ast.Message@1 { args: [ #core.flan.ast.Literal@1 { value: 1 } ], name: @"op new" }, target: #core.flan.ast.VarRef@1 { name: @A } } }, statements: [] }}"#
        ),
        "p@7+20: Method `.\"op new\"()` takes 0 arguments; got 1."
    );

    // C4: NotExtendable with spanless superclass locates at Class.
    assert_eq!(
        run_err(
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, imports: [#core.flan.ast.Import@1 { source: "core:base", bindings: [{ key: @StreamMark, name: @StreamMark }] }], body: #core.flan.ast.Block@1 { funcs: [#core.flan.ast.Class@1 { span: { start: 7, length: 20 }, name: @C, unused: true, superclass: #core.flan.ast.VarRef@1 { name: @StreamMark }, staticConstructor: #core.flan.ast.Function@1 { args: [], expr: #core.flan.ast.Block@1 { statements: [] } }, instanceConstructor: #core.flan.ast.Function@1 { args: [], expr: #core.flan.ast.Block@1 { statements: [#core.flan.ast.SuperConstruct@1 { args: #core.flan.ast.Literal@1 { value: [] } }] } } }], statements: [] } }"#
        ),
        "p@7+20: Cannot extend class `StreamMark`: it is final."
    );

    // C5: Guarded static variable initializer locates at staticConstructor.
    assert_eq!(
        run_err(
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, imports: [#core.flan.ast.Import@1 { source: "core:base", bindings: [{ key: @Int, name: @Int }, { key: @Object, name: @Object }] }], body: #core.flan.ast.Block@1 { funcs: [#core.flan.ast.Class@1 { span: { start: 7, length: 60 }, name: @C, unused: true, superclass: #core.flan.ast.VarRef@1 { name: @Object }, staticVars: [#core.flan.ast.ClassVar@1 { name: @x, guard: #core.flan.ast.VarRef@1 { name: @Int }, unused: true }], staticConstructor: #core.flan.ast.Function@1 { span: { start: 20, length: 9 }, args: [], expr: #core.flan.ast.Block@1 { statements: [#core.flan.ast.VarSet@1 { name: @x, expr: #core.flan.ast.Literal@1 { value: "no" } }] } }, instanceConstructor: #core.flan.ast.Function@1 { args: [], expr: #core.flan.ast.Block@1 { statements: [#core.flan.ast.SuperConstruct@1 { args: #core.flan.ast.Literal@1 { value: [] } }] } } }], statements: [] } }"#
        ),
        "p@20+9: The value must be accepted by `Int`; got a value of class `String`."
    );

    // C6: Span on unwrapped `"break return"` Block locates the spanless test inside it.
    assert_eq!(
        run_err(
            r#"fval1: #core.flan.ast.Program@1 { body: #core.flan.ast.Block@1 { funcs: [ #core.flan.ast.Function@1 { args: [], expr: #core.flan.ast.Block@1 { breakerName: @"break return", span: { path: "p", start: 7, length: 20 }, resultOpt: true, statements: [], result: #core.flan.ast.Block@1 { statements: [ #core.flan.ast.If@1 { test: #core.flan.ast.Message@1 { args: [], name: @array }, then: #core.flan.ast.Block@1 { statements: [] } }, #core.flan.ast.Call@1 { target: #core.flan.ast.VarRef@1 { name: @"break return" }, message: #core.flan.ast.Message@1 { name: @break, args: [#core.flan.ast.Literal@1 { value: 1 }] } } ] } }, name: @f } ], statements: [ #core.flan.ast.Call@1 { target: #core.flan.ast.VarRef@1 { name: @f }, message: #core.flan.ast.Message@1 { name: @"op ()", args: [] } } ] } }"#
        ),
        "p@7+20: A test must be a `Boolean`; got a value of class `Message`."
    );

    // C7: Spanless Import of missing source or name locates at Program (not use
    // site); namespace import missing name locates at enclosing span of use.
    assert_eq!(
        run_err(
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, imports: [#core.flan.ast.Import@1 { source: "core:nope", bindings: [{ key: @x, name: @x }] }], body: #core.flan.ast.VarRef@1 { span: { start: 40, length: 1 }, name: @x } }"#
        ),
        "p@0+90: Cannot import from `core:nope`: no such source."
    );
    assert_eq!(
        run_err(
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, imports: [#core.flan.ast.Import@1 { source: "core:base", bindings: [{ key: @NoSuch, name: @NoSuch }] }], body: #core.flan.ast.VarRef@1 { span: { start: 40, length: 1 }, name: @NoSuch } }"#
        ),
        "p@0+90: Cannot import `NoSuch` from `core:base`: it has no `NoSuch`."
    );
    assert_eq!(
        run_err(
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, imports: [#core.flan.ast.Import@1 { source: "core:base", namespace: @b, bindings: [{ key: @NoSuch, name: @"b NoSuch" }] }], body: #core.flan.ast.IsVoid@1 { span: { start: 15, length: 8 }, expr: #core.flan.ast.VarRef@1 { name: @"b NoSuch" } } }"#
        ),
        "p@15+8: Cannot import `b.NoSuch`: `core:base` has no `NoSuch`."
    );

    // Uncaught `throw` with empty stack stays unlocated even with Program span.
    assert_eq!(
        run_err(
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, body: #core.flan.ast.Throw@1 { problem: #core.flan.ast.Literal@1 { value: #core.problem.VoidResult@1 {} }, keywords: #core.flan.ast.Literal@1 { value: { stack: [] } } } }"#
        ),
        "Cannot return `void` from this function."
    );

    // D: A span with no `path`, of its own or to inherit, gets the program's
    // name, in a stack and in a report.
    assert_eq!(
        run_ok(
            r#"fval1: #core.flan.ast.Program@1 { imports: [#core.flan.ast.Import@1 { source: "core:errors", bindings: [{ key: @locationOf, name: @locationOf }] }], body: #core.flan.ast.Try@1 { body: #core.flan.ast.Call@1 { span: { start: 52, length: 7 }, target: #core.flan.ast.Literal@1 { value: [1] }, message: #core.flan.ast.Message@1 { name: @"op []", args: [#core.flan.ast.Literal@1 { value: @x }] } }, catchArg: #core.flan.ast.Arg@1 { kind: @required, name: @e }, handler: #core.flan.ast.Call@1 { target: #core.flan.ast.VarRef@1 { name: @locationOf }, message: #core.flan.ast.Message@1 { name: @"op ()", args: [#core.flan.ast.VarRef@1 { name: @e }] } } } }"#
        ),
        r#""program@52+7""#
    );
    assert_eq!(
        run_err(
            r#"fval1: #core.flan.ast.Program@1 { body: #core.flan.ast.Call@1 { span: { start: 52, length: 7 }, target: #core.flan.ast.Literal@1 { value: [1] }, message: #core.flan.ast.Message@1 { name: @"op []", args: [#core.flan.ast.Literal@1 { value: @x }] } } }"#
        ),
        "program@52+7: Index must be an `Int`; got a value of class `Symbol`."
    );
    assert_eq!(
        run_err(
            r#"fval1: #core.flan.ast.Program@1 { body: #core.flan.ast.VarRef@1 { span: { start: 3, length: 4 }, name: @nope } }"#
        ),
        "program@3+4: Unbound variable: `nope`."
    );
    // An AST with no spans has nothing to name.
    assert_eq!(
        run_err(
            r#"fval1: #core.flan.ast.Program@1 { body: #core.flan.ast.VarRef@1 { name: @nope } }"#
        ),
        "Unbound variable: `nope`."
    );
}

#[test]
fn error_in_a_made_ast_with_no_path_is_not_located_in_the_making_program() {
    let src = "import { flanCode } from core:dataFormats\n\
        const body = flanCode.parse(\"\\n\\n[1][@x]\").payload[@body]\n\
        vats.make(#core.flan.ast.Program@1({ :body })).init()";
    let (mut sess, _) = new_session();
    let err = sess
        .eval(src, Some("program"), ParseMode::Program)
        .unwrap_err();
    assert_eq!(
        sess.format_error(&err, Some(src), Some("program")),
        "@2+7: Index must be an `Int`; got a value of class `Symbol`."
    );
}

#[test]
fn error_of_another_vat_is_not_located_in_a_text_with_the_same_path() {
    let report = |rest: &str| {
        let src = format!(
            "import {{ flanCode }} from core:dataFormats\n\
             fn faceOf(text) => vats.make(flanCode.parse(text, path: \"program\")).init()\n\
             fn errorOf(f) {{ try {{ f() }} catch (e) {{ return e }}; throw #my.No@1 {{}} }}\n\
             const fails = faceOf(\"\\n\\n=> fn () => [1][@x]\")\n\
             [errorOf, fails] // So that each is used, whatever comes next.\n\
             {rest}"
        );
        let (mut sess, _) = new_session();
        let err = sess
            .eval(&src, Some("program"), ParseMode::Program)
            .unwrap_err();
        let whole = sess.format_error(&err, Some(&src), Some("program"));
        let (location, _) = whole.split_once(": ").expect("it has a location");
        location.to_string()
    };

    // One whose problem is data gets to the host otherwise than one whose problem has an
    // object in it.
    assert_eq!(report("fails()"), "program@14+7");
    assert_eq!(report("throw errorOf(fails)"), "program@14+7");
    assert_eq!(
        report("faceOf(\"=> fn (e) { throw #my.P@1 { :e } }\")(1)"),
        "program@12+20"
    );
    assert_eq!(
        report("faceOf(\"=> fn (e) { throw #my.P@1 { f: fn () => e } }\")(1)"),
        "program@12+31"
    );
    assert_eq!(
        report("throw errorOf(faceOf(\"\\n=> fn () => 1 << 600000\")).cause"),
        "program@13+11"
    );

    // One of the program's own is located by lines, even when another vat throws it.
    assert_eq!(report("throw #my.P@1 {}"), "program:6:1-16");
    assert_eq!(
        report("faceOf(\"=> fn (e) { throw e }\")(errorOf(fn () => [1][@y]))"),
        "program:6:50-56"
    );
    assert_eq!(report("throw #my.P@1 { f: fn () => 1 }"), "program:6:1-31");
}

#[test]
fn fused_wrapper_spans_preserved_on_spanless_asts() {
    let run_err = |src: &str| {
        let (mut sess, _) = new_session();
        sess.eval(src, Some("program"), ParseMode::Eval)
            .unwrap_err()
            .to_string()
    };

    let idx_err = "p@7+20: Index must be an `Int`; got a value of class `Symbol`.";
    let cases = [
        // 1. Message of a call.
        (
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, body: #core.flan.ast.Call@1 { target: #core.flan.ast.Literal@1 { value: 1 }, message: #core.flan.ast.Message@1 { span: { start: 7, length: 20 }, name: @foo, args: [#core.flan.ast.Call@1 { target: #core.flan.ast.Literal@1 { value: [1] }, message: #core.flan.ast.Message@1 { name: @"op []", args: [#core.flan.ast.Literal@1 { value: @x }] } }] } } }"#,
            idx_err,
        ),
        // 2. Keyword of a message of a call.
        (
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, body: #core.flan.ast.Call@1 { target: #core.flan.ast.Literal@1 { value: 1 }, message: #core.flan.ast.Message@1 { span: { start: 7, length: 20 }, name: @foo, args: [], keywords: [@k, #core.flan.ast.Call@1 { target: #core.flan.ast.Literal@1 { value: [1] }, message: #core.flan.ast.Message@1 { name: @"op []", args: [#core.flan.ast.Literal@1 { value: @x }] } }] } } }"#,
            idx_err,
        ),
        // 3. Made message with listed array args.
        (
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, body: #core.flan.ast.Call@1 { target: #core.flan.ast.Literal@1 { value: 1 }, message: #core.flan.ast.Call@1 { span: { start: 7, length: 20 }, target: #core.flan.ast.Intrinsics@1(null), message: #core.flan.ast.Message@1 { name: @message, args: [#core.flan.ast.Literal@1 { value: @foo }, #core.flan.ast.Call@1 { target: #core.flan.ast.Intrinsics@1(null), message: #core.flan.ast.Message@1 { name: @array, args: [#core.flan.ast.Call@1 { target: #core.flan.ast.Literal@1 { value: [1] }, message: #core.flan.ast.Message@1 { name: @"op []", args: [#core.flan.ast.Literal@1 { value: @x }] } }] } }] } } } }"#,
            idx_err,
        ),
        // 4. Made message with dynamic args expression.
        (
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, body: #core.flan.ast.Call@1 { target: #core.flan.ast.Literal@1 { value: 1 }, message: #core.flan.ast.Call@1 { span: { start: 7, length: 20 }, target: #core.flan.ast.Intrinsics@1(null), message: #core.flan.ast.Message@1 { name: @message, args: [#core.flan.ast.Literal@1 { value: @foo }, #core.flan.ast.Call@1 { target: #core.flan.ast.Literal@1 { value: [1] }, message: #core.flan.ast.Message@1 { name: @"op []", args: [#core.flan.ast.Literal@1 { value: @x }] } }] } } } }"#,
            idx_err,
        ),
        // 5. Made message with wrong-class args.
        (
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, body: #core.flan.ast.Call@1 { target: #core.flan.ast.Literal@1 { value: 1 }, message: #core.flan.ast.Call@1 { span: { start: 7, length: 20 }, target: #core.flan.ast.Intrinsics@1(null), message: #core.flan.ast.Message@1 { name: @message, args: [#core.flan.ast.Literal@1 { value: @foo }, #core.flan.ast.If@1 { test: #core.flan.ast.Literal@1 { value: true }, then: #core.flan.ast.Literal@1 { value: 1 }, else: #core.flan.ast.Literal@1 { value: 1 } }] } } } }"#,
            "p@7+20: Arguments must be an `Array`; got a value of class `Int`.",
        ),
        // 6. Super args list.
        (
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, imports: [#core.flan.ast.Import@1 { source: "core:base", bindings: [{ key: @Object, name: @Object }] }], body: #core.flan.ast.Block@1 { funcs: [#core.flan.ast.Class@1 { name: @C, superclass: #core.flan.ast.VarRef@1 { name: @Object }, staticConstructor: #core.flan.ast.Function@1 { args: [], resultOpt: true, expr: #core.flan.ast.Block@1 { statements: [] } }, instanceConstructor: #core.flan.ast.Function@1 { args: [], resultOpt: true, expr: #core.flan.ast.Block@1 { statements: [#core.flan.ast.SuperConstruct@1 { args: #core.flan.ast.Call@1 { span: { start: 7, length: 20 }, target: #core.flan.ast.Intrinsics@1(null), message: #core.flan.ast.Message@1 { name: @array, args: [#core.flan.ast.Call@1 { target: #core.flan.ast.Literal@1 { value: [1] }, message: #core.flan.ast.Message@1 { name: @"op []", args: [#core.flan.ast.Literal@1 { value: @x }] } }] } } }] } } }], statements: [], result: #core.flan.ast.Call@1 { target: #core.flan.ast.VarRef@1 { name: @C }, message: #core.flan.ast.Message@1 { name: @"op new", args: [] } } } }"#,
            idx_err,
        ),
        // 7. Break of a block.
        (
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, body: #core.flan.ast.Block@1 { breakerName: @"break b", statements: [#core.flan.ast.If@1 { test: #core.flan.ast.Literal@1 { value: true }, then: #core.flan.ast.Block@1 { statements: [#core.flan.ast.Call@1 { target: #core.flan.ast.VarRef@1 { name: @"break b" }, message: #core.flan.ast.Message@1 { span: { start: 7, length: 20 }, name: @break, args: [#core.flan.ast.Call@1 { target: #core.flan.ast.Literal@1 { value: [1] }, message: #core.flan.ast.Message@1 { name: @"op []", args: [#core.flan.ast.Literal@1 { value: @x }] } }] } }] } }], result: #core.flan.ast.Literal@1 { value: 1 } } }"#,
            idx_err,
        ),
        // 8. Break in tail position.
        (
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, body: #core.flan.ast.Block@1 { breakerName: @"break b", statements: [], resultOpt: true, result: #core.flan.ast.Call@1 { target: #core.flan.ast.VarRef@1 { name: @"break b" }, message: #core.flan.ast.Message@1 { span: { start: 7, length: 20 }, name: @break, args: [#core.flan.ast.Call@1 { target: #core.flan.ast.Literal@1 { value: [1] }, message: #core.flan.ast.Message@1 { name: @"op []", args: [#core.flan.ast.Literal@1 { value: @x }] } }] } } } }"#,
            idx_err,
        ),
        // 9. Optional result guard.
        (
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, imports: [#core.flan.ast.Import@1 { source: "core:base", bindings: [{ key: @Int, name: @Int }] }], body: #core.flan.ast.Block@1 { funcs: [#core.flan.ast.Function@1 { name: @f, args: [], resultOpt: true, resultGuard: #core.flan.ast.OptionalGuard@1 { span: { start: 7, length: 20 }, guard: #core.flan.ast.VarRef@1 { name: @Int } }, expr: #core.flan.ast.Literal@1 { value: "x" } }], statements: [], result: #core.flan.ast.Call@1 { target: #core.flan.ast.VarRef@1 { name: @f }, message: #core.flan.ast.Message@1 { name: @"op ()", args: [] } } } }"#,
            "p@7+20: The value must be accepted by `Int`; got a value of class `String`.",
        ),
        // 10. Argument guard, pending.
        (
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, imports: [#core.flan.ast.Import@1 { source: "core:base", bindings: [{ key: @Object, name: @Object }] }], body: #core.flan.ast.Block@1 { funcs: [#core.flan.ast.Function@1 { name: @f, args: [#core.flan.ast.Arg@1 { span: { start: 7, length: 20 }, kind: @required, name: @a, guard: #core.flan.ast.VarRef@1 { name: @D } }], expr: #core.flan.ast.VarRef@1 { name: @a } }, #core.flan.ast.Class@1 { name: @C, unused: true, superclass: #core.flan.ast.Call@1 { target: #core.flan.ast.VarRef@1 { name: @f }, message: #core.flan.ast.Message@1 { name: @"op ()", args: [#core.flan.ast.Literal@1 { value: 1 }] } }, staticConstructor: #core.flan.ast.Function@1 { args: [], resultOpt: true, expr: #core.flan.ast.Block@1 { statements: [] } }, instanceConstructor: #core.flan.ast.Function@1 { args: [], resultOpt: true, expr: #core.flan.ast.Block@1 { statements: [#core.flan.ast.SuperConstruct@1 { args: #core.flan.ast.Literal@1 { value: [] } }] } } }, #core.flan.ast.Class@1 { name: @D, superclass: #core.flan.ast.VarRef@1 { name: @Object }, staticConstructor: #core.flan.ast.Function@1 { args: [], resultOpt: true, expr: #core.flan.ast.Block@1 { statements: [] } }, instanceConstructor: #core.flan.ast.Function@1 { args: [], resultOpt: true, expr: #core.flan.ast.Block@1 { statements: [#core.flan.ast.SuperConstruct@1 { args: #core.flan.ast.Literal@1 { value: [] } }] } } }], statements: [] } }"#,
            "p@7+20: Cannot use `D` before its definition is evaluated.",
        ),
        // 11. Unwrapped `"break return"` Block with no span must not leak inner
        //     Block's span onto a spanless result guard failure.
        (
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, imports: [#core.flan.ast.Import@1 { source: "core:base", bindings: [{ key: @String, name: @String }] }], body: #core.flan.ast.Block@1 { span: { start: 7, length: 20 }, funcs: [#core.flan.ast.Function@1 { name: @f, args: [], resultOpt: true, resultGuard: #core.flan.ast.VarRef@1 { name: @String }, expr: #core.flan.ast.Block@1 { breakerName: @"break return", resultOpt: true, statements: [], result: #core.flan.ast.Block@1 { span: { start: 40, length: 10 }, statements: [#core.flan.ast.Call@1 { target: #core.flan.ast.VarRef@1 { name: @"break return" }, message: #core.flan.ast.Message@1 { name: @break, args: [#core.flan.ast.Literal@1 { value: 5 }] } }] } } }], statements: [], result: #core.flan.ast.Call@1 { target: #core.flan.ast.VarRef@1 { name: @f }, message: #core.flan.ast.Message@1 { name: @"op ()", args: [] } } } }"#,
            "p@7+20: The value must be accepted by `String`; got a value of class `Int`.",
        ),
        // 12. Guard check with a span, and with only the parts around it having one.
        (
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, imports: [#core.flan.ast.Import@1 { source: "core:base", bindings: [{ key: @Int, name: @Int }] }], body: #core.flan.ast.GuardCheck@1 { span: { start: 7, length: 20 }, expr: #core.flan.ast.Literal@1 { value: "x" }, guard: #core.flan.ast.VarRef@1 { name: @Int } } }"#,
            "p@7+20: The value must be accepted by `Int`; got a value of class `String`.",
        ),
        (
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "p", start: 0, length: 90 }, imports: [#core.flan.ast.Import@1 { source: "core:base", bindings: [{ key: @Int, name: @Int }] }], body: #core.flan.ast.Block@1 { span: { start: 7, length: 20 }, statements: [], result: #core.flan.ast.GuardCheck@1 { expr: #core.flan.ast.Block@1 { statements: [] }, guard: #core.flan.ast.VarRef@1 { span: { start: 40, length: 3 }, name: @Int } } } }"#,
            "p@7+20: Cannot use an expression which produces `void` as the value which a guard checks.",
        ),
    ];

    for (idx, (src, expected)) in cases.iter().enumerate() {
        assert_eq!(run_err(src), *expected, "case {}", idx + 1);
    }
}

#[test]
fn split_surrogate_pairs_in_json_and_fvj1_read_write_and_error_order() {
    let mut sess = Session::with_streams(
        Box::new(Vec::<u8>::new()),
        false,
        None,
        Box::new(Vec::<u8>::new()),
        false,
        None,
    );

    let res = sess
        .eval(
            r#"
            import { json, fvj1 } from core:dataFormats
            import { messageOf } from core:errors
            const catchMsg = fn (f) {
              try {
                return f()
              } catch (e) {
                return messageOf(e)
              }
            }
            => [
              // JSON and FVJ1 read adjacent \u lead + \u trail as one code point,
              // but keep raw trail surrogates split and locate malformed \u at its backslash.
              json.parse("[\"\\ud83d\\ude00\", \"\\ud83d\\ud83d\\ude00\", \"\\ud83d\u{de00}\", \"\u{d83d, de00}\"]"),
              fvj1.parse("fvj1:\"\\ud83d\\ude00\""),
              catchMsg(fn () => json.parse("\"\\ud83d\\u12\"")),
              // JSON write refuses split pairs in strings and keys, preserving output order.
              catchMsg(fn () => json.write(stdout, "\u{d83d, de00}")),
              catchMsg(fn () => json.write(stdout, { "\u{d83d, de00}": 1.0 })),
              catchMsg(fn () => json.write(stdout, { a: stdout, "\u{d83d, de00}": 1.0 })),
              catchMsg(fn () => json.write(stdout, { a: 1, "\u{d83d, de00}": 1.0 })),
              catchMsg(fn () => json.write(stdout, { "\u{d83d, de00}": stdout })),
              // FVJ1 write refuses split pairs in strings, symbols, keys, and messages, preserving output order.
              catchMsg(fn () => fvj1.write(stdout, "\u{d83d, de00}")),
              catchMsg(fn () => fvj1.write(stdout, @"\u{d83d, de00}")),
              catchMsg(fn () => fvj1.write(stdout, { a: stdout, "\u{d83d, de00}": 1 })),
              catchMsg(fn () => fvj1.write(stdout, { "\u{d83d, de00}": stdout })),
              catchMsg(fn () => fvj1.write(stdout, #."\u{d83d, de00}"(stdout))),
              catchMsg(fn () => fvj1.write(stdout, #."\u{d83d, de00}"(k: stdout))),
              catchMsg(fn () => fvj1.write(stdout, #."\u{d83d, de00}"()))
            ]
            "#,
            Some("split-formats.flan"),
            ParseMode::Program,
        )
        .unwrap()
        .unwrap();

    assert_eq!(
        stringify_runtime_debug(&res, Layout::Compact).unwrap(),
        concat!(
            "[",
            "[\"😀\",\"\\u{d83d}😀\",\"\\u{d83d,de00}\",\"\\u{d83d,de00}\"],",
            "\"😀\",",
            "\"(text):1:8: Invalid `\\\\u` escape; four hex digits must follow.\",",
            "\"Cannot write a string with a split surrogate pair as JSON.\",",
            "\"Cannot write a string with a split surrogate pair as JSON.\",",
            "\"Cannot write a value of class `OutputStream` as JSON.\",",
            "\"Cannot write a value of class `Int` as JSON.\",",
            "\"Cannot write a string with a split surrogate pair as JSON.\",",
            "\"Cannot write a string with a split surrogate pair as FVJ1.\",",
            "\"Cannot write a string with a split surrogate pair as FVJ1.\",",
            "\"Cannot write a value of class `OutputStream` as FVJ1.\",",
            "\"Cannot write a string with a split surrogate pair as FVJ1.\",",
            "\"Cannot write a value of class `OutputStream` as FVJ1.\",",
            "\"Cannot write a value of class `OutputStream` as FVJ1.\",",
            "\"Cannot write a string with a split surrogate pair as FVJ1.\"",
            "]"
        )
    );
}

#[test]
fn debug_labels_and_cuts_cover_cycles_dags_options_and_styling() {
    let (mut s, _) = new_session();

    // Write-order numbering (key order in records, not first-repeat order),
    // distinct `Iota` vs object, and labels scoped per template hole/element.
    let v = s
        .eval(
            r#"
            => [
                `$debug{{ c: [stderr, stdin], b: stdout, a: stdin, d: stdout }}`,
                `$debug{[Int, stdout.iota, stdout, Int, stdout.iota]}`,
                `${[stdout, stdout]} $debug{[stderr, stderr]} ${stdout}`,
                `${[[stdout, stdout], stdout], array: { sep: "," }}`
            ]
            "#,
            Some("labels.flan"),
            ParseMode::Program,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&v, Layout::Compact).unwrap(),
        r#"["{a:#1=#InputStream(stdin),b:#2=#OutputStream(stdout),c:[#OutputStream(stderr),#1],d:#2}","[#1=#Class(Int),#2=#Iota(stdout),#OutputStream(stdout),#1,#2]","[#1=#OutputStream(stdout),#1] [#1=#OutputStream(stderr),#1] #OutputStream(stdout)","[#1=#OutputStream(stdout),#1],#OutputStream(stdout)"]"#
    );

    // Cut + label interaction: objects cut by depth/items do not get labels;
    // state cut at first occurrence is still labeled and not expanded at second.
    let v = s
        .eval(
            r#"
            class Box { unused const a; unused const b; constructor(a, b) {} }
            const inner = new Box(1, [2])
            const i = inner.iota.sequence
            => [
                `$debug{[[[stdout]], [stdout], stdout, [stdout]], maxDepth: 1}`,
                `$debug{[[[stdout]], [stdout], stdout, [stdout]], maxDepth: 2}`,
                `$debug{[stdout, 1, stdout, stderr, 2, stderr], maxItems: 2}`,
                `$debug{[stdout, 1, stdout, stderr, 2, stderr], maxItems: 3}`,
                debugger.inspect([[inner], inner], layout: @compact, maxDepth: 2)
                    == `[[#1=#Box(${i}) {...size 2}],#1]`
            ]
            "#,
            Some("cut-labels.flan"),
            ParseMode::Program,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&v, Layout::Compact).unwrap(),
        r#"["[[...size 1],[...size 1],#OutputStream(stdout),[...size 1]]","[[[...size 1]],[#1=#OutputStream(stdout)],#1,[#1]]","[#OutputStream(stdout),1,...size 6]","[#1=#OutputStream(stdout),1,#1,...size 6]",true]"#
    );

    // Exponential 24-deep object DAG finishes quickly with 23 labels.
    let dag_lines = s
        .eval(
            r#"
            class Pair { unused const a; unused const b; constructor(a, b) {} }
            let pair = new Pair(@end, @end)
            let n = 1
            while (n < 24) {
                pair = new Pair(pair, pair)
                n += 1
            }
            => debugger.inspect(pair).split("\n").length
            "#,
            Some("dag24.flan"),
            ParseMode::Program,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&dag_lines, Layout::Compact).unwrap(),
        "73"
    );

    // Option validation, `@none`, huge ints, and rejection on non-`debug` formats.
    let ok = s
        .eval(
            r#"=> [`$debug{[[1, "ab"]], maxDepth: @none, maxItems: @none, maxLength: @none}`, `$debug{[1, 2], maxItems: 1 << 100}`]"#,
            Some("opts.flan"),
            ParseMode::Program,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&ok, Layout::Compact).unwrap(),
        r#"["[[1,\"ab\"]]","[1,2]"]"#
    );

    for (src, expected_sub) in [
        (
            "debugger.inspect(1, maxItems: 0)",
            "Keyword argument `maxItems` must be a positive integer or `@none`; got 0.",
        ),
        (
            "debugger.inspect(1, maxLength: @all)",
            "Keyword argument `maxLength` must be a positive integer or `@none`; got `@all`.",
        ),
        (
            "debugger.inspect(1, maxDepth: \"5\")",
            "Keyword argument `maxDepth` must be an `Int` or a `Symbol`; got a value of class `String`.",
        ),
        (
            "import { fval1 } from core:dataFormats; fval1.write(stdout, 1, maxItems: 5)",
            "Method `.write()` does not take the keyword argument `maxItems`.",
        ),
        (
            "`$fval1{1, maxItems: 5}`",
            "Template hole 1: directive `fval1` does not take the keyword argument `maxItems`.",
        ),
    ] {
        let err = s
            .eval(src, Some("bad.flan"), ParseMode::Program)
            .unwrap_err();
        let msg = match err {
            EvalError::Runtime(r) => flan_fval1::format_runtime_error(
                &r,
                Some(&LineLocator::new(src)),
                Some(&"bad.flan".into()),
            ),
            other => panic!("expected runtime error for {src}, got {other:?}"),
        };
        assert!(msg.contains(expected_sub), "{src}: got `{msg}`");
    }

    // Styling (`palette`) and wrapping (`width`) treat labels and cuts as Keyword spans.
    let styled = s
        .eval(
            r#"=> [`$debug{[stdout, stdout], palette: { keyword: { color: "red" } }}`, `$debug{["ab", 2, 3], maxItems: 1, maxLength: 1, palette: { keyword: { color: "red" } }}`]"#,
            Some("styled.flan"),
            ParseMode::Program,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&styled, Layout::Compact).unwrap(),
        r#"["[\e[31m#1=\e[0m#OutputStream(stdout),\e[31m#1\e[0m]","[\"a\"(\e[31m...size 2\e[0m),\e[31m...size 3\e[0m]"]"#
    );
}

#[test]
fn stdin_source_name_vs_stream_name_across_rewindable_and_child_vat() {
    let make_sess = |input: &[u8]| session_with_stdin(vec![Ok(input.to_vec())], false).0;

    // Plain `stdin`: own name is `stdin`, text source name is `(stdin)`.
    let mut s1 = make_sess(b"[1 2");
    let r1 = s1
        .eval(
            r#"
            import { json } from core:dataFormats
            import { messageOf } from core:errors
            const parseErr = try { => json.readToEnd(stdin) } catch (e) { => messageOf(e) }
            stdin.close()
            const closeErr = try { => stdin.readByte() } catch (e) { => messageOf(e) }
            => [stdin.iota.name, parseErr, closeErr]
            "#,
            Some("(program)"),
            ParseMode::Program,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&r1, Layout::Compact).unwrap(),
        r#"["stdin","(stdin):1:4: Unexpected token `2`; expected `,` or `]`.","Cannot read from `stdin`: it is closed."]"#
    );

    // Wrapped in one or two `RewindableInputStream`s: still `(stdin)` for text,
    // `stdin` for stream errors.
    let mut s2 = make_sess(b"[1 2");
    let r2 = s2
        .eval(
            r#"
            import { RewindableInputStream } from core:base
            import { json } from core:dataFormats
            import { messageOf } from core:errors
            const w1 = new RewindableInputStream(stdin)
            const w2 = new RewindableInputStream(w1)
            const rdr = json.reader(w2)
            const parseErr = try { => rdr.read() } catch (e) { => messageOf(e) }
            w2.close()
            const closeErr = try { => w2.readByte() } catch (e) { => messageOf(e) }
            => [w2.iota.name, parseErr, closeErr]
            "#,
            Some("(program)"),
            ParseMode::Program,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&r2, Layout::Compact).unwrap(),
        r#"["stdin","(stdin):1:4: Unexpected token `2`; expected `,` or `]`.","Cannot read from `stdin`: it is closed."]"#
    );

    // Remade `stdin` granted to a child vat keeps `(stdin)` as source name and
    // `stdin` as object name.
    let mut s3 = make_sess(b"[1 2");
    let r3 = s3
        .eval(
            r#"
            import { flanCode } from core:dataFormats
            const prog = flanCode.parse("""
              import { json } from core:dataFormats
              import { messageOf } from core:errors
              const parseErr = try { => json.readToEnd(stdin) } catch (e) { => messageOf(e) }
              stdin.close()
              const closeErr = try { => stdin.readByte() } catch (e) { => messageOf(e) }
              => [stdin.iota.name, parseErr, closeErr]
            -""")
            const child = vats.make(prog, grant: { :stdin })
            => child.init()
            "#,
            Some("(program)"),
            ParseMode::Program,
        )
        .unwrap()
        .unwrap();
    assert_eq!(
        stringify_runtime_debug(&r3, Layout::Compact).unwrap(),
        r#"["stdin","(stdin):1:4: Unexpected token `2`; expected `,` or `]`.","Cannot read from `stdin`: it is closed."]"#
    );
}

#[test]
fn collection_keeps_what_is_still_to_be_used() {
    // Collects at every chance. In each row, a function which `make()` makes is held by
    // nothing but what the row names while something else is evaluated, and is called afterward.
    const PRELUDE: &str = r##"
import { flanCode, fval1 } from core:dataFormats
import { arrayOf, from, union } from core:guards

// Returns a function which returns `n`.
fn make(n) => fn () => n

// Returns `value`, having made and dropped things.
fn work(value) {
  let i = 0
  while (i < 3) { i = make(i + 1)() }
  return value
}

class Slow {
  public accepts(-) => work(true)
  // Produces `void`, with something made since the last collection.
  public assertAccepts(-) => ?[][[fn () => 0].length]
}

const slow = new Slow()

class Held {
  const f
  constructor(f) {}
  public "get f"() => f()
  public with(g :: slow) => [f(), g()]
  public "op +"(n) => f() + n
  // As with `assertAccepts()`.
  public "op as"(-) => ?[][[fn () => 0].length]
}

class Copy {
  const f
  constructor(held) { f = held.f }
  public "get f"() => f
  static public "op as from"(held) => new Copy(held)
}

class Made {
  const f = make(1)
  constructor(-) { [fn () => 0] }
  public "get f"() => f()
}

class Variable {
  let f :: slow = make(1)
  public "get f"() => f()
}

// Returns what a vat gives out, of the given program and arguments.
fn vatOf(program, ...args) => vats.make(flanCode.parse(program)).init(...args)

// Reads a value of a stream of another vat's, which has the blobs `given` and then fails, and
// whose marks fail to rewind. Returns what the function in the problem does. The `release()` of
// a mark makes things and drops them.
fn failOf(...given) {
  const stream = vatOf("""
    fn work() { let i = 0; while (i < 3) { i = [fn () => i].length + i } }
    fn make(n) => fn () => n
    class Mark { public release() { work() }; public rewind() { throw #a@1(make(1)) } }
    class Stream {
      let given
      constructor(given) {}
      public "get location"() => { byte: 0, column: 1, line: 1 }
      public mark() => new Mark()
      public readSome(-) {
        if (given.length == 0) { throw #a@1(make(1)) }
        const next = given[0]
        given = given[1..]
        return next
      }
    }
    => fn (given) => new Stream(given)
    """)(given)
  return try { fval1.reader(stream).read(); => @none } catch (e) { => (e.problem.payload)() }
}

// Uses everything, as each row uses a few.
unused const all = [arrayOf, from, union, make, work, slow, Held, Copy, Made, Variable, flanCode, fval1, vatOf, failOf]
"##;
    let rows = [
        // What a call or an operator has, as the rest of it is evaluated.
        ("receiver", "make(1)(...work([]))", "1"),
        (
            "receiver of a message",
            r#"make(1)(*work(#."op ()"()))"#,
            "1",
        ),
        (
            "receiver, before keywords",
            "make(1)(...[], ...: work({}))",
            "1",
        ),
        ("argument", "(fn (f, n) => f() + n)(make(1), work(0))", "1"),
        (
            "keyword argument",
            "(fn (f: f, n: n) => f() + n)(f: make(1), n: work(0))",
            "1",
        ),
        (
            "arguments, before keywords",
            "(fn (f, n: n) => f() + n)(...[make(1)], n: work(0))",
            "1",
        ),
        ("left operand", "new Held(make(1)) + work(0)", "1"),
        ("receiver of an index", "[make(1)][work(0)]()", "1"),
        ("object being made", "new Made(0).f", "1"),
        // What a call has, as its arguments are checked.
        (
            "arguments",
            "(fn (f :: slow, g :: slow) => [f(), g()])(make(1), make(2))",
            "[1,2]",
        ),
        (
            "function",
            "(fn () { const f = make(1); return fn (g :: slow) => [f(), g()] })()(make(2))",
            "[1,2]",
        ),
        ("object", "new Held(make(1)).with(make(2))", "[1,2]"),
        // What a guard is checking.
        (
            "`const`",
            "(fn () { const f :: slow = make(1); return f() })()",
            "1",
        ),
        (
            "`let`",
            "(fn () { let f :: slow = make(1); f = make(f() + 1); return f() })()",
            "2",
        ),
        (
            "captured `let`",
            "(fn () { let f :: slow = make(1); (fn () { f = make(2) })(); return f() })()",
            "2",
        ),
        ("instance variable", "new Variable().f", "1"),
        ("result", "(fn () :: slow => make(1))()()", "1"),
        ("value within an expression", "(make(1) :: slow)()", "1"),
        (
            "value within an expression, which may be `void`",
            "(make(1) :: ?slow)()",
            "1",
        ),
        (
            "value within an expression, by a guard which calls back",
            "(fn () { const g = from(fn (f) => work(f() == 1)); return (make(1) :: g)() })()",
            "1",
        ),
        (
            "left operand, as a guard checks the right one",
            "new Held(make(1)) + (make(2) :: slow)()",
            "3",
        ),
        (
            "elements",
            "arrayOf(from(fn (f) => work(f() > 0))).accepts([make(1), make(2), make(3)])",
            "true",
        ),
        (
            "item of a union",
            "union(from(fn (-) => work(false)), from(fn (f) => f() == 1)).accepts(make(1))",
            "true",
        ),
        (
            "rest of a union",
            "(fn () { const n = make(1); return union(from(fn (-) => work(false)), from(fn (f) => f() == n())) })()\
             .accepts(make(1))",
            "true",
        ),
        // The guard itself, which the variable alone holds.
        (
            "guard of a `let`",
            "(fn () { const g = new Slow(); let f :: g = make(1); return fn (h) { f = h; return f() } })()(work(make(2)))",
            "2",
        ),
        // Coercions.
        ("value being coerced", "(new Held(make(1)) as Copy).f", "1"),
        (
            "class coerced to",
            r#"(new Held(0) as (class { const f; constructor(f) {}; static public "op as from"(-) => new (this)(make(1)); public "get f"() => f() })).f"#,
            "1",
        ),
        // The rest.
        (
            "problem of a `throw`",
            "try { throw { #a@1(make(1)), cause: work(new Error(#b@1(0))) } } catch (e) { => (e.problem.payload)() }",
            "1",
        ),
        (
            "record as given, in a chain",
            "{}.overlay({ f: make(1) }).overlay(work({}))[@f]()",
            "1",
        ),
        (
            "record made, in a chain",
            "{ a: 1 }.overlay({ f: make(1) }).overlay(work({}))[@f]()",
            "1",
        ),
        (
            "argument, in a chain",
            "{}.overlay({ a: 1 }).overlay({ f: make(1) }, work({}))[@f]()",
            "1",
        ),
        (
            "later hole of a template",
            r#"`${[1, 2], array: { map: fn (-, x) => work(x), sep: "," }}${[make(3)], array: { map: fn (-, f) => f(), sep: "," }}`"#,
            r#""1,23""#,
        ),
        // What's on its way out, as a `finally` runs.
        (
            "result, kept by `finally`",
            "(fn () { try { return make(1) } finally { work(0) } })()()",
            "1",
        ),
        (
            "value of a `break`, kept by `finally`",
            "(block k { try { break k (make(1)) } finally { work(0) } })()",
            "1",
        ),
        (
            "value of another function's `break`, kept by `finally`",
            "(block k { [0].forEach(fn (-, -) { try { break k (make(1)) } finally { work(0) } }) })()",
            "1",
        ),
        (
            "value of a `try`, kept by `finally`",
            "(try { => make(1) } finally { work(0) })()",
            "1",
        ),
        (
            "error, kept by `finally`",
            "try { try { throw { #a@1(make(1)) } } finally { work(0) } } catch (e) { => (e.problem.payload)() }",
            "1",
        ),
        // Classes.
        (
            "receiver of a call through `super`",
            r#"(new (class extends Held { constructor(f) { super(f) }; public both(n) => super."op +"(n) })(make(1))).both(work(0))"#,
            "1",
        ),
        (
            "object of a call through `super`",
            "(new (class extends Held { constructor(f) { super(f) }; public with(g) => super.with(work(g)) })(make(1))).with(make(2))",
            "[1,2]",
        ),
        (
            "class, as its static constructor runs",
            r#"(class { static const f = make(1); static { work(0) }; static public "get f"() => f() }).f"#,
            "1",
        ),
        (
            "class extended, as its subclass is made",
            r#"(new (class extends (work(class { public "get f"() => 1 })) { static { work(0) } })()).f"#,
            "1",
        ),
        // What a built-in method which calls back has.
        (
            "function called back",
            "[1, 2].map((fn (m) => fn (-, n) => work(m() + n))(make(1)))",
            "[2,3]",
        ),
        (
            "array walked by `forEach()`",
            "(fn () { let sum = 0; [make(1), make(2)].forEach(fn (-, f) { work(0); sum += f() }); return sum })()",
            "3",
        ),
        (
            "array walked by `filter()`",
            "[make(1), make(2)].filter(fn (-, f) => work(f() == 2))[0]()",
            "2",
        ),
        (
            "array walked by `map()`",
            "[make(1), make(2)].map(fn (-, f) => work(f()))",
            "[1,2]",
        ),
        (
            "array made by `map()`",
            "[1, 2].map(fn (-, n) => make(work(n))).map(fn (-, f) => f())",
            "[1,2]",
        ),
        (
            "record walked by `forEach()`",
            "(fn () { let sum = 0; { a: make(1), b: make(2) }.forEach(fn (-, f) { work(0); sum += f() }); return sum })()",
            "3",
        ),
        (
            "record walked by `filter()`",
            "{ a: make(1), b: make(2) }.filter(fn (-, f) => work(f() == 2))[@b]()",
            "2",
        ),
        (
            "record walked by `map()`",
            "{ a: make(1), b: make(2) }.map(fn (-, f) => work(f()))",
            "{a:1,b:2}",
        ),
        (
            "record made by `map()`",
            "{ a: 1, b: 2 }.map(fn (-, n) => make(work(n))).map(fn (-, f) => f())",
            "{a:1,b:2}",
        ),
        (
            "array of a hole of a template",
            r#"`${[make(1), make(2)], array: { map: fn (-, f) => work(f()), sep: "," }}`"#,
            r#""1,2""#,
        ),
        (
            "separator's function of a hole of a template",
            r#"`${[1, 2], array: { map: (fn (m) => fn (-, n) => work(m() + n))(make(1)), sep: "," }}`"#,
            r#""2,3""#,
        ),
        // More of guards and coercions.
        (
            "item of `.assertAccepts()`",
            "(fn (f) { from(fn (g) => work(g() == 1)).assertAccepts(f); return f() })(make(1))",
            "1",
        ),
        (
            "guard of `.assertAccepts()`",
            "(fn () { from((fn (m) => fn (g) => work(g() == m()))(make(1))).assertAccepts(make(1)); return 1 })()",
            "1",
        ),
        (
            "object coerced to a class of a vat",
            r#"(make(1) as vatOf(`class C { const f; constructor(f) {}; public give() => f; static public "op as from"(f) { let i = 0; while (i < 3) { i = [fn () => i].length + i }; return new C(f) } }; => C`)).give()()"#,
            "1",
        ),
        (
            "class of a vat which an object coerces to",
            r#"(new (class { public "op as"(cls) => new (work(cls))(make(1)) })() as vatOf(`class C { const f; constructor(f) {}; public give() => f }; => C`)).give()()"#,
            "1",
        ),
        (
            "item and guards of `.assertAccepts()`",
            "(fn () { const f = make(1); union(from(fn (-) => work(false)), from(fn (g) => g() == f())).assertAccepts(make(1)); return 1 })()",
            "1",
        ),
        (
            "elements in `.assertAccepts()`",
            "(fn () { arrayOf(from(fn (f) => work(f() > 0))).assertAccepts([make(1), make(2), make(3)]); return 1 })()",
            "1",
        ),
        // Definitions, and vats.
        (
            "functions and classes which refer to each other",
            r#"(fn () { fn one() => new Two().f; class Two extends (work(Object)) { public "get f"() => three() }; fn three() => 1; return one() })()"#,
            "1",
        ),
        (
            "vat, as it is made",
            "vatOf(`const f = (fn (n) => fn () => n)(1); let i = 0; while (i < 3) { i = [i + 1].length + i }; => fn () => f()`)()",
            "1",
        ),
        (
            "what a vat is granted, as a module loads",
            r#"vats.make(flanCode.parse("import { overlayPalette } from core:tty; => [f, overlayPalette][0]"), grant: { f: make(1) }).init()()"#,
            "1",
        ),
        (
            "argument of a vat's making",
            r#"vatOf("fn main(f) { let i = 0; while (i < 3) { i = [fn () => i].length + i }; return f }", make(1))()"#,
            "1",
        ),
        (
            "vat which calls another",
            r#"vats.make(flanCode.parse(`fn main() => fn (n) { const f = fn () => n; const inner = vats.make(flanCode.parse("fn main(n) { let i = 0; while (i < 3) { i = [fn () => i].length + i }; return n }")).init(n); return f() + inner }`), grant: { :flanCode, :vats }).init()(1)"#,
            "2",
        ),
        // What fails a read of another vat's stream, as the marks are released.
        ("error of a first read", "failOf()", "1"),
        ("error of a later read", "failOf(#0x[5b], #0x[31])", "1"),
        ("error of a rewind", "failOf(#0x[31 20 31])", "1"),
    ];
    for (what, expr, expected) in rows {
        let src = format!("{PRELUDE}\n=> {expr}");
        let (mut s, _) = new_session();
        s.set_gc_mode_for_test(crate::heap::TestGcMode::ForceEveryAlloc);
        let val = match s.eval(&src, None, ParseMode::Program) {
            Ok(val) => val.expect("non-void"),
            Err(e) => panic!("{what}: {}", s.format_error(&e, Some(&src), None)),
        };
        let text = stringify_runtime_debug(&val, Layout::Compact).unwrap();
        assert_eq!(text, expected, "{what}");
    }
}
