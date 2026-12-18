Future Directions
=================

This chapter describes directions under consideration for Flan and the
system around it. None of them is a commitment: each may change shape,
arrive later than others, or not arrive at all. Each section says what the
direction is, why it is of interest, what has been decided so far, and what
is still open. Nothing here describes current behavior; the rest of the
manual is the authority on that.

## Reflection

A program asking a value or a class about itself: which methods a class
defines (something like `.methodNames`), what a class's superclass and
metaclass offer, and the like. Today a program can ask a value for its
`.class`, and a class for its `.name` and `.superclass`, and test
`instanceof`; nothing lists a class's members.

Decided so far:

* Ordinary reflection sees only a class's public surface: its public
  methods, getters, and operators.
* Reflection that sees private parts, such as an object's instance
  variables or a class's constructor, is mediated by a capability, never
  ambient. Debugging support written in system Flan is the expected user:
  granted a capability for it, it can see what ordinary code cannot.
* An operator may want to let unprivileged code cause full introspection
  of values, for example full `debug` rendering of objects, by granting it
  a capability for that. The design should support it.

Open: the names and shapes of the reflective methods, what a capability
for private reflection looks like and where it comes from, and how
reflection interacts with [object
readiness](./flan/initialization.md#readiness).

## A `Metaclass` class

A class at the root of the metaclass tree, of which every metaclass would
be an instance, as in Smalltalk-80. Today every class, built-in or
user-defined, is the one instance of its own metaclass (`metaclass
Point`), the metaclasses' superclasses parallel their classes' up to
`metaclass Any`, whose superclass is `Class`, and a metaclass's own class
is `Class` (see [classes](./runtime/class.md)). A `Metaclass` class would
close that loop, as Smalltalk-80's does.

Decided so far: this is to be pursued only if it turns out to be the best
way to solve some other problem. Nothing calls for it today.

## Codec extensions

Ways for the codecs (FVAL1, FVJ1, and any later formats in the same
family) to give a tag a better interpretation than a pickle when decoding,
and for objects of user-defined classes to have written forms.

Today a value whose tag the system has no better interpretation for is
read as a pickle, an inert value of class `Pickle` holding its tag and
payload, and an object of a user-defined class has no written form in
FVAL1 or FVJ1.

Decided so far:

* A pickle is always a `Pickle`. A better interpretation of a tag comes
  from a codec's decoding step, never from a class consulted at run time
  while a program holds the pickle.
* For any syntactically valid encoded form, decoding and then re-encoding
  gives the same encoded form. The decoded value is a pickle only when no
  better interpretation is defined. The encoder refuses a pickle whose tag
  has a better interpretation, so that no two unequal values share an
  encoded form: FVJ1's writer refuses `#Message@1 {}` and
  `#EpochDay@1(7)`, for instance (see [FVJ1 encoding
  errors](./flan/errors.md#fvj1-encoding-errors)). This may be revisited:
  such a pickle could be written when its payload is a valid state for the
  tag, so that it reads back as that interpretation.

Open: how a codec learns of a better interpretation (registration, and by
whom); whether and how a user-defined class takes part, an object giving
its state as a pickle and decoding making an object of the class from one;
and what authority, if any, such registration needs.

## A bytecode

Compiling Flan programs to a bytecode of Flan's own, and running that,
rather than evaluating prepared ASTs as the JS implementation does today.

The reasons, most important first:

* Performance. Today evaluation walks a tree of objects, one per AST node,
  with a fixed cost on every call besides; a bytecode removes much of that.
* Narrower requirements on new implementations. With one bytecode shared
  by implementations, a new implementation can be bootstrapped from an
  existing one (an existing implementation compiles, the new one need only
  run the bytecode), so fewer parts have to be written anew for each.
* Deeper recursion. [Recursion depth](./limits.md#recursion-depth) is
  guaranteed to 256 calls, set to what the JS platform allows today: each
  Flan call costs a JS stack frame per node between a function's body and
  its recursive call. A bytecode would no longer ride on the host's stack,
  and the guarantee could rise toward 1000.

Decided so far:

* The JS implementation would compile to the bytecode and run it; a Rust
  implementation would run the same bytecode; a WASM implementation would
  compile to WASM directly, not run a bytecode interpreter in WASM.
* Until then, the recursion guarantee stays at 256 calls.

Open: the bytecode's design; and, as a stopgap for depth alone, a larger
stack for evaluation (in the JS implementation, a worker thread with a
larger stack, since raising the main thread's stack size past what the
platform provides crashes instead of failing cleanly).

## Opt-in tail calls

A way for a call site to declare itself an eliminated tail call: the
calling function's frame is replaced, so the call takes no further stack
and does not count toward the [recursion
guarantee](./limits.md#recursion-depth).

Today tail-call elimination is neither guaranteed nor allowed: an error's
[stack](./runtime/error.md) shows every call, so eliminating one would be
visible to a program. Every call is a call.

Decided so far:

* Elimination would be opt-in at the call site, with syntax yet to be
  designed, and an implementation would be required to honor it; there
  would be no implicit elimination.
* A call in the tail position of a function with a
  [result guard](./flan/functions.md#result-guards) is not a tail call on its
  own, since the caller's result check follows it. A declared tail call there
  could still be eliminated when the called function declares a compatible
  result guard so that its own check covers the caller's -- starting with the
  exact same guard, by identity, checked at call time (since the callee is
  known only then). Because argument and result guards are evaluated once
  when each function is constructed and stored with it, that identity check
  compares the two stored guards directly with no extra lookup.
* `while` stays as surface syntax either way. Its AST form might become
  a loop written in tail-call style, with the preparation of a program
  (or a bytecode compiler, see above) turning tail calls into loops.

Open: the opt-in syntax, and what it may mark (a call only in tail
position, an error elsewhere); what a declared tail call in a result-guarded
function does when the caller's and callee's result guards differ (an error,
or carrying the caller's pending check with the eliminated frame,
deduplicated by identity so that recursion stays in constant space); and what
a stack shows for an eliminated call, if anything.

## Comparison chaining

Writing `a < b < c` to mean `a < b && b < c`. Today chaining comparison
operators is a syntax error (see [operator
clusters](./flan/operators.md#operator-clusters)).

Decided so far: not yet, since it raises questions of evaluating the
middle operand twice. If chaining comes, the compare operators `<=>` and
`:<=>:` stay unchained.

Open: whether to have it at all; and, if so, how the middle operand is
evaluated (once, by definition, is the likely answer).

## Familiar syntax

Forms which a JavaScript or TypeScript programmer reaches for and which
Flan does not have yet, added where they fit Flan, as syntax defined by a
rewrite into the core forms (see [desugaring](./flan/desugaring.md)).

The first case is the `for` loop. Flan's one loop is
[`while`](./flan/blocks.md#while), beside the method `forEach`, which visits
a value's elements, so a loop over a range of numbers keeps its own index
in a `let` variable. A `for` loop, in C's form or over a compound's
elements (as JavaScript's `for...of`), would say that directly.

Decided so far: `for` loops are intended. Other familiar forms may join
them here.

Open: which forms of `for`, and how they are written; how one over a
compound relates to the loop constructs of [cheaper loops over
values](#cheaper-loops-over-values); and which familiar forms come next.

## Operators on bare `class`

Inside a class's body, [`class.x`](./flan/classes.md#class-side-references)
names the enclosing class's getter or static state, and `class` alone is
an error. Allowing `class` alone as a value, with operators applied to it
calling the class's operator methods (`class + x` calling its `op +`),
would be a compatible change.

Decided so far: probably not useful, but not ruled out.

Open: whether there is a need.

## Sub-namespaces of `core:`

`core:` holds only namespaces today (`base`, `dataFormats`, `errors`,
`implementation`, `intrinsics`, `options`, `tty`), and `core:base` holds every
base and core class (see [import sources](./runtime/imports.md)). As `core:base`
grows, it may be split into sub-namespaces, such as an `io` namespace for the
stream classes.

Decided so far: `core:` may be split up later; the design waits until
`core:base` has grown enough to want it.

Open: the grouping, and how the names are written in imports.

## Sharing `core:` modules across vats

Each vat makes its own of a [`core:` source written in
Flan](./runtime/imports.md#sources-written-in-flan), the first time one of
its programs imports it: the source's module is evaluated in the vat, so
that its functions are the vat's own objects. The module's text is parsed,
and prepared, once per process, but each vat evaluates it again.

Decided so far: the aim is to avoid even that, sharing a module's pure
representation (its parse tree, or a [bytecode](#a-bytecode)) across vats,
so that a vat has a module's functions without evaluating it anew.

Open: what is shared, and how a module's functions are then a vat's own
(or need not be).

## Void contagion

"Void contagion" is a `void` mooting the expression it is in: the whole
expression evaluates to `void`. In its general form it applies nearly
everywhere: in a call `foo(x, y, z)`, a `y` that produced `void` would
stop the call before `z` is evaluated, and the whole call would produce
`void`.

Flan has no void contagion. A `void` is accepted only where a position
[accepts `void`](./flan/evaluation.md#producing-void), explicitly, and is
an error anywhere a value is required. The [bracket
form](./flan/expressions.md) shows the consequence: it produces `void` for
a missing key, which a `??` after it accepts, but only the last bracket
form of a chain stands before the `??`, so `x[a][b] ?? d` fails on a
missing `a` (whose `void` is the receiver of `[b]`) and gives `d` for a
missing `b`.

JavaScript's optional chaining is a narrow, opt-in form of void
contagion, with `null` and `undefined` in the place of `void`:

* `?.` (and `?.[`, `?.(`) is written per link. A link is lenient only
  where it is written, and later links don't inherit it: with `x = [1]`,
  `x?.[0][1][2]` throws, because `x` is not nullish, `x?.[0][1]` is
  `undefined` by JavaScript's ordinary reading of a missing property, and
  the `[2]` after it has no `?.`.
* When the value before a `?.` is nullish, the rest of the chain is
  skipped, and the chain produces `undefined`: `a?.b.c` is `undefined`
  for a nullish `a`, with no error at `.c`. That is the contagion, bounded
  to one chain.

Decided so far: any void contagion in Flan would be opt-in only, written
where it applies, never a general rule. And accepting a `void` *result* (as
`??` does of a bracket form's) is not to be conflated with allowing a `void`
*operand* (as JavaScript's short-circuit does, in effect).

Open: whether Flan should have an opt-in form of void contagion at all, and
how it is written. The current thinking is a marked form of parentheses
meaning "void contagion within", for example (not a settled spelling)
`?(foo(x, y, z))`: inside it, a `void` anywhere moots the whole
parenthesized expression, which produces `void`. So `?(x[a][b]) ?? d` would
give `d` for a missing `a` too. Much is left to define, notably the inner
boundaries where the contagion loses force (nested functions, and likely
blocks, among others).

## Stack traces and vats

An [`Error`](./runtime/error.md)'s stack trace is visible to whatever code
catches the error, so code can learn about the frames of the code it called
(or that called it). In object-capability terms that is a leak: knowledge
of another component's internals, given out without anyone granting it.

The direction: an error thrown inside a vat would carry a stack trace that
is not observable in-model within that vat, while the vat's controller (the
vat that made it) could observe it when the error crosses to it, as a
call's error or as the cause of the vat's ending. The vat boundary would
then be exactly where debugging information is granted: a controller
acting as a debugger or supervisor sees its children's stacks; code within
a vat does not see stacks at all.

Open: whether hiding within a vat is optional (e.g. a grant when the vat
is made), and what `Error`'s stack getter gives where the stack is not
observable.

## Eliding large things

One mechanism for showing a large thing cut short, which states that it
was cut and by how much, designed once and used wherever output or a
message would otherwise be unbounded:

* **Deep values in the `debug` form.** Writing the `debug` form has no
  depth limit and is recursive, so a value nested past about 3,600 levels
  ends the run with the engine's own stack error (see
  [nesting depth](./limits.md#nesting-depth)) instead of a value cut
  short.
* **Long strings, `blob`s, and arrays in the `debug` form,** if the same
  mechanism bounds width as well as depth.
* **Error messages that quote program text.** A syntax error quotes the
  whole token it is about (``Unexpected token `...` ``), however long, so
  such a message can be enormous, and near the
  [string limit](./limits.md#text-strings-and-symbols) making it can fail
  outright.
* **Guard names.** [`core:guards`](./runtime/guards.md)' `exact()` uses an
  interim 40-character cutoff (falling back to `(exact <ClassName>)`), and
  `union()` and `arrayOf()` names are currently unbounded; all of them should
  share the same elision mechanism.

The reason: a person reading output or an error wants to see the shape of
a large thing and where it was cut, not all of it, and failing on a large
input that is otherwise within the stated limits is a defect in itself.

Open: what stands for the elided part and what it states (the depth cut
at, the type and size of what was left out); where the cut falls by
default, and whether an option sets it; how eliding meets
[incremental writing](./fvi/README.md#incremental-writing); how the
`debug` form shows other summaries a reader of a large value wants
(lengths, counts, tags); and what the conformance suite pins, given that
the errors pages state message texts exactly.

## Cheap equality

Making the data-model equality `:==:` very inexpensive, by having equal
values come to share their underlying storage: interning values as they are
made, or redirecting one to the other the first time two are found equal, or
the like. Equality then becomes, in the common case, a check that two values
are the same stored thing.

Decided so far: designs that would let equal values share storage later are
preferred, and a measured cost of equality today is weighed against this
direction rather than optimized away on its own.

Open: which of the techniques, when, and with what effect on memory use and
on the cost of making values.

## Cheaper loops over values

Making Flan code that steps through values, keeping its state in
variables and compounds, cost less. Such code pays for what a native loop
does not: binding variables in environments, a `while` and often a `try`
per step, a call per step, and copying a compound each time it grows or
shrinks, since `.append` and a slice each make a new value.

The reason is the cost measured when `fvi`'s per-value loop was written
in Flan, as a state machine run as a vat's top-level program: the
`fvi-*/stream` benchmarks (many small values, one per line) became about
five times slower, almost all of it in the state machine's Flan code. The
cost was accepted, and the choice made then was to make *code like this*
cheaper, for the benefit of all such code, rather than writing such loops
natively. That loop has since changed, but the direction stands.

Decided so far: nothing beyond the direction. The candidates are:

* Value representations that let appending and slicing share storage
  rather than copy, such as ropes and overlay trees.
* Loop constructs which iterate over a compound directly, rather than by
  index or by taking it apart.
* New fundamental types, such as generators.

The `fvi-*/stream` benchmarks are the measuring stick.

Open: which of these, in what order, and how each keeps the data model's
rules (immutability, equality, and ordering) while sharing storage.

## Lazy AST payloads

Building an AST node's payload only when something needs it. An
[AST node](./flan/ast/README.md) is a `pickle`, and the JS implementation
builds each node's payload as it makes the node: a `record` of its fields,
the `array`s and `symbol`s in it, and the `pickle` itself, each a frozen
value. Parsing makes the nodes, and then needs only their fields, which a
node also keeps directly; the payload is needed only when something writes
the node, hashes it, or compares it with another.

The reason is the speed of reading Flan. A profile of the parse of a
program of calls (the `lang-identifier-parse` benchmark) puts about a fifth
of its time in making those values (constructing the `record`s and
`pickle`s, and freezing each value). And a call, getter call, or method
call is two nodes since the `Call` came to take a `Message`, which made
that case about 15% slower, most of it in making the second node's
payload. Building payloads lazily would likely make parsing faster than it
was before then.

Decided so far: nothing beyond the direction; the cost was accepted when
the `Message` node came in, with this as the way to recover it.

Open: how a `pickle` would hold a payload it has not built yet while
keeping the data model's rules (immutability, equality, and ordering), and
whether the same would pay for other values made in bulk.

## Nested update

Changing a value deep inside another. Every value is immutable, so an
update makes new values all the way down to the change. One level is
direct, with a [computed value](./flan/expressions.md) or a method:
`{...r, k: v}`, `r.with(k, v)`, `a.with(i, v)`. More than one level is
rebuilt by hand, each level spreading the one it replaces:

```scala
{...x, a: {...x[a], b: {...x[a][b], c: v}}}
```

That is expressible, but verbose and easy to get wrong, where a language
such as `jq` writes a path assignment.

Open: whether Flan should have a form for it (a path assignment, a method
taking a path, or something else), and how it would treat a missing
intermediate level (an error, or making one).

## Destructuring and `match`

Taking a value apart by its shape, in place of a run of lookups and tests.
Much Flan code unpacks a record one key at a time, tests a caught error's
problem by its tag and then reads the payload's fields, and branches on
`instanceof Record` and the like. Two forms would fit Flan's syntax:

* **Destructuring**, with record and array patterns which mirror the
  [record shorthand](./data-model/record.md#flan-syntax) and its `?`, in
  declarations (`const { :program, ?prelude } = opts`, `const [first,
  second] = pair`), and in `catch`, where a pattern would also choose
  which errors are caught (`catch (#core.problem.Exited@1 { :status })`).
* **A `match` expression**, choosing among cases by pattern: literals,
  symbols, a pickle's tag with patterns for its payload
  (`#core.problem.UnboundVariable@1 { :reference }`), a class, as
  `instanceof` tests one, and `void`. It would replace chains of `if` and
  `else` over `instanceof` and tag tests, and could be checked for covering
  every case.

The reason to consider it early: both change the
[AST](./flan/ast/README.md), and so a [bytecode](#a-bytecode), and both
change how system Flan and `core:` are written, which grow meanwhile.

Decided so far: nothing beyond the direction. The examples are not settled
spellings.

Open: the spellings; which positions take a pattern (arguments among
them); what a value which matches no pattern gives (an error, or `void`),
and whether a `match` must cover every case; and which comparison a
literal pattern uses, since `==` between values of two types is an error.

## Deterministic per-vat metering

Bounding what a [vat](./runtime/vats.md) may spend, in steps and in memory,
the same way in every implementation. Today nothing bounds either, beyond
the [limits](./limits.md) on single values: a loop which never ends runs
until the process is stopped, and one which keeps more and more values runs
until the host runs out of memory, ending the whole process, every vat in
it. A wall-clock
timeout would stop the first, but not deterministically: the same vat, on
the same input, could finish or not, as the host's load allows.

The shape is an optional budget given to a vat when it is made:

* **Fuel**: a count of steps, charged at a loop's back-edges, at calls, and
  by the built-in operations whose cost grows with their input.
* **An allocation budget**: an approximate charge for each container,
  string, `blob`, and object made, capping the vat's footprint well before
  the host's.

Spending either ends the vat, with a structured problem, which its
controller sees as it sees any vat's ending (`VatEnded`), and identically
in every implementation.

The reason to consider it early: metering is cheap when it is designed into
an evaluator's loop, or a [bytecode](#a-bytecode), and costly to add to
several implementations afterward.

Decided so far: nothing beyond the direction.

Open: the units of fuel and of allocation, and what each operation costs;
how a budget is given, and whether a vat's children share it; whether the
host can also cancel a vat by the same path; and the problems' names and
payloads.

## Capability attenuation, revocation, and record/replay

Making least-privilege delegation short to write, and using the vat
boundary to record a run. Today a [capability](./runtime/imports.md#the-grant)
is handed on whole: [`fileSystem`](./runtime/file-system.md) opens any file
the process can, and a vat can give another one directory of it, or a
read-only view, only by writing a class which forwards to it; and a
capability once handed on is withdrawn only by ending a vat. Three pieces
would change that:

* **Attenuation**: methods which make a narrower capability from a wider
  one, such as `fileSystem.subDirectory(path)` and `fileSystem.readOnly()`.
* **Revocation**: a revocable forwarder, which stands for an object until
  it is revoked, after which a call through it is an error: the caretaker
  of the object-capability tradition, as in E.
* **Record and replay**: every effect a vat has on the world goes through
  a capability it was granted, and every value has a canonical form, so a
  log of what crosses a vat's boundary (each call in and out, and each
  result, as canonical values) would let a run be replayed offline,
  deterministically and with no external I/O, for debugging and as a
  harness for testing programs.

Decided so far: nothing beyond the direction. All three rest on the
boundary where values cross between vats (see [what
crosses](./runtime/vats.md#what-crosses)), and are best designed with it.

Open: which capabilities have narrowed forms, and which; what a revoked
forwarder gives; and what a log records (a vat's children included or
not), how it is written, and how a replay supplies a capability's results.

## Guards beyond bare argument, result, and declaration names

Today [argument guards](./flan/functions.md#argument-guards),
[`const`](./flan/declarations.md#const-declarations) and
[`let`](./flan/declarations.md#let-declarations-and-assignments) declarations,
and [class members](./flan/classes.md#instance-variables) (`const` and `let`,
instance and static) take a bare guard name after `::`, and
[result guards](./flan/functions.md#result-guards) take a bare guard name or
`void` (`fn f(x :: Int, - :: String, from: ?start :: Int, ...xs :: Array, ...:
opts :: Record) :: Int => x`, `fn log(x :: String) :: void { ... }`,
`const n :: Int = 1`, `let ?s :: String`, `const x :: Int`, `let n :: Int =
0`). The rest of the manual's [type
notation](../development/documentation-guidelines.md#form) (named "type" for
programmer familiarity and precedent with TypeScript, even as it is meant to
grow into Flan's guards) is documentation notation, not Flan syntax:

* **Guard expressions**: literal guards (`true`, `@light`), unions (`Int |
  String`, `Int | void`), array element guards (`[...Int]`), namespace
  references (`base.Int`), and other compound guard expressions.
* **Other positions**: catch names (every variable and member declaration form
  takes a guard).

The reason to build this in steps: checking bare names on arguments, results,
declarations, and class members (and `:: void` at parse time on results)
exercises the [guard protocol](./runtime/class.md#methods) and the AST and
error design without committing yet to guard-expression syntax or how compound
guards are constructed and cached.

Decided so far: every value guard checks its value through the guard protocol
(`.accepts()` and `.assertAccepts()`), `:: void` on results is enforced at
parse time with no runtime check, `::` is the delimiter everywhere a guard is
written, and argument and result guards are evaluated once per function
construction (or once a run settles, or at the end of the static declaration
phase for static-member-scoped static method/helper guards).

Open: the syntax and evaluation rules for compound guard expressions (and how
they distinguish `|` from bitwise OR and `[...G]` from an array spread);
recording the true interleaved member order in
[`ClassAst`](./flan/ast/ClassAst.md) if guard expressions ever become effectful
(today `ClassAst` groups members by kind and evaluates outer/run guards in
fixed field order, which only affects error order for pure name lookups); and
how declaration failures are reported.
