Nested update
=============

Changing a value deep inside another. Every value is immutable, so an
update makes new values all the way down to the change. One level is
direct, with a [computed value](../flan/expressions.md), `{ ...r, k: v }` or
`[...a, (i): v]`, or with a method, `r.with(@k, v)` or `a.with(i, v)`. More
than one level is rebuilt by hand, each level spreading the one it replaces:

```scala
{...x, a: {...x[a], b: {...x[a][b], c: v}}}
```

That is expressible, but verbose and easy to get wrong, where a language
such as `jq` writes a path assignment.

Open: whether Flan should have a form for it (a path assignment, a method
taking a path, or something else), and how it would treat a missing
intermediate level (an error, or making one).
