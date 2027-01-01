Flan AST types: `ImportAst`
===========================

```ts
type ImportAst = #core.flan.ast.Import@1 {
  source :: String, namespace :: ?Symbol,
  bindings :: ?[...{ key :: Symbol, name :: Symbol }]
}
```

`core.flan.ast.Import@1`: an [import](../imports.md#imports), which binds each
of its names, as a `const` would, to the value its source binds the name's key
to. Which sources there are, and what each binds, is up to the context which
prepares the program for evaluation (see [import
sources](../imports.md)); an `Import` of a source or a key
which is not there is an error when the program is prepared, before anything is
evaluated.

* `source`: the source, <code><i>scheme</i>:<i>path</i></code>: the
  scheme, an identifier; a `:`; and the path, which is identifiers joined by
  `.`, or nothing, as [imports](../imports.md#imports) states.
* `namespace`: the namespace's name, for a namespace import
  (<code>import <i>namespace</i> from <i>source</i></code>). Not present for an
  import of names.
* `bindings`: each with `key`, the name of the source's binding, and `name`, the
  name it is bound to, which may be any name. No two have the same `name`. There
  is at least one, except in a namespace import, which has the field only if it
  has some.

A namespace import has one binding for each name of the source which the program
refers to as <code><i>namespace</i>.<i>name</i></code>, however many references
there are to it. The binding's `key` is that name, and its `name` is
<code><i>namespace</i>.<i>name</i></code>, or if that is taken, the first of
<code><i>namespace</i>.<i>name</i> 2</code>,
<code><i>namespace</i>.<i>name</i> 3</code>, and so on, which is not. These
names are taken: that of another such binding, whose first reference is before
this one's; one which the text has in an `#ident(...)`, wherever that is;
<code>break <i>name</i></code> and <code>arg <i>name</i></code> for each such
one, since a [desugaring](../desugaring.md) may make those of it; and one which
is declared around the program, as by a prelude. Each of the references parses to
a [`VarRef`](./VarRefAst.md) of the binding's `name`. Nothing binds the
namespace's name itself, which is not a value: a `Program` whose body refers to
it is an error (see [ASTs from data](./from-data.md)). An import of a name the
source does not have is an error when the program is prepared, located, for a
namespace import's binding, at the first reference to it.
