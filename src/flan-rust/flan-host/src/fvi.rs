//! Host for running `src/flan-system/programs/fviMain.flan` (the `fvi` CLI),
//! implementing the host contract in `src/flan-system/README.md` ("What a host
//! does for `fviMain`"), based on `src/flan-js/fvi/private/FviHost.js` and
//! `RunOutput.js`.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use flan::data_model::{Problem, RuntimeError, Value};
use flan::exec::{ByteSource, FileOpenError, FileOpener, StreamWriteError, SystemProgramOutcome};
use flan::fval1::SpanKind;
use flan::tty::{ColorMode, Palette, PaletteKey, RenderWidth, Rgb, StreamFacts};
use flan::util::FlanStringAtom;
use flan::{EvalError, HostGrants, RuntimeValue, Session, TerminalFacility};

use crate::grants::{ProcessFacts, ProcessTerminalFacility};
use crate::streams::{
    OsFileOpener, OsRawFile, ProcessStdinSource, READER_GONE_STATUS, RawFileIo, RunStatus,
    StandardStreams, StyleProvider, WRITE_FAILED_STATUS, open_output_file,
};
use crate::terminal;

/// Result-file opener abstraction used by [`FviHostIo`] (backed by
/// [`open_output_file`] in production and injectable in tests).
pub type ResultFileOpener = Box<
    dyn Fn(&FlanStringAtom, bool) -> Result<(Box<dyn RawFileIo>, StreamFacts), FileOpenError>
        + Send
        + Sync,
>;

/// Terminal background-color query function used by [`FviStreamDefaults`].
pub type BackgroundQuery = Box<dyn FnMut() -> Option<Rgb> + Send>;

/// I/O environment for one run of `fvi`, allowing both the native / WASI
/// process entry point ([`run_process`]) and in-process unit tests to share the
/// exact same host implementation.
pub struct FviHostIo {
    /// Raw process `argv` (program name first, followed by CLI arguments).
    pub argv: Vec<String>,
    /// Environment variables.
    pub env: BTreeMap<String, String>,
    /// Whether `stdin` is a terminal.
    pub stdin_is_tty: bool,
    /// `stdin` byte source.
    pub stdin_source: Box<dyn ByteSource>,
    /// `fileSystem` opener.
    pub file_opener: Arc<dyn FileOpener>,
    /// Shared standard-stream coordinator (`stdout`, `stderr`, and held output).
    pub streams: StandardStreams,
    /// Terminal facts for `stdout`.
    pub stdout_facts: StreamFacts,
    /// Terminal facts for `stderr`.
    pub stderr_facts: StreamFacts,
    /// Controlling terminal facility exposed to the `terminal` grant.
    pub terminal: Option<Arc<dyn TerminalFacility>>,
    /// Lazily invoked background-color query for `setStreamDefaults` when a
    /// stream has both `light` and `dark` palettes.
    pub query_background: BackgroundQuery,
    /// Opens a result file for `openResultFile(path, append, notTerminal)` when
    /// `path != "-"`.
    pub open_result_file: ResultFileOpener,
}

impl FviHostIo {
    /// Builds an [`FviHostIo`] wired to the real process descriptors,
    /// filesystem, and controlling terminal (works on both Unix and WASI).
    pub fn from_process(mut facts: ProcessFacts) -> Self {
        if facts.argv.is_empty() {
            facts.argv.push("fvi".to_string());
        }
        // `allow_terminal` starts `false` until `openResultFile` is called
        // (`fvi-host-contract`: `endPartialLine` does nothing before
        // `openResultFile` has been called).
        let streams = StandardStreams::process(true, None).with_batch_partial(
            facts.stdout_facts.is_terminal,
            facts.stderr_facts.is_terminal,
            false,
        );
        let stdin_source: Box<dyn ByteSource> = if facts.stdin_is_tty {
            Box::new(ProcessStdinSource::new(
                streams.clone(),
                terminal::take_terminal_input,
            ))
        } else {
            Box::new(ProcessStdinSource::new(streams.clone(), Vec::new))
        };
        let file_opener: Arc<dyn FileOpener> = Arc::new(OsFileOpener::new(streams.clone()));
        Self {
            argv: facts.argv,
            env: facts.env,
            stdin_is_tty: facts.stdin_is_tty,
            stdin_source,
            file_opener,
            streams,
            stdout_facts: facts.stdout_facts,
            stderr_facts: facts.stderr_facts,
            terminal: Some(Arc::new(ProcessTerminalFacility)),
            query_background: Box::new(terminal::query_background),
            open_result_file: Box::new(|path, append| {
                let opened = open_output_file(path, append)?;
                Ok((Box::new(OsRawFile(opened.file)), opened.facts))
            }),
        }
    }
}

struct PerStreamDefault {
    width: RenderWidth,
    palettes: Vec<(ColorMode, Value)>,
    resolved: Option<Palette>,
}

struct FviStreamDefaultsInner {
    stdout: PerStreamDefault,
    stderr: PerStreamDefault,
    query_bg: BackgroundQuery,
    bg_mode: Option<ColorMode>,
}

impl FviStreamDefaultsInner {
    fn resolve_palette(&mut self, is_stdout: bool) -> Option<Palette> {
        let mode = {
            let stream = if is_stdout {
                &self.stdout
            } else {
                &self.stderr
            };
            if stream.palettes.is_empty() {
                return None;
            }
            if let Some(ref pal) = stream.resolved {
                return Some(pal.clone());
            }
            if stream.palettes.len() == 1 {
                stream.palettes[0].0
            } else {
                // Borrow `query_bg` without holding `stream`.
                if let Some(m) = self.bg_mode {
                    m
                } else {
                    let m = (self.query_bg)()
                        .map(Rgb::color_mode)
                        .unwrap_or(ColorMode::Light);
                    self.bg_mode = Some(m);
                    m
                }
            }
        };
        let stream = if is_stdout {
            &mut self.stdout
        } else {
            &mut self.stderr
        };
        let val = stream
            .palettes
            .iter()
            .find(|(m, _)| *m == mode)
            .or_else(|| stream.palettes.first())
            .map(|(_, v)| v)?;
        let pal = Palette::from_value(val).ok()?;
        stream.resolved = Some(pal.clone());
        Some(pal)
    }
}

/// Shared [`StyleProvider`] dynamically configured by `fviMain`'s
/// `setStreamDefaults(forStdout, forStderr)`.
struct FviStreamDefaults {
    inner: Mutex<FviStreamDefaultsInner>,
}

impl FviStreamDefaults {
    fn new(query_bg: BackgroundQuery) -> Self {
        Self {
            inner: Mutex::new(FviStreamDefaultsInner {
                stdout: PerStreamDefault {
                    width: RenderWidth::Unlimited,
                    palettes: Vec::new(),
                    resolved: None,
                },
                stderr: PerStreamDefault {
                    width: RenderWidth::Unlimited,
                    palettes: Vec::new(),
                    resolved: None,
                },
                query_bg,
                bg_mode: None,
            }),
        }
    }

