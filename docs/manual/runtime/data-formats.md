Runtime library: data formats
=============================

A **data format** is a way of writing values as text (or of taking text as
values), which a program reads values from an
[input stream](./streams.md#input-streams) in. The streams themselves know
no format: a stream reads and writes bytes and text, and a data format reads
a value from a stream, taking the stream as an argument. The formats are in
`core.dataFormats`, each by its name:

| Name       | Format                                                    | `read` |
|:-----------|:----------------------------------------------------------|:------:|
| `fval1`    | [FVAL1](../formats/fval1/README.md)                       | yes    |
| `fvj1`     | [FVJ1](../formats/fvj1.md)                                | yes    |
| `json`     | [JSON](../formats/json.md)                                | yes    |
| `jsonc`    | JSON with comments                                        | yes    |
| `string`   | Text, as [`string`](../data-model/string.md) values       | yes    |

These are the formats of `fvi`'s
[`--read-format`](../fvi/README.md#the-read-format-and-its-variants), under
the same names: `fvi` reads its input with the same formats.

```
$ printf '[1, 2] {"a": 3}' | flan --eval '[core.dataFormats.fval1.read(stdin), core.dataFormats.json.read(stdin)]'
[
  [
    1,
    2
  ],
  {
    a: 3.
  }
]
```

## The value

`core.dataFormats` is a [runtime value](./README.md#runtime-values), an
instance tagged `core.DataFormats` whose payload is a record of the formats
by name, with a getter for each (`core.dataFormats.fval1`, and so on). A
format, in turn, is a runtime value tagged `core.DataFormat`, whose payload
is the record `{ name: <its name> }`. Being data, neither has an `iota`, and
each is the same in every vat.

## Methods

Besides [an instance's](../data-model/instance.md#methods):

* `.read(<stream>)`, `.read(<stream>, <options>)` -- Reads the next value
  from an input stream, in the format, or `void` if the input has none
  left. `<stream>` must be an object of class `core.InputStream`. The
  options are a record, [below](#the-read-options). Each call reads one
  value; with `toEnd`, that value is the whole rest of the input.

A read starts where the stream's last read stopped, whichever method made
it, and takes only the bytes of what it consumed, so that a program can mix
reads of bytes and of values (see
[mixing reads](./streams.md#mixing-reads)).

```
$ printf '[1, 2] "x"\nrest' | flan --eval '[core.dataFormats.fval1.read(stdin), core.dataFormats.fval1.read(stdin), stdin.readByte(), stdin.readAll()]'
[
  [
    1,
    2
  ],
  "x",
  10,
  #0x[72657374]
]
```

### The read options

The options of `read` are a [`record`](../data-model/record.md) with any of
these keys, which are those of `fvi`'s
[`--read-format`](../fvi/README.md#the-read-format-and-its-variants) variants
in the form of the [print options](./streams.md#the-print-options). The
format is not among them: it is the format whose `read` is called.

* `split`: A symbol: `@newlineSeparated`, `@newlineTerminated`,
  `@nullSeparated`, or `@nullTerminated`. With no such key:
  `@newlineSeparated`. Only with `string`, and not with `toEnd`.
* `toEnd`: A boolean. With no such key: `false`.

In detail:

* A value format (all but `string`) reads the next value of a series, as
  `fvi` reads a series: the whitespace (and the comments, where the format
  has them) before the value, and the value. The value needs no delimiting
  from what follows it beyond what the syntax requires, as in `fvi`'s
  series. `string` reads text as `string` values.
* **`split`** says how `string` input splits into strings, as `fvi`'s
  [`string` variants](../fvi/README.md#reading-strings) do, each read giving
  the next string. A newline is `\n`, `\r`, or `\r\n`; a null is the byte
  `0x00`.
  * `@newlineSeparated` and `@nullSeparated`: a string is what lies before
    the next separator (or the end of the input), and the separator is read
    and is not part of it. So that the strings are those `fvi` reads, a read
    at the end of the input gives an empty string when it is the input's
    first read, or comes just after a read of this kind which read a
    separator, with nothing read since: an empty input is one empty string,
    and `a\nb\n` is three, the last empty.
  * `@newlineTerminated` and `@nullTerminated`: a string is what lies before
    the next terminator, and the terminator, which is part of it, or else
    the rest of the input: so the strings, one after another, are the
    input, and an empty input is no strings at all.
* **`toEnd`**, when `true`, reads the whole rest of the input as one value,
  as `fvi`'s [`whole-file` variant](../fvi/README.md#reading-exactly-one-value)
  reads a whole input, and leaves the input at its end. In a value format,
  the rest of the input must be exactly one value, with whitespace (and
  comments, where the format has them) around it: none, or a second value
  after it, is a syntax error. With `string`, the rest of the input is one
  string, which is empty if the input has already ended; there is no split.

The input is decoded as UTF-8 (see [Text
encoding](../formats/fval1/README.md#text-encoding)). Input which is not
well-formed in the format, an invalid byte sequence included, is a [syntax
error](../flan/errors.md#syntax-errors), whose location is in the input as a
whole, counted across every read of the stream before it, and begins with
the stream's name: `` stdin:2:5: Unmatched `]`. `` A first argument which is
not an input stream, and an option which is not as described, are
[runtime errors](../flan/errors.md#runtime-errors), as is a read which the
source of the bytes fails, such as with an I/O error, reported by the host's
error code alone: `` Cannot read from `stdin`: EIO. ``

```
$ printf 'one\ntwo\n' | flan --eval '[core.dataFormats.string.read(stdin), core.dataFormats.string.read(stdin, { split: @newlineTerminated })]'
[
  "one",
  """
    two
    """
]

$ printf '1\n2 ]' | flan --eval '[core.dataFormats.fval1.read(stdin), core.dataFormats.fval1.read(stdin), core.dataFormats.fval1.read(stdin)]'
stdin:2:3: Unmatched `]`.

$ printf '// config\n{ port: 8080 }\n' | flan --eval 'core.dataFormats.fval1.read(stdin, { toEnd: true })'
{
  port: 8080
}

$ printf 'one\ntwo\n' | flan --eval '[core.dataFormats.string.read(stdin), core.dataFormats.string.read(stdin, { toEnd: true })]'
[
  "one",
  """
    two
    """
]

$ printf '1 2' | flan --eval 'core.dataFormats.fval1.read(stdin, { toEnd: true })'
stdin:1:3: Unexpected token `2` after the value.

$ flan --eval 'core.dataFormats.fval1.read(stdout)'
program:1:29-34: Argument 1 of `.read()` must be an object of class `InputStream`; got an object of class `OutputStream`.
```

A program reads the values of an input to its end with a loop, stopping at
the `void` that says there are none left; an input which is exactly one
value is read with `toEnd`, in one read.

```
$ printf '1 [2] @three' | flan --eval 'let all = []
while (true) {
  const ?v = core.dataFormats.fval1.read(stdin)
  if (!v?) { break }
  all = [...all, v]
}
=> all'
[
  1,
  [
    2
  ],
  @three
]
```
