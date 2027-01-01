@this/cli-node
==============

The Node side of the command-line tools, `@this/fvi` and `@this/flan-cmd`: the
one Node-only package (see "Runtime neutrality" in
`docs/development/coding-guidelines/javascript.md`). It imports Node's
modules directly, only the tools' `bin/` entries use it, and its manifest
marks it `"flan": { "nodeOnly": true }`, so the browser test run leaves
out its tests.

* `NodeIo`, which a tool's `bin/` entry makes and hands its `run()`: the real
  stdout and stderr written and read synchronously, files opened, the
  terminal facts of both outputs, the background query with stdin's share of
  the typing kept, and the version.
* `TerminalQuery`: the conversation with the controlling terminal, through
  `/dev/tty` or an interactive session's own streams, that asks for its
  background color. What it sends and how it
  reads the replies is `@this/cli-common`'s `TerminalReply`.
* `NodeRepl`: an interactive `flan` session's side of the terminal: its input,
  output, modes, and signals. `@this/session-editor` edits and draws the entry.
* `SyncIoUtil` (private): reading and writing a non-blocking descriptor
  synchronously, pausing and retrying on `EAGAIN`, which `NodeIo` uses.
* `RealFiles` (private): looking at a path one name at a time, and opening a file
  by its real path, for the `LimitedFiles` of `@this/cli-common` which `NodeIo`
  makes.

Its tests run under Node only, among them `terminalOutput.test.js`, which
runs `fvi` as a program under a pseudo-terminal to check what it decides by
whether its output really is a terminal.

## References

* Node's [`fs`](https://nodejs.org/api/fs.html) module: the synchronous reads
  and writes, and the files.
* Node's [`tty`](https://nodejs.org/api/tty.html) module: what the terminal is,
  and its raw mode.
* Node's [`vm`](https://nodejs.org/api/vm.html) module: its `breakOnSigint`
  option, by which `NodeRepl` lets `SIGINT` stop an evaluation.
