//! Host invocation facts and [`HostGrants`] / [`Session`] construction shared
//! by `flan` and `fvi`.
//!
//! Based on `src/flan-js/cli-common/export/HostGrants.js` and
//! `src/flan-js/cli-node/export/NodeIo.js`.

use std::collections::BTreeMap;
use std::env;
use std::io::{self, IsTerminal};
use std::rc::Rc;
use std::sync::{Arc, Mutex};

use flan::exec::{ByteSource, EmptyByteSource};
use flan::tty::{StreamFacts, StreamStyles, TtyOptions};
use flan::{HostGrants, Session, TerminalFacility};

use crate::streams::{OsFileOpener, ProcessStdinSource, StandardStreams, StyleProvider};
use crate::terminal;

/// Process-level invocation facts collected once at CLI startup: raw `argv`,
/// environment variables, and terminal facts for `stdin`, `stdout`, and
/// `stderr`.
#[derive(Clone, Debug)]
pub struct ProcessFacts {
    /// Full process `argv` (the program name first, followed by arguments).
    pub argv: Vec<String>,
    /// Process environment variables with UTF-8 keys.
    pub env: BTreeMap<String, String>,
    /// Whether `stdin` refers to a terminal.
    pub stdin_is_tty: bool,
    /// Terminal facts (`is_terminal`, `columns`) for `stdout`.
    pub stdout_facts: StreamFacts,
    /// Terminal facts (`is_terminal`, `columns`) for `stderr`.
    pub stderr_facts: StreamFacts,
}

impl ProcessFacts {
    /// Inspects the current process's arguments, environment, and standard
    /// stream terminal status.
    pub fn detect() -> Self {
        let argv: Vec<String> = env::args_os()
            .map(|s| s.to_string_lossy().into_owned())
            .collect();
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
        let env: BTreeMap<String, String> = env::vars_os()
            .filter_map(|(k, v)| {
                let key = k.to_str()?.to_owned();
                Some((key, v.to_string_lossy().into_owned()))
            })
            .collect();
        Self {
            argv,
            env,
            stdin_is_tty,
            stdout_facts,
            stderr_facts,
        }
    }

    /// Returns the command-line arguments after the program name (`argv[1..]`).
    pub fn cli_args(&self) -> &[String] {
        if self.argv.len() > 1 {
            &self.argv[1..]
        } else {
            &[]
        }
    }
}

/// Host [`TerminalFacility`] backed by the controlling terminal (`/dev/tty`).
#[derive(Clone, Copy, Debug, Default)]
pub struct ProcessTerminalFacility;

impl TerminalFacility for ProcessTerminalFacility {
    fn is_present(&self) -> bool {
        terminal::is_present()
    }

    fn query_background(&self) -> Option<(u8, u8, u8)> {
        terminal::query_background().map(|c| (c.r, c.g, c.b))
    }
}

/// Builds a shared [`StyleProvider`] backed by [`StreamStyles`] and the
/// process's OSC 11 background-color query.
pub fn make_stream_styles(
    tty: TtyOptions,
    env: BTreeMap<String, String>,
    stdout_facts: StreamFacts,
    stderr_facts: StreamFacts,
) -> Arc<dyn StyleProvider> {
    Arc::new(Mutex::new(StreamStyles::new(
        tty,
        env,
        stdout_facts,
        stderr_facts,
        terminal::query_background,
    )))
}

/// Builds [`HostGrants`] for a CLI run over the real process standard streams,
/// filesystem, and controlling terminal.
#[allow(clippy::too_many_arguments)]
pub fn make_host_grants(
    stdin_is_tty: bool,
    stdin_closed: bool,
    stdout_facts: StreamFacts,
    stderr_facts: StreamFacts,
    streams: &StandardStreams,
    styles: Arc<dyn StyleProvider>,
    args: Vec<String>,
    argv: Vec<String>,
    env: BTreeMap<String, String>,
) -> HostGrants {
    let stdin_source: Box<dyn ByteSource> = if stdin_closed {
        Box::new(EmptyByteSource)
    } else if stdin_is_tty {
        Box::new(ProcessStdinSource::new(
            streams.clone(),
            terminal::take_terminal_input,
        ))
    } else {
        Box::new(ProcessStdinSource::new(streams.clone(), Vec::new))
    };
    HostGrants {
        stdin_source,
        stdin_is_tty,
        stdin_closed,
        file_opener: Arc::new(OsFileOpener::new(streams.clone())),
        stdout_writer: streams.stdout_grant_styled(Arc::clone(&styles)),
        stdout_is_tty: stdout_facts.is_terminal,
        stdout_cols: stdout_facts.columns,
        stderr_writer: streams.stderr_grant_styled(styles),
        stderr_is_tty: stderr_facts.is_terminal,
        stderr_cols: stderr_facts.columns,
        terminal: Some(Arc::new(ProcessTerminalFacility)),
        args,
        argv,
        env,
    }
}

/// Creates a [`Session`] configured with [`make_host_grants`].
#[allow(clippy::too_many_arguments)]
pub fn make_session(
    stdin_is_tty: bool,
    stdin_closed: bool,
    stdout_facts: StreamFacts,
    stderr_facts: StreamFacts,
    streams: &StandardStreams,
    styles: Arc<dyn StyleProvider>,
    args: Vec<String>,
    argv: Vec<String>,
    env: BTreeMap<String, String>,
) -> Session {
    let mut session = Session::with_grants(make_host_grants(
        stdin_is_tty,
        stdin_closed,
        stdout_facts,
        stderr_facts,
        streams,
        styles,
        args,
        argv,
        env,
    ));
    session.set_held_output(Rc::new(streams.clone()));
    session
}
