//! Tests of files which can't be closed, as the JS implementation's `fileCloses.test.js`
//! has them.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use flan_parse::ParseMode;
use flan_util::FlanString;

use crate::{
    ByteSource, CloseError, FileKind, FileOpenError, FileOpener, HostGrants, IoStreamWriter,
    Session, StreamReadError, StreamWriteError, StreamWriter,
};

/// The host's files. Each can't be closed if its path has `bad` in it.
#[derive(Clone, Default)]
struct Files {
    texts: BTreeMap<String, String>,
    /// The paths of the files which the host was asked to close, in order.
    closes: Arc<Mutex<Vec<String>>>,
}

struct OpenFile {
    path: String,
    rest: Vec<u8>,
    closes: Arc<Mutex<Vec<String>>>,
}

impl OpenFile {
    fn close_it(&self) -> Result<(), CloseError> {
        self.closes.lock().unwrap().push(self.path.clone());
        if self.path.contains("bad") {
            return Err(CloseError {
                code: Some("EIO".to_string()),
            });
        }
        Ok(())
    }
}

impl ByteSource for OpenFile {
    fn read(&mut self, buf: &mut [u8]) -> Result<usize, StreamReadError> {
        let count = buf.len().min(self.rest.len());
        for (slot, byte) in buf.iter_mut().zip(self.rest.drain(..count)) {
            *slot = byte;
        }
        Ok(count)
    }

    fn close(&mut self) -> Result<(), CloseError> {
        self.close_it()
    }
}

impl StreamWriter for OpenFile {
    fn write_text(&mut self, _bytes: &[u8]) -> Result<(), StreamWriteError> {
        Ok(())
    }

    fn flush(&mut self) -> Result<(), StreamWriteError> {
        Ok(())
    }

    fn close(&mut self) -> Result<(), CloseError> {
        self.close_it()
    }
}

impl Files {
    fn open(&self, path: &FlanString) -> Box<OpenFile> {
        let path = path.to_string_lossy().into_owned();
        let text = self.texts.get(&path).cloned().unwrap_or_default();
        Box::new(OpenFile {
            path,
            rest: text.into_bytes(),
            closes: Arc::clone(&self.closes),
        })
    }
}

impl FileOpener for Files {
    fn open_read(&self, path: &FlanString) -> Result<Box<dyn ByteSource>, FileOpenError> {
        Ok(self.open(path))
    }

    fn open_write(
        &self,
        path: &FlanString,
        _append: bool,
    ) -> Result<Box<dyn StreamWriter>, FileOpenError> {
        Ok(self.open(path))
    }

    fn kind_of(&self, path: &FlanString) -> Result<Option<FileKind>, FileOpenError> {
        let path = path.to_string_lossy();
        if self.texts.contains_key(&*path) {
            return Ok(Some(FileKind::File));
        }
        let start = format!("{path}/");
        let is_directory = self.texts.keys().any(|name| name.starts_with(&start));
        Ok(is_directory.then_some(FileKind::Directory))
    }

    fn sub_directory(
        &self,
        _path: &FlanString,
        _follow_links: bool,
    ) -> Result<Arc<dyn FileOpener>, FileOpenError> {
        unreachable!("no test uses it")
    }
}

/// Makes a session with the given files.
fn session_with(files: &Files) -> Session {
    Session::with_grants(HostGrants {
        stdin_source: Box::new(crate::EmptyByteSource),
        stdin_is_tty: false,
        stdin_closed: false,
        file_opener: Arc::new(files.clone()),
        stdout_writer: IoStreamWriter::boxed(Box::new(Vec::<u8>::new())),
        stdout_is_tty: false,
        stdout_cols: None,
        stderr_writer: IoStreamWriter::boxed(Box::new(Vec::<u8>::new())),
        stderr_is_tty: false,
        stderr_cols: None,
        terminal: None,
        args: Vec::new(),
        argv: Vec::new(),
        env: BTreeMap::new(),
    })
}

/// Gets the messages of the failures which no call raised.
fn messages_left(session: &mut Session) -> Vec<String> {
    let errors = session.take_unhandled_errors();
    let messages = errors.iter().map(|err| err.format_with_source(None, None));
    messages.collect()
}

/// Runs a program with the given files, by path. Gives the string which the program
/// produces, and the paths of the files which were closed, in order, at the end of the run
/// too.
fn run(text: &str, texts: &[(&str, &str)]) -> (String, Vec<String>) {
    let (result, closes, _) = run_and_report(text, texts);
    (result, closes)
}

