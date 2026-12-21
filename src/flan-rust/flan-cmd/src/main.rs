//! Native `flan` command-line tool and interactive session.
//!
//! Based on `src/flan-js/flan-cmd/export/FlanCmd.js`,
//! `src/flan-js/flan-cmd/private/FlanRunner.js`,
//! `src/flan-js/flan-cmd/export/FlanRepl.js`,
//! `src/flan-js/cli-common/export/StandardStreams.js`,
//! `src/flan-js/cli-node/export/NodeIo.js`, and
//! `src/flan-js/cli-node/export/NodeRepl.js`.

mod editor;
mod streams;
mod terminal;
mod usage;

use std::collections::BTreeMap;
use std::env;
use std::fs::File;
use std::io::{self, IsTerminal, Read, Write};
use std::process::ExitCode;

use flan::exec::StreamWriteError;
use flan::{
    EvalError, HostGrants, Layout, ParseMode, Session, SyntaxLocation, fval1,
    stringify_runtime_debug,
};

use crate::editor::{LineEditor, PromptRead, read_cooked_prompt_line};
use crate::streams::{PartialLineFlag, READER_GONE_STATUS, StandardStreams, WRITE_FAILED_STATUS};
use crate::usage::{SESSION_HELP, SIGINT_HINT, USAGE, VERSION};

enum CliAction {
    Help,
    Version,
    Interactive,
    Eval { program: String, args: Vec<String> },
    File { path: String, args: Vec<String> },
    UsageError(String),
}