    fn set_defaults(&self, for_stdout: &Value, for_stderr: &Value) {
        let mut guard = self.inner.lock().expect("fvi styles mutex not poisoned");
        guard.stdout = parse_stream_default(for_stdout);
        guard.stderr = parse_stream_default(for_stderr);
    }
}

impl StyleProvider for FviStreamDefaults {
    fn warm(&self) {}

    fn stdout_style(&self) -> (Option<Palette>, RenderWidth) {
        self.defaults_for(true, false, None)
    }

    fn defaults_for(
        &self,
        is_stdout: bool,
        explicit_palette: bool,
        explicit_width: Option<RenderWidth>,
    ) -> (Option<Palette>, RenderWidth) {
        let mut guard = self.inner.lock().expect("fvi styles mutex not poisoned");
        let default_width = if is_stdout {
            guard.stdout.width
        } else {
            guard.stderr.width
        };
        let width = explicit_width.unwrap_or(default_width);
        let palette = if explicit_palette {
            None
        } else {
            let mut pal = guard.resolve_palette(is_stdout);
            if matches!(width, RenderWidth::Unlimited) {
                pal = pal.map(|p| p.without(PaletteKey::Kind(SpanKind::Border)));
            }
            pal
        };
        (palette, width)
    }
}

fn parse_stream_default(val: &Value) -> PerStreamDefault {
    let Value::Record(rec) = val else {
        return PerStreamDefault {
            width: RenderWidth::Unlimited,
            palettes: Vec::new(),
            resolved: None,
        };
    };
    let width = match rec.get(&FlanStringAtom::from("width")) {
        Some(Value::Int(n)) => {
            usize::try_from(n.as_bigint()).map_or(RenderWidth::Unlimited, RenderWidth::Columns)
        }
        _ => RenderWidth::Unlimited,
    };
    let mut palettes = Vec::new();
    if let Some(Value::Record(pals)) = rec.get(&FlanStringAtom::from("palettes")) {
        for (k, v) in pals.iter() {
            if let Some(mode) = k.as_ascii().and_then(ColorMode::from_name) {
                palettes.push((mode, v.clone()));
            }
        }
    }
    PerStreamDefault {
        width,
        palettes,
        resolved: None,
    }
}

struct HostContext {
    subject: String,
    status: u8,
}

impl Default for HostContext {
    fn default() -> Self {
        Self {
            subject: String::new(),
            status: 2,
        }
    }
}

/// Runs the embedded `fviMain` system Flan program over the current process's
/// real I/O and returns the process exit status.
pub fn run_process(facts: ProcessFacts) -> u8 {
    run_fvi_with_io(FviHostIo::from_process(facts))
}

/// Runs the embedded `fviMain` system Flan program over `io` and returns the
/// exit status.
pub fn run_fvi_with_io(io: FviHostIo) -> u8 {
    run_system_fvi_inner(io, None)
}

/// Runs a custom stand-in system Flan program over `io` (for host-contract
/// unit tests) and returns the exit status.
pub fn run_fvi_program_text_with_io(program_name: &str, text: &str, io: FviHostIo) -> u8 {
    run_system_fvi_inner(io, Some((program_name, text)))
}

fn run_system_fvi_inner(io: FviHostIo, override_program: Option<(&str, &str)>) -> u8 {
    let streams = io.streams;
    let stdout_facts = io.stdout_facts;
    let stderr_facts = io.stderr_facts;
    let styles = Arc::new(FviStreamDefaults::new(io.query_background));
    let style_provider: Arc<dyn StyleProvider> = styles.clone();

    let mut session = Session::with_grants(HostGrants {
        stdin_source: io.stdin_source,
        stdin_is_tty: io.stdin_is_tty,
        stdin_closed: false,
        file_opener: io.file_opener,
        stdout_writer: streams.stdout_grant_styled(Arc::clone(&style_provider)),
        stdout_is_tty: stdout_facts.is_terminal,
        stdout_cols: stdout_facts.columns,
        stderr_writer: streams.stderr_grant_styled(style_provider),
        stderr_is_tty: stderr_facts.is_terminal,
        stderr_cols: stderr_facts.columns,
        terminal: io.terminal,
        args: Vec::new(),
        argv: io.argv,
        env: io.env,
    });

    let context = Arc::new(Mutex::new(HostContext::default()));
    let result_opened = Arc::new(Mutex::new(false));
    let open_fn = Arc::new(io.open_result_file);

    let end_partial_fn = {
        let streams = streams.clone();
        session.alloc_host_fn(
            "endPartialLine",
            0,
            Box::new(move |_args, _ctx| match streams.end_partial_line_raw() {
                Ok(()) | Err(StreamWriteError::Interrupted) => Ok(None),
                Err(StreamWriteError::ReaderGone) => Err(EvalError::ReaderGone),
                Err(StreamWriteError::Failed { stream, why }) => {
                    let object_name = stream.map(FlanStringAtom::from);
                    let re = RuntimeError::try_new(Problem::StreamWriteFailed {
                        object_name,
                        why: FlanStringAtom::from(why),
                    })
                    .unwrap_or_else(|_| RuntimeError::symbol_too_long());
                    Err(EvalError::Runtime(re))
                }
            }),
        )
    };

    let note_context_fn = {
        let context = Arc::clone(&context);
        session.alloc_host_fn(
            "noteContext",
            2,
            Box::new(move |args, _ctx| {
                let subject = match &args[0] {
                    RuntimeValue::Data(Value::String(s)) => s.to_string_lossy().into_owned(),
                    _ => String::new(),
                };
                let status = match &args[1] {
                    RuntimeValue::Data(Value::Int(n)) => u8::try_from(n.as_bigint()).unwrap_or(1),
                    _ => 1,
                };
                let mut guard = context.lock().expect("fvi context mutex not poisoned");
                guard.subject = subject;
                guard.status = status;
                Ok(None)
            }),
        )
    };

    let open_result_file_fn = {
        let streams = streams.clone();
        let result_opened = Arc::clone(&result_opened);
        let open_fn = Arc::clone(&open_fn);
        session.alloc_host_fn(
            "openResultFile",
            3,
            Box::new(move |args, ctx| {
                let path = match &args[0] {
                    RuntimeValue::Data(Value::String(s)) => s.to_atom(),
                    _ => FlanStringAtom::from("-"),
                };
                let append = matches!(&args[1], RuntimeValue::Data(Value::Boolean(true)));
                let not_terminal = matches!(&args[2], RuntimeValue::Data(Value::Boolean(true)));

                {
                    let mut opened_guard = result_opened
                        .lock()
                        .expect("result_opened mutex not poisoned");
                    if *opened_guard {
                        let re = RuntimeError::try_new(Problem::EngineFailure {
                            kind: FlanStringAtom::from("other"),
                            message: Some(FlanStringAtom::from("result file opened twice")),
                        })
                        .unwrap_or_else(|_| RuntimeError::symbol_too_long())
                        .ending_run();
                        return Err(EvalError::Runtime(re));
                    }
                    *opened_guard = true;
                }

                let (stream_name, writer, facts) = if path.as_ascii() == Some("-") {
                    let writer = streams
                        .attach_result_file("stdout".to_string(), None, not_terminal)
                        .map_err(map_flush_error)?;
                    (FlanStringAtom::from("stdout"), writer, stdout_facts)
                } else {
                    let (raw_file, facts) = match open_fn(&path, append) {
                        Ok(res) => res,
                        Err(e) => {
                            *result_opened
                                .lock()
                                .expect("result_opened mutex not poisoned") = false;
                            let re = RuntimeError::try_new(Problem::FileOpenFailed {
                                why: e.code.map(FlanStringAtom::from),
                            })
                            .unwrap_or_else(|_| RuntimeError::symbol_too_long());
                            return Err(EvalError::Runtime(re));
                        }
                    };
                    let writer = streams
                        .attach_result_file(
                            path.to_string_lossy().into_owned(),
                            Some((raw_file, facts.is_terminal)),
                            not_terminal,
                        )
                        .map_err(map_flush_error)?;
                    (path, writer, facts)
                };

                let is_terminal = facts.is_terminal && !not_terminal;
                let columns = if is_terminal { facts.columns } else { None };
                let handle = ctx.alloc_output_stream(stream_name, writer, is_terminal, columns);
                Ok(Some(RuntimeValue::OutputStream(handle)))
            }),
        )
    };

    let set_stream_defaults_fn = {
        let styles = Arc::clone(&styles);
        session.alloc_host_fn(
            "setStreamDefaults",
            2,
            Box::new(move |args, _ctx| {
                if let (RuntimeValue::Data(for_out), RuntimeValue::Data(for_err)) =
                    (&args[0], &args[1])
                {
                    styles.set_defaults(for_out, for_err);
                }
                Ok(None)
            }),
        )
    };

    let extra_grant = vec![
        (FlanStringAtom::from("endPartialLine"), end_partial_fn),
        (FlanStringAtom::from("noteContext"), note_context_fn),
        (FlanStringAtom::from("openResultFile"), open_result_file_fn),
        (
            FlanStringAtom::from("setStreamDefaults"),
            set_stream_defaults_fn,
        ),
    ];

    let outcome = match override_program {
        Some((name, text)) => session.run_system_program_text(name, text, extra_grant),
        None => session.run_system_program("fviMain", extra_grant),
    };

    let run_status = match outcome {
        Ok(SystemProgramOutcome::Returned) => RunStatus::Exit(0),
        Ok(SystemProgramOutcome::Exited(code)) => RunStatus::Exit(code),
        Ok(SystemProgramOutcome::ReaderGone) => RunStatus::ReaderGone,
        Ok(SystemProgramOutcome::Error {
            is_located,
            message,
        }) => report_host_error(&streams, &context, is_located, &message),
        Err(err) => {
            let msg = err.format_with_source(None, None);
            report_host_error(&streams, &context, false, &msg)
        }
    };

    streams.finish_run(run_status)
}

