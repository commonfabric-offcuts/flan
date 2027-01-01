//! Native `flan` command-line tool and interactive session.
//!
//! Based on `src/flan-js/flan-cmd/export/FlanCmd.js`,
//! `src/flan-js/flan-cmd/private/FlanRunner.js`,
//! `src/flan-js/flan-cmd/export/FlanRepl.js`,
//! `src/flan-js/cli-common/export/StandardStreams.js`,
//! `src/flan-js/cli-node/export/NodeIo.js`, and
//! `src/flan-js/cli-node/export/NodeRepl.js`.

mod editor;
mod project_files;
mod usage;

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::File;
use std::io::{self, Read};
use std::process::ExitCode;
use std::rc::Rc;
use std::sync::Arc;
use std::time::Instant;

use flan::ast::core_ast::core_program_to_value;
use flan::ast::{NotInProject, is_project_file};
use flan::data_model::MAX_STRING_LENGTH;
use flan::exec::{
    InterruptSource, SourceTexts, StreamWriteError, errno_code_of, io_failure_message,
    is_fval1_ast_source,
};
use flan::fval1::{
    FormatMode, OutputSink, SpanKind, format_runtime_error, stringify_fval1, write_value,
};
use flan::parse::{
    CoreCheckOptions, ParseError, ParseOptions, check_core_syntax, check_no_project,
    command_line_prelude_imports, lower_program, parse_program_with_options,
    prelude_scope_bindings, program_from_value,
};
use flan::tty::{AnsiRenderer, Palette, RenderWidth, StreamFacts, TtyOptions};
use flan::util::{
    FlanStringAtom, LineLocator, SOURCE_PROGRAM, SOURCE_STDIN, source_entry, visible_of,
};
use flan::{
    EvalError, Layout, ParseMode, RuntimeError, RuntimeValue, Session, SyntaxLocation, parse_value,
};
use flan_host::grants::{ProcessFacts, make_session, make_stream_styles};
use flan_host::run::run_cli;
use flan_host::streams::{
    CLOSE_FAILED_STATUS, PartialLineFlag, READER_GONE_STATUS, RunStatus, StandardStreams,
    StyleProvider, WRITE_FAILED_STATUS, close_file,
};
use flan_host::terminal;

use crate::editor::{
    EntryEditor, InputReader, KeyAction, KeyEvent, KeyReader, LineEntry, LineReader, ScreenSize,
    SessionEntry, Utf8StreamDecoder, js_trim,
};
use crate::project_files::{ProjectFiles, program_path_of};
use crate::usage::{SESSION_HELP, SIGINT_HINT, VERSION, usage_text};

/// The options which take no value.
const FLAGS: [&str; 4] = ["--check", "--eval", "--help", "--version"];

enum CliAction {
    Help,
    Version,
    Interactive {
        tty: TtyOptions,
    },
    Eval {
        program: String,
        args: Vec<String>,
        tty: TtyOptions,
    },
    File {
        path: String,
        args: Vec<String>,
        tty: TtyOptions,
    },
    Check {
        path: String,
        tty: TtyOptions,
    },
    DebugAst {
        input: String,
        evaluate: bool,
        docs: bool,
        tty: TtyOptions,
    },
    UsageError(String),
}

fn parse_tty_option(value: &str) -> Result<TtyOptions, String> {
    if value == "none" {
        return Ok(TtyOptions::none());
    }

    if let Some(path) = value.strip_prefix('@') {
        if path.is_empty() {
            return Err("`--tty` needs a path after `@`.".to_string());
        }
        if path == "-" {
            return Err("Cannot read `--tty` from stdin.".to_string());
        }
        let mut file = File::open(path).map_err(|e| {
            format!(
                "--tty: {}: {}",
                flan::util::visible_of(path),
                io_failure_message("open", errno_code_of(&e), None)
            )
        })?;
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes).map_err(|e| {
            format!(
                "--tty: {}: {}",
                flan::util::visible_of(path),
                io_failure_message("read", errno_code_of(&e), None)
            )
        })?;
        let text =
            decode_source_utf8(bytes, path).map_err(|e| format!("--tty: {}", e.into_line(path)))?;
        close_file(file).map_err(|e| {
            format!(
                "--tty: {}: {}",
                flan::util::visible_of(path),
                io_failure_message("close", e.code, None)
            )
        })?;
        let parsed = parse_value(&text, Some(&path.into())).map_err(|e| format!("--tty: {e}"))?;
        return TtyOptions::from_value(&parsed)
            .map_err(|why| format!("--tty: {}: {why}", flan::util::visible_of(path)));
    }

    let parsed = parse_value(value, None).map_err(|e| format!("--tty: {e}"))?;
    TtyOptions::from_value(&parsed).map_err(|why| format!("--tty: {why}"))
}

fn parse_cli(raw_args: &[String], stdin_is_tty: bool) -> CliAction {
    let mut check = false;
    let mut evaluate = false;
    let mut debug_ast = false;
    let mut docs = false;
    let mut tty: Option<TtyOptions> = None;
    let mut at = 0usize;

    while at < raw_args.len() {
        let arg = &raw_args[at];
        if arg == "--" {
            at += 1;
            break;
        }
        if arg == "-" || !arg.starts_with('-') {
            break;
        }

        let (name, value) = match arg.find('=') {
            Some(eq) => (&arg[..eq], Some(&arg[eq + 1..])),
            None => (arg.as_str(), None),
        };

        if value.is_some() && FLAGS.contains(&name) {
            return CliAction::UsageError(format!("`{name}` takes no value."));
        }

        match name {
            "--help" => return CliAction::Help,
            "--version" => return CliAction::Version,
            "--check" => check = true,
            "--eval" => evaluate = true,
            "--debug-ast" => {
                if let Some(v) = value
                    && v != "docs"
                {
                    return CliAction::UsageError(
                        "`--debug-ast` takes no value, or `docs`.".to_string(),
                    );
                }
                debug_ast = true;
                docs = value == Some("docs");
            }
            "--tty" => {
                let Some(v) = value.filter(|s| !s.is_empty()) else {
                    return CliAction::UsageError("`--tty` needs a record.".to_string());
                };
                if tty.is_some() {
                    return CliAction::UsageError("Cannot repeat `--tty`.".to_string());
                }
                match parse_tty_option(v) {
                    Ok(opts) => tty = Some(opts),
                    Err(msg) => return CliAction::UsageError(msg),
                }
            }
            _ => {
                return CliAction::UsageError(format!(
                    "Unknown option: {}",
                    flan::util::content_of(arg)
                ));
            }
        }
        at += 1;
    }

    let tty = tty.unwrap_or_default();

    if check && (evaluate || debug_ast) {
        let other = if evaluate { "--eval" } else { "--debug-ast" };
        return CliAction::UsageError(format!("Cannot combine `--check` with `{other}`."));
    }

    if at == raw_args.len() {
        if evaluate {
            return CliAction::UsageError("`--eval` needs a program.".to_string());
        }
        if debug_ast {
            return CliAction::UsageError("`--debug-ast` needs a program.".to_string());
        }
        if check {
            return CliAction::UsageError("`--check` needs a program.".to_string());
        }
        if !stdin_is_tty {
            return CliAction::UsageError(
                "Missing program path (use `flan -` to read a program from stdin).".to_string(),
            );
        }
        return CliAction::Interactive { tty };
    }

    if debug_ast {
        return CliAction::DebugAst {
            input: raw_args[at].clone(),
            evaluate,
            docs,
            tty,
        };
    }

    let first = raw_args[at].clone();
    if check {
        return if first == "-" {
            CliAction::UsageError("Cannot read a program from stdin with `--check`.".to_string())
        } else {
            CliAction::Check { path: first, tty }
        };
    }

    let prog_args = raw_args[at + 1..].to_vec();
    if evaluate {
        CliAction::Eval {
            program: first,
            args: prog_args,
            tty,
        }
    } else {
        CliAction::File {
            path: first,
            args: prog_args,
            tty,
        }
    }
}

/// `Read` adapter over `STDIN_FILENO` on Unix so OS errors such as `EBADF`
/// are returned instead of mapped to EOF by `std::io::stdin()`.
struct RawStdin;

impl Read for RawStdin {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        #[cfg(unix)]
        {
            loop {
                // SAFETY: `buf` is valid for `buf.len()` writable bytes.
                let n =
                    unsafe { libc::read(libc::STDIN_FILENO, buf.as_mut_ptr().cast(), buf.len()) };
                if n >= 0 {
                    return Ok(n as usize);
                }
                let err = io::Error::last_os_error();
                if err.kind() == io::ErrorKind::Interrupted {
                    continue;
                }
                return Err(err);
            }
        }
        #[cfg(not(unix))]
        {
            io::stdin().read(buf)
        }
    }
}

/// Why a text cannot be read from an input.
#[derive(Debug)]
enum ReadError {
    /// The input failed, or has too much text. The message says which.
    Failed(String),
    /// It is not well-formed UTF-8. The message has the location.
    Malformed(String),
}

impl ReadError {
    /// Gets the line which reports this for the input of the given name.
    fn into_line(self, path: &str) -> String {
        match self {
            Self::Failed(message) => format!("{}: {message}", flan::util::visible_of(path)),
            Self::Malformed(message) => message,
        }
    }
}

fn decode_source_utf8(bytes: Vec<u8>, path: &str) -> Result<String, ReadError> {
    match String::from_utf8(bytes) {
        Ok(s) => Ok(s),
        Err(e) => {
            let valid_up_to = e.utf8_error().valid_up_to();
            let valid_prefix = std::str::from_utf8(&e.as_bytes()[..valid_up_to]).unwrap_or("");
            let loc = SyntaxLocation::from_offset(valid_prefix, Some(&path.into()), valid_up_to);
            Err(ReadError::Malformed(format!(
                "{loc}: Invalid UTF-8 byte sequence at byte {valid_up_to}."
            )))
        }
    }
}

fn read_bounded_utf8_limit<R: Read>(
    mut reader: R,
    path: &str,
    max_units: usize,
) -> Result<String, ReadError> {
    let mut bytes = Vec::new();
    let mut chunk = [0u8; 64 * 1024];
    let mut utf16_units = 0usize;
    loop {
        let n = reader
            .read(&mut chunk)
            .map_err(|e| ReadError::Failed(io_failure_message("read", errno_code_of(&e), None)))?;
        if n == 0 {
            break;
        }
        let slice = &chunk[..n];
        for &b in slice {
            if (b & 0xc0) != 0x80 {
                utf16_units += 1 + usize::from(b >= 0xf0);
            }
        }
        if utf16_units > max_units {
            return Err(ReadError::Failed(format!(
                "Text too long: more than {max_units} UTF-16 code units."
            )));
        }
        bytes.extend_from_slice(slice);
    }
    decode_source_utf8(bytes, path)
}

