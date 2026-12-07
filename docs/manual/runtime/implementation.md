Runtime library: the implementation
===================================

`core:implementation` holds what the implementation running a program says
of itself, as values a program can read:

* `build`: a [`record`](../data-model/record.md) of this build's `name`, a
  `string` (`"flan-js"`, for the JavaScript implementation), and its
  `version`, a `string` (the version of the build's packages).
* `limits`: a `record` of the implementation's [limits](../limits.md), each
  an `int`:
  * `arrayLength`: the most elements an array holds, holes counted (see
    [sizes](../limits.md#sizes)).
  * `comparisonDepth`: the most levels of nesting a comparison goes through
    (see [nesting depth](../limits.md#nesting-depth)).
  * `intBits`: the most bits an `int`'s magnitude has (see
    [sizes](../limits.md#sizes)).
  * `nestingDepth`: the most levels of nesting FVAL1, FVJ1, JSON, and JSONC
    text is read to, and a value is written to in them (see [nesting
    depth](../limits.md#nesting-depth)).
  * `recursionDepth`: how deep recursion, in calls of Flan functions from a
    program's top level, is guaranteed to go (see [recursion
    depth](../limits.md#recursion-depth)).
  * `sourceNestingDepth`: how deep nesting through Flan's expression grammar
    is guaranteed to go (see [nesting depth](../limits.md#nesting-depth)).
  * `stringLength`: the most UTF-16 code units a string holds (see
    [sizes](../limits.md#sizes)).

```
$ fvi --no-read --write-format=compact 'import { build, limits } from core:implementation; [build[@name], limits[@intBits], limits[@nestingDepth]]'
["flan-js",536870912,512]
```

Each limit but `recursionDepth` and `sourceNestingDepth` is one the
implementation checks: past it, the value or text is an error which ends the
run (see [errors past the limits](../flan/errors.md#errors-past-the-limits)),
and the figure here is the very one it checks against. `recursionDepth` and
`sourceNestingDepth` are what is guaranteed, which the conformance suite tests:
deeper may work, unchecked, until the engine's own bound ends the run.

## The value

`core:implementation` is a [`record`](../data-model/record.md), the same in
every vat, of two records, `build` and `limits`. A program given on a command
line has it as the namespace `implementation` (see [the command-line
prelude](./imports.md#the-command-line-prelude)), so a one-liner writes
`implementation.limits[@intBits]`.
