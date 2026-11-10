Types: `regExp`
===============

## Overview and semantics

A `regExp` is a regular expression: a pattern, a set of flags, and the name of
the regular-expression dialect ("flavor") the pattern is written in. It
corresponds to `FabricRegExp` in the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project's data model.

The data model stores all three as strings and attaches no meaning to them.
In particular it does not validate the pattern, even for a flavor it could in
principle check; whether a pattern is well-formed is a question for whatever
consumes the value. `"es2025"` denotes ECMAScript 2025 syntax and semantics,
and is the usual flavor.

## FVAL1 syntax

A `regExp` has no direct syntax of its own. It is written in the
[primitive form](README.md#primitives-and-the-primitive-form), with a record
payload:

```
regExp        ::= "##" "regExp" (regExpPayload | "(" regExpPayload ")")
regExpPayload ::= "{" "source" ":" string ","
                      "flags" ":" string ","
                      "flavor" ":" string "}"              (in any order)
```

* `source` is the pattern, as a [`string`](string.md). Backslashes in the
  pattern must be escaped as in any string, so the pattern `\d+` is written
  `"\\d+"`.
* `flags` is the flag string, such as `"gi"`, possibly empty.
* `flavor` names the dialect, such as `"es2025"`; FVAL1 attaches no meaning
  to any particular name.
* The properties may be written in any order, but all three are required, and
  no other properties are allowed. A missing or extra property, or a property
  of the wrong type, is a syntax error.

Examples:

```
##regExp { source: "a+b", flags: "i", flavor: "es2025" }
##regExp { source: "^\\d{3}-\\d{4}$", flags: "", flavor: "es2025" }
##regExp { flavor: "pcre2", source: "(?<year>\\d{4})", flags: "x" }
```

## Canonical output syntax

Always the primitive form, laid out as an instance with a record payload,
with the three properties sorted by key: no spaces in compact form, and the
properties one level in, one per line, in simple indented form.

```
$ fvi <<<'##regExp { source: "a+b", flags: "i", flavor: "es2025" }'
##regExp {
  flags: "i",
  flavor: "es2025",
  source: "a+b"
}

$ fvi --write-format=compact <<<'##regExp { source: "a+b", flags: "i", flavor: "es2025" }'
##regExp{flags:"i",flavor:"es2025",source:"a+b"}
```

## Flan syntax

Flan reads the payload as it reads every
[primitive form](../flan/README.md#expressions)'s, which makes the form a
construction when it has parts:

* The record payload written directly is a literal with value positions of
  its own, so each property's value may be a part:
  `##regExp { source: (value), flags: "", flavor: "es2025" }`.
* The parentheses of the payload hold an expression, whose result is the
  whole record: `##regExp(value["re"])`.

A construction is checked against the type when it is evaluated, with the
rules of the FVAL1 syntax above, and a payload the type does not take is a
runtime error with the same text as the syntax error.

```
$ fvi '##regExp { source: (value), flags: "", flavor: "es2025" }' <<<'"a+b"'
##regExp {
  flags: "",
  flavor: "es2025",
  source: "a+b"
}

$ fvi '##regExp { source: (value), flags: "", flavor: "es2025" }' <<<'1'
fvi: stdin: Bad payload for `regExp`: `source` must be a value of type `string`; got `integer`.
```

## Accessors

Besides the [universal accessors](README.md#universal-accessors), under which
its `.type` is `@regExp`, a `regExp` has:

* `.source` -- Gets the pattern, as a string.
* `.flags` -- Gets the flag string.
* `.flavor` -- Gets the dialect name, as a string.

```
$ fvi 'value.source' <<<'##regExp { source: "a+b", flags: "i", flavor: "es2025" }'
"a+b"

$ fvi 'value.flavor' <<<'##regExp { source: "a+b", flags: "i", flavor: "es2025" }'
"es2025"
```

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md` section 1.4.5:
  `FabricRegExp`.
* ECMA-262 (ECMAScript 2025), the RegExp objects chapter: the `es2025` flavor.