/// Reads the text of an open file, and closes it. If it can't be closed, that's the failure,
/// unless something else was wrong before.
fn read_whole_file(file: File, path: &str) -> Result<String, ReadError> {
    let text = read_bounded_utf8_limit(&file, path, MAX_STRING_LENGTH)?;
    close_file(file).map_err(|e| ReadError::Failed(io_failure_message("close", e.code, None)))?;
    Ok(text)
}

fn read_program_file(path: &str) -> Result<(String, String), String> {
    if path == "-" {
        let text = read_bounded_utf8_limit(RawStdin, SOURCE_STDIN, MAX_STRING_LENGTH)
            .map_err(|e| e.into_line(SOURCE_STDIN))?;
        Ok((text, SOURCE_STDIN.to_string()))
    } else {
        let path = &program_path_of(path)?;
        let file = File::open(path).map_err(|e| {
            format!(
                "flan: {}: {}",
                flan::util::visible_of(path),
                io_failure_message("open", errno_code_of(&e), None)
            )
        })?;
        let text = read_whole_file(file, path).map_err(|e| e.into_line(path))?;
        Ok((text, path.to_string()))
    }
}

fn render_runtime_value(
    session: &Session,
    val: &RuntimeValue,
    palette: Option<Palette>,
    width: RenderWidth,
) -> Result<String, RuntimeError> {
    let rendered = if palette.is_none() && width.is_unlimited() {
        return session.stringify_debug_with_state(val, Layout::Indented);
    } else {
        let renderer = AnsiRenderer::new(palette.unwrap_or_default(), width)
            .expect("StreamStyles strips border when width is unlimited");
        let mut rendered = String::new();
        {
            let mut sink = renderer.start_rendering(|chunk| rendered.push_str(chunk));
            session.write_debug_with_state(val, Layout::Indented, &mut sink)?;
            sink.finish();
        }
        rendered
    };
    Ok(rendered)
}

fn render_ast_value(
    val: &flan::Value,
    palette: Option<Palette>,
    width: RenderWidth,
) -> Result<String, RuntimeError> {
    if palette.is_none() && width.is_unlimited() {
        return stringify_fval1(val, Layout::Indented, false);
    }

    let renderer = AnsiRenderer::new(palette.unwrap_or_default(), width)
        .expect("check_border already rejected border without width");
    let mut rendered = String::new();
    {
        let mut sink = renderer.start_rendering(|chunk| rendered.push_str(chunk));
        write_value(
            val,
            Layout::Indented,
            FormatMode::Fval1 { prefixed: false },
            &mut sink,
        )?;
        sink.finish();
    }
    Ok(rendered)
}

/// Gets the mode in which to parse the program which was read from a path, given that
/// as it's on the command line, `-` being stdin, and as the program's name.
fn mode_of_path(given: &str, path: &str) -> ParseMode {
    if given == "-" {
        ParseMode::Stdin
    } else if is_project_file(path) {
        ParseMode::Program
    } else {
        ParseMode::OtherFile
    }
}

fn run_debug_ast(
    input: &str,
    evaluate: bool,
    docs: bool,
    tty: &TtyOptions,
    stdout_facts: StreamFacts,
    env_map: &BTreeMap<String, String>,
    streams: &StandardStreams,
) -> u8 {
    let (text, source_path) = if evaluate {
        (input.to_string(), SOURCE_PROGRAM.to_string())
    } else {
        match read_program_file(input) {
            Ok(pair) => pair,
            Err(msg) => {
                return match streams.write_stderr_line(&msg) {
                    Ok(()) => 1,
                    Err(code) => code,
                };
            }
        }
    };

    let source_name = FlanStringAtom::from(source_path.as_str());

    let is_ast = is_fval1_ast_source(&text);
    let core_prog = if is_ast {
        let val = match parse_value(&text, Some(&source_name)) {
            Ok(v) => v,
            Err(e) => {
                let msg = e.to_string();
                return match streams.write_stderr_line(&msg) {
                    Ok(()) => 1,
                    Err(code) => code,
                };
            }
        };
        let program = program_from_value(&val).and_then(|program| {
            if evaluate {
                check_no_project(program, NotInProject::Eval)
            } else {
                match mode_of_path(input, &source_path) {
                    ParseMode::Stdin => check_no_project(program, NotInProject::Stdin),
                    ParseMode::OtherFile => check_no_project(program, NotInProject::OtherFile),
                    _ => Ok(program),
                }
            }
        });
        match program {
            Ok(p) => p,
            Err(e) => {
                let msg = format!("{}: {}", visible_of(&source_path), e.message);
                return match streams.write_stderr_line(&msg) {
                    Ok(()) => 1,
                    Err(code) => code,
                };
            }
        }
    } else {
        let extra_prelude = if evaluate {
            command_line_prelude_imports()
        } else {
            Vec::new()
        };
        let prelude_scope = prelude_scope_bindings(&extra_prelude);
        let empty_top = HashMap::new();
        let mode = if evaluate {
            ParseMode::Eval
        } else {
            mode_of_path(input, &source_path)
        };
        let opts = ParseOptions {
            keep_docs: docs,
            origin: Default::default(),
            bound_inside: None,
        };

        let program = match parse_program_with_options(
            &text,
            Some(&source_name),
            mode,
            &prelude_scope,
            &empty_top,
            opts,
        ) {
            Ok(p) => p,
            Err(e) => {
                let locator = LineLocator::new(&text);
                let msg = e.format_with_source(Some(&locator), Some(&source_name));
                return match streams.write_stderr_line(&msg) {
                    Ok(()) => 1,
                    Err(code) => code,
                };
            }
        };

        let core_prog = lower_program(&program, &extra_prelude, None);
        if let Err(e) = check_core_syntax(
            &core_prog,
            &text,
            Some(&source_name),
            CoreCheckOptions::default(),
            &[],
        ) {
            let locator = LineLocator::new(&text);
            let msg = e.format_with_source(Some(&locator), Some(&source_name));
            return match streams.write_stderr_line(&msg) {
                Ok(()) => 1,
                Err(code) => code,
            };
        }
        core_prog
    };
    let err_locator = (!is_ast).then(|| LineLocator::new(&text));
    let ast_value = match core_program_to_value(&core_prog) {
        Ok(v) => v,
        Err(e) => {
            let msg = format_runtime_error(&e, err_locator.as_ref(), Some(&source_name));
            return match streams.write_stderr_line(&msg) {
                Ok(()) => 1,
                Err(code) => code,
            };
        }
    };

    if let Err(why) = tty.check_border(stdout_facts.is_terminal, stdout_facts.columns, env_map) {
        let full = format!("flan: --tty: {why}\nTry `flan --help`.");
        return match streams.write_stderr_line(&full) {
            Ok(()) => 2,
            Err(code) => code,
        };
    }

    let width = tty.width_for(stdout_facts.is_terminal, stdout_facts.columns);
    let palette = tty.palette_for(
        stdout_facts.is_terminal,
        env_map,
        terminal::query_background,
    );

    let status = match render_ast_value(&ast_value, palette, width) {
        Ok(rendered) => {
            let mut line = rendered.into_bytes();
            line.push(b'\n');
            match streams.write_stdout_text(&line) {
                Ok(()) | Err(StreamWriteError::Interrupted) => RunStatus::Exit(0),
                Err(StreamWriteError::ReaderGone) => RunStatus::ReaderGone,
                Err(StreamWriteError::Failed { target, code }) => {
                    let msg = io_failure_message("write", code, target);
                    match streams.write_stderr_line(&msg) {
                        Ok(()) => RunStatus::Exit(WRITE_FAILED_STATUS),
                        Err(READER_GONE_STATUS) => RunStatus::ReaderGone,
                        Err(code) => RunStatus::Exit(code),
                    }
                }
            }
        }
        Err(e) => {
            let msg = format_runtime_error(&e, err_locator.as_ref(), Some(&source_name));
            match streams.write_stderr_line(&msg) {
                Ok(()) => RunStatus::Exit(1),
                Err(READER_GONE_STATUS) => RunStatus::ReaderGone,
                Err(code) => RunStatus::Exit(code),
            }
        }
    };
    streams.finish_run(status)
}

#[allow(clippy::too_many_arguments)]
fn run_batch(
    session: &mut Session,
    styles: &dyn StyleProvider,
    text: &str,
    source_path: &str,
    mode: ParseMode,
    print_result: bool,
    streams: &StandardStreams,
) -> u8 {
    let err_source = error_source_of(text, mode);
    let status = match session.eval(text, Some(source_path), mode) {
        Ok(Some(val)) if print_result => {
            if let Some(stdout_handle) = session.stdout_handle()
                && let Err(e) = stdout_handle.check_open()
            {
                let msg = session.format_error(&e, err_source, Some(source_path));
                write_batch_error(streams, &msg)
            } else {
                let (palette, width) = styles.stdout_style();
                match render_runtime_value(session, &val, palette, width) {
                    Ok(rendered) => {
                        let mut line = rendered.into_bytes();
                        line.push(b'\n');
                        match streams.write_stdout_text(&line) {
                            Ok(()) | Err(StreamWriteError::Interrupted) => RunStatus::Exit(0),
                            Err(StreamWriteError::ReaderGone) => RunStatus::ReaderGone,
                            Err(StreamWriteError::Failed { target, code }) => {
                                let msg = io_failure_message("write", code, target);
                                match streams.write_stderr_line(&msg) {
                                    Ok(()) => RunStatus::Exit(WRITE_FAILED_STATUS),
                                    Err(READER_GONE_STATUS) => RunStatus::ReaderGone,
                                    Err(code) => RunStatus::Exit(code),
                                }
                            }
                        }
                    }
                    Err(e) => {
                        let msg = session.format_runtime_error(&e, err_source, Some(source_path));
                        write_batch_error(streams, &msg)
                    }
                }
            }
        }
        Ok(_) => RunStatus::Exit(0),
        Err(EvalError::ReaderGone) => RunStatus::ReaderGone,
        Err(EvalError::Exit(code)) => RunStatus::Exit(code),
        Err(e) => {
            let locator = err_source.map(LineLocator::new);
            let msg = message_of(session.texts(), &e, locator.as_ref(), source_path);
            write_batch_error(streams, &msg)
        }
    };
    let unhandled = session.finish();
    let messages = unhandled.iter();
    let messages = messages.map(|e| session.format_error(e, err_source, Some(source_path)));
    streams.note_unhandled(messages.collect());
    streams.finish_run(status)
}

/// Gets the text in which to locate the errors of a program, given what it was read
/// from: there's none for an AST.
fn error_source_of(text: &str, mode: ParseMode) -> Option<&str> {
    let is_ast = matches!(
        mode,
        ParseMode::Program | ParseMode::OtherFile | ParseMode::Stdin | ParseMode::Eval
    ) && is_fval1_ast_source(text);
    (!is_ast).then_some(text)
}

