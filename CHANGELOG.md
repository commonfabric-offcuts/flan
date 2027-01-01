Changelog
=========

<!--
To anyone editing this file: it has no section for unreleased changes. A
release's entry is written when the version number changes, from the commit
history since the release before, and lists the half-dozen or so most
interesting changes, not every change; past releases' entries are historical
records, left as written. See "Historical records" in the
[documentation guidelines](docs/development/documentation-guidelines.md#historical-records).
`scripts/dev-lint --docs` checks that every section is a release's.
-->

## 0.3.0 (2026-12-20)

Flan is now a language to explore interactively, and more of the system is
written in it. In brief:

* **An interactive mode**: `flan` with no program starts a session, with
  multi-line entries, history, and a checkpoint to return to when an entry
  crashes. Most of the manual's examples are now transcripts of sessions.
* **Guards**: `::` on arguments, results, and declarations, checked as the
  program runs. Every class is a guard, `core:guards` makes others, and a
  program can define its own.
* **Vats that work together**: objects cross between vats as forwarders, whose
  calls run in the vat each object came from, and a vat holds only what it's
  granted as it's initialized.
* **A system written in Flan**: the top level of `fvi`, the option parser, and
  the terminal palettes are Flan modules, which state what they offer with
  `export`.
* **Messages and streams**: the `message`, a new type of value, is a method call
  as data, to apply to any target. Input streams can be rewound, and the data
  formats read from them one value at a time.
* **A stricter, plainer language**: unused bindings are errors; a hole and a
  removed key are the words `hole` and `delete`; and a value's class, rather
  than a separate type, is what says its kind.
* **Editor support**: Tree-sitter grammars for Flan and FVAL1, and an extension
  for Zed.

## 0.2.0 (2026-12-10)

Expressions over values have grown into a programming language. In brief:

* **Flan, the language** (and the project's new name): programs, functions,
  control flow, templates, and doc comments, with every operation defined
  as a method call, a documented AST, and the `flan` command to run
  programs.
* **Classes**, in the classic object-oriented mold, with a careful model of
  initialization.
* **Errors as values**, with `try`/`catch`/`finally`, catalogued problems,
  and errors that end the run where continuing would be unsafe.
* **Capabilities and vats**: no ambient authority; programs import what
  they're granted, and can run other programs in isolated vats.
* **Major progress on the data model and formats**, including classes for
  every value and limits chosen to be portable across JavaScript engines.
* **The manual and the conformance suite**, both much expanded.

## 0.1.0 (2026-10-31)

The first versioned release: the JavaScript reference implementation of the
`flan` library and the `fvi` CLI tool, with the manual as the authority
for everything below.

* **FVAL**, the Fabric Value syntax: every `FabricValue` type, including
  pickles `[: :]`, primitives `[= =]`, bytes and hashes `[# #]`, holes, and
  comments; the optional `fval1:` prefix; canonical simple-indented and
  compact output forms.
* **Formats**: FVJ1 (the Common Fabric JSON wire format), and JSON and JSONC
  in both directions, with `--write-format=<format>[:<variants>]`. Non-JSON
  types are refused rather than converted ("Death before confusion!").
* **Hashing**: `.hash` and `.hashUsing()`, with `fid1` built in and other
  algorithms registered through `Flan.init()`.
* **Expressions**: bracket, getter, and method steps over `value`, a literal,
  or a parenthesized expression; `;`-separated lists; `--read=nothing` for
  evaluating without input.
* **Terminal output**: colored output with light and dark default palettes,
  background detection, user palettes inline or from a file, width, right
  margin, border, and wrapping with a continuation marker; display width by
  grapheme cluster, with `.displayWidth` on strings.
* **Delivery**: `fvi` as a Node program and as a standalone binary; the
  library for Node and browsers.
* **Conformance suite**: 2327 cases in a shell-based format that any
  implementation can run, including the imported Common Fabric fixtures.
