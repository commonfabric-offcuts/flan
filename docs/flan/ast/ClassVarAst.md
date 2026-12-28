Flan AST types: `ClassVarAst`
=============================

```ts
type ClassVarAst = #core.flan.ast.ClassVar@1 {
  name :: Symbol, guard :: ?VarRefAst, opt :: ?true, mutable :: ?true,
  memberClass :: ?true, unused :: ?true, doc :: ?String
}
```

`core.flan.ast.ClassVar@1`: an instance variable or a static variable of a
[`Class`](./ClassAst.md) (among its `instanceVars` or its `staticVars`), a
member class's slot included. Its initializer, if it has one, is not part of it:
it is a `VarSet` of it in the class's `instanceConstructor` or
`staticConstructor` (see `Class`).

* `name`: the variable's name.
* `guard`: the [guard](../classes.md#instance-variables) on a `const` or `let`
  variable, the name after its `::`, a [`VarRef`](./VarRefAst.md). Not allowed
  on a `memberClass` slot.
* `opt`: `true` for one which may hold `void` (`const ?x`, `let ?x`, or with a
  `guard`, `const x :: ?Int`).
* `mutable`: `true` for one declared `let`, which the class's methods, helper
  functions, and member classes may assign. One without it is assigned exactly
  once, by its side's constructor, so it never changes once the object is
  [ready](../initialization.md#readiness), or for a static variable, once the
  class [is](../initialization.md#class-readiness).
* `memberClass`: `true` for a [member class](../classes.md#member-classes)'s
  slot, which is neither `opt` nor `mutable`, and which its side's
  constructor assigns the member class, a `Class`.
* `unused`: `true` for one marked
  [unused](../declarations.md#unused-bindings), whose name nothing reads.
* `doc`: the text of its [doc comment](../doc-comments.md#doc-comments).

Its [span](./spans.md) covers its declaration, `static let ?n = 0` or `const
x`, the same text its initializer's `VarSet` covers, if it has one; a member
class's slot's covers the member class statement. Neither covers the word
`unused` or a doc comment before it.