/// Gets the message line for an error of a program, whose text `locator` is of.
fn message_of(
    texts: &SourceTexts,
    error: &EvalError,
    locator: Option<&LineLocator<'_>>,
    source_path: &str,
) -> String {
    let formatted = texts.format_error(error, locator, Some(source_path));
    if matches!(
        error,
        EvalError::Parse(ParseError::Runtime(re))
            if re.span().is_none()
                && re.problem().tag().as_ascii() == Some("core.problem.UnboundVariable@1")
    ) {
        format!("flan: {formatted}")
    } else {
        formatted
    }
}

/// Checks a program, with all of its modules, and writes a report of each problem.
fn run_check(
    session: &mut Session,
    text: &str,
    source_path: &str,
    mode: ParseMode,
    streams: &StandardStreams,
) -> u8 {
    // The same message twice is of the same thing.
    let reports: Rc<RefCell<Vec<String>>> = Rc::default();
    let noted = Rc::clone(&reports);
    // One locator is for every problem in the text.
    let locator = error_source_of(text, mode).map(|text| LineLocator::of_owned(text.to_string()));
    let path = source_path.to_string();
    let mut seen = HashSet::new();
    let count = session.check(
        text,
        Some(source_path),
        mode,
        Box::new(move |texts, error| {
            let message = message_of(texts, error, locator.as_ref(), &path);
            if seen.insert(message.clone()) {
                noted.borrow_mut().push(message);
            }
        }),
    );
    let mut status = RunStatus::Exit(u8::from(count != 0));
    for report in reports.borrow().iter() {
        status = write_batch_error(streams, report);
        if !matches!(status, RunStatus::Exit(1)) {
            break;
        }
    }
    let unhandled = session.finish();
    let messages = unhandled
        .iter()
        .map(|e| session.format_error(e, None, None));
    streams.note_unhandled(messages.collect());
    streams.finish_run(status)
}

fn write_batch_error(streams: &StandardStreams, msg: &str) -> RunStatus {
    match streams.write_stderr_line_of_its_own(msg) {
        Ok(()) => RunStatus::Exit(1),
        Err(READER_GONE_STATUS) => RunStatus::ReaderGone,
        Err(code) => RunStatus::Exit(code),
    }
}

/// Parses a single trimmed line as a session slash command (`^/([A-Za-z][A-Za-z0-9-]*)$`),
/// matching `FlanRepl.#COMMAND_PATTERN`.
fn parse_slash_command(trimmed: &str) -> Option<&str> {
    let name = trimmed.strip_prefix('/')?;
    let mut bytes = name.bytes();
    let first = bytes.next()?;
    if !first.is_ascii_alphabetic() {
        return None;
    }
    if bytes.all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        Some(name)
    } else {
        None
    }
}

fn write_session_error(
    streams: &StandardStreams,
    partial: &PartialLineFlag,
    message: &str,
) -> Result<(), u8> {
    if partial.is_partial() {
        partial.reset();
        if streams.write_stderr_line("") == Err(READER_GONE_STATUS) {
            return Err(READER_GONE_STATUS);
        }
    }
    if streams.write_stderr_line(message) == Err(READER_GONE_STATUS) {
        Err(READER_GONE_STATUS)
    } else {
        Ok(())
    }
}

#[derive(Clone, Copy)]
struct SessionMode {
    interactive_prompts: bool,
    both_tty: bool,
    is_dumb: bool,
    can_edit: bool,
    use_termios: bool,
    timed_stdin: bool,
    catch_interrupts: bool,
}

struct SessionDriver<'a> {
    streams: &'a StandardStreams,
    session: &'a mut Session,
    styles: &'a dyn StyleProvider,
    partial: &'a PartialLineFlag,
    mode: SessionMode,
    raw_guard: Option<terminal::RawModeGuard>,
    reader: InputReader,
    /// When to take what `reader` holds as typed, if nothing more is read.
    flush_at: Option<Instant>,
    entry: SessionEntry,
    decoder: Utf8StreamDecoder,
    pending_bytes: Vec<u8>,
    entry_num: usize,
    saw_sigint: bool,
    exit_code: Option<u8>,
}

impl<'a> SessionDriver<'a> {
    fn screen_size(&self) -> ScreenSize {
        if self.mode.use_termios {
            let (columns, rows) = terminal::stdout_size();
            ScreenSize { columns, rows }
        } else {
            ScreenSize::default()
        }
    }

    fn write_text(&mut self, text: &str) {
        if self.exit_code.is_some() || text.is_empty() {
            return;
        }
        if matches!(
            self.streams.write_stdout_text(text.as_bytes()),
            Err(StreamWriteError::ReaderGone)
        ) {
            self.exit_code = Some(READER_GONE_STATUS);
        }
    }

    fn enter_prompt_mode(&mut self) {
        if self.mode.use_termios && self.mode.can_edit && self.exit_code.is_none() {
            if self.raw_guard.is_none() {
                self.raw_guard = Some(terminal::enter_raw_mode());
            }
            terminal::enable_terminal_modes();
        }
    }

    fn leave_prompt_mode(&mut self) {
        if self.mode.use_termios && self.mode.can_edit {
            terminal::disable_terminal_modes();
            self.raw_guard = None;
        }
    }

    fn draw_entry(&mut self) {
        if !self.mode.interactive_prompts || self.exit_code.is_some() {
            return;
        }
        let size = self.screen_size();
        let mut out = String::new();
        self.entry.draw(size, &mut |s| out.push_str(s));
        self.write_text(&out);
    }

    fn finish_entry(&mut self, is_sent: bool) -> String {
        let size = self.screen_size();
        let mut out = String::new();
        let text = self.entry.next(is_sent, size, &mut |s| out.push_str(s));
        if self.mode.interactive_prompts {
            self.write_text(&out);
        }
        text
    }

    fn pull_pending<P: FnMut() -> Vec<u8>>(&mut self, take_pending: &mut P) {
        let extra = take_pending();
        if !extra.is_empty() {
            self.pending_bytes.extend_from_slice(&extra);
        }
    }

    fn evaluate_entry<P: FnMut() -> Vec<u8>>(&mut self, take_pending: &mut P) {
        let text = self.finish_entry(true);
        if self.exit_code.is_some() {
            return;
        }

        self.saw_sigint = false;
        self.leave_prompt_mode();

        self.partial.reset();
        let trimmed = js_trim(&text);
        if !trimmed.is_empty() {
            if let Some(cmd) = parse_slash_command(trimmed) {
                match cmd {
                    "exit" => {
                        self.exit_code = Some(0);
                        return;
                    }
                    "help" => {
                        let help = format!("{SESSION_HELP}\n");
                        self.write_text(&help);
                        if self.exit_code.is_some() {
                            return;
                        }
                    }
                    other => {
                        if write_session_error(
                            self.streams,
                            self.partial,
                            &format!("Unknown command: `/{other}`. Try `/help`."),
                        )
                        .is_err()
                        {
                            self.exit_code = Some(READER_GONE_STATUS);
                            return;
                        }
                    }
                }
            } else {
                self.entry_num += 1;
                if let Err(code) = eval_session_entry(
                    self.session,
                    self.styles,
                    &text,
                    self.entry_num,
                    self.streams,
                    self.partial,
                    self.mode.catch_interrupts,
                ) {
                    self.exit_code = Some(code);
                    return;
                }
                // These are what no call told the entry of.
                let path = source_entry(self.entry_num);
                for error in self.session.take_unhandled_errors() {
                    let message = self.session.format_error(&error, Some(&text), Some(&path));
                    if write_session_error(self.streams, self.partial, &message).is_err() {
                        self.exit_code = Some(READER_GONE_STATUS);
                        return;
                    }
                }
                if self.end_if_stream_closed() {
                    return;
                }
            }
        }

        self.enter_prompt_mode();
        if self.mode.catch_interrupts {
            let _ = terminal::take_sigint();
        }
        self.pull_pending(take_pending);
        if self.mode.both_tty && self.partial.is_partial() {
            self.write_text("\n");
            self.partial.reset();
        }
    }

    fn end_if_stream_closed(&mut self) -> bool {
        let stdin_closed = self.session.stdin_handle().is_some_and(|s| s.is_closed());
        let stdout_closed = self.session.stdout_handle().is_some_and(|s| s.is_closed());
        let stderr_closed = self.session.stderr_handle().is_some_and(|s| s.is_closed());
        if !stdin_closed && !stdout_closed && !stderr_closed {
            return false;
        }
        if !stderr_closed {
            let clause = match (stdin_closed, stdout_closed) {
                (true, true) => "`stdin` and `stdout` are",
                (true, false) => "`stdin` is",
                (false, true) => "`stdout` is",
                (false, false) => unreachable!("at least one standard stream is closed"),
            };
            let msg = format!(
                "Exiting: Flan's interactive mode requires all of `stdin`, `stdout`, and `stderr` to be open. {clause} now closed."
            );
            if write_session_error(self.streams, self.partial, &msg).is_err() {
                self.exit_code = Some(READER_GONE_STATUS);
                return true;
            }
        }
        self.exit_code = Some(1);
        true
    }

    fn suspend_session(&mut self) {
        if !self.mode.use_termios || !self.mode.can_edit {
            return;
        }
        let size = self.screen_size();
        let mut out = String::new();
        self.entry.leave(size, &mut |s| out.push_str(s));
        if self.mode.interactive_prompts {
            self.write_text(&out);
        }
        if self.exit_code.is_some() {
            return;
        }
        self.leave_prompt_mode();
        terminal::suspend_process();
        self.enter_prompt_mode();
    }

    fn interrupt_entry(&mut self) {
        let is_hinted = self.saw_sigint;
        self.saw_sigint = self.entry.is_empty();
        let _ = self.finish_entry(false);
        if self.exit_code.is_some() || !self.saw_sigint {
            return;
        }
        if is_hinted {
            self.exit_code = Some(0);
        } else {
            self.write_text(SIGINT_HINT);
        }
    }

    fn on_keys<P: FnMut() -> Vec<u8>>(&mut self, keys: Vec<KeyEvent>, take_pending: &mut P) {
        for key in keys {
            let mut out = String::new();
            let action = self.entry.apply(key, &mut |s| out.push_str(s));
            if self.mode.interactive_prompts {
                self.write_text(&out);
            }
            if self.exit_code.is_some() {
                return;
            }
            match action {
                Some(KeyAction::End) => {
                    let _ = self.finish_entry(false);
                    if self.exit_code.is_none() {
                        self.exit_code = Some(0);
                    }
                }
                Some(KeyAction::Enter) => {
                    self.evaluate_entry(take_pending);
                }
                Some(KeyAction::Interrupt) => {
                    self.interrupt_entry();
                }
                Some(KeyAction::Suspend) => {
                    self.suspend_session();
                }
                None => {}
            }
            if self.exit_code.is_some() {
                return;
            }
        }
        self.draw_entry();
    }

    fn on_bytes<P: FnMut() -> Vec<u8>>(&mut self, bytes: &[u8], take_pending: &mut P) {
        let decoded = self.decoder.write(bytes);
        let keys = self.reader.read(&decoded);
        self.on_keys(keys, take_pending);
        self.set_flush_at();
    }

