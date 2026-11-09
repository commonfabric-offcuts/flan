The `fvi` language
==================

The `fvi` language is the language of expressions that `fvi` evaluates, and
that the `fabrival` library evaluates for any context embedding it. It is a
strict superset of [FVAL1](../formats/fval1/README.md), in both its values
and its syntax: every FVAL1 value is an expression of the language, which
evaluates to that value. The language is only ever evaluated; no read format
names it.

An expression names a part of a value. Starting from a base value, each step
picks out something about the value it is applied to (an element, a property,
a payload, a count, and so on), and the result of one step is the value that
the next step applies to. The part of an implementation that evaluates
expressions is the **language runtime**. The runtime evaluates an expression
in an **environment**, a set of bindings of names to values, which is how the
expression gets at the value being operated on: the context that invokes the
runtime decides what the environment binds.

This page is the specification of the language: how it extends FVAL1, its
syntax, how expressions are evaluated, and how they fail. It does not list
every accessor: each [datatype](../formats/fval1/datatypes) page lists the
accessors that apply to that type, and the [datatypes
overview](../formats/fval1/datatypes/README.md#accessors) gives the baseline
definition of each accessor name and lists the methods. The `fvi` tool's use
of expressions, including how a list of them is evaluated against each value
read, is described in the [`fvi` manual](../fvi.md#expressions).

## How the language extends FVAL1

The language starts from FVAL1 and adds to it. Everything it does not add is
FVAL1's: the text encoding, the tokens, whitespace, and comments, and the
syntax of every literal value, as the [FVAL1](../formats/fval1/README.md)
chapter specifies them. The additions:

* **Steps.** A value may be followed by steps, each of which picks out
  something about the value before it: `[1, 2, 3].length`,
  `value["x"][2]`. A step is a getter (`.name`), a method call
  (`.name(arguments)`), or the bracket form (`[key]`). FVAL1 has no steps;
  the accessors are the language's, and each datatype page lists the ones
  its type has.
* **Variables.** An identifier where a value could begin, other than a word
  the value syntax reserves, is a variable: a reference to a binding, such as
  `value` or `globals`. In FVAL1, such a word is a syntax error.
* **Environments.** An expression is evaluated in an environment, which binds
  names to values. The context running the evaluation decides what it binds:
  `fvi` binds `value` to the value read and `globals` to what the host
  provides.
* **Parentheses.** `(` expression `)` makes any expression the base of
  further steps: `(1).type`, `(value["a"]).length`.
* **Quoted member names.** The name after a `.` may be a quoted string, as a
  record key may: `value."length"` is `value.length`, and a name which is not
  an identifier is spelled this way.
* **`[]` as a method.** The bracket form is not an operation of its own:
  `a[k]` is a spelling of `a."[]"(k)`, a call of the method named `[]`.
* **Tags beyond the tag rule.** An instance or hash tag in a literal may be
  outside its FVAL1 syntax (the
  [type tag syntax](../formats/fval1/datatypes/instance.md#syntax) for an
  instance, the [tag syntax](../formats/fval1/datatypes/hash.md#syntax) for a
  hash): an unquoted instance tag with no version (`widget`), unquoted with
  prefixes and no version (`core.Globals`), or quoted (`#"Odd Tag"(1)`).
  Such a value is a value like any other, but FVAL1 cannot write it; the
  [`debug` form](../formats/debug.md) can.
* **Constructions.** Inside a compound literal, a parenthesized expression
  may stand at a value position: an array element (`[1, (value)]`), a hole
  count (`[void * (n)]`), a record key or value
  (`{ (k): (value.length) }`), an instance's tag (`#(t)(1)`), or a hash's
  tag or payload (`[# (t): (b) #]`); and the parentheses of the payload of an
  instance or a primitive form hold an expression themselves
  (`#Tag@1(value.length)`, `##epochDay(value["day"])`). Such a literal is a
  **construction**, which builds its value each time it is evaluated. In
  FVAL1, a `(` in any of these places is a syntax error, and a payload's
  parentheses hold only a value.
* **Expression lists.** Several expressions separated by `;` are evaluated
  in order, in one environment, each yielding its own result:
  `value.type; value.length`.

A word inside a literal is still never a variable: `[value]` is a syntax
error, as it is in FVAL1, and the construction `[(value)]` is how to say it.
And a literal never carries the `fval1:` format prefix, which names a text of
FVAL1 rather than a part of a program.

## Expressions

An expression is a **base** followed by zero or more **steps**. The names in
backticks below are those of the [grammar](#grammar) at the end of this page.

* A `variable` is an identifier (the same syntax as an unquoted record key: a
  letter followed by letters and digits), which names a binding in the
  environment the expression is evaluated in. Which names are bound is the
  evaluating context's business: `fvi` binds `value` to the value that was read
  (not with `--no-read`) and [`globals`](../runtime/globals.md) to what the
  host provides, as its [manual](../fvi.md#expressions) describes. The words the
  value syntax reserves (`true`, `false`, `null`, `undefined`, `infinity`,
  `nan`, and `void`) are never variables: the first six are literals, and `void`
  is a syntax error, as it is anywhere a value is expected. A word which is not
  an identifier (`a_b`, `Tag@1`) is a syntax error.
* A `literal` is any value written in the value syntax, of any type, with
  comments and whitespace inside it as that syntax allows, but without the
  `fval1:` format prefix (writing one is a syntax error). The value syntax here
  is the `fvi` language syntax's, which is FVAL1's with one extension: an
  instance or hash tag may be outside its FVAL1 syntax, quoted or unquoted
  (`#"Odd Tag"(1)`, `#widget(1)`, `#core.Globals {}`), as the
  [`instance`](../formats/fval1/datatypes/instance.md#syntax) page describes.
  FVAL1 input refuses such tags. A bare word is not a reference inside a
  literal, so `[value]` is a syntax error, as it is in any FVAL text; a
  parenthesized expression is, and makes the literal a construction, as does
  an expression in the payload parentheses of an instance or a primitive form
  (`#Tag@1(value)`, `##epochDay(value)`).
* A **construction** is a literal (an array, a record, an instance, a hash, or
  a primitive form) with a parenthesized expression, a **part**, at one or
  more of its value positions, directly or within a nested compound literal
  (which is then a construction itself): `[1, (value)]`,
  `{ n: (value.length) }`, `[[(value)]]`. The value positions are an array
  element, the count of a hole run (`void * (n)`), a record key, a record
  value, an instance's tag and payload, a hash's tag and payload, and a
  primitive form's payload.
* The payload of an instance and of a primitive form is one production,
  `formPayload` in the [grammar](#grammar), read the same way for both. In
  parentheses it is a part as it stands: the parentheses hold the expression,
  so `#Tag@1(value.length)`, `#Tag@1(x)`, and `##epochDay(value["day"])` are
  constructions (and `#Tag@1((value))` is one too, its expression being a
  parenthesized one), except that an expression which is a literal with no
  steps is just that value, so `#Tag@1(1)` and `##epochDay(7)` are values as
  they are in FVAL1. An array or record payload written directly is a literal
  with value positions of its own, `#Tag@1 [(value)]` or
  `##unavailable { reason: (r) }`, in which a bare word is the syntax error it
  is in any literal. An instance's tag may be a part, followed by the payload
  in either form, `#(t)(1)` or `#(t) [1]`; a primitive form's type name is
  fixed syntax, never a part, so `##(t)(1)` is a syntax error.
* A primitive form with parts is checked against its type when it is
  evaluated, once its payload is known: the payload must be one the type
  takes, as for a literal primitive form, and the error for one it does not
  take has the same text, reported as a runtime error (`##epochDay(value)`
  with a string `value` fails with ``Bad payload for `epochDay`: expected a
  value of type `integer`; got `string`.``).
* Nothing else in a literal is a value position: not the digits of a `bytes`
  value or of a hash payload (the payload as a whole is the position, so `[#
  fid1: (b) #]` is a construction but `[# fid1: 0x (b) #]` is a syntax error),
  and not the text of a string or of a quoted symbol or tag (a string has no
  interpolation). A part is a single expression in parentheses, just as a
  parenthesized base is, so it may refer to variables, have steps, and hold
  parentheses and constructions of its own: `[((value)), [(value[0]), ([1,
  (value[1])])]]`. A literal with no parts is not a construction but a value,
  as it always is.
* A base may also be a **parenthesized expression**: `(` then a single
  expression (a base and its steps, not a list, so a `;` inside the parentheses
  is a syntax error, as is an empty `()`) then `)`. It evaluates to that
  expression's result, and the steps after the `)` apply to that:
  `(value["a"]).length`, `((1)).type`. Inside the parentheses, a variable is the
  reference it is anywhere else. A `(` always opens a parenthesized expression;
  an instance begins with a `#`, a primitive form with `##`, and the bracketed
  literal forms `[# #]` with the two-character token `[#`, so a lone `[` always
  begins an array. (As in FVAL1, `[#` is that token wherever it appears, so an
  array literal whose first element is an instance or a primitive form needs
  whitespace after its `[`: `[ #Tag@1(1)]`, `[ ##epochDay(7)]`.) A `/` begins
  nothing but a comment.
* Steps after a literal apply to the literal's value. For an instance, that is
  the instance, whichever form its payload takes: in `#Tag@1 [1, 2][0]` the
  `[0]` is a step on the instance (an error, since an instance has no bracket
  access), and `#Tag@1 [1, 2].payload[0]` is `1`.
* Whitespace is allowed between any two tokens of an expression, so `value [1]`
  and `value[ 1 ]` mean the same as `value[1]`. As with values, a quoted string
  or a number is a single token and cannot contain whitespace. One consequence
  for a number as a base: since `1.` is a float, `1.type` is a single (invalid)
  number token; write `(1).type` (or `(-42).type`) to apply a getter to a
  number. (Whitespace before the `.`, as in `1 .type`, also works.) The same
  goes for an unquoted symbol, whose name takes in each `.` that an
  identifier follows (see [`symbol`](../formats/fval1/datatypes/symbol.md)):
  `@sym.string` is the one symbol whose string is `sym.string`, so write
  `(@sym).string` to apply a getter to a symbol literal.

### Base syntax and transformations

The language is designed around a small **base syntax** which is as free of
operators as can be managed: a base is a variable, a literal, or a
parenthesized expression, and a step is one of the two **member forms**,
`.name` and `.name(arguments)`, where `name` is an identifier or a string.
A literal with parenthesized parts, a construction, is base syntax too, not
an operator: it is the literal's own syntax with expressions where values
would be, and it means the value it builds, as the
[evaluation](#evaluation) rules say.
Everything else is an **operator form**, defined by a transformation into the
base syntax rather than by a meaning of its own. Today there is one: the
bracket form `a[k]` is defined as `a."[]"(k)`, a call of the method named
`[]` with the key as its one argument. An operator form means exactly what
its base form means, errors included, and the base form may always be
written out instead.

### Steps

* `[key]` is the **bracket form**, the operator form of `."[]"(key)`: it
  looks up an element or property by key or index, as the method named `[]`
  does, so `value[1]` and `value."[]"(1)` are the same call. `string` and
  `integer` are the ordinary FVAL syntaxes for those types, so `value["x"]`
  and `value[2]` are both well-formed.
* `.name` is the **getter form**. It retrieves a named property of the value
  itself, such as its length or its type. Which getters a value has is a matter
  of its type: each [datatype](../formats/fval1/datatypes) page lists the
  accessors the type supports, and a getter the value's type does not have is a
  runtime error. In particular, `.name` is never a way to get at a record
  property; records are always accessed with the bracket form.
* `.name(arguments)` is the **method form**. It applies a named method to the
  value, with zero or more arguments, each a literal (any value, not just a
  string or integer; the method decides what it accepts). An argument may be
  a construction, which is evaluated, in the same environment, before the
  method is applied; an argument is not otherwise an expression, so a bare
  `(` there is a syntax error. Methods are likewise a matter of the value's
  type, and a name is a getter or a method, never both: `.hashUsing` without
  parentheses is a getter no type has, and `.length()` is a method no type
  has, each a runtime error. A trailing comma in the argument list is a
  syntax error.
* In both the getter and the method forms, the `name` after the `.` is an
  identifier or a string literal, as a record key, a tag, or a symbol's name
  may be: the string's content is the name, so `value."length"` is
  `value.length`, and the quoted form is how a name which is not an
  identifier, such as `[]`, is spelled. It reaches only the language's
  accessors, never anything of the implementation's: `value."constructor"` is
  as much an error as `value.constructor`.

### Expression lists

An `expressionList` is one or more expressions separated by `;`, with a
single `;` allowed at the end; it is what a context that evaluates several
expressions in one environment (such as `fvi`'s command line) accepts, each
expression being evaluated in order. An empty list, and an empty element
(`;;`, or a leading `;`), are syntax errors.

### Examples

From `fvi`, which binds the variable `value` to each value read:

```
$ fvi 'value[2]' <<<'["a", "b", "c", "d"]'
"c"

$ fvi 'value["x"]' <<<'{ x: 10.2, y: 56.7 }'
10.2

$ fvi 'value[1]["x"][2]' <<<'[null, { x: [0, 10, 20] }]'
20

$ fvi 'value.payload["filled"]' <<<'#Donut@2 { filled: false, coated: true }'
false

$ fvi 'value.type; value.length' <<<'["a", "b"]'
@array
2
```

With a literal as the base, the steps apply to it, and `value` need not
appear at all:

```
$ fvi '[1, 2, 3].length' <<<'null'
3

$ fvi '{ a: 1 }["a"]; "漢字".displayWidth; value' <<<'"x"'
1
4
"x"

$ fvi '[# 0x 0102 #].hash' <<<'null'
[# fid1: KdJr7hLONnD0-f-2ePfvTurFHof7Lrmo6rFbiXoDqig #]
```

Parentheses make any expression a base:

```
$ fvi '(1).type; (-42).type' <<<'null'
@integer
@integer

$ fvi '(value["a"]).length; ((value)["a"])[1]' <<<'{ a: [1, 2] }'
2
2

$ fvi --no-read '(@sym).string; @sym.string'
"sym"
@sym.string
```

Parts make a literal a construction, built from each value read:

```
$ fvi '{ n: (value.length), first: (value[0]) }' <<<'[10, 20]'
{
  first: 10,
  n: 2
}

$ fvi --no-read '[void * (2), ([1, 2].length)]'
[
  void * 2,
  2
]
```

## Evaluation

* An expression is evaluated in an environment. The base evaluates to the
  value it names: for a variable, the value the environment binds to its
  name, and it is a runtime error if the environment binds no such name; for
  a literal, the literal itself (parsed once, when the expression is); for a
  construction, the value it builds (below); and for a parenthesized
  expression, that expression's result, in the same environment.
* A construction is built anew each time it is evaluated. Its parts are
  evaluated in the environment the construction is, left to right as
  written, each once, and the value is the literal's with each part's
  result in that part's place. Each position takes values of its own kind:
  * An array element, a record value, or an instance payload takes any value.
  * A record key takes a `string`, whose content is the key. Nothing is
    converted to a key: `{ (1): 1 }` is a runtime error, not `{ 1: 1 }`.
  * An instance or hash tag takes a `symbol`, whose string is the tag. Any
    symbol will do, with the latitude the language's own tags have: whether
    the tag fits the FVAL1 or FVJ1 tag syntax matters only when the value is
    written in that format.
  * A hash payload takes a `bytes` value, which must not be empty; its
    length is not otherwise checked.
  * A hole count takes an `integer`, which must be at least 1, as a literal
    count must be; there is no maximum.

  A record built this way may name a key more than once, by a literal key or
  a part, and the later property wins: `{ (k): 1, a: 2 }` is `{ a: 2 }` when
  `k` is `"a"`, and so is `{ a: (1), a: 2 }`. A
  [record](../formats/fval1/datatypes/record.md) literal with no parts is
  different: a repeated key in one is a syntax error, here as in FVAL1.
* Steps are applied left to right. `value[1]["x"][2]` gets element 1 of the
  base, then property `"x"` of that, then element 2 of that.
* The result of every step is itself an ordinary `FabricValue`: `.length`
  yields an integer, `.type` yields a symbol, `[index]` on a byte array yields
  an integer, and so on. So the result of any step can be the subject of a
  further step: `value.tag.type` on an instance yields `@symbol`, and
  `value.bytes.length` on a hash yields the payload length in bytes.
* Which accessors a value supports depends only on its type. For example,
  `.length` applies to every array, string, and byte array, and to nothing
  else, and `.displayWidth` applies only to strings.
* A method step applies the method to the current value with its arguments
  and yields a `FabricValue`, which the next step applies to, like any other
  step. The methods the language defines, and what each accepts, are listed
  in the [datatypes overview](../formats/fval1/datatypes/README.md#methods).
* One getter, `.hash`, depends on something besides the value: the default
  hash algorithm, which whatever evaluates the expression supplies. See the
  [hashing](../hashing.md) page.
* In an expression list, the expressions are evaluated in order, each in the
  same environment, and each yields its own result.

## Errors

Expressions are strict. There is no "missing" result, and no silent fallback
to `undefined` or `null`. The system reports a runtime error due to:

* A variable which the environment does not bind. (A context may well check
  for this before evaluating anything, as `fvi` does, reporting it as its own
  kind of error; the runtime error is what the library itself reports.)
* An attempt to access a key or index that doesn't exist on a value (including
  if the value has no keys or indices). Negative indices and array holes count
  as nonexistent, and so does a key of the wrong type: record keys are always
  strings, so `value[1]` on a record is an error, and indices are always
  integers, so `value["1"]` on an array is an error.
* An attempt to use a `.getter` form which the value's type does not have.
* A method call which the value's type does not have, whose argument count is
  wrong, or whose arguments are not what the method accepts.
* A part of a construction whose result is not what its position takes (a
  record key which is not a string, a tag which is not a symbol, a hash
  payload which is not a non-empty `bytes`, a hole count which is not a
  positive integer), or whose own evaluation fails. The error names the
  part.

An error in the base, in any part of a construction, or in any step is an
error for the whole expression; nothing after it is evaluated. In an
expression list, evaluation stops at the failing expression: the results of
the expressions before it stand, and none after it is evaluated. The exact
text of every runtime error is specified in the
[errors](../errors.md#runtime-errors) page.

## Grammar

The syntax, in the [notation](../formats/fval1/README.md#notation) of the
FVAL1 chapter. `identifier`, `string`, `integer`, and `value` are FVAL1's,
and `literal` is any `value`, except that within it the productions below
from `element` on are the language's own, in place of FVAL1's: an array's
`element` and `hole`, a record's `property` and its key, `instance`,
`primitiveForm`, and `hash`, and the instance and hash `tag`. Each adds
`part`, a parenthesized expression, at a value position, and `formPayload`,
which instances and primitive forms share, takes an `expression` between its
parentheses.

```
expressionList ::= expression (";" expression)* ";"?
expression     ::= base step*
base           ::= variable | literal | "(" expression ")"
variable       ::= identifier
step           ::= "[" key "]" | "." name | "." name "(" arguments? ")"
key            ::= string | integer
name           ::= identifier | string
arguments      ::= literal ("," literal)*

part           ::= "(" expression ")"
element        ::= value | hole | part
hole           ::= "void" | "void" "*" (integer | part)
property       ::= (recordKey | part) ":" (value | part)
recordKey      ::= identifier | wholeNumber | string
instance       ::= "#" (tag | part) formPayload
primitiveForm  ::= "##" typeName formPayload
formPayload    ::= "(" expression ")" | array | record
hash           ::= "[#" (tag | part) ":" (payload | part) "#]"
tag            ::= (component ".")* component ("@" version)? | string

a[k]  is defined as  a."[]"(k)
```

Here `recordKey` is FVAL1's record `key`, renamed apart from a step's
`key`, and `wholeNumber`, `typeName`, and `payload` (a hash's digits) are
FVAL1's; `array` and `record` are FVAL1's, made of the `element` and
`property` above. As in FVAL1, an instance's tag immediately follows its
`#`, and a primitive form's type name its `##`. A `literal` with any `part`
in it, at any depth, is a construction, and so is an `instance` or a
`primitiveForm` whose `formPayload` expression is anything other than a
`literal` with no steps (which is the value it spells, as in FVAL1).

## References

The `fvi` language is this project's own design; no outside specification
applies beyond the FVAL1 syntax of its literals, keys, and arguments.
