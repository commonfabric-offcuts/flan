Shallower ASTs for blocks
=========================

A way for the [AST](../flan/ast/README.md) of a block with many definitions
among its statements not to be nested deeper with each of them.

A [`Block`](../flan/ast/BlockAst.md) has its definitions before its statements.
So where a definition follows a statement in the text, a new `Block` begins
there, which holds the rest, and is the result of the one before it (see [from
text](../flan/ast/from-text.md)). In this program there are three, each inside
the last, though nothing in its text is nested:

```scala
f(a)
const b = 1
g(b)
const c = 2
h(c)
```

Each costs 3 levels of nesting, and a value is written, read, and compared to at
most [512](../limits.md#nesting-depth). So with about 160 of them in one block,
a program's AST can't be written in any format, or be given to a tool as data.
The program itself runs, unless it has several times as many and the
implementation runs out of stack (see [depth on this
engine](../limits.md#depth-on-this-engine)).

What would show that it is worth doing is a real program which reaches the
limit. When this was looked into, the most in any of this project's Flan files
was 8. Generated code is the likeliest to change that.

Decided so far:

* Not to do it until a real program needs it.
* Not with one flat list of statements and definitions in a block, each in its
  place. In a `Block`, the definitions come first, and all that follows them is
  in their scope. That makes an implementation much more straightforward: the
  shape of the AST shows what is bound where, and evaluating a block has no
  cases for a name which isn't bound yet.

Open: a form which is neither nested nor such a list.

[Flat ASTs for long chains](./flat-chains.md) is about the same limit, which
long expressions reach.
