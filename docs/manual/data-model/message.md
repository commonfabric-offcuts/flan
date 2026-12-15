Types: `message`
================

## Overview and semantics

A `message` is a method call with its target taken away: the name of a method,
and the arguments to call it with, as data. It has three parts:

* The **name**, a [`symbol`](symbol.md), any symbol, which names the method.
* The **positional arguments**, an [`array`](array.md) with no holes, in order.
* The **keyword arguments**, a [`record`](record.md), each of whose keys is a
  keyword, with its value.

The two kinds of argument are kept apart, as a call keeps them (see [keyword
arguments](../flan/functions.md#keyword-arguments)): a message holds what a
call of the method it names hands the method, and a message with no keyword
arguments has the empty record. A message holds no `void`, which is no value:
an [optional argument](../flan/evaluation.md#producing-void) which is left out
is absent from the message, as it is from the call.

A message is applied to a value with
[<code><i>target</i>(&#42;<i>message</i>)</code>](#applying-a-message), which
calls the method it names with its arguments.

A message is data, like any value of the data model: it is its content, and
has no identity. Two messages are [equal](README.md#equality) when their names
are equal, their positional arguments are equal, and their keyword arguments
are equal. Two messages are [ordered](README.md#order) by name, then by
positional arguments, and then by keyword arguments. The [intra-type
comparisons](README.md#the-intra-type-comparisons) compare two messages as
equality and the order do, arguments and all.

An argument may be any value, an
[identity-bearing object](../runtime/README.md#identity-bearing-objects)
included, as an array's element may: a message holding one is a value like any
other, but it is not data, and no interchange format writes it.

A message is a level of [nesting](../limits.md#nesting-depth), and its
arguments are another, as the elements of an array and the values of a record
within it: `#.m([1])` is three levels deep, and so is its FVJ1 form.

The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's data
model reserves the forms a message takes in its interchange formats, as it
reserves one for a [`quant`](quant.md), though `labs` itself makes no message:
the [FVJ1](../formats/fvj1.md) standard type `Message@1`, and the
[hash](hashing.md#messages) tag byte `13`. An implementation without messages
reads a `Message@1` as a value of a type it does not know, which it hashes as
an instance, so that its hash is not the message's.

## FVAL1 syntax

```
message      ::= "#." messageName "(" messageArgs? ")"
messageArgs  ::= value ("," value)* ("," keywordValue)*
               | keywordValue ("," keywordValue)*
keywordValue ::= messageName ":" value
messageName  ::= identifier | string
```

A message is written as `#.`, its name, and its arguments in parentheses, as a
method call's are: `#.round(2, mode: @half)`.

* The `.` immediately follows the `#`, and the name the `.`, with no
  whitespace or comment between, as a pickle's tag follows its `#`. A `#`
  followed by `..` begins no message.
* The name and each keyword are an [identifier](README.md#identifiers), a word
  which is a value or a reserved word included (`#.if(null: true)`), or a
  [`string`](string.md) literal, whose content is the name, for any other
  (`#."op +"(1)`, `#."get size"()`, `#.""()`).
* The positional arguments come first, each a value, and then the keyword
  arguments, each a keyword, a `:`, and a value. A positional argument after a
  keyword argument is a syntax error, and so is a keyword given twice, and a
  hole.
* The parentheses are required, also around no arguments: `#.size()`.
* Whitespace and comments may come between the name and the `(`, and among the
  arguments.

Examples:

```json5
#.size()
#.round(2, mode: @half)
#."op +"(1)
#.with(@a, [1, 2], replace: true)
#.if(null: true)
```

```console
$ fvi <<<'#. m()'
stdin:1:3: Expected a message name.

$ fvi <<<'#.m(k: 1, 2)'
stdin:1:11: Cannot put a positional argument after a keyword argument.

$ fvi <<<'#.m(k: 1, k: 2)'
stdin:1:1: Cannot give the keyword argument `k` twice.
```

## Canonical output syntax

* The name and each keyword are written as they are if they are identifiers,
  and as strings otherwise.
* The positional arguments are written in order, and then the keyword
  arguments, in the order of their keywords (the order of a record's keys).
* In compact form, there is no whitespace outside the arguments:
  `#.m(1,"two",j:@four)`.
* In indented form, a message with no arguments is written on one line,
  `#.size()`. Otherwise each argument is on a line of its own, one level in,
  with a space after a keyword's `:`, and the `)` is on a line of its own, as
  an array's elements and its `]` are.

```console
$ fvi <<<'#.m(1, "two", k: [3], j: @four)'
#.m(
  1,
  "two",
  j: @four,
  k: [
    3
  ]
)

$ fvi --write-format=compact <<<'[#.m(1, "two", j: @four), #."op +"(1), #.size()]'
[#.m(1,"two",j:@four),#."op +"(1),#.size()]
```

## Flan syntax

Flan extends the FVAL1 syntax of a message in its name and its arguments:

```
message ::= "#." (memberName | part) "(" args? ")"
```

* The name may be a [part](../flan/expressions.md#expressions), a
  parenthesized expression written right after the `.`, which must produce a
  `symbol`, any symbol: `#.(name)(1)`.
* The arguments are written as a
  [call's](../flan/functions.md#keyword-arguments) are, and hold expressions, so a message is made each time it is evaluated:
  argument spreads (`...xs`), optional arguments (`?e`), keyword spreads
  (`...: opts`), optional keyword arguments (`k: ?e`), the shorthands `:k`
  and `:?k`, and keywords computed by a part, `(key): value`, all go into it
  as they would go into the call.
* A message whose name is written as a `memberName` and whose arguments are
  plain (no spread, optional argument, computed keyword, or keyword spread) is
  core: the AST's [`Message`](../flan/ast/MessageAst.md) node, which makes the
  message of its name and its arguments' values, the arguments evaluated in
  order. Any other is the call of the
  [intrinsics object](../runtime/intrinsics.md)'s
  [method `message`](#the-method-message) with its name, its positional
  arguments as an array, and its keyword arguments, if it has any, as a
  record, each of the last two the [array or
  record literal](../flan/desugaring.md) of the same items: `#.m(a, ...xs, k:
  b)` means `intrinsics.message(@m, [a, ...xs], { k: b })`, but with the
  intrinsics object itself, whatever a program binds the name `intrinsics` to.
  Either way its name is evaluated first, then its arguments, in order, and a
  runtime error in any is located as a call's is.
* A message is never a literal by itself: even one whose arguments are all
  literals is made as it is evaluated, wherever it is written, an array
  element or a record value included.

```console
$ flan --eval 'const xs = [2, 3]; const opts = { b: 4 }; => #.m(1, ...xs, a: xs.length, ...: opts)'
#.m(
  1,
  2,
  3,
  a: 2,
  b: 4
)

$ flan --eval 'const name = @"op +"; const key = @width; => #.(name)(1, (key): 10)'
#."op +"(
  1,
  width: 10
)

$ flan --eval '#.m(?void, k: ?void)'
#.m()

$ flan --eval '#.(1)()'
program:1:1-7: Message name must be a `Symbol`; got a value of class `Int`.
```

### The method `message`

`message` is a method of the [intrinsics object](../runtime/intrinsics.md), of
two or three arguments, a name, positional arguments, and keyword arguments,
which makes the message of those parts. The name must be a `symbol`, any
symbol; the positional arguments an `array` with no holes; and the keyword
arguments, if given, a `record`, the empty record if left out. A name of
another type is the runtime error ``Message name must be a `Symbol`; got a
value of class `<class>`.``, and the other parts are reported as a call's
arguments given as one array and one record are: ``Arguments must be an
`Array`; got a value of class `<class>`.``, ``Keyword arguments must be a
`Record`; got a value of class `<class>`.``, and ``Arguments must not have holes; index
<index> is a hole.``

```console
$ flan --eval 'intrinsics.message(@m, [1], { k: 2 })'
#.m(
  1,
  k: 2
)

$ flan --eval 'intrinsics.message(@m, [1, hole])'
program:1:1-33: Arguments must not have holes; index 1 is a hole.
```

## Applying a message

<code><i>target</i>(&#42;<i>message</i>)</code> applies a message to a value,
its **target**: it calls the target's method which the message names, with the
message's arguments, as the call written out would. The parentheses always
enclose a message: in a call, `f(x)`, the arguments are written out and the
method `op ()` goes without saying; here the `*` takes a message whole, its
name with it, as a `*` dereferences a pointer in C. It is a postfix form, as a
call is, so `t(*m).x` is `(t(*m)).x`. The message is any expression, up to the
`)`, and is the call's only argument: `f(*m, 1)` and `f(1, *m)` are syntax
errors. A method call's parentheses hold its arguments, so `t.m(*msg)` is a
syntax error too; to apply a message to the value of a getter, put the getter
call in parentheses: `(t.m)(*msg)`.

(In Python, `f(*args)` spreads positional arguments into a call. Here the `*`
takes a message, which carries the method's name as well as its arguments;
Flan's spread of arguments is `...`, as in `f(...args)`.)

The target is evaluated, then the message, which must be a `message`; then the
method the message names is looked up on the target's value and called with
the message's arguments, exactly as for any call: a method the target does not
have, an argument count it does not take, and a keyword it does not take are
the errors a call gives. Any value may be the target, since every value has
methods. A function's call is its method `op ()`, so `f(*#."op ()"(x))` is
`f(x)`.

Every form which applies to a value is the application of a message: the
method call <code>t.<i>name</i>(<i>arguments</i>)</code> is
<code>t(&#42;#.<i>name</i>(<i>arguments</i>))</code>, and the two parse to the
same node (see [desugaring](../flan/desugaring.md#the-core)). In a class's
code, `this(*msg)` and `class(*msg)` apply a message to the object and to the
class, by the [class's rules](../flan/classes.md#class-side-references). A
message applied to `super` is a syntax error: a method of the superclass is
called by its name, <code>super.<i>name</i>(...)</code>.

```console
$ flan --eval 'const m = #.with(@b, 2); => [{ a: 1 }(*m), [1, 2](*#."get size"()), [10, 20](*#."op []"(1))]'
[
  {
    a: 1,
    b: 2
  },
  2,
  20
]

$ flan --eval 'const ms = [#."get size"(), #."op []"(0)]; => ms.map(fn (-, m) => [7, 8](*m))'
[
  2,
  7
]

$ flan --eval '[1](*1)'
program:1:6: Message to apply must be a `Message`; got a value of class `Int`.

$ flan --eval '[1](*#.nope())'
program:1:1-14: Cannot call `.nope()` on a value of class `Array`.

$ flan --eval '[1].concat(*#.nope())'
program:1:12: Cannot apply a message in a method call: to apply one to the value of a getter, write `(<target>.<name>)(*<message>)`.
```

## Methods

These are the methods of the [class](../runtime/class.md) `Message`, which every
message is of; `Message` is under `Value`. Besides the [universal
methods](README.md#universal-methods), under which a message's `.type` is
`@message`, a message has these. A message has no `.length`, `.size`, or
bracket form of its own; use `.args` or `.keywords` and then access the
resulting value.

### `.args`

```
.args :: Array
```

The positional arguments, an array with no holes.

### `.keywords`

```
.keywords :: Record
```

The keyword arguments, a record of each keyword and its value.

### `.name`

```
.name :: Symbol
```

The name, a [`symbol`](symbol.md); `.name.string` gets it as a string.

### Examples

```console
$ fvi --write-format=compact 'it.class.name; it.name; it.args; it.keywords' <<<'#.round(2, mode: @half)'
@Message
@round
[2]
{mode:@half}

$ fvi --no-read --write-format=debug '#.write(stdout)'
#.write(
  #object(stdout)
)
```

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md` section 1.2: the
  reserved kinds of value, a message among them; `2-hash-byte-format.md`
  section 4.23: the tag byte `TAG_MESSAGE` (`0x13`) and a message's stream,
  with section 7.25's worked examples; and `3-json-encoding.md` section 3:
  the FVJ1 standard type `Message@1` and its state, and section 12: a
  message's depth.
