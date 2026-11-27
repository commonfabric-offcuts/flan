Flan AST types
==============

Parsing a Flan program or expression produces an **abstract syntax tree**
(AST): a tree of nodes, each of which says what one piece of the text is, and
holds the nodes of the pieces inside it. Every node is a value of the
[data model](../data-model/README.md): an
[`instance`](../data-model/instance.md) whose tag names the node's type and
whose payload is a `record` of the node's fields, each field's name a key (a
`symbol`, as every record key is). A node does nothing; it is
data, and it is the same data whichever implementation parsed the text. Each
implementation evaluates a program by turning its AST into whatever form of
its own suits evaluation.

An AST is the program's **desugared** form: a minimal set of node types which
says what the program means, not how it was written. Every form which applies
to a value (a getter call, a method call, a bracket form, a call, a prefix or
comparison operator) is the one `Call` node it is defined as, and parentheses
leave no node at all. Two texts which mean the same, such as `a.x` and
`a."get x"()`, parse to the same nodes; what tells them apart is only where
they are, in their [spans](#spans).

Being values, nodes are equal by the data model's rules, can be written in
any format that carries their tags, and read back as the same values.

## Tags

The tag of each type is `core.flan.ast.<name>@1`, in the
[`core.` namespace](../data-model/instance.md#the-core-namespace), which is
the system's. The `@1` is the version of the type's definition on this page.
These are type tags like any other, so [FVAL1](../formats/fval1/README.md) and
[FVJ1](../formats/fvj1.md) carry them; nothing reads a node specially because
of its tag, apart from the evaluation of a parsed program.

## Spans

Every node may have a field `span`, which says where in its source the text of
the node is. It is a `record` of up to three fields, each of which may be left
out:

* `path`: a `string`, the source's path as it was used when the source was
  read, or, for a program with no file, the name that its syntax errors give
  it (for `fvi`, `program`).
* `start`: an `int`, the node's first character, counted in code points from
  the start of the source, starting at `0`.
* `length`: an `int`, the number of code points the node's text takes.

A span with `start` and `length` locates the node's text exactly; one with
`start` alone, its first character; and one with `path` alone, just its
source. A span with `length` but no `start` says nothing useful and is best not
written, though nothing rejects it.

A node whose span has no `path`, or which has no span, takes its path from
the nearest node enclosing it whose span has one: the path is **inherited**.
So a tree from one source needs the path at its root alone, which is how a
parse gives it. A node's span may also give a `path` which another one
encloses, the same or not; nothing requires that a path be written only where
it differs from the inherited one. Inheritance stops at a [literal](#literal):
an AST held as a literal's value is data, not part of the tree around it, and
its spans are its own.

The text a span covers is the node's own, from its first token through its
last, with no whitespace before or after it. A `Call` covers all of its text:
its target and what is applied to it (`a.b[1]`, not just `[1]`), and for an
operator, the operator and its operands (all of `a == b`, and all of `!a`).
An `Intrinsics` node, which has no text of its own, has no span. An
expression in parentheses is its inner expression's node, whose span is the inner text,
without the parentheses; a `Call` applied to it starts at its `(`. A
[spread](#spread) starts at its `...`, and a [declaration](#vardef) at the
word `const`. Inside a record construction, a literal, a nested construction,
and a `void` entry each cover their own text likewise. The `Call` an instance
literal is covers the whole instance, and so does the outermost `Call` an
array literal is; each node the array desugars to covers the stretch of the
array's text it stands for (see [below](#arrays)).

A span is optional, and so is each of its fields. Parsing gives every node a
span with `start` and `length` (but for a node with no text of its own: an
`Intrinsics` node, and the call of `array` with no arguments that an array
beginning with a spread starts from), and gives the root the source's path,
if it has one. Two ASTs that differ only in their spans, or only in
where their paths are written, are different values; to compare the trees
alone, compare them with every span taken out.

No node holds its source text. A span stands in for it: a
[runtime error](./errors.md#runtime-errors) carries the span of the
innermost node with one that was being evaluated when it arose, with the path
it inherits, and whoever has the source finds the text there.

## Types

Each type's payload has exactly the fields listed, and `span` if the node has
one. A field's value is of the type given; where it is a node, it is one of
the types named. An **expression** is a `Literal`, a `VarRef`, a
`Construction`, a `Call`, an `Apply`, a `VoidWrangler`, or an `Intrinsics`:
a node which evaluates to a value (or, for some, to no value).

### Program

`core.flan.ast.Program@1`: a [statement list](./README.md#statement-lists).

* `statements`: an `array` of expressions and `VarDef` nodes, in order, at
  least one; no two `VarDef`s of one name.

### VarDef

`core.flan.ast.VarDef@1`: a
[`const` declaration](./README.md#const-declarations).

* `name`: a `symbol`, the name declared, which may be any string.
* `expression`: an expression, whose value the name is bound to.

### Call

`core.flan.ast.Call@1`: a call of a method of a value.

* `target`: an expression, whose value's method is called.
* `name`: a `symbol`, the method's name.
* `args`: an `array` of the arguments, in order, each an expression.

A call or method call with an argument spread among its arguments is an
[`Apply`](#apply) instead.

Each [form](./README.md#getter-calls-method-calls-bracket-forms-and-calls)
which applies to a value is a `Call`, with the name it is defined as calling:

| Form            | `name`             | `args`              |
|:----------------|:-------------------|:--------------------|
| `t.x`           | `@"get x"`         | none                |
| `t[k]`          | `@"op []"`         | `k`                 |
| `t(a, b)`       | `@"op ()"`         | `a`, `b`            |
| `t.m(a, b)`     | `@m`               | `a`, `b`            |
| `!t`, `~t`      | `@"op !"`, `@"op ~"` | none              |
| `+t`, `-t`      | `@"op +"`, `@"op -"` | none              |

A [comparison operator](./README.md#comparison-operators), `a == b` for
instance, is the call of the [intrinsics object](#the-intrinsics-object)'s
method for the operator: a `Call` whose `target` is an `Intrinsics` node,
whose `name` is `@"infix "` and then the operator (`@"infix =="`), and whose
`args` are the two operands. An instance literal with an expression in it,
`#Tag@1(e)` or `#(t) [e]`, is likewise the call of the intrinsics object's
method `instance`: a `Call` whose `target` is an `Intrinsics` node, whose
`name` is `@instance`, and whose `args` are the tag and the payload. An array
literal with an expression in it is calls too, as [below](#arrays). A
chain of forms nests: in
`t.a[1]`, the `Call` of `@"op []"` has as its `target` the `Call` of
`@"get a"`.

### Apply

`core.flan.ast.Apply@1`: a call of a method of a value, with its arguments
given as one array.

* `target`: an expression, whose value's method is called.
* `name`: a `symbol`, the method's name.
* `args`: an expression, whose value is the arguments: an `array` with no
  holes, whose elements are the arguments, in order.

A method call or a call with an
[argument spread](./README.md#expressions) among its arguments is an
`Apply`, with the `name` its form is defined as calling (as for a
[`Call`](#call)). Its `args` is the spread's operand if the arguments are
just one spread, and otherwise the node an
[array literal](#arrays) of the same items is, with the argument list's span,
from its `(` through its `)`:

| Form                | `name`      | `args`                                   |
|:--------------------|:------------|:-----------------------------------------|
| `f(...xs)`          | `@"op ()"`  | `xs`                                     |
| `t.m(...xs)`        | `@m`        | `xs`                                     |
| `t.m(a, ...xs, 2)`  | `@m`        | `intrinsics.array(a).concat(xs, [2])`    |
| `t.m(1, ...xs, b)`  | `@m`        | `[1].concat(xs).append(b)`               |

The target is evaluated, then `args`, then the method is looked up and its
argument count checked against the array's length, as for a `Call`. An
`args` whose value is not an `array`, or has a hole, is a runtime error,
located at `args`, as is an error about one of the arguments which the
method reports. For a function, `Apply` with `name` `@"op ()"` is what the
function's method [`apply`](../runtime/function.md) does: `f(...xs)` and
`f.apply(xs)` call `f` alike.

### Intrinsics

`core.flan.ast.Intrinsics@1`, whose payload is `null` (so it has no span):
the [intrinsics object](../runtime/intrinsics.md), the target of the calls
the comparison operators and computed instance and array literals parse to.
See
[below](#the-intrinsics-object).

### VarRef

`core.flan.ast.VarRef@1`: a variable reference, written as a name or as
`#ident("<name>")`.

* `name`: a `symbol`, the name referred to, which may be any string.

### Literal

`core.flan.ast.Literal@1`: a value written as itself.

* `value`: the value, of any type of the data model. It is held as it is:
  nothing reads it as a node, even if it is an instance whose tag is one of
  these.

Every value that stands in an AST as itself is in a `Literal`. So anywhere
else, a `symbol` or an `array` in a field is never a value of the program, but
plain data: one of the field values described for the node's type, such as a
`Construction`'s entries and literal keys.

### Construction

`core.flan.ast.Construction@1`: a record literal with an expression, a
spread, or a `void` entry inside it, at any depth, which makes a new record
each time it is evaluated. (An array or instance literal with an expression
in it is not a `Construction` but calls; see
[below](#from-text-to-nodes).)

* `type`: a `symbol`, `@record`.
* `parts`: an `array` of the entries, in order: each a `Spread`, or an
  `array` of two elements, the key and the value. The key is a `symbol` (a
  literal key, which is the symbol of its name) or an expression; the value
  is an expression or a `VoidEntry`.

A computed key's value must be a `symbol` or a `string`.

### Spread

`core.flan.ast.Spread@1`: a [spread](./README.md#expressions), `...` and an
expression.

* `expression`: an expression.

A spread is an entry of a record construction, and stands for the
properties of a `record`. (A spread in an array literal or among a call's
arguments is no node: the array it spreads is an argument of a `concat`
call, as [below](#arrays), or the arguments of an [`Apply`](#apply).)

### VoidWrangler

`core.flan.ast.VoidWrangler@1`: a
[`void` wrangler](./README.md#the-void-wrangler), two or more expressions
with `??` between each and the next.

* `operands`: an `array` of expressions, in order, at least two.

### VoidEntry

`core.flan.ast.VoidEntry@1`: the `void` of a record entry,
`{ <key>: void }`. Its payload has no fields but `span`, if it has one.

## From text to nodes

Each form of the [grammar](./README.md#grammar) parses to nodes as follows:

* A statement list is a `Program`, each statement in it an expression or a
  `VarDef`. An expression parsed by itself, not as a statement, is that
  expression's node.
* A variable reference is a `VarRef`.
* A literal with no expression, spread, `void` entry, or run of holes counted
  by an expression anywhere in it is a `Literal` holding its value, even if it
  is a compound literal. A record literal with any of them is a
  `Construction`; an instance literal with any of them is a `Call` of the
  intrinsics object's method `instance`, as [above](#call); and an array
  literal with any of them is the calls it desugars to, as below.
* An expression in parentheses is that expression's node: parentheses are
  syntax only.
* Each getter call, method call, bracket form, and call, and each prefix and
  comparison operator, is a `Call`, as [above](#call), except that a method
  call or a call with an argument written with `...` is an `Apply`, as
  [above](#apply).
* `a ?? b ?? c` is a `VoidWrangler` of the operands.

### Arrays

An array literal with an expression, a spread, or a run of holes counted by
an expression in it is a chain of method calls: of the intrinsics object's
methods `array` and `emptyArray`, and of arrays' methods
[`append` and `concat`](../data-model/array.md#methods). Its items fall into
pieces, each standing for a stretch of the literal's text:

| Stretch                                              | Piece                                      |
|:-----------------------------------------------------|:-------------------------------------------|
| literal elements and runs of holes counted by a number | a `Literal` of the array they make       |
| other elements, `e1, e2`                             | the elements                               |
| a spread, `...e`                                     | `e`                                        |
| a run of holes counted by an expression, `void * e`  | `intrinsics.emptyArray(e)`                 |

Each stretch is as long as it can be. The chain starts with the first piece
as an array: a `Literal` or a call of `emptyArray` as it is, elements as a
call of `array` with them, and a spread as a call of `array` with no
arguments, which the spread then follows. Each later stretch of elements is
then a `Call` of `append` with them, and each later stretch of the other
pieces a `Call` of `concat` with them, on the chain so far, left to right.
One piece which is not a spread is the literal's node itself. The last call
(or the one piece) has the literal's span; each call before it, the span
from its first piece's text through its last's. So
`[1, (x), ...y, void * (n), (z)]` is
`[1].append(x).concat(y, intrinsics.emptyArray(n)).append(z)`, written here
with `intrinsics` for an `Intrinsics` node; `[(x), (y)]` is
`intrinsics.array(x, y)`; `[...y, (x)]` is
`intrinsics.array().concat(y).append(x)`; and `[...y]` is
`intrinsics.array().concat(y)`. The pieces are evaluated left to right,
which is the order of the text, each call being made before the pieces after
it are evaluated. A literal whose elements in parentheses are all literals,
such as `[(1)]`, is a `Literal` itself.

## The intrinsics object

The comparison operators, and the instance and array literals with an
expression in them, parse to calls of the methods of the
[intrinsics object](../runtime/intrinsics.md), whose `target` is an
`Intrinsics` node. That node stands for the intrinsics object itself: it is
evaluated to it without any lookup, so what an environment binds, the name
`intrinsics` included, has no bearing on what those forms do. The methods
the forms call are the AST's **intrinsics**:

* `infix :==:`, `infix :!=:`: the
  [inter-type equality comparisons](../runtime/comparison.md#the-inter-type-equality-comparisons).
* `infix :<:`, `infix :<=:`, `infix :>:`, `infix :>=:`, `infix :<=>:`: the
  [inter-type ordering comparisons](../runtime/comparison.md#the-inter-type-ordering-comparisons).
* `infix ==`, `infix !=`, `infix <`, `infix <=`, `infix >`, `infix >=`,
  `infix <=>`: the
  [intra-type comparisons](../runtime/comparison.md#the-intra-type-comparisons).
* `instance`: the
  [method `instance`](../data-model/instance.md#the-method-instance).
* `array`, `emptyArray`: the methods `array` and `emptyArray` of the
  [intrinsics object](../runtime/intrinsics.md).

An array literal also calls arrays' own methods `append` and `concat`,
which are methods of the array they are called on, not intrinsics.

The other operators and the access forms parse to calls of the methods of
the values they apply to (`op !`, `op []`, `op ()`, `get <name>`, and so
on), which the data model's types define.

## Example

The program `const n = it.length; [n, void * (n), n.f(1)]` parses to this AST
(written in FVAL1, with the spans left out); its array is
`intrinsics.array(n).concat(intrinsics.emptyArray(n)).append(n.f(1))`:

```
#core.flan.ast.Program@1 {
  statements: [
    #core.flan.ast.VarDef@1 {
      expression: #core.flan.ast.Call@1 {
        args: [],
        name: @"get length",
        target: #core.flan.ast.VarRef@1 {
          name: @it
        }
      },
      name: @n
    },
    #core.flan.ast.Call@1 {
      args: [
        #core.flan.ast.Call@1 {
          args: [
            #core.flan.ast.Literal@1 {
              value: 1
            }
          ],
          name: @f,
          target: #core.flan.ast.VarRef@1 {
            name: @n
          }
        }
      ],
      name: @append,
      target: #core.flan.ast.Call@1 {
        args: [
          #core.flan.ast.Call@1 {
            args: [
              #core.flan.ast.VarRef@1 {
                name: @n
              }
            ],
            name: @emptyArray,
            target: #core.flan.ast.Intrinsics@1(null)
          }
        ],
        name: @concat,
        target: #core.flan.ast.Call@1 {
          args: [
            #core.flan.ast.VarRef@1 {
              name: @n
            }
          ],
          name: @array,
          target: #core.flan.ast.Intrinsics@1(null)
        }
      }
    }
  ]
}
```
