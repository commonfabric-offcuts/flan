Flan AST types: `Super`
=======================

```json5
#core.flan.ast.Super@1 {}
```

`core.flan.ast.Super@1`, whose payload has no fields (but `span`): the
target of a call of a superclass's method, `super.<name>` or
`super.<name>(<args>)`: the object (or, in static code, the class) whose
code it is, seen through its class's superclass, so that a `Call` or an
`Apply` on it calls the superclass's method of its `name` with `this`
unchanged. It stands only as the `target` of a `Call` or an `Apply`, in a
class's code (see [`Class`](./class.md)).