fn map_flush_error(err: StreamWriteError) -> EvalError {
    match err {
        StreamWriteError::ReaderGone => EvalError::ReaderGone,
        StreamWriteError::Interrupted => EvalError::Interrupted,
        StreamWriteError::Failed { stream, why } => {
            let object_name = stream.map(FlanStringAtom::from);
            let re = RuntimeError::try_new(Problem::StreamWriteFailed {
                object_name,
                why: FlanStringAtom::from(why),
            })
            .unwrap_or_else(|_| RuntimeError::symbol_too_long());
            EvalError::Runtime(re)
        }
    }
}

fn report_host_error(
    streams: &StandardStreams,
    context: &Mutex<HostContext>,
    is_located: bool,
    message: &str,
) -> RunStatus {
    let (subject, status) = {
        let guard = context.lock().expect("fvi context mutex not poisoned");
        (guard.subject.clone(), guard.status)
    };
    if let Err(code) = streams.end_partial_line() {
        return if code == READER_GONE_STATUS {
            RunStatus::ReaderGone
        } else {
            RunStatus::Exit(code)
        };
    }
    let line = if subject.is_empty() || is_located {
        message.to_string()
    } else {
        format!("{subject}: {message}")
    };
    match streams.write_stderr_line(&line) {
        Ok(()) => RunStatus::Exit(status),
        Err(READER_GONE_STATUS) => RunStatus::ReaderGone,
        Err(_) => RunStatus::Exit(WRITE_FAILED_STATUS),
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};

    use flan::exec::{
        ByteSource, FileKind, FileOpenError, FileOpener, StreamReadError, StreamWriteError,
    };
    use flan::tty::{Rgb, StreamFacts};
    use flan::util::FlanString;

    use crate::streams::{RawFdIo, RawFileIo, StandardStreams};

    use super::{FviHostIo, run_fvi_program_text_with_io, run_fvi_with_io};

    struct SliceSource {
        data: Vec<u8>,
        pos: usize,
        streams: StandardStreams,
    }

    impl ByteSource for SliceSource {
        fn read(&mut self, buf: &mut [u8]) -> Result<usize, StreamReadError> {
            self.streams
                .flush_stdout_before_read()
                .map_err(StreamReadError::FlushWrite)?;
            if self.pos >= self.data.len() || buf.is_empty() {
                return Ok(0);
            }
            let n = buf.len().min(self.data.len() - self.pos);
            buf[..n].copy_from_slice(&self.data[self.pos..self.pos + n]);
            self.pos += n;
            Ok(n)
        }
    }

    struct DenyOpener;

    impl FileOpener for DenyOpener {
        fn open_read(&self, _path: &FlanString) -> Result<Box<dyn ByteSource>, FileOpenError> {
            Err(FileOpenError::new(Some("ENOENT".to_string())))
        }

        fn open_write(
            &self,
            _path: &FlanString,
            _append: bool,
        ) -> Result<Box<dyn flan::exec::StreamWriter>, FileOpenError> {
            Err(FileOpenError::new(Some("ENOENT".to_string())))
        }

        fn kind_of(&self, _path: &FlanString) -> Result<Option<FileKind>, FileOpenError> {
            Ok(None)
        }

        fn sub_directory(
            &self,
            _path: &FlanString,
            _follow_links: bool,
        ) -> Result<Arc<dyn FileOpener>, FileOpenError> {
            Err(FileOpenError::new(Some("ENOENT".to_string())))
        }
    }

    #[derive(Clone, Default)]
    struct MockLog {
        stdout: Vec<u8>,
        stderr: Vec<u8>,
        file: Vec<u8>,
        events: Vec<(String, Vec<u8>)>,
        stdout_err: Option<StreamWriteError>,
        stderr_err: Option<StreamWriteError>,
        file_err: Option<StreamWriteError>,
        fail_stdout_after: Option<usize>,
        stdout_writes: usize,
        fail_stderr_after: Option<usize>,
        stderr_writes: usize,
    }

    struct MockFdIo {
        log: Arc<Mutex<MockLog>>,
    }

    impl RawFdIo for MockFdIo {
        fn write_fd(&mut self, fd: i32, bytes: &[u8]) -> Result<(), StreamWriteError> {
            let mut log = self.log.lock().expect("mock log");
            if fd == 1 {
                log.stdout_writes += 1;
                if let Some(after) = log.fail_stdout_after
                    && log.stdout_writes > after
                    && let Some(err) = log.stdout_err.clone()
                {
                    return Err(err);
                } else if log.fail_stdout_after.is_none()
                    && let Some(err) = log.stdout_err.clone()
                {
                    return Err(err);
                }
                log.stdout.extend_from_slice(bytes);
                log.events.push(("stdout".to_string(), bytes.to_vec()));
            } else {
                log.stderr_writes += 1;
                if let Some(after) = log.fail_stderr_after
                    && log.stderr_writes > after
                    && let Some(err) = log.stderr_err.clone()
                {
                    return Err(err);
                } else if log.fail_stderr_after.is_none()
                    && let Some(err) = log.stderr_err.clone()
                {
                    return Err(err);
                }
                log.stderr.extend_from_slice(bytes);
                log.events.push(("stderr".to_string(), bytes.to_vec()));
            }
            Ok(())
        }
    }

    struct MockFileIo {
        log: Arc<Mutex<MockLog>>,
    }

    impl RawFileIo for MockFileIo {
        fn write_all_bytes(&mut self, bytes: &[u8]) -> Result<(), StreamWriteError> {
            let mut log = self.log.lock().expect("mock log");
            if let Some(err) = log.file_err.clone() {
                return Err(err);
            }
            log.file.extend_from_slice(bytes);
            log.events.push(("file".to_string(), bytes.to_vec()));
            Ok(())
        }
    }

    fn make_mock_io(
        argv: &[&str],
        stdin: &[u8],
        stdout_facts: StreamFacts,
        stderr_facts: StreamFacts,
        file_facts: StreamFacts,
        bg_reply: Option<Rgb>,
    ) -> (FviHostIo, Arc<Mutex<MockLog>>, Arc<AtomicUsize>) {
        let log = Arc::new(Mutex::new(MockLog::default()));
        let bg_queries = Arc::new(AtomicUsize::new(0));
        let streams = StandardStreams::with_io(
            Box::new(MockFdIo {
                log: Arc::clone(&log),
            }),
            true,
            None,
        )
        .with_batch_partial(stdout_facts.is_terminal, stderr_facts.is_terminal, false);
        let stdin_source: Box<dyn ByteSource> = Box::new(SliceSource {
            data: stdin.to_vec(),
            pos: 0,
            streams: streams.clone(),
        });
        let bg_count = Arc::clone(&bg_queries);
        let file_log = Arc::clone(&log);
        let io = FviHostIo {
            argv: argv.iter().map(|s| (*s).to_string()).collect(),
            env: BTreeMap::new(),
            stdin_is_tty: false,
            stdin_source,
            file_opener: Arc::new(DenyOpener),
            streams,
            stdout_facts,
            stderr_facts,
            terminal: None,
            query_background: Box::new(move || {
                bg_count.fetch_add(1, Ordering::SeqCst);
                bg_reply
            }),
            open_result_file: Box::new(move |_path, _append| {
                Ok((
                    Box::new(MockFileIo {
                        log: Arc::clone(&file_log),
                    }),
                    file_facts,
                ))
            }),
        };
        (io, log, bg_queries)
    }

    fn plain_facts() -> StreamFacts {
        StreamFacts {
            is_terminal: false,
            columns: None,
        }
    }

    fn tty_facts(cols: usize) -> StreamFacts {
        StreamFacts {
            is_terminal: true,
            columns: Some(cols),
        }
    }

    #[test]
    fn stand_in_system_program_exercises_host_contract() {
        let stand_in = r#"
import { RewindableInputStream } from core:base
import { fval1 } from core:dataFormats

fn main(grant) :: Object {
  class Face {
    public run() :: void {
      const out    = grant[@openResultFile]("-", false, false)
      const reader = fval1.reader(new RewindableInputStream(grant[@stdin]))

      grant[@setStreamDefaults]({ width: 60 }, { width: @none })
      grant[@noteContext]("stdin", 1)

      while (true) {
        const ?value = reader.read()

        if (!value?) {
          break
        }

        fval1.write(out, value, width: @none)
      }

      fval1.write(grant[@stdout], "x")
      grant[@endPartialLine]()
      intrinsics.exit.break(3)
    }
  }

  return new Face()
}
"#;
        let (io, log, _) = make_mock_io(
            &["fvi"],
            b"1 [2, \"a\"]\n",
            plain_facts(),
            plain_facts(),
            plain_facts(),
            None,
        );
        let status = run_fvi_program_text_with_io("standIn", stand_in, io);
        assert_eq!(status, 3);
        let out = String::from_utf8(log.lock().unwrap().stdout.clone()).unwrap();
        assert_eq!(out, "1\n[\n  2,\n  \"a\"\n]\n\"x\"\n");
        assert!(log.lock().unwrap().stderr.is_empty());
    }

    #[test]
    fn grant_has_exact_13_keys_and_user_vat_keeps_full_recursion_depth() {
        let thread = flan::exec::spawn_evaluator(|| {
            let prog = r#"
import { flanCode } from core:dataFormats

fn main(grant) :: Object {
  class Face {
    public run() :: void {
      const keys = grant.keys()
      const userCannotImportSys = try {
        const p = flanCode.parse("import { parse } from sys:options; fn main() => 1")
        grant[@vats].make(p).init()
        => false
      } catch (e) {
        => e.problem.tag == @core.problem.NotWellFormed@1
      }
      grant[@stdout].printStr(`${keys.length}:${keys.map(fn (-, k) => k.string)}:${userCannotImportSys}\n`)
    }
  }
  return new Face()
}
"#;
            let (io, log, _) = make_mock_io(
                &["fvi"],
                b"",
                plain_facts(),
                plain_facts(),
                plain_facts(),
                None,
            );
            assert_eq!(run_fvi_program_text_with_io("grantCheck", prog, io), 0);
            let out = String::from_utf8(log.lock().unwrap().stdout.clone()).unwrap();
            assert_eq!(
                out,
                "13:[\"argv\",\"debugger\",\"endPartialLine\",\"env\",\"fileSystem\",\"noteContext\",\"openResultFile\",\"setStreamDefaults\",\"stderr\",\"stdin\",\"stdout\",\"terminal\",\"vats\"]:true\n"
            );

            // Real `fviMain`: user vat has full recursion depth (>= 500, well past 256).
            let (io, log, _) = make_mock_io(
                &[
                    "fvi",
                    "--no-read",
                    "--write-format=compact",
                    "(fn f(n) => n == 0 ? 0 : 1 + f(n - 1))(500)",
                ],
                b"",
                plain_facts(),
                plain_facts(),
                plain_facts(),
                None,
            );
            assert_eq!(run_fvi_with_io(io), 0);
            assert_eq!(
                String::from_utf8(log.lock().unwrap().stdout.clone()).unwrap(),
                "500\n"
            );
        });
        thread.unwrap().join().unwrap();
    }

    #[test]
    fn stream_defaults_query_background_once_and_strip_border_at_unlimited_width() {
        // Two palettes: queries background lazily once across both stdout and stderr;
        // explicit palette does not query; width: @none strips `border`.
        let prog = r#"
import { fval1 } from core:dataFormats

fn main(grant) :: Object {
  class Face {
    public run() :: void {
      const darkPal = { int: { color: "red" }, border: { background: "blue" } }
      const lightPal = { int: { color: "green" }, border: { background: "yellow" } }
      grant[@setStreamDefaults](
        { width: 60, palettes: { dark: darkPal, light: lightPal } },
        { width: @none, palettes: { dark: darkPal, light: lightPal } }
      )
      // Explicit palette must not trigger background query, and still gets width.
      fval1.write(grant[@stdout], 1, palette: {})
      // Now default palette triggers exactly one query shared by stdout and stderr.
      fval1.write(grant[@stdout], 2)
      fval1.write(grant[@stdout], 3, width: @none)
      fval1.write(grant[@stderr], 4)
    }
  }
  return new Face()
}
"#;
        let (io, log, queries) = make_mock_io(
            &["fvi"],
            b"",
            tty_facts(80),
            tty_facts(80),
            plain_facts(),
            Some(Rgb::new(0, 0, 0)),
        );
        assert_eq!(run_fvi_program_text_with_io("styles", prog, io), 0);
        assert_eq!(queries.load(Ordering::SeqCst), 1);
        let out = String::from_utf8(log.lock().unwrap().stdout.clone()).unwrap();
        let err = String::from_utf8(log.lock().unwrap().stderr.clone()).unwrap();
        // `1` is plain (explicit `{}`), `2` has dark red + blue border, `3` has dark red without border.
        assert!(out.starts_with("1\n"), "got stdout: {out:?}");
        assert!(out.contains("\x1b[31m2\x1b[0m"), "got stdout: {out:?}");
        assert!(
            out.contains("\x1b[44m"),
            "border missing at bounded width: {out:?}"
        );
        // `stderr` has width: @none -> dark red `4` with NO border (`44m`).
        assert!(err.contains("\x1b[31m4\x1b[0m"), "got stderr: {err:?}");
        assert!(
            !err.contains("\x1b[44m"),
            "border not stripped on stderr: {err:?}"
        );

        // Single palette: never queries background.
        let one_pal = r#"
import { fval1 } from core:dataFormats
fn main(grant) :: Object {
  class Face {
    public run() :: void {
      grant[@setStreamDefaults](
        { width: @none, palettes: { light: { int: { color: "green" } } } },
        { width: @none }
      )
      fval1.write(grant[@stdout], 7)
    }
  }
  return new Face()
}
"#;
        let (io, log, queries) = make_mock_io(
            &["fvi"],
            b"",
            tty_facts(80),
            plain_facts(),
            plain_facts(),
            Some(Rgb::new(0, 0, 0)),
        );
        assert_eq!(run_fvi_program_text_with_io("onePal", one_pal, io), 0);
        assert_eq!(queries.load(Ordering::SeqCst), 0);
        assert_eq!(
            String::from_utf8(log.lock().unwrap().stdout.clone()).unwrap(),
            "\x1b[32m7\x1b[0m\n"
        );
    }

    #[test]
    fn stdout_and_stderr_close_rules_follow_host_contract() {
        // Closing `stdout` closes `-` result file (naming `stdout`), while closing
        // `-` result file leaves `stdout` open; closing `stdout` does not close a
        // named result file.
        let dash_prog = r#"
fn main(grant) :: Object {
  class Face {
    public run() :: void {
      const out = grant[@openResultFile]("-", false, false)
      grant[@stdout].printStr("a")
      out.printStr("b")
      grant[@stdout].close()
      const errMsg = try {
        out.printStr("c")
        => "ok"
      } catch (e) {
        => `${e.problem.tag}:${e.problem.payload[@objectName]}`
      }
      grant[@stderr].printStr(`${errMsg}\n`)
    }
  }
  return new Face()
}
"#;
        let (io, log, _) = make_mock_io(
            &["fvi"],
            b"",
            plain_facts(),
            plain_facts(),
            plain_facts(),
            None,
        );
        assert_eq!(run_fvi_program_text_with_io("dashClose", dash_prog, io), 0);
        assert_eq!(
            String::from_utf8(log.lock().unwrap().stdout.clone()).unwrap(),
            "ab"
        );
        assert_eq!(
            String::from_utf8(log.lock().unwrap().stderr.clone()).unwrap(),
            "@core.problem.StreamClosed@1:@stdout\n"
        );

        let file_prog = r#"
fn main(grant) :: Object {
  class Face {
    public run() :: void {
      const out = grant[@openResultFile]("out.txt", false, false)
      grant[@stdout].close()
      out.printStr("still-open\n")
    }
  }
  return new Face()
}
"#;
        let (io, log, _) = make_mock_io(
            &["fvi"],
            b"",
            plain_facts(),
            plain_facts(),
            plain_facts(),
            None,
        );
        assert_eq!(run_fvi_program_text_with_io("fileClose", file_prog, io), 0);
        assert_eq!(
            String::from_utf8(log.lock().unwrap().file.clone()).unwrap(),
            "still-open\n"
        );

        // Closing `stderr` silences host error messages and suppresses `endPartialLine`
        // while keeping `noteContext` exit status.
        let stderr_closed = r#"
fn main(grant) :: Object {
  class Face {
    public run() :: void {
      grant[@openResultFile]("-", false, false)
      grant[@noteContext]("ctx", 2)
      grant[@stdout].printStr("part")
      grant[@stderr].close()
      (fn f(n) => 1 + f(n))(0)
    }
  }
  return new Face()
}
"#;
        let (io, log, _) = make_mock_io(
            &["fvi"],
            b"",
            tty_facts(80),
            tty_facts(80),
            plain_facts(),
            None,
        );
        assert_eq!(
            run_fvi_program_text_with_io("stderrClosed", stderr_closed, io),
            2
        );
        assert_eq!(
            String::from_utf8(log.lock().unwrap().stdout.clone()).unwrap(),
            "part"
        );
        assert!(log.lock().unwrap().stderr.is_empty());
    }

    #[test]
    fn epipe_and_write_failures_follow_host_contract() {
        // 1. EPIPE on held `stdout` flushed by a `stderr` write still delivers `stderr`,
        // skips `finally`, and exits 141.
        let epipe_stdout = r#"
fn main(grant) :: Object {
  class Face {
    public run() :: void {
      grant[@openResultFile]("-", false, false)
      try {
        grant[@stdout].printStr("held")
        grant[@stderr].printStr("err-delivered\n")
      } finally {
        grant[@stderr].printStr("must-not-run\n")
      }
    }
  }
  return new Face()
}
"#;
        let (io, log, _) = make_mock_io(
            &["fvi"],
            b"",
            plain_facts(),
            plain_facts(),
            plain_facts(),
            None,
        );
        log.lock().unwrap().stdout_err = Some(StreamWriteError::ReaderGone);
        assert_eq!(
            run_fvi_program_text_with_io("epipeStdout", epipe_stdout, io),
            141
        );
        assert_eq!(
            String::from_utf8(log.lock().unwrap().stderr.clone()).unwrap(),
            "err-delivered\n"
        );

        // 2. EPIPE on a named result file is a catchable `StreamWriteFailed` naming it,
        // NOT exit 141.
        let epipe_file = r#"
fn main(grant) :: Object {
  class Face {
    public run() :: void {
      const out = grant[@openResultFile]("pipe.out", false, false)
      const got = try {
        out.writeBytes(#0x[41])
        => "ok"
      } catch (e) {
        => `${e.problem.tag}:${e.problem.payload[@objectName]}:${e.problem.payload[@why]}`
      }
      grant[@stdout].printStr(`${got}\n`)
    }
  }
  return new Face()
}
"#;
        let (io, log, _) = make_mock_io(
            &["fvi"],
            b"",
            plain_facts(),
            plain_facts(),
            plain_facts(),
            None,
        );
        log.lock().unwrap().file_err = Some(StreamWriteError::ReaderGone);
        assert_eq!(run_fvi_program_text_with_io("epipeFile", epipe_file, io), 0);
        assert_eq!(
            String::from_utf8(log.lock().unwrap().stdout.clone()).unwrap(),
            "@core.problem.StreamWriteFailed@1:@pipe.out:EPIPE\n"
        );

        // 3. End-of-run flush failure on result file reports `Cannot write to <name>: <code>.`
        // and overrides exit status to 1.
        let flush_fail = r#"
fn main(grant) :: Object {
  class Face {
    public run() :: void {
      const out = grant[@openResultFile]("disk.out", false, false)
      out.printStr("buffered\n")
      intrinsics.exit.break(7)
    }
  }
  return new Face()
}
"#;
        let (io, log, _) = make_mock_io(
            &["fvi"],
            b"",
            plain_facts(),
            plain_facts(),
            plain_facts(),
            None,
        );
        log.lock().unwrap().file_err = Some(StreamWriteError::failed("ENOSPC"));
        assert_eq!(run_fvi_program_text_with_io("flushFail", flush_fail, io), 1);
        assert_eq!(
            String::from_utf8(log.lock().unwrap().stderr.clone()).unwrap(),
            "Cannot write to `disk.out`: ENOSPC.\n"
        );
    }

    #[test]
    fn end_partial_line_and_uncatchable_host_errors() {
        // Calling `endPartialLine` before `openResultFile` does nothing and does not
        // clear the remembered partial line for a later call after `openResultFile`.
        let partial_order = r#"
fn main(grant) :: Object {
  class Face {
    public run() :: void {
      grant[@stdout].printStr("hello")
      grant[@endPartialLine]()
      grant[@openResultFile]("-", false, false)
      grant[@endPartialLine]()
    }
  }
  return new Face()
}
"#;
        let (io, log, _) = make_mock_io(
            &["fvi"],
            b"",
            tty_facts(80),
            tty_facts(80),
            plain_facts(),
            None,
        );
        assert_eq!(
            run_fvi_program_text_with_io("partialOrder", partial_order, io),
            0
        );
        assert_eq!(
            String::from_utf8(log.lock().unwrap().stdout.clone()).unwrap(),
            "hello\n"
        );

        // Uncatchable engine failure in `fviMain` uses `subject: <message>` and `status`,
        // after ending the partial line at a terminal.
        let engine_err = r#"
fn main(grant) :: Object {
  class Face {
    public run() :: void {
      grant[@openResultFile]("-", false, false)
      grant[@noteContext]("in.txt", 1)
      grant[@stdout].printStr("partial")
      (fn f(n) => 1 + f(n))(0)
    }
  }
  return new Face()
}
"#;
        let (io, log, _) = make_mock_io(
            &["fvi"],
            b"",
            tty_facts(80),
            tty_facts(80),
            plain_facts(),
            None,
        );
        assert_eq!(run_fvi_program_text_with_io("engineErr", engine_err, io), 1);
        assert_eq!(
            String::from_utf8(log.lock().unwrap().stdout.clone()).unwrap(),
            "partial\n"
        );
        assert_eq!(
            String::from_utf8(log.lock().unwrap().stderr.clone()).unwrap(),
            "in.txt: The engine failed: the stack overflowed.\n"
        );
    }

    #[test]
    fn result_file_buffering_epipe_partial_line_not_terminal_and_reopen_rules() {
        // 1. EPIPE on held result-file text flushed mid-run (via `stderr`) is a
        //    catchable `StreamWriteFailed` naming the file, and at end-of-run
        //    prints `Cannot write to ...: EPIPE.` with exit status 1 (never 141).
        let held_epipe_mid = r#"
fn main(grant) :: Object {
  class Face {
    public run() :: void {
      const out = grant[@openResultFile]("pipe.out", false, false)
      out.printStr("held-text")
      const got = try {
        grant[@stderr].printStr("flush-now\n")
        => "ok"
      } catch (e) {
        => `${e.problem.tag}:${e.problem.payload[@objectName]}:${e.problem.payload[@why]}`
      }
      grant[@stdout].printStr(`${got}\n`)
    }
  }
  return new Face()
}
"#;
        let (io, log, _) = make_mock_io(
            &["fvi"],
            b"",
            plain_facts(),
            plain_facts(),
            plain_facts(),
            None,
        );
        log.lock().unwrap().file_err = Some(StreamWriteError::ReaderGone);
        assert_eq!(
            run_fvi_program_text_with_io("heldEpipeMid", held_epipe_mid, io),
            0
        );
        assert_eq!(
            String::from_utf8(log.lock().unwrap().stdout.clone()).unwrap(),
            "@core.problem.StreamWriteFailed@1:@pipe.out:EPIPE\n"
        );

        let held_epipe_end = r#"
fn main(grant) :: Object {
  class Face {
    public run() :: void {
      const out = grant[@openResultFile]("pipe.out", false, false)
      out.printStr("held-at-exit\n")
    }
  }
  return new Face()
}
"#;
        let (io, log, _) = make_mock_io(
            &["fvi"],
            b"",
            plain_facts(),
            plain_facts(),
            plain_facts(),
            None,
        );
        log.lock().unwrap().file_err = Some(StreamWriteError::ReaderGone);
        assert_eq!(
            run_fvi_program_text_with_io("heldEpipeEnd", held_epipe_end, io),
            1
        );
        assert_eq!(
            String::from_utf8(log.lock().unwrap().stderr.clone()).unwrap(),
            "Cannot write to `pipe.out`: EPIPE.\n"
        );

        // 2. Result file enforces `STDOUT_BATCH_LIMIT` (65,536 bytes): 65,535
        //    bytes stay buffered without flushing, and the 65,536th byte flushes
        //    immediately (catching the injected write failure).
        let batch_limit = r#"
fn main(grant) :: Object {
  class Face {
    public run() :: void {
      const out = grant[@openResultFile]("batch.out", false, false)
      let blk = "aaaaaaaaaaaaaaaa"
      let k = 0
      while (k < 4) {
        blk = `${blk}${blk}`
        k += 1
      }
      // `blk` is 256 bytes. Write 255 * 256 + 255 = 65,535 bytes first, then 1 more byte.
      let tail = ""
      let j = 0
      while (j < 255) {
        tail = `${tail}a`
        j += 1
      }
      const under = try {
        let i = 0
        while (i < 255) {
          out.printStr(blk)
          i += 1
        }
        out.printStr(tail)
        => "buffered"
      } catch (e) {
        => `err:${e.problem.tag}`
      }
      const atLimit = try {
        out.printStr("x")
        => "still-buffered"
      } catch (e) {
        => `${e.problem.tag}:${e.problem.payload[@why]}`
      }
      grant[@stdout].printStr(`${under}|${atLimit}\n`)
    }
  }
  return new Face()
}
"#;
        let (io, log, _) = make_mock_io(
            &["fvi"],
            b"",
            plain_facts(),
            plain_facts(),
            plain_facts(),
            None,
        );
        log.lock().unwrap().file_err = Some(StreamWriteError::failed("ENOSPC"));
        assert_eq!(
            run_fvi_program_text_with_io("batchLimit", batch_limit, io),
            0
        );
        assert_eq!(
            String::from_utf8(log.lock().unwrap().stdout.clone()).unwrap(),
            "buffered|@core.problem.StreamWriteFailed@1:ENOSPC\n"
        );

        // 3. `writeBytes` on a named result file flushes held text first so raw
        //    bytes are never written ahead of held text.
        let bytes_order = r#"
fn main(grant) :: Object {
  class Face {
    public run() :: void {
      const out = grant[@openResultFile]("order.out", false, false)
      out.printStr("held-")
      out.writeBytes(#0x[4259544553])
    }
  }
  return new Face()
}
"#;
        let (io, log, _) = make_mock_io(
            &["fvi"],
            b"",
            plain_facts(),
            plain_facts(),
            plain_facts(),
            None,
        );
        assert_eq!(
            run_fvi_program_text_with_io("bytesOrder", bytes_order, io),
            0
        );
        assert_eq!(
            String::from_utf8(log.lock().unwrap().file.clone()).unwrap(),
            "held-BYTES"
        );

        // 4. Partial line on a TTY named result file is noted for both text and
        //    raw bytes, so `endPartialLine()` appends `\n` to the result file.
        let partial_file_text = r#"
fn main(grant) :: Object {
  class Face {
    public run() :: void {
      const out = grant[@openResultFile]("tty.out", false, false)
      out.printStr("part-text")
      grant[@endPartialLine]()
    }
  }
  return new Face()
}
"#;
        let (io, log, _) = make_mock_io(
            &["fvi"],
            b"",
            plain_facts(),
            plain_facts(),
            tty_facts(80),
            None,
        );
        assert_eq!(
            run_fvi_program_text_with_io("partialFileText", partial_file_text, io),
            0
        );
        assert_eq!(
            String::from_utf8(log.lock().unwrap().file.clone()).unwrap(),
            "part-text\n"
        );
        assert!(log.lock().unwrap().stdout.is_empty());

        let partial_file_bytes = r#"
fn main(grant) :: Object {
  class Face {
    public run() :: void {
      const out = grant[@openResultFile]("tty.out", false, false)
      out.writeBytes(#0x[70617274])
      grant[@endPartialLine]()
    }
  }
  return new Face()
}
"#;
        let (io, log, _) = make_mock_io(
            &["fvi"],
            b"",
            plain_facts(),
            plain_facts(),
            tty_facts(80),
            None,
        );
        assert_eq!(
            run_fvi_program_text_with_io("partialFileBytes", partial_file_bytes, io),
            0
        );
        assert_eq!(
            String::from_utf8(log.lock().unwrap().file.clone()).unwrap(),
            "part\n"
        );

        // 5. `notTerminal: true` forces `out.isTerminal == false`, clears
        //    `out.columns`, and suppresses `endPartialLine()` even on a TTY file
        //    or TTY `-`.
        for (label, path) in [("notTermFile", "tty.out"), ("notTermDash", "-")] {
            let prog = format!(
                r#"
fn main(grant) :: Object {{
  class Face {{
    public run() :: void {{
      const out = grant[@openResultFile]("{path}", false, true)
      const ?cols = out.columns
      out.printStr("part")
      grant[@endPartialLine]()
      grant[@stderr].printStr(`${{out.isTerminal}}:${{cols?}}\n`)
    }}
  }}
  return new Face()
}}
"#
            );
            let (io, log, _) = make_mock_io(
                &["fvi"],
                b"",
                tty_facts(80),
                tty_facts(80),
                tty_facts(80),
                None,
            );
            assert_eq!(run_fvi_program_text_with_io(label, &prog, io), 0);
            assert_eq!(
                String::from_utf8(log.lock().unwrap().stderr.clone()).unwrap(),
                "false:false\n",
                "{label}: notTerminal must clear isTerminal and columns"
            );
            let written = if path == "-" {
                log.lock().unwrap().stdout.clone()
            } else {
                log.lock().unwrap().file.clone()
            };
            assert_eq!(
                String::from_utf8(written).unwrap(),
                "part",
                "{label}: notTerminal must suppress endPartialLine newline"
            );
        }

        // 6. Opening a result file twice raises uncatchable `EngineFailure`.
        let open_twice = r#"
fn main(grant) :: Object {
  class Face {
    public run() :: void {
      grant[@openResultFile]("-", false, false)
      try {
        grant[@openResultFile]("second.out", false, false)
        grant[@stdout].printStr("allowed\n")
      } catch (e) {
        grant[@stdout].printStr(`caught:${e.problem.tag}\n`)
      }
    }
  }
  return new Face()
}
"#;
        let (io, log, _) = make_mock_io(
            &["fvi"],
            b"",
            plain_facts(),
            plain_facts(),
            plain_facts(),
            None,
        );
        assert_eq!(run_fvi_program_text_with_io("openTwice", open_twice, io), 2);
        assert!(log.lock().unwrap().stdout.is_empty());
        assert_eq!(
            String::from_utf8(log.lock().unwrap().stderr.clone()).unwrap(),
            "The engine failed: result file opened twice.\n"
        );

        // 7. A failed `openResultFile` resets the opened flag so a later open
        //    succeeds.
        let reopen_after_fail = r#"
fn main(grant) :: Object {
  class Face {
    public run() :: void {
      const first = try {
        grant[@openResultFile]("denied.out", false, false)
        => "opened"
      } catch (e) {
        => `${e.problem.tag}:${e.problem.payload[@why]}`
      }
      const out = grant[@openResultFile]("ok.out", false, false)
      out.printStr(`${first}|recovered\n`)
    }
  }
  return new Face()
}
"#;
        let (mut io, log, _) = make_mock_io(
            &["fvi"],
            b"",
            plain_facts(),
            plain_facts(),
            plain_facts(),
            None,
        );
        let file_log = Arc::clone(&log);
        io.open_result_file = Box::new(move |path, _append| {
            if path.as_ascii() == Some("denied.out") {
                return Err(FileOpenError::new(Some("EACCES".to_string())));
            }
            Ok((
                Box::new(MockFileIo {
                    log: Arc::clone(&file_log),
                }),
                plain_facts(),
            ))
        });
        assert_eq!(
            run_fvi_program_text_with_io("reopenAfterFail", reopen_after_fail, io),
            0
        );
        assert_eq!(
            String::from_utf8(log.lock().unwrap().file.clone()).unwrap(),
            "@core.problem.FileOpenFailed@1:EACCES|recovered\n"
        );
    }

    #[test]
    fn end_partial_line_errors_ordering_closed_stderr_default_status_and_light_fallback() {
        // 8a. `endPartialLine()` propagates a write failure as catchable
        //     `StreamWriteFailed` instead of swallowing it.
        let end_partial_io_err = r#"
fn main(grant) :: Object {
  class Face {
    public run() :: void {
      grant[@openResultFile]("-", false, false)
      grant[@stderr].printStr("part")
      const got = try {
        grant[@endPartialLine]()
        => "swallowed"
      } catch (e) {
        => `${e.problem.tag}:${e.problem.payload[@why]}`
      }
      grant[@stdout].printStr(`${got}\n`)
    }
  }
  return new Face()
}
"#;
        let (io, log, _) = make_mock_io(
            &["fvi"],
            b"",
            tty_facts(80),
            tty_facts(80),
            plain_facts(),
            None,
        );
        {
            let mut g = log.lock().unwrap();
            g.fail_stderr_after = Some(1);
            g.stderr_err = Some(StreamWriteError::failed("EIO"));
        }
        assert_eq!(
            run_fvi_program_text_with_io("endPartialIoErr", end_partial_io_err, io),
            0
        );
        assert_eq!(
            String::from_utf8(log.lock().unwrap().stdout.clone()).unwrap(),
            "@core.problem.StreamWriteFailed@1:EIO\n"
        );

        // 8b. `endPartialLine()` propagates `EPIPE` as uncatchable exit 141.
        let end_partial_epipe = r#"
fn main(grant) :: Object {
  class Face {
    public run() :: void {
      grant[@openResultFile]("-", false, false)
      grant[@stderr].printStr("part")
      try {
        grant[@endPartialLine]()
        grant[@stdout].printStr("swallowed\n")
      } catch (e) {
        grant[@stdout].printStr(`caught:${e.problem.tag}\n`)
      }
    }
  }
  return new Face()
}
"#;
        let (io, log, _) = make_mock_io(
            &["fvi"],
            b"",
            tty_facts(80),
            tty_facts(80),
            plain_facts(),
            None,
        );
        {
            let mut g = log.lock().unwrap();
            g.fail_stderr_after = Some(1);
            g.stderr_err = Some(StreamWriteError::ReaderGone);
        }
        assert_eq!(
            run_fvi_program_text_with_io("endPartialEpipe", end_partial_epipe, io),
            141
        );
        assert!(log.lock().unwrap().stdout.is_empty());

        // 9. `endPartialLine()` before `openResultFile` must emit NO newline
        //    (even when `openResultFile` is never called afterwards).
        let before_open = r#"
fn main(grant) :: Object {
  class Face {
    public run() :: void {
      grant[@stdout].printStr("hello")
      grant[@endPartialLine]()
    }
  }
  return new Face()
}
"#;
        let (io, log, _) = make_mock_io(
            &["fvi"],
            b"",
            tty_facts(80),
            tty_facts(80),
            plain_facts(),
            None,
        );
        assert_eq!(
            run_fvi_program_text_with_io("beforeOpen", before_open, io),
            0
        );
        assert_eq!(
            String::from_utf8(log.lock().unwrap().stdout.clone()).unwrap(),
            "hello"
        );

        // 10. When `stderr` is closed and held `stdout` fails with `EPIPE`
        //     during a host error write, waiting `stderr` text must NOT be
        //     written, and the run exits 141.
        let closed_stderr_waiting = r#"
fn main(grant) :: Object {
  class Face {
    public run() :: void {
      grant[@openResultFile]("-", false, false)
      grant[@stdout].printStr("held")
      grant[@stderr].close()
      (fn f(n) => 1 + f(n))(0)
    }
  }
  return new Face()
}
"#;
        let (io, log, _) = make_mock_io(
            &["fvi"],
            b"",
            plain_facts(),
            plain_facts(),
            plain_facts(),
            None,
        );
        log.lock().unwrap().stdout_err = Some(StreamWriteError::ReaderGone);
        assert_eq!(
            run_fvi_program_text_with_io("closedStderrWaiting", closed_stderr_waiting, io),
            141
        );
        assert!(
            log.lock().unwrap().stderr.is_empty(),
            "waiting stderr text must not be written after stderr.close()"
        );

        // 11. Default exit status before any `noteContext` is 2 (not 1), with
        //     no subject prefix.
        let default_status = r#"
fn main(unused grant) :: Object {
  class Face {
    public run() :: void {
      (fn f(n) => 1 + f(n))(0)
    }
  }
  return new Face()
}
"#;
        let (io, log, _) = make_mock_io(
            &["fvi"],
            b"",
            plain_facts(),
            plain_facts(),
            plain_facts(),
            None,
        );
        assert_eq!(
            run_fvi_program_text_with_io("defaultStatus", default_status, io),
            2
        );
        assert_eq!(
            String::from_utf8(log.lock().unwrap().stderr.clone()).unwrap(),
            "The engine failed: the stack overflowed.\n"
        );

        // 12. When the terminal gives no OSC 11 background reply (`None`),
        //     `setStreamDefaults` falls back to `light` (not `dark`).
        let no_bg_reply = r#"
import { fval1 } from core:dataFormats

fn main(grant) :: Object {
  class Face {
    public run() :: void {
      grant[@setStreamDefaults](
        {
          width: @none,
          palettes: {
            dark: { int: { color: "red" } },
            light: { int: { color: "green" } }
          }
        },
        { width: @none }
      )
      fval1.write(grant[@stdout], 9)
    }
  }
  return new Face()
}
"#;
        let (io, log, queries) = make_mock_io(
            &["fvi"],
            b"",
            tty_facts(80),
            plain_facts(),
            plain_facts(),
            None,
        );
        assert_eq!(
            run_fvi_program_text_with_io("noBgReply", no_bg_reply, io),
            0
        );
        assert_eq!(queries.load(Ordering::SeqCst), 1);
        let out = String::from_utf8(log.lock().unwrap().stdout.clone()).unwrap();
        assert_eq!(out, "\x1b[32m9\x1b[0m\n");
    }
}
