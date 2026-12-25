//! Running a CLI's work where the evaluator has the stack it needs.

use std::process::ExitCode;

/// Runs a CLI's whole work on a stack as large as evaluation may need, and returns the exit status
/// for the process. The CLI's `main()` does nothing else, and its build script does what
/// `flan-cmd`'s does.
///
/// * On macOS, this is the main thread, which the linker has given such a stack.
/// * On WASM, which has no threads, the stack is what the WASM host gives.
/// * Elsewhere, it's a thread of its own. The main thread only waits for it, and leaves it all of
///   the process's signals.
pub fn run_cli(work: fn() -> u8) -> ExitCode {
    #[cfg(any(target_os = "macos", target_family = "wasm"))]
    {
        ExitCode::from(work())
    }
    #[cfg(not(any(target_os = "macos", target_family = "wasm")))]
    {
        run_on_thread(work)
    }
}

/// Runs a CLI's work on the evaluator's thread, and waits for it.
#[cfg(not(any(target_os = "macos", target_family = "wasm")))]
fn run_on_thread(work: fn() -> u8) -> ExitCode {
    /// The exit status of a Rust program which panics.
    const PANIC_STATUS: u8 = 101;

    #[cfg(unix)]
    let signals = crate::terminal::SignalMask::block_all();

    let evaluator = flan::exec::spawn_evaluator(move || {
        #[cfg(unix)]
        signals.restore();
        work()
    });

    match evaluator {
        Ok(thread) => ExitCode::from(thread.join().unwrap_or(PANIC_STATUS)),
        Err(err) => {
            eprintln!("Cannot start a thread for the evaluator: {err}.");
            ExitCode::FAILURE
        }
    }
}
