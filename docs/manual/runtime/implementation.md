Runtime library: the implementation
===================================

`core:implementation` holds what the implementation running a program says
of itself, as values a program can read. Its bindings, as a record's shape:

```json5
{
  build :: { name :: String, version :: String },
  limits :: {
    arrayLength :: Int, comparisonDepth :: Int,
    fvj1 :: {
      arrayLength :: Int, blobLength :: Int, intBits :: Int,
      nestingDepth :: Int, recordProperties :: Int, stringLength :: Int,
      symbolLength :: Int
    },
    intBits :: Int, nestingDepth :: Int, recursionDepth :: Int,
    sourceNestingDepth :: Int, stringLength :: Int, symbolLength :: Int
  }
}
```

* `build`: this build's `name` (`"flan-js"`, for the JavaScript
  implementation) and its `version`, which names the
  [release](./README.md#determinism) of the runtime which the build is of (the
  version of the build's packages).
* `limits`: the implementation's [limits](../limits.md):
  * `arrayLength`: the most elements an array holds, holes counted (see
    [arrays and integers](../limits.md#arrays-and-integers)).
  * `comparisonDepth`: the most levels of nesting a comparison goes through
    (see [nesting depth](../limits.md#nesting-depth)).
  * `fvj1`: the implementation's FVJ1 guarantees (see
    [implementation guarantees](../formats/fvj1.md#implementation-guarantees)):
    how large a value it guarantees to encode and decode as FVJ1, by each
    measure.
    * `arrayLength`: an array's length, holes counted, in elements.
    * `blobLength`: a `blob`'s length, in bytes.
    * `intBits`: the bits of an `int`'s minimal two's-complement state.
    * `nestingDepth`: the depth, in containers.
    * `recordProperties`: a record's properties, a type's state included.
    * `stringLength`: a string's length, in code points.
    * `symbolLength`: a symbol's length, in code points, which is also the
      format's limit.
  * `intBits`: the most bits an `int`'s magnitude has (see
    [arrays and integers](../limits.md#arrays-and-integers)).
  * `nestingDepth`: the most levels of nesting FVAL1, FVJ1, JSON, and JSONC
    text and a program's literals are read to, and a value is written to in
    the formats (see [nesting depth](../limits.md#nesting-depth)).
  * `recursionDepth`: how deep recursion, in calls of Flan functions from a
    program's top level, is guaranteed to go (see [recursion
    depth](../limits.md#recursion-depth)).
  * `sourceNestingDepth`: how deep nesting through Flan's expression grammar
    is guaranteed to go (see [nesting depth](../limits.md#nesting-depth)).
  * `stringLength`: the most UTF-16 code units a string holds (see
    [sizes](../limits.md#sizes)).
  * `symbolLength`: the most code points a symbol's string has, a record
    key's included: a rule of the data model (see
    [`symbol`](../../../src/flan-system/skeletons/core/base/Symbol.flan#overview-and-semantics)).

```console
$ flan
> import { build, limits } from core:implementation
> build[@name]
"flan-js"
> limits[@intBits]
524288
> limits[@nestingDepth]
512
```

Each limit but `recursionDepth`, `sourceNestingDepth`, and those in `fvj1`
is one the implementation checks, and the figure here is the very one it checks
against. Past it, the value or text is an error which ends the run (see [errors
past the limits](../flan/errors.md#errors-which-end-the-run)), but for
`symbolLength`, past which it is an error that a `catch` can catch.
`recursionDepth` and `sourceNestingDepth` are what is guaranteed, which the
conformance suite tests: deeper may work, unchecked, until the engine's own
bound ends the run. The figures in `fvj1` are guarantees too: past one, the
implementation may still handle a value, except for `fvj1[@nestingDepth]` and
`fvj1[@symbolLength]`, which are the very limits that `nestingDepth` and
`symbolLength` name.

Of these figures, `stringLength` and the FVJ1 guarantees are this
implementation's own, but for `fvj1[@nestingDepth]` and `fvj1[@symbolLength]`;
the others are the same in every implementation, being the limits of the
language and of the data model (see [limits](../limits.md)).

```console
$ flan
> implementation.limits[@fvj1]
{
  arrayLength: 16777216,
  blobLength: 16777216,
  intBits: 524288,
  nestingDepth: 512,
  recordProperties: 16384,
  stringLength: 16777216,
  symbolLength: 1024
}
```

Both are built in, and have a [reference
page](../../../src/flan-system/skeletons/core/implementation.flan).

## The value

`core:implementation` is a
[`record`](../../../src/flan-system/skeletons/core/base/Record.flan), the same
in every vat, of two records, `build` and `limits` (which holds a third,
`fvj1`). A program given on a command line has it as the namespace
`implementation` (see [the command-line
prelude](./imports.md#the-command-line-prelude)), so a one-liner writes
`implementation.limits[@intBits]`.

## The Unicode version

A release of the runtime provides one version of Unicode, whose data every
implementation of the release follows wherever this manual specifies behavior
by the properties which Unicode gives characters (see
[determinism](./README.md#determinism)). This release provides Unicode 18.0,
whose data decides:

* Which characters a message [quotes as
  escapes](../flan/errors.md#quoting-in-messages), by their general categories.
* A string's [display
  width](../../../src/flan-system/skeletons/core/base/String.flan#display-width):
  how the string divides into grapheme clusters, and how many columns each one
  counts, by the properties which [the width of a grapheme
  cluster](../../../src/flan-system/skeletons/core/base/String.flan#the-width-of-a-grapheme-cluster)
  names. So it decides what counts columns by display width too: a
  [template](../flan/templates.md) hole's `minWidth` and `maxWidth`, and the
  [layout](../formats/styled-output.md#layout) of styled output.

Nothing else which this manual specifies depends on the version: the escapes of
FVAL1 and JSON, for one, are of fixed sets of code points, and a message
[changes the case](../flan/errors.md#quoting-in-messages) of ASCII letters
alone.

This implementation has Unicode data of its own for messages. For display width,
it takes its data from the JavaScript engine which runs it, but for East Asian
widths, for which it has tables of its own, of Unicode 18.0. So the rest of that
is of the host's version: Unicode 17.0 in the standalone binaries, whose Node is
26.13.1, and elsewhere that of the engine running it, Unicode 18.0 on Node
26.15.0. Where the host's version is not the release's, code in a vat can
observe the difference, a divergence from the specification which the
[determinism
shortfalls](../../development/determinism-shortfalls.md#unicode-data) record.
