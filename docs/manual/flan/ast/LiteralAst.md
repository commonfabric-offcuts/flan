Flan AST types: `LiteralAst`
============================

```ts
type LiteralAst = #core.flan.ast.Literal@1 { value :: Any }
```

`core.flan.ast.Literal@1`: a value written as itself.

* `value`: the value, of any type of the data model. It is held as it is:
  nothing reads it as a node, even if it is a pickle whose tag is one of
  these.

Every value that stands in an AST as itself is in a `Literal`. So anywhere
else, a `symbol` or an `array` in a field is never a value of the program, but
plain data: one of the field values described for the node's type, such as a
`Message`'s `name` or its `args`.
