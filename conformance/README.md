Conformance
===========

This directory contains a set of conformance test cases.

## Layout

The top level groups the areas by the syntax their cases are mostly about:
`valueLiteral/` holds the areas for the value syntax, `fvj1/` the areas for
the FVJ1 encoding (the project's own cases under `fvj1/core/`, and the cases
generated from the `labs` fixtures under `fvj1/labsFixture/` and
`fvj1/hashFixture/`, beside the fixture copies `labs-fixture.json` and
`hash-fixture.json` and the record of their import,
`labs-fixtures-provenance.json`), and `expression/` the areas for the
accessor expression language itself, such as the method form in general
(`expression/method/`); a type's own area also exercises each accessor and
method that applies to it. The grouping is organizational only: every
case says for itself which format its text is in, and the tooling finds case
files by their area directory and name wherever they sit.

## Directories

Within a group, the cases are separated into directories named for the general
area being tested, each `<area>/<area>-<kind>.txt`.

Each area directory contains:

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

* Optionally, a line `<-- <format>` naming the format the value is written
  in (as in a conversion case).
* The text of a single value (no specific spacing requirement).
* A blank line.
* One or more access expressions, each starting at the start of a line.

Access expressions are of one of these forms:

* `value<path> == <result>`, where `value` is literal, `<path>` is one or more
  path components, and `<result>` is the expected result in text form (no
  specific spacing requirement).
* `value<path> == fvj1:<text>`, the same, except that the expectation is
  stated as the [FVJ1](../docs/manual/language/fvj1.md) text of the result:
  the accessed node, written as FVJ1 canonically and on its own, must equal
  `fvj1:<text>` exactly. (A `<result>` of the first form never begins with
  `fvj1:`, since no value-syntax text does.) This is the second of the two
  ways the `labs` fixture allows a fragment to be checked (see
  `value-probes.md` beside that fixture: encode the node and compare texts),
  and it rests on the FVJ1 writer being validated apart from these cases,
  which the FVJ1 unit tests under `src/fabrival-js/codec-fvj1/test/` do by pinning
  the canonical text of every type. Like the `<-- <format>` line, this form
  is provisional.
* `error value<path>`, where `value` and `<path>` are as above, and evaluation
  is expected to report an error rather than produce a value.
* `error value<path> --> <message>`, the same, additionally stating the exact
  text of the runtime error, as the language manual's errors page specifies it
  (for example `` In step `[5]`: Index 5 out of range (length 1). ``).

To be considered correct, an implementation must demonstrate:

* For each `==` access, extracting the indicated component of the value,
  outputting a value which is equal to the corresponding `<result>`. Comparison
  can be performed textually, after converting `<result>` into a consistent
  output form (e.g. compact single-line form). For the `fvj1:` form, writing
  the component as FVJ1 and comparing with `<result>` exactly.
* For each `error` access, reporting an error when evaluating it, and, when
  the line states a `<message>`, reporting exactly that message.

## The `fvj1/hashFixture` area

The cases under `fvj1/hashFixture/` are generated from the `labs` project's
hash conformance fixture, a copy of which is kept as `fvj1/hash-fixture.json`,
by `src/tester/conformance/import-hash-fixture.js`; regenerate rather than
edit, as for `fvj1/labsFixture/` (see there for how). The fixture states,
per entry, an FVJ1 text
and its `fid1` hash (the byte stream, the digest, and the string form); the
converter writes one access file per entry, `hashFixture-<N>.txt`, numbered
in the fixture's order among the entries written, with the text as the value
and two access lines expecting the entry's hash: `value.hashUsing("fid1") ==
(# fid1: ... #)` and `value.hash == (# fid1: ... #)` (`fid1` being the
language's default algorithm). The byte streams themselves are checked by the
reference implementation's unit tests (`src/fabrival-js/fabrival/test/`),
which read the same fixture copy.

Skipped, and listed by the converter: entries with `patches` (a symbol with
no registry key, which this language does not have), an entry that relies on
a standard tag being unregistered in the fixture's decoder (an instance
tagged `Bytes@1`, which this project's FVJ1 reader always reads as `bytes`;
the value-syntax form of that case is in the `instance` area instead), and an
entry whose text this project refuses by design (a `hash` with an empty
payload). An entry marked as a divergence of the `labs` implementation keeps
its own `hash`, the format's outcome; an `equals` note needs nothing, since
the two entries carry the same hash.

## The `fvj1/labsFixture` area

The cases under `fvj1/labsFixture/` are generated from the `labs` project's
FVJ1 conformance fixture, a copy of which is kept as `fvj1/labs-fixture.json`,
by `src/tester/conformance/import-fvj1-fixture.js`. Edit the fixture (in
`labs`) and import it again, rather than editing the copy or the generated
files: `scripts/dev-sync-labs-fixtures` copies both fixtures from a committed
state of the `labs` checkout, writes `fvj1/labs-fixtures-provenance.json`
(the `labs` commit, and each copy's path within `labs`, SHA-256, and case
count: the record of exactly what was imported), and regenerates both
generated areas. The project's own FVJ1 cases are under `fvj1/core/`.

