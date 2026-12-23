//! The `fvi` CLI, running the embedded system Flan program
//! `src/flan-system/programs/fviMain.flan` over [`flan_host::fvi`].

use std::process::ExitCode;

use flan_host::fvi::run_process;
use flan_host::grants::ProcessFacts;

fn main() -> ExitCode {
    let facts = ProcessFacts::detect();
    ExitCode::from(run_process(facts))
}
