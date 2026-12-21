flan-cmd
========

Native `flan` CLI binary (`out/flan-rust/flan`), implementing `--eval`,
`--tty`, file and stdin (`-`) execution, `--help`, `--version`, exit codes
`0`/`1`/`2`, Unix terminal width (`TIOCGWINSZ`) and OSC 11 background-color
queries, and an interactive session.

## Interactive session limitations

The interactive session currently reads one line at a time in cooked mode with
`Ctrl-C` handling at the prompt (press twice to exit), `Ctrl-D` to exit, and
`/help` and `/exit` commands. It does not yet implement:

* Intra-line editing or `Up`/`Down` entry history.
* Multi-line editing with `Opt-Enter` or bracketed paste.
* Interrupting a running evaluation or printing with `Ctrl-C`.

## References

* `docs/manual/flan-cmd/README.md`: `flan` CLI specification.
* `src/flan-js/flan-cmd/`: JavaScript reference implementation (`FlanCmd.js`,
  `FlanRunner.js`, `FlanRepl.js`).
* `src/flan-js/cli-node/`: Node host I/O and interactive session driver
  (`NodeIo.js`, `NodeRepl.js`).
