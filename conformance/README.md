Conformance
===========

This directory contains a set of conformance test cases.

## Directories

The cases are separated into directories named for the general area being
tested.

Each directory contains:

* An optional "round trip" file.
* Zero or more "access" case files.
* An optional "rejects" file.
* An optional "conversions" file.

## Round Trip Cases

A "round trip" file consists of a series of one or more cases, separated by a
blank line. Each case includes the text of a single value in "simple indented
form" with two-space indents.

To be considered correct, an implementation must demonstrate:

* Conversion from simple indented form to compact single-line form.
* Conversion from compact single-line form to simple indented form (with
  two-space indents).

## Access Cases

An "access" file consists of, in order:

* The text of a single value (no specific spacing requirement).
* A blank line.
* One or more access expressions, each starting at the start of a line.

Access expressions are of one of these forms:

* `value<path> == <result>`, where `value` is literal, `<path>` is one or more
  path components, and `<result>` is the expected result in text form (no
  specific spacing requirement).
* `error value<path>`, where `value` and `<path>` are as above, and evaluation
  is expected to report an error rather than produce a value.
* `error value<path> --> <message>`, the same, additionally stating the exact
  text of the runtime error, as the language manual's errors page specifies it
  (for example `` In step `[5]`: Index 5 out of range (length 1). ``).

To be considered correct, an implementation must demonstrate:

* For each `==` access, extracting the indicated component of the value,
  outputting a value which is equal to the corresponding `<result>`. Comparison
  can be performed textually, after converting `<result>` into a consistent
  output form (e.g. compact single-line form).
* For each `error` access, reporting an error when evaluating it, and, when
  the line states a `<message>`, reporting exactly that message.

## Running

`scripts/dev-conformance` runs every case here against the built `fvi`
implementations (see `docs/development/building.md`). The runner,
`src/tester/conformance/run-cli.js`, is implementation-agnostic: it drives any
`fvi` command line, feeding each case on stdin with `--read=one-value` (every
case is about exactly one value, whereas `fvi` reads a series by default), and
spells out in its header comment exactly which invocations it makes and
compares. An expected error is checked as a line of `fvi`'s stderr:
`fvi: stdin:<line>:<column>: <message>` for a reject case and
`fvi: stdin: <message>` for an `error` access.

## Conversion Cases

A "conversions" file, named `<area>-conversions.txt`, consists of a series of
one or more cases, separated by a blank line. Each case is, in order:

* The text of a single value (no specific spacing requirement, and typically
  _not_ in canonical form).
* A line of the form `--> <format>`, where `<format>` names a conversion
  format: `compact` or `simple-indented`. (The names are the same as the
  `--format` option values of `fvi`.)
* The exact text which the implementation must produce when converting that
  value to that format.

Neither the value nor the expected text may contain a blank line.

These exist because the other case kinds cannot see every normalization: the
round-trip cases start from canonical text, and the access cases compare both
sides after conversion. A conversion case pins the output for a specific
non-canonical input, such as key order in a record, merging of adjacent array
holes, or the plain-decimal form of a hex integer. The set is intentionally
limited to such special cases; the round-trip files remain the broad check.

To be considered correct, an implementation must demonstrate:

* For each case, converting the value to the named format, producing the
  expected text exactly.

## Reject Cases

A "rejects" file, named `<area>-rejects.txt`, consists of a series of one or
more cases, separated by a blank line. Each case is a text which is _not_ a
valid single value (and so no case can itself contain a blank line), optionally
followed by one line of the form `--> error: <line>:<column>: <message>`
stating the exact syntax error the text must produce, as the language manual's
errors page specifies it. The text is the lines before that line; the text
itself never begins a line with `--> error: `.

The text is parsed exactly as given, with no trailing newline, so that the
location of an error at the end of the input is well defined (`[1` fails at
`1:3`, not `2:1`).

To be considered correct, an implementation must demonstrate:

* For each case, reporting a parse error when asked to parse the text as a
  single value, and, when the case states an expected error, reporting exactly
  that error.
