Accessors
=========

An accessor expression names a part of a value. Starting from some base value,
each accessor step picks out something about the value it is applied to (an
element, a property, a payload, a count, and so on), and the result of one step
is the value that the next step applies to.

This page covers the general syntax and semantics of accessors. It does not
list every accessor: each [datatype](./datatypes) page lists the accessors that
apply to that type, and the [datatypes overview](./datatypes/README.md) gives
the baseline definition of each accessor name.

## Syntax

```
expressionList ::= expression (";" expression)* ";"?
expression     ::= base step*
step           ::= "[" key "]" | "." name | "." name "(" arguments? ")"
key            ::= string | integer
name           ::= identifier
arguments      ::= value ("," value)*
```

* An `expressionList` is one or more expressions separated by `;`, with a
  single `;` allowed at the end; it is what a context that evaluates several
  expressions against one value (such as `fvi`'s command line) accepts, each
  expression being evaluated in order. An empty list, and an empty element
  (`;;`, or a leading `;`), are syntax errors.

* The `base` is however the surrounding context names the value being operated
  on. In `fvi`, it is the literal `value`, denoting the value that was read.
  (The syntax here is intentionally minimal, as of this writing.)
* `[key]` is the **bracket form**. It looks up an element or property by key
  or index. `string` and `integer` are the ordinary FAVL syntaxes for those
  types, so `value["x"]` and `value[2]` are both well-formed.
* `.name` is the **getter form**. It retrieves a named property of the value
  itself, such as its length or its type. The set of getter names is fixed by
  the language. In particular, `.name` is never a way to get at a record
  property; records are always accessed with the bracket form.
* `.name(arguments)` is the **method form**. It applies a named method to the
  value, with zero or more arguments, each written in the ordinary value
  syntax (any value, not just a string or integer; the method decides what it
  accepts). The set of method names is fixed by the language, and is distinct
  from the set of getter names: `.hashUsing` without parentheses is an unknown
  getter, and `.length()` is an unknown method. A trailing comma in the
  argument list is a syntax error.
* Whitespace is allowed between any two tokens of an expression, so `value [1]`
  and `value[ 1 ]` mean the same as `value[1]`. As with values, a quoted string
  or a number is a single token and cannot contain whitespace.

Examples, from `fvi`:

```
$ fvi 'value[2]' <<<'["a", "b", "c", "d"]'
"c"

$ fvi 'value["x"]' <<<'{ x: 10.2, y: 56.7 }'
10.2

$ fvi 'value[1]["x"][2]' <<<'[null, { x: [0, 10, 20] }]'
20

$ fvi 'value.payload["filled"]' <<<'(: Donut@2: { filled: false, coated: true } :)'
false
```

## Semantics

* Steps are applied left to right. `value[1]["x"][2]` gets element 1 of the
  base, then property `"x"` of that, then element 2 of that.
* The result of every step is itself an ordinary `FabricValue`: `.length`
  yields an integer, `.type` yields a string, `[index]` on a byte array yields
  an integer, and so on. So the result of any step can be the subject of a
  further step: `value.tag.type` on an instance yields `"string"`, and
  `value.bytes.length` on a hash yields the payload length in bytes.
* Which accessors a value supports depends only on its type. For example,
  `.length` applies to every array, string, and byte array, and to nothing
  else, and `.displayWidth` applies only to strings.
* A method step applies the method to the current value with its arguments
  and yields a `FabricValue`, which the next step applies to, like any other
  step. The methods the language defines, and what each accepts, are listed
  in the [datatypes overview](./datatypes/README.md#methods).
* One getter, `.hash`, depends on something besides the value: the default
  hash algorithm, which whatever evaluates the expression supplies. See the
  [hashing](./hashing.md) page.

## Errors

Accessors are strict. There is no "missing" result, and no silent fallback to
`undefined` or `null`. The system reports an error due to:

* An attempt to access a key or index that doesn't exist on a value (including
  if the value has no keys or indices). Negative indices and array holes count
  as nonexistent, and so does a key of the wrong type: record keys are always
  strings, so `value[1]` on a record is an error, and indices are always
  integers, so `value["1"]` on an array is an error.
* An attempt to use a `.getter` form on a value which does not support that
  form.
* A method call whose name is not a method, whose argument count is wrong, or
  whose arguments are not what the method accepts.

An error in any step is an error for the whole expression; no later step is
evaluated.