The fixture states each entry as a text to decode and either the probes that
describe the decoded value (each a path and what is found there) or the fact
that the text is refused; `fvj1-conformance.md` and `value-probes.md` beside
the fixture in `labs` define that notation. The converter writes:

* One access file per probed entry, `labsFixture-<N>.txt`, numbered in the
  fixture's order among those entries, with the entry's text as the value and
  the probes translated to access lines:
  * A fragment at a path becomes `value<path> == <fragment>`, the `fvj1:`
    form above.
  * `{"array": n}` becomes `.type == "array"` and `.length == n`;
    `{"record": n}` becomes `.type == "record"` and `.size == n`.
  * `{"holes": k}` at index `i` becomes `error value<array>[j]` for each
    index `j` from `i` through `i + k - 1`, and the array gets
    `.size == <length minus its holes>`.
  * `{"instance": "T"}` and `{"unknown": "T"}` both become
    `.type == "instance"` and `.tag == "T"`, since an instance of a `labs`
    type and an unknown tag are the same thing here. The fields the fixture
    probes under an instance map onto the instance's payload: a `Link@1`'s
    `payload` is the payload; an unknown tag's `state` is the payload; a
    `Problematic@1`'s `tag`, `state`, and `error` are the payload's keys; an
    `Error@1`'s `type`, `message`, `stack`, and `cause` are the payload's
    keys, its `extras` are the payload's remaining keys (so an `extras`
    record form becomes a `.size` check of the whole payload, counted from
    the wire), and its `name` is probed only where the wire writes a name,
    the fixture stating the error's name even where the wire holds `null`.
  * A path step that is a number becomes `[n]`; a string, or the fixture's
    `{"utf16": [...]}` form for a key holding a lone surrogate, becomes
    `["..."]` as a value-syntax string literal.
* One conversion per probed entry, from the text read as FVJ1 to `fvj1`,
  expecting the entry's `canonical` text where it has one and its `text`
  otherwise: the fixture's re-encode step.
* One reject per refused entry, with the expected error text taken from the
  reference implementation at generation time.

Where the fixture notes a divergence of the `labs` implementation from the
format, the entry's own fields are the format's outcome and are what is
written. An entry with `requires` applies only to a reader that meets it
(`value-probes.md`, "Requirements"): the converter skips one that names a
regular-expression flavor, since this project constructs none, and one that
names a size past the guarantee the manual's [FVJ1
page](../docs/manual/language/fvj1.md#implementation-guarantees) states for
that measure. Also skipped, and listed by the converter: entries with
`patches` or `reencode`, which describe a symbol with no registry key, a
value this language does not have; and a refusal of a text whose top-level
tag is a `labs` instance type, an unknown tag here. A refusal this project
does not share and that is not one of those is a finding, and the converter
fails. The re-encode step is likewise checked at generation time: where the
reference implementation writes a different text and the top-level tag is a
`labs` instance type (whose state the format normalizes, writing `null` for
an `Error@1` name the text omits), the conversion is skipped with a note; any
other difference is a finding.

## Running

`scripts/dev-conformance` runs every case here against the built `fvi`
implementations (see `docs/development/building.md`). The runner,
`src/tester/conformance/run-cli.js`, is implementation-agnostic: it drives any
`fvi` command line, feeding each case on stdin with `--read=one-value` (every
case is about exactly one value, whereas `fvi` reads a series by default), and
spells out in its header comment exactly which invocations it makes and
compares. An expected error is checked as a line of `fvi`'s stderr:
`fvi: stdin:<line>:<column>: <message>` for a reject case and
`fvi: stdin: <message>` for an `error` access. The runner requires exit status
1 (a value error, per the manual's `fvi.md`) for every expected error, so a
usage error cannot pass as a conformance failure.

## Conversion Cases

A "conversions" file, named `<area>-conversions.txt`, consists of a series of
one or more cases, separated by a blank line. Each case is, in order:

* Optionally, a line `<-- <format>` naming the format the text is written
  in: `fvj1`. Without it, the text is in the value syntax (`value-literal`).
* The text of a single value (no specific spacing requirement, and typically
  _not_ in canonical form).
* A line of the form `--> <format>`, where `<format>` names a write format:
  `compact`, `simple-indented`, or `fvj1`. (The names are the same as the
  `--write-format` option values of `fvi`, and `<-- <format>` names a
  `--read-format` value.) The line may go on with `fvi` options, each
  introduced by a space and beginning with `--`, as in
  `--> compact --tty-color=on:rgb`; the options are passed to `fvi` as given.
  This form is provisional, like the `<-- <format>` line.
* The exact text which the implementation must produce when writing that
  value in that format. In a case whose `-->` line has options, the text is
  written with `\e` for an escape character (`U+001B`) and `\\` for a
  backslash, since those cases pin colored output.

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
valid single value (and so no case can itself contain a blank line),
optionally preceded by a `<-- <format>` line naming the format the text is
written in (as in a conversion case), and optionally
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
