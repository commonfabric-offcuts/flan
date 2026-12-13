Flan AST types: `Import`
========================

```json5
#core.flan.ast.Import@1 {
  source :: String, namespace? :: Symbol,
  bindings? :: [...{ key :: Symbol, name :: Symbol }]
}
```

`core.flan.ast.Import@1`: an [import](../imports.md#imports), which binds
each of its names, as a `const` would, to the value its source binds the
name's key to. Which sources there are, and what each binds, is up to the
context which prepares the program for evaluation (see
[import sources](../../runtime/imports.md)); an `Import` of a source or a key
which is not there is an error when the program is prepared, before anything
is evaluated. It stands only in a [`Program`](./program.md)'s `imports`.

* `source`: the source, <code><i>scheme</i>:<i>path</i></code>: the
  scheme, an identifier; a `:`; and the path, an identifier or nothing.
* `namespace`: the namespace's name, for a namespace import
  (<code>import <i>namespace</i> from <i>source</i></code>). Not present for an
  import of names.
* `bindings`: each with `key`, the name of the source's binding, and `name`, the
  name it is bound to, which may be any name. No two have the same `name`. There
  is at least one, except in a namespace import, which has the field only if it
  has some.

A namespace import's bindings are its references': for each name of the
source a program refers to as <code><i>namespace</i>.<i>name</i></code>, one
binding, of the name, under the name <code><i>namespace</i>.<i>name</i></code>,
which is what each such reference parses to (a [`VarRef`](./var-ref.md) of that
name), however many references there are to it. Nothing binds the namespace's
name itself, which is no value: a `Program` whose body refers to it is an error
(see [ASTs from data](./from-data.md)). An import of a name the source does not
have is an error when the program is prepared, located, for a namespace
import's binding, at the first reference to it.
