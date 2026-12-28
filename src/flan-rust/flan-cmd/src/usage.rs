//! Static CLI usage text, version string, and interactive session help text.

use flan::tty::TTY_HELP_KEYS;

pub const VERSION: &str = env!("FLAN_VERSION");

pub fn usage_text() -> String {
    format!(
        "\
flan: Run a Flan program

Usage: flan [<option> ...]
       flan [<option> ...] [--] <program-path> [<arg> ...]
       flan [<option> ...] --eval [--] <program> [<arg> ...]
       flan [<option> ...] --check [--] <program-path>
       flan --help
       flan --version

With no program at a terminal, starts an interactive session. Otherwise reads
the Flan program at <program-path> (`-` for stdin, or a project's directory,
which has a `project.flan` or a `project.fval1`), or with `--eval` takes
<program> as the program's text, and runs it. A program which begins `fval1:`
is the program's AST, as FVAL1. The arguments after the program are `args`
(granted), as strings. Options come before the program; everything after it is
an argument.

Options:
  --eval                    Take the program's text in place of its path,
                            and print its last statement's value, if any.
  --check                   Load the program and all of its modules, and
                            report everything found to be wrong with them,
                            instead of running it.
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
failed as it ran, or if `--check` found anything wrong; 2 for a usage error;
141 if the reader of stdout or stderr went away."
    )
}

pub const SESSION_HELP: &str = "\
/exit   Exit the session
/help   Print this help message

Keys:
  Enter           Evaluate the entry
  Opt-Enter       Add a new line to the entry
  Up / Down       Move within a multi-line entry, or through history
  Ctrl-C          Clear entry, interrupt, or press twice to exit
  Ctrl-D          Exit the session (on an empty line)";

pub const SIGINT_HINT: &str = "(To exit, press Ctrl+C again or Ctrl+D or type /exit)\n";