    /// Takes what `reader` holds as typed.
    fn flush_reader<P: FnMut() -> Vec<u8>>(&mut self, take_pending: &mut P) {
        let keys = self.reader.flush();
        self.on_keys(keys, take_pending);
        self.set_flush_at();
    }

    fn set_flush_at(&mut self) {
        let timeout = self.reader.flush_timeout();
        self.flush_at = timeout.map(|timeout| Instant::now() + timeout);
    }

    /// Handles bytes typed in raw mode while asking for the background color
    /// at startup of a line-mode (`TERM=dumb`) session: any signal key acts as
    /// if typed at the prompt.
    fn on_typed_early<P: FnMut() -> Vec<u8>>(&mut self, bytes: &[u8], take_pending: &mut P) {
        let mut from = 0usize;
        for (at, &b) in bytes.iter().enumerate() {
            if self.exit_code.is_some() {
                return;
            }
            if let Some(sig) = terminal::signal_of_key(b) {
                if at > from {
                    self.on_bytes(&bytes[from..at], take_pending);
                    if self.exit_code.is_some() {
                        return;
                    }
                }
                from = at + 1;
                match sig {
                    terminal::SignalKey::Interrupt => {
                        self.interrupt_entry();
                        if self.exit_code.is_none() {
                            self.draw_entry();
                        }
                    }
                    terminal::SignalKey::Quit => {
                        if self.mode.both_tty {
                            terminal::quit_process_group();
                        }
                    }
                    terminal::SignalKey::Suspend => {
                        if self.mode.both_tty {
                            terminal::suspend_process();
                        }
                    }
                }
            }
        }
        if self.exit_code.is_none() && from < bytes.len() {
            self.on_bytes(&bytes[from..], take_pending);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn run_session<R: Read, F: FnMut() -> bool, P: FnMut() -> Vec<u8>>(
    stdin: &mut R,
    streams: &StandardStreams,
    session: &mut Session,
    styles: &dyn StyleProvider,
    partial: &PartialLineFlag,
    mode: SessionMode,
    mut check_sigint: F,
    mut take_pending: P,
) -> u8 {
    // Install fatal termios restoration handlers before entering raw mode so
    // any terminating signal arriving before, during, or right after
    // `styles.warm()` still restores `stdin` (and `/dev/tty` if a query is in
    // flight) with no unguarded window. Enter raw mode before `styles.warm()`
    // so the controlling terminal never briefly returns to `ECHO` between the
    // OSC 11 query finishing and the first prompt.
    let raw_guard = if mode.use_termios && mode.can_edit {
        terminal::install_fatal_termios_handlers();
        let guard = terminal::enter_raw_mode();
        terminal::install_sigwinch_handler();
        Some(guard)
    } else {
        None
    };

    styles.warm();
    if mode.use_termios {
        terminal::install_session_signal_handlers(true);
    }

    if mode.interactive_prompts {
        let new_line_hint = if mode.can_edit {
            "Opt-Enter for a new line, "
        } else {
            ""
        };
        let banner = format!("flan {VERSION} ({new_line_hint}/exit to exit)\n");
        if matches!(
            streams.write_stdout_text(banner.as_bytes()),
            Err(StreamWriteError::ReaderGone)
        ) {
            drop(raw_guard);
            if mode.use_termios && mode.can_edit {
                terminal::finalize_session_termios();
            }
            return READER_GONE_STATUS;
        }
    }

    let reader = if mode.can_edit {
        InputReader::Raw(KeyReader::new())
    } else {
        InputReader::Line(LineReader::new())
    };
    let entry = if mode.can_edit {
        SessionEntry::Raw(EntryEditor::new())
    } else {
        SessionEntry::Line(LineEntry::new(!mode.is_dumb))
    };

    let mut driver = SessionDriver {
        streams,
        session,
        styles,
        partial,
        mode,
        raw_guard,
        reader,
        flush_at: None,
        entry,
        decoder: Utf8StreamDecoder::new(),
        pending_bytes: Vec::new(),
        entry_num: 0,
        saw_sigint: false,
        exit_code: None,
    };

    driver.enter_prompt_mode();
    driver.draw_entry();
    let early = take_pending();
    if !early.is_empty() {
        if !mode.can_edit && mode.is_dumb {
            driver.on_typed_early(&early, &mut take_pending);
        } else {
            driver.pending_bytes.extend_from_slice(&early);
        }
    }

    let mut buf = [0u8; 4096];
    while driver.exit_code.is_none() {
        if !driver.pending_bytes.is_empty() {
            let bytes = std::mem::take(&mut driver.pending_bytes);
            driver.on_bytes(&bytes, &mut take_pending);
            continue;
        }

        if mode.timed_stdin {
            let flush_at = driver.flush_at;
            let timeout = flush_at.map(|at| at.saturating_duration_since(Instant::now()));
            match terminal::wait_prompt_event(timeout, mode.can_edit) {
                terminal::WaitPromptEvent::Timeout => {
                    driver.flush_reader(&mut take_pending);
                    continue;
                }
                terminal::WaitPromptEvent::Resize => {
                    if mode.can_edit {
                        driver.draw_entry();
                    }
                    continue;
                }
                terminal::WaitPromptEvent::Sigint => {
                    if check_sigint() && !mode.can_edit {
                        driver.interrupt_entry();
                        if driver.exit_code.is_none() {
                            driver.draw_entry();
                        }
                    }
                    continue;
                }
                terminal::WaitPromptEvent::Readable | terminal::WaitPromptEvent::Error => {}
            }
        }

        match stdin.read(&mut buf) {
            Ok(0) => {
                let tail = driver.decoder.finish();
                if !tail.is_empty() {
                    let keys = driver.reader.read(&tail);
                    driver.on_keys(keys, &mut take_pending);
                }
                if driver.exit_code.is_none() {
                    driver.flush_reader(&mut take_pending);
                }
                if driver.exit_code.is_none() && !driver.entry.is_empty() {
                    driver.evaluate_entry(&mut take_pending);
                }
                if driver.exit_code.is_none() {
                    if mode.both_tty {
                        let _ = driver.finish_entry(false);
                    }
                    if driver.exit_code.is_none() {
                        driver.exit_code = Some(0);
                    }
                }
                break;
            }
            Ok(n) => {
                driver.on_bytes(&buf[..n], &mut take_pending);
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {
                if check_sigint() && !mode.can_edit {
                    driver.interrupt_entry();
                    if driver.exit_code.is_none() {
                        driver.draw_entry();
                    }
                } else if mode.can_edit && terminal::drain_sigwinch() {
                    driver.draw_entry();
                }
            }
            Err(e) => {
                if streams.write_stderr_line(&format!("flan: {e}")) == Err(READER_GONE_STATUS) {
                    driver.exit_code = Some(READER_GONE_STATUS);
                } else {
                    driver.exit_code = Some(1);
                }
                break;
            }
        }
    }

    let mut exit_code = driver.exit_code.unwrap_or(0);
    driver.leave_prompt_mode();
    for error in driver.session.finish() {
        exit_code = CLOSE_FAILED_STATUS;
        if streams.is_reader_gone() {
            break;
        }
        let message = driver.session.format_error(&error, None, None);
        let _ = write_session_error(streams, partial, &message);
    }
    if mode.use_termios && mode.can_edit {
        terminal::finalize_session_termios();
    }
    exit_code
}

/// Soft flush threshold for streaming interactive result printing (flushed at
/// newline boundaries so ANSI SGR spans stay balanced across chunks).
const RESULT_LINE_FLUSH_BYTES: usize = 4096;

/// Hard flush cap for streaming interactive result printing on very long lines
/// without newlines.
const RESULT_HARD_FLUSH_BYTES: usize = 65_536;

struct StreamingResultSink<'a> {
    streams: &'a StandardStreams,
    buf: String,
    stopped: Rc<Cell<bool>>,
    interrupted: bool,
    write_err: Option<StreamWriteError>,
    catch_interrupts: bool,
}

impl<'a> StreamingResultSink<'a> {
    fn new(streams: &'a StandardStreams, stopped: Rc<Cell<bool>>, catch_interrupts: bool) -> Self {
        Self {
            streams,
            buf: String::new(),
            stopped,
            interrupted: false,
            write_err: None,
            catch_interrupts,
        }
    }

    fn check_interrupt(&mut self) -> bool {
        if self.catch_interrupts && terminal::is_io_interrupted() {
            self.interrupted = true;
            self.stopped.set(true);
            self.buf.clear();
            true
        } else {
            false
        }
    }

    fn push_str(&mut self, text: &str) {
        if self.stopped.get() || self.check_interrupt() {
            return;
        }
        self.buf.push_str(text);
        if (text.ends_with('\n') && self.buf.len() >= RESULT_LINE_FLUSH_BYTES)
            || self.buf.len() >= RESULT_HARD_FLUSH_BYTES
        {
            self.flush();
        }
    }

    fn flush(&mut self) {
        if self.stopped.get() || self.check_interrupt() || self.buf.is_empty() {
            return;
        }
        let res = if self.catch_interrupts {
            self.streams
                .write_stdout_text_interruptible(self.buf.as_bytes())
        } else {
            self.streams.write_stdout_text(self.buf.as_bytes())
        };
        self.buf.clear();
        match res {
            Ok(()) => {}
            Err(StreamWriteError::Interrupted) => {
                self.interrupted = true;
                self.stopped.set(true);
            }
            Err(e) => {
                self.write_err = Some(e);
                self.stopped.set(true);
            }
        }
    }
}

impl OutputSink for StreamingResultSink<'_> {
    fn emit(&mut self, _kind: SpanKind, text: &str) {
        self.push_str(text);
    }

    fn newline(&mut self, indent: &str) {
        self.push_str("\n");
        self.push_str(indent);
    }

    fn should_stop(&self) -> bool {
        self.stopped.get() || (self.catch_interrupts && terminal::is_io_interrupted())
    }
}

struct StoppableResultSink<'a, S: OutputSink> {
    inner: &'a mut S,
    stopped: Rc<Cell<bool>>,
    catch_interrupts: bool,
}

impl<S: OutputSink> OutputSink for StoppableResultSink<'_, S> {
    fn emit(&mut self, kind: SpanKind, text: &str) {
        if !self.should_stop() {
            self.inner.emit(kind, text);
        }
    }

    fn newline(&mut self, indent: &str) {
        if !self.should_stop() {
            self.inner.newline(indent);
        }
    }

    fn should_stop(&self) -> bool {
        self.stopped.get()
            || (self.catch_interrupts && terminal::is_io_interrupted())
            || self.inner.should_stop()
    }
}

enum PrintResultOutcome {
    Ok,
    Interrupted,
    Runtime(RuntimeError),
    Write(StreamWriteError),
}

