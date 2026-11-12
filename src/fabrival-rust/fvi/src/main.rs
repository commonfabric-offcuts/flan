//! The `fvi` CLI. A placeholder, until the Rust CLI is implemented: parses no
//! options, reads no input, and reports what it is.

use std::process::ExitCode;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();

    if args.iter().any(|a| a == "--help" || a == "-h") {
        println!("fvi: Fabric Value Inspector (placeholder; not yet implemented)");
        return ExitCode::SUCCESS;
    }

    match args.first() {
        Some(first) => {
            let not = if fabrival::is_identifier(first) {
                ""
            } else {
                " not"
            };
            eprintln!(
                "fvi: Not yet implemented. (Got {} argument(s); first is{not} an identifier.)",
                args.len()
            );
        }
        None => eprintln!("fvi: Not yet implemented."),
    }

    ExitCode::FAILURE
}