fn parse_cli(raw_args: &[String], stdin_is_tty: bool) -> CliAction {
    let mut evaluate = false;
    let mut debug_ast = false;
    let mut saw_tty = false;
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

        match name {
            "--help" => return CliAction::Help,
            "--version" => return CliAction::Version,
            "--eval" => {
                if value.is_some() {
                    return CliAction::UsageError("`--eval` takes no value.".to_string());
                }
                evaluate = true;
            }
            "--debug-ast" => {
                if let Some(v) = value
                    && v != "docs"
                {
                    return CliAction::UsageError(
                        "`--debug-ast` takes no value, or `docs`.".to_string(),
                    );
                }
                debug_ast = true;
            }
            "--tty" => {
                let Some(v) = value.filter(|s| !s.is_empty()) else {
                    return CliAction::UsageError("`--tty` needs a record.".to_string());
                };
                if saw_tty {
                    return CliAction::UsageError("Cannot repeat `--tty`.".to_string());
                }
                if let Err(msg) = validate_tty_syntax(v) {
                    return CliAction::UsageError(msg);
                }
                saw_tty = true;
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

    if at == raw_args.len() {
        if evaluate {
            return CliAction::UsageError("`--eval` needs a program.".to_string());
        }
        if debug_ast {
            return CliAction::UsageError("`--debug-ast` needs a program.".to_string());
        }
        if !stdin_is_tty {
            return CliAction::UsageError(
                "Missing program path (use `flan -` to read a program from stdin).".to_string(),
            );
        }
        if saw_tty {
            return CliAction::UsageError("`--tty` is not supported yet.".to_string());
        }
        return CliAction::Interactive;
    }

    if debug_ast {
        return CliAction::UsageError("`--debug-ast` is not supported yet.".to_string());
    }
    if saw_tty {
        return CliAction::UsageError("`--tty` is not supported yet.".to_string());
    }

    let first = raw_args[at].clone();
    let prog_args = raw_args[at + 1..].to_vec();
    if evaluate {
        CliAction::Eval {
            program: first,
            args: prog_args,
        }
    } else {
        CliAction::File {
            path: first,
            args: prog_args,
        }
    }
}

fn errno_code_of(err: &io::Error) -> String {
    #[cfg(unix)]
    if let Some(code) = err.raw_os_error() {
        #[allow(unreachable_patterns, clippy::match_overlapping_arm)]
        let name = match code {
            libc::E2BIG => Some("E2BIG"),
            libc::EACCES => Some("EACCES"),
            libc::EADDRINUSE => Some("EADDRINUSE"),
            libc::EADDRNOTAVAIL => Some("EADDRNOTAVAIL"),
            libc::EAFNOSUPPORT => Some("EAFNOSUPPORT"),
            libc::EAGAIN => Some("EAGAIN"),
            libc::EALREADY => Some("EALREADY"),
            libc::EBADF => Some("EBADF"),
            libc::EBADMSG => Some("EBADMSG"),
            libc::EBUSY => Some("EBUSY"),
            libc::ECANCELED => Some("ECANCELED"),
            libc::ECHILD => Some("ECHILD"),
            libc::ECONNABORTED => Some("ECONNABORTED"),
            libc::ECONNREFUSED => Some("ECONNREFUSED"),
            libc::ECONNRESET => Some("ECONNRESET"),
            libc::EDEADLK => Some("EDEADLK"),
            libc::EDESTADDRREQ => Some("EDESTADDRREQ"),
            libc::EDOM => Some("EDOM"),
            libc::EDQUOT => Some("EDQUOT"),
            libc::EEXIST => Some("EEXIST"),
            libc::EFAULT => Some("EFAULT"),
            libc::EFBIG => Some("EFBIG"),
            libc::EHOSTDOWN => Some("EHOSTDOWN"),
            libc::EHOSTUNREACH => Some("EHOSTUNREACH"),
            libc::EIDRM => Some("EIDRM"),
            libc::EILSEQ => Some("EILSEQ"),
            libc::EINPROGRESS => Some("EINPROGRESS"),
            libc::EINTR => Some("EINTR"),
            libc::EINVAL => Some("EINVAL"),
            libc::EIO => Some("EIO"),
            libc::EISCONN => Some("EISCONN"),
            libc::EISDIR => Some("EISDIR"),
            libc::ELOOP => Some("ELOOP"),
            libc::EMFILE => Some("EMFILE"),
            libc::EMLINK => Some("EMLINK"),
            libc::EMSGSIZE => Some("EMSGSIZE"),
            libc::EMULTIHOP => Some("EMULTIHOP"),
            libc::ENAMETOOLONG => Some("ENAMETOOLONG"),
            libc::ENETDOWN => Some("ENETDOWN"),
            libc::ENETRESET => Some("ENETRESET"),
            libc::ENETUNREACH => Some("ENETUNREACH"),
            libc::ENFILE => Some("ENFILE"),
            libc::ENOBUFS => Some("ENOBUFS"),
            libc::ENODEV => Some("ENODEV"),
            libc::ENOENT => Some("ENOENT"),
            libc::ENOEXEC => Some("ENOEXEC"),
            libc::ENOLCK => Some("ENOLCK"),
            libc::ENOLINK => Some("ENOLINK"),
            libc::ENOMEM => Some("ENOMEM"),
            libc::ENOMSG => Some("ENOMSG"),
            libc::ENOPROTOOPT => Some("ENOPROTOOPT"),
            libc::ENOSPC => Some("ENOSPC"),
            libc::ENOSYS => Some("ENOSYS"),
            libc::ENOTCONN => Some("ENOTCONN"),
            libc::ENOTDIR => Some("ENOTDIR"),
            libc::ENOTEMPTY => Some("ENOTEMPTY"),
            libc::ENOTRECOVERABLE => Some("ENOTRECOVERABLE"),
            libc::ENOTSOCK => Some("ENOTSOCK"),
            libc::ENOTSUP => Some("ENOTSUP"),
            libc::ENOTTY => Some("ENOTTY"),
            libc::ENXIO => Some("ENXIO"),
            libc::EOPNOTSUPP => Some("EOPNOTSUPP"),
            libc::EOVERFLOW => Some("EOVERFLOW"),
            libc::EOWNERDEAD => Some("EOWNERDEAD"),
            libc::EPERM => Some("EPERM"),
            libc::EPFNOSUPPORT => Some("EPFNOSUPPORT"),
            libc::EPIPE => Some("EPIPE"),
            libc::EPROTO => Some("EPROTO"),
            libc::EPROTONOSUPPORT => Some("EPROTONOSUPPORT"),
            libc::EPROTOTYPE => Some("EPROTOTYPE"),
            libc::ERANGE => Some("ERANGE"),
            libc::EROFS => Some("EROFS"),
            libc::ESHUTDOWN => Some("ESHUTDOWN"),
            libc::ESPIPE => Some("ESPIPE"),
            libc::ESRCH => Some("ESRCH"),
            libc::ESTALE => Some("ESTALE"),
            libc::ETIMEDOUT => Some("ETIMEDOUT"),
            libc::ETOOMANYREFS => Some("ETOOMANYREFS"),
            libc::ETXTBSY => Some("ETXTBSY"),
            libc::EWOULDBLOCK => Some("EWOULDBLOCK"),
            libc::EXDEV => Some("EXDEV"),
            _ => None,
        };
        if let Some(name) = name {
            return name.to_string();
        }
        return format!("ERRNO_{code}");
    }
    match err.kind() {
        io::ErrorKind::NotFound => "ENOENT".to_string(),
        io::ErrorKind::PermissionDenied => "EACCES".to_string(),
        io::ErrorKind::IsADirectory => "EISDIR".to_string(),
        io::ErrorKind::NotADirectory => "ENOTDIR".to_string(),
        io::ErrorKind::AlreadyExists => "EEXIST".to_string(),
        io::ErrorKind::InvalidInput => "EINVAL".to_string(),
        _ => {
            let msg = err.to_string();
            if msg.is_empty() {
                "read failed".to_string()
            } else {
                msg
            }
        }
    }
}

/// Reads all bytes from standard input without swallowing OS errors such as
/// `EBADF` (Rust's `std::io::stdin()` on Unix maps `EBADF` to EOF).
fn read_all_stdin(out: &mut Vec<u8>) -> io::Result<()> {
    #[cfg(unix)]
    {
        let mut buf = [0u8; 8192];
        loop {
            // SAFETY: `buf` is valid for `buf.len()` writable bytes.
            let n = unsafe { libc::read(libc::STDIN_FILENO, buf.as_mut_ptr().cast(), buf.len()) };
            if n == 0 {
                return Ok(());
            }
            if n < 0 {
                let err = io::Error::last_os_error();
                if err.kind() == io::ErrorKind::Interrupted {
                    continue;
                }
                return Err(err);
            }
            out.extend_from_slice(&buf[..n as usize]);
        }
    }
    #[cfg(not(unix))]
    {
        io::stdin().read_to_end(out).map(|_| ())
    }
}

fn decode_source_utf8(bytes: Vec<u8>, path: &str) -> Result<String, String> {
    match String::from_utf8(bytes) {
        Ok(s) => Ok(s),
        Err(e) => {
            let valid_up_to = e.utf8_error().valid_up_to();
            let valid_prefix = std::str::from_utf8(&e.as_bytes()[..valid_up_to]).unwrap_or("");
            let loc = SyntaxLocation::from_offset(valid_prefix, Some(path), valid_up_to);
            Err(format!(
                "{loc}: Invalid UTF-8 byte sequence at byte {valid_up_to}."
            ))
        }
    }
}

fn read_program_file(path: &str) -> Result<(String, String), String> {
    if path == "-" {
        let mut bytes = Vec::new();
        read_all_stdin(&mut bytes)
            .map_err(|e| format!("stdin: Cannot read: {}.", errno_code_of(&e)))?;
        let text = decode_source_utf8(bytes, "stdin")?;
        Ok((text, "stdin".to_string()))
    } else {
        let mut file = File::open(path).map_err(|e| {
            format!(
                "flan: {}: Cannot open file: {}.",
                flan::util::visible_of(path),
                errno_code_of(&e)
            )
        })?;
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes).map_err(|e| {
            format!(
                "{}: Cannot read: {}.",
                flan::util::visible_of(path),
                errno_code_of(&e)
            )
        })?;
        let text = decode_source_utf8(bytes, path)?;
        Ok((text, path.to_string()))
    }
}

fn run_batch(
    session: &mut Session,
    text: &str,
    source_path: &str,
    mode: ParseMode,
    print_result: bool,
    streams: &StandardStreams,
) -> u8 {
    let status = match session.eval(text, Some(source_path), mode) {
        Ok(Some(val)) if print_result => match stringify_runtime_debug(&val, Layout::Indented) {
            Ok(rendered) => {
                let mut line = rendered.into_bytes();
                line.push(b'\n');
                match streams.write_stdout_text(&line) {
                    Ok(()) => 0,
                    Err(StreamWriteError::ReaderGone) => READER_GONE_STATUS,
                    Err(StreamWriteError::Failed { why, .. }) => {
                        let msg = format!("Cannot write to `stdout`: {why}.");
                        match streams.write_stderr_line(&msg) {
                            Ok(()) => WRITE_FAILED_STATUS,
                            Err(code) => code,
                        }
                    }
                }
            }
            Err(e) => {
                let msg = fval1::format_runtime_error(&e, Some(text), Some(source_path));
                match streams.write_stderr_line(&msg) {
                    Ok(()) => 1,
                    Err(code) => code,
                }
            }
        },
        Ok(_) => 0,
        Err(EvalError::ReaderGone) => READER_GONE_STATUS,
        Err(e) => {
            let msg = e.format_with_source(Some(text), Some(source_path));
            match streams.write_stderr_line(&msg) {
                Ok(()) => 1,
                Err(code) => code,
            }
        }
    };
    streams.finish_run(status)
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

/// Validates the syntax of a `--tty=<value>` record before `--tty` is
/// repeated, matching `CliTool.ttyOptionsOf` error ordering.
fn validate_tty_syntax(value: &str) -> Result<(), String> {
    if value == "none" {
        return Ok(());
    }
    if let Some(path) = value.strip_prefix('@') {
        if path == "-" {
            return Err("Cannot read `--tty` from stdin.".to_string());
        }
        let mut file = File::open(path).map_err(|e| {
            format!(
                "--tty: {}: Cannot open file: {}.",
                flan::util::visible_of(path),
                errno_code_of(&e)
            )
        })?;
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes).map_err(|e| {
            format!(
                "--tty: {}: Cannot read: {}.",
                flan::util::visible_of(path),
                errno_code_of(&e)
            )
        })?;
        let text = decode_source_utf8(bytes, path).map_err(|e| format!("--tty: {e}"))?;
        let val = fval1::parse_value(&text, Some(path)).map_err(|e| format!("--tty: {e}"))?;
        if !matches!(val, flan::data_model::Value::Record(_)) {
            return Err(format!(
                "--tty: {}: Expected a record; got a value of class `{}`.",
                flan::util::visible_of(path),
                val.class_name()
            ));
        }
        return Ok(());
    }
    let val = fval1::parse_value(value, None).map_err(|e| format!("--tty: {e}"))?;
    if !matches!(val, flan::data_model::Value::Record(_)) {
        return Err(format!(
            "--tty: Expected a record; got a value of class `{}`.",
            val.class_name()
        ));
    }
    Ok(())
}

/// Trims leading and trailing ECMA-262 `WhiteSpace` and `LineTerminator` code
/// points, matching JS `String.prototype.trim()` (which trims U+FEFF and does
/// not trim U+0085).
fn js_trim(s: &str) -> &str {
    s.trim_matches(|c: char| {
        matches!(
            c,
            '\u{0009}'
                | '\u{000A}'
                | '\u{000B}'
                | '\u{000C}'
                | '\u{000D}'
                | '\u{0020}'
                | '\u{00A0}'
                | '\u{1680}'
                | '\u{2000}'
                ..='\u{200A}'
                    | '\u{2028}'
                    | '\u{2029}'
                    | '\u{202F}'
                    | '\u{205F}'
                    | '\u{3000}'
                    | '\u{FEFF}'
        )
    })
}

/// Thin `Write` adapter over `StandardStreams` (fd 1) for prompt echoing.
struct StdoutEcho<'a>(&'a StandardStreams);

