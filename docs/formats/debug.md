The `debug` output form
=======================

The `debug` form is a way to write any value at all, for a person to read: a
write-only stringification, in which no value is an error to write. `fvi` writes
it with `--write-format=debug` (see [`fvi`](../tools/fvi.md#debug)), and the
library with `DebugStringifier`.

It is FVAL1 wherever FVAL1 suffices: every value that FVAL1 can write is
written exactly as FVAL1 writes it, in the same two layouts, indented
(the default) and compact, unless it is large enough to be [cut
short](#cutting-large-values-short). It has no `fval1:` prefix, since it is not
FVAL1.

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
> #quant("a b": 1)
#quant("a b": 1)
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
built in. An object and its `iota` count as two. No other value is labeled,
though it may have the same object in it at several places.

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

## Cutting large values short

The form writes a large value only in part, and in place of the rest, the size
of the whole. There are five limits, the last two of them on the [text as a
whole](#the-limit-on-the-whole-text), each of which a keyword argument of the
same name sets, to a positive `int`, or to `@none` for no limit:

* `maxDepth`: the levels of nesting, `50` by default. A level is what it is for
  [the other formats](../limits.md#nesting-depth): each array, record, and
  pickle is one, and a message is two. So is an object's state one, as a record.
* `maxItems`: the elements of an array, the entries of a record (or of an
  object's state), or the arguments of a message, `100` by default. A run of
  holes, which is written as one thing, counts as one.
* `maxLength`: the code points of a `string`, or the bytes of a `blob`, `1000` by
  default.
* `maxText`: the code points of the whole text, `100000` by default in the
  compact layout.
* `maxLines`: the lines of the whole text, `1000` by default in the indented
  layout, which is the only one that takes it.

They are the same whatever the text is for and wherever it goes, a file
included. The methods which take the keyword arguments are [`debug`'s
`.write()`](../../src/flan-system/skeletons/core/base/DebugFormat.flan#write)
and those of a
[`debugger`](../../src/flan-system/skeletons/core/base/Debugger.flan) which
render a value, and so does a [template](../flan/templates.md)'s `$debug{...}`.
`fvi` has `--write-format=debug:full`, which turns them all off.

In place of what the first three leave out, the text has <code>... size
<i>n</i></code>, or in the compact layout, <code>...size <i>n</i></code>. _n_ is
the size of the whole value, what is written of it included, and is what the
value's own `.size` gives: the elements of an array, with no hole counted; the
entries of a record (or of an object's state); the code points of a `string`; or
the bytes of a `blob`. For a message, which has no `.size`, it is the number of
its arguments, positional and keyword ones together.

* In an array, a record, a state, or a message, it is the last member.
* One which is nested too deep has nothing else between its brackets, unless it
  is empty, when it is written in full. A pickle nested too deep has just `...`
  in place of its payload, in parentheses.
* After a `string`, it is in parentheses, outside the quotes, since within them
  it would be text of the string's. In a `blob`, it is before the `]`.

```console
$ flan
> import { debug } from core:dataFormats
> debug.write(stdout, [1, 2, 3, 4], maxItems: 2)
[
  1,
  2,
  ... size 4
]
> debug.write(stdout, { a: [1, 2], b: { c: [] }, d: #T@1(5) }, maxDepth: 1)
{
  a: [... size 2],
  b: { ... size 1 },
  d: #T@1(...)
}
> `$debug{["abcdefgh", #0x[0102030405]], maxLength: 3}`
"[\"abc\"(...size 8),#0x[010203...size 5]]"
```

Nothing else in the form has a `...` outside quotes, and none of these is the
text of a value, in FVAL1 or in Flan. So what is cut can't be taken for
something which is there.

Nothing else is cut by itself: not a number, a symbol, a key, a tag, a name, or
a `hash`.

[Labels](#labels) are of what is written. An object which is left out at one
place, and is written at only one other, has no label. One which is written
twice has its label, and its state, where it is written first, even where its
state is cut there and would not be at the second.

With `maxDepth: @none`, a value may be nested too deep for the engine's call
stack, with the state of any objects shown counted in, which ends the run (see
[depth on V8](../limits.md#depth-on-v8) for the JavaScript implementation, and
[the stack](../limits.md#the-stack) of the Rust one).

### The limit on the whole text

A value whose parts are each within the other limits can still have an enormous
text, since each of 100 items may have 100 of its own, and so on. So the text
stops at `maxText` or `maxLines`, wherever in the value that is, and ends with a
notice: <code>... cut at <i>n</i> characters</code>, or <code>... cut at
<i>n</i> lines</code>, with no space after the `...` in the compact layout. (A
character here is a code point.) How long the whole would be is not known, since
that would take writing it.

* Each layout has the limit which suits it by default: the compact one, whose
  text is all on one line, `maxText`, and the indented one, `maxLines`. The two
  are alternatives. Where either is given, the other has no limit, unless it is
  given too, and then the text stops at whichever it reaches first. So
  `maxText: @none` by itself is enough for no limit on the whole text.
* `maxLines` with `layout: @compact` is an error, as `indent` is. In a template,
  a `$debug{...}` which gives `maxLines` is indented, as one which gives
  `indent` is.
* The text stops after the last of its
  [spans](./styled-output.md#the-kinds-of-span) which is whole within the limit,
  so no number, string, or name is cut in the middle, and with `maxLines`, no
  line is. (Of a multi-line string, each line is a span, and counts as a line.)
  Whitespace after that span is left out.
* The notice is not counted in the limit. In the indented layout, it is on a
  line of its own, with no indentation.
* All of the text counts, its line breaks and its indentation too, but neither
  the escape sequences which [style](./styled-output.md) it nor what laying it
  out to a width adds. So a value's text is cut at the same place whatever
  palette and width it is written with.
* No bracket which is open there is closed, so the text can't be taken for a
  whole one.
* With `incrementalWrites: true`, the text before that point is written as it is
  made, and nothing past it is made.

```console
$ flan
> import { debug } from core:dataFormats
> debug.write(stdout, { a: [1, 2, 3], b: "some text" }, maxLines: 4)
{
  a: [
    1,
    2,
... cut at 4 lines
> debug.write(stdout, [1000, 2000, 3000], layout: @compact, maxText: 8)
[1000,...cut at 8 characters
```

A label is found as if there were no such limit. So an object which comes up
again only past where the text stops has a label with nothing which refers to
it.

## Stability

The form is for people, not for interchange or storage. It makes no promise of
stability from one version to the next: what it writes for a value FVAL1 cannot
carry may change whenever that serves its readers better. It is held to the
[conformance suite](../../conformance) all the same, so that every
implementation writes the same text, and the suite's expectations change along
with it. Text it writes need not read back. Today it does, as a Flan program,
except for an identity-bearing object, and for text which is [cut
short](#cutting-large-values-short) (in FVAL1 itself, its tags are a syntax
error).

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
