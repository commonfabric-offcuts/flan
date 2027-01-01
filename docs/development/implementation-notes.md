Implementation Notes
====================

Implementation notes for this project, which has two implementations: the
JavaScript one, in `src/flan-js/` ("the JS"), and the Rust one, in
`src/flan-rust/` ("the Rust"). Where a section, or a part of one, is about just
one of them, it names it.

## Value model

The JavaScript implementation models every one of the data model's types as its
own class, inheriting from a common base; it does not "pun" types onto the host
language's native types even where they line up (JS `bigint` for integers, and
so on). Each method from the manual is a member of the value class: the
type's table of methods is its class's members, one per method, whatever form
calls the method (a method call, a getter call, the bracket form, or a call).
A method's results are themselves values, so `.length` yields an `int` value,
`.tag` a symbol value, `.class` a class, and so on.

The table of methods lives in its own namespace, the model protocol, separate
from the implementation's own API: in JS a method is the member named
`_model_` and then the method's name (the getter call `.length` calls the
method `get length`, the member `['_model_get length']()`; the bracket form calls
`op []`, the member `['_model_op []']()`), read only by the language runtime,
while plain-named members (`length`, `tag`, `value`, and so on) are for the
implementation and return host-language values. Only the language runtime maps
Flan's method names to the protocol. It looks each name up as a member, and
there is no list of names anywhere. So the two sides cannot collide, however the
implementation names its own members, and the methods a type has are exactly the
members its class defines. It is on purpose that the model's names are the ones
which have to be mapped: the implementation's names appear all over the code,
while the model's are mapped in that one place.

The Rust implementation has explicit value types too, rather than host types
passed around: `Value` (in `flan-data-model`), with a variant per type of data,
and `RuntimeValue` (in `flan-exec`), which has the objects as well. A method
from the manual is not a member there. The evaluator's functions for the
built-in methods (such as `builtin_method()`, in `methods.rs` of `flan-exec`)
match on the value and on the method's name. So there too, Flan's methods are
separate from the implementation's own API.

In the JS implementation (`src/flan-js/data-model/`, the `@this/data-model` package) the base is
`BaseFabricValue`. There is one complication: the base class's methods yield
values of some of the types (`op :==:` a `boolean`, `op :<=>:` a `symbol`), but
the base class cannot import their classes without a file-level import cycle
(which the dependency check forbids), so each concrete class registers
itself with the base in its static block, and the base looks up the class
it needs by type name when it needs it. The same registry keeps
`FabricString` free to import what it needs (such as
`FabricFunction` and `FabricArray`, for `forEach` and `keys`): `FabricSymbol`
and `FabricIota`, which `FabricFunction` reaches through `FabricClass`, make
the strings their `.string` and `.name` produce through the base
(`_prot_newString()`) rather than importing `FabricString`.

Where the project defines data of its own (AST payloads, problems, options
records), a `symbol` holds names and other things meant for programs,
and a `string` holds text meant for people. So a Flan AST's variable, getter,
and method names are `symbol`s, and a span's `path` is a `string`; and a
`record`'s keys are `symbol`s. A key is kept as its name, a JS string, inside
`FabricRecord` and in its JS API, since a symbol is its name; that costs the
codecs nothing, and `op []` and Flan's computed keys take a `symbol` or,
for familiarity, a `string` naming the same key.

Values are immutable, and data has no identity a program can see, so an
operation whose result is equal to a value it already has returns that value
rather than a copy: an array's `.concat()` with nothing to add returns the
array, and one where every array but one is empty returns that one. Code
prefers this wherever it costs little.

### The text of strings

