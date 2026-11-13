Flan
====

Flan is the language of expressions that `fvi` evaluates, and that the
`fabrival` library evaluates for any context embedding it. It is a strict
superset of [FVAL1](../formats/fval1/README.md), in both its values and its
syntax: every FVAL1 value is an expression of Flan, which evaluates to that
value. Flan is only ever evaluated; no read format names it.

An expression names a part of a value. Starting from a base value, each step
picks out something about the value it is applied to (an element, a property,
a payload, a count, and so on), and the result of one step is the value that
the next step applies to. The part of an implementation that evaluates
expressions is the **language runtime**. The runtime evaluates an expression
in an **environment**, a set of bindings of names to values, which is how the
expression gets at the value being operated on: the context that invokes the
runtime decides what the environment binds.

This page is the specification of Flan: how it extends FVAL1, its
syntax, how expressions are evaluated, and how they fail. What it adds to the
syntax of each type, and the accessors each type has, are on that type's page
in the [data model](../data-model/README.md) chapter, under "Flan syntax" and
"Accessors"; the chapter's overview gives the meaning of each accessor name
and the [universal accessors](../data-model/README.md#universal-accessors).
The `fvi` tool's use of expressions, including how a list of them is
evaluated against each value read, is described in the
[`fvi` manual](../fvi/README.md#expressions).

## How Flan extends FVAL1

Flan starts from FVAL1 and adds to it. Everything it does not add is
FVAL1's: the text encoding, the tokens, whitespace, and comments, and the
syntax of every literal value, as the [FVAL1](../formats/fval1/README.md)
chapter specifies them. The additions:

* **Steps.** A value may be followed by steps, each of which picks out
  something about the value before it: `[1, 2, 3].length`,
  `value["x"][2]`. A step is a getter (`.name`), a method call
  (`.name(arguments)`), or the bracket form (`[key]`). FVAL1 has no steps;
  the accessors are Flan's, and each type's page lists the ones its type
  has.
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
  outside its FVAL1 [tag syntax](../data-model/README.md#tags), unquoted or
  quoted (`#widget(1)`, `#core.Globals {}`, `#"Odd Tag"(1)`), as the
  [`instance`](../data-model/instance.md#flan-syntax) and
  [`hash`](../data-model/hash.md#flan-syntax) pages describe. Such a value is
  a value like any other, but FVAL1 cannot write it; the
  [`debug` form](../formats/debug.md) can.
* **Constructions.** Inside a compound literal, a parenthesized expression
  may stand at a value position: an array element (`[1, (value)]`), a hole
  count (`[void * (n)]`), a record key or value
  (`{ (k): (value.length) }`), or an instance's tag (`#(t)(1)`); and the
  parentheses of the payload of an instance or a primitive form hold an
  expression themselves
  (`#Tag@1(value.length)`, `##epochDay(value["day"])`). Such a literal is a
  **construction**, which builds its value each time it is evaluated. In
  FVAL1, a `(` in any of these places is a syntax error, and a payload's
  parentheses hold only a value. Each type's page states which of its
  positions take parts, and what each takes.
* **`void` entries.** In a record literal, `void` may stand in place of a
  property's value, `{ a: 1, a: void }`, meaning that the record has no
  property with that key, as the
  [`record`](../data-model/record.md#flan-syntax) page describes. A record
  literal with one is a construction too. In FVAL1, `void` there is a syntax
  error.
* **Expression lists.** Several expressions, one per line or separated by
  `;`, are evaluated in order, in one environment, each yielding its own
  result: `value.type; value.length`. In a list, a line break outside every
  delimiter and comment ends an expression, as the
  [expression lists](#expression-lists) section describes; everywhere else,
  it is whitespace, as in FVAL1.

A word inside a literal is still never a variable: `[value]` is a syntax
error, as it is in FVAL1, and the construction `[(value)]` is how to say it.
And a literal never carries the `fval1:` format prefix, which names a text of
FVAL1 rather than a part of a program.

## Expressions

An expression is a **base** followed by zero or more **steps**. The names in
backticks below are those of the [grammar](#grammar) at the end of this page.

* A `variable` is an [identifier](../data-model/README.md#identifiers) (a
  letter followed by letters and digits), which names a binding in the
  environment the expression is evaluated in. Which names are bound is the
  evaluating context's business: `fvi` binds `value` to the value that was read
  (not with `--no-read`) and [`globals`](../runtime/globals.md) to what the host
  provides, as its [manual](../fvi/README.md#expressions) describes. The words
  the value syntax reserves (`true`, `false`, `null`, `undefined`, `infinity`,
  `nan`, and `void`) are never variables: the first six are literals, and `void`
  is not a value at all, but syntax of two compound literals: an array
  [hole](../data-model/array.md#fval1-syntax), and a record's
  [`void` entry](../data-model/record.md#flan-syntax). Anywhere a value is
  expected, `void` is a syntax error. A word which is not an identifier
  (`a_b`, `Tag@1`) is a syntax error.
* A `literal` is any value written in the value syntax, of any type, with
  comments and whitespace inside it as that syntax allows, but without the
  `fval1:` format prefix (writing one is a syntax error). The value syntax here
  is Flan's, which is FVAL1's with one extension: an instance or hash tag may be
  outside its FVAL1 syntax, quoted or unquoted (`#"Odd Tag"(1)`, `#widget(1)`,
  `#core.Globals {}`), as the
  [`instance`](../data-model/instance.md#flan-syntax) page describes. In FVAL1
  input, such tags are a syntax error. A bare word is not a reference inside a
  literal, so `[value]` is a syntax error, as it is in any FVAL text; a
  parenthesized expression is, and makes the literal a construction, as does an
  expression in the payload parentheses of an instance or a primitive form
  (`#Tag@1(value)`, `##epochDay(value)`).
* A **construction** is a literal (an array, a record, an instance, or a
  primitive form) with a parenthesized expression, a **part**, at one or
  more of its value positions, or with a record's `void` entry, directly or
  within a nested compound literal (which is then a construction itself):
  `[1, (value)]`, `{ n: (value.length) }`, `[[(value)]]`, `[{ a: void }]`.
  The value positions are an array element, the count of a hole run
  (`void * (n)`), a record key, a record value, an instance's tag and
  payload, and a primitive form's payload.
* The payload of an instance and of a primitive form is one production,
  `formPayload` in the [grammar](#grammar), read the same way for both. In
  parentheses it is a part as it stands: the parentheses hold the expression,
  so `#Tag@1(value.length)`, `#Tag@1(x)`, and `##epochDay(value["day"])` are
  constructions (and `#Tag@1((value))` is one too, since its expression is a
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
* Nothing else in a literal is a value position: not the digits of a `bytes` or
  `hash` value (`#0x[fid1: (b)]` is a syntax error), and not the text of a
  string or of a quoted symbol or tag (a string has no interpolation). A part is
  a single expression in parentheses, just as a parenthesized base is, so it may
  refer to variables, have steps, and hold parentheses and constructions of its
  own: `[((value)), [(value[0]), ([1, (value[1])])]]`. A literal with neither
  parts nor `void` entries is not a construction but a value.
* A base may also be a **parenthesized expression**: `(` then a single
  expression (a base and its steps, not a list, so a `;` inside the parentheses
  is a syntax error, as is an empty `()`) then `)`. It evaluates to that
  expression's result, and the steps after the `)` apply to that:
  `(value["a"]).length`, `((1)).type`. Inside the parentheses, a variable is the
  reference it is anywhere else. A `(` always opens a parenthesized expression;
  an instance, a `bytes` value, and a `hash` value begin with a `#`, and a
  primitive form with `##`, so a lone `[` always begins an array. A `/` begins
  nothing but a comment.
* Steps after a literal apply to the literal's value, as a whole: after an
  instance with an array or record payload, a step applies to the instance,
  not the payload (see [`instance`](../data-model/instance.md#flan-syntax)).
* Whitespace is allowed between any two tokens of an expression, so `value [1]`
  and `value[ 1 ]` mean the same as `value[1]`. As with values, a quoted string
  or a number is a single token and cannot contain whitespace. So is an
  unquoted symbol, and a `.` can belong to the token of a number or a symbol:
  `1.type` and `@sym.string` are each a single token, not a step on a
  literal. Parentheses, `(1).type` and `(@sym).string`, make the literal a
  base, as the [`integer`](../data-model/integer.md#flan-syntax),
  [`float`](../data-model/float.md#flan-syntax), and
  [`symbol`](../data-model/symbol.md#flan-syntax) pages describe.

### Base syntax and transformations

Flan is designed around a small **base syntax** which is as free of
operators as can be managed: a base is a variable, a literal, or a
parenthesized expression, and a step is one of the two **member forms**,
`.name` and `.name(arguments)`, where `name` is an identifier or a string.
A construction is base syntax too, not an operator: it is the literal's own
syntax, with expressions where values would be, or `void` where a
property's value would be, and it means the value it builds, as the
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
  of its type: each type's page in the [data model](../data-model/README.md)
  chapter lists the accessors the type supports, and a getter the value's type
  does not have is a runtime error. In particular, `.name` is never a way to
  get at a record property; records are always accessed with the bracket
  form.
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
  identifier or a string literal, the quoted form a record key, a tag, or a
  symbol's name may also take: the string's content is the name, so
  `value."length"` is `value.length`, and the quoted form is how a name which
  is not an identifier, such as `[]`, is spelled. It reaches only Flan's
  accessors, never anything of the implementation's: `value."constructor"` is
  as much an error as `value.constructor`.

### Expression lists

An `expressionList` is one or more expressions, each ended by a line break or
by a `;`; it is what a context that evaluates several expressions in one
environment (such as `fvi`'s command line) accepts, and its expressions are
evaluated in order.

Outside every unclosed delimiter (`(`, `[`, or `{`), a line break which is not
inside a comment ends the expression, and stands for a `;`. Nothing else is
considered: not what comes before the line break, and not what comes after it.
Inside a delimiter, and inside a comment, a line break is whitespace, as it is
everywhere else in Flan. To continue an expression across lines, put it in
parentheses. So:

* A line that begins with `.` does not continue the expression before it,
  which has ended: the `.` is a syntax error, as it is at the start of any
  expression. `(value` and then `.length)` on the next line is one
  expression.
* A line that begins with `[` or `(` begins a new expression (an array
  literal, or a parenthesized expression), not a bracket step, nor the
  arguments of a method named on the line before.
* An expression that is incomplete at the line break is a syntax error there,
  as it would be at the end of the text: `value.` at the end of a line has no
  name after its `.`, and `#Tag@1` no payload.
* Inside a delimiter, which takes in a parenthesized expression, a part, a
  bracket step's key, a method's arguments, a form's payload, and every array
  and record literal, a line break ends nothing. A parenthesized expression or
  a part holds one expression, never a list.
* A line break inside a `/* ... */` comment is inside the comment, and ends
  nothing. The one that ends a `//` comment is not inside it, and ends the
  expression.
* A line break is FVAL1's [line
  break](../formats/fval1/README.md#tokens-whitespace-and-comments): `\n`,
  `\r`, or `\r\n`.

A `;` ends the expression before it, so that expressions can share a line, and
a single `;` may end the list. Line breaks between expressions (before the
first, after a `;`, and after the line break that ended an expression) are
whitespace, as are blank lines and comments. A `;` must follow an expression
on its line: an empty list, and an empty element (`;;`, a leading `;`, or a
`;` that begins a line after an expression a line break ended, which is `;;`
by the rule above), are syntax errors.

Write a line break between expressions, and `;` only between expressions that
share a line.

```
$ fvi '[1, 2, 3].length
value["a"]; value["b"]
["c"]
(value["a"]
  .type)' <<<'{ a: 1, b: 2 }'
3
1
2
[
  "c"
]
@integer
```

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

$ fvi '{ a: 1 }["a"]
"漢字".displayWidth
value' <<<'"x"'
1
4
"x"

$ fvi '#0x[0102].hash' <<<'null'
#0b64[fid1: KdJr7hLONnD0-f-2ePfvTurFHof7Lrmo6rFbiXoDqig]
```

Parentheses make any expression a base:

```
$ fvi '(1).type; (-42).type' <<<'null'
@integer
@integer

$ fvi '(value["a"]).length
((value)["a"])[1]' <<<'{ a: [1, 2] }'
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
  result in that part's place. Each position takes values of its own kind,
  which the page of the type it belongs to gives under "Flan syntax": an
  [array](../data-model/array.md#flan-syntax)'s elements and hole counts, a
  [record](../data-model/record.md#flan-syntax)'s keys and values (including
  what a repeated key and a `void` entry mean), an
  [instance](../data-model/instance.md#flan-syntax)'s or a
  [hash](../data-model/hash.md#flan-syntax)'s tag and payload, and the
  payload of each primitive type's primitive form.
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
  step. The methods Flan defines, and what each accepts, are listed on the
  type pages, and the one every type has, `.hashUsing()`, among the
  [universal accessors](../data-model/README.md#universal-accessors).
* One getter, `.hash`, depends on something besides the value: the default
  hash algorithm, which whatever evaluates the expression supplies. See the
  [hashing](../data-model/hashing.md) page.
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
  record key which is not a string, a tag which is not a symbol, a hole count
  which is not a positive integer), or whose own evaluation fails. The error
  names the part.

An error in the base, in any part of a construction, or in any step is an
error for the whole expression; nothing after it is evaluated. In an
expression list, evaluation stops at the failing expression: the results of
the expressions before it stand, and none after it is evaluated. The exact
text of every runtime error is specified in the
[errors](./errors.md#runtime-errors) page.

## Grammar

The syntax, in the [notation](../formats/fval1/README.md#notation) of the
FVAL1 chapter. `identifier`, `string`, `integer`, and `value` are those of
FVAL1's [grammar](../formats/fval1/README.md#grammar), and `literal` is any
`value`, except that within it the productions below from `element` on are
Flan's own, in place of FVAL1's: an array's `element` and `hole`, a record's
`property`, `instance`, `formPayload`, and `hash`, and `tag`, which in Flan is
the tag of both an instance and a hash, in place of FVAL1's `typeTag` and
`tag`. Each adds `part`, a parenthesized expression, at a value position;
`property` also takes `"void"` as its value, a `void` entry; and
`formPayload`, which instances and primitive forms share, takes an
`expression` between its parentheses.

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
property       ::= (recordKey | part) ":" (value | part | "void")
instance       ::= "#" (tag | part) formPayload
formPayload    ::= "(" expression ")" | array | record
hash           ::= "#" base "[" tag ":" byteDigits "]"
tag            ::= (component ".")* component ("@" version)? | string

a[k]  is defined as  a."[]"(k)
```

Here `recordKey`, `component`, `version`, `base`, and `byteDigits` are
FVAL1's, and so are `array`, `record`, and `primitiveForm`, made of the
`element`, `property`, and `formPayload` above. As in FVAL1, an instance's tag
immediately follows its `#`, and a primitive form's type name its `##`. A
`literal` with any `part` or `void` entry in it, at any depth, is a
construction, and so is an `instance` or a `primitiveForm` whose
`formPayload` expression is anything other than a `literal` with no steps
(which is the value it spells, as in FVAL1).

In an `expressionList`, a line break outside every unclosed delimiter and
every comment ends the expression it follows and stands for a `;` (see
[expression lists](#expression-lists)); every other line break is whitespace.

## References

Flan is this project's own design; no outside specification
applies beyond the FVAL1 syntax of its literals, keys, and arguments.
