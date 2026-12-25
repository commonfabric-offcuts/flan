//! The `fvi` CLI, running the embedded system Flan program
//! `src/flan-system/programs/fviMain.flan` over [`flan_host::fvi`].

use std::process::ExitCode;

use flan_host::fvi::run_process;
use flan_host::grants::ProcessFacts;
use flan_host::run::run_cli;

fn main() -> ExitCode {
    run_cli(|| run_process(ProcessFacts::detect()))
}