fn stream_session_result(
    session: &Session,
    val: &RuntimeValue,
    palette: Option<Palette>,
    width: RenderWidth,
    streams: &StandardStreams,
    catch_interrupts: bool,
) -> PrintResultOutcome {
    let stopped = Rc::new(Cell::new(false));
    let mut batch = StreamingResultSink::new(streams, Rc::clone(&stopped), catch_interrupts);

    let res = if palette.is_none() && width.is_unlimited() {
        let r = session.write_debug_with_state(val, Layout::Indented, &mut batch);
        if r.is_ok() && !batch.should_stop() {
            batch.push_str("\n");
        }
        r
    } else {
        let renderer = AnsiRenderer::new(palette.unwrap_or_default(), width)
            .expect("StreamStyles strips border when width is unlimited");
        let r = {
            let mut rendering = renderer.start_rendering(|chunk| batch.push_str(chunk));
            let mut sink = StoppableResultSink {
                inner: &mut rendering,
                stopped: Rc::clone(&stopped),
                catch_interrupts,
            };
            let r = session.write_debug_with_state(val, Layout::Indented, &mut sink);
            if r.is_ok() && !sink.should_stop() {
                rendering.finish();
            }
            r
        };
        if r.is_ok() && !batch.should_stop() {
            batch.push_str("\n");
        }
        r
    };

    batch.flush();
    if batch.interrupted || (catch_interrupts && terminal::is_io_interrupted()) {
        PrintResultOutcome::Interrupted
    } else if let Some(err) = batch.write_err {
        PrintResultOutcome::Write(err)
    } else if let Err(err) = res {
        PrintResultOutcome::Runtime(err)
    } else {
        PrintResultOutcome::Ok
    }
}

fn eval_session_entry(
    session: &mut Session,
    styles: &dyn StyleProvider,
    text: &str,
    entry_num: usize,
    streams: &StandardStreams,
    partial: &PartialLineFlag,
    catch_interrupts: bool,
) -> Result<(), u8> {
    let path = source_entry(entry_num);
    let scope = terminal::InterruptScope::enter(catch_interrupts);
    let eval_res = session.eval(text, Some(&path), ParseMode::Repl);
    match eval_res {
        Ok(Some(val)) => {
            if let Some(stdout_handle) = session.stdout_handle()
                && let Err(e) = stdout_handle.check_open()
            {
                drop(scope);
                let msg = session.format_error(&e, Some(text), Some(&path));
                return write_session_error(streams, partial, &msg);
            }
            let (palette, width) = styles.stdout_style();
            let outcome =
                stream_session_result(session, &val, palette, width, streams, catch_interrupts);
            drop(scope);
            match outcome {
                PrintResultOutcome::Ok => Ok(()),
                PrintResultOutcome::Interrupted => {
                    write_session_error(streams, partial, "Interrupted while printing.")
                }
                PrintResultOutcome::Write(StreamWriteError::ReaderGone) => Err(READER_GONE_STATUS),
                PrintResultOutcome::Write(StreamWriteError::Interrupted) => {
                    write_session_error(streams, partial, "Interrupted while printing.")
                }
                PrintResultOutcome::Write(StreamWriteError::Failed { target, code }) => {
                    write_session_error(
                        streams,
                        partial,
                        &io_failure_message("write", code, target),
                    )
                }
                PrintResultOutcome::Runtime(e) => {
                    let msg = session.format_runtime_error(&e, Some(text), Some(&path));
                    write_session_error(streams, partial, &msg)
                }
            }
        }
        Ok(None) => {
            drop(scope);
            Ok(())
        }
        Err(EvalError::ReaderGone) => {
            drop(scope);
            Err(READER_GONE_STATUS)
        }
        Err(EvalError::Exit(code)) => {
            drop(scope);
            Err(code)
        }
        Err(e) => {
            drop(scope);
            let msg = session.format_error(&e, Some(text), Some(&path));
            write_session_error(streams, partial, &msg)?;
            if e.ends_run() {
                write_session_error(
                    streams,
                    partial,
                    "Note: Checkpoint restored from before this entry.",
                )?;
            }
            Ok(())
        }
    }
}

fn main() -> ExitCode {
    run_cli(run)
}

