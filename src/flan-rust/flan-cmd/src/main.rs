//! Native `flan` command-line tool and interactive session.
//!
//! Based on `src/flan-js/flan-cmd/export/FlanCmd.js`,
//! `src/flan-js/flan-cmd/private/FlanRunner.js`,
//! `src/flan-js/flan-cmd/export/FlanRepl.js`,
//! `src/flan-js/cli-node/export/NodeIo.js`, and
//! `src/flan-js/cli-node/export/NodeRepl.js`.

mod terminal;

use std::collections::{BTreeMap, VecDeque};
use std::env;
use std::fs::File;
use std::io::{self, IsTerminal, Read, Write};
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use flan::tty::{
    AnsiRenderer, Palette, RenderWidth, Rgb, StreamFacts, StreamStyles, TTY_HELP_KEYS, TtyOptions,
};
use flan::{
    EvalError, HostGrants, Layout, ParseMode, RuntimeError, RuntimeValue, Session, SyntaxLocation,
    fval1, parse_value, stringify_runtime_debug, write_runtime_debug,
};

const VERSION: &str = env!("FLAN_VERSION");

fn usage_text() -> String {
    format!(
        "\
flan: Run a Flan program

Usage: flan [<option> ...]
       flan [<option> ...] [--] <program-path> [<arg> ...]
       flan [<option> ...] --eval [--] <program> [<arg> ...]
       flan --help
       flan --version

With no program at a terminal, starts an interactive session. Otherwise reads
the Flan program at <program-path> (`-` for stdin), or with `--eval` takes
<program> as the program's text, and runs it. A program which begins `fval1:`
is the program's AST, as FVAL1 (not supported yet). The arguments after the
program are `args` (granted), as strings. Options come before the program;
everything after it is an argument.

Options:
  --eval                    Take the program's text in place of its path,
                            and print its last statement's value, if any.
  --debug-ast[=docs]        Write the program's AST, as FVAL1, instead of
                            running it; with `=docs`, with the text of its
                            doc comments. (not supported yet)
  --tty=<record>            The tty options: a record in FVAL, `@<path>` to
                            read the record from a file, or `none` to treat
                            stdout and stderr as not terminals (no color and
                            no layout). Keys, all optional:
{TTY_HELP_KEYS}
                            They apply to what the program prints to `stdout`
                            and `stderr` without saying how, and to what
                            `flan` writes itself: the value `--eval` prints,
                            the values of an interactive session, and the AST
                            `--debug-ast` writes.

Exit status: 0 on success; 1 if the program could not be read or parsed, or
failed as it ran; 2 for a usage error."
    )
}

const SESSION_HELP: &str = "\
/exit   Exit the session
/help   Print this help message

Keys:
  Enter           Evaluate the entry
  Ctrl-C          Clear entry, or press twice to exit
                  (does not yet interrupt evaluation)
  Ctrl-D          Exit the session (on an empty line)

Not yet supported: intra-line editing, Up/Down history, Opt-Enter multi-line
editing, and bracketed paste.";

const SIGINT_HINT: &str = "(To exit, press Ctrl+C again or Ctrl+D or type /exit)\n";

/// Writer wrapping `io::stdout()` that exits quietly with status 0 on `EPIPE`
/// (`BrokenPipe`), matching `NodeIo.write()`.
struct StdoutWriter;

impl Write for StdoutWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        match io::stdout().write(buf) {
            Ok(n) => Ok(n),
            Err(e) if e.kind() == io::ErrorKind::BrokenPipe => {
                terminal::restore_cooked_mode();
                std::process::exit(0);
            }
            Err(e) => Err(e),
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        match io::stdout().flush() {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == io::ErrorKind::BrokenPipe => {
                terminal::restore_cooked_mode();
                std::process::exit(0);
            }
            Err(e) => Err(e),
        }
    }
}

/// Shared flag tracking whether the current interactive session entry wrote
/// output whose last byte was not `\n` (`FlanRepl.#wrotePartialLine`).
#[derive(Clone, Default)]
struct PartialLineFlag(Arc<AtomicBool>);

impl PartialLineFlag {
    fn reset(&self) {
        self.0.store(false, Ordering::SeqCst);
    }

    fn is_partial(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }

    fn note_bytes(&self, bytes: &[u8]) {
        if !bytes.is_empty() {
            self.0.store(!bytes.ends_with(b"\n"), Ordering::SeqCst);
        }
    }
}

struct TrackedWriter<W: Write> {
    inner: W,
    partial: PartialLineFlag,
}

