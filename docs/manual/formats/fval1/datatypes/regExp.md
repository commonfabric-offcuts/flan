Types: `regExp`
===============

A `regExp` is a regular expression: a pattern, a set of flags, and the name of
the regular-expression dialect ("flavor") the pattern is written in. It
corresponds to `FabricRegExp` in the Fabric data model.

FVAL1 stores all three as strings and attaches no meaning to them. In
particular it does not validate the pattern, even for a flavor it could in
principle check; whether a pattern is well-formed is a question for whatever
consumes the value.

## Syntax

A `regExp` has no direct syntax of its own. It is written in the
[primitive form](README.md#primitives-and-the-primitive-form), with a record
payload:

```
regExp ::= "[:" "/regExp" ":" regExpPayload ":]"
regExpPayload ::= "{" "source" ":" string ","
                      "flags" ":" string ","
                      "flavor" ":" string "}"              (in any order)
```

* `source` is the pattern, as a [`string`](string.md). Backslashes in the
  pattern must be escaped as in any string, so the pattern `\d+` is written
  `"\\d+"`.
* `flags` is the flag string, such as `"gi"`, possibly empty.
* `flavor` names the dialect. `"es2025"` denotes ECMAScript 2025 syntax and
  semantics, and is the usual choice; FVAL1 attaches no meaning to any
  particular name.
* The properties may be written in any order, but all three are required, and
  no other properties are allowed. A missing or extra property, or a property
  of the wrong type, is a syntax error.

Examples:

```
[: /regExp: { source: "a+b", flags: "i", flavor: "es2025" } :]
[: /regExp: { source: "^\\d{3}-\\d{4}$", flags: "", flavor: "es2025" } :]
[: /regExp: { flavor: "pcre2", source: "(?<year>\\d{4})", flags: "x" } :]
```

### Output forms

Always the primitive form, with the three properties sorted by key. In
compact form: `[:/regExp:{flags:"i",flavor:"es2025",source:"a+b"}:]`. In simple
indented form:

```
$ fvi <<<'[: /regExp: { source: "a+b", flags: "i", flavor: "es2025" } :]'
[:
  /regExp: {
    flags: "i",
    flavor: "es2025",
    source: "a+b"
  }
:]
```

## Accessors

These accessors belong to the [`fvi` language](../../../fvi-lang), not to
FVAL1.

* `.type` -- `"regExp"`.
* `.hash` -- The value's hash under the default algorithm; see
  [hashing](../../../hashing.md).
* `.source` -- Gets the pattern, as a string.
* `.flags` -- Gets the flag string.
* `.flavor` -- Gets the dialect name, as a string.

```
$ fvi 'value.source' <<<'[: /regExp: { source: "a+b", flags: "i", flavor: "es2025" } :]'
"a+b"

$ fvi 'value.flavor' <<<'[: /regExp: { source: "a+b", flags: "i", flavor: "es2025" } :]'
"es2025"
```

## References

* ECMA-262 (ECMAScript 2025), the RegExp objects chapter: the `es2025` flavor.
