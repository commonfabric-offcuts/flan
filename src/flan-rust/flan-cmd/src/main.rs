//! Native `flan` command-line tool and interactive REPL.

mod terminal;

use std::collections::BTreeMap;
use std::env;
use std::fs;
use std::io::{self, BufRead, IsTerminal, Read, Write};
use std::process::ExitCode;

use flan::tty::{
    AnsiRenderer, Palette, RenderWidth, Rgb, StreamFacts, StreamStyles, TTY_HELP_KEYS, TtyOptions,
};
use flan::{
    HostGrants, Layout, ParseMode, RuntimeError, RuntimeValue, Session, SyntaxLocation, fval1,
    parse_value, stringify_runtime_debug, write_runtime_debug,
};

const VERSION: &str = env!("CARGO_PKG_VERSION");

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
is the program's AST, as FVAL1. The arguments after the program are `args`
(granted), as strings. Options come before the program; everything after it is
an argument.

Options:
  --eval                    Take the program's text in place of its path,
                            and print its last statement's value, if any.
  --debug-ast[=docs]        Write the program's AST, as FVAL1, instead of
                            running it; with `=docs`, with the text of its
                            doc comments.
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

const REPL_HELP: &str = "\
Interactive flan session. Enter a Flan expression or statement per line.
Commands:
  /help   Show this help message.
  /exit   End the session (or press Ctrl-D).";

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
        let bytes = fs::read(path).map_err(|e| {
            format!(
                "--tty: {}: Cannot open file: {}.",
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

    if debug_ast {
        if at == raw_args.len() {
            return CliAction::UsageError("`--debug-ast` needs a program.".to_string());
        }
        return CliAction::UsageError("`--debug-ast` is not supported yet.".to_string());
    }

    if at == raw_args.len() {
        if evaluate {
            return CliAction::UsageError("`--eval` needs a program.".to_string());
        }
        if stdin_is_tty {
            return CliAction::Interactive { tty };
        }
        return CliAction::UsageError(
            "Missing program path (use `flan -` to read a program from stdin).".to_string(),
        );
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
            .map_err(|e| format!("flan: stdin: Cannot open file: {}.", errno_code_of(&e)))?;
        let text = decode_source_utf8(bytes, "stdin")?;
        Ok((text, "stdin".to_string()))
    } else {
        let bytes = fs::read(path).map_err(|e| {
            format!(
                "flan: {}: Cannot open file: {}.",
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
    styles: &mut StreamStyles<Q>,
    text: &str,
    source_path: &str,
    mode: ParseMode,
    print_result: bool,
    result_out: &mut dyn Write,
    err_out: &mut dyn Write,
) -> u8 {
    match session.eval(text, Some(source_path), mode) {
        Ok(Some(val)) if print_result => {
            let (palette, width) = styles.stdout_style();
            match render_runtime_value(&val, palette, width) {
                Ok(rendered) => {
                    let _ = writeln!(result_out, "{rendered}");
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

fn run_repl<Q: FnMut() -> Option<Rgb>>(
    stdin: &mut dyn BufRead,
    stdout: &mut dyn Write,
    stderr: &mut dyn Write,
    session: &mut Session,
    styles: &mut StreamStyles<Q>,
    interactive_prompts: bool,
) -> u8 {
    let mut entry_num = 0usize;
    let mut line = String::new();

    loop {
        if interactive_prompts {
            let _ = write!(stdout, "> ");
            let _ = stdout.flush();
        }
        line.clear();
        match stdin.read_line(&mut line) {
            Ok(0) => {
                if interactive_prompts {
                    let _ = writeln!(stdout);
                }
                return 0;
            }
            Ok(_) => {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if trimmed == "/exit" || trimmed == "/quit" {
                    return 0;
                }
                if trimmed == "/help" {
                    let _ = writeln!(stdout, "{REPL_HELP}");
                    continue;
                }
                entry_num += 1;
                eval_repl_entry(session, styles, &line, entry_num, stdout, stderr);
            }
            Err(e) => {
                let _ = writeln!(stderr, "flan: {e}");
                return 1;
            }
        }
    }
}

fn eval_repl_entry<Q: FnMut() -> Option<Rgb>>(
    session: &mut Session,
    styles: &mut StreamStyles<Q>,
    text: &str,
    entry_num: usize,
    stdout: &mut dyn Write,
    stderr: &mut dyn Write,
) {
    let path = format!("entry{entry_num}");
    match session.eval(text, Some(&path), ParseMode::Repl) {
        Ok(Some(val)) => {
            let (palette, width) = styles.stdout_style();
            match render_runtime_value(&val, palette, width) {
                Ok(rendered) => {
                    let _ = writeln!(stdout, "{rendered}");
                }
                Err(e) => {
                    let _ = writeln!(
                        stderr,
                        "{}",
                        fval1::format_runtime_error(&e, Some(text), Some(&path))
                    );
                }
            }
        }
        Ok(None) => {}
        Err(e) => {
            let _ = writeln!(stderr, "{}", e.format_with_source(Some(text), Some(&path)));
            if e.ends_run() {
                let _ = writeln!(stderr, "Note: Checkpoint restored from before this entry.");
            }
        }
    }
}

fn stdio_session(
    stdout_facts: StreamFacts,
    stderr_facts: StreamFacts,
    args: Vec<String>,
    argv: Vec<String>,
    env: BTreeMap<String, String>,
) -> Session {
    Session::with_grants(HostGrants {
        stdout_writer: Box::new(io::stdout()),
        stdout_is_tty: stdout_facts.is_terminal,
        stdout_cols: stdout_facts.columns,
        stderr_writer: Box::new(io::stderr()),
        stderr_is_tty: stderr_facts.is_terminal,
        stderr_cols: stderr_facts.columns,
        args,
        argv,
        env,
    })
}

fn main() -> ExitCode {
    let raw_argv: Vec<String> = env::args().collect();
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
    let env_map: BTreeMap<String, String> = env::vars().collect();

    let status = match parse_cli(cli_args, stdin_is_tty) {
        CliAction::Help => {
            println!("{}", usage_text());
            0
        }
        CliAction::Version => {
            println!("flan {VERSION}");
            0
        }
        CliAction::UsageError(msg) => {
            eprintln!("flan: {msg}");
            eprintln!("Try `flan --help`.");
            2
        }
        CliAction::Eval { program, args, tty } => {
            let mut styles = StreamStyles::new(
                tty,
                env_map.clone(),
                stdout_facts,
                stderr_facts,
                terminal::query_background,
            );
            let mut session = stdio_session(stdout_facts, stderr_facts, args, raw_argv, env_map);
            let mut out = io::stdout();
            let mut err = io::stderr();
            run_batch(
                &mut session,
                &mut styles,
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
                let mut styles = StreamStyles::new(
                    tty,
                    env_map.clone(),
                    stdout_facts,
                    stderr_facts,
                    terminal::query_background,
                );
                let mut session =
                    stdio_session(stdout_facts, stderr_facts, args, raw_argv, env_map);
                let mut out = io::stdout();
                let mut err = io::stderr();
                run_batch(
                    &mut session,
                    &mut styles,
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
            let mut styles = StreamStyles::new(
                tty,
                env_map.clone(),
                stdout_facts,
                stderr_facts,
                terminal::query_background,
            );
            let mut session =
                stdio_session(stdout_facts, stderr_facts, Vec::new(), raw_argv, env_map);
            let stdin = io::stdin();
            let mut stdin_lock = stdin.lock();
            let mut out = io::stdout();
            let mut err = io::stderr();
            run_repl(
                &mut stdin_lock,
                &mut out,
                &mut err,
                &mut session,
                &mut styles,
                true,
            )
        }
    };

    ExitCode::from(status)
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::io::{self, Cursor, Write};
    use std::sync::{Arc, Mutex};

    use flan::tty::{StreamFacts, StreamStyles, TtyOptions};
    use flan::{HostGrants, ParseMode, Session};

    use super::{CliAction, decode_source_utf8, parse_cli, parse_tty_option, run_batch, run_repl};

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

    fn plain_styles() -> StreamStyles<impl FnMut() -> Option<flan::tty::Rgb>> {
        StreamStyles::new(
            TtyOptions::none(),
            BTreeMap::new(),
            StreamFacts::default(),
            StreamFacts::default(),
            || None,
        )
    }

    #[test]
    fn parses_cli_flags_and_usage_errors() {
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
    fn runs_eval_program_and_reports_utf8_and_runtime_errors() {
        let out = SharedBuf::default();
        let err = SharedBuf::default();
        let mut res_out = Vec::new();
        let mut err_out = Vec::new();
        let mut styles = plain_styles();
        let mut session = Session::with_grants(HostGrants {
            stdout_writer: Box::new(out.clone()),
            stdout_is_tty: false,
            stdout_cols: None,
            stderr_writer: Box::new(err.clone()),
            stderr_is_tty: false,
            stderr_cols: None,
            args: Vec::new(),
            argv: s(&["flan", "--eval"]),
            env: BTreeMap::new(),
        });
        let code = run_batch(
            &mut session,
            &mut styles,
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
    }

    #[test]
    fn renders_styled_eval_output_with_tty_option() {
        let tty = parse_tty_option("{ color: @ansi16, colorMode: @light, width: 50 }").unwrap();
        let mut styles = StreamStyles::new(
            tty,
            BTreeMap::new(),
            StreamFacts::default(),
            StreamFacts::default(),
            || None,
        );
        let mut session = Session::with_streams(
            Box::new(SharedBuf::default()),
            false,
            None,
            Box::new(SharedBuf::default()),
            false,
            None,
        );
        let mut res_out = Vec::new();
        let mut err_out = Vec::new();
        let code = run_batch(
            &mut session,
            &mut styles,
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
    fn runs_interactive_repl_with_underscore_error_recovery_and_rollback() {
        let out_stream = SharedBuf::default();
        let err_stream = SharedBuf::default();
        let mut styles = plain_styles();
        let mut session = Session::with_streams(
            Box::new(out_stream),
            false,
            None,
            Box::new(err_stream),
            false,
            None,
        );
        let script = "let x = 10\n{ => x + 5 }\n_ + 1\n1 / 0\nx = 99; 2 ** 600000\nx * 2\n/exit\n";
        let mut input = Cursor::new(script.as_bytes());
        let mut out = Vec::new();
        let mut err = Vec::new();

        let code = run_repl(
            &mut input,
            &mut out,
            &mut err,
            &mut session,
            &mut styles,
            false,
        );
        assert_eq!(code, 0);
        assert_eq!(String::from_utf8(out).unwrap(), "15\n16\n20\n");
        let err_text = String::from_utf8(err).unwrap();
        assert!(err_text.contains("entry4:1:1-5: Division by zero.\n"));
        assert!(err_text.contains("Note: Checkpoint restored from before this entry.\n"));
    }
}
