Flat ASTs for long chains
=========================

A way for the [AST](../flan/ast/README.md) of a long, flat expression to be flat
too, so that a sum of many terms, or a long run of method calls, has an AST
which can be written and read.

An AST is a value, and a value is written, read, and compared to at most [512
levels of nesting](../limits.md#nesting-depth). A
[`Call`](../flan/ast/CallAst.md) holds what it is made on, so in `a.b.c`, the
call for `.c` holds the one for `.b`, and in `a + b + c`, the second `+` holds
the first. Nothing is nested in the text, but the AST is deeper with each call:

```console
$ flan --debug-ast --eval "$(printf '1 + %.0s' {1..102})1"
Cannot write the value: nesting too deep: more than 512 levels.
```

The program itself runs. What cannot be done is to write its AST in any format,
to give the program as such text, or to compare two such ASTs.

| Text                                         | Levels a link | The most that fits |
|:---------------------------------------------|:--------------|:-------------------|
| `a + b + c`, and any other binary operators  | 5             | 102 operands       |
| `a.b().c()`, `a.b.c`, `a[1][2]`, `f(1)(2)`   | 2             | about 250 calls    |

An operator costs more because its first operand is an argument, inside a
`Call`, a `Message`, and an array, where a method's target is inside a `Call`
alone. Long literals and argument lists are seldom a problem: nearly all of
their items are the arguments of one call.

What would show that it is worth doing is a real program which reaches one of
these limits. When this was looked into, over about 650 of this project's Flan
files, the longest run of calls was 6, and nine out of ten were a single call.
Generated code is the likeliest to change that. A second reason would be an
implementation whose own passes over an AST go one call deeper for each link,
and so run out of stack on a long one: with a flat AST, a plain loop goes along
it.

## A sketch

One new node, a `Chain`, holds what the chain starts from and then its calls in
the order they are made. The calls are ordinary `Call`s. A second new node,
`Previous`, stands in each where the value so far goes. So `a.b + 1 - c` is:

```
Chain { base: VarRef @a, calls: [
  Call { target: Previous, name: @"get b", args: [] },
  Call { target: Intrinsics, name: @"infix +", args: [Previous, Literal 1] },
  Call { target: Intrinsics, name: @"infix -", args: [Previous, VarRef @c] } ] }
```

* **Its meaning is the nested calls**: `base` in place of the first call's
  `Previous`, that call in place of the next one's, and so on. So the order of
  evaluation, what a `void` in the middle does, and where an error is located
  need no rules of their own, but for one: an error located at an argument which
  is a `Previous`, since it produces `void`, is located at the call before it, or
  at `base`.
* **Where the value so far goes.** For a binary operator, which is a call of the
  [intrinsics object](../flan/ast/intrinsics-object.md), it is the first
  argument, and for any other call, the target. So one chain goes through both,
  as in `(a + b).c + d`, and through operators of any precedence.
* **One way to write each program.** A run of two or more such calls would
  always be a `Chain`, and a lone one always a `Call`. Reading an AST would
  reject the nested form, since an AST has [one way to be
  written](../flan/ast/from-data.md), and what is read is equal to what was
  given: accepting the nested form as it is would break the first of these
  rules, and rewriting it would break the second.
* **Spans.** The `Chain`'s own [span](../flan/ast/spans.md) covers all of the
  text, and its last call has none. The nodes inside it then inherit its path.
* **Names.** A record's keys are written in order, so with the names `base` and
  `calls`, the start of a chain is written before its calls.

These would be chains: getter, method, bracket, and slice forms, calls, prefix
operators, and every binary operator but `**`. These would not:

* `a ** b ** c`, which groups from the right. Each operand is evaluated before
  the first call is made, which a list of calls on a value so far cannot
  express.
* `&&`, `||`, conditionals, and `else if`, which are `If`s, and not calls. Each
  link is two levels, so about 250 fit.

This was tried out, and the conformance suite showed no difference in what
programs do.

## Alternatives

* **Two nodes**, one for a run of method calls and one for a run of operators.
  They would nest in each other wherever the kinds alternate, and since
  `a + b - c` has two operators, a run of operators is not one operator and its
  operands.
* **Links with a form of their own**, such as an operator and its right operand.
  They would be smaller, but would state what a call is a second time, and what
  goes through an AST would have to know both.
* **Always a `Chain`**, even for one call, with no `Call` anywhere else. There
  would be one form to look for, but the commonest node would be larger and
  harder to read.
* **A node for a binary operator**, with its two operands directly inside it.
  About 250 operands would fit, and not 102, which moves the limit and does not
  remove it; and operators would no longer be calls.
* **A higher limit.** 512 is also the depth which
  [FVJ1](../formats/fvj1.md#implementation-guarantees) guarantees.

Decided so far: not to do it until a real program needs it.

Open:

* **What it costs everything else.** What goes through an AST looking for calls
  of a method on a variable would have two places to look, a `Call`'s target and
  a `Chain`'s `base`. A program which makes ASTs could not put a call around any
  expression without asking whether it is itself a call.
* **Real nesting gets deeper.** A chain inside an argument of a chain, as in
  `a.b.c(a.b.c(...))`, would be 8 levels and not 5, so 63 of them would fit
  where 101 do now.
* **Whether the other sources of depth matter as much.** Definitions which
  follow statements in a block are another, which this would not change.