A Flan string is a sequence of code points, and may have a [split surrogate
pair](../../src/flan-system/skeletons/core/base/String.flan#split-surrogate-pairs),
which no JS string can have: there, the two halves side by side are the pair.
The JS implementation makes all text as JS strings nonetheless, a string's and a
name's alike, in a form which `FlanText` (`@this/text-syntax`) defines. The form
has a mark, `U+FFFF`, between the halves, and is one to one, so that names still
work as `Map` keys and as the names of JS properties, and equal texts are `===`.
For nearly all text, the form is just the text itself. Code which encodes text
checks whether it has a mark, and takes a slower path if it does.

A `string` value (`FabricString`) is made with a JS string in that form. In
nearly every one, each code unit is a code point, so that the JS string can be
indexed as it is. One with a surrogate in it, as text with an emoji has, cannot
be. The first time that such a string is indexed, sliced, or searched, or asked
for its length if it is long, a tree of pieces permanently replaces the JS
string. The tree is made with the same `Trees` as an [array](#arrays) is, and
`TextPiece` defines what a piece is:

* A stretch with no surrogate is a JS string, however long.
* A part with one, of up to 64 Ki, is a run of code points (`PointRun`), each a
  number in a `Uint32Array`. "[Slices](#slices)" says when a part of a run
  shares the array.

So one emoji in a long text costs little, wherever it is. Text which is only
joined, compared, or written stays as it was made.

When a program makes a string of others, by a template, `append()`, or
`concat()`, how the new string is held depends on how most of its text was used.
If most of it has been looked into, the string is made of the trees of its
parts, and shares their pieces. If not, it is a JS string, made of theirs. So a
loop which adds to a text and looks into it by turns takes apart only what is
new, and one which just builds a text and writes it makes no tree.

A program may also make many strings, each from one long one and something more,
and look into each but never into the long one. Then every one would be taken
apart from the start. So a string which is made from a long one has a link to
it, if the long one had been joined before, and so may well be joined again.
(The link is to the nearest such string, however many joins there were since.)
If the string is looked into, the long one is marked, and is then treated as
looked into when it is next joined. From then on, what is made from it shares
its tree. A program which only writes what it makes never looks into a string,
and so never pays for a tree.

That link is dropped once it has been used. It may never be used, so it is
limited: a string keeps no more than two others in memory by it, the long one,
and the one which that was made from. Both are parts of its own text. A text
which just grows has no such link, since each string on the way is joined once.

None of this is a [cache](coding-guidelines/README.md#caching). There is never a
text and its tree side by side, since either is derived from the other: a string
is held in one way at a time, and how it is held changes at most once. So code
which needs the text of a string which is a tree, as to write it, makes the text
each time. A string does record three things about itself. The first two are
about what was done with it, and the third is part of how a tree is held:

* A string which is held as a JS string records whether it has been looked into,
  since how it is held depends on that. A string made of two which were looked
  into, and which stayed JS strings, has no surrogate either, so it starts out
  recorded as looked into. That is why `s.length` at each step of a loop which
  adds to `s` does not go through all of `s` each time.
* It also records whether it has been joined, and which string it was made from,
  as above. That is about what a program did, and not about the text.
* A node of a tree has the length of what is under it, as an array's does, and
  how many of its code points may take two code units of a text. A join has to
  know whether its text would be longer than a JS string can be, and finds that
  from these two numbers, without making the text. They give more than the
  text's real length only if there is an unpaired trail surrogate. So the text
  has to be gone through only if it has one, and is within that many code units
  of the limit.

One mistake is easy to miss: code which joins a program's texts by `+`,
`join('')`, or a template literal makes the pair, where `FlanText.join()` and
`TextBuilder` put the mark. The unit test `splitSurrogatePairs.test.js`
(`@this/flan`) is there to find such a join, and any code which mistakes the
form for the text. It runs programs which make text of text, from the generator
`texts` of `scripts/dev-diff`, and compares each with the same program in which
another lead surrogate takes the place of the trail one, which nothing could
take for a pair. A new way for a program to make text belongs in that generator.

A join has to know whether the first text ends with one half and the second
starts with the other, but not to look at both. In V8, a text which was just
joined is a tree of its parts until something looks at it, and then all of it is
copied. So a join looks at the shorter text first, and at the longer only if the
shorter could have a half. Otherwise a program which builds a long text by
adding to it in a loop would copy all of it at each step.

The Rust implementation holds text as its code points, in types of its own
(`FlanString` and `FlanStringAtom`, in `flan-util`), so that a split pair is
just two code points. Code which makes a string uses the types or their
builders. Text is converted to and from UTF-8 only at the edges: input, output,
source text, and hashing.

A program's strings are of the type `FlanString`, which is a balanced tree of
pieces, by the same `Tree` as an [array](#arrays). Each piece is an array of
code points, of one of two widths: a byte for each where all of them are ASCII,
and otherwise a `u32` for each. So text of ASCII, which is nearly all of it,
takes no more room than in UTF-8, and one other character in a long text needn't
make the rest of it take 4 times that.

The pieces are not of one size, as an array's are:

* Text which is made at once, as by reading a file, is one piece, however long.
  So what reads, writes, or indexes it goes over one array, which takes no
  longer than if there were no tree.
* Text which a program makes of other texts, as a template does, has their
  pieces. Where two next to each other have at most 1,024 code points between
  them, they are copied into one. So adding to a text in a loop doesn't copy all
  of it each time.
* A part of a piece is a view of it, or a copy, by the rule on
  [slices](#slices). So a change in the middle of a long text makes three
  pieces: a view, or a copy, of what is on each side, and what is new between
  them.

A `blob` is held in the same way (`FabricBlob`), its pieces being arrays of
bytes, in the JS too.

No program may be able to observe anything about the pieces. A text of up to
1,024 code points is always one piece, so a test of this which uses only short
texts finds little. Making a view does not look at its text, so a view may be
all ASCII and still be held in the wide form. Equality, order, and hashing go by
the code points, however they are held.

Names are of the type `FlanStringAtom`, which is always one piece, in the
simplest form for its code points. (It is an atom in that it has no parts. Two
which are equal may or may not be one object in memory, so compare them as text,
and never by address.) The compiler enforces the difference: only a
`FlanStringAtom` has `as_ascii()`, and a string has to be made one first
(`to_atom()`).

Two alternatives were tried: pieces of at most 1,024 for all text, and of at
most 64 Ki for text which is made at once. With those, finding a character by
its index, and taking the rest of a long text again and again, both take longer.
Only one thing is faster with them: making many texts out of one long one, each
by a change in its middle. With long pieces, each such change copies up to half
of the long text, which takes well under a millisecond for 10 MB of ASCII.

`as_ascii()` gives a text as a `str` only if it is ASCII. That suits
a comparison with a name of the system's own. For text which may be anything,
`to_utf8()` is the one to use, since a `None` from `as_ascii()` is easily
mistaken for the absence of a text, and nothing reports that mistake.

### Arrays

In Flan, an array is most often made out of another: with an element put on
either end or taken off, with one changed, or as two put together. So it is best
that none of these copies the whole of an array, whichever way a program goes
about it.

So an array is a balanced tree of small pieces. Each piece is a run of at most
32 elements, or a run of holes of any length. An array made out of others shares
all of their pieces except those at which something changes, so it takes time
and memory in proportion to the logarithm of the length. It doesn't matter at
which end or in which place the change is, nor whether an array is used again,
as when each of many is made by adding to one long array. The tree has two basic
operations, `join()` and `slice()`, and the others are made of them. In both
implementations the class is `FabricArray`. Its tree is the module `tree` of
`flan-util` in the Rust, where a piece is a _leaf_, and the class `Trees` of
`@this/data-model` in the JS. Neither has anything specific to arrays, since a
`blob` is such a tree too, and so is a string (see "[The text of
strings](#the-text-of-strings)").

Nothing about the pieces shows in what an array is or does:

* An array of up to 32 elements and no holes is one piece, as any short one is,
  and takes the memory which its elements do and little more.
* A slice keeps nothing in memory which it does not show. It has a copy of its
  own of any piece which it shows only a part of.
* An array is never "the same" by identity as one which it was made of, even
  where all of it is one part of that one's tree. In the Rust, whose arrays are
  the same if their trees are, `Tree::apart()` sees to this. In the JS, each
  array is an object of its own around its tree.
* Two arrays which share storage are compared without going through it, as a
  value is always equal to itself.
* The tree is less than 50 levels deep, for the longest array there can be, so
  what goes through a tree may use recursion. An element may be an array
  itself, though, and so on without a limit, so in the Rust what goes through
  _values_ may not (see the [guidelines for
  Rust](coding-guidelines/rust.md#crate-design)).

Other ways were tried. Room at the end of shared storage, for an append to be
written into, is quicker where it works, but does nothing for an array which is
appended to more than once, for a change in the middle, or for a stack whose
pushes and pops are mixed. A _rope_, by which two arrays put together are made
into one run only when something reads them, does nothing for a program which
appends and reads by turns.

In the JS, there is one kind of array, whatever its elements are. In the Rust,
an array which is all data is a `FabricArray`, and one with an object among its
elements (a function, say) is a `RuntimeArrayObject`, in `runtime_array.rs` of
`flan-exec`. That is the same kind of tree, but with other pieces. Each is a run
of at most 32 elements with an object among them, or it is a whole array of
data, of any length.

* **An object which is put on a long array of data** makes a tree of two pieces,
  one of which is that array itself. When the object is taken off again, that
  piece is the result. So nothing is copied from one kind of array into the
  other, however often a program goes back and forth.
* **Two pieces of data next to each other** are always made one. So a tree with
  no object in it is always one piece of data, and what makes a value of a tree
  (`value_of()`) needs only to look for that. Much code relies on an array which
  is all data being held as one.
* **What has to look at an array of either kind** does it through `ArrayView`.
* **The collector** visits the parts of the tree, and skips a part which it has
  already visited. So if a program keeps every version of a growing array, the
  collector doesn't look at all of each one. It skips pieces of data, too, since
  data holds nothing for it to mark.

### Slices

In Flan, going through a string, an array, or a `blob` by taking the rest of it
at each step (`x = x[1..]`) is an ordinary way to work, so it is best not to
copy all the rest each time. By the rule for this, a slice of more than 16 items
which is at least half as long as the storage of what it is a slice of shares
that storage, and has a start and an end of its own; any other slice is a copy.
So a slice keeps at most twice as many items in memory as it shows, and going
through the whole of a value copies little more than its length in all. The rule
is one function in each implementation: `shares_storage()` in the Rust (in
`flan-util`, whose module `sharing` says more), and `SliceSharing.isShared()` in
the JS (in `@this/data-model`).

An array needs no rule (see "[Arrays](#arrays)"). In the Rust implementation,
each piece of a string or of a `blob` goes by it (see "[The text of
strings](#the-text-of-strings)"), so the storage is the piece's. In the JS one,
it depends on what holds the items:

* In a `blob`, each piece goes by it, as in the Rust, but only for a part of at
  least 1,024 bytes. A shorter part is always a copy, since that takes less time
  than to get the length of the storage.
* In a string, each run of code points goes by it (see "[The text of
  strings](#the-text-of-strings)"). In a part which is held as a JS string,
  whether a slice shares depends on the JS engine, with one exception: where the
  string has a surrogate elsewhere, a slice of up to 1,024 code points which is
  less than half of the part is always a copy.

No program may be able to observe what a slice shares.

## Flan's parsed form and its evaluation

Parsing a Flan program or expression produces an AST whose nodes are data, which
hold their parts and do nothing themselves, so that the same tree is what any
implementation's parser produces. Each node is a value of the data model, a
pickle in the `core.flan.ast` namespace whose tag names what it is, as the
manual's page on Flan AST types specifies. (In JS, each node's class also has a
getter `kind`, a short name for its type, which the code uses to tell nodes
apart.) The AST is the desugared form of the program, a minimal set of node
types for what it means: every form which applies to a value is the one `Call`
it is defined as, the application of a message to the value (a `Message` node,
for a call whose shape is known as written), and parentheses leave no node, so two texts which mean the
same parse to the same nodes, told apart only by their spans. Compound literals
are calls too, of the intrinsics object's and the values' own methods, so what a
value in one must be (a record key, a pickle tag, a hole count, a spread's
operand) is what the method it is an argument of takes. Evaluation does not work
on the AST directly. The language runtime first translates the AST, once, into
internal objects, one for each node, each of a class which carries the behavior
of its node's type, and evaluates those; the translation is the one place in
evaluation that tells nodes apart. The internal objects are particular to an
implementation, and differ between this project's implementations as they may
between any others; the AST is what they share. The rest of this section is
about those of the JavaScript implementation, and [the Rust
evaluator](#the-rust-evaluator) is about what the Rust has.

The forms which are not calls of a value's own methods (the comparison,
arithmetic, bitwise, and coercion operators, and the pickle, array, and record
literals with expressions in them) are calls of the intrinsics object's
methods, with an `Intrinsics` node as the target. The
translation turns that node into the object itself, so evaluating it looks
up no name. The standard set (`FabricIntrinsics.STANDARD`, also
`.INSTANCE`, in `@this/std-core`) belongs to no vat: it is what a preparation
outside any vat uses (system Flan's, say), and its `iota()` is an error. Each
`Vat` makes its own copy of the set its host's resolution holds
(`FabricIntrinsics#forVat()`), with the same methods and an `iota()` which
mints from the vat's own sequence, and puts it in its own resolution, so
that the `Intrinsics` nodes of its programs, and their `intrinsics`, are the
vat's own. `core:intrinsics` holds the standard set in every resolution,
so that `core:` is literally the same in every vat. A vat's copy of the standard set counts as the standard set
for the translation's shortcuts (`isStandard`).

A call of a block's breaker in tail position in the block (`return v` at the end
of a function's body, or at the end of each branch of an `if` or of a `try`'s
body or handler there; `break k v` at the end of `block k`) is translated as
the block's result rather than as an escape (`TailBreaks` in `@this/flan-ast`
finds them, from the tree's structure alone). A call with no value is not
translated that way if a result which it exits must be a value: as that result,
its `void` would be an error, but the `void` of an escape is not. A call of the
breaker elsewhere in the block, on a path through blocks' statements and
results, `if`s' branches, loops, and `try`s' parts only (`BreakPaths` finds
them; nothing in a function or an argument is on one), gives a breaking value
instead (`BreakSignal`): an ordinary return value that each expression on the
path, where it may receive one, checks for and passes on (a block's statement, a
loop's expression, a `try`'s `finally` expression), and that the block's
`BreakerExec` takes as what it produces. `LocalBreakExec` evaluates both kinds
of call. A block whose breaker nothing else refers to makes no breaker at all;
`while`'s `break` and `continue`, and `return` from inside a loop or a `try`, so
cost no escape thrown and caught, and no breaker made each time round. Results,
`void`s, errors, and the order in which `finally` expressions run are the same
either way.

The translation and the evaluation assume nothing about what a name is bound
to, `Object` and the prelude's other names included, since the environment of
an evaluation may bind any of them otherwise. A fast path is chosen by an
actual value, at setup or at run time, never by a name or the shape of the
AST alone. A default the language implies (a class with no `extends` extends
`Object`; a constructor with no `super()` calls it implicitly) is desugared
by the parser into ordinary AST, which the ordinary rules then resolve.
Optimizations that depend on knowing bindings belong to a later stage that
links a program with what it imports, where those facts can be known.

The internal objects keep no source text. Each keeps its node's span, and a
runtime error takes the span of the innermost of them, among those with one,
that it passes through (`FlanRuntimeError.withSpan()`, which an outer one does
not override); a host that has the source turns the span into a line and column.

### Lexical addressing and flat closures

This section, and the ones within it, are about the JavaScript implementation.
Flan's scoping is strictly lexical, with no dynamic scope or runtime `eval`, so
`Translator` resolves every variable reference and assignment once, at
translation time, to an integer slot rather than looking names up in a map at
run time. Each closure is **flat**: when a function or class is created, it
captures only the exact bindings its own body (and any functions or classes
nested inside it) refers to, into a flat array of its own, keeping no chain of
enclosing frames or environments alive.

#### What the translator computes

During translation, `Translator` maintains a stack of `LexicalScope` objects,
one per closure boundary: the root program or expression, each `Function`, each
`Class`'s capture boundary, and each `Class`'s instance and static levels.

* **Local slots per closure boundary.** Every named binding introduced inside a
  closure boundary (named arguments, block `const` and `let` declarations,
  `funcs` runs, breakers, and `catch` names) receives an integer index in that
  boundary's local array (`ExecFrame#locals`); placeholder arguments (`-`,
  `?-`, `...-`, `k: -`, `k: ?-`, `...: -`) allocate no local slot and bind
  nothing. Disjoint sibling blocks within one function reuse local slot indices
  via a high-water mark, so a function allocates one flat array of length
  `frameSize` on call (or shares a single pre-allocated `ExecFrame` when
  `frameSize` is zero) and entering a block, binding a `const` or uncaptured
  `let`, or iterating a `while` loop allocates nothing and copies no map.
* **Free variables and flat captures.** When a name is not bound in the current
  `LexicalScope`, we resolve it in the enclosing `LexicalScope`, recursively
  through any intervening boundaries. Each boundary records a `CaptureSpec`
  (`{ fromLocal, index }`) describing whether to copy the binding from its
  immediate parent's `locals` or `captures` array when the closure is created.
  Because every intermediate closure captures only the variables its subtree
  uses, a reference at any nesting depth is always an O(1) index into either
  `frame.locals` or `frame.captures` — never a chain walk.
* **Constant imports.** A program's resolved imports (including the universal
  prelude's `intrinsics`) have fixed, immutable values known at translation
  time (`Translator#importBindingsOf()`). We bind them as constants in the root
  `LexicalScope`, so any unshadowed reference to an imported name translates
  directly to a `LiteralExec` of that value, taking no local slot and no
  closure capture anywhere in the program.

#### Mutable bindings (`let` cells)

A mutable declaration (`let`) is stored in one of three ways, decided in the
single translation pass by `LexicalScope` itself (with no separate AST scan).
An unguarded block `let` starts as an unboxed local value whose `VarDefExec`
and same-boundary `VarRefExec`/`VarSetExec` nodes are tracked in the binding's
`promotables` list until the block closes; if any nested function or class
resolves that binding across a closure boundary, `LexicalScope` immediately
promotes the binding and all of its tracked nodes to `Cell`s. A guarded `let`
(`let x :: G = e`, `let x :: ?G = e`, or `let x :: ?G`) is always boxed in a
`GuardedCell` from the start:

* **Uncaptured unguarded `let`.** When no nested function or class resolves the
  variable, it lives directly in `frame.locals[slot]` as a value (or `null` for
  `void`), with no `Cell` box allocated. Reading is `frame.locals[slot]`,
  and assigning writes `frame.locals[slot] = value`, checking optionality
  against the `let`'s static `opt` flag.
* **Captured unguarded `let`.** When any nested function or class resolves the
  variable, `VarDefExec` stores `new Cell(value, opt)` in
  `frame.locals[slot]` each time the declaration is evaluated (so a `let`
  inside a `while` loop still mints a fresh `Cell` per iteration).
  Closures capture that `Cell` reference into their flat `captures` array;
  reads and assignments go through the cell's `.value`, so every closure
  sharing the variable sees every assignment.
* **Guarded `let` (`GuardedCell`).** A guarded `let` is always allocated as a
  `GuardedCell` holding the evaluated, non-`void` guard alongside its value,
  even when no closure captures it. `GuardedCell` is its own class (not a
  subclass of `Cell`) so unguarded `Cell`s stay monomorphic, external `Cell`
  paths cannot accept a guarded cell, and guarded reads and writes access
  `#value` directly with no `super` accessor overhead. When the declaration
  runs, `VarDefExec` evaluates the guard once just before the initializer
  (failing at the guard's span if unbound or `void`) and stores
  `GuardedCell.of(guard, value, opt, guardSpan)` in `frame.locals[slot]`,
  checking any non-`void` initial value through the cell's checking store. Any
  closure that references or assigns the variable captures the `GuardedCell`
  itself into its flat `captures` array -- carrying the guard with the variable
  and needing no separate capture of the guard's binding. Reads go through
  `cell.value` unchanged (`VarRefExec`), direct unchecked writes via
  `cell.value = ...` are rejected by `GuardedCell` to enforce its invariant,
  and `LexicalScope` marks the `SlotRef` as `guarded` so `VarSetExec` chooses a
  dedicated `guardedLocalCell`/`guardedCaptureCell` write path that calls
  `cell.setChecked(value, span)`; the unguarded `localValue`, `localCell`, and
  `captureCell` write paths have no extra test.
* **Guarded `let` class members (`GuardedCell.deferred`).** Because an object's
  (or class part's) member slots are allocated in `ClassExec#makeLevel()` /
  `#makeStaticLevel()` before initializers run, each guarded `let` instance or
  static variable allocates `GuardedCell.deferred(v.opt)`, whose `#guard` starts
  `null` while `#opt` records whether the member was declared with `?` --
  keeping "guard not yet set" distinct from "declared optional". Any
  `setChecked()` before the guard is set fails as an internal error. When the
  member's declaration runs in text order:
  * **Initializer:** `VarSetExec` (`initGuardedLocalCell` in
    `SimpleConstructor` or `initGuardedCaptureCell`) evaluates the guard,
    evaluates the initializer, and calls
    `cell.initWithValue(guard, value, guardSpan)`.
  * **Constructor argument:** the argument-binding `VarSetExec`, which leads the
    constructor's AST, is run where the member's declaration stands, as an
    initializer's is, and checks at the argument's span.
  * **Constructor body or static block assignment:**
    `MemberGuardExec.initCell()` evaluates the guard at the declaration's
    position and sets `#guard` into the cell; every subsequent write
    (constructor body, static block, methods, helpers, static code, and
    closures) uses `guardedCaptureCell` and checks through
    `cell.setChecked(value, span)`.
  * Unguarded members and guarded `const` members allocate plain `Cell`s, and
    `ClassStateExec` unwraps both `Cell` and `GuardedCell` for class-side reads
    (`class.x`, `C.x`).

#### Runs of functions and classes (`FuncsExec`)

A block's `funcs` run binds all its names together (`letrec`):

* **Function-only runs.** When a run has no classes, no user code runs while
  its functions are created. Each function gets a direct local value slot (no
  `Cell`). `FuncsExec` runs three passes: Pass 1 makes all functions
  (allocating each function's flat `captures` array and storing each
  `FabricFunction` into its local slot), Pass 2 populates every function's
  `captures` array from the now complete frame, and Pass 3 resolves any dynamic
  argument and result guards in text order. Recursive and mutually recursive
  calls read `captures[slot]` directly with no indirection.
* **Runs containing a class.** A class's `superclass` expression runs in the
  run's scope while later definitions in the run have not yet been evaluated.
  Each definition in such a run uses a `Cell` registered with
  `PendingCells` before the loop and settled (in a `finally` block) as its
  definition is evaluated. Earlier functions and classes capture the cell, so a
  reference evaluated before a later definition (directly or through an earlier
  function) hits `PendingCells.errorElseNull()` and throws
  `DefinitionNotEvaluated`, while closures that survive past the run read the
  settled value. Once Pass 1 settles every definition in the run, Pass 2
  resolves all outer and run-scoped argument and result guards (on functions
  and on classes' constructors, methods, and helper functions) in run text
  order before Pass 3 sets up static sides and runs static constructors.

#### Where function and method guards live

Argument and result guards are evaluated once per function construction (or
once per class or class part), so a guarded call never looks up a guard binding
or checks for `void` on the guard:

* **Compile-time constants (`LiteralExec`).** When every argument and result
  guard on a `FunctionExec` resolves to an immutable constant import (such as
  `Int`, `String`, `Array`, or `Record`), `FunctionExec` pre-builds one shared
  `ResolvedGuards` record (`{ args, result, resolve: null }`, left non-frozen
  so `#checkArgs` and `#checkResult` stay monomorphic with dynamic holders) at
  translation time. Constructing the function allocates nothing extra, and
  calls read the stored guards directly.
* **Standalone functions and closures.** When any guard is a non-constant
  binding, `FunctionExec#makeFunction()` evaluates the argument guards (in
  declaration order) and result guard once against the enclosing `ExecFrame`,
  storing them in a `ResolvedGuards` object closed over by the function's body.
  Because guards are evaluated in the enclosing frame at construction time, the
  function's own capture array does not need to capture guard names that its
  body does not use.
* **Runs of functions and classes (`FuncsExec`).** Functions with dynamic
  guards receive a deferred `ResolvedGuards` holder whose `resolve` callback
  runs once every name in the run is bound (Pass 3 for function-only runs,
  Pass 2 for runs containing classes) and clears `resolve` once resolution
  succeeds so the enclosing frame is not retained. If a sibling class's
  `extends` expression calls an earlier guarded function before the run
  settles, the function invokes `resolve()` on demand (hitting `PendingCells`
  if it names an unsettled sibling). If the run fails midway after a function
  has escaped through `extends`, any unresolved holder keeps its `resolve`
  callback so a later call re-evaluates and throws the proper error instead of
  reading `null`.
* **Classes (`ClassExec`).** Outer and run-scoped guards on
  `instanceConstructor`, `instanceMethods`, `instanceFuncs`, `staticMethods`,
  and `staticFuncs` live in one per-class `ClassGuards` record allocated in
  `makeClass()` and filled in `resolveClassGuards()` (once the class or its run
  settles, before static initialization). All dynamic holders on a class share
  one on-demand `resolve` closure calling `resolveClassGuards()` once and
  clearing every holder on success, so a constructor, method, or helper called
  early from a sibling's `extends` expression resolves the class's guards
  before checking (and any object that escaped a failed run re-evaluates
  cleanly). `#makeLevel()` passes those shared holders straight into each
  object's methods, helpers, and constructor -- zero per-object guard storage
  and zero per-object evaluation.
* **Static-member-scoped guards on static methods and helpers.** When a static
  method or static helper names a `static const` variable or `static class` of
  its own class, `#makeStaticLevel()` clones that function's `ResolvedGuards`
  per class part (once for the class and once for each subclass) and stores
  target descriptors in an anonymous local slot of the static level frame.
  `staticConstructor` captures that slot and executes
  `MemberGuardExec.storeStaticGuard(...)` at the end of the static declaration
  phase (just before the static block), populating the class part's holders in
  place.

The guard of a guard check within an expression is resolved in the expression's
own scope, as a declaration's is in its, and is read each time the check is
evaluated (`GuardCheckExec`).

A standalone function expression with a name (`fn f(x) => ...`) binds it lazily:
if its body
resolves its own name without an argument shadowing it, the translator reserves
a slot in the function's `captures` array and `FunctionExec` stores the newly
constructed `FabricFunction` there once when the closure is created.

The guard in an `OptionalGuard` (`:: ?G`) is resolved, held, and called as a
`VarRef`'s is. That the function may produce `void` is a flag of its
`FunctionExec`, which a call reads only once its result is `void`, so that
neither a function with no result guard nor one whose result is a value pays for
it.

#### `this` and class scopes

A `Class` introduces a class capture boundary (`classCaptures`), captured once
when the class is evaluated, and two level scopes that share `classCaptures` as
their `captures` array without copying it:

* **Instance level.** Each object constructed by `ClassExec#makeLevel()`
  allocates one transient `ExecFrame` whose `captures` is `classCaptures` and
  whose `locals` holds what `this` is (the object), what `class` is (when the
  object's code makes class-side references), the superclass (when the code uses
  `super`), each instance variable's `Cell` (including member-class slots, kept
  as `Cell`s so `FabricUserObject`'s state table and methods share them), and
  the object's helper functions (bound by the function-only `FuncsExec` two-pass
  fill). Each method captures only the slots of this level frame it actually
  uses into its own flat `captures` array. A `SimpleConstructor`'s assignments
  run directly in this level frame; once construction completes, the level frame
  is dropped and only each method's and helper's compact capture array remains
  alive on the object.
* **Static level.** `ClassExec#makeStaticLevel()` mirrors the instance level
  for each class part: a transient `ExecFrame` holding what `this` is (the class
  receiver), the superclass (when `super` is used), static variables' `Cell`s,
  and static helper functions, from which static methods and the static
  constructor capture only what they use.
* **Implicit `this` and `super` references.** `SuperTargetExec`,
  `SuperConstructExec`, and `ClassStateExec` (when standing in the referenced
  class's own static or instance code) resolve what `this` is (and the
  superclass, for the first two) through `LexicalScope` at translation time, so
  nested closures inside methods automatically capture them in their flat
  capture arrays. They resolve `LexicalScope.SELF` and
  `LexicalScope.SUPERCLASS`, which are not names, so that no variable hides what
  they stand for. The words `this` and `class` themselves refer to names,
  `class this` and `class class` (see [names a desugaring
  makes](#names-a-desugaring-makes)). If a program has a binding of its own of
  `#ident("class this")` in scope, `this` refers to that binding. Even so, a
  `super.<name>()` has the receiver which its method's code relies on, with no
  check of it at run time.
* **Unassigned variables.** The `Cell` of a class's variable knows that it is
  unassigned until its first assignment, apart from whether it holds `void`, and
  a read asks it only once it has found no value. An assignment asks it too, but
  for one which is a statement of the variable's own constructor. So the errors
  for a [use before assignment](../flan/initialization.md#uses-before-assignment)
  need no analysis of which uses could come too early, and cost nothing to a read
  which finds a value. The Rust's cells do the same.
* **Class expressions.** A class expression evaluates its `superclass` in the
  outer scope, then reserves a self-capture slot in `classCaptures` if its body
  refers to its own name, filling it with the new `FabricUserClass` before
  setting up its static side.

#### Breakers

When `TailBreaks` and `BreakPaths` determine that a block's breaker needs no
runtime `FabricBreaker` object, no local slot is allocated and `BreakerExec`
evaluates the body directly. When a `FabricBreaker` is needed (for example, when
a closure captures a named `break`, or a program uses `breaker k`),
`BreakerExec` writes the fresh `FabricBreaker` into its assigned local slot in
`frame.locals`, and any nested closure that refers to the breaker captures that
immutable reference into its flat `captures` array.

#### Modules and vats' environments

External host callers (`Vat#globalEnvironment`, `Vat#environmentFor()`,
`PreparedExpression#evaluate()`, `PreparedTopLevelProgram#run()`, and
`FlanModules`) construct and pass `Environment` instances holding
name-to-binding maps and the vat's `IotaFactory`.

* **External bindings.** Any variable not lexically bound inside the translated
  AST is recorded in the root `LexicalScope`'s `externalNames` list and
  addressed as a capture slot of the root frame with `external` storage. At
  entry to `PreparedExpression#evaluateElseNull(env)` or
  `PreparedTopLevelProgram`'s runner, `ExecFrame.fromEnvironment()` extracts
  each external name's raw binding from `env` (value, `Cell`, `null` for
  `void`, or `Environment.UNBOUND`) once into the root frame's `captures` array
  and carries `env.iotaFactory` on the frame (`PreparedExpression` and
  `ExecFrame` cache the extracted array or empty root frame per immutable
  `Environment` in `WeakMap`s so repeated evaluations in the same environment
  reuse them). Nested closures capture only the
  external slots they use (preserving deferred `UnboundVariable` errors at call
  time when a closure captures an `UNBOUND` slot, and preserving shared
  `Cell` mutation when a host binds one via `withCell()`), without
  retaining the host `Environment`.
* **Programs in vats.** A program prepared through `VatMaker` (`fviMain`,
  user programs under `fvi`, and `vats.make`) has all imports resolved as
  constants, and the names it takes from its grant as the external names of its
  root frame, as a program which `flan` runs has.
* **Top-level programs.** `PreparedTopLevelProgram` binds its imports as root
  constants and assigns fixed local slots to its `emit` function and optional
  item (`it`), so running against each value writes directly into a small
  local array rather than copying an environment map.
* **Modules.** `FlanModules` prepares each system or `core:` module once per
  process with `ImportSources.CORE`. Built-in `core:` imports become
  `LiteralExec` constants (vat-independent); cross-module imports remain in the
  module's `externalNames` and are supplied per vat through the `Environment`
  passed to `prepared.evaluate(env)`, from which the module's exported
  functions capture only the cross-module bindings they actually use, alongside
  that vat's `IotaFactory`.

#### Carrying over to a bytecode

This representation maps directly onto a future bytecode VM (see [A
bytecode](../future-directions/bytecode.md), a direction under
consideration):

* `frameSize` is the fixed number of local registers (or stack-frame slots)
  reserved on function entry (`LOAD_LOCAL i`, `STORE_LOCAL i`, `LOAD_CELL i`,
  `STORE_CELL i`).
* `captureSpecs` is the function prototype's upvalue/capture descriptor table
  consumed by a `MAKE_CLOSURE proto` instruction, copying each entry from the
  enclosing frame's locals or captures into the new closure's flat capture
  vector (`LOAD_CAPTURE i`, `LOAD_CAPTURE_CELL i`, `STORE_CAPTURE_CELL i`).
* Constant imports become entries in the chunk's constant pool (`LOAD_CONST k`).
* `VarDefExec`'s static distinction between uncaptured and captured `let`
  determines whether a `let` compiles to a plain local slot or a boxed cell
  allocation, without needing runtime escape analysis or open-upvalue closing
  lists.

#### Expected effect

With no `Map` copied per binding, and no `Map` lookup per reference, loops and
short function calls avoid what would be the main overhead of an interpreter.
Binding a local variable in a loop is a single array write, calling a closure
allocates at most one small local array and `ExecFrame` (none for functions and
methods with no locals), and a variable read is a single indexed load. The
benchmarks which measure this are `fvi-*/stream` (where `fviMain`'s loop and
`VatMains`'s per-value face calls execute per input value) and the `lang-*`
evaluation benchmarks (`lang-return-eval`, `lang-break-eval`, `lang-fn-eval`,
`lang-class-*`, and `lang-access-eval`).

### How a call gives its arguments

A program can give a call any number of arguments, by a spread of a long array,
say. In JS, an argument takes room on the engine's stack, and so do all of those
of every call in progress. So the arguments of a call are kept in an array, from
where they are evaluated to where they are used, wherever there may be any
number of them:

* The parts of a program which make calls (`CallExec`, `ApplyExec`, and
  `SendExec`) each make the array, and give it to `MethodCaller#invoke()`, which
  finds the method and calls it. That is the one place which can call any
  method, with any arguments. What a built-in calls for itself, such as the
  method which a coercion or an operator stands for, takes just one argument, and
  so `Coercion` and `FabricIntrinsics` (`@this/std-core`) call that member
  directly.
* A built-in method which takes any number of arguments, such as `concat`, takes
  the array. Its class says that it's such a method, with `_prot_variadic()`.
  Any other takes its arguments as JS arguments, once their count is known to be
  right.
* The body of a function takes the array too, and any keyword arguments after it
  (`FunctionBody`, of `FabricFunction`), whether the function is a program's or a
  host's. One with a fixed number of arguments can name them, as
  `([x, y]) => ...`.

The array may be one which is used for more than one call, as it is where every
argument is a literal, so no code may change it.

What is on the engine's stack during a call bounds how deep a program can
recurse (see [recursion on V8](../limits.md#recursion-on-v8)). So `invoke()`,
and the method `op ()` of a function, do their work without a helper which would
be in progress during the call. The opposite holds for work which is done before
the call, such as binding the arguments to variables, or which is done only in
rare cases. That's best done in a helper, since the variables of a JS function
take room in its stack frame for as long as it runs. That has a cost for a
function which nearly always throws. V8 finds which functions to optimize by
their loops and their returns, and without the binding's loops, such a
function's body has neither. So an error which goes through many calls takes a
little longer. Written out in the body, though, the binding makes a recursion go
3% to 12% less deep.

### The options of evaluation

What a program means depends on two things besides its AST. In the JS, the code
which prepares the program for evaluation gives both, as the **options of
evaluation**, in one **import resolution** (an `ImportSources`). A `Vat` holds
its own, and preparing goes through it (`Vat#prepareExpression()` and the like),
which is how `fvi`, `flan`, and the implementation's own system Flan
prepare; underneath, the private `FlanRuntime` takes the resolution as its
`sources` option. A vat is the only public way to evaluate Flan.

* **The intrinsics** (the resolution's `intrinsics`, by default
  `FabricIntrinsics.STANDARD`; `ImportSources#withIntrinsics()` changes
  them, but not what `core:intrinsics` holds, the standard set always).
  The translation (a `Translator`, made per preparation with the options)
  binds them once: every `Intrinsics` node becomes a constant of the set
  given, never a lookup, so the language's meaning is not tied to scoping
  (they are not an unwritable binding in the environment, as the breakers
  are, which would put every operator behind a lookup). A set derived from
  the standard one with some methods replaced
  (`FabricIntrinsics#withOverrides()`) is used the same way. The
  translation's shortcuts which do directly what the standard set's methods
  would (the arguments and keyword arguments a call makes with `?`, which
  start from `intrinsics.array` and `intrinsics.record`; see
  `ArgListExec` and `KeywordListExec`) apply only when the set is the
  standard one (`FabricIntrinsics#isStandard`), checked once per
  translation; otherwise the forms call the set's methods as written.
  Spreads and templates already go through the `Intrinsics` node, so they follow
  the option, and have no shortcut to turn off. The universal prelude's
  `intrinsics` is the set too. It is not an import, but a binding the
  translation makes around the program's body when the body uses the name
  (`Translator#importBindingsOf()`), beside the imports' bindings.
* **The import sources** (by default `ImportSources.CORE`, the `core:`
  sources alone with the standard intrinsics). The translation resolves
  each of a program's imports once, to the value its source binds, and binds
  it as a constant in the root `LexicalScope` (so every unshadowed reference
  to an imported name becomes a `LiteralExec` of that value, taking no local
  slot and no closure capture). An import of a source or a name which is not
  there throws then, located at the import, before anything is evaluated. The `core:` sources are
  `@this/std-builtins`' `CoreSources`, the same records for every vat (but
  for those holding the intrinsics, made per set). A vat's capabilities are not
  a source: they are its grant, a record made once with the vat (see below). So
  a prepared program is tied to the vat whose resolution it was prepared with,
  as a program which uses that vat's objects is anyway; a program prepared
  outside any vat has only the `core:` sources.

### What a host hands a vat

In the JS, a `Vat` is handed one thing, its host's import resolution, which
depends on no vat: the `core:` sources, the intrinsics, the host's facilities
(`ImportSources#facilities`, made by `StandardImports.of()` from print sinks, a
byte source, a file opener, a terminal facility, a vat maker, and whether
`debugger` is granted, which `fvi` and `flan` both use), and any data (`args`,
`argv`, `env`) or mock entries in `ImportSources#grant`. The file opener has all
that a `fileSystem` needs of the host: to open a file to read or to write, and
to tell what is at a path, and to make a file opener which is limited to a
directory (see [limited file systems](#limited-file-systems)). A host gives all
of it, or no file opener. In its constructor, before any program runs, each
`Vat` constructs its own copy of the host's intrinsics, with its own exit
breaker (`FabricIntrinsics#forVat()`), and then its own built-in capability
objects from those facilities, via `BuiltIns.makeObjects()`; capabilities the
host did not grant are omitted (see [sequence numbers](#sequence-numbers)). One
host resolution can serve any number of vats, each with its own objects and
sequence. A host's `grant` cannot collide with a name made from its facilities.
A vat has no default resolution: `new Vat()` with none is an error (``Missing
`imports`: a vat needs an import resolution.``), so every maker of a vat states
what it grants; the least that one can give is `ImportSources.CORE`, which has
only the `core:` sources, with an empty grant and no facilities.

A program takes its vat's grant through the names it uses free: it is
evaluated in its vat's global environment with each of those names the grant
has bound to its member (`Vat#environmentFor()`). For a program which a host
runs directly (`flan`), the grant is the vat's own, made from what its host
hands it. For one which a vat is made of (`VatMaker`), it is what
`vats.make(program, grant:)` is given, which crosses into the new vat as values
cross (see below), all of it. Nothing in the vat is evaluated yet, but for what
its imports take. `vat.init(...)` evaluates the program's desugaring
(`VatMains`), which gives the init function, and then calls that with its
arguments, crossing likewise. That gives the vat's face, crossing back. Until
then, the Rust keeps the program's AST (`ReadyProgram`), as it compiles only what
it's about to run. `vats.make(grant:)`, with no program, makes a vat which is to be
given one by [its loader](#a-vats-loader).

For a program which declares `main`, the init function runs the top level and
calls `main` with its arguments; for a top-level program, it takes the keyword
arguments of the writing of results; and for any other, it takes none.
`VatMains.initErrorElseNull()` checks the arguments of the last two before the
call, so that an error of them is one of `init`'s, for its caller to locate.
`fvi` runs its program in a vat made this way, by Flan:
its top level is the system program `fviMain` (see [System
Flan](#system-flan)), which makes the vat with `vats.make(program, grant:)`, so
that a name the grant lacks is a usage error before any input is read;
initializes it, which gives the face as a forwarder in `fviMain`'s vat; and runs
each value read through the face's `run`, the value crossing in as values cross.
An error the program raises comes back as an `Error` of `fviMain`'s vat, made
again from the program's. If the program's vat ends, that comes back as
`VatEnded`, whose cause is an `Error` of the problem it ended with. `fviMain`
reports either by its problem and its stack's first frame, which is where in the
program it arose, as the program's own run would have located it. A host which
calls a vat from JS does the same through `VatHandle#init()` and
`FabricForwarder#forward()`, as `SystemFlan.runProgram()` does.

`flan` holds back what its program prints to `stdout`, and writes it in batches,
but what is printed in a call into a vat is [written out before the call
returns](../../src/flan-system/skeletons/core/base/OutputStream.flan#writes-which-fail-among-vats).
What holds the text (`OutputBuffer` in the JS, `StandardStreams` of `flan-host`
in the Rust) notes that for the call as the first text is printed in it, so that
at the end of any other call, there is only that to look at. It keeps the text of
a caller apart from that of a call which the caller made, since a failure to
write the one is the caller's, which raises it at the end of the call. Text isn't
kept with whose it is any longer than until the next write. `fviMain` calls the
user's program's vat for each value, too, and that prints the result, but those
calls are the tool's own, so nothing is written out at their ends. A program
which `fvi` runs can make no vats. So `fvi` doesn't tell its `OutputBuffer` of
any calls, nor its session of its `StandardStreams`.

The universal prelude (the imports every program has without writing them:
`Any`, `Value`, `Object`, the data types' classes, `Error`, and
`Function`, from `core:base`, and `intrinsics`, which is not an import but the
set of intrinsics the program is prepared with, a vat's own; see above) is
`@this/flan-ast`'s `UniversalPrelude`,
the one list of its names. Every program parse in `FlanParser`
(`parseProgram()`, `parseTopLevelProgram()`, `parseEvalProgram()`) puts
its imports first in the prelude it parses with, before any prelude it is
given, so it needs no resolution and applies whatever runs the program
(`fvi`, `flan`, system Flan, `flanCode`). `AstReader` gives a `Program`
read from data the imports of those of the names its body uses free and its
own imports do not declare (`UniversalPrelude.importsOfUsed()`), and makes
a declaration at the program's top of a name an import binds, the program's
own or the universal prelude's, "declared twice", as the parser does for
text; nothing is renamed or hidden.

The top-level form's `exit` is not an import:
`FlanParser.parseTopLevelProgram()` puts a span-less
`const exit = intrinsics.exit` first in the body of a top-level program which
refers to `exit` free and imports no `exit`, so that the name is the vat's own
exit breaker in whichever vat runs it, with no source of per-vat members
(`core:` stays pure) and no change to the top-level form's function or its
runner. A program which declares `exit` itself refers to its own, and gets
nothing added.

The command-line prelude (the imports a program given on a command line has
without writing them, after the universal prelude's) is imports of the
program's, in its AST. `@this/cli-common`'s `CommandLinePrelude.IMPORTS` are the
namespace imports `base`, `dataFormats`, `errors`, `implementation`, and `tty`,
with no spans, which `flan` parses a command-line program with as its `prelude`
(`FlanParser.parseEvalProgram()`). `fvi` parses its program as a program would:
`fviMain` calls `core:dataFormats`' `flanCode.parse(text, form: @topLevel,
itemName: @it, path:, prelude:)`, its prelude the same imports as text
(`fviMain`'s `PRELUDE`); its texts and locations of syntax errors are the same
either way. The parser declares the prelude's names at the program's top before
anything the program writes, so "declared twice" applies to them as to any
import's; it resolves <code><i>namespace</i>.<i>name</i></code> (a prelude
namespace's or the program's own) as it parses, which is why it needs the
namespaces before the body. The `Program` keeps the prelude's imports the
program refers to (by `FreeVariables.of(body)`), and each namespace import's
bindings are those its references made. An import which the program never refers
to is left out of the AST, and binds nothing at run time.

A namespace import's reference <code><i>namespace</i>.<i>name</i></code> is a
`VarRef` of the name <code><i>namespace</i>.<i>name</i></code>, which the import
binds (once per name), so the translator, `FreeVariables`, `IgnoredResults`, and
`ProgramChecks` treat it as any import's name; the parser resolves it by scope
(`#declarationOf()`), so a nearer declaration of the namespace's name hides the
namespace. Nothing tells by the variable's name that it is a namespace's: the
parser goes by the pair of names, and keeps what the last such reference was, for
an assignment to it. If the text has the variable's name for something else, the
import's is made fresh. That may come later in the text than the reference does.
So where the parser finds a clash at the end, or an error, it parses the text
again, with the names which it found then to avoid
(`LanguageParser#takenNamesElseNull()`, and `Parser::taken_names()` in the Rust).
Nearly every text is parsed just once, since a clash takes an `#ident(...)`. The
parser written in Flan has all of the tokens first, and looks through those. The translator locates a namespace binding's missing name at the
first reference to it.

The JS packages are layered for this: `@this/std-core` holds the object
classes (streams, the intrinsics, and so on); `@this/std-builtins`, above
the codecs and `@this/flan-parse`, holds what a vat is made with (`BuiltIns`,
`core`, the data formats, and the `core:` sources); and `@this/flan-exec`'s
`Vat` uses both.

### Limited file systems

A `FileSystem` has nothing but its file opener, by which each of its methods
does its work. One which `.subDirectory()` or `.readOnly()` makes is a
`FileSystem` like any other, over another opener, which wraps the first:
`ReadOnlyOpener` for the one, and what the first one's own `subDirectory()`
gives for the other. So a limited one has no way to the full opener, and crosses
into another vat as any `FileSystem` does, by its opener.

A new method of `FileSystem` which needs something more of the host has that
added to the opener, and an opener which leaves it out is an error: of the
compiler in the Rust, whose trait `FileOpener` gives none of its methods a
default body, and in the JS of `FabricFileSystem.isOpener()`, which every opener
has to pass. A method which makes a link would break what `followLinks: true`
relies on (see the
[reference](../../src/flan-system/skeletons/core/base/FileSystem.flan#limited-file-systems)).

Whether a path is within a limit is decided in one place: `LimitedFiles`, with
its `PathWalk`, in `@this/cli-common`, and `limited_files.rs` in `flan-host`. It
goes by one name of the path at a time, and asks the host only about the
directory's own path and names in the directory, unless a link is followed out
of it. A walk which can't go on has the host's error code only if the host would
have to stop at the same name. So the host can then be asked about the whole path,
to compare, and shows nothing of what is outside.

The host's part, `RealFiles` of `@this/cli-node`, opens the file by its real path.
Finding that path and opening the file are two operations, and something else may
move directories or links in between. What is done about it depends on the host:

* On Linux, the opening is by a descriptor of the directory which the file is in,
  as `/proc/self/fd/<n>/<name>`. Before that, `/proc/self/fd/<n>` tells where the
  directory is. So a link which was put anywhere in the path has no effect, and
  what is left is a move of that directory, or of one above it. Where there is no
  `/proc`, the opening is as on any other host, below.
* On macOS, the opening follows no link anywhere in the path (`O_NOFOLLOW_ANY`).
  What was opened is then compared with what is at the path, by identity. What is
  left is a directory on the way which is swapped for another at just that
  moment, and then put back.
* On any other host, the opening follows no link as the last name, and what was
  opened is compared likewise.

In each case, the directory of each limit has to be there still, by its identity,
before the file is truncated or given to the program. An identity is of the device
and the inode, so a limit is `EACCES` from then on if a file system gives a
directory another. `overlayfs` of Linux can do that, but only where its layers are
of different file systems, and some file systems which are made with FUSE may.

### A program's own modules

`ProgramModules`, in `@this/flan-exec`, runs a program which `flan` has read
from a file, with the [modules of its project](../flan/imports.md#projects).
`ModuleLoader` does the loading. The Rust has the same in `program_modules.rs` of
`flan-exec`, where `ModuleLoader` is what loads, and `ProgramModules` is what it
has loaded so far. Neither knows about paths, suffixes, or other projects.

The loader looks for nothing itself. It stops at the first thing which it needs,
and goes on once it's given that. There are two things which it can need of a
module's whole name, or of the part of one before a `.`:

* **what kind of thing it is**: a module which is a file, a module which is a
  directory, a directory which isn't a module, or nothing which can be used, and
  why; and
* **the module**, once it's known that there is one: its text, for a project
  file's, or its AST.

In the JS, the walk of the imports is a generator, which yields each need
(`ModuleLoader#need`), and `addName()`, `addModule()`, and `fail()` give it what
it asked for. (A generator holds on to the last value which it's sent, so the
answer goes by a field.) In the Rust, a step of the walk which needs something returns
`Stop::Needed`, and is done again once that's there, so a step changes nothing
before it has all that it needs. What it keeps is only how far it got in finding
each module, and in checking those which a module exports. It goes on from there,
since a step can need something for each part of a name, or for each export.
Either way, the order is that of the walk, whatever gives the loader what it
needs, and so is the first problem.

For a project file, the host has one object which knows where the modules are
(`ModuleTexts` in both), from which the loader is given everything
(`ProgramModules#loadFrom()`, and `ModuleLoader::load()`). The object has one
method, `find()`, which takes a name as above, and gives:

* whether that is a directory, which has other modules in it;
* the path of the file which has the text of the module of that name, or nothing
  for a directory that isn't a module;
* what reads the text, and tells whether that is Flan code or an AST, or else
  says why it cannot, for the message; or
* if there is nothing usable of that name, why, likewise.

The loader takes a name from the left, and asks for each part once. All the
rules which can be stated by names alone are the loader's: that the project file
is not a module, that a module has one name, what a name leads to from an
importer, and what is private. For that last, it reads a module which is on the
way to another by a public name, for the modules which it exports, and doesn't
load it. It never reads one just for a better message.

**ASTs aren't kept.** They take far more memory than the texts do. The JS prepares
a module to evaluate as its loading begins, before those which it imports from
are read. What it finds wrong then, but isn't to report before they're loaded, it
keeps as the errors themselves. It also takes from the AST where each name of a
namespace import from a module is first used, to locate an error there, and lets
go of the AST. So a long chain of modules isn't held whole. The Rust can compile
a module only once it has the values of what the module imports, and the compiled
code is larger than the AST. So it keeps each AST until just then. In both, a
module which is only on the way to another keeps its AST until everything is
loaded, since something may yet import from it, and the host is asked for a text
just once.

The path is only for a person to read. The loader reads a module with that as
the path of its spans, so that every error found before the program runs is
located by it. Then, once the module is loaded, the loader gives its program its
whole name as the path, and does the same for the project file. So nothing which
a program can see, as in a span, has the path of a file. In the JS, an error
which is found only in preparing the program is found again by the path.

So a host which has the modules in something other than files needs only another
such object. A **bundle**, which does not exist yet, would hold these of a
project, for its program not to be able to tell:

* the project file, and each module which is reached from it, as text or as an
  AST, by name; and
* which of the modules are directories. A name which is only the beginning of
  others is a directory that isn't a module.

For the path of a module, it would give its own, `!/`, and the path of the
module within it, as a URL of Java's for [what is in a
`.jar`](https://docs.oracle.com/en/java/javase/27/docs/api/java.base/java/net/JarURLConnection.html)
does.

A module is **reached** by an import, by being on the way to one which is
imported by its public name, or by an `export module` in one which is reached.
As the loader checks that there is each module which is exported, a bundle has
to have at least the name of every one of those, though the text only if it is
imported, or is on the way.

The object for files is `ProjectFiles`, in `@this/flan-cmd` and in the crate
`flan-cmd`. It looks only at the paths which the names it is asked for lead to.

It works in two steps:

* **Loading**, which evaluates nothing of the program's. It is a walk of the
  imports, depth first, with a stack of its own rather than recursion. The stack
  is also what a cycle is found in. A module is finished once each that it
  imports from is: the names it imports are checked against what those export,
  and what else is wrong with the module is reported. In the JS, the names which
  it imports from modules are left free in what is prepared, as `FlanModules`
  leaves the names which a system module imports from another. The Rust checks
  beforehand what compiling could find wrong.
* **Evaluation**, of each module in the order in which they were finished, and
  then of the program. A module's program has a result added, the record of its
  exports (`ModulePrograms` in the JS), as a system module's has.

A program's own modules differ from the system's in these ways: what they make
takes the vat's ordinary numbers, their frames in a stack are not built in, and
what is wrong in one is the user's error, and not an internal one.

The errors found in loading come before the program runs, so no program can
catch one. They are therefore not in the catalog of problems: in the JS, each is
a `FlanRuntimeError` with no `problem`, and in the Rust, an `EvalError::Load`.
Those of a module's syntax, and of its AST, are of the same classes as a
program's.

#### A vat's loader

[`vat.loader`](../flan/vats.md#giving-a-vat-its-code) gives a vat its code by the
same `ModuleLoader`: `VatLoader` in the JS, and `VatCode` in the Rust, is what each
vat which another made has of its code. The differences from a project of `flan`'s
are these:

* **There can be more than one addition,** so what is loaded stays, as does what is
  known of the names. When one fails, `abandon()` drops what is new in it, but for
  what a module which was finished depends on. That is what there is of each name on
  the way to it or which it exports, so that the rules which it was checked by
  still hold.
* **A module can come before anything needs it.** Then its name is taken as the
  importing one's would be, but reaches what is private too.
* **An error is one of the call.** Where it is in the code is a fact of its problem,
  `span`, and not the place of the error itself, as with those of `vats.make()`.
* **Modules are evaluated by need,** from what the program imports, in the order
  of a walk from there. For a project of `flan`'s, that is the order in which they
  are loaded.
* **Evaluation is in the vat,** by `vat.init()` or `loader.exportsOf()`. The latter
  can be called in the middle of a module's evaluation. So the loader notes which
  modules are evaluated, are being evaluated, or have failed, and looks at each again
  right before it's evaluated. In the Rust, the evaluator which is running does each
  module, for the reason that it does the system's modules in `vats.make()`. (Those
  which a loaded module or program imports are evaluated then too, where the JS does
  that as the importing code is added. No program can tell.)

* **A module which is given as public** has its whole name in a set, and the lookup
  of a name takes that as it does an `export module` of what the module is in. So
  that needn't be read for it, nor even be there yet, if it's the program. A
  failure takes back the names which the addition put there, but for modules which
  are finished.
* **An AST which is only for a module on the way to another** is let go of at the end
  of the addition. The names of what the module exports are kept. If it's to be loaded
  later, it's asked for again.

A `Loader` crosses as the capabilities do. Each knows the vat which it's for, and the
vat which has it. If the two are the same, `exportsOf()` isn't a call into a vat.

**`vats.make()` of a path** is done by the system module `vatFiles`, whose `load()`
finds and reads the files, and gives them to the vat's loader. It has the rules of
`ProjectFiles` in Flan. The built-in calls it in the vat which called that, with a
loader and a file system of its own, which no program can reach. So what they do
takes none of the vat's numbers. That loader also takes the text of a file which is
no project's, as the parser has to know that for its message. `load()` gives back
what is wrong, and doesn't throw it. The built-in makes the error, so its stack has
nothing of the module. A path of the project's directory is never made any other way
than by adding to its text, as a limited file system goes by that. The module keeps
the text of each file until it's done, as an error can be placed in any module whose
loading isn't finished, and a file which is a pipe can be read just once.

`conformance/cli/flan/flan-vatLoader/load.flan` is a program which loads a project's
files by a vat's loader, and `flan-vatPaths/make.flan`, beside that, one which makes a
vat of the path. `projectModel.test.js`, in `@this/flan-cmd`, has them do projects
which `flan` does there, and compares what they print. The modes `load-project` and
`make-project` of [`dev-diff`](./building.md#comparing-two-builds-of-flan) run them in
two builds.

#### Finding every problem

[`flan --check`](../tools/flan.md#checking-a-program) reports every problem
which can be found, and a run only the first. Both use the same code, which is
given what to do with a problem: throw it, or call a function with it and go on.
(In the JS, that is the `onProblem` of `ProgramModules`, `Translator`, and
`FlanParser`. In the Rust, `ModuleLoader::note()` returns the problem as an `Err`,
unless a `Session::check()` is under way.) So the first problem of a check is
the one which a run ends with. The unit test `check.test.js`, in
`@this/flan-cmd`, compares the two over many projects.

Going on past a problem needs these rules:

* **What isn't known isn't reported.** The loader keeps the names of the modules
  which couldn't be read or parsed, and which imports are from one, and passes
  those over when it checks the imported names. It does the same with a name for
  which the host can't tell what there is. A directory which has no file of its
  own name may be meant as a module or not. If an import uses it as one, which is
  then reported, the loader looks at nothing which is imported by `module:`
  there.
* **One report for a place.** Several of the checks which are made of a whole
  parsed text (see `FlanParser`'s `#rooted()`) can find the same mistake, each
  in its own way. Only the first problem at a place in the text is kept.
* **Flow analysis stops.** `ClassChecks` follows what a constructor has assigned
  from its start. After the first problem, what it knows of the variables isn't
  what the class was meant to do, so it gives just that one for each
  constructor.
* **A class which the parser finds wrong isn't checked by `ClassChecks`.** Its
  tree isn't what its text was meant to be. That goes for the class itself, and
  not for one which is around it or in it.
* **Guards in a class which breaks a rule are passed over,** since a guard there
  may be meant for a member of the class.

**A parser stops at its first syntax error,** so a check parses the text again
without the part which has the error (`SyntaxRecovery` in the JS, and
`syntax_recovery.rs`). Which part that is, and which of the errors to report, is
up to the system module `syntaxRecovery`. It goes by the text and by the first
error of each parse, which are the same in every implementation, and so are the
reports. It leaves the lines in place, so an error's location is right as it is.
No parser has to do anything for this, and a text without a syntax error costs
nothing more. The module scans the text only once, for the shape of each line.
The JS evaluates it in the program's vat, and the Rust in one of its own.

An error whose message is one which depends on the text around it, such as that a
`return` is outside of a function, isn't reported after another. The module knows
those by the words of their messages (`CONTEXT_PHRASES`), so rewording a message
can change that. `SyntaxRecovery.test.js` has a text for each of the phrases, and
fails if its message no longer has that. The module also goes by the words of a
few other messages, for an error on the line after another, and that test has
those, too.

Each error costs a parse of the whole text, whether it's reported or not. So the
module stops at ten of either kind, and the time for a file doesn't grow with the
number of its errors.

The checks each find problems with a walk that keeps nothing for an error's
sake, and walk again to say where only once there is a problem. A valid program
doesn't pay for the rest.

### What supervisors are told

The [messages for supervisors](../flan/vats.md#supervisors) wait in a queue:
`VatMessages` of `flan-exec`, in the JS and in the Rust (`vat_messages.rs`).

* **It costs nothing where it isn't used.** There is no queue until there is
  something to tell (`Frames.state.messages`, and `VatTable::messages`). So
  without one, a call between vats does one comparison more as it returns, and
  a vat with no supervisor has an empty field. That a vat is in the middle of a
  call isn't counted as calls come and go, but found from the calls in progress
  (`vatCall`, and `Vm::vat_calls`), when there is a message which might be
  delivered.
* **Each call between vats delivers what can be** as it returns, once its result
  or its error is settled, since only then is it known whether the called vat has
  ended. A message goes to a vat below the one to which control returns, so what
  is delivered runs on no more of the stack than that vat had in use itself.
* **A host which runs a program itself,** as `flan` does, and not by a
  `VatHandle`, has what waits delivered as the program is done
  (`Vat#deliverMessages()`, and in the Rust, `Vm::run_root()`). A session does
  that inside what an interrupt undoes, as part of the entry.
* **The vat to which control returned is blocked** during a delivery, though it
  made no call, since it is in the middle of its own code.
* **An error goes up when it's found that it can't be told,** and not only as it
  is sent: a vat which ends may have had some waiting. So each ending is
  followed by a pass over the queue (`VatHandle#passOn()`, and in the Rust,
  `VatTable::pass_on()`), and the ended vat keeps its supervisor until then. In
  the Rust, this has to come before the collector may take the vat away, since
  its maker isn't known after that.

### The Rust evaluator

The Rust evaluator (`vm.rs` in `flan-exec`) is plain recursion over the compiled
code, as the JS's is over its objects: `Vm::eval()` evaluates an expression by
calling itself for the parts. There is a method for each kind of expression and
of statement, whose code can be read in order, from top to end.

* **What stops an evaluation short** is an `Err` of `Stop`: a `return`, a
  `break`, an error, or the end of the vat. Rust's `?` passes it on to what takes
  it, which is a call, a block, a `try`, or a call into a vat.
* **An error gets its place on the way out.** Each expression gives one that has
  none its own span, so the innermost with a span is the one which counts. The
  stack that an `Error` shows is made only where something is there to catch it,
  before the frame which it shows is gone.
* **The frames of Flan's functions** are in a vector of their own. They have the
  functions' variables, and what a stack trace shows.

#### What the collector sees

The evaluator collects garbage at certain places: between statements, on each
time round a loop, and as a function returns. The collector can't look at the
variables of the Rust code. It visits these, besides what the session and the
vats hold:

* the frames of the functions in progress, with their variables;
* `Vm::entering`, the frames of functions whose arguments are being checked,
  which aren't called until that's done; and
* `Vm::held`, a stack of values which the evaluator puts there itself.

So there is one rule: **a value which is still to be used after something else
is evaluated is held meanwhile.**

* `hold()` puts one there, and `unhold()` takes back the last one. This is for
  values which accumulate while others are evaluated, such as the left operand
  of an operator, or a call's arguments.
* `keeping(values, work)` holds some values while it does `work`. This is for
  what a method goes on to use once something else is done, such as the array
  which `.map()` walks.
* An evaluation which stops short leaves what it held. So code which takes a
  `Stop`, and goes on, has to cut `held` back to what it was. If it doesn't,
  nothing panics: the code around it takes back a value which isn't its own.

A value needs no holding if a variable of a function in progress has it, or if
nothing is evaluated before its last use. A method which takes `&self`, and not
`&mut self`, can't evaluate anything, which is a quick way to tell.

If the code forgets to hold a value, a run rarely shows it, since a collection
has to come at just the wrong time. The build of `flan` with the `gc-stress`
feature has one at every chance, and never uses the place of a collected value
again, so that a use of one is a panic. See [collecting garbage at every
chance](./building.md#collecting-garbage-at-every-chance). When you write code
which holds a value in a new way, add that way to the unit test named there.

### The Rust evaluator's stack

How deeply calls and expressions can nest is bounded by the machine's stack, and
Rust can't recover from running out of that. So the evaluator is given a large
one, 256 MiB, and stops well before its end, with Flan's own error,
[`EngineFailure`](../flan/errors.md#enginefailure).

* **The memory costs little.** The system sets aside only addresses for the
  stack, and memory as it is reached.
* **What a call takes** is 2 to 7 KB, depending on the shape of the function,
  and in a debug build about four times as much. So for the shapes in the table
  of the [limits page](../limits.md#recursion-depth), the limits on calls, 512
  in one vat and 4,096 in all, are reached first in either build. What runs out
  of stack is an expression which nests far more deeply than a person would
  write, or the most calls that there can be with each one nested some 40 levels
  deep in its function's body.
* **The check** is at every expression, and at each guard which is made of
  others. It compares the address of a variable with the limit for the thread,
  which is at three quarters of what the thread is known to have. The last
  quarter is for what the evaluator calls, which doesn't check.
* **A unit test limits the bytes** which each shape of call may take
  (`calls_take_no_more_of_the_stack_than_they_should`), since a small change can
  have the compiler merge two methods, and each call then takes the stack of
  both. What keeps them apart is `#[inline(never)]`.

`flan` and `fvi` do all their work on such a stack, by `run_cli()` in
`flan-host`, in a way that depends on the system:

* **On macOS**, it is the main thread's. The CLIs' build scripts have the linker
  give it that much.
* **On Linux and others**, it is that of a thread which `spawn_evaluator()` in
  `flan-exec` starts. The main thread waits for it, and does nothing else.
* **On WASM**, it is whatever the WASM host gives.

Another program which evaluates Flan, as a library, has the same choices:

* **By `spawn_evaluator()`**, which is the usual one. The host makes its
  `Session` on the new thread, does all its work with that there, and passes
  only its results out, because a `Session` cannot go from one thread to
  another.
* **On a thread of its own making**, where it needs that. The host then says how
  much stack the thread has, by `declare_stack()`.

If nothing has declared how much a thread has, it is taken to have 512 KiB. That
is enough only for programs which don't nest deeply, and less than what the
manual [guarantees](../limits.md#recursion-depth). For a thread with less than
512 KiB, the host has to declare it. In a build with no optimization, 512 KiB is
itself too little: what `flanCode.parse()` and `vats.make()` take there can be
more than the last quarter of it, so a program which gets near the limit and then
calls one ends the process. 768 KiB is enough. The workspace's own debug builds
have a little optimization, but Cargo takes no profile from a dependency, so a
debug build of the host has none unless the host asks for it.

**On WASM**, there are no threads, and two stacks: one in the program's own
memory, and one which the WASM host keeps, whose size only that host can set.

* **The program can't see how much of the host's is left.** But the two grow at
  nearly the same rate: measured in `wasmtime`, evaluation takes 0.85 to 1.2
  bytes of the host's for each of its own. So the evaluator goes by its own, and
  the last quarter makes up for the difference. In the same measurements, no
  program ran past the end of a host's stack that had four fifths of what was
  declared, or more.
* **The host has to give 2 MiB, and to say so.** `wasmtime` gives 512 KiB if it
  isn't told, and that is what's assumed if nothing is said. For `fvi.wasm`:

  <pre>
  wasmtime run -W max-wasm-stack=2097152,async-stack-size=4194304 \
      --env FLAN_WASM_STACK=2097152 fvi.wasm <i>arguments</i>
  </pre>

  A program which embeds `wasmtime` sets `Config::max_wasm_stack()`, with
  `Config::async_stack_size()` larger than that by what the host's own functions
  need.
* **A host which says more than it gives** is the one case which can't be
  helped: a program that nests deeply enough then stops the whole instance, by a
  trap, with no Flan error.
* **The build sets the size of the other stack.** `fvi`'s build script makes it
  twice as large as what the host is asked for, 4 MiB, so that it isn't what
  runs out first. A host may give more, though, and then it would be. So the
  evaluator goes by whichever is less, what the host says or what is left of
  this one. A debug build takes much more of both, and wants 16 MiB from the
  host.

A host which handles signals has one more thing to see to. They have to go to
the thread which evaluates, since that is the one whose reads and writes they
are to interrupt, and which blocks them while the terminal's settings change:

* On Linux, the thread which waits blocks every signal, before it starts the
  other, and the other puts back what was blocked. The system keeps a signal
  which comes while every thread has it blocked, for the first to take it.
* On macOS, that would lose signals: one which comes at such a time is kept for
  the process's first thread alone. That is why the CLIs evaluate on the main
  thread there. (`sigprocmask()` does not help. On macOS, it sets the mask of
  every thread at once.)

## User-defined classes and their metaclasses

In the JS, a class a program defines is a `FabricUserClass`, and so is its
metaclass: the metaclass's instance variables are the class's static variables,
its methods the static methods, and what makes its part of an object is what
makes the class's static part. The class is the metaclass's one object, made by
the code which makes any object of a class a program defines (`ClassExec`'s
parts and flattened methods, `FabricUserObject`'s method tables and readiness).
A JS object cannot be both a `FabricClass` and a `FabricUserObject`, so the
class holds that object's state as a `FabricUserObject` of the metaclass, which
it alone sees and which no program can reach: `this` in static code is the
class, and the class finds its static methods, `super.<name>`'s, and its private
static state there. The metaclasses of the built-in classes stay plain
`FabricClass`es.

## Sequence numbers

The manual specifies every `iota`'s [sequence
number](../../src/flan-system/skeletons/core/base/Iota.flan#sequence-numbers).
In JS:

* **The vat's sequence** is its `IotaFactory`'s. `Vat`'s constructor makes its
  intrinsics and exit breaker (`FabricIntrinsics#forVat()`) and then its grant's
  objects (`BuiltIns.makeObjects()`, in the order of `BuiltIns.NAMES`, that of
  the keys), or `VatMaker` crosses the grant which `vats.make()` is given into
  the vat, before anything of the program's is made.
* **The system's own things** are numbered by `SystemIotas`, which lists their
  unique names. So a thing's number is known as it is made, and does not depend
  on the order in which modules load. A new built-in class, or a new export of a
  `core:` source, goes into the list, and a unit test compares the list with
  what the sources export. The Rust has the same list
  (`flan-exec/src/system_iotas.rs`).
* **What every vat shares** is identified by `FabricIota#isShared`, and not by
  its number, since a vat has things of its own whose numbers are of the same
  kind: a function which a `core:` source written in Flan exports, and a
  top-level program's emit function and face. Those cross between vats as any
  object of a vat does.
* **What no program can reach** has an internal `iota`, whose number means
  nothing (`SystemIotas.INTERNAL`): a class's methods and constructors, a
  breaker which a program only breaks to (`BreakPaths#isReachable`), what a
  desugaring makes for itself, what crosses into a top-level program's vat to
  write its results with (`VatSide#internally()`), and whatever a system Flan
  module's code makes, whose environment has an `IotaFactory` which makes only
  these. An `IotaPlan` gives `Translator` the few function and class nodes of
  the system's code whose `iota` is not internal.
* The emit function of a top-level program which a host runs directly
  (`PreparedTopLevelProgram`) takes the vat's next number, since a host may run
  any number of them in one vat.
* An `Error` with an internal `iota`, thrown by a system Flan module's code (or
  made for a call into a vat which has ended, or is blocked), is made again with
  the vat's next number where one would be made of a built-in's error
  (`ErrorValues.carrierOf()`), so that a program cannot distinguish the two.

A built-in capability object made again in another vat, as values cross
between vats (`VatSides`, in `@this/flan-exec`), always takes a fresh `iota`
from the receiving vat's `IotaFactory` (except `fileSystem` and `vats`,
which resolve to the receiving vat's own instance when it has one over the
same host facility). Each vat's side of crossing (`VatSide`) is found by its
`IotaFactory`, and holds what stands in it for each object and `iota` of
another vat which has crossed into it, so that `==` holds across crossings. It
also holds, for each forwarder or object made again in another vat, the object
of its own which that stands for (a forwarder holds none itself), and lets go
of them when the vat ends, so that what stands for an ended vat's objects
elsewhere keeps none of them alive. Each map is weak in the object it is keyed
by.

A vat's side also holds whether the vat is blocked, waiting on a call which it
made, so that a call into it is the error `VatBlocked`. A host has a side as
well, for the objects which it grants and the forwarders which it is given. But
a host is not a vat: the functions which it grants work while it waits. A host
states that it is one when it has a vat made (`VatMaker#make()`'s `forHost`), as
`FviHost` does for `fviMain`, and its side is never blocked. The Rust does the
same, by `VatState`'s `is_host`.

The `core:` sources are records, data, and have no numbers.

## System Flan

Some of the implementation is written in Flan, the same for every
implementation: **system Flan**, in `src/flan-system/`, beside `flan-js` and
`flan-rust` rather than in either. Each file is a module,
<code><i>name</i>.flan</code>: a Flan module (a program whose top-level `const`,
function, and class statements written with `export` are what it gives, with no
result of its own), which names nothing from outside itself but what it imports,
from the `core:` and `sys:` sources (and is granted nothing, so has no
capabilities). Its functions are pure functions of their arguments. The
directory's `README.md` states the format. Beside the modules are the system
programs (below). The module `ttyPolicy` has the tools' decisions about an
output from the tty options and the facts about it (whether it is treated as a
terminal, its width, what `--incremental-writes=auto` means for it, the color
depth, and the color mode), which `TtyOptions` in `@this/cli-common` calls.
Asking the terminal for its background color is not a pure function, so the host
does it, between two calls: `needsBackground()` says whether the answer is
needed, and only then does the host ask (once); `colorModeOf()` then takes the
answer, if any, as the fact `background`. `ttyOptions` is the option itself,
which `TtyOptions` and `fviMain` call: `optionsOf()` checks its record and gives
it as `ttyPolicy` takes it, `paletteOf()` makes the palette from the depth and
the mode, `checkBorder()` finds a border with no width to draw it at, and
`streamDefaultsOf()` gives what `fviMain` hands the host for a program's stream.
It throws what is wrong as one problem, with the message, which `TtyOptions`
makes a `FlanRuntimeError` of. `fviOptions` is `fvi`'s command line: the
description of its options, by which `optionsOf()` reads its arguments with
`core:options`' `parse()`, and the check of each value, but for that of `--tty`;
`checkTogether()`, for what depends on more than one of them, which `fviMain`
calls once it has read `--tty`, so that its mistakes come first; and the usage
summary. `fviFormats` reads the values of the format options for it. Both throw
what is wrong as one problem, `BadUsage`, with the message. `fviErrors` is
`fvi`'s error messages: the line for an error of the program's run, which
reaches `fvi` as an `Error`; the line for one of reading the input, by its
problem; where a span is in the program; and the `--no-read` hint for an unbound
`it`. The system program `fviMain` (below) imports all of these. `moduleErrors`
quotes a string for the text of a problem which a module throws, and words a
failure to read or close a file where that is already named. The `core:` modules
import it, and so do these. A module throws an error for its caller with a plain
`throw`: the frames of system Flan are built in, so the error is located at the
call into the module.

Those modules are internal: each is the import source
<code>sys:<i>name</i></code>, which only a vat of system Flan serves to its
programs (the manual's "`sys:`" in `docs/flan/imports.md`), so that system
programs may import them and no user program can; any vat's modules may. The
modules in `src/flan-system/core/` are public: each gives the import source
<code>core:<i>name</i></code> its exports (the manual's "Sources written in
Flan" in `docs/flan/imports.md`), joining the source's built-in members, if it
has any. One is `core:options`, the parsing of a command's arguments against a
description of its options, for programs and for `fvi`'s own command line.
`FlanModules` parses a module with `FlanParser.parseModule()`, whose `Program`
has the names exported as `exports`, and prepares it with a result added: the
record of those names' values, made in the innermost of its top-level blocks
(`TopLevelBlocks.withResult()`), where every name is in scope.

In JS:

* **Embedding.** `scripts/dev-build` writes the text of the modules into
  the built `@this/flan-exec` package, which serves them: the internal ones
  as `generated/sys-sources.js`, and those in `core/` as
  `generated/core-sources.js` (`src/tester/build/generate-flan-system.js`),
  which the package imports as `#generated/sys-sources` and
  `#generated/core-sources`. So every build (Node, the standalone binary,
  the browser bundle) carries the modules, and none reads a file for one.
  The generated files are never in the source tree: `scripts/dev-typecheck`
  writes them into its copy of the source the same way, and `check-deps.js`
  takes a `#generated/` import as the build's.
* **Loading.** `FlanModules` (private to `@this/flan-exec`) parses, checks,
  and prepares a module once per process: it parses the text as a module
  (`FlanParser.parseModule()`), with the path `<scheme>:<name>` in its
  spans; checks that it names nothing from outside
  itself (`FreeVariables.of()`, which counts what it imports as bound); and
  prepares it (with the private `FlanRuntime`) against the built-in `core:`
  sources alone and the standard intrinsics (`ImportSources.CORE`). If the
  module imports something which another module makes (a member which is not
  built into the other's source, or, from the naked `core:`, the record of the
  other's source), that import is left out of the program it prepares, so that
  the name is free there. The other module is prepared first. That preparation
  is given the chain of the modules whose preparation is under way, so that an
  import from one of those, which is a cycle, is found then. A module importing
  its own source is left with the source's built-in members. It evaluates a
  module once per vat, in the vat's global environment with the names left out
  bound to what the vat's own of the other modules give (each made first, if it
  is not yet), so that its functions are the vat's own; its result is the record
  of its exports (above). What it prepares holds nothing of any vat's: the
  values of the imports it keeps are built-in members, the same in every vat;
  its `Intrinsics` nodes are the standard set, which behaves as a vat's copy
  does except for `iota()` and `exit`, which a module does not use; and what the
  module makes when it is evaluated (functions, classes) takes its `iota` from
  the environment it runs in, the vat's next numbers when it is evaluated. A
  `Vat` has one `FlanModules`, of both schemes, whose modules import from both;
  it adds the set of `core:` to its import resolution
  (`ImportSources.withCoreModules()`), which serves
  <code>core:<i>name</i></code> from it, the module's record joined to the
  built-in one (a module may not export a built-in name), and the naked
  `core:` with each such source, each made only as its name is looked up
  there (`FlanModules`' stand-in for the naked record), so that an import
  from the naked `core:` evaluates only the modules of the names it
  imports; and, if the resolution it is handed is of
  system Flan (`ImportSources.SYSTEM`), the set of `sys:`
  (`ImportSources.withSysModules()`), which serves
  <code>sys:<i>name</i></code>. Flan is evaluated only in vats, so a resolution
  which a host makes, and hands a vat, has only the built-in members.
* **The implementation's use.** `SystemFlan.module(name)` gives an internal
  module's record, and `SystemFlan.coreSource(name)` a `core:` source's,
  read through one vat of system Flan of `SystemFlan`'s own, made the
  first time, which has no capabilities. What a module makes stays in that
  vat: the tools call its functions and convert what they give back, and
  nothing of it reaches a program's vat.
* **Calling.** `SystemFlan.call(module, function, args, keywords)` converts
  plain JS values to Fabric values and back: a boolean, an integer, a
  string, a registered JS symbol (`Symbol.for('auto')` for `@auto`), and a
  plain object for a record.
* **Failures.** A module is the implementation's own code, so one which
  fails to load, or a function of one which fails, is a bug:
  `FlanInternalError.systemFlan()`.
* **Programs.** The system programs, in `src/flan-system/programs/`, are
  written into the built `@this/flan-system` as `generated/programs.js`
  (the same generator, which takes a directory that is not there as one of
  no programs). A system program is an ordinary program declaring `main(grant)`,
  as `vats.make` takes one, whose argument is what the host hands it, a record.
  `SystemFlan.program(name)` parses it once per process and checks that it
  declares `main` (`VatMains.declaresMain()`); `SystemFlan.makeProgram(name)`
  makes a vat of it with `VatMaker.SYSTEM`, which makes vats of system Flan (so
  the program may import the `sys:` sources), for a host (`forHost`), as a tool
  makes its user's program's; and `SystemFlan.runProgram(name, grant)` calls the
  vat as `fvi` calls its user's: `init([grant])`, which gives the face as a
  forwarder, and then the face's `run()` through it. The grant holds the
  program's data, as `options`, and the capabilities the host gives that
  program, and the program is given nothing else. A program which fails to
  parse, does not declare `main`, or cannot be made into a vat is a bug,
  `FlanInternalError.systemFlanProgram()`; an error of its initialization or its
  run reaches the host as an `Error` made again in the host's vat (or
  `VatEnded`), as a user's program's does, since a program may run a user's
  program (as `fvi`'s does).
* **`fvi`.** `fvi` is the system program `fviMain`, except for what only an
  implementation can do, which the `README.md` of `src/flan-system/` specifies
  ("What a host does for `fviMain`"). In the JS, that is two classes of
  `@this/fvi`: `FviHost`, which makes the grant, runs the program, and reports
  an error which the program cannot; and `RunOutput`, which has the rules for
  what is written to stdout, stderr, and the result file, and does the work of
  `openResultFile()`, `setStreamDefaults()`, and `endPartialLine()`. The writes
  to stdout and stderr themselves, and what one which fails means, are
  `StandardStreams`', which `flan` uses too. The palette of a program's stream
  is chosen by `RunOutput` when a value first needs it, and not by `fviMain`,
  since it is the user's program which prints that value: `fviMain` hands over
  one for each color mode if the terminal is still to be asked for its
  background.

The conformance suite runs the internal modules' functions directly through
each implementation's `flan` (`conformance/flan/systemFlan/`): the harness
puts a copy of `src/flan-system/` in each case's working directory, and a
case wraps a module's text in a function and calls it, so the same cases check
every implementation's evaluation of the same source. A `core:` module's cases
(`conformance/flan/coreOptions/`) import its source, as a program does.

## Hashing

Every value hashes (`.hash()`), but in the JS, the base class cannot import the
hasher any more than it can import `FabricString`: the hasher walks every
concrete type. So `BaseFabricValue` keeps a registry of hash algorithm classes
by name, and `hash()` looks the implementation up there. Registration is
explicit, as the [JavaScript
guidelines](./coding-guidelines/javascript.md#packages) require: `Flan.init()`,
in the umbrella package, registers Flan's `Fid1` (from `@this/hash-fid1`),
`FlanHash` (from `@this/hash-flan`), and `HashSha256` (from
`@this/hash-sha256`), and is also where a program hooks up an algorithm of its
own, by listing it in the `hashAlgorithms` option. `HASH_ALGORITHMS` on the base
reports what is registered. There is no default algorithm: `.hash()` always
names one. `Fid1` digests the byte stream with one SHA-256 context, as the
format calls for, feeding the bytes to the hasher as its walk of the value goes
(through `ByteSink`, which batches small pieces); only `Fid1.streamOf()` builds
the stream whole, so that tests can compare bytes, not just digests.

The digest itself is `@this/sha256`'s, which loads only the implementation it
chooses and has no top-level `await` anywhere (see "Runtime neutrality" in
the [JavaScript guidelines](./coding-guidelines/javascript.md#runtime-neutrality)).
Under Node, `NodeHasher` gets `node:crypto` synchronously from
`process.getBuiltinModule()`, so `Sha256` makes its choice as it loads and
hashing works at once. Elsewhere `Sha256.init()` imports the Noble fallback;
`Flan.init()` calls it and returns its promise, which a program awaits
before hashing. `Sha256.digest()` stays synchronous either way.

## Error messages

The text of every language-level error (syntax, AST, and access) is specified in the
manual, `docs/flan/errors.md`, down to the character, including where a
syntax error is located. The conformance suite checks the texts: the cases whose
commands must fail state the expected message on stderr. So another
implementation copies the catalog rather than inventing its own wording, and its
error classes report stable names (`FlanError`, `FlanSyntaxError`,
`FlanAstError`, `FlanRuntimeError` in JS, where each class holds its name as a
literal so that bundling cannot change it).

A runtime error's message describes the operation that failed in the
desugared program, such as a method argument which produces `void`, rather than
the source form it came from, such as an array element. The location, a span of
the source, is what connects the message to what was written. So a message does
not depend on the source form, and the AST stays the plain desugared form.

An error's location depends only on what any implementation can be expected to
know at run time, even one which translates the program to a bytecode. That is
the position of each call, but not which piece of its text each argument's value
came from. So an error which a built-in method finds, such as one about a wrong
argument, is located at the call. The message is then what says which argument
is wrong, in the method's own terms: by its number, by its keyword, or as
`interpolate` does, by the number of the template's hole. A new message of a
built-in is worded so that it is clear at the whole call. What is wrong before
the method begins, such as an argument which produces `void`, is located where it
is, since the caller finds it while it evaluates that very part.

## Errors as values

How the JS implementation carries errors a program can catch (see the
manual's `try` and `throw`).

* **An error** is an object of `FabricError` (`std-core`), the class
  `Error`: its `problem` (a pickle), `cause`, and stack. Out of a program's
  evaluation, in JS, an error travels as a `FlanRuntimeError` which carries
  it (`value`), with the problem's message and the span of the stack's first
  frame which is not built in: so a host reports an uncaught error as any
  runtime error, and the
  carrier is made once per error (`FabricError#carrier`), so that throwing
  one again throws the same JS error.
* **The stack** is captured when an error is made, from a chain of
  activations (`flan-exec`'s `Frames`): each call of a Flan function pushes a
  small frame record (its name, its call site, its caller) on entry and pops
  it on exit, in a `try`/`finally` in the function's body; and each call
  (`CallExec`, `ApplyExec`, `SendExec`) records its `CallSite`, made with the
  node, just before it calls, for
  the callee to take as its call site. A class statement does so before each
  static constructor it calls. A constructor simple enough to run with no
  function made (`ClassExec`'s `SimpleConstructor`) pushes a frame just the
  same, since one shows in a stack whatever the constructor does, but for one
  which could not: one which only assigns constants, and does not call a
  superclass's constructor. A `super()` which the parser wrote in has no span,
  so its call site is the constructor's. The pop restores the call site too, for
  a native method which calls a Flan function more than once (`map`'s callback
  has `map`'s call as its call site each time). Capture walks the chain, copying
  each frame's span and name; the `stack` value is made from those on first
  read. A chain ends at a frame the host called (no call site), or one which a
  program's desugaring called to run the program's own code, which its site
  records (`CallSite.isOutermost`; `VatMains` gives the call, and the `IotaPlan`
  tells `Translator` which it is). A missing span does not end a chain, since a
  program's own AST may leave spans out. Host entries (`PreparedExpression`, a
  top-level program's run) start from an empty chain and restore what they
  found. The cost on every call is one small object, a few stores, and the
  `try`/`finally`; measured, the recursion depth of the deepest shape fell by
  about 2% (365 to 359 calls), and the simplest's by about 6% (1203 to 1125).
* **Which vat a stack is of** matters to a host, since it has only the texts of
  the program which it runs, and a vat which that makes can have sources with
  the same paths. So an error made again in another vat records which vat its
  stack is of (`FabricError#stackVat`, and `stack_vat` of the Rust's
  `ErrorObject`), and keeps that in each vat after. So does the cause of a
  `VatEnded`, whose stack is the ended vat's. A host asks `Vat#hasStackOf()`
  before it uses a text. (In the Rust, `ErrorObject::format_uncaught()` checks.)
  No program can observe the record. A stack which a program gives an error is
  only data, so it counts as one of that program's vat. If the program copied it
  from an error of another vat, a report can have lines of the wrong text.
  `fvi` needs none of this: its program isn't granted `vats`, and so an error
  which it reports is always one of that program's.
* **An error with no span** is given one as it leaves each part of the program
  (`FlanRuntimeError.withSpan()`), innermost first. So one in a part with no
  span has that of the nearest part around it, up to the program's own. A part
  which `Translator` fuses with the one around it (the message of a call, a
  list of arguments, or a block of a simple constructor, say) has nothing made
  for it, so what was directly in it is given its span instead (`LocatedExec`,
  as a program's body is), where that has none. An `Error` is made of the error
  on its way out of a function, or at a `try`, and after that, nothing would
  locate it. So functions and `try`s are themselves given the nearest span,
  their own or that of what is around them. `Translator` finds it as it makes
  them (`FlanAst.nearestSpansOf()`). That takes a walk of the tree the first
  time that one of them has no span, which never happens in what a parse gives.
  The functions which the desugaring of a top-level program adds still have no
  span (`IotaPlan.isUnlocated()`), since they are not in its text.
* **The frames of built-ins** cost a call nothing but its `CallSite`, which has
  the method's name beside the span, and a store which clears the recorded site
  before the call's parts are evaluated. A built-in pushes no frame. Instead:
  * As an error with no span leaves a call (`Frames.errorOfCall()`), it's given
    the frame of the built-in with the span. If the site recorded is not the
    call's, the call was not made yet, so the error is the caller's own and has
    no such frame. If the problem is one about how a call was made
    (`ProblemCatalog.isOfCall()`), it has none either, since some built-ins
    check their own counts and keywords, and a program must not be able to
    observe which ones do.
  * A built-in which is about to call a program's code reports that first
    (`FabricObject.noteCallback()`, which `Frames` registers itself for, as
    `data-model` can't depend on it). That replaces the recorded site with one
    which has the built-in's frame, for the callee to take. Most do it by
    `FabricObject.callerForArg()`; the others are the operators, `as`, a
    template's `map`, and the guards of `core:guards`. A guard which checks an
    argument is not what the call site calls, so the check sets a flag
    (`Frames.state.isCheckingArg`), rather than making a site for each check.
  * A built-in function's error is given the function's name and source where it
    is reworded (`forFunction()`), since the call's method is only `op ()`.
  * An activation of system Flan is distinguished from a program's by its maker
    of `iota`s, which belongs to no vat. An error which ends the run is never
    made into an `Error`, so it's given the location of the first other frame as
    it leaves such a function (`FlanRuntimeError.relocated()`).
* **Construction** (`new C(args)`, the class's method `op new`) is
  `FabricClass`'s member `_model_op new`, which takes any arguments and
  keyword arguments and calls the constructor registered for the class
  (`FabricClass.registerConstructor()`), or fails as not constructable when
  there is none. A constructor needs the state of the evaluation (the vat's
  identities, the stack), which `data-model` does not hold, so the language
  runtime registers the built-in ones: `ErrorValues` registers `Error`'s,
  which makes the error by `ErrorValues.makeError()`, as a `throw` of a pickle
  does too; and `Frames` registers its vat-factory lookup with
  `FabricGuards.registerIotaFactory()` so `core:guards`' constructors mint
  `Guard` `iota`s from the calling vat without `std-core` depending on
  `flan-exec`. The vat being evaluated in is in the dynamic state beside the
  chain of activations: each frame records its function's vat's identity
  factory, and a host's entry sets the one for the top of the program
  (`Frames.state.iotaFactory`, restored after), so
  `Frames.iotaFactoryElseNull()` gives the one a native method constructs
  with. A `new` of a value which is not a class reaches `MethodCaller`'s
  report of a missing method, which words it for `new` (the form `new`); so
  does a call of `op instanceof from` of one (which a forwarder's
  `instanceof` sends), worded for `instanceof`.
* **A system problem** is a `FlanRuntimeError` made by
  `FlanRuntimeError.ofProblem(name, facts)`, whose message the problem catalog
  (`error`'s `ProblemCatalog`) renders. Only the catalog has the wording, and
  `core:errors`' `messageOf()` renders with it too. Such an error becomes an
  `Error` (`flan-exec`'s `ErrorValues.carrierOf()`) on its way out of the Flan
  function it arose in, or at the `try` it reaches first, whichever comes first,
  its stack captured there, so that its first frame is where it arose. One left
  at the top of a program, uncaught, stays as it was raised, with the same
  message.
* **A problem's facts** are plain JS values, typed by the catalog: each of a
  problem's payload fields has a kind (`int`, `symbol`, `string`,
  `symbols`, or `boolean`) and may be optional. `ErrorValues.problemValueOf()`
  makes the payload from the facts by those kinds (leaving an absent one
  out), and `FabricError.messageOf()` reads them back the same way, so a
  problem renders the same from the error the runtime raised and from its
  value. A name fact is the bare name; a template writes a method's or a
  getter's name as Flan does after a `.` (`@this/text-syntax`'s
  `IdentifierUtil.nameTextOf()`, below the error classes for that reason),
  quoted when it is not an identifier, and shows any other name, key, or
  word as a message shows a string (`MessageText.contentOf()`), and a phrase
  or a reference as it is but for the characters which are not graphic
  (`MessageText.visibleOf()`), as the manual's "Quoting in messages" states;
  the factories of syntax and AST errors show what they quote the same way.
  A variable's name, which only a layer with Flan's reserved words can write
  as a reference to it (`flan-ast`'s `VarRef.referenceTextOf()`), is a fact
  of a problem as that reference, a `string`. An error reworded for a built-in
  function (`forFunction()`, which makes the problem's `callee` `@function`)
  keeps its problem.
* **A syntax error raised at run time** (by a data format's `parse` or `read`)
  stays a `FlanSyntaxError`, its message composed as every syntax error's is.
  The data format adds its name on the way out
  (`FabricDataFormat#_prot_inFormat()`, `FlanSyntaxError.withFormat()`), and
  `ErrorValues.carrierOf()` makes it an `Error` at the same points as a
  system problem, of the problem `NotWellFormed` (the format's name, the
  message without its location, and the path, line, and column), its first
  frame the call which raised it. The error carries that call's span
  (`FlanSyntaxError#callSpan`), put on it where a runtime error's own span is
  (`FlanRuntimeError.withSpan()`, by the innermost expression the error leaves),
  so the program may make other calls before the `Error` is made (in a
  `finally`, say). The call site which the innermost activation recorded last
  cannot be used for this, since those calls replace it. The catalog marks
  `NotWellFormed` as carrying its own location
  (`ProblemCatalog.isSelfLocated()`), so the carrier has no span, and when it is
  uncaught, a host reports only its message.
* **An error past a limit** ends the run: the catalog marks its problems
  (`ProblemCatalog.endsRun()`: `ArrayTooLong`, `BlobTooLong`,
  `ComparedTooDeep`, `IntTooLarge`, `TextTooLong`, `WrittenTooDeep`,
  `WrittenTooLong`), and the
  syntax errors past a limit carry `FlanSyntaxError#endsRun` (set by their
  factories, kept by `withFormat()`). `ErrorValues.endsRun()` identifies them,
  and `carrierOf()` makes no `Error` of one, so it passes through every `try`.
* **`try`** (`TryExec`) catches only a JS error which carries an `Error` (or
  a system problem, or a syntax error raised as the program runs, which it
  makes one of): breakers' signals and every other error pass through. Its
  `finally` runs after the body (and the handler), whatever they did, except
  when what is passing ends the vat (`ErrorValues.endsVat()`: an error which
  ends the run, a failure of the engine, or any other error of which no
  `Error` is made, but not a breaker's escape): then neither the handler nor
  the `finally` runs, and the error goes straight on, so that no more of the
  program runs once the run is ending. Nothing else runs program code as an
  error unwinds: the JS `finally` clauses on the way (frame and breaker
  bookkeeping, the runners' output flushing and file closing) are the
  host's own.

## Whole writes

A value printed with incremental writes off (`incrementalWrites: false`, or
`fvi --incremental-writes=off`, the default when the output is not a
terminal) is made whole, with its trailing newline, and then written in a
single write. An implementation must not split that write into several, not
even to save memory: holding the whole text, and joining its pieces into one
string, is the accepted price of the write being one unit. What the operating
system makes of it is outside the contract: POSIX keeps a [write to a
pipe](https://pubs.opengroup.org/onlinepubs/9799919799/functions/write.html) of
up to `PIPE_BUF` bytes from being mixed with what others write there, but a
reader may still get it in several pieces. The implementation's part is to make
one write. (The one exception is forced by the engine: in JS, a text exactly as
long as a string can be has no room for the newline, which then follows in a
second write.) A value that cannot be written in the format writes nothing. With
incremental writes on, the text is written in pieces as it is made, and a
failure partway leaves what was written before it.

## Names a desugaring makes

A name that a desugaring makes up to sit beside the program's own names (a
renamed argument, a synthesized argument, a temporary) is chosen so that it is
not one the text uses. It is not enough for it not to be an identifier, since
<code>#ident("<i>text</i>")</code> can denote any name. Each parser collects the
names the relevant text uses (references, declarations, and arguments,
nested functions included) and takes a base name plus the first suffix not
among them, as the renaming of a constructor's arguments does (`arg x`,
then `arg x 2`; see [desugaring](../flan/desugaring.md#classes)). A
desugaring that makes up a name has a conformance case whose text writes the
made-up name with `#ident`.

The rules for a program's own bindings also apply to a binding a desugaring
makes: the check of [unused bindings](../flan/declarations.md#unused-bindings),
for one, counts it as any other, so the desugaring makes sure the code it writes
reads it. No analysis distinguishes a made-up name. It could not do so by the
name's form, since a name the text writes can have any form. Nor could it by a
mark, since an AST read as data is checked as the parse it came from was, and
has no record of which names were made up.

The fixed names of a desugaring's own bindings (`break return`, `break
break`, `class this`, and the like) are internals: the manual states the
desugaring plainly, and the names are such that no ordinary declaration can
collide with them. A program that reaches one deliberately, by `#ident` or by a
hand-built AST, gets whatever results from what it did; no reservation, check,
or special error stops it, since the only code it can harm is its own.
Protection belongs where ordinary code could have the problem by accident, or
where the harm reaches beyond the program's own behavior.

## Coercion: syntax, not methods

A method called directly does not bundle automatic coercion: `concat`
takes arrays, `overlay` takes records, and a call's arguments and keyword
arguments must already be an array and a record; anything else is the
method's (or the node's) type error. Where syntax implies a coercion, the syntax
itself does it, and is desugared to a call of the intrinsics: a spread `...x` is
`intrinsics."infix as"(x, intrinsics.Array)` (or `intrinsics.Record`) before the method takes
it, as `x as T` is `intrinsics."infix as"(x, T)`. So an evaluation's
intrinsics govern every coercion its program's syntax implies, and a
method means the same however it is reached.

## Parsers

This section is about the JavaScript implementation.

Parsers are hand-written recursive descent over tokens, with no parser
generator (so no codegen step in the build and no runtime dependency). Input
arrives incrementally, from stdin, a pipe, a socket, or a file read in chunks,
so nothing in the parsing stack depends on having the whole text in memory or
on moving to an arbitrary position in it: the character stream has no getter
for the whole text and no setter for its position, a tokenizer takes a token's
text as it scans, and the parser's lookahead at each decision point is a token
or two. The exception is the text of a program, which is read whole before it is
parsed: `FlanParser` takes it as one string, which `SourceText` keeps for the
spans of the nodes. The JS implementation (the `@this/lexer` package for the
stream, tokens, and tokenizer base; `@this/fval-syntax` for FVAL;
`@this/codec-fvj1` for the FVJ1 encoding's JSON reader) sets the pattern:

* A character stream (`CharStream`) over a source that delivers text
  incrementally (a string, or an iterator of chunks): consumption in order,
  bounded lookahead (two characters is all FVAL's grammar needs, and ten is
  what Flan's sign before `infinity` needs; the stream pulls no more than a
  lookup asks for, so that it does not wait for more text when the text
  ends right after a value), runs scanned
  by sticky regular expressions, marks for rewinding and for reading back the
  text consumed since, and a buffer that lets go of text as it pulls the next
  chunk. The stream holds text that a mark or the current token still needs
  as the chunks it came in, not joined into the buffer, and a token's runs and
  text are made of pieces of those chunks, so that a token of millions of
  characters reads in time and memory in proportion to its length; the
  string tokenizers likewise assemble a value with many escapes through a
  `TextBuilder`, which joins short pieces in batches. The stream tracks
  positions only; its locator works out lines and columns when an error needs
  them (see "Readers", below). The stream has no grammar code: the tokenizers
  handle whitespace and comments.
* Several tokenizers over that one stream, not one modal tokenizer: the ordinary
  one (`ValueTokenizer`: punctuation including the two-character `##`, numbers,
  strings, words, symbols), one for the digits of a `blob` or `hash` value in
  hex (`HexTokenizer`), one for them in base64 (`Base64UrlTokenizer`), and one
  for the contents of a string literal (`StringTokenizer`: runs, escapes,
  and the closing quote, so that a bad escape is reported at its
  backslash, and so that an interpolated expression can become one more kind of
  token within a string's context). The parser picks the tokenizer for its
  context, and a new lexical context gets a tokenizer of its own over the same
  stream, where that fits. A special-context tokenizer hands anything it does
  not recognize to the ordinary one, so that errors name a wrong token rather
  than a wrong character. Each token carries its source text and position, from
  which its location is worked out if an error needs it.
* `HexPayload` and `Base64UrlPayload` decode the digits of a `blob` or `hash`
  value run by run as the parser reads them, into a buffer of bytes, gathering
  no text; only for an error do they make the digits it quotes again, from the
  bytes and from a record of which digits were uppercase. After
  its first few runs, the parser has the payload's tokenizer read as many whole
  runs as the stream has buffered as one token (`nextRuns()`), so that a long
  payload in groups reads at nearly the speed of one unbroken run; a run the
  buffer cuts off, a comment, and anything not a digit are left to the
  token-at-a-time path, which reports every error as it always does.
* One place chooses a tokenizer by what follows a `#`: a digit begins a `blob`
  or `hash` value in hex, whose base `0x` is read from the text itself, and the
  word `base64` (one of the words that begin a form of their own, with `char`
  and `quant`) begins one in base64. The base chooses the tokenizer for what is
  inside the brackets. That tokenizer reads the first token there
  (`nextLead()`), whose first run takes in a `.` or `@` and what follows, as a
  tag may; a string is a tag, and a run is one if a `:` follows it (after any
  whitespace and comments, skipped at the character level), and is otherwise the
  first run of digits, read no further than it has been. So telling a hash from
  a `blob` takes one token of lookahead and reads no text twice, however long
  the first run. Beyond that, the parser reads tokens in order, with one-token
  lookahead (scan and rewind) in a few places, one of them the check that a
  pickle's tag begins right after its `#` (by the two tokens' positions).
* The value productions are `BaseValueParser`'s, shared by the two value
  grammars: FVAL1 (`Fval1Parser`, for which any tag outside the tag syntax is a
  syntax error) and Flan's literals (`LanguageValueParser`, which admits the
  broad tag forms, and which Flan's parser, `LanguageParser`, extends for
  expressions). They sit on a shared token-level base (`BaseParser`), which also
  implements the one rule for syntax errors: a wrong token present is reported
  as `Unexpected token ...; expected ...`, and the end of the text where
  something is required as `Expected ...`. The manual's errors page is the
  specification of the messages.
* Sharing code between FVAL1 and Flan serves both, but never at Flan's
  expense: where sharing would cost Flan a language feature or sensible
  source positions, Flan's code separates. So `BaseValueParser` keeps the
  positions of a compound literal's items, which Flan's AST gives as spans,
  only for a grammar which asks for them (`_impl_wantsItemPositions()`); FVAL1
  does not ask, and reads as fast as with no such option. If that ever cost
  FVAL1's reading measurably, Flan's compound literals would get a reader of
  their own.
* The two standard pickle tags are described in one place, `StandardPickleTag`
  (in `@this/standard-pickles`): the fields of the record payload each takes. It
  describes what is wrong with a payload as a `StandardPayloadProblem` (in
  `@this/error`) rather than throwing. Its user is the FVJ1 codec, which reads a
  state into such a pickle (reporting a problem as a syntax error, in the
  state's own terms) and writes the pickle as its state, reporting a payload the
  tag does not take as a runtime error.
* The four standard quant units are described in one place, `StandardQuantUnit`
  (in `@this/standard-pickles`): each unit, its FVJ1 tag, and the tag byte
  of its hash stream. Its users are the FVJ1 codec, which reads a unit's
  tagged state as a `quant` and writes such a `quant` (with an `int` value) as
  that state, and reports a pickle under the tag as a runtime error; and
  the `fid1` encoder, which feeds such a `quant` in the hash byte format's
  form of the unit's value, and any other `quant` as the format's
  unit-and-number value.
* The data model, the parsers, the FVAL1 writer, and Flan use neither
  description. They treat the standard tags as they do any other tags, and the
  standard units as they do any other units.

Lexical points worth knowing when writing another implementation:

* A number token is its sign, if it starts with one, and then a greedy scan
  over `[0-9A-Za-z_]` and each `.` which a digit directly follows (starting
  with a digit); and, where that much is a decimal number up to the `e` or
  `E` of an exponent and a sign follows, the sign and one more such scan. It
  is then classified, so `0x1e5` is a hex `int`, `1e5` is a float, and `1x`
  or `1.5x` is one bad token rather than two tokens, while `1.class` is `1`,
  `.`, and `class`. A sign is taken in those
  two places only, so any other ends the token: `1+1` and `1.5-3` are each
  two number tokens (two values, in a series), and `0x1e+5`, whose `e` is a
  digit, is `0x1e` and `+5`. In Flan, whose prefix operators include `+` and
  `-`, a sign starts a number token only directly before a number (a digit,
  or the word `infinity` or `nan`, which takes ten characters of lookahead
  to see), and is otherwise an operator's token. A
  malformed number is still a token; what error it produces depends on
  where it appears (a bad value, a bad record key).
* A word starts with a letter and may contain one `@` followed by more word
  characters, so a pickle tag with a version (`Abc@2`) is one token, and
  so is a record key with one; elsewhere such a word is simply not a valid
  keyword or identifier.
* In a tag's place, a word may also be hierarchical: each `.` that a word
  character follows continues it, so `a.b.C@2` is one token, while `a .b@2` and
  `a. b@2` are not. A tag's place is the token which begins right after `#`,
  with nothing between them, which the tokenizer notes itself, and a record
  key's (after `{` and after each `,` in a record) and a `quant`'s unit's, which
  the parser marks by calling `ValueTokenizer.expectTag()` just before reading
  the key or the unit. Either way the place is keyed by the token's position, so
  a peek and the read after it scan the token alike, and it lasts for that one
  token: the value after a key's `:` is read as usual. Since the place after a
  `#` is the position right after it, the token after text which the parser
  reads past the `#` itself (the base `0x` or `base64`, the word `char`,
  `quant`, or `hash`, a message's `.`) is not in a tag's place: in
  `#base64 a.b`, the token where the `[` is required is `a`, as in `#T@1 a.b` it
  is where the payload begins. Elsewhere a `.` after a word is its own token, as
  in an expression's getter call.
* A keyword followed directly by word characters (`truefalse`, `true_`) is one
  bad token; `true[1]` and `[1][2]` are two values.
* A symbol is one token, `@` immediately followed by its name; `@ florp` is
  an error at the character after the `@`.
* A pickle's `#` is a token of its own, and the tag must begin right
  after it, as a symbol's name must follow its `@`: `# Abc@1(1)` is an error
  just past the `#`. The token after the tag decides the payload's form: `(`
  for a payload in parentheses, `[` or `{` for an array or record written
  directly.
* A `/` begins nothing but a comment.

## Writers

This section is about the JavaScript implementation.

Every writer (FVAL1 in both forms, FVJ1, JSON, and `debug`) has three entry
points over one layout: `stringify()`, which returns plain text; `spans()`,
which returns the same text as a sequence of `Span`s (a `SpanKind` plus text)
for a renderer to style; and `write()`, which writes it into a sink the caller
gives. The layout code (indentation, line breaking, the bytes and hash payload
line lengths, record key order, string escaping, prefixes, and the FVJ1
encoding's tagged forms) is written once, and writes each piece of text with
its kind to an `IntfOutputSink`. The entry points differ only in the sink:

* `TextSink`, the plain path, appends each piece to a single string and
  ignores the kind. No `Span` is ever made, and the kind is a constant
  argument that costs nothing to pass.
* `SpanSink`, the styled path, makes each piece a `Span`. A line end is a
  newline span of its own followed by an indentation span, which is what lets
  a renderer wrap and border lines without parsing text.

* `TextPassSink` and `AnsiPassSink`, the incremental paths, which `write()`
  is given, pass the text on to a function as it is made, in batches of 65,536
  bytes of UTF-8, rather than collect it: `TextPassSink` as plain text, laid out
  as `TextSink` lays it out, and `AnsiPassSink` rendered. `TextBatcher` cuts the
  batches by their size alone, and not where a piece ends, so that they are the
  same as the Rust's, whose writers cut the text into other pieces.

So the choice of styling is made once, at the start of an operation, and the
paths cannot disagree about layout. `fvi` makes the same choice once per
write: for a text made whole, without color it calls `stringify()`, and with it,
`spans()` and the renderer; incrementally (`--incremental-writes=on`), it calls
`write()` with a `TextPassSink` or an `AnsiPassSink` whose function writes to
stdout.

The renderer has one rendering path, a line at a time: the private
`AnsiRendering` takes each span's text into the line in progress, and when a
line ends, wraps it and renders its pieces (padding, border) and passes them
on. `AnsiRenderer.render()` runs one over a whole value's spans and joins
what it passes on; `AnsiPassSink` runs one as the writer makes the text. So a
value rendered incrementally comes out byte for byte as it does whole: the
unit tests check that over seeded random values in every write format, at
widths from 50 through 200, in `fvi`'s palettes resolved for each color
depth, and over the conformance suite.

The `debug` writer makes a walk of the whole value before it writes the first
object in it (`ObjectWalk`, in `@this/codec-debug`), since whether an object has
a label depends on what comes after it. `Fval1Writer` takes from the walk the
set of the objects to label, and the state of each object to show with one. It
numbers the labels itself, as it writes them. A value with no object in it has
no walk, and costs nothing more to write.

* The writer takes each object's state from the walk and does not read it again.
  The function which an incremental sink writes with is the host's, and could
  run code of the program's which changes an object. Were the state read twice,
  an object could then lead back to itself in what is written and not in what
  was walked, and the text would not end.
* The walk goes in the order of the text, and within the limits past which the
  text is cut short, so that it does not find an object which is cut from the
  text. It works out what is cut by itself, by the same rules as the writer, so
  a change to either is a change to both.
* The walk keeps what it has still to visit in memory, so it reaches any depth,
  though the writer, which is recursive, does not.
* The walk opens an array, record, pickle, or message again only while it has
  not opened it twice at that depth or less, which is enough to find that what
  is in it comes up more than once. (With no limit on depth, that is twice in
  all.) The writer writes one out at every place it is in, so the text of a
  small value whose parts are shared many times over can be longer than any
  string. The writer is stopped, at the limit on the text. The walk writes
  nothing, so it has no such limit to stop it, and takes time in proportion to
  the size of the value instead.

The limits on the whole text (`maxText` and `maxLines`) are not the writer's.
The writer is given a `LimitSink` around the sink it would have had, which
counts what it passes on, and at a limit calls a breaker: a function which
throws a signal of that write's own, which `DebugStringifier` catches around the
whole write. So the writer has no check for it, FVAL1 pays nothing, and no more
of a long text is made than is written. The sink is before any renderer, so what
is cut does not depend on the style or the width, and a style is never left
open.

A few measurements (with `scripts/dev-bench`) settled the details:

* Appending with `+=` is faster than collecting pieces in an array and joining
  them, even counting the flattening of the resulting string; V8 builds the
  string as a rope. (Joining in batches of a thousand measured 30 to 80 percent
  slower on every document.) The exception is a long `blob` or hash
  payload in indented form, whose groups of eight digits would each cost a
  string node of several times their size: the writer hands its digits to
  the sink a slice of lines at a time (`emitLines()`), and `TextSink` lays a
  slice out in a buffer of bytes and decodes it as one string, while
  `SpanSink` makes the same spans as piece-by-piece writing would.
* A rope costs V8 a node of 32 bytes per piece until the string is read: for the
  text of a large value of small parts, 10 to 12 bytes per character. So
  `TextSink` folds its text as it goes: once the part appended since the last
  fold has about 128 Ki code units, it reads a character of that part, which
  makes V8 flatten it into one string, a chunk, and appends the chunk to those
  before it. A long text is then held at about a byte per character (for text in
  Latin-1; two otherwise). Against appending without folding, the record-heavy
  documents write up to 38 percent faster, since the collector has a chunk to
  keep rather than many nodes, and a text made mostly of long strings, which
  costs few nodes anyway, is copied once more and writes 1 to 4 percent slower.
  A chunk of that length is one V8 allocates outside its young generation, so
  that the collector does not copy it: with chunks of 16 Ki, the record-heavy
  documents wrote up to 40 percent slower. The comparison that finds a full tail
  is the one that finds a piece that would make the text too long (and throws),
  so the text of a small value, which never reaches a fold, costs what its
  appends do.
* The benchmark consumes each writer's result by reading its last
  character, and keeps what it reads: an optimizing compiler drops a read
  whose result is unused, and with it the flattening, whose cost the
  measurement would then leave out.
* The sink's method calls cost little: an FVJ1 writer that concatenated
  directly, with no sink, was faster by less than a tenth, which is about
  the benchmark's run-to-run variation.
* The writers encode a `blob` value from its own buffer
  (`_unsafe_borrowBuffer()`) rather than from a copy, unless it is in more than
  one piece. On the `binary` bench
  document, indented FVAL1 writing measured about 12 percent slower that way
  in-process at the engine's default young-generation size, and 6 to 10
  percent faster at 8 or 64 MiB, with the same number of collections but
  costlier ones; through `fvi` it is no slower. That is the collector's
  timing on that document, not a cost of the borrow, so nothing is shaped
  around it.
* String escaping checks a string with one regular expression first, and
  escapes (with a global `replace()`) only a string that needs it. Under the
  `u` flag, `\p{Cs}` matches exactly the unpaired surrogates, so the
  expression stays short.

## Readers

This section is about the JavaScript implementation.

Every reader (FVAL1, FVJ1, JSON, and JSONC) reads well-formed text the same
way, with the same code, whatever error detail a caller requests; the
`errors` read option (`located`, the default, or `minimal`) changes only
what a syntax error carries. The design goal: no position
tracking and no per-token bookkeeping that only errors need, while keeping
the errors the manual specifies, to the character, for those who want them.

* **Positions, not locations.** The stream counts nothing as it reads; it holds
  the absolute position (in UTF-16 code units) and nothing else. A token, a
  mark, and a JSON node hold a position (a node, through its first token), and
  an error asks the stream for the location of one (`locationAt()`), which the
  stream's locator works out. That is the one place the two modes differ:
  `LineColumnLocator` (located) counts lines and columns from a point it has
  recorded, and `MinimalLocator` (minimal) returns no location (`null`). Nothing
  in a tokenizer or a grammar asks for a location except to make an error, and
  no grammar code can tell which locator it has.
* **What the located mode keeps.** To count from a known point, the locator
  keeps the text of the current top-level value that the stream's buffer has
  let go of, and counts (once) and drops the text before the value. The
  document level marks the value boundary (`beginValue()`, which it calls
  before reading each value, and which also numbers the values for the
  errors). So in a stream of values, memory is bounded by the longest value,
  and a value of several chunks takes memory for its own text; the minimal mode
  keeps only the buffer, which is bounded by a chunk plus the longest token. For
  text given as one string, the stream lets go of nothing, and the locator
  counts nothing until an error needs a location. As it then counts, it keeps
  the count at every 4096th character, and counts to the next location from the
  last of those before it. So the many errors which a check of a long program
  can have take time in proportion to its text, not to the text for each error.
  An error which has a span in place of a location, such as that of an unbound
  variable, is located by the host. It uses one `LineLocator` for all of the
  errors in a text, which does the same with a span's indexes in code points.
* **Errors are the same errors.** Since the same code finds a problem either
  way, the message is the same; the located error prefixes it with
  <code><i>path</i>:<i>line</i>:<i>column</i>: </code>, as the manual's errors
  page specifies, and the minimal one does not. Both carry the index of the
  value being read when the document level was reading (`valueIndex`). The
  located mode's extra work on an error is the counting, over the text of the
  value, with one exception: the parser finds a duplicate key in an FVAL1 record
  literal only at the record's `}` (a record with fewer properties than were
  written), keeping no key positions along the way, so the located mode reads
  the record's text again from its `{` (`CharStream.retainedTextFrom()`, the
  text the locator keeps anyway) with a fresh parser to find the repeated key's
  position; the minimal mode, which has no position to report, skips that.
  A unit test reads every input of the conformance suite both ways, whole
  and one character at a time, and checks the errors agree.
* **Where the time goes.** Runs (whitespace, word and number characters,
  string contents, comments) are each one sticky regex match; a token's
  start is a position the stream pins without a mark; string literals are
  read in runs without making tokens; and JSON nodes share an empty array
  rather than allocating two each. The bookkeeping this leaves out is where
  profiles put most of a reader's time: measured with `scripts/dev-bench`, a
  reader that counts lines and columns per character, copies and freezes a
  location into each token, takes a mark (a frozen object, tracked in a set)
  for every token and every run, and reads a string as a token per run is
  three to four times slower than either mode on the structured documents,
  and about thirty times slower on long strings.
* **UTF-8.** `fvi` decodes input bytes as it reads, in 64 KiB chunks, with
  `Utf8Decoder`, whose own scan (about 70 MB/s) would add a third again to
  the time of reading a file. Where
  the host has `TextDecoder` (about 1.3 GB/s here), `Utf8Decoder` decodes
  each chunk with it in its `fatal` mode (the same well-formedness rule), and
  runs its own scan only to find where a problem is. The decoder counts no
  lines or columns: an invalid sequence stops it, after the text before the
  sequence, and the code that reports the error counts that text then (a
  program file's text, which the tool gathers anyway; a `blob`, decoded
  whole) or has a count of its own (a stream reader, from the stream's
  location). The decoding is not fused into the character stream: the host
  decoder is far faster than a scanner written in JavaScript could be.
* **Input streams.** `FabricInputStream` holds its mutable state (its
  `ByteSource`, byte buffer, and closed state) in `InputStreamState`, shared
  across streams remade in other vats via `FabricInputStream#remake()`. Plain
  streams read only bytes, with no mark state, no line/column counting, and no
  format-reading logic. When its buffer is empty and a caller asks `readSome()`
  for at least 64 KiB (as `RewindableState` does), `InputStreamState` reads
  straight from the source into the caller's buffer without double-buffering.
* **Rewindable input streams and format readers.** `RewindableState` (in
  `@this/std-core`) layers rewinding, `maxBytes` limits, and lazy line/column
  counting (`ByteTally`) outside `InputStreamState`. It pulls directly from the
  wrapped `InputStreamState` via `readSome()` (at most one underlying read,
  never blocking for a full block on terminals or pipes) into fixed-size 64 KiB
  blocks (keeping one recycled spare block while open), so replay finds any
  offset in O(1) arithmetic and releasing marks drops dead leading blocks in
  one `splice()`. Data formats (in `@this/std-builtins`) read through the
  public stream and mark methods (so `Forwarder`s work across vats, with
  rolling marks keeping memory bounded during a large value), with a same-vat
  shortcut over `RewindableState`'s blocks whose observable behavior matches
  the public path: `FormatReader` holds an active value parser series directly
  on itself (releasing chunks before `rewindFloor` and tallying them via
  `ByteTally#addText()` / `LineTally`), and `SeparatedStringReader` keeps its
  own `#owed` and `#afterCR` flags.

The remaining costs in reading are mostly the allocation of a token per
token and of the values themselves (each value frozen, per the coding
guidelines, and a record's keys sorted); FVJ1 and JSON also build a tree of
JSON nodes before decoding it.

## Tag validation

In the JS, the bounded regexes of `TagSyntax` (in `@this/util`) are the
definition of the tag syntaxes, and the record key check runs on every key read
and written, so two fast paths sit in front of them. Each may only give the
result the regexes would, and leaves to them anything it cannot decide.

* **The tokenizer flags identifiers.** `ValueTokenizer` scans a word's
  first run without `_`, so it determines, at no extra cost, whether the word
  is one run of letters and digits, and its length is how far the scan went.
  A `word` token records whether its text is an identifier (`Token`'s
  `isIdentifier`), and the parser takes an identifier token as a record key,
  an unquoted tag, or a symbol's name without testing its text (for a
  pickle tag in Flan, a syntax error without testing it). Only other
  words (dotted, versioned, with a `_`, or too long) reach `TagSyntax`.
* **A hand scanner decides common texts.** For callers that have only a string
  (the writers' key quoting and symbols, FVJ1's tag checks, the readers' other
  words), each predicate first makes one pass over the text's character codes.
  It decides a text that starts with a letter and has at most 49 characters,
  four components, and three version digits; within those bounds no limit of the
  syntaxes (ten components, 100 characters a component, ten version digits) can
  bind, so the structure alone decides, and the scanner's result is the
  regexes'. It reports that a text is not in a syntax only for a flaw which has
  nothing to do with a limit (an empty component, a leading digit, a bad
  version, a character outside the syntax), and a text that starts with a letter
  cannot be a whole-number key. A differential unit test checks its results
  against the regexes' on texts at every one of these edges.

Measured with interleaved runs against a build with the regexes alone: the
predicates are two to three times faster on short texts, and up to twice as
fast on long identifiers for the predicates whose regexes begin with the
prefixes (`isUnquoted`, `isTypeTag`); reading and writing FVAL1 records are a
few percent faster. The two predicates whose regexes begin with the
single-component alternative (`isTag`, `isUnquotedKey`) use the scanner only
for texts of up to ten characters, a cutoff measured on V8 alone; the
comment on `TagSyntax`'s `#MAX_FAST_TAG_LENGTH` gives the measurement, with
the engine's version.

## Interactive session

The JS's `FlanRepl` (in `@this/flan-cmd`) recognizes a session command when the
whole entry, with surrounding whitespace trimmed, is a single line matching
`/^\/([A-Za-z][A-Za-z0-9-]*)$/` (`/` followed by a name of ASCII letters,
digits, and `-`, starting with a letter). Anything else is passed to Flan.

This rule keeps session commands disjoint from future regular-expression
literals and from division: a regex literal must end with a closing `/` and
optional flags (so `/exit/` and `/exit/.test(s)` do not match, and a bare
`/exit` can never be a complete regex), and no Flan expression begins with `/`.
Keeping commands to a bare name preserves that separation; a future command
taking arguments would need separate thought because forms like `/load a/b`
are less clearly separated from regex syntax.

`@this/session-editor` edits and draws the entry, and `NodeRepl` (in
`@this/cli-node`) does the I/O. The editor is the project's own, not Node's
`node:repl`, since a line editor needs each character's display width, as
`String` specifies it, to know where the terminal has put what it wrote, and
Node's computes the width differently. Two rules keep the screen right:

* The editor always draws the whole entry as it is now, once for all the keys
  which came together, so that a drawing does not depend on how the entry came
  to be that way.
* A drawing never has more rows than the terminal has, since a row which has
  scrolled off the top can be neither reached nor removed.
