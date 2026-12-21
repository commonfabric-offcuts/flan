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
  implementation) and its `version` (the version of the build's packages).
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
