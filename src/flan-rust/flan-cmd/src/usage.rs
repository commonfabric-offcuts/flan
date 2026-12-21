//! Static CLI usage text, version string, and interactive session help text.

pub const VERSION: &str = env!("FLAN_VERSION");

pub const USAGE: &str = "\
flan: Run a Flan program

Usage: flan [<option> ...]
       flan [<option> ...] [--] <program-path> [<arg> ...]
       flan [<option> ...] --eval [--] <program> [<arg> ...]
       flan --help
       flan --version

With no program at a terminal, starts an interactive session. Otherwise reads
the Flan program at <program-path> (`-` for stdin), or with `--eval` takes
<program> as the program's text, and runs it. A program which begins `fval1:`
is the program's AST, as FVAL1 (not supported yet). The arguments after the
program are `args` (granted), as strings. Options come before the program;
everything after it is an argument.

Options:
  --eval                    Take the program's text in place of its path,
                            and print its last statement's value, if any.
  --debug-ast[=docs]        Write the program's AST, as FVAL1, instead of
                            running it; with `=docs`, with the text of its
                            doc comments. (not supported yet)
  --tty=<record>            The tty options: a record in FVAL, `@<path>` to
                            read the record from a file, or `none` to treat
                            stdout and stderr as not terminals (no color and
                            no layout). Keys, all optional: (not supported yet)
                              color: `@auto` (default), `@none`, or a depth
                                (`@ansi16`, `@xterm256`, `@rgb`).
                              colorMode: `@auto` (default), `@light`, or
                                `@dark`: which default palette.
                              paletteOverrides: a palette record, laid
                                over the default palette.
                              width: `@auto` (default: the terminal's),
                                `@none`, or 50 through 10000 columns.
                            They apply to what the program prints to `stdout`
                            and `stderr` without saying how, and to what
                            `flan` writes itself: the value `--eval` prints,
                            the values of an interactive session, and the AST
                            `--debug-ast` writes.

Exit status: 0 on success; 1 if the program could not be read or parsed, or
failed as it ran; 2 for a usage error; 141 if the reader of stdout or stderr
went away.";

pub const SESSION_HELP: &str = "\
/exit   Exit the session
/help   Print this help message

Keys:
  Enter           Evaluate the entry
  Left / Right    Move cursor within the entry
  Home / End      Move to start or end of entry (Ctrl-A / Ctrl-E)
  Up / Down       Move through entry history
  Backspace / Del Delete character before or at cursor
  Ctrl-K / Ctrl-U Kill to end or start of line
  Ctrl-W          Kill previous word
  Ctrl-L          Redraw the screen
  Ctrl-C          Clear entry, or press twice to exit
                  (does not yet interrupt evaluation)
  Ctrl-D          Delete character at cursor, or exit on an empty line

Not yet supported: color, Opt-Enter multi-line editing, and bracketed paste.";

pub const SIGINT_HINT: &str = "(To exit, press Ctrl+C again or Ctrl+D or type /exit)\n";