/// Does all that a command line asks for, and returns the exit status.
fn run() -> u8 {
    let facts = ProcessFacts::detect();
    let stdin_is_tty = facts.stdin_is_tty;
    let stdout_facts = facts.stdout_facts;
    let stderr_facts = facts.stderr_facts;
    let action = parse_cli(facts.cli_args(), stdin_is_tty);
    let raw_argv = facts.argv;
    let env_map = facts.env;

    match action {
        CliAction::Help => {
            let streams = StandardStreams::process(true, None);
            let msg = format!("{}\n", usage_text());
            let code = match streams.write_stdout_text(msg.as_bytes()) {
                Ok(()) | Err(StreamWriteError::Interrupted) => RunStatus::Exit(0),
                Err(StreamWriteError::ReaderGone) => RunStatus::ReaderGone,
                Err(StreamWriteError::Failed { target, code }) => {
                    match streams.write_stderr_line(&io_failure_message("write", code, target)) {
                        Ok(()) => RunStatus::Exit(WRITE_FAILED_STATUS),
                        Err(READER_GONE_STATUS) => RunStatus::ReaderGone,
                        Err(code) => RunStatus::Exit(code),
                    }
                }
            };
            streams.finish_run(code)
        }
        CliAction::Version => {
            let streams = StandardStreams::process(true, None);
            let msg = format!("flan {VERSION}\n");
            let code = match streams.write_stdout_text(msg.as_bytes()) {
                Ok(()) | Err(StreamWriteError::Interrupted) => RunStatus::Exit(0),
                Err(StreamWriteError::ReaderGone) => RunStatus::ReaderGone,
                Err(StreamWriteError::Failed { target, code }) => {
                    match streams.write_stderr_line(&io_failure_message("write", code, target)) {
                        Ok(()) => RunStatus::Exit(WRITE_FAILED_STATUS),
                        Err(READER_GONE_STATUS) => RunStatus::ReaderGone,
                        Err(code) => RunStatus::Exit(code),
                    }
                }
            };
            streams.finish_run(code)
        }
        CliAction::UsageError(msg) => {
            let streams = StandardStreams::process(false, None);
            let full = format!("flan: {msg}\nTry `flan --help`.");
            let status = match streams.write_stderr_line(&full) {
                Ok(()) => 2,
                Err(code) => code,
            };
            streams.end(status)
        }
        CliAction::DebugAst {
            input,
            evaluate,
            docs,
            tty,
        } => {
            let streams = StandardStreams::process(true, None);
            let status = run_debug_ast(
                &input,
                evaluate,
                docs,
                &tty,
                stdout_facts,
                &env_map,
                &streams,
            );
            streams.end(status)
        }
        CliAction::Eval { program, args, tty } => {
            let streams = StandardStreams::process(true, None).with_batch_partial(
                stdout_facts.is_terminal,
                stderr_facts.is_terminal,
                tty.is_terminal(true),
            );
            let styles = make_stream_styles(tty, env_map.clone(), stdout_facts, stderr_facts);
            let mut session = make_session(
                stdin_is_tty,
                false,
                stdout_facts,
                stderr_facts,
                &streams,
                Arc::clone(&styles),
                args,
                raw_argv,
                env_map,
            );
            run_batch(
                &mut session,
                styles.as_ref(),
                &program,
                SOURCE_PROGRAM,
                ParseMode::Eval,
                true,
                &streams,
            )
        }
        action @ (CliAction::Check { .. } | CliAction::File { .. }) => {
            let (path, args, tty, check) = match action {
                CliAction::File { path, args, tty } => (path, args, tty, false),
                CliAction::Check { path, tty } => (path, Vec::new(), tty, true),
                _ => unreachable!("just matched"),
            };
            let streams = StandardStreams::process(true, None).with_batch_partial(
                stdout_facts.is_terminal,
                stderr_facts.is_terminal,
                tty.is_terminal(true),
            );
            let stdin_closed = path == "-";
            match read_program_file(&path) {
                Ok((text, source_path)) => {
                    let styles =
                        make_stream_styles(tty, env_map.clone(), stdout_facts, stderr_facts);
                    let mut session = make_session(
                        stdin_is_tty,
                        stdin_closed,
                        stdout_facts,
                        stderr_facts,
                        &streams,
                        Arc::clone(&styles),
                        args,
                        raw_argv,
                        env_map,
                    );
                    if path != "-" {
                        session.set_project_host(Rc::new(ProjectFiles::new(&source_path)));
                    }
                    let mode = mode_of_path(&path, &source_path);
                    if check {
                        return run_check(&mut session, &text, &source_path, mode, &streams);
                    }
                    run_batch(
                        &mut session,
                        styles.as_ref(),
                        &text,
                        &source_path,
                        mode,
                        false,
                        &streams,
                    )
                }
                Err(msg) => {
                    let status = match streams.write_stderr_line(&msg) {
                        Ok(()) => 1,
                        Err(code) => code,
                    };
                    streams.end(status)
                }
            }
        }
        CliAction::Interactive { tty } => {
            let both_tty = stdin_is_tty && stdout_facts.is_terminal;
            // A dumb terminal can only print, so it stays in line mode, and
            // edits each line itself.
            let is_dumb = both_tty && env_map.get("TERM").is_some_and(|t| t == "dumb");
            let can_edit = both_tty && !is_dumb;
            let styles = make_stream_styles(tty, env_map.clone(), stdout_facts, stderr_facts);
            if !can_edit {
                let _keys_guard = terminal::QueryKeysAsInputGuard::enter(is_dumb);
                styles.warm();
                drop(_keys_guard);
                terminal::install_session_signal_handlers(both_tty);
            }
            let partial = PartialLineFlag::default();
            let streams = StandardStreams::process(false, Some(partial.clone()));
            let mut session = make_session(
                stdin_is_tty,
                false,
                stdout_facts,
                stderr_facts,
                &streams,
                Arc::clone(&styles),
                Vec::new(),
                raw_argv,
                env_map,
            );
            if both_tty {
                session
                    .set_interrupt_source(Some(InterruptSource::Static(terminal::sigint_flag())));
            }
            let mut stdin = terminal::RawStdin;
            let status = run_session(
                &mut stdin,
                &streams,
                &mut session,
                styles.as_ref(),
                &partial,
                SessionMode {
                    interactive_prompts: true,
                    both_tty,
                    is_dumb,
                    can_edit,
                    use_termios: can_edit,
                    timed_stdin: stdin_is_tty,
                    catch_interrupts: both_tty,
                },
                terminal::take_sigint,
                terminal::take_terminal_input,
            );
            streams.end(status)
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::io::{self, Cursor, Read};
    use std::sync::{Arc, Mutex};

    use flan::exec::{EmptyByteSource, NoFileOpener, StreamWriteError};
    use flan::tty::{StreamFacts, StreamStyles, TtyOptions};
    use flan::{HostGrants, ParseMode, Session};

    use super::{
        CliAction, PartialLineFlag, SESSION_HELP, SIGINT_HINT, SessionMode, StandardStreams,
        StyleProvider, VERSION, decode_source_utf8, js_trim, parse_cli, parse_slash_command,
        parse_tty_option, read_bounded_utf8_limit, read_program_file, run_batch, run_check,
        run_session,
    };
    use flan_host::streams::RawFdIo;

    #[derive(Clone, Default)]
    struct SharedIoState {
        stdout: Vec<u8>,
        stderr: Vec<u8>,
    }

    struct SharedIo(Arc<Mutex<SharedIoState>>);

    impl RawFdIo for SharedIo {
        fn write_fd(&mut self, fd: i32, bytes: &[u8]) -> Result<(), StreamWriteError> {
            let mut st = self.0.lock().unwrap();
            if fd == 1 {
                st.stdout.extend_from_slice(bytes);
            } else {
                st.stderr.extend_from_slice(bytes);
            }
            Ok(())
        }
    }

    fn s(args: &[&str]) -> Vec<String> {
        args.iter().map(|x| (*x).to_string()).collect()
    }

    fn plain_styles() -> Arc<dyn StyleProvider> {
        Arc::new(Mutex::new(StreamStyles::new(
            TtyOptions::none(),
            BTreeMap::new(),
            StreamFacts::default(),
            StreamFacts::default(),
            || None,
        )))
    }

    fn test_streams_with_styles(
        hold_stdout: bool,
        partial: Option<PartialLineFlag>,
        styles: Arc<dyn StyleProvider>,
    ) -> (StandardStreams, Arc<Mutex<SharedIoState>>, Session) {
        let state = Arc::new(Mutex::new(SharedIoState::default()));
        let streams =
            StandardStreams::with_io(Box::new(SharedIo(state.clone())), hold_stdout, partial);
        let session = Session::with_grants(HostGrants {
            stdin_source: Box::new(EmptyByteSource),
            stdin_is_tty: false,
            stdin_closed: false,
            file_opener: Arc::new(NoFileOpener),
            stdout_writer: streams.stdout_grant_styled(Arc::clone(&styles)),
            stdout_is_tty: false,
            stdout_cols: None,
            stderr_writer: streams.stderr_grant_styled(styles),
            stderr_is_tty: false,
            stderr_cols: None,
            terminal: None,
            args: Vec::new(),
            argv: s(&["flan"]),
            env: BTreeMap::new(),
        });
        (streams, state, session)
    }

    fn test_streams(
        hold_stdout: bool,
        partial: Option<PartialLineFlag>,
    ) -> (StandardStreams, Arc<Mutex<SharedIoState>>, Session) {
        let state = Arc::new(Mutex::new(SharedIoState::default()));
        let streams =
            StandardStreams::with_io(Box::new(SharedIo(state.clone())), hold_stdout, partial);
        let session = Session::with_grants(HostGrants {
            stdin_source: Box::new(EmptyByteSource),
            stdin_is_tty: false,
            stdin_closed: false,
            file_opener: Arc::new(NoFileOpener),
            stdout_writer: streams.stdout_grant(),
            stdout_is_tty: false,
            stdout_cols: None,
            stderr_writer: streams.stderr_grant(),
            stderr_is_tty: false,
            stderr_cols: None,
            terminal: None,
            args: Vec::new(),
            argv: s(&["flan"]),
            env: BTreeMap::new(),
        });
        (streams, state, session)
    }

    #[test]
    fn parses_cli_flags_and_usage_errors() {
        assert_eq!(VERSION, "0.3.0");
        assert!(matches!(parse_cli(&s(&["--help"]), false), CliAction::Help));
        assert!(matches!(
            parse_cli(&s(&["--version"]), false),
            CliAction::Version
        ));
        assert!(matches!(
            parse_cli(&s(&[]), true),
            CliAction::Interactive { .. }
        ));
        assert!(matches!(
            parse_cli(&s(&[]), false),
            CliAction::UsageError(m) if m.contains("Missing program path")
        ));
        assert!(matches!(
            parse_cli(&s(&["--debug-ast"]), false),
            CliAction::UsageError(m) if m == "`--debug-ast` needs a program."
        ));
        assert!(matches!(
            parse_cli(&s(&["--tty=none", "--debug-ast"]), false),
            CliAction::UsageError(m) if m == "`--debug-ast` needs a program."
        ));
        assert!(matches!(
            parse_cli(&s(&["--tty=none", "--debug-ast"]), true),
            CliAction::UsageError(m) if m == "`--debug-ast` needs a program."
        ));
        assert!(matches!(
            parse_cli(&s(&["--tty=a", "--tty=b", "x"]), false),
            CliAction::UsageError(m) if m.starts_with("--tty: ") && m.contains("`a`")
        ));
        assert!(matches!(
            parse_cli(&s(&["--tty=none", "--tty=none", "x"]), false),
            CliAction::UsageError(m) if m == "Cannot repeat `--tty`."
        ));
        assert!(matches!(
            parse_cli(&s(&["--tty=@", "--eval", "1"]), false),
            CliAction::UsageError(m) if m == "`--tty` needs a path after `@`."
        ));
        assert!(matches!(
            parse_cli(&s(&["--tty=none", "--debug-ast", "--eval", "1"]), false),
            CliAction::DebugAst {
                ref input,
                evaluate: true,
                docs: false,
                ..
            } if input == "1"
        ));
        assert!(matches!(
            parse_cli(&s(&["--debug-ast=docs", "prog.flan"]), false),
            CliAction::DebugAst {
                ref input,
                evaluate: false,
                docs: true,
                ..
            } if input == "prog.flan"
        ));
        assert!(matches!(
            parse_cli(&s(&["--debug-ast=docs", "--debug-ast", "prog.flan"]), false),
            CliAction::DebugAst {
                evaluate: false,
                docs: false,
                ..
            }
        ));
        assert!(matches!(
            parse_cli(&s(&["--eval"]), false),
            CliAction::UsageError(m) if m == "`--eval` needs a program."
        ));
        assert!(matches!(
            parse_cli(&s(&["--eval=1", "1"]), false),
            CliAction::UsageError(m) if m == "`--eval` takes no value."
        ));
        for (args, message) in [
            (vec!["--check"], "`--check` needs a program."),
            (vec!["--check=1", "p"], "`--check` takes no value."),
            (vec!["--help=foo"], "`--help` takes no value."),
            (vec!["--help="], "`--help` takes no value."),
            (vec!["--version=foo"], "`--version` takes no value."),
            (
                vec!["--check", "-"],
                "Cannot read a program from stdin with `--check`.",
            ),
            (
                vec!["--eval", "--check"],
                "Cannot combine `--check` with `--eval`.",
            ),
            (
                vec!["--check", "--debug-ast", "p"],
                "Cannot combine `--check` with `--debug-ast`.",
            ),
        ] {
            for stdin_is_tty in [false, true] {
                assert!(matches!(
                    parse_cli(&s(&args), stdin_is_tty),
                    CliAction::UsageError(m) if m == message
                ));
            }
        }
        assert!(matches!(
            parse_cli(&s(&["--check", "p", "--eval"]), false),
            CliAction::Check { path, .. } if path == "p"
        ));
        assert!(matches!(
            parse_cli(&s(&["--bogus"]), false),
            CliAction::UsageError(m) if m == "Unknown option: --bogus"
        ));
        assert!(matches!(
            parse_cli(&s(&["--eval", "--", "-1", "arg1"]), false),
            CliAction::Eval { program, args, .. } if program == "-1" && args == s(&["arg1"])
        ));
        assert!(matches!(
            parse_cli(&s(&["-", "z"]), false),
            CliAction::File { path, args, .. } if path == "-" && args == s(&["z"])
        ));
        assert!(matches!(
            parse_cli(&s(&["--tty=@-", "--eval", "1"]), false),
            CliAction::UsageError(m) if m == "Cannot read `--tty` from stdin."
        ));
        assert!(matches!(
            parse_cli(&s(&["--tty=none", "--tty=none", "--eval", "1"]), false),
            CliAction::UsageError(m) if m == "Cannot repeat `--tty`."
        ));
    }

    #[test]
    fn checks_a_program_and_reports_the_same_thing_once() {
        for (text, status, reports) in [
            ("stdout.printStr(\"x\")", 0, ""),
            (
                "import { a: x, a: y } from core:base\n[x, y]\nnope",
                1,
                "p.flan:3:1-4: Unbound variable: `nope`.\n\
                 p.flan:1:1-36: Cannot import `a` from `core:base`: it has no `a`.\n",
            ),
        ] {
            let (streams, state, mut session) = test_streams(true, None);
            let code = run_check(&mut session, text, "p.flan", ParseMode::OtherFile, &streams);
            let state = state.lock().unwrap();
            assert_eq!(code, status);
            assert!(state.stdout.is_empty());
            assert_eq!(String::from_utf8(state.stderr.clone()).unwrap(), reports);
        }
    }

    #[test]
    fn runs_eval_program_and_reports_utf8_and_directory_read_errors() {
        let styles = plain_styles();
        let (streams, state, mut session) = test_streams(true, None);
        let code = run_batch(
            &mut session,
            styles.as_ref(),
            "const n = [1, 2, 3].length; => [n, n]",
            "program",
            ParseMode::Eval,
            true,
            &streams,
        );
        assert_eq!(code, 0);
        assert_eq!(
            String::from_utf8(state.lock().unwrap().stdout.clone()).unwrap(),
            "[\n  3,\n  3\n]\n"
        );
        assert!(state.lock().unwrap().stderr.is_empty());

        // Invalid UTF-8 reports line/col and byte offset.
        let utf8_err = decode_source_utf8(vec![b'1', b' ', 0xc3], "bad.flan")
            .unwrap_err()
            .into_line("bad.flan");
        assert_eq!(
            utf8_err,
            "bad.flan:1:3: Invalid UTF-8 byte sequence at byte 2."
        );

        // Bounded UTF-8 program reader stops early when exceeding the string-length limit.
        let too_long_err = read_bounded_utf8_limit(Cursor::new(b"abcdef"), "big.flan", 5)
            .unwrap_err()
            .into_line("big.flan");
        assert_eq!(
            too_long_err,
            "big.flan: Text too long: more than 5 UTF-16 code units."
        );

        // A directory is a project's, if it has a project file.
        let dir_err = read_program_file("src/").unwrap_err();
        assert_eq!(
            dir_err,
            "flan: src/: Cannot run a directory with no `project.flan` or `project.fval1`."
        );

        // Reading a directory succeeds at open() and fails at read() with EISDIR.
        #[cfg(unix)]
        {
            let tty_dir_err = parse_tty_option("@/tmp").unwrap_err();
            assert_eq!(tty_dir_err, "--tty: /tmp: Cannot read: EISDIR.");
        }
    }

    #[test]
    fn renders_styled_eval_output_with_tty_option() {
        let tty = parse_tty_option("{ color: @ansi16, colorMode: @light, width: 50 }").unwrap();
        let styles: Arc<dyn StyleProvider> = Arc::new(Mutex::new(StreamStyles::new(
            tty,
            BTreeMap::new(),
            StreamFacts::default(),
            StreamFacts::default(),
            || None,
        )));
        let (streams, state, mut session) =
            test_streams_with_styles(true, None, Arc::clone(&styles));
        let code = run_batch(
            &mut session,
            styles.as_ref(),
            "{ a: 1, b: \"hi\" }",
            "program",
            ParseMode::Eval,
            true,
            &streams,
        );
        assert_eq!(code, 0);
        let rendered = String::from_utf8(state.lock().unwrap().stdout.clone()).unwrap();
        assert!(rendered.contains("\x1b[1;31ma\x1b[0m"));
        assert!(rendered.contains("\x1b[34m1\x1b[0m"));
        assert!(rendered.contains("\x1b[32m\"hi\"\x1b[0m"));

        // Program's own `debug.write` to stdout/stderr inherits `--tty` color
        // and width when omitted, and respects explicit `palette: {}` or `width: @none`.
        let long = "0123456789".repeat(7);
        for (tty_str, prog, check_stderr, expected) in [
            (
                "{ color: @ansi16 }",
                "import { debug } from core:dataFormats; debug.write(stdout, [1, \"x\"], layout: @compact); stdout.printStr(\"s\\n\")",
                false,
                "[\x1b[34m1\x1b[0m,\x1b[32m\"x\"\x1b[0m]\ns\n".to_string(),
            ),
            (
                "{ color: @ansi16 }",
                "import { debug } from core:dataFormats; debug.write(stderr, [1, \"x\"], layout: @compact)",
                true,
                "[\x1b[34m1\x1b[0m,\x1b[32m\"x\"\x1b[0m]\n".to_string(),
            ),
            (
                "{ color: @ansi16, width: 50 }",
                &format!(
                    "import {{ debug }} from core:dataFormats; debug.write(stdout, \"{long}\", palette: {{}})"
                ),
                false,
                "\"012345678901234567890123456789012345678901234567\\\n8901234567890123456789\"\n"
                    .to_string(),
            ),
            (
                "{ color: @ansi16, width: 50 }",
                &format!(
                    "import {{ debug }} from core:dataFormats; debug.write(stdout, \"{long}\", width: @none)"
                ),
                false,
                format!("\x1b[32m\"{long}\"\x1b[0m\n"),
            ),
        ] {
            let tty = parse_tty_option(tty_str).unwrap();
            let st: Arc<dyn StyleProvider> = Arc::new(Mutex::new(StreamStyles::new(
                tty,
                BTreeMap::new(),
                StreamFacts::default(),
                StreamFacts::default(),
                || None,
            )));
            let (streams, state, mut session) =
                test_streams_with_styles(true, None, Arc::clone(&st));
            let code = run_batch(
                &mut session,
                st.as_ref(),
                prog,
                "program",
                ParseMode::Eval,
                true,
                &streams,
            );
            assert_eq!(code, 0, "prog={prog}");
            let got = if check_stderr {
                String::from_utf8(state.lock().unwrap().stderr.clone()).unwrap()
            } else {
                String::from_utf8(state.lock().unwrap().stdout.clone()).unwrap()
            };
            assert_eq!(got, expected, "prog={prog}");
        }
    }

    #[test]
    fn runs_interactive_session_with_commands_lossy_utf8_line_breaks_and_partial_lines() {
        assert_eq!(parse_slash_command("/exit"), Some("exit"));
        assert_eq!(parse_slash_command("/quit"), Some("quit"));
        assert_eq!(parse_slash_command("/my-cmd2"), Some("my-cmd2"));
        assert_eq!(parse_slash_command("/exit/"), None);
        assert_eq!(parse_slash_command("/ exit"), None);
        assert_eq!(parse_slash_command("/123"), None);

        let partial = PartialLineFlag::default();
        let styles = plain_styles();
        let (streams, state, mut session) = test_streams(false, Some(partial.clone()));

        let mut script = Vec::new();
        script.extend_from_slice(b"\"a\xffb\"\n"); // entry1 -> "a\u{fffd}b"
        script.extend_from_slice(b"/quit\n"); // unknown command (no entry num)
        script.extend_from_slice(b"/foo\n"); // unknown command (no entry num)
        script.extend_from_slice(b"[1,\r\n"); // entry2 -> entry2:1:4
        script.extend_from_slice(b"stdout.printStr(\"p\"); 1 + @a\n"); // entry3 -> newline before error
        script.extend_from_slice(b"stdout.printStr(\"q\")\n"); // entry4 -> newline before prompt
        script.extend_from_slice(b"let x = 10\n"); // entry5
        script.extend_from_slice(b"x = 99; 2 ** 600000\n"); // entry6 -> rollback
        script.extend_from_slice(b"x * 2\n"); // entry7 -> 20
        script.extend_from_slice(b"_ + 1\n"); // entry8 -> 21
        script.extend_from_slice(b"/exit\n");

        let mut input = Cursor::new(script);

        let code = run_session(
            &mut input,
            &streams,
            &mut session,
            styles.as_ref(),
            &partial,
            SessionMode {
                interactive_prompts: true,
                both_tty: true,
                is_dumb: false,
                can_edit: false,
                use_termios: false,
                timed_stdin: false,
                catch_interrupts: false,
            },
            || false,
            Vec::new,
        );
        assert_eq!(code, 0);

        let out_text = String::from_utf8(state.lock().unwrap().stdout.clone()).unwrap();
        assert!(out_text.starts_with(&format!("flan {VERSION} ")));
        assert!(out_text.contains("\"a\u{fffd}b\"\n"));
        assert!(out_text.contains("q\n> "));
        assert!(out_text.contains("20\n> 21\n"));

        let err_text = String::from_utf8(state.lock().unwrap().stderr.clone()).unwrap();
        assert!(err_text.contains("Unknown command: `/quit`. Try `/help`.\n"));
        assert!(err_text.contains("Unknown command: `/foo`. Try `/help`.\n"));
        assert!(
            err_text.contains("(entry #2):1:4: Expected a value.\n"),
            "got err_text={err_text:?}"
        );
        assert!(err_text.contains(
            "\n(entry #3):1:23-28: Cannot add a value of class `Int` and one of class `Symbol`.\n"
        ));
        assert!(err_text.contains("Note: Checkpoint restored from before this entry.\n"));
    }

    #[test]
    fn interactive_session_handles_double_sigint_to_exit() {
        struct SigintReader {
            step: usize,
        }
        impl Read for SigintReader {
            fn read(&mut self, _buf: &mut [u8]) -> io::Result<usize> {
                self.step += 1;
                Err(io::Error::new(io::ErrorKind::Interrupted, "SIGINT"))
            }
        }

        let partial = PartialLineFlag::default();
        let styles = plain_styles();
        let (streams, state, mut session) = test_streams(false, Some(partial.clone()));
        let mut reader = SigintReader { step: 0 };
        let code = run_session(
            &mut reader,
            &streams,
            &mut session,
            styles.as_ref(),
            &partial,
            SessionMode {
                interactive_prompts: true,
                both_tty: true,
                is_dumb: false,
                can_edit: false,
                use_termios: false,
                timed_stdin: false,
                catch_interrupts: false,
            },
            || true,
            Vec::new,
        );
        assert_eq!(code, 0);
        assert_eq!(reader.step, 2);
        let out_text = String::from_utf8(state.lock().unwrap().stdout.clone()).unwrap();
        assert!(out_text.contains(SIGINT_HINT));
    }

    #[test]
    fn raw_prompt_handles_long_lines_ctrl_c_ctrl_d_backspace_typeahead_js_trim_and_non_tty_stdout()
    {
        // Banner and /help stay within 80 columns.
        let banner = format!("flan {VERSION} (Opt-Enter for a new line, /exit to exit)");
        assert!(banner.chars().count() <= 80, "banner len={}", banner.len());
        for line in SESSION_HELP.lines() {
            assert!(
                line.chars().count() <= 80,
                "/help line exceeds 80 cols ({}): {line}",
                line.chars().count()
            );
        }

        // JS trim includes U+FEFF and excludes U+0085.
        assert_eq!(js_trim("\u{feff}  /exit \u{feff}"), "/exit");
        assert_eq!(js_trim("\u{0085}1\u{0085}"), "\u{0085}1\u{0085}");

        let long_str = "a".repeat(1500);
        let mut script = Vec::new();
        script.extend_from_slice(b"{ => 1 }\r2\r");
        script.extend_from_slice(b"12\x03\x03"); // clear `12` (leaves line visible), then hint
        script.extend_from_slice(b"3\x04\x7f4\r"); // ignore Ctrl-D at end, backspace `3`, submit `4`
        script.extend_from_slice(format!("\"{long_str}\".length\r").as_bytes());
        script.extend_from_slice("\u{feff}\r".as_bytes());
        script.extend_from_slice(b"\x04"); // empty Ctrl-D -> exit 0

        let partial = PartialLineFlag::default();
        let styles = plain_styles();
        let (streams, state, mut session) = test_streams(false, Some(partial.clone()));
        let mut reader = Cursor::new(script);
        let code = run_session(
            &mut reader,
            &streams,
            &mut session,
            styles.as_ref(),
            &partial,
            SessionMode {
                interactive_prompts: true,
                both_tty: true,
                is_dumb: false,
                can_edit: true,
                use_termios: false,
                timed_stdin: false,
                catch_interrupts: false,
            },
            || false,
            Vec::new,
        );
        assert_eq!(code, 0);
        let out_text = String::from_utf8(state.lock().unwrap().stdout.clone()).unwrap();
        let err_text = String::from_utf8(state.lock().unwrap().stderr.clone()).unwrap();
        assert!(err_text.is_empty(), "unexpected stderr: {err_text:?}");
        assert!(out_text.starts_with(&format!("{banner}\n")));
        let pos_one = out_text.find("1\n").expect("expected 1");
        let pos_two = out_text[pos_one..].find("2\n").unwrap();
        assert!(pos_two > 0);
        // Ctrl-C leaves `> 12` and `> ` on screen instead of erasing in place.
        assert!(
            out_text.contains("> 12\x1b[K\r\n") || out_text.contains("> 12\r\n"),
            "expected > 12 preserved on screen: {out_text:?}"
        );
        assert!(!out_text.contains("\r\x1b[2K"));
        assert_eq!(out_text.matches(SIGINT_HINT).count(), 1);
        assert!(!out_text.contains("^C"));
        assert!(!out_text.contains("^D"));
        assert!(out_text.contains("\n4\n"));
        assert!(out_text.contains("\n1500\n"));

        // Non-TTY stdout (`both_tty = false`): no newline before prompt after
        // partial line, and no trailing newline on EOF.
        let partial2 = PartialLineFlag::default();
        let styles2 = plain_styles();
        let (streams2, state2, mut session2) = test_streams(false, Some(partial2.clone()));
        let mut reader2 = Cursor::new(b"stdout.printStr(\"hi\")\n".to_vec());
        let code2 = run_session(
            &mut reader2,
            &streams2,
            &mut session2,
            styles2.as_ref(),
            &partial2,
            SessionMode {
                interactive_prompts: true,
                both_tty: false,
                is_dumb: false,
                can_edit: false,
                use_termios: false,
                timed_stdin: false,
                catch_interrupts: false,
            },
            || false,
            Vec::new,
        );
        assert_eq!(code2, 0);
        let out2_text = String::from_utf8(state2.lock().unwrap().stdout.clone()).unwrap();
        assert!(
            out2_text.ends_with("> hi> "),
            "expected no extra newlines when stdout is not a tty, got: {out2_text:?}"
        );
    }

    #[test]
    fn session_warms_styles_before_banner_and_prepends_pending_terminal_input() {
        let partial = PartialLineFlag::default();
        let (streams, state, mut session) = test_streams(false, Some(partial.clone()));
        let pending = Arc::new(Mutex::new(Vec::<u8>::new()));
        let pending_for_query = pending.clone();
        let state_for_query = state.clone();
        let mut env = BTreeMap::new();
        env.insert("TERM".to_string(), "xterm-256color".to_string());
        let styles: Arc<dyn StyleProvider> = Arc::new(Mutex::new(StreamStyles::new(
            TtyOptions::default(),
            env,
            StreamFacts {
                is_terminal: true,
                columns: Some(80),
            },
            StreamFacts {
                is_terminal: true,
                columns: Some(80),
            },
            move || {
                // Background query must run before the banner is written.
                assert!(
                    state_for_query.lock().unwrap().stdout.is_empty(),
                    "query_background must run before banner"
                );
                // Simulate typed-ahead input captured alongside OSC 11 reply.
                pending_for_query
                    .lock()
                    .unwrap()
                    .extend_from_slice(b"10 * ");
                Some(flan::tty::Rgb::new(0x10, 0x10, 0x10))
            },
        )));
        let mut reader = Cursor::new(b"1 + 1\r/exit\r".to_vec());
        let code = run_session(
            &mut reader,
            &streams,
            &mut session,
            styles.as_ref(),
            &partial,
            SessionMode {
                interactive_prompts: true,
                both_tty: true,
                is_dumb: false,
                can_edit: true,
                use_termios: false,
                timed_stdin: false,
                catch_interrupts: false,
            },
            || false,
            || std::mem::take(&mut *pending.lock().unwrap()),
        );
        assert_eq!(code, 0);
        let out_text = String::from_utf8(state.lock().unwrap().stdout.clone()).unwrap();
        let err_text = String::from_utf8(state.lock().unwrap().stderr.clone()).unwrap();
        assert!(err_text.is_empty(), "unexpected stderr: {err_text:?}");
        // Dark palette at xterm256 renders Int `11` with ANSI SGR.
        assert!(
            out_text.contains("\x1b[38;5;104m11\x1b[0m"),
            "expected styled dark-palette 11, got: {out_text:?}"
        );
    }

    #[test]
    fn session_formats_errors_in_earlier_entries_with_line_and_column() {
        let partial = PartialLineFlag::default();
        let (streams, state, mut session) = test_streams(false, Some(partial.clone()));
        let styles = plain_styles();
        let mut reader = Cursor::new(b"fn g() { => 1 / 0 }\ng()\n".to_vec());
        let code = run_session(
            &mut reader,
            &streams,
            &mut session,
            styles.as_ref(),
            &partial,
            SessionMode {
                interactive_prompts: false,
                both_tty: false,
                is_dumb: false,
                can_edit: false,
                use_termios: false,
                timed_stdin: false,
                catch_interrupts: false,
            },
            || false,
            Vec::new,
        );
        assert_eq!(code, 0);
        let err_text = String::from_utf8(state.lock().unwrap().stderr.clone()).unwrap();
        assert_eq!(err_text, "(entry #1):1:13-17: Division by zero.\n");
    }

    #[test]
    fn explicit_exit_141_flushes_buffered_stdout_and_runs_no_finally() {
        let styles = plain_styles();
        let (streams, state, mut session) = test_streams(true, None);
        let code = run_batch(
            &mut session,
            styles.as_ref(),
            "stdout.printStr(\"before\"); intrinsics.exit.break(141)",
            "program",
            ParseMode::Eval,
            true,
            &streams,
        );
        assert_eq!(code, 141);
        assert_eq!(
            String::from_utf8(state.lock().unwrap().stdout.clone()).unwrap(),
            "before"
        );
        assert!(state.lock().unwrap().stderr.is_empty());

        let (streams2, state2, mut session2) = test_streams(true, None);
        let code2 = run_batch(
            &mut session2,
            styles.as_ref(),
            "try { intrinsics.exit.break(141) } finally { stdout.printStr(\"F\") }",
            "program",
            ParseMode::Eval,
            true,
            &streams2,
        );
        assert_eq!(code2, 141);
        assert!(state2.lock().unwrap().stdout.is_empty());
        assert!(state2.lock().unwrap().stderr.is_empty());
    }

    #[test]
    fn closed_standard_streams_in_batch_and_session() {
        let styles = plain_styles();

        // Batch: closing `stdout` makes `--eval` value printing fail with
        // unlocated `StreamClosed`, while keeping earlier output.
        let (streams, state, mut session) = test_streams(true, None);
        let code = run_batch(
            &mut session,
            styles.as_ref(),
            "stdout.printStr(\"a\\n\"); stdout.close(); => 5",
            "program",
            ParseMode::Eval,
            true,
            &streams,
        );
        assert_eq!(code, 1);
        assert_eq!(
            String::from_utf8(state.lock().unwrap().stdout.clone()).unwrap(),
            "a\n"
        );
        assert_eq!(
            String::from_utf8(state.lock().unwrap().stderr.clone()).unwrap(),
            "Cannot write to `stdout`: it is closed.\n"
        );

        // Batch: closing `stderr` suppresses tool error messages and flush
        // failure messages while preserving held `stdout` and exit status.
        let (streams2, state2, mut session2) = test_streams(true, None);
        let code2 = run_batch(
            &mut session2,
            styles.as_ref(),
            "stdout.printStr(\"a\\n\"); stderr.close(); [1][@x]",
            "program",
            ParseMode::Eval,
            true,
            &streams2,
        );
        assert_eq!(code2, 1);
        assert!(streams2.is_stderr_closed());
        assert_eq!(
            String::from_utf8(state2.lock().unwrap().stdout.clone()).unwrap(),
            "a\n"
        );
        assert!(state2.lock().unwrap().stderr.is_empty());

        // Batch: closing both `stdout` and `stderr` writes nothing and exits 1.
        let (streams3, state3, mut session3) = test_streams(true, None);
        let code3 = run_batch(
            &mut session3,
            styles.as_ref(),
            "stdout.close(); stderr.close(); => 5",
            "program",
            ParseMode::Eval,
            true,
            &streams3,
        );
        assert_eq!(code3, 1);
        assert!(state3.lock().unwrap().stdout.is_empty());
        assert!(state3.lock().unwrap().stderr.is_empty());

        // Interactive session: closing `stdin`, `stdout`, or `stderr` ends the
        // session before the next prompt with status 1 (unless the entry itself
        // exited via `intrinsics.exit.break`).
        let run_entries = |input: &str| -> (u8, String, String) {
            let partial = PartialLineFlag::default();
            let (streams, state, mut session) = test_streams(false, Some(partial.clone()));
            let mut cursor = Cursor::new(input.as_bytes().to_vec());
            let code = run_session(
                &mut cursor,
                &streams,
                &mut session,
                styles.as_ref(),
                &partial,
                SessionMode {
                    interactive_prompts: false,
                    both_tty: false,
                    is_dumb: false,
                    can_edit: false,
                    use_termios: false,
                    timed_stdin: false,
                    catch_interrupts: false,
                },
                || false,
                Vec::new,
            );
            let out = String::from_utf8(state.lock().unwrap().stdout.clone()).unwrap();
            let err = String::from_utf8(state.lock().unwrap().stderr.clone()).unwrap();
            (code, out, err)
        };

        let prefix = "Exiting: Flan's interactive mode requires all of `stdin`, `stdout`, and `stderr` to be open.";

        let (code, out, err) = run_entries("stdin.close()\n99\n");
        assert_eq!(code, 1);
        assert!(out.is_empty());
        assert_eq!(err, format!("{prefix} `stdin` is now closed.\n"));

        let (code, out, err) = run_entries("stdout.close(); 7\n99\n");
        assert_eq!(code, 1);
        assert!(out.is_empty());
        assert_eq!(
            err,
            format!("Cannot write to `stdout`: it is closed.\n{prefix} `stdout` is now closed.\n")
        );

        let (code, out, err) = run_entries("stdout.close(); stdin.close()\n99\n");
        assert_eq!(code, 1);
        assert!(out.is_empty());
        assert_eq!(
            err,
            format!("{prefix} `stdin` and `stdout` are now closed.\n")
        );

        let (code, out, err) = run_entries("stderr.close()\n99\n");
        assert_eq!(code, 1);
        assert!(out.is_empty());
        assert!(err.is_empty());

        let (code, out, err) = run_entries("stderr.close(); 7\n99\n");
        assert_eq!(code, 1);
        assert_eq!(out, "7\n");
        assert!(err.is_empty());

        let (code, out, err) = run_entries("stderr.close(); [1][@x]\n99\n");
        assert_eq!(code, 1);
        assert!(out.is_empty());
        assert!(err.is_empty());

        let (code, out, err) = run_entries("stdout.printStr(\"a\"); stdout.close(); [1][@x]\n99\n");
        assert_eq!(code, 1);
        assert_eq!(out, "a");
        assert_eq!(
            err,
            format!(
                "\n(entry #1):1:39-45: Index must be an `Int`; got a value of class `Symbol`.\n{prefix} `stdout` is now closed.\n"
            )
        );

        // Rebinding `stdout` does not hide closing the granted stream.
        let (code, out, err) = run_entries("const io = [stdout]; stdout = 5; io[0].close()\n99\n");
        assert_eq!(code, 1);
        assert!(out.is_empty());
        assert_eq!(err, format!("{prefix} `stdout` is now closed.\n"));

        // Engine failure restores checkpoint, then still ends the session.
        let (code, out, err) = run_entries("stdin.close(); (fn f(n) => f(n + 1))(0)\n99\n");
        assert_eq!(code, 1);
        assert!(out.is_empty());
        assert!(err.contains("Note: Checkpoint restored from before this entry.\n"));
        assert!(err.ends_with(&format!("{prefix} `stdin` is now closed.\n")));

        // Explicit `intrinsics.exit.break(n)` takes precedence over closed streams.
        let (code, out, err) = run_entries("stdout.close(); intrinsics.exit.break(3)\n99\n");
        assert_eq!(code, 3);
        assert!(out.is_empty());
        assert!(err.is_empty());

        // Reading `stdin` to EOF is not a close; the session continues.
        let (code, out, err) = run_entries("stdin.readByte() ?? @eof\n42\n");
        assert_eq!(code, 0);
        assert_eq!(out, "@eof\n42\n");
        assert!(err.is_empty());
    }
}