const LOG: &str = r#"const LOG = """
  class Log {
    let last = null
    let told = []
    public unhandledError(error, vat) {
      last = vat
      told = [...told, error.problem.payload[@path]]
    }
    public vatEnded(-, reason) { told = [...told, reason.tag] }
    public "get last"() => last
    public "get told"() :: Array => told
  }
  => new Log()
  """
"#;

/// Does what [`run`] does, and gives the messages of the failures which no call raised too.
fn run_and_report(text: &str, texts: &[(&str, &str)]) -> (String, Vec<String>, Vec<String>) {
    // What a program has and doesn't use is an error.
    let given = [
        (
            "RewindableInputStream",
            "import { RewindableInputStream } from core:base\n",
        ),
        ("flanCode", "import { flanCode } from core:dataFormats\n"),
        // What is told to a supervisor: the path of each file which couldn't be closed, and the
        // tag of each reason.
        ("LOG", LOG),
        (
            "problemOf",
            "fn problemOf(work) {
               try { work() } catch (e) { return e.problem }
               return \"nothing raised\"
             }\n",
        ),
    ];
    let given = given.iter().filter(|(name, _)| text.contains(name));
    let program: String = given.map(|(_, code)| *code).chain([text]).collect();
    let files = Files {
        texts: texts
            .iter()
            .map(|(path, text)| (path.to_string(), text.to_string()))
            .collect(),
        ..Files::default()
    };
    let mut session = session_with(&files);
    let value = session
        .eval(&program, Some("program"), ParseMode::Program)
        .unwrap_or_else(|e| panic!("{}", session.format_error(&e, Some(&program), None)))
        .expect("it produces a value");
    let closes = files.closes.lock().unwrap().clone();
    let crate::RuntimeValue::Data(flan_data_model::Value::String(result)) = value else {
        panic!("it isn't a string");
    };
    let left = messages_left(&mut session);
    (result.to_string_lossy().into_owned(), closes, left)
}

/// Gets the text of the problem of a file which can't be closed.
fn failure_of(path: &str) -> String {
    format!("#core.problem.IoFailed@1{{code:@EIO,operation:@close,path:\"{path}\"}}")
}

#[test]
fn it_is_an_error_of_the_close_once_and_counts_as_closed() {
    for open in [
        "fileSystem.openRead(\"bad\")",
        "fileSystem.openWrite(\"bad\")",
        "fileSystem.readOnly().openRead(\"bad\")",
        "new RewindableInputStream(fileSystem.openRead(\"bad\"))",
    ] {
        let (result, closes) = run(
            &format!(
                "const f = {open}
                 => `${{[problemOf(fn () {{ f.close() }}), problemOf(fn () {{ f.close() }})]}}`"
            ),
            &[],
        );
        let wanted = format!("[{},\"nothing raised\"]", failure_of("bad"));
        assert_eq!(result, wanted, "{open}");
        assert_eq!(closes, ["bad"], "{open}");
    }

    let (result, _) = run(
        r#"const f = fileSystem.openWrite("bad")
           problemOf(fn () { f.close() })
           => `${problemOf(fn () { f.printStr("x") }).tag}`"#,
        &[],
    );
    assert_eq!(result, "@core.problem.StreamClosed@1");
}

#[test]
fn it_is_an_error_of_the_close_which_another_vat_calls_and_ends_neither() {
    let (result, _) = run(
        r#"const v = vats.make(flanCode.parse("""
             => fn (f) {
               try { f.close() } catch (e) { return e.problem }
             }
             """))
           const closer = v.init()
           => `${[closer(fileSystem.openWrite("bad")), v.ended]}`"#,
        &[],
    );
    assert_eq!(result, format!("[{},false]", failure_of("bad")));
}

#[test]
fn it_is_an_error_of_end_once_every_file_is_closed_and_every_vat_ended() {
    let (result, closes, left) = run_and_report(
        r#"const code = flanCode.parse("""
             unused const own = fileSystem.openWrite("1")
             => fn (files, name) {
               files.openWrite(`bad ${name}`)
               fileSystem.openWrite(`${name} own`)
               const inner = vats.make(program, grant: { :fileSystem, :program, :vats })
               => inner.init()
             }
             """)
           const v = vats.make(code, grant: { :fileSystem, program: code, :vats })
           const inner = v.init()(fileSystem, "a")
           inner(fileSystem, "b")
           const first = problemOf(fn () { v.end() })
           => `${[first, v.ended, v.endReason.tag, v.children[0].ended,
             problemOf(fn () { v.end() })]}`"#,
        &[],
    );
    let first = failure_of("bad a");
    assert_eq!(
        result,
        format!("[{first},true,@core.problem.EndedByController@1,true,\"nothing raised\"]")
    );
    // Each vat's files are closed in the order they were opened, whichever file system did
    // it, before any vat which it made ends.
    assert_eq!(closes, ["1", "bad a", "a own", "1", "bad b", "b own", "1"]);
    // The one which the call didn't raise is the host's to report.
    assert_eq!(left, ["Cannot close `bad b`: EIO."]);
}

#[test]
fn it_is_the_hosts_to_report_where_a_vat_ended_by_itself_at_any_depth() {
    let (result, _, left) = run_and_report(
        r#"const inner = flanCode.parse("""
             fileSystem.openWrite("bad inner")
             => fn () { intrinsics.exit.break(3) }
             """)
           const outer = flanCode.parse("""
             const v = vats.make(inner, grant: { :fileSystem })
             const f = v.init()
             => fn (ends) {
               fileSystem.openWrite("bad outer")
               try { f() } catch (unused e) { fileSystem.openWrite("bad after") }
               if (ends) { (fn g(n) => g(n + 1))(0) }
             }
             """)
           const v = vats.make(outer, grant: { :fileSystem, :inner, :vats })
           const f = v.init()
           f(false)
           => `${[v.ended, problemOf(fn () { f(true) }).tag]}`"#,
        &[],
    );
    assert_eq!(result, "[false,@core.problem.VatEnded@1]");
    // Each call of `f()` opens the last two.
    let wanted = [
        "bad inner",
        "bad outer",
        "bad after",
        "bad outer",
        "bad after",
    ];
    assert_eq!(
        left,
        wanted.map(|path| format!("Cannot close `{path}`: EIO."))
    );
}

/// Checks what a program gives, and the messages which are left for the host.
fn check_told(text: &str, expected: &str, expected_left: &[&str]) {
    let (result, _, left) = run_and_report(text, &[]);
    assert_eq!(result, expected);
    assert_eq!(left, expected_left);
}

#[test]
fn a_supervisor_is_told_that_of_a_vat_which_ended_by_itself() {
    check_told(
        r#"
          const log = vats.make(flanCode.parse(LOG)).init()
          const v = vats.make(flanCode.parse("""
            fileSystem.openWrite("bad 1")
            fileSystem.openWrite("2")
            fileSystem.openWrite("bad 3")
            => fn () { intrinsics.exit.break(1) }
            """), grant: { :fileSystem }, supervisor: log)
          problemOf(v.init())
          => `${[log.told, log.last == v]}`"#,
        r#"[[@core.problem.Exited@1,"bad 1","bad 3"],true]"#,
        &[],
    );
}

#[test]
fn a_supervisor_is_told_that_of_a_vat_whose_end_raised_another() {
    check_told(
        r#"
          const log = vats.make(flanCode.parse(LOG)).init()
          const v = vats.make(flanCode.parse("""
            fileSystem.openWrite("bad 1")
            fileSystem.openWrite("bad 2")
            """), grant: { :fileSystem }, supervisor: log)
          v.init()
          const first = problemOf(fn () { v.end() })
          => `${[first.payload[@path], log.told, log.last == v]}`"#,
        r#"["bad 1",["bad 2"],true]"#,
        &[],
    );
}

#[test]
fn a_supervisor_is_told_that_of_a_vat_whose_initialization_failed() {
    check_told(
        r#"
          const log = vats.make(flanCode.parse(LOG)).init()
          const v = vats.make(flanCode.parse("""
            fileSystem.openWrite("bad")
            throw #my.Mistake@1 {}
            """), grant: { :fileSystem }, supervisor: log)
          const problem = problemOf(fn () { v.init() })
          => `${[problem.tag, log.told]}`"#,
        r#"[@my.Mistake@1,[@core.problem.VatInitFailed@1,"bad"]]"#,
        &[],
    );
}

#[test]
fn a_supervisor_is_told_that_of_a_vat_beneath_one_which_it_supervises() {
    check_told(
        r#"
          const log = vats.make(flanCode.parse(LOG)).init()
          const inner = flanCode.parse("""
            fileSystem.openWrite("bad")
            => fn () { intrinsics.exit.break(1) }
            """)
          const v = vats.make(flanCode.parse("""
            const f = vats.make(inner, grant: { :fileSystem }).init()
            => fn () { try { f() } catch {} }
            """), grant: { :fileSystem, :inner, :vats }, supervisor: log)
          v.init()()
          => `${[log.told, log.last == v, v.ended]}`"#,
        r#"[["bad"],true,false]"#,
        &[],
    );
}

#[test]
fn a_supervisor_is_told_none_once_its_own_vat_has_ended() {
    check_told(
        r#"
          const s = vats.make(flanCode.parse(LOG))
          const v = vats.make(flanCode.parse("""
            fileSystem.openWrite("bad")
            => fn () { intrinsics.exit.break(1) }
            """), grant: { :fileSystem }, supervisor: s.init())
          const f = v.init()
          s.end()
          problemOf(f)
          => `${[v.ended]}`"#,
        r#"[true]"#,
        &["Cannot close `bad`: EIO."],
    );
}

#[test]
fn it_is_the_hosts_to_report_at_the_end_of_a_run_a_programs_own_first() {
    let (_, closes, left) = run_and_report(
        r#"const v = vats.make(flanCode.parse("""
             fileSystem.openWrite("bad child")
             """), grant: { :fileSystem })
           v.init()
           fileSystem.openWrite("bad 1")
           fileSystem.openWrite("2")
           => "done""#,
        &[],
    );
    assert_eq!(closes, ["bad 1", "2", "bad child"]);
    let wanted = ["bad 1", "bad child"];
    assert_eq!(
        left,
        wanted.map(|path| format!("Cannot close `{path}`: EIO."))
    );
}

#[test]
fn it_does_not_matter_to_another_vat_whose_call_the_vat_ends_in() {
    let (result, closes, left) = run_and_report(
        r#"const a = vats.make(flanCode.parse("""
             fileSystem.openWrite("bad")
             => fn () { intrinsics.exit.break(3) }
             """), grant: { :fileSystem })
           const b = vats.make(flanCode.parse("""
             => fn () {
               try { f() } catch (e) { return e.problem.tag }
             }
             """), grant: { f: a.init() })
           const g = b.init()
           => `${[g(), a.endReason, b.ended, g()]}`"#,
        &[],
    );
    let ended = "@core.problem.VatEnded@1";
    let wanted = format!("[{ended},#core.problem.Exited@1{{status:3}},false,{ended}]");
    assert_eq!(result, wanted);
    assert_eq!(closes, ["bad"]);
    assert_eq!(left, ["Cannot close `bad`: EIO."]);
}

#[test]
fn it_keeps_a_vat_from_being_made_of_what_is_at_a_path() {
    for (path, file, text) in [
        ("bad.flan", "bad.flan", "=> 1"),
        (
            "bad",
            "bad/project.flan",
            "export const PROGRAM = \"project:main\"",
        ),
    ] {
        let (result, closes) = run(
            &format!(
                "fn make() {{
                   try {{ vats.make(\"{path}\", :fileSystem) }} catch (e) {{ return e }}
                   return \"nothing raised\"
                 }}
                 const e = make()
                 => `${{[e.problem.tag, e.cause.problem]}}`"
            ),
            &[(file, text)],
        );
        let wanted = format!("[@core.problem.VatNotMade@1,{}]", failure_of(file));
        assert_eq!(result, wanted);
        assert_eq!(closes, [file]);
    }
}

#[test]
fn it_does_not_hide_the_error_for_which_an_entry_of_a_session_is_undone() {
    let files = Files::default();
    let mut session = session_with(&files);
    let mut eval = |text| session.eval(text, Some("entry"), ParseMode::Repl);
    eval(r#"const kept = fileSystem.openWrite("kept")"#).expect("it works");
    let error =
        eval(r#"fileSystem.openWrite("bad"); fileSystem.openWrite("x"); (fn f(n) => f(n + 1))(0)"#);
    assert!(error.expect_err("it runs out of stack").ends_run());
    assert_eq!(*files.closes.lock().unwrap(), ["bad", "x"]);
    assert_eq!(messages_left(&mut session), ["Cannot close `bad`: EIO."]);
    assert!(session.finish().is_empty());
    assert_eq!(*files.closes.lock().unwrap(), ["bad", "x", "kept"]);
}