impl<W: Write> Write for TrackedWriter<W> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.partial.note_bytes(buf);
        self.inner.write(buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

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
    UsageError(String),
}

fn parse_tty_option(value: &str) -> Result<TtyOptions, String> {
    if value == "none" {
        return Ok(TtyOptions::none());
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
        let parsed = parse_value(&text, Some(path)).map_err(|e| format!("--tty: {e}"))?;
        return TtyOptions::from_value(&parsed)
            .map_err(|why| format!("--tty: {}: {why}", flan::util::visible_of(path)));
    }

    let parsed = parse_value(value, None).map_err(|e| format!("--tty: {e}"))?;
    TtyOptions::from_value(&parsed).map_err(|why| format!("--tty: {why}"))
}

fn parse_cli(raw_args: &[String], stdin_is_tty: bool) -> CliAction {
    let mut evaluate = false;
    let mut debug_ast = false;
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
        return CliAction::Interactive { tty };
    }

    if debug_ast {
        return CliAction::UsageError("`--debug-ast` is not supported yet.".to_string());
    }

    let first = raw_args[at].clone();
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

fn errno_code_of(err: &io::Error) -> &'static str {
    #[cfg(unix)]
    if let Some(code) = err.raw_os_error() {
        match code {
            libc::ENOENT => return "ENOENT",
            libc::EACCES => return "EACCES",
            libc::EPERM => return "EPERM",
            libc::EISDIR => return "EISDIR",
            libc::ENOTDIR => return "ENOTDIR",
            libc::EEXIST => return "EEXIST",
            libc::EINVAL => return "EINVAL",
            libc::ELOOP => return "ELOOP",
            libc::ENAMETOOLONG => return "ENAMETOOLONG",
            libc::EMFILE => return "EMFILE",
            libc::ENFILE => return "ENFILE",
            libc::EIO => return "EIO",
            _ => {}
        }
    }
    match err.kind() {
        io::ErrorKind::NotFound => "ENOENT",
        io::ErrorKind::PermissionDenied => "EACCES",
        io::ErrorKind::IsADirectory => "EISDIR",
        io::ErrorKind::NotADirectory => "ENOTDIR",
        io::ErrorKind::AlreadyExists => "EEXIST",
        io::ErrorKind::InvalidInput => "EINVAL",
        _ => "EIO",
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
        io::stdin()
            .read_to_end(&mut bytes)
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

fn render_runtime_value(
    val: &RuntimeValue,
    palette: Option<Palette>,
    width: RenderWidth,
) -> Result<String, RuntimeError> {
    if palette.is_none() && width.is_unlimited() {
        return stringify_runtime_debug(val, Layout::Indented);
    }

    let renderer = AnsiRenderer::new(palette.unwrap_or_default(), width)
        .expect("StreamStyles strips border when width is unlimited");
    let mut rendered = String::new();
    {
        let mut sink = renderer.start_rendering(|chunk| rendered.push_str(chunk));
        write_runtime_debug(val, Layout::Indented, &mut sink)?;
        sink.finish();
    }
    Ok(rendered)
}

#[allow(clippy::too_many_arguments)]
fn run_batch<Q: FnMut() -> Option<Rgb>>(
    session: &mut Session,
    styles: &Mutex<StreamStyles<Q>>,
    text: &str,
    source_path: &str,
    mode: ParseMode,
    print_result: bool,
    result_out: &mut dyn Write,
    err_out: &mut dyn Write,
) -> u8 {
    match session.eval(text, Some(source_path), mode) {
        Ok(Some(val)) if print_result => {
            let (palette, width) = styles.lock().expect("styles lock").stdout_style();
            match render_runtime_value(&val, palette, width) {
                Ok(rendered) => {
                    let _ = writeln!(result_out, "{rendered}");
                    let _ = result_out.flush();
                    0
                }
                Err(e) => {
                    let _ = writeln!(
                        err_out,
                        "{}",
                        fval1::format_runtime_error(&e, Some(text), Some(source_path))
                    );
                    1
                }
            }
        }
        Ok(_) => 0,
        Err(EvalError::Exit(code)) => code,
        Err(e) => {
            let _ = writeln!(
                err_out,
                "{}",
                e.format_with_source(Some(text), Some(source_path))
            );
            1
        }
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

/// Outcome of reading one line of raw bytes from the interactive prompt.
enum PromptRead {
    Line(Vec<u8>),
    Eof,
    ClearLine,
    EmptyCtrlC,
    IoError(io::Error),
}

/// Pops one UTF-8 scalar value (or a single invalid trailing byte) from `buf`.
fn pop_utf8_char(buf: &mut Vec<u8>) {
    if buf.is_empty() {
        return;
    }
    let mut popped = 1usize;
    while popped < 4 && popped < buf.len() && (buf[buf.len() - popped] & 0xc0) == 0x80 {
        popped += 1;
    }
    let start = buf.len() - popped;
    if std::str::from_utf8(&buf[start..]).is_ok() {
        buf.truncate(start);
    } else {
        buf.pop();
    }
}

/// Reads one entry in non-canonical raw mode, echoing printable input and
/// handling backspace, Ctrl-C (`0x03`), and Ctrl-D (`0x04`) like `NodeRepl`.
fn read_raw_prompt_line<R: Read>(
    reader: &mut R,
    echo_out: &mut dyn Write,
    buf: &mut Vec<u8>,
) -> PromptRead {
    buf.clear();
    let mut byte = [0u8; 1];
    loop {
        match reader.read(&mut byte) {
            Ok(0) => {
                if buf.is_empty() {
                    return PromptRead::Eof;
                }
                return PromptRead::Line(std::mem::take(buf));
            }
            Ok(_) => match byte[0] {
                0x03 => {
                    if buf.is_empty() {
                        return PromptRead::EmptyCtrlC;
                    }
                    buf.clear();
                    return PromptRead::ClearLine;
                }
                0x04 => {
                    if buf.is_empty() {
                        return PromptRead::Eof;
                    }
                    // Ignore Ctrl-D on a non-empty line, matching `NodeRepl`.
                }
                0x7f | 0x08 => {
                    if !buf.is_empty() {
                        pop_utf8_char(buf);
                        let _ = echo_out.write_all(b"\x08 \x08");
                        let _ = echo_out.flush();
                    }
                }
                b'\r' | b'\n' => {
                    let _ = echo_out.write_all(b"\n");
                    let _ = echo_out.flush();
                    return PromptRead::Line(std::mem::take(buf));
                }
                b => {
                    buf.push(b);
                    if (b >= 0x20 && b != 0x7f) || b == b'\t' {
                        let _ = echo_out.write_all(&[b]);
                        let _ = echo_out.flush();
                    }
                }
            },
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return PromptRead::IoError(e),
        }
    }
}

/// Reads raw bytes up to and including `\n` (or EOF) when raw terminal mode is
/// not active, returning [`PromptRead::EmptyCtrlC`] or
/// [`PromptRead::ClearLine`] on `ErrorKind::Interrupted` when `check_sigint()`
/// reports a `SIGINT`.
fn read_prompt_line<R: Read, F: FnMut() -> bool>(
    reader: &mut R,
    buf: &mut Vec<u8>,
    mut check_sigint: F,
) -> PromptRead {
    buf.clear();
    let mut byte = [0u8; 1];
    loop {
        match reader.read(&mut byte) {
            Ok(0) => {
                if buf.is_empty() {
                    return PromptRead::Eof;
                }
                return PromptRead::Line(std::mem::take(buf));
            }
            Ok(_) => {
                buf.push(byte[0]);
                if byte[0] == b'\n' {
                    return PromptRead::Line(std::mem::take(buf));
                }
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {
                if check_sigint() {
                    let was_empty = buf.is_empty();
                    buf.clear();
                    return if was_empty {
                        PromptRead::EmptyCtrlC
                    } else {
                        PromptRead::ClearLine
                    };
                }
            }
            Err(e) => return PromptRead::IoError(e),
        }
    }
}

fn write_session_error(stderr: &mut dyn Write, partial: &PartialLineFlag, message: &str) {
    if partial.is_partial() {
        let _ = writeln!(stderr);
        partial.reset();
    }
    let _ = writeln!(stderr, "{message}");
    let _ = stderr.flush();
}

/// Reader that delivers any pending bytes captured from `/dev/tty` during a
/// background-color query before reading from the underlying `stdin` stream.
struct PendingReader<'a, R: Read, P: FnMut() -> Vec<u8>> {
    inner: &'a mut R,
    pending: VecDeque<u8>,
    take_pending: P,
}

impl<'a, R: Read, P: FnMut() -> Vec<u8>> PendingReader<'a, R, P> {
    fn new(inner: &'a mut R, take_pending: P) -> Self {
        Self {
            inner,
            pending: VecDeque::new(),
            take_pending,
        }
    }

    fn pull_pending(&mut self) {
        let extra = (self.take_pending)();
        if !extra.is_empty() {
            self.pending.extend(extra);
        }
    }
}

impl<R: Read, P: FnMut() -> Vec<u8>> Read for PendingReader<'_, R, P> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.pull_pending();
        if !self.pending.is_empty() {
            let mut n = 0usize;
            while n < buf.len() {
                let Some(b) = self.pending.pop_front() else {
                    break;
                };
                buf[n] = b;
                n += 1;
            }
            return Ok(n);
        }
        self.inner.read(buf)
    }
}

#[allow(clippy::too_many_arguments)]
fn run_session<R: Read, Q: FnMut() -> Option<Rgb>, F: FnMut() -> bool, P: FnMut() -> Vec<u8>>(
    stdin: &mut R,
    stdout: &mut dyn Write,
    stderr: &mut dyn Write,
    session: &mut Session,
    styles: &Mutex<StreamStyles<Q>>,
    partial: &PartialLineFlag,
    interactive_prompts: bool,
    both_tty: bool,
    raw_input: bool,
    use_termios: bool,
    mut check_sigint: F,
    take_pending: P,
) -> u8 {
    // Resolve terminal styles (including any OSC 11 background query) while
    // stdin is still in cooked mode, before printing the banner.
    styles.lock().expect("styles lock").warm();

    // Enter raw mode before printing the banner and first prompt so early
    // typed-ahead bytes are never double-echoed by cooked mode.
    let mut raw_guard = if use_termios && both_tty {
        Some(terminal::enter_raw_mode())
    } else {
        None
    };

    if interactive_prompts {
        let _ = writeln!(
            stdout,
            "flan {VERSION} (/help for help, /exit to exit; basic line input)"
        );
        let _ = stdout.flush();
    }

    let mut pending_stdin = PendingReader::new(stdin, take_pending);
    let mut entry_num = 0usize;
    let mut saw_sigint = false;
    let mut raw_buf = Vec::new();

    loop {
        if use_termios && both_tty && raw_guard.is_none() {
            raw_guard = Some(terminal::enter_raw_mode());
        }
        if interactive_prompts {
            let _ = write!(stdout, "> ");
            let _ = stdout.flush();
        }

        let read_res = if raw_input {
            read_raw_prompt_line(&mut pending_stdin, stdout, &mut raw_buf)
        } else {
            read_prompt_line(&mut pending_stdin, &mut raw_buf, &mut check_sigint)
        };

        let bytes = match read_res {
            PromptRead::Line(b) => {
                saw_sigint = false;
                b
            }
            PromptRead::Eof => {
                if both_tty {
                    let _ = writeln!(stdout);
                    let _ = stdout.flush();
                }
                return 0;
            }
            PromptRead::ClearLine => {
                saw_sigint = false;
                if both_tty {
                    let _ = write!(stdout, "\r\x1b[2K");
                    let _ = stdout.flush();
                }
                continue;
            }
            PromptRead::EmptyCtrlC => {
                if saw_sigint {
                    if both_tty {
                        let _ = writeln!(stdout);
                        let _ = stdout.flush();
                    }
                    return 0;
                }
                saw_sigint = true;
                if both_tty {
                    let _ = write!(stdout, "\r\x1b[2K");
                }
                let _ = write!(stdout, "{SIGINT_HINT}");
                let _ = stdout.flush();
                continue;
            }
            PromptRead::IoError(e) => {
                let _ = writeln!(stderr, "flan: {e}");
                return 1;
            }
        };

        // Restore cooked mode while evaluating the entry so child operations
        // and terminal I/O see normal terminal settings.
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
        if let Some(cmd) = parse_slash_command(trimmed) {
            match cmd {
                "exit" => return 0,
                "help" => {
                    let _ = writeln!(stdout, "{SESSION_HELP}");
                    let _ = stdout.flush();
                }
                other => {
                    write_session_error(
                        stderr,
                        partial,
                        &format!("Unknown command: `/{other}`. Try `/help`."),
                    );
                }
            }
            continue;
        }

        entry_num += 1;
        if let Some(code) =
            eval_session_entry(session, styles, entry, entry_num, stdout, stderr, partial)
        {
            if both_tty && partial.is_partial() {
                let _ = writeln!(stdout);
                let _ = stdout.flush();
                partial.reset();
            }
            return code;
        }
        if both_tty && partial.is_partial() {
            let _ = writeln!(stdout);
            let _ = stdout.flush();
            partial.reset();
        }
    }
}

fn eval_session_entry<Q: FnMut() -> Option<Rgb>>(
    session: &mut Session,
    styles: &Mutex<StreamStyles<Q>>,
    text: &str,
    entry_num: usize,
    stdout: &mut dyn Write,
    stderr: &mut dyn Write,
    partial: &PartialLineFlag,
) -> Option<u8> {
    let path = format!("entry{entry_num}");
    match session.eval(text, Some(&path), ParseMode::Repl) {
        Ok(Some(val)) => {
            let (palette, width) = styles.lock().expect("styles lock").stdout_style();
            match render_runtime_value(&val, palette, width) {
                Ok(rendered) => {
                    partial.note_bytes(b"\n");
                    let _ = writeln!(stdout, "{rendered}");
                    let _ = stdout.flush();
                }
                Err(e) => {
                    let msg = fval1::format_runtime_error(&e, Some(text), Some(&path));
                    write_session_error(stderr, partial, &msg);
                }
            }
            None
        }
        Ok(None) => None,
        Err(EvalError::Exit(code)) => Some(code),
        Err(e) => {
            let msg = e.format_with_source(Some(text), Some(&path));
            write_session_error(stderr, partial, &msg);
            if e.ends_run() {
                write_session_error(
                    stderr,
                    partial,
                    "Note: Checkpoint restored from before this entry.",
                );
            }
            None
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn stdio_session<Q: FnMut() -> Option<Rgb> + Send + 'static>(
    stdout_facts: StreamFacts,
    stderr_facts: StreamFacts,
    styles: &Arc<Mutex<StreamStyles<Q>>>,
    args: Vec<String>,
    argv: Vec<String>,
    env: BTreeMap<String, String>,
    partial: Option<PartialLineFlag>,
) -> Session {
    let (stdout_writer, stderr_writer): (Box<dyn Write + Send>, Box<dyn Write + Send>) =
        match partial {
            Some(flag) => (
                Box::new(TrackedWriter {
                    inner: StdoutWriter,
                    partial: flag.clone(),
                }),
                Box::new(TrackedWriter {
                    inner: io::stderr(),
                    partial: flag,
                }),
            ),
            None => (Box::new(StdoutWriter), Box::new(io::stderr())),
        };
    let styles_for_out = Arc::clone(styles);
    let styles_for_err = Arc::clone(styles);
    Session::with_grants(HostGrants {
        stdout_writer,
        stdout_is_tty: stdout_facts.is_terminal,
        stdout_cols: stdout_facts.columns,
        stdout_style: Some(Box::new(move || {
            styles_for_out.lock().expect("styles lock").stdout_style()
        })),
        stderr_writer,
        stderr_is_tty: stderr_facts.is_terminal,
        stderr_cols: stderr_facts.columns,
        stderr_style: Some(Box::new(move || {
            styles_for_err.lock().expect("styles lock").stderr_style()
        })),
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
    let stdout_facts = StreamFacts {
        is_terminal: stdout_is_tty,
        columns: if stdout_is_tty {
            terminal::stdout_columns()
        } else {
            None
        },
    };
    let stderr_facts = StreamFacts {
        is_terminal: stderr_is_tty,
        columns: if stderr_is_tty {
            terminal::stderr_columns()
        } else {
            None
        },
    };
    let env_map: BTreeMap<String, String> = env::vars_os()
        .filter_map(|(k, v)| {
            let key = k.to_str()?.to_owned();
            Some((key, v.to_string_lossy().into_owned()))
        })
        .collect();

    let status = match parse_cli(cli_args, stdin_is_tty) {
        CliAction::Help => {
            let mut out = StdoutWriter;
            let _ = writeln!(out, "{}", usage_text());
            let _ = out.flush();
            0
        }
        CliAction::Version => {
            let mut out = StdoutWriter;
            let _ = writeln!(out, "flan {VERSION}");
            let _ = out.flush();
            0
        }
        CliAction::UsageError(msg) => {
            eprintln!("flan: {msg}");
            eprintln!("Try `flan --help`.");
            2
        }
        CliAction::Eval { program, args, tty } => {
            let styles = Arc::new(Mutex::new(StreamStyles::new(
                tty,
                env_map.clone(),
                stdout_facts,
                stderr_facts,
                terminal::query_background,
            )));
            let mut session = stdio_session(
                stdout_facts,
                stderr_facts,
                &styles,
                args,
                raw_argv,
                env_map,
                None,
            );
            let mut out = StdoutWriter;
            let mut err = io::stderr();
            run_batch(
                &mut session,
                &styles,
                &program,
                "program",
                ParseMode::Eval,
                true,
                &mut out,
                &mut err,
            )
        }
        CliAction::File { path, args, tty } => match read_program_file(&path) {
            Ok((text, source_path)) => {
                let styles = Arc::new(Mutex::new(StreamStyles::new(
                    tty,
                    env_map.clone(),
                    stdout_facts,
                    stderr_facts,
                    terminal::query_background,
                )));
                let mut session = stdio_session(
                    stdout_facts,
                    stderr_facts,
                    &styles,
                    args,
                    raw_argv,
                    env_map,
                    None,
                );
                let mut out = StdoutWriter;
                let mut err = io::stderr();
                run_batch(
                    &mut session,
                    &styles,
                    &text,
                    &source_path,
                    ParseMode::Program,
                    false,
                    &mut out,
                    &mut err,
                )
            }
            Err(msg) => {
                eprintln!("{msg}");
                1
            }
        },
        CliAction::Interactive { tty } => {
            terminal::install_session_signal_handlers();
            let both_tty = stdin_is_tty && stdout_is_tty;
            let styles = Arc::new(Mutex::new(StreamStyles::new(
                tty,
                env_map.clone(),
                stdout_facts,
                stderr_facts,
                terminal::query_background,
            )));
            let partial = PartialLineFlag::default();
            let mut session = stdio_session(
                stdout_facts,
                stderr_facts,
                &styles,
                Vec::new(),
                raw_argv,
                env_map,
                Some(partial.clone()),
            );
            let mut stdin = io::stdin();
            let mut out = StdoutWriter;
            let mut err = io::stderr();
            run_session(
                &mut stdin,
                &mut out,
                &mut err,
                &mut session,
                &styles,
                &partial,
                true,
                both_tty,
                both_tty,
                both_tty,
                terminal::take_sigint,
                terminal::take_terminal_input,
            )
        }
    };

    ExitCode::from(status)
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::io::{self, Cursor, Read, Write};
    use std::sync::{Arc, Mutex};

    use flan::tty::{StreamFacts, StreamStyles, TtyOptions};
    use flan::{HostGrants, ParseMode, Session};

    use super::{
        CliAction, PartialLineFlag, SESSION_HELP, SIGINT_HINT, TrackedWriter, VERSION,
        decode_source_utf8, js_trim, parse_cli, parse_slash_command, parse_tty_option,
        read_program_file, run_batch, run_session,
    };

    #[derive(Clone, Default)]
    struct SharedBuf(Arc<Mutex<Vec<u8>>>);

    impl Write for SharedBuf {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    fn s(args: &[&str]) -> Vec<String> {
        args.iter().map(|x| (*x).to_string()).collect()
    }

    fn plain_styles() -> Mutex<StreamStyles<impl FnMut() -> Option<flan::tty::Rgb>>> {
        Mutex::new(StreamStyles::new(
            TtyOptions::none(),
            BTreeMap::new(),
            StreamFacts::default(),
            StreamFacts::default(),
            || None,
        ))
    }

    fn test_session(out: SharedBuf, err: SharedBuf, partial: Option<PartialLineFlag>) -> Session {
        let (stdout_writer, stderr_writer): (Box<dyn Write + Send>, Box<dyn Write + Send>) =
            match partial {
                Some(flag) => (
                    Box::new(TrackedWriter {
                        inner: out,
                        partial: flag.clone(),
                    }),
                    Box::new(TrackedWriter {
                        inner: err,
                        partial: flag,
                    }),
                ),
                None => (Box::new(out), Box::new(err)),
            };
        Session::with_grants(HostGrants {
            stdout_writer,
            stdout_is_tty: false,
            stdout_cols: None,
            stdout_style: None,
            stderr_writer,
            stderr_is_tty: false,
            stderr_cols: None,
            stderr_style: None,
            args: Vec::new(),
            argv: s(&["flan"]),
            env: BTreeMap::new(),
        })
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
    fn runs_eval_program_and_reports_utf8_and_directory_read_errors() {
        let out = SharedBuf::default();
        let err = SharedBuf::default();
        let mut res_out = Vec::new();
        let mut err_out = Vec::new();
        let styles = plain_styles();
        let mut session = test_session(out, err, None);
        let code = run_batch(
            &mut session,
            &styles,
            "const n = [1, 2, 3].length; => [n, n]",
            "program",
            ParseMode::Eval,
            true,
            &mut res_out,
            &mut err_out,
        );
        assert_eq!(code, 0);
        assert_eq!(String::from_utf8(res_out).unwrap(), "[\n  3,\n  3\n]\n");
        assert!(err_out.is_empty());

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

            let tty_dir_err = parse_tty_option("@/tmp").unwrap_err();
            assert_eq!(tty_dir_err, "--tty: /tmp: Cannot read: EISDIR.");
        }
    }

    #[test]
    fn renders_styled_eval_output_with_tty_option() {
        let tty = parse_tty_option("{ color: @ansi16, colorMode: @light, width: 50 }").unwrap();
        let styles = Mutex::new(StreamStyles::new(
            tty,
            BTreeMap::new(),
            StreamFacts::default(),
            StreamFacts::default(),
            || None,
        ));
        let mut session = test_session(SharedBuf::default(), SharedBuf::default(), None);
        let mut res_out = Vec::new();
        let mut err_out = Vec::new();
        let code = run_batch(
            &mut session,
            &styles,
            "{ a: 1, b: \"hi\" }",
            "program",
            ParseMode::Eval,
            true,
            &mut res_out,
            &mut err_out,
        );
        assert_eq!(code, 0);
        let rendered = String::from_utf8(res_out).unwrap();
        assert!(rendered.contains("\x1b[1;31ma\x1b[0m"));
        assert!(rendered.contains("\x1b[34m1\x1b[0m"));
        assert!(rendered.contains("\x1b[32m\"hi\"\x1b[0m"));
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
        let combined_out = SharedBuf::default();
        let combined_err = SharedBuf::default();
        let styles = plain_styles();
        let mut session = test_session(
            combined_out.clone(),
            combined_err.clone(),
            Some(partial.clone()),
        );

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
        let mut out_writer = combined_out.clone();
        let mut err_writer = combined_err.clone();

        let code = run_session(
            &mut input,
            &mut out_writer,
            &mut err_writer,
            &mut session,
            &styles,
            &partial,
            true,
            true,
            false,
            false,
            || false,
            Vec::new,
        );
        assert_eq!(code, 0);

        let out_text = String::from_utf8(combined_out.0.lock().unwrap().clone()).unwrap();
        assert!(out_text.starts_with(&format!("flan {VERSION} ")));
        assert!(out_text.contains("\"a\u{fffd}b\"\n"));
        assert!(out_text.contains("q\n> "));
        assert!(out_text.contains("20\n> 21\n"));

        let err_text = String::from_utf8(combined_err.0.lock().unwrap().clone()).unwrap();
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
        let out = SharedBuf::default();
        let err = SharedBuf::default();
        let styles = plain_styles();
        let mut session = test_session(out.clone(), err.clone(), Some(partial.clone()));
        let mut reader = SigintReader { step: 0 };
        let mut out_w = out.clone();
        let mut err_w = err.clone();
        let code = run_session(
            &mut reader,
            &mut out_w,
            &mut err_w,
            &mut session,
            &styles,
            &partial,
            true,
            true,
            false,
            false,
            || true,
            Vec::new,
        );
        assert_eq!(code, 0);
        assert_eq!(reader.step, 2);
        let out_text = String::from_utf8(out.0.lock().unwrap().clone()).unwrap();
        assert!(out_text.contains(SIGINT_HINT));
    }

    #[test]
    fn raw_prompt_handles_long_lines_ctrl_c_ctrl_d_backspace_typeahead_js_trim_and_non_tty_stdout()
    {
        // Banner and /help stay within 80 columns.
        let banner = format!("flan {VERSION} (/help for help, /exit to exit; basic line input)");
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

        // Raw prompt:
        // 1. Typeahead `{ => 1 }\n2\n` evaluates 1 before reading/echoing 2.
        // 2. Typing `12` + Ctrl-C clears silently (does NOT arm exit); then
        //    Ctrl-C on empty hints (does NOT exit); then typing `3` + Ctrl-D
        //    ignores Ctrl-D; backspace removes `3`; `4` + Enter evaluates 4;
        //    long line (> 1500 bytes) evaluates cleanly; U+FEFF-only line is
        //    skipped; Ctrl-D on empty line exits 0.
        let long_str = "a".repeat(1500);
        let mut script = Vec::new();
        script.extend_from_slice(b"{ => 1 }\r2\r");
        script.extend_from_slice(b"12\x03\x03"); // clear `12`, then hint (1st empty Ctrl-C)
        script.extend_from_slice(b"3\x04\x7f4\r"); // ignore Ctrl-D, backspace `3`, submit `4`
        script.extend_from_slice(format!("\"{long_str}\".length\r").as_bytes());
        script.extend_from_slice("\u{feff}\r".as_bytes());
        script.extend_from_slice(b"\x04"); // empty Ctrl-D -> exit 0

        let partial = PartialLineFlag::default();
        let out = SharedBuf::default();
        let err = SharedBuf::default();
        let styles = plain_styles();
        let mut session = test_session(out.clone(), err.clone(), Some(partial.clone()));
        let mut reader = Cursor::new(script);
        let mut out_w = out.clone();
        let mut err_w = err.clone();
        let code = run_session(
            &mut reader,
            &mut out_w,
            &mut err_w,
            &mut session,
            &styles,
            &partial,
            true,
            true,
            true,
            false,
            || false,
            Vec::new,
        );
        assert_eq!(code, 0);
        let out_text = String::from_utf8(out.0.lock().unwrap().clone()).unwrap();
        let err_text = String::from_utf8(err.0.lock().unwrap().clone()).unwrap();
        assert!(err_text.is_empty(), "unexpected stderr: {err_text:?}");
        // `{ => 1 }` result `1` must appear before `> 2`.
        let pos_one = out_text.find("1\n> 2\n").expect("expected 1 before > 2");
        let pos_two = out_text[pos_one..].find("2\n").unwrap();
        assert!(pos_two > 0);
        // Ctrl-C on `12` cleared silently, followed by one hint on empty Ctrl-C,
        // and did NOT exit before evaluating `4` and the 1500-char string.
        assert_eq!(out_text.matches(SIGINT_HINT).count(), 1);
        assert!(!out_text.contains("^C"));
        assert!(!out_text.contains("^D"));
        assert!(out_text.contains("\n4\n"));
        assert!(out_text.contains("\n1500\n"));

        // Non-TTY stdout (`both_tty = false`): no newline before prompt after
        // partial line, and no trailing newline on EOF.
        let partial2 = PartialLineFlag::default();
        let out2 = SharedBuf::default();
        let err2 = SharedBuf::default();
        let styles2 = plain_styles();
        let mut session2 = test_session(out2.clone(), err2.clone(), Some(partial2.clone()));
        let mut reader2 = Cursor::new(b"stdout.printStr(\"hi\")\n".to_vec());
        let mut out2_w = out2.clone();
        let mut err2_w = err2.clone();
        let code2 = run_session(
            &mut reader2,
            &mut out2_w,
            &mut err2_w,
            &mut session2,
            &styles2,
            &partial2,
            true,
            false,
            false,
            false,
            || false,
            Vec::new,
        );
        assert_eq!(code2, 0);
        let out2_text = String::from_utf8(out2.0.lock().unwrap().clone()).unwrap();
        assert!(
            out2_text.ends_with("> hi> "),
            "expected no extra newlines when stdout is not a tty, got: {out2_text:?}"
        );
    }

    #[test]
    fn session_warms_styles_before_banner_and_prepends_pending_terminal_input() {
        let partial = PartialLineFlag::default();
        let out = SharedBuf::default();
        let err = SharedBuf::default();
        let pending = Arc::new(Mutex::new(Vec::<u8>::new()));
        let pending_for_query = pending.clone();
        let out_for_query = out.clone();
        let mut env = BTreeMap::new();
        env.insert("TERM".to_string(), "xterm-256color".to_string());
        let styles = Mutex::new(StreamStyles::new(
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
                    out_for_query.0.lock().unwrap().is_empty(),
                    "query_background must run before banner"
                );
                // Simulate typed-ahead input captured alongside OSC 11 reply.
                pending_for_query
                    .lock()
                    .unwrap()
                    .extend_from_slice(b"10 * ");
                Some(flan::tty::Rgb::new(0x10, 0x10, 0x10))
            },
        ));
        let mut session = test_session(out.clone(), err.clone(), Some(partial.clone()));
        let mut reader = Cursor::new(b"1 + 1\r/exit\r".to_vec());
        let mut out_w = out.clone();
        let mut err_w = err.clone();
        let code = run_session(
            &mut reader,
            &mut out_w,
            &mut err_w,
            &mut session,
            &styles,
            &partial,
            true,
            true,
            true,
            false,
            || false,
            || std::mem::take(&mut *pending.lock().unwrap()),
        );
        assert_eq!(code, 0);
        let out_text = String::from_utf8(out.0.lock().unwrap().clone()).unwrap();
        let err_text = String::from_utf8(err.0.lock().unwrap().clone()).unwrap();
        assert!(err_text.is_empty(), "unexpected stderr: {err_text:?}");
        // Dark palette at xterm256 renders Int `11` with ANSI SGR.
        assert!(
            out_text.contains("\x1b[38;5;104m11\x1b[0m"),
            "expected styled dark-palette 11, got: {out_text:?}"
        );
    }
}
