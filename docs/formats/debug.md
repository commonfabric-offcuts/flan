The `debug` output form
=======================

The `debug` form is a way to write any value at all, for a person to read: a
write-only stringification, in which no value is an error to write. `fvi` writes
it with `--write-format=debug` (see [`fvi`](../tools/fvi.md#debug)), and the
library with `DebugStringifier`. The one thing that stops it is a value nested
too deep for the engine's call stack, with the state of any objects shown
counted in, which ends the run (see [depth on this
engine](../limits.md#depth-on-this-engine)).

It is FVAL1 wherever FVAL1 suffices: every value that FVAL1 can write is
written exactly as FVAL1 writes it, in the same two layouts, indented
(the default) and compact. It has no `fval1:` prefix, since it is not FVAL1.

Where writing a value as FVAL1 is an error, `debug` writes it anyway, in the
same layout:

* A tag outside its FVAL1 syntax (the [type tag
  syntax](../flan/values.md#tags) for a pickle, the [tag
  syntax](../flan/values.md#tags) for a hash and for a `quant`'s
  unit) is written as it is when it fits the unquoted syntax Flan reads in its
  place (a `.`-joined sequence of identifiers with an optional version of at
  least 1, such as `com.example.Draft` or `a.b`, and for a hash or a unit also a
  single identifier such as `fid1`), and quoted as a
  [string](../../src/flan-system/skeletons/core/base/String.flan) otherwise
  (`"Odd Tag"`, `"x-y"`, and as a pickle tag, `"widget"`).
* An [identity-bearing object](#identity-bearing-objects) is written in a
  form of its own, and with a [label](#labels) if it comes up more than once.

An [interactive session](../tools/flan.md#interactive-session) of `flan`
prints each entry's value in this form:

```console
$ flan
> #"Odd Tag"(1)
#"Odd Tag"(1)
> #base64["x-y": AA]
#base64["x-y": AA]
> #quant["a b": 1]
#quant["a b": 1]
> #com.example.Draft { name: @florp }
#com.example.Draft {
  name: @florp
}
> dataFormats.json
#ValueFormat(json)
```

## Identity-bearing objects

An [identity-bearing
object](../flan/values.md#identity-bearing-objects) is written as `#`,
the name of its [class](../../src/flan-system/skeletons/core/base/Class.flan),
and in parentheses what tells it from others of its class: the name of its
`iota`, written as a record key is (as it is when it is an identifier, and
quoted as a string otherwise), or, for an `iota` with no name, its sequence
number in decimal.

* An [`iota`](../../src/flan-system/skeletons/core/base/Iota.flan) is
  <code>#Iota(<i>name</i>)</code>, or <code>#Iota(<i>sequence</i>)</code> if it
  has no name: `#Iota(stdout)`, `#Iota(0)`.
* An [object](../../src/flan-system/skeletons/core/base/Object.flan) is written
  with its own `iota`'s name or number: `#OutputStream(stdout)`,
  `#ValueFormat(json)`, `#Function(f)`, and `#Function(12)` for an anonymous
  function. A [forwarder](../flan/vats.md#what-crosses) is
  `#Forwarder(...)`, with the name of what it stands for.
* A [class](../../src/flan-system/skeletons/core/base/Class.flan) is
  <code>#Class(<i>name</i>)</code>, whatever its own class (its metaclass):
  `#Class(Int)`, `#Class(Point)`, `#Class(5)` for an anonymous class (whose
  `iota` has no name), and `#Class("metaclass Point")` for a metaclass.
* An object of a [class a program defines](../flan/classes.md#output-forms),
  whose `iota` is named after its class, is written with its sequence number
  always: `#Point(7)`.

A class's name is written as it is when it is an identifier, and quoted as
a string otherwise: an object of an anonymous class is
`#"(anonymous)"(7)`.

Written with
[`debugger`](../../src/flan-system/skeletons/core/base/Debugger.flan), the
capability a host may grant, an object of a class a program defines has its
state after it, a record of its instance variables: `#Point(7) { x: 3, y: 4 }`.
That is how [`fvi`](../tools/fvi.md#debug) writes its results in this form, and
how [`flan`](../tools/flan.md) prints the value of a program given with
`--eval`, or of an entry of an interactive session. What a program writes in
this form with `core:dataFormats`' `debug`, which is data anyone can have, never
shows state.

```console
$ flan
> stdout
#OutputStream(stdout)
> stdout.iota
#Iota(stdout)
> stdout.class
#Class(OutputStream)
> intrinsics.iota()
#Iota(10)
> { a: intrinsics.iota() }
{
  a: #Iota(11)
}
```

Flan does not read the form of one whose class's name is an identifier: an
unquoted pickle tag which is a single identifier with no version is a
[syntax
error](../../src/flan-system/skeletons/core/base/Pickle.flan#flan-syntax),
and the form writes a pickle with such a tag quoted (`#"Iota"(0)`), so the two
cannot be confused. A class's name which is not an identifier is quoted as such
a tag is, so `#"(anonymous)"(7)` is also how a pickle tagged `(anonymous)` with
the payload `7` is written.

## Labels

An identity-bearing object which comes up more than once in a value's text is
written out the first time only, with a **label** before it,
<code>#<i>n</i>=</code>. Each time after that, it is <code>#<i>n</i></code>
alone. The numbers count from `1`, in the order in which the labels are first
written.

This holds for every identity-bearing object: an object of a class a program
defines, a function, a class, a forwarder, an `iota`, or an object which is
built in. An object and its `iota` are two. No other value is labeled, though it
may have the same object in it at several places.

So one function which comes up twice can be told from two with the same name, an
object which many others hold has its state written once, and the text of
objects whose states lead back to one another ends:

```console
$ flan
> [stdout, { out: stdout }]
[
  #1=#OutputStream(stdout),
  {
    out: #1
  }
]
> const fns = [fn f() => 1, fn f() => 2]
> [...fns, fns[0]]
[
  #1=#Function(f),
  #Function(f),
  #1
]
> class Node {
|   unused const name
|   unused let ?parent
|   unused const children
|   constructor(name :: String, children :: Array) {}
|   public adoptBy(node :: Node) :: void { parent = node }
| }
> const leaf = new Node("leaf", [])
> const root = new Node("root", [leaf])
> leaf.adoptBy(root)
> root
#1=#Node(...) {
  children: [
    #Node(...) {
      children: [],
      name: "leaf",
      parent: #1
    }
  ],
  name: "root"
}
```

A label is of the text of one value, and that text alone. So the numbers begin
again at `1` with each value written: each result of `fvi`, each entry of an
interactive session, each call of a method which writes or renders a value, and
each hole of a [template](../flan/templates.md) (or each element, in a hole
which [renders an array](../flan/templates.md#rendering-an-array)). Where a
template puts two such texts side by side, `#1` in each is a label of its own.
The [message](../flan/errors.md#errors-as-values) of a program's own problem is
the text of one value, the problem.

```console
$ flan
> `${[stdout, stdout]} ${[stderr, stderr]}`
"[#1=#OutputStream(stdout),#1] [#1=#OutputStream(stderr),#1]"
```

Nothing else in the form is a `#` and then a digit from `1` through `9`, since a
name or a tag which begins with a digit is quoted (`#"1"(2)`), and a `blob`
begins with `#0x`. Flan does not read a label.

## Stability

The form is for people, not for interchange or storage. It makes no promise of
stability from one version to the next: what it writes for a value FVAL1 cannot
carry may change whenever that serves its readers better. It is held to the
[conformance suite](../../conformance) all the same, so that every
implementation writes the same text, and the suite's expectations change along
with it. Text it writes need not read back. Today it does, as a Flan program,
except for an identity-bearing object (in FVAL1 itself, its tags are a
syntax error).

[Styled](./styled-output.md), a value's `debug` form is colored as its FVAL1
text is.

## References

* The [Common Lisp
  HyperSpec](https://www.lispworks.com/documentation/HyperSpec/Body/v_pr_cir.htm),
  variable `*PRINT-CIRCLE*`: when it is true, the printer writes what is shared
  or circular with <code>#<i>n</i>=</code> and <code>#<i>n</i>#</code>. Labels
  follow this, but a reference here has no second `#`.
* [R7RS](https://standards.scheme.org/corrected-r7rs/r7rs-Z-H-4.html) (Scheme),
  section 2.4, "Datum labels": the same notation, which Scheme reads too.
