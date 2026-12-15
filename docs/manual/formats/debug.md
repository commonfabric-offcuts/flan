The `debug` output form
=======================

The `debug` form is a way to write any value at all, for a person to read: a
write-only stringification which never fails. `fvi` writes it with
`--write-format=debug` (see [`fvi`](../fvi/README.md#debug)), and the library
with `DebugStringifier`.

It is FVAL1 wherever FVAL1 suffices: every value that FVAL1 can write is
written exactly as FVAL1 writes it, in the same two layouts, indented
(the default) and compact. It has no `fval1:` prefix, since it is not FVAL1.

Where writing a value as FVAL1 is an error, `debug` writes it anyway, in the
same layout:

* A tag outside its FVAL1 syntax (the
  [type tag syntax](../data-model/README.md#tags) for a pickle, the
  [tag syntax](../data-model/README.md#tags) for a hash and for a `quant`'s
  unit) is written as it is when it fits the unquoted syntax Flan reads in
  its place (a `.`-joined sequence of identifiers with an optional version of
  at least 1, such as `core.DataFormat` or `a.b`, and for a hash or a unit also
  a single identifier such as `fid1`), and quoted as a
  [string](../data-model/string.md) otherwise (`"Odd Tag"`, `"x-y"`, and as
  a pickle tag, `"widget"`).
* A [runtime value](../runtime/README.md#runtime-values), such as a data
  format, is written as the pickle it is.
* An [identity-bearing object](#identity-bearing-objects) is written in a
  form of its own.

```console
$ fvi --no-read --write-format=debug:compact '[#"Odd Tag"(1), #base64["x-y": AA], #quant["a b": 1]]'
[#"Odd Tag"(1),#base64["x-y":AA],#quant["a b":1]]

$ fvi --no-read --write-format=debug:compact 'import { json } from core:dataFormats; json'
#core.DataFormat{name:@json}
```

## Identity-bearing objects

An [identity-bearing
object](../runtime/README.md#identity-bearing-objects) is written as `#`,
its type's name, and in parentheses what tells it from others of its type:

* An [`iota`](../runtime/iota.md) which has a name is
  <code>#iota(<i>name</i>)</code>, with the name written as a record key is: as
  it is when it is an identifier (`#iota(stdout)`), and quoted as a string
  otherwise. One with no name is <code>#iota(<i>sequence</i>)</code>, with its
  sequence number in decimal: `#iota(0)`.
* An [`object`](../runtime/object.md) is `#object(...)`, with what its
  `iota` is written with: `#object(stdout)`, `#object(stdin)`. A function is
  written this way, like any other object, and so is an object of a
  [class a program defines](../flan/classes.md#output-forms), by its
  class's name: `#object(Point)`.

Written with [`debugState`](../runtime/debugState.md), the capability a
host may grant, an object of a class a program defines has its state after
it, a record of its instance variables: `#object(Point) { x: 3, y: 4 }`.
That is how [`fvi`](../fvi/README.md#debug) writes its results in this
form, and how [`flan --eval`](../flan-cmd/README.md) prints its value.
What a program writes in this form with `core:dataFormats`' `debug`, which
is data anyone can have, never shows state.

```console
$ fvi --no-read --write-format=debug:compact '[stdout, intrinsics.iota(), { a: intrinsics.iota() }, stdout.iota]'
[#object(stdout),#iota(10),{a:#iota(11)},#iota(stdout)]
```

Flan reads neither form: an unquoted pickle tag which is a single
identifier with no version is a
[syntax error](../data-model/pickle.md#flan-syntax), and the form writes
a pickle with such a tag quoted (`#"iota"(0)`), so the two cannot be
confused.

## Stability

The form is for people, not for interchange or storage. It makes no promise of
stability from one version to the next: what it writes for a value FVAL1 cannot
carry may change whenever that serves its readers better. It is held to the
[conformance suite](../../../conformance) all the same, so that every
implementation writes the same text, and the suite's expectations change along
with it. Text it writes need not read back. Today it does, as a Flan program,
except for an identity-bearing object (in FVAL1 itself, its tags are a
syntax error).

When [terminal output](../fvi/fvi-tty.md) is colored, `debug` output is colored
as FVAL is.
