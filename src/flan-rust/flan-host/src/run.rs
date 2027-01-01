//! Running a CLI's work where the evaluator has the stack it needs.

use std::process::ExitCode;

/// Runs a CLI's whole work on a stack as large as evaluation may need, and returns the exit status
/// for the process. The CLI's `main()` does nothing else, and its build script does what
/// `flan-cmd`'s does.
///
/// * On macOS, this is the main thread, which the linker has given such a stack.
/// * On WASM, which has no threads, the stack is what the WASM host gives. The host states how much
///   that is in the environment variable `FLAN_WASM_STACK`, in bytes. If it doesn't, the stack is
///   taken to be no more than `wasmtime` gives by default. This doesn't return there, since the
///   process would then have no exit status but success or failure.
/// * Elsewhere, it's a thread of its own. The main thread only waits for it, and leaves it all of
///   the process's signals.
pub fn run_cli(work: fn() -> u8) -> ExitCode {
    #[cfg(any(target_os = "macos", target_family = "wasm"))]
    {
        #[cfg(target_os = "macos")]
        flan::exec::declare_stack(flan::exec::EVALUATOR_STACK_BYTES);
        #[cfg(target_family = "wasm")]
        if let Some(bytes) = std::env::var("FLAN_WASM_STACK")
            .ok()
            .and_then(|text| text.parse().ok())
        {
            flan::exec::declare_stack(bytes);
        }
        let status = work();
        #[cfg(target_os = "wasi")]
        exiting::wasi::cli::exit::exit_with_code(status);
        ExitCode::from(status)
    }
    #[cfg(not(any(target_os = "macos", target_family = "wasm")))]
    {
        run_on_thread(work)
    }
}

/// The binding of WASI's function to exit with a status.
#[cfg(target_os = "wasi")]
mod exiting {
    wit_bindgen::generate!({
        world: "exiting",
        path: "wit",
        generate_all,
    });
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

#[cfg(all(test, not(any(target_os = "macos", target_family = "wasm"))))]
mod tests {
    use super::*;

    #[test]
    fn exit_status_is_that_of_the_work_or_of_a_panic() {
        // `ExitCode` can be compared only by what it shows.
        let shown = |code: ExitCode| format!("{code:?}");
        assert_eq!(shown(run_on_thread(|| 7)), shown(ExitCode::from(7)));
        let status = run_on_thread(|| panic!("on purpose"));
        assert_eq!(shown(status), shown(ExitCode::from(101)));
    }
}
