The `debug` output form
=======================

The `debug` form is a way to write any value at all, for a person to read: a
write-only stringification which never fails. `fvi` writes it with
`--write-format=debug` (see [`fvi`](../fvi/README.md#debug)), and the library
with `DebugStringifier`.

It is FVAL1 wherever FVAL1 suffices: every value that FVAL1 can write is
written exactly as FVAL1 writes it, in the same two layouts, simple indented
(the default) and compact. It has no `fval1:` prefix, since it is not FVAL1.

Where writing a value as FVAL1 is an error, `debug` writes it anyway, in the
same layout:

* A tag outside its FVAL1 syntax (the
  [type tag syntax](../data-model/README.md#tags) for an instance, the
  [tag syntax](../data-model/README.md#tags) for a hash and for a `quant`'s
  unit) is written as it is when it fits the unquoted syntax Flan reads in
  its place (a `.`-joined sequence of identifiers with an optional version of
  at least 1, such as `core.Globals` or `a.b`, and for a hash or a unit also
  a single identifier such as `fid1`), and quoted as a
  [string](../data-model/string.md) otherwise (`"Odd Tag"`, `"x-y"`, and as
  an instance tag, `"widget"`).
* A [runtime value](../runtime), such as `globals`, is written as the
  instance it is.

```
$ fvi --no-read --write-format=debug:compact '[#"Odd Tag"(1), #base64["x-y": AA], #quant["a b": 1]]'
[#"Odd Tag"(1),#base64["x-y":AA],#quant["a b":1]]

$ fvi --no-read --write-format=debug:compact 'globals' one
#core.Globals{args:["one"],argv:[...],env:{...}}
```

(The second example's `argv` and `env` are elided; they depend on the host.)

The form is for people, not for interchange or storage. It makes no promise of
stability from one version to the next: what it writes for a value FVAL1 cannot
carry may change whenever that serves its readers better. It is held to the
[conformance suite](../../../conformance) all the same, so that every
implementation writes the same text, and the suite's expectations change along
with it. Text it writes need not read back, though today it does, as a Flan
program (in FVAL1 itself, its tags are a syntax error).

When [terminal output](../fvi/fvi-tty.md) is colored, `debug` output is colored
as FVAL is.