impl Write for StdoutEcho<'_> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        match self.0.write_stdout_text(buf) {
            Ok(()) => Ok(buf.len()),
            Err(StreamWriteError::ReaderGone) => {
                Err(io::Error::new(io::ErrorKind::BrokenPipe, "EPIPE"))
            }
            Err(StreamWriteError::Failed { why, .. }) => Err(io::Error::other(why)),
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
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

#[allow(clippy::too_many_arguments)]
fn run_session<R: Read, F: FnMut() -> bool>(
    stdin: &mut R,
    streams: &StandardStreams,
    session: &mut Session,
    partial: &PartialLineFlag,
    interactive_prompts: bool,
    both_tty: bool,
    raw_input: bool,
    use_termios: bool,
    mut check_sigint: F,
) -> u8 {
    // Enter raw mode before printing the banner and first prompt so early
    // typed-ahead bytes are never double-echoed by cooked mode, then restore
    // line mode while each entry runs.
    let mut raw_guard = if use_termios && both_tty {
        Some(terminal::enter_raw_mode())
    } else {
        None
    };

    if interactive_prompts {
        let banner = format!("flan {VERSION} (/help for help, /exit to exit)\n");
        if matches!(
            streams.write_stdout_text(banner.as_bytes()),
            Err(StreamWriteError::ReaderGone)
        ) {
            drop(raw_guard);
            if use_termios && both_tty {
                terminal::finalize_session_termios();
            }
            return READER_GONE_STATUS;
        }
    }

    let mut entry_num = 0usize;
    let mut saw_sigint = false;
    let mut raw_buf = Vec::new();
    let mut editor = LineEditor::new();
    let prompt = "> ";

    let exit_code = loop {
        if use_termios && both_tty && raw_guard.is_none() {
            raw_guard = Some(terminal::enter_raw_mode());
        }
        if interactive_prompts
            && matches!(
                streams.write_stdout_text(prompt.as_bytes()),
                Err(StreamWriteError::ReaderGone)
            )
        {
            break READER_GONE_STATUS;
        }

        let read_res = if raw_input {
            let mut echo = StdoutEcho(streams);
            let cols = if use_termios {
                terminal::stdout_columns().unwrap_or(80)
            } else {
                80
            };
            editor.read_raw_line(stdin, &mut echo, prompt, cols)
        } else {
            read_cooked_prompt_line(stdin, &mut raw_buf, &mut check_sigint)
        };

        let bytes = match read_res {
            PromptRead::Line(b) => {
                saw_sigint = false;
                b
            }
            PromptRead::Eof => {
                if both_tty
                    && matches!(
                        streams.write_stdout_text(b"\n"),
                        Err(StreamWriteError::ReaderGone)
                    )
                {
                    break READER_GONE_STATUS;
                }
                break 0;
            }
            PromptRead::ClearLine => {
                saw_sigint = false;
                if !raw_input && both_tty {
                    let _ = streams.write_stdout_text(b"\n");
                }
                continue;
            }
            PromptRead::EmptyCtrlC => {
                if saw_sigint {
                    if !raw_input && both_tty {
                        let _ = streams.write_stdout_text(b"\n");
                    }
                    break 0;
                }
                saw_sigint = true;
                if !raw_input && both_tty {
                    let _ = streams.write_stdout_text(b"\n");
                }
                if matches!(
                    streams.write_stdout_text(SIGINT_HINT.as_bytes()),
                    Err(StreamWriteError::ReaderGone)
                ) {
                    break READER_GONE_STATUS;
                }
                continue;
            }
            PromptRead::IoError(e) => {
                if streams.write_stderr_line(&format!("flan: {e}")) == Err(READER_GONE_STATUS) {
                    break READER_GONE_STATUS;
                }
                break 1;
            }
        };

        // Restore line mode while evaluating the entry so child operations,
        // `stdin` reads, and `Ctrl-C` see normal terminal settings.
        raw_guard = None;

        let decoded = String::from_utf8_lossy(&bytes);
        let entry = decoded
            .strip_suffix('\n')
            .unwrap_or(&decoded)
            .strip_suffix('\r')
            .unwrap_or_else(|| decoded.strip_suffix('\n').unwrap_or(&decoded));

        partial.reset();

        let trimmed = js_trim(entry);
        if trimmed.is_empty() {
            continue;
        }
        editor.push_history(entry);
        if let Some(cmd) = parse_slash_command(trimmed) {
            match cmd {
                "exit" => break 0,
                "help" => {
                    let help = format!("{SESSION_HELP}\n");
                    if matches!(
                        streams.write_stdout_text(help.as_bytes()),
                        Err(StreamWriteError::ReaderGone)
                    ) {
                        break READER_GONE_STATUS;
                    }
                }
                other => {
                    if write_session_error(
                        streams,
                        partial,
                        &format!("Unknown command: `/{other}`. Try `/help`."),
                    )
                    .is_err()
                    {
                        break READER_GONE_STATUS;
                    }
                }
            }
            continue;
        }

        entry_num += 1;
        if eval_session_entry(session, entry, entry_num, streams, partial).is_err() {
            break READER_GONE_STATUS;
        }
        if both_tty && partial.is_partial() {
            if matches!(
                streams.write_stdout_text(b"\n"),
                Err(StreamWriteError::ReaderGone)
            ) {
                break READER_GONE_STATUS;
            }
            partial.reset();
        }
    };

    drop(raw_guard);
    if use_termios && both_tty {
        terminal::finalize_session_termios();
    }
    exit_code
}

