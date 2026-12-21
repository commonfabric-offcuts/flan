flan-cmd
========

Native `flan` CLI binary (`out/flan-rust/flan`), implementing `--eval`, file
and stdin (`-`) execution, `--help`, `--version`, exit codes `0`/`1`/`2`, and
an interactive session.

## Interactive session limitations

The interactive session reads one line at a time in non-canonical raw mode when
`stdin` and `stdout` are both terminals (with backspace, `Ctrl-C` line clear /
double-press exit on an empty line, `Ctrl-D` on an empty line, cooked-mode
restoration while entries run and on signals, and `/help` and `/exit` commands).
It does not yet implement:

* Colored or width-wrapped terminal output (`--tty`).
* Intra-line editing or `Up`/`Down` entry history.
* Multi-line editing with `Opt-Enter` or bracketed paste.
* Interrupting a running evaluation or printing with `Ctrl-C`.

## References

* `docs/manual/flan-cmd/README.md`: `flan` CLI specification.
* `src/flan-js/flan-cmd/`: JavaScript reference implementation (`FlanCmd.js`,
  `FlanRunner.js`, `FlanRepl.js`).
* `src/flan-js/cli-node/`: Node host I/O and interactive session driver
  (`NodeIo.js`, `NodeRepl.js`).
