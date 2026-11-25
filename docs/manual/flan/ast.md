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
last, with no whitespace before or after it. For a [part](#part) written in
parentheses, it starts at the `(`; for a [spread](#spread), at the `...`; and
for a [declaration](#vardef), at the word `const`. Inside a construction, a
literal, a nested construction, an instance's tag and payload, and a `void`
entry each cover their own text likewise. The nodes an operator parses to
(see [below](#from-text-to-nodes)) have spans in the operator's text: for a
comparison operator's access, the operator and its right operand, and for the
variable naming its function, the operator; for a prefix operator's access
and the expression it is in, the operator and its operand.

A span is optional, and so is each of its fields. Parsing gives every node a
span with `start` and `length`, and gives the root the source's path, if it
has one. Two ASTs that differ only in their spans, or only in where their
paths are written, are different values; to compare the trees alone, compare
them with every span taken out.

No node holds its source text. A span stands in for it: a
[runtime error](./errors.md#runtime-errors) carries the span of the
innermost node with one that was being evaluated when it arose, with the path
it inherits, and whoever has the source finds the text there.

## Types

Each type's payload has exactly the fields listed, and `span` if the node has
one. A field's value is of the type given; where it is a node, it is one of
the types named. The few fields that hold something other than a node or a
plain `string` or `symbol` are noted where they occur.

### Program

`core.flan.ast.Program@1`: a [statement list](./README.md#statement-lists).

* `statements`: an `array` of `Expression` and `VarDef` nodes, in order,
  at least one; no two `VarDef`s of one name.

### VarDef

`core.flan.ast.VarDef@1`: a
[`const` declaration](./README.md#const-declarations).

* `name`: a `symbol`, the name declared, which may be any string.
* `expression`: an `Expression`, the expression whose value the name is bound
  to.

### Expression

`core.flan.ast.Expression@1`: an [expression](./README.md#expressions) with no
binary operator of its own, or the operand of a prefix operator.

* `primary`: what the expression starts with: a `VarRef`, a `Literal`, a
  `Construction`, an `Expression` (one in parentheses, or a prefix operator
  and its operand), or a `VoidWrangler`.
* `accesses`: an `array` of `Access` nodes, in order: what is applied to the
  value of `primary`, one after another. It is empty if `primary` is a
  `VoidWrangler`.

### Access

`core.flan.ast.Access@1`: a
[getter call, method call, bracket form, or call](./README.md#getter-calls-method-calls-bracket-forms-and-calls).

* `form`: a `symbol`: `@getter`, `@method`, `@bracket`, or `@call`.
* `name`: a `symbol`, the name of the getter or the method. Present for
  `@getter` and `@method` only.
* `args`: an `array` of arguments, each a `Literal`, a `Construction`, a
  `Part`, or a `Spread`. Present for `@method`, `@bracket`, and `@call` only.
  For `@bracket`, it has exactly one element, the key, which is not a
  `Spread`.

### VarRef

`core.flan.ast.VarRef@1`: a variable reference.

* `name`: a `symbol`, the name referred to, which may be any string.

### Literal

`core.flan.ast.Literal@1`: a value written as itself.

* `value`: the value, of any type of the data model. It is held as it is:
  nothing reads it as a node, even if it is an instance whose tag is one of
  these.

Every value that stands in an AST as itself is in a `Literal`. So anywhere
else, an `int`, `symbol`, `string`, or `array` in a field is never a value
of the program, but plain data: one of the field values described for the
node's type, such as a `Construction`'s runs of holes and literal record
keys.

### Construction

`core.flan.ast.Construction@1`: a compound literal (an `array`, a `record`, or
an `instance`) with an expression, a spread, or a `void` entry inside it, at
any depth, which makes a new value each time it is evaluated.

* `type`: a `symbol`: `@array`, `@record`, or `@instance`.
* `parts`: an `array` of what the literal holds, in order:
  * For `@array`, the elements: each a `Literal`, a `Construction`, a `Part`
    (at position `@element`, or `@holeCount` for a `void * (<expression>)`),
    or a `Spread` (at position `@array`); or an `int`, at least `1`, for a run
    of that many holes.
  * For `@record`, the entries: each a `Spread` (at position `@record`), or an
    `array` of two elements, the key and the value. The key is a `symbol`
    (a literal key, which is the symbol of its name), or a `Part` (at
    position `@recordKey`); the value is a `Literal`, a
    `Construction`, a `Part` (at position `@recordValue`), or a `VoidEntry`.
  * For `@instance`, exactly two elements, the tag and the payload. The tag is
    a `Literal` whose value is a `symbol`, or a `Part` (at position
    `@instanceTag`); the payload is a `Literal`, a `Construction`, or a `Part`
    (at position `@instancePayload`).

### Part

`core.flan.ast.Part@1`: an expression at a position of a construction, or an
argument which is not a literal by itself.

* `position`: a `symbol`, where the part is: `@element`, `@holeCount`,
  `@recordKey`, `@recordValue`, `@instanceTag`, or `@instancePayload` in a
  construction; `@methodArgument`, `@callArgument`, or `@bracketKey` as an
  argument.
* `expression`: an `Expression`.

### Spread

`core.flan.ast.Spread@1`: a [spread](./README.md#expressions), `...` and an
expression.

* `position`: a `symbol`: `@array` or `@record` in a construction of that
  type, or `@argument` among a method call's or a call's arguments.
* `expression`: an `Expression`.

### VoidWrangler

`core.flan.ast.VoidWrangler@1`: a
[`void` wrangler](./README.md#the-void-wrangler), two or more expressions
with `??` between each and the next.

* `operands`: an `array` of `Expression` nodes, in order, at least two.

### VoidEntry

`core.flan.ast.VoidEntry@1`: the `void` of a record entry,
`{ <key>: void }`. Its payload has no fields but `span`, if it has one.

## From text to nodes

Each form of the [grammar](./README.md#grammar) parses to nodes as follows:

* A statement list is a `Program`, each statement in it an `Expression` or a
  `VarDef`. An expression parsed by itself, not as a statement, is an
  `Expression`.
* An expression is an `Expression`. With a binary operator in it, its
  `primary` is what the operators make (below), and its `accesses` are empty
  for a `??`.
* A variable reference, written as a name or as `#ident("<name>")`, is a
  `VarRef`.
* A literal with no expression, spread, or `void` entry anywhere in it is a
  `Literal` holding its value, even if it is a compound literal. One with any
  of them is a `Construction`.
* An expression in parentheses, with nothing applied to it, is that
  expression's own `Expression`.
* Each getter call, method call, bracket form, and call is an `Access`. An
  argument which is a literal by itself, with nothing applied to it, is its
  `Literal` or `Construction`; any other argument is a `Part` at the
  argument's position, or, written with `...`, a `Spread` at `@argument`.
* `a ?? b ?? c` is a `VoidWrangler` of the operands' `Expression`s, as the
  `primary` of an `Expression` with no accesses.
* A [comparison operator](./README.md#comparison-operators), `a == b` for
  instance, is the `VarRef` naming its function (`op ==`), as the
  `primary`, and one `Access` of form `@call`, whose two arguments are the
  operands, each as an argument written by itself would be (at position
  `@callArgument`).
* A [prefix operator](./README.md#prefix-operators) and its operand, `!a` for
  instance, is an `Expression` whose `primary` is the operand (its `primary`,
  if nothing is applied to it, or else its `Expression`) and whose one
  `Access` is the method call of form `@method`, named `op !`, with no
  arguments.

## Example

The program `const n = it.length; [n, (n)]` parses to this AST (written in
FVAL1, with the spans left out):

```
#core.flan.ast.Program@1 {
  statements: [
    #core.flan.ast.VarDef@1 {
      expression: #core.flan.ast.Expression@1 {
        accesses: [
          #core.flan.ast.Access@1 { form: @getter, name: @length }
        ],
        primary: #core.flan.ast.VarRef@1 { name: @it }
      },
      name: @n
    },
    #core.flan.ast.Expression@1 {
      accesses: [],
      primary: #core.flan.ast.Construction@1 {
        parts: [
          #core.flan.ast.Part@1 {
            expression: #core.flan.ast.Expression@1 {
              accesses: [],
              primary: #core.flan.ast.VarRef@1 { name: @n }
            },
            position: @element
          },
          #core.flan.ast.Part@1 {
            expression: #core.flan.ast.Expression@1 {
              accesses: [],
              primary: #core.flan.ast.VarRef@1 { name: @n }
            },
            position: @element
          }
        ],
        type: @array
      }
    }
  ]
}
```

The element `n`, written without parentheses, is a part as much as `(n)` is:
only a literal value stands in a construction as itself.