fn eval_session_entry(
    session: &mut Session,
    text: &str,
    entry_num: usize,
    streams: &StandardStreams,
    partial: &PartialLineFlag,
) -> Result<(), u8> {
    let path = format!("entry{entry_num}");
    match session.eval(text, Some(&path), ParseMode::Repl) {
        Ok(Some(val)) => match stringify_runtime_debug(&val, Layout::Indented) {
            Ok(rendered) => {
                let mut line = rendered.into_bytes();
                line.push(b'\n');
                match streams.write_stdout_text(&line) {
                    Ok(()) => Ok(()),
                    Err(StreamWriteError::ReaderGone) => Err(READER_GONE_STATUS),
                    Err(StreamWriteError::Failed { why, .. }) => write_session_error(
                        streams,
                        partial,
                        &format!("Cannot write to `stdout`: {why}."),
                    ),
                }
            }
            Err(e) => {
                let msg = fval1::format_runtime_error(&e, Some(text), Some(&path));
                write_session_error(streams, partial, &msg)
            }
        },
        Ok(None) => Ok(()),
        Err(EvalError::ReaderGone) => Err(READER_GONE_STATUS),
        Err(e) => {
            let msg = e.format_with_source(Some(text), Some(&path));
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

struct StdioFacts {
    stdout_is_tty: bool,
    stdout_cols: Option<usize>,
    stderr_is_tty: bool,
    stderr_cols: Option<usize>,
}

fn stdio_session(
    facts: &StdioFacts,
    streams: &StandardStreams,
    args: Vec<String>,
    argv: Vec<String>,
    env: BTreeMap<String, String>,
) -> Session {
    Session::with_grants(HostGrants {
        stdout_writer: streams.stdout_grant(),
        stdout_is_tty: facts.stdout_is_tty,
        stdout_cols: facts.stdout_cols,
        stderr_writer: streams.stderr_grant(),
        stderr_is_tty: facts.stderr_is_tty,
        stderr_cols: facts.stderr_cols,
        args,
        argv,
        env,
    })
}

fn main() -> ExitCode {
    let raw_argv: Vec<String> = env::args_os()
        .map(|s| s.to_string_lossy().into_owned())
        .collect();
    let cli_args = if raw_argv.len() > 1 {
        &raw_argv[1..]
    } else {
        &[]
    };
    let stdin_is_tty = io::stdin().is_terminal();
    let stdout_is_tty = io::stdout().is_terminal();
    let stderr_is_tty = io::stderr().is_terminal();
    let stdout_cols = if stdout_is_tty {
        terminal::stdout_columns()
    } else {
        None
    };
    let stderr_cols = if stderr_is_tty {
        terminal::stderr_columns()
    } else {
        None
    };
    let facts = StdioFacts {
        stdout_is_tty,
        stdout_cols,
        stderr_is_tty,
        stderr_cols,
    };
    let env_map: BTreeMap<String, String> = env::vars_os()
        .filter_map(|(k, v)| {
            let key = k.to_str()?.to_owned();
            Some((key, v.to_string_lossy().into_owned()))
        })
        .collect();

    let status = match parse_cli(cli_args, stdin_is_tty) {
        CliAction::Help => {
            let streams = StandardStreams::process(true, None);
            let msg = format!("{USAGE}\n");
            let code = match streams.write_stdout_text(msg.as_bytes()) {
                Ok(()) => 0,
                Err(StreamWriteError::ReaderGone) => READER_GONE_STATUS,
                Err(StreamWriteError::Failed { why, .. }) => {
                    match streams.write_stderr_line(&format!("Cannot write to `stdout`: {why}.")) {
                        Ok(()) => WRITE_FAILED_STATUS,
                        Err(code) => code,
                    }
                }
            };
            streams.finish_run(code)
        }
        CliAction::Version => {
            let streams = StandardStreams::process(true, None);
            let msg = format!("flan {VERSION}\n");
            let code = match streams.write_stdout_text(msg.as_bytes()) {
                Ok(()) => 0,
                Err(StreamWriteError::ReaderGone) => READER_GONE_STATUS,
                Err(StreamWriteError::Failed { why, .. }) => {
                    match streams.write_stderr_line(&format!("Cannot write to `stdout`: {why}.")) {
                        Ok(()) => WRITE_FAILED_STATUS,
                        Err(code) => code,
                    }
                }
            };
            streams.finish_run(code)
        }
        CliAction::UsageError(msg) => {
            let streams = StandardStreams::process(false, None);
            let full = format!("flan: {msg}\nTry `flan --help`.");
            match streams.write_stderr_line(&full) {
                Ok(()) => 2,
                Err(code) => code,
            }
        }
        CliAction::Eval { program, args } => {
            let streams = StandardStreams::process(true, None);
            let mut session = stdio_session(&facts, &streams, args, raw_argv, env_map);
            run_batch(
                &mut session,
                &program,
                "program",
                ParseMode::Eval,
                true,
                &streams,
            )
        }
        CliAction::File { path, args } => {
            let streams = StandardStreams::process(true, None);
            match read_program_file(&path) {
                Ok((text, source_path)) => {
                    let mut session = stdio_session(&facts, &streams, args, raw_argv, env_map);
                    run_batch(
                        &mut session,
                        &text,
                        &source_path,
                        ParseMode::Program,
                        false,
                        &streams,
                    )
                }
                Err(msg) => match streams.write_stderr_line(&msg) {
                    Ok(()) => 1,
                    Err(code) => code,
                },
            }
        }
        CliAction::Interactive => {
            terminal::install_session_signal_handlers();
            let both_tty = stdin_is_tty && stdout_is_tty;
            let partial = PartialLineFlag::default();
            let streams = StandardStreams::process(false, Some(partial.clone()));
            let mut session = stdio_session(&facts, &streams, Vec::new(), raw_argv, env_map);
            let mut stdin = io::stdin();
            run_session(
                &mut stdin,
                &streams,
                &mut session,
                &partial,
                true,
                both_tty,
                both_tty,
                both_tty,
                terminal::take_sigint,
            )
        }
    };

    ExitCode::from(status)
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::io::{self, Cursor, Read};
    use std::sync::{Arc, Mutex};

    use flan::exec::StreamWriteError;
    use flan::{HostGrants, ParseMode, Session};

    use super::{
        CliAction, PartialLineFlag, SESSION_HELP, SIGINT_HINT, StandardStreams, VERSION,
        decode_source_utf8, js_trim, parse_cli, parse_slash_command, read_program_file, run_batch,
        run_session,
    };
    use crate::streams::RawFdIo;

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

    fn test_streams(
        hold_stdout: bool,
        partial: Option<PartialLineFlag>,
    ) -> (StandardStreams, Arc<Mutex<SharedIoState>>, Session) {
        let state = Arc::new(Mutex::new(SharedIoState::default()));
        let streams =
            StandardStreams::with_io(Box::new(SharedIo(state.clone())), hold_stdout, partial);
        let session = Session::with_grants(HostGrants {
            stdout_writer: streams.stdout_grant(),
            stdout_is_tty: false,
            stdout_cols: None,
            stderr_writer: streams.stderr_grant(),
            stderr_is_tty: false,
            stderr_cols: None,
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
        assert!(matches!(parse_cli(&s(&[]), true), CliAction::Interactive));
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
            parse_cli(&s(&["--tty=none", "--debug-ast", "--eval", "1"]), false),
            CliAction::UsageError(m) if m == "`--debug-ast` is not supported yet."
        ));
        assert!(matches!(
            parse_cli(&s(&["--eval"]), false),
            CliAction::UsageError(m) if m == "`--eval` needs a program."
        ));
        assert!(matches!(
            parse_cli(&s(&["--eval=1", "1"]), false),
            CliAction::UsageError(m) if m == "`--eval` takes no value."
        ));
        assert!(matches!(
            parse_cli(&s(&["--bogus"]), false),
            CliAction::UsageError(m) if m == "Unknown option: --bogus"
        ));
        assert!(matches!(
            parse_cli(&s(&["--eval", "--", "-1", "arg1"]), false),
            CliAction::Eval { program, args } if program == "-1" && args == s(&["arg1"])
        ));
        assert!(matches!(
            parse_cli(&s(&["-", "z"]), false),
            CliAction::File { path, args } if path == "-" && args == s(&["z"])
        ));
    }

    #[test]
    fn runs_eval_program_and_reports_utf8_and_directory_read_errors() {
        let (streams, state, mut session) = test_streams(true, None);
        let code = run_batch(
            &mut session,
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
        let utf8_err = decode_source_utf8(vec![b'1', b' ', 0xc3], "bad.flan").unwrap_err();
        assert_eq!(
            utf8_err,
            "bad.flan:1:3: Invalid UTF-8 byte sequence at byte 2."
        );

        // Reading a directory succeeds at open() and fails at read() with EISDIR.
        #[cfg(unix)]
        {
            let dir_err = read_program_file("/tmp").unwrap_err();
            assert_eq!(dir_err, "/tmp: Cannot read: EISDIR.");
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
            &partial,
            true,
            true,
            false,
            false,
            || false,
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
            err_text.contains("entry2:1:4: Expected a value.\n"),
            "got err_text={err_text:?}"
        );
        assert!(err_text.contains(
            "\nentry3:1:23-28: Cannot add a value of class `Int` and one of class `Symbol`.\n"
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
        let (streams, state, mut session) = test_streams(false, Some(partial.clone()));
        let mut reader = SigintReader { step: 0 };
        let code = run_session(
            &mut reader,
            &streams,
            &mut session,
            &partial,
            true,
            true,
            false,
            false,
            || true,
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
        let banner = format!("flan {VERSION} (/help for help, /exit to exit)");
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
        let (streams, state, mut session) = test_streams(false, Some(partial.clone()));
        let mut reader = Cursor::new(script);
        let code = run_session(
            &mut reader,
            &streams,
            &mut session,
            &partial,
            true,
            true,
            true,
            false,
            || false,
        );
        assert_eq!(code, 0);
        let out_text = String::from_utf8(state.lock().unwrap().stdout.clone()).unwrap();
        let err_text = String::from_utf8(state.lock().unwrap().stderr.clone()).unwrap();
        assert!(err_text.is_empty(), "unexpected stderr: {err_text:?}");
        let pos_one = out_text.find("1\n> 2\n").expect("expected 1 before > 2");
        let pos_two = out_text[pos_one..].find("2\n").unwrap();
        assert!(pos_two > 0);
        // Ctrl-C leaves `> 12` and `> ` on screen instead of erasing in place.
        assert!(out_text.contains("> 12\n> \n"));
        assert!(!out_text.contains("\r\x1b[2K"));
        assert_eq!(out_text.matches(SIGINT_HINT).count(), 1);
        assert!(!out_text.contains("^C"));
        assert!(!out_text.contains("^D"));
        assert!(out_text.contains("\n4\n"));
        assert!(out_text.contains("\n1500\n"));

        // Non-TTY stdout (`both_tty = false`): no newline before prompt after
        // partial line, and no trailing newline on EOF.
        let partial2 = PartialLineFlag::default();
        let (streams2, state2, mut session2) = test_streams(false, Some(partial2.clone()));
        let mut reader2 = Cursor::new(b"stdout.printStr(\"hi\")\n".to_vec());
        let code2 = run_session(
            &mut reader2,
            &streams2,
            &mut session2,
            &partial2,
            true,
            false,
            false,
            false,
            || false,
        );
        assert_eq!(code2, 0);
        let out2_text = String::from_utf8(state2.lock().unwrap().stdout.clone()).unwrap();
        assert!(
            out2_text.ends_with("> hi> "),
            "expected no extra newlines when stdout is not a tty, got: {out2_text:?}"
        );
    }

    #[test]
    fn errno_code_of_reports_ebadf_and_never_fabricates_eio() {
        #[cfg(unix)]
        {
            assert_eq!(
                super::errno_code_of(&io::Error::from_raw_os_error(libc::EBADF)),
                "EBADF"
            );
            assert_eq!(
                super::errno_code_of(&io::Error::from_raw_os_error(libc::ENOTCONN)),
                "ENOTCONN"
            );
            let unknown = super::errno_code_of(&io::Error::from_raw_os_error(9999));
            assert_eq!(unknown, "ERRNO_9999");
            assert_ne!(unknown, "EIO");
        }
        let custom = super::errno_code_of(&io::Error::other("disk offline"));
        assert_eq!(custom, "disk offline");
        assert_ne!(custom, "EIO");
    }
}
