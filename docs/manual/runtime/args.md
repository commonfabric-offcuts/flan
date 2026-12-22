Runtime library: `args`, `argv`, and `env`
==========================================

What the host of an evaluation makes available to it, beside its capabilities:
the arguments handed to the evaluation itself, the raw arguments of the
invocation, and the environment variables. The host puts them in the
[grant](./imports.md#the-grant) of the vat which it makes, as `args`, `argv`,
and `env`, and a program uses those it wants by name. `fvi` provides all three,
in every mode, and the [`fvi` manual](../../tools/fvi.md#expressions) states
what it puts there; so does `flan`, for the program it runs (see the [`flan`
command](../../tools/flan.md#running)). A program embedding the library provides
its own.

## The values

* `args :: [...Any]` -- The arguments handed to the evaluation, as an
  [`array`](../../../src/flan-system/skeletons/core/base/Array.flan) of values.
  Which arguments those are, and how each raw argument became a value, is the
  host's business: in `fvi`, they are the command-line arguments after the
  expression, each translated per
  [`--arg-format`](../../tools/fvi.md#arguments); in `flan`, the arguments after
  the program, each a `string`.
* `argv :: [...String]` -- The raw arguments of the invocation, as an array of
  [`string`](../../../src/flan-system/skeletons/core/base/String.flan)s: the
  program as the host names it, then every argument exactly as given, options
  and all, in order.
* `env :: Record` -- The environment variables, as a
  [`record`](../../../src/flan-system/skeletons/core/base/Record.flan) whose
  keys are the variables' names and whose values are their values, all strings.
  As with any record, the keys are in code point order, whatever order the host
  keeps them in.

Each is data, written and hashed as any value of its type is.

## From the command line

`fvi` and `flan` make these from the command-line arguments and the environment
variables of the process, which are bytes:

* Each argument, and each variable's name and value, is decoded as UTF-8. Bytes
  which are not well-formed UTF-8 are no error there, unlike in text read from
  a file or stdin: each maximal subpart of an ill-formed sequence becomes one
  `U+FFFD` (the replacement character), as the Unicode Standard recommends (see
  the [references](#references)). So the byte `ff`, which begins no character,
  is one `U+FFFD`, and so is `e2 82`, a character's encoding cut short; `c0 80`,
  an overlong form, and `ed a0 80`, which would encode a surrogate, are one for
  each of their bytes.
* What `fvi` and `flan` read from their arguments, they read from that text: an
  option and its value, a program, an argument which `fvi`'s
  [`--arg-format`](../../tools/fvi.md#arguments) parses, and a path, which then
  names the file whose name is that text in UTF-8 (so a file whose name is not
  well-formed UTF-8 cannot be named).
* A variable whose name is not well-formed UTF-8, or is longer than a record key
  may be (1,024 code points, the limit of a
  [`symbol`](../../../src/flan-system/skeletons/core/base/Symbol.flan#overview-and-semantics)),
  is left out of `env`, as if it were not there. Nothing is reported.
* On macOS, the process's environment has the variable
  `__CF_USER_TEXT_ENCODING` in it even where `fvi` or `flan` is started with
  none (as by `env -i`), and so `env` has it too: the system's CoreFoundation
  library, with which Node, this implementation's engine, is linked, adds it to
  the environment as the process starts.

```console
$ fvi --no-read --write-format=compact 'args' $'\xff' $'a\xe2\x82b' $'\xed\xa0\x80'
["�","a�b","���"]

$ FOO=$'p\xffq' flan --eval 'env[@FOO]'
"p�q"
```

## Examples

From `flan`, and, for arguments read as FVAL1, from `fvi`:

```console
$ flan --eval 'args' one '[2]'
[
  "one",
  "[2]"
]

$ fvi --no-read --arg-format=fval1 --write-format=compact 'args' '"one"' '[2]'
["one",[2]]

$ FOO=bar flan --eval 'env[@FOO]'
"bar"

$ flan --eval 'argv[1]'
"--eval"

$ flan
> args.class.name
@Array
> argv.class.name
@Array
> env.class.name
@Record
```

## References

* The Unicode Standard,
  [chapter 3](https://www.unicode.org/versions/latest/core-spec/chapter-3/)
  section 3.9 (Unicode Encoding Forms), "U+FFFD Substitution of Maximal
  Subparts": the maximal subpart of an ill-formed subsequence (definition D93b),
  and the practice of replacing each with one `U+FFFD`, by which `fvi` and
  `flan` decode their arguments and environment.
