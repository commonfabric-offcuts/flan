Coding Guidelines
=================

Coding guidelines for this project. This is the authoritative record for
style, layout, and other details. Some of these decisions are arbitrary: the
point is that _consistency_ across the codebase is important and helps with
understanding and maintenance.

This page holds the rules that apply in every language. Beside it are the
guidelines for [JavaScript](./javascript.md), for [Rust](./rust.md), and for
[Flan](./flan.md) (the Flan in the system, the tests, and the manual), and
the conventions for documentation are in the
[documentation guidelines](../documentation-guidelines.md). An AI coding agent
working on the project also follows the [agent guidance](./agent-guidance.md),
which covers what applies to an agent and not to a human contributor.

## Points these guidelines do not cover

Where these guidelines do not cover a point, the conventions of
[`lactoserv`](https://github.com/danfuzz/lactoserv) and of the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project are consulted. If only
one of them covers the point, that is the convention. If both do and they
agree, that is the convention. A point on which they differ is settled
explicitly and then recorded in these guidelines. Consulting `labs` does not
adopt the rules from which this project departs deliberately; those are
listed under
[deliberate differences from `labs`](#deliberate-differences-from-labs).

The JavaScript style takes `lactoserv`'s as its base and moves toward `labs`'s
one point at a time, as each point comes up and is settled; until a point is
settled that way, the `lactoserv` form stands.

## Deliberate differences from `labs`

* **Versioned formats and tags.** The formats and tags carry version numbers
  (`fval1`, `fvj1`, `Bytes@1`), where `labs` designs formats and protocols
  without them: FVAL names a family of formats, of which
  [FVAL1](../../formats/fval1/README.md) is the current version, and
  the version every type tag carries is the data model's convention for
  evolving the agreement on a
  [`pickle`](../../../src/flan-system/skeletons/core/base/Pickle.flan) payload
  over time.
* **Timeouts, sleeps, retries, and polling.** `labs` has its code avoid all of
  them, other than certain waits in its tests. They are used here where the task
  calls for them: the deadline and the pauses with which `TerminalQuery` waits
  for the terminal's reply, and the pauses before `SyncIoUtil` retries a read or
  write for which a non-blocking descriptor reported `EAGAIN`.
* **Import maps and source layout.** A package here keeps the classes it
  exports in `export/` and its private classes in `private/`, one class per
  file, and a file imports a sibling through the package's import maps, as
  <code>#x/<i>Name</i></code> or <code>#p/<i>Name</i></code> (see
  [packages](./javascript.md#packages) in the JavaScript guidelines). This is
  `lactoserv`'s layout. `labs` lays a package out under `src/`, in directories
  by topic, exports several entry points through its `exports` map, and imports
  within a package by relative path. The layout here is the right one for this
  project: a file's path follows from its class's name and from whether the
  package exports it, and the dependency checker enforces the import forms.
* **`@override` rather than `@inheritDoc`.** An overriding method that needs
  no further comment has the doc comment `/** @override */` here (see
  [code comments](./javascript.md#code-comments) in the JavaScript
  guidelines). `labs`, written in TypeScript, marks an override with the
  `override` keyword and gives one that needs no further comment the doc
  comment `/** @inheritDoc */`. This project's types are TypeScript-style
  annotations in its JSDoc, and `@override` is the JSDoc tag for an override
  in that system: `scripts/dev-typecheck` reports an `@override` on a member
  that the base class does not declare.
* **<code>&#95;testing&#95;<i>name</i>()</code> rather than one testing
  accessor.** A member that exists only so that unit tests can break
  encapsulation is a method named <code>&#95;testing&#95;<i>name</i>()</code>,
  which only test files may call (see [prefixes](./javascript.md#prefixes) in
  the JavaScript guidelines). It is one of this project's family of member-name
  prefixes (`_impl_`, `_prot_`, `_model_`, `_unsafe_`, `_testing_`), of which
  `_impl_`, `_prot_`, and `_testing_` come from `lactoserv`. `labs` has no such
  family, and gives a class one getter for its tests, `accessForTestingOnly`,
  which its lint rule confines to test code. Here a prefix keeps the testing
  members consistent with the other members whose names state their use.
* **State held in instances, not passed between functions.** Here, code that
  works on some state over several steps is a class whose instances hold that
  state (see [object-oriented style
  first](./javascript.md#object-oriented-style-first) in the JavaScript
  guidelines). `labs` prefers a class that holds its state too, and also
  accepts a functional pattern, in which functions take the state as an
  argument.
* **An FVJ1 hole count as written.** The FVJ1 reader here takes a `/hole` count
  only as a positive integer in digits alone, and reads `2.0`, `2e0`, or
  `4294967295.0000001` there as a syntax error (see
  [FVJ1](../../formats/fvj1.md)). The `labs` specification states "a
  positive integer" (in [section
  3](../../../archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md#3-standard-type-encodings)
  of
  [`3-json-encoding.md`](../../../archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md))
  without stating its JSON form, and the `labs` decoder checks the number's
  value, so that it accepts those three.

## Priorities

* **Semantics first.** Each implementation is a prototype, there to get the
  semantics right; neither is meant to become a production engine. Clear,
  correct semantics and simple code come before speed and memory use.
  Performance still matters, as a route to code that is efficient by its
  structure (a better algorithm, less copying, fewer passes), and the benchmark
  guards and checks hold as they are. It does not justify code that trades
  clarity for speed or that encodes an engine's internals (see [engine-neutral
  code](#engine-neutral-code)). A limit or a cost of an implementation is stated
  plainly, with a guarantee set from the measured figures, rather than
  engineered away.
* **No compatibility obligations.** The project is experimental and has no
  consumers it must keep working. Names, shapes, formats, tags, and messages
  are changed in place, along with everything that refers to them, in the
  same change: no version bump for a changed format or tag, no alias for a
  renamed API, no deprecation path, and no caveat that a change breaks
  something.
* **Familiar where not innovating.** When the semantics of something
  ordinary are being designed (numeric edge cases, string methods,
  conventional operations), JavaScript's behavior is the default, unless
  the project has a stated reason to differ: `float`'s `.round()` breaks
  ties toward positive infinity, as `Math.round` does. Where Flan innovates
  deliberately (`void`, operator clusters, records' keys apart from their
  methods), its own design governs. A proposal that departs from
  JavaScript says so. This is a default for _designing_ semantics; filling
  a gap in what the manual states is different (see
  [syntax and options](#syntax-and-options)).

## File headers

Source files carry no copyright or license header comments, in any language.
The project's license is in [`LICENSE.md`](../../../LICENSE.md) at the top of
the repository, and covers every file, except for what is marked otherwise. Code
imported from elsewhere stays under its own license, and is marked with it: in
the comment that [attribution](#attribution) requires, or, for a whole package,
in the `license` field of its manifest.

## Attribution

Code copied or adapted from another source, or written with a specific
implementation in view and following its shape, carries a comment at the use
site naming that source (and its license, where known). Each package's
`README.md` lists its references: the specifications the code adheres to and the
projects it draws on, including the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project and `lactoserv`. So does
each manual page that relies on outside specifications.

What is adapted here from `lactoserv` is the work of Dan Bornstein, its author,
who licenses it here under this project's license. So a comment which credits
it says that, in place of naming `lactoserv`'s own license, which is Apache-2.0.
That does not cover anything in `lactoserv` by another author, which would be
here under Apache-2.0, and marked with it.

A package's References may also have a `### Possibly recalled` subsection. Each
bullet there, tagged `POSSIBLY-RECALLED:`, names a passage of the package that
resembles a known public implementation although no source was consulted in
writing it, and is open until the passage is either attributed at its use site
or found to be original (see
[possibly recalled code](./agent-guidance.md#possibly-recalled-code)).

## The project as it is, not as it was

Code, comments, error messages, tests, and documentation describe and serve
the project as it is. They do not argue with, guard against, explain, or
commemorate what it used to be: a reader has the current system in front of
them, and a check or a sentence that makes sense only against a superseded
design costs them effort and tells them nothing about what is there. The
project's history is recorded elsewhere: in commit messages, pull request
descriptions, and the historical records described below.

Instances of the rule:

* A retired syntax or option form gets no error message of its own. It is an
  unrecognized form, or a value of the wrong class, and gets exactly the error
  any other such input gets: if palette colors once written as bare integers
  are now written <code>xterm<i>N</i></code>, a bare integer is reported as any
  other malformed color is.
* No comment or documentation sentence states that something "used to be", "is
  no longer", "was renamed from", or "replaces" something else, or justifies a
  choice by contrast with a former one. "There is no `.payload`; the record is
  a spelling, not a part" means something only to a reader who remembers a
  `.payload`. Say what is there, and stop.
* When a term changes, the documentation simply uses the new term. It does not
  mention the old one, or explain why the old one is not used.
* No test asserts that an old member or an old behavior is absent.
  `expect('skip' in new CharStream(text)).toBe(false)` tests nothing that
  anyone relies on. Test what the code does: that an unsupported getter
  reports the runtime error, that a bad constructor argument throws the
  argument error.
* Documentation is forward-looking: see "Live documentation" in the
  [documentation guidelines](../documentation-guidelines.md#live-documentation).

The rule does not apply to two things. A historical record (the changelog's
entry for a past release, a dated log) is left as it was written; see
"Historical records" in the [documentation
guidelines](../documentation-guidelines.md#historical-records). And a
compatibility path the project deliberately supports is current behavior,
documented as such.

For comments, the `labs` project's `docs/development/code-comment-style.md`
("Not the code's own past") describes in more detail the forms this takes. Its
check applies here too: search the added lines of a change for `before|used
to|previously|no longer|formerly|the alternative|rather than the old`, and ask
of each hit whether it describes the system in the file or one that is gone.

## `TODO` comments

A `TODO` comment names the person responsible for it,
<code>TODO(<i>person</i>):</code>, and then states the fix, and what has to
become true before the fix can be made: `TODO(danfuzz): Remove the portable
decoder once every supported host decodes in fatal mode.` A `TODO` not written
that way is a lint error: ESLint's `local/tagged-todo` rule checks the
JavaScript, and `scripts/dev-lint` checks the Rust and the shell scripts the
same way. The form and the advice on the text are those of the `labs` project's
`docs/development/code-comment-style.md` ("Not a rollout plan").

## Self-contained text

Project text (code, comments, and documentation) is self-contained: it does
not refer to work-tracking items, logs, or notes kept outside the project,
since such a reference means nothing to a reader who has only the project.
Where a reader needs to know of pending or undecided work, the text states what
that work is, in words. The check: `grep -rniE '\bbl-[0-9]+'` over the project
finds nothing.

## Naming

* A file or directory name which names something in code (a class, a type, a
  binding, a method) matches that name's case and style, unless a tool or
  platform makes that infeasible: a class lives in
  <code><i>ClassName</i>.js</code>; the skeleton of a built-in class is in
  <code><i>ClassName</i>.flan</code>; a manual page about one such thing is
  named for it, as `IfAst.md` is for the AST type `IfAst`; and a conformance
  area is named in lowerCamel, a type's area for the type
  (`conformance/fvj1/standardPickleTags/`, not `standard-pickle-tags`). A name
  for a topic rather than for something in code (`templates.md`, `from-text.md`)
  is not under this rule. Where one of the project's own tools restricts names,
  the tool is loosened rather than the name mangled.
* Units are named in the singular, in every name that bears one: `day`, not
  `days`; `sec`, not `secs`.
* A data model type that wraps a single value exposes it through the getter
  `value`, written `.value`, not one named for its unit: on a type wrapping a count of days,
  `.value`, not `.day`, which reads as if it got something other than what
  the wrapper holds. A type of several parts (`hash`) has a getter per part
  instead.
* A field, argument, keyword argument, or property named for a thing which
  holds that thing's name, rather than the thing, is named
  <code><i>thing</i>Name</code>, so that it does not read as if it held the
  thing: a problem's `className` and `superclassName`, and its `formatName`
  (`@fval1`, where the data format itself is a value a program can hold); a
  `Class` AST node's `finalMethodNames`, beside its `instanceMethods`, which
  hold the methods; and `flanCode.parse()`'s `itemName:`, the name a
  top-level program's item is bound under, where `vat.run(item)` takes the
  item itself. Something which exists only as a name is named as itself: a
  pickle's `tag`, a record's or a keyword argument's `key`, a `quant`'s
  `unit`, a command-line `option`, an import's `namespace`.
* A function or method that makes a data value is named for the value, with
  the bare type noun: `pickle(tag, payload)`, not `newPickle()`, since two calls
  with the same arguments make equal values. `new…` is for operations whose
  every result has an identity of its own (as that of `intrinsics.iota()` does).
  `…Of` is for accessors, "the X of this" (`typeOf`), never for makers. `…From…`
  names conversions (`fooFromBar()`), as in each language's own guidelines.
* Whitespace is called "whitespace" in names, never "space"
  (`WhitespaceTokenizer`, `#whitespaceTokenizer`), since in `labs`, whose data
  model this project shares, a "space" is a concept of its own.

## Roles, not names

What a variable is for is never found by its name. What the language makes has a
node or a field which says what it is, and a name which a desugaring makes up is
fresh, and is never looked for.

Any string may be a name which a program declares, so a name says only which
variable is meant. Code which told a loop's breaker by the name it has, say,
would take a program's own variable of that name for one, and would be wrong of
that program in each place which did so. Nor does it help that no identifier is
such a name, as a program can write any name as `#ident(...)`, and an AST may
have been made by hand. The breakers of blocks, and what `this` and `class`
refer to, have a [`VarId`](../../flan/ast/VarIdAst.md) as their `id`, whose
`role` says what each is for. For names which are made up, see ["Names a
desugaring makes"](../implementation-notes.md#names-a-desugaring-makes).

## Syntax and options

The manual specifies the syntaxes, the semantics, and `fvi`'s options (see
"Where things are stated" in the
[documentation guidelines](../documentation-guidelines.md#where-things-are-stated)).
Its divergences from JSON, from JavaScript (collected, with their reasons, in
[differences from JavaScript and
TypeScript](../../flan/differences-from-javascript.md)), and from the
`labs` data model's `value-debug` rendering are deliberate, so resemblance to
one of them is never by itself a reason for a change; and where the manual
does not cover a point or contradicts itself, an implementer does not fill
the gap with the
JSON or JavaScript answer: the question is settled on its own terms, and the
answer goes into the manual. (When that settling designs something ordinary,
JavaScript's behavior is the starting default; see the priority
[familiar where not innovating](#priorities).)

* **New Flan syntax.** Flan has a small core syntax, and every other form is
  defined by a transformation into it (see
  [desugaring](../../flan/desugaring.md)).
  New syntax is added the same way: as a stated rewrite into the core syntax,
  documented as that rewrite, not as a new primitive. A form is core syntax only
  where no rewrite can express its meaning. The `void` wrangler `??` is an
  example: it cannot be rewritten as a call of a method of its operand, since an
  operand which produces `void` has no methods.
* **Evaluation order.** The parts of a form are evaluated in the order of the
  text, unless there is a compelling reason for another order, which the manual
  then states. A guard after a `::` is an example (see [when a guard is
  evaluated](../../flan/guards.md#when-a-guard-is-evaluated)): it is evaluated
  where it falls in the text, and so before the initializer of the variable
  which it guards. The value is checked later, once there is one.
* **Brackets, parentheses, and braces.** Brackets are for what is, or contains,
  many like elements: `[1, 2]`, `#0x[0102]`, `#hash[fid1: #0x[...]]`.
  Parentheses are for one thing: `#char("a")`. Braces are for the entries of a
  record. A pickle takes any of the three, by what its payload is. A new form
  takes the kind which suits what it holds, whatever the other `#` forms have.
* **Where parentheses are required.** A form needs parentheses wherever its text
  could be parsed in more than one way, even if only one of those ways makes
  sense. So `foo.bar() :: Int` needs none. `!foo :: Boolean` is a syntax error,
  since the guard could be of `foo` or of `!foo`. So is `x :: Int + 1`: what
  follows a `::` might be given operators of its own later, so `Int + 1` counts
  as a possible parse.
* **What is not specified is an error.** A new syntax lists the texts which it
  takes, and any other text is a syntax error, never a text which stands for
  itself. An error can be given a meaning later, and a text which already has a
  meaning cannot be given another. `{ a }` is an example: the parser recognizes
  it as a record with an entry which has no `:`, and reports an error.
* **Code which always fails is an error too.** If the text of a form shows that
  running it always results in an error, the form is a syntax error, and none of
  the program runs. Examples are a `return` which its function's [result
  guard](../../flan/functions.md#result-guards) does not allow, an [impossible
  literal](../../flan/expressions.md#expressions), and the word `void` [where a
  value is required](../../flan/evaluation.md#producing-void). New syntax follows
  this rule.
* **Binary operators.** The parser reads an expression's operands with no binary
  operator in them, joined by one kind of operator (see `#parseOperatorChain()`
  in `@this/flan-parse`'s `LanguageParser`). So no operator gets a precedence
  over another merely from how the parser is written. When a new binary operator
  is added to the parser's list of them, an expression which mixes it with
  another is a syntax error, as it should be until a rule for the pair is
  decided and stated in the manual. Operators come in clusters: within a cluster
  they have precedence relationships, as operators with a long-settled order
  among themselves do (the additive, multiplicative, and exponentiation
  operators; boolean "and" and "or"), and operators of different clusters are
  not mixed without parentheses. The `void` wrangler `??` is a cluster by
  itself, and the comparison operators are another, whose operators do not
  chain; `instanceof` is one of them. `as` is a cluster by itself, and chains. A
  comparison may be an operand of `&&` and `||` without parentheses. The
  parser's table of binary operators gives each its cluster, and for one defined
  as a call of a function, the function's name.
* **Prefix operators.** A prefix operator is part of an operand, not a binary
  operator. Where the parser would read an operand's `primary`, it reads the
  operator and then a whole operand (see `#parsePrefixRest()` in
  `@this/flan-parse`'s `LanguageParser`). So the grammar itself makes the
  operator bind tighter than every binary operator: there is no precedence to
  state, and the operator belongs to no cluster. There is one rule about a
  prefix operator beside a binary one: a prefix operator's form directly before
  a `??` is a syntax error (`!a ?? b`, whose alternative could never be used),
  so that the writer has to show with parentheses which is meant. A new prefix
  operator is added to the parser's table of them, with the name of the method
  it calls on its operand.
* **Lexical scoping.** Flan's variable scoping is lexical: a name refers to
  the binding in scope where the name is written. A new binding form, and the
  evaluator, follow that rule: the text decides which binding a name has. (The
  check for a program's unbound variables, for one, is made from the text,
  before anything is evaluated.) An implementation may look a name up in the
  environment which is current at evaluation only where that environment holds
  exactly the bindings in scope at that place in the text.
* **Line breaks.** The manual's rule for a
  [line break](../../formats/fval1/README.md#tokens-whitespace-and-comments)
  (`\n`, `\r`, or `\r\n`, each counting as one) applies wherever the project
  reads a raw line break, and a line break that is content, in any string
  form, is a single newline (`U+000A`), as it is in a
  [multi-line
  string](../../../src/flan-system/skeletons/core/base/String.flan#multi-line-strings).
  This is one rule, not a choice made per feature: a new feature that reads line
  breaks follows it. Only the escape `\r` stands for a carriage return.
* **Options.** A check on a combination of options looks at which options were
  given, not at what effect they would have: an option given with its default
  value still counts as given. So `--read-value` with
  `--read-format=fval1:multi` is a usage error, though `multi` is the default
  variant, since a variant describes input and `--read-value` reads none.
* **Unknown options.** Code which reads a record of options checks the record's
  keys before any of its values, and reports every key which it does not take,
  as the manual states (see [unknown keywords and
  keys](../../flan/functions.md#unknown-keywords-and-keys)).
* **Boolean options.** A boolean option is named so that `false` is its
  default, and the option left out means `false`. An option whose natural
  name would have `true` as its default is named for the opposite sense
  instead: the option of a data format's `write` for how the text is written
  is `incrementalWrites`, which is `false` by default, and not one named for
  the text being made whole, which would be `true` by default. This holds
  for a key of an options record in Flan, for a property of an options
  object and an argument with a default in the implementation, and for a
  command-line option that is on or off.

## Methods of like types

The methods of like types are parallel, so that a function can be written which
is generic over those types. The array-like types, which are arrays, strings,
and `blob`s, are the main case (see [methods which types
share](../../flan/shared-methods.md)). A method which is added to one of them,
or changed on one, is considered for the others too, and means the same on each.
An argument which is an element is one element of the receiver's type, as for
`append`. An argument which is a sequence is a value of the receiver's own type,
as for `concat`. A shortcut which suits only one type, such as an `append` of a
whole string to a string, is not added. The tests of such a method include a
function which is generic over the types. The one method which takes either an
element or a sequence as the same argument is a string's `.split()`, on purpose:
only strings have it, so no other class's method has to match it, and a `char`
can't be mistaken for a `string`.

## The form of an error message

A message states the problem in the manual's terms, and its form follows the
kind of problem it reports:

* **Something done which may not be done.** The message says what cannot be
  done, beginning with "Cannot": ``Cannot use `-` to end a multi-line string
  with no lines.``, ``Cannot write a value of class `OutputStream` as
  FVAL1.``, ``Cannot call a value of class `Int`.`` It names the act, and
  does not describe the offending text and leave the reader to work out what
  is wrong with it (not ``A multi-line string with no lines closes with
  `-`.``).
* **Something not done which had to be done.** The message says what must be
  so, with "must": `A line of a multi-line string must match the indentation
  of its closing quotes.`, ``The pickle tag `widget` must be quoted: write
  `#"widget"`.`` Where the requirement is on a value's class or on a count,
  it also says what it got: <code><i>what</i> must be ...; got ...</code>, or
  <code>... takes <i>n</i> arguments; got <i>m</i>.</code>
* **Something other than what the reader was looking for,** at a point in
  the text: "Expected ...", "Unexpected ...", "Unterminated ...", or
  "Unmatched ...", naming what was required or what was found. An expectation is
  stated where one thing is required (``Expected `=`.``, `Expected an
  expression.`) or where there are only a few ways to go on, and a writer would
  know them as the only ones (after an array element, `` `,` or `]` ``). A
  message does not list the tokens the grammar would take next: where what
  could follow is of a few kinds, it names each kind by what it is (`an
  expression operator or end of statement`); where nothing in particular is
  required and a token is just out of place, it says that (``Unexpected
  token `2` after the value.``, ``Unmatched `)`.``); and where the mistake
  can be told apart from others at no cost on the no-error path, it says
  which mistake it is.
* **A name that names nothing:** "Unknown ...", "No such ...", or "Unbound
  variable ...", with the name.
* **A token that is not a well-formed one of its kind:** <code>Invalid
  <i>kind</i>:</code> and the token.
* **A size or a number past a limit or outside a range:** <code><i>thing</i>
  too long</code> or "too large" with the limit, or "out of range".

Adding a form to a language adds the form's own messages, and changes no others.
If a new form would have to be added to the wording of existing messages, those
messages are listing what the grammar allows, and are reworded first.

A new message takes the form of its kind. Many problems can be stated as either
of the first two kinds, since to do the wrong thing is also not to do the right
one. Either form is correct then: write the one which reads more naturally. A
problem which is not one of the last four kinds is one of the first two. The
manual's [errors page](../../flan/errors.md) holds the texts themselves and the
conventions of their writing.

## Work and data that exist for the sake of an error

Anything whose only purpose is a better error report must be free when
nothing is wrong. That covers checks, and equally work and data: wording,
locations, names, descriptions, or "what kind of thing is this", computed on
the no-error path; and fields kept on objects (exec nodes, parser state,
tokens, the walks of an analysis) only so that an error can use them later.
Compute such things in the code that makes the error, from what is already at
hand: by re-deriving them then, or by doing the work again (an analysis can
walk a second time, saying where, only once it has found something). Keep only
what the no-error path needs anyway.

Stored data is a particular red flag, even when cheap to make, because it adds
up: every node, value, or token which has a field for a possible error pays for
it whether or not the error ever happens. The narrow, accepted exception is the
position information attached to ASTs (spans): it is limited and narrowly
defined, and it is what better error reports are derived from when one is
needed. Other data is not kept for an error's sake.

Checks that improve an error at no measurable cost are welcome: a comparison
against a size the code already has, a test on a path that is already slow or
rare, a count the code keeps anyway. Anything that costs something measurable
on ordinary input, and exists only so that a failure reads better, does not
belong: make it free, or remove it and let the underlying error show through.
Even where the cost is not measurable, prefer the lazy form if it is no less
clear: precomputed error wording is a red flag even when it is cheap.

"Measurable" means that it shows in the benchmarks on ordinary input
(<code>scripts/dev-bench --baseline=<i>tree</i></code> compares two builds; see
`docs/development/building.md`). A check that is needed for correctness (one
without which the code would produce a wrong result rather than a worse
message) is a different matter, and this rule does not weigh against it.

## Guarantees and failure past a limit

A guarantee describes the input and output that are handled correctly: the
sizes, depths, and forms the implementation states, and then makes work. It does
not describe how failure looks beyond them. Past a stated limit, a clean error
of the implementation's own is welcome where it is cheap, as where the size or
depth is known before the work is done (see the section above), but nothing is
added whose purpose is to shape, catch, relabel, or make uniform the failure
beyond the limit: no `try`/`catch` around an engine operation to translate its
error, no recognizer of engine errors (taking every regular expression error for
a stack overflow, say), no translation layer. There the failure is whatever the
implementation happens to produce, and an implementation-specific error is an
acceptable outcome. The one place which gives an engine's failure a form of the
project's own is the host which runs a program (see [recursion
depth](#recursion-depth)). Tests and documentation likewise neither pin nor
promise the exact failure beyond a limit; the manual's [limits](../../limits.md)
page states what is promised.

Within the stated limits the reverse holds: an engine error, heap exhaustion,
or a wrong or unhelpful message on input the guarantee covers is a defect, and
is fixed. The work in setting a guarantee is making everything inside it work,
and fail well.

Guarantees of interchange grade (floors on depth and size, clean errors at
stated limits, canonical forms, agreement across implementations) are
requirements on the interchange formats: FVAL1, FVJ1, and JSON. Flan is a
programming language, not an interchange format. Its parser may be an ordinary
recursive one, and a literal that FVAL1 is guaranteed to read may fail to parse
as Flan, so effort spent giving Flan such guarantees is misplaced.

## Recursion depth

When recursion depth is the problem, the first recourses are the runtime's own
means of adjusting its stack size, and reworking the traversal to be
iterative, parsing first. Catching and translating the overflow is not one.

* Nothing induces a stack overflow on purpose, to sample the engine's error or
  for any other reason.
* What a traversal tracks as it goes, such as the nesting depth of what a
  parser is reading, is not recorded in every value it produces: that costs
  memory in every value and serves only the traversal.
* Depth limits belong to encoding and decoding, the formats' readers and
  writers, and a fixed limit at a format's stated floor is acceptable as a
  stated limit. What is in memory is not limited by depth: a deep value can be
  built and held (by a computed value, say), and the traversals of values in
  memory, such as equality and hashing, cope with it.
* A limit holds given a reasonable amount of free stack, and the
  documentation states that. A stack overflow under a deep caller (Flan code
  that recurses and, deep inside, parses or decodes a value) is an unavoidable
  consequence of how computers work, and the project does not pretend
  otherwise.
* A host which runs a program (`flan`, `fvi`, an interactive session, and a vat
  for its controller) reports an engine's failure, such as a stack overflow, in
  parsing the program, its arguments, or its input, in evaluating the program,
  or in writing its value or its AST, as the problem `EngineFailure`, whose
  [entry](../../flan/errors.md#enginefailure) in the manual states what
  is promised of it. Nothing below the host turns such a failure into an error
  which a program can catch. Code which catches every error to put its own state
  in order (to release a stream's mark, say) throws it again as it is, and code
  which reports a failure of the host's as a problem, such as `IoFailed`,
  first lets an engine's failure through (`FlanRuntimeError.isEngineError()`).
  An engine's failure in loading or calling the implementation's own Flan
  modules becomes an internal error, which no program can catch either.

## Engine-neutral code

Code is not shaped to exploit an engine's undocumented behavior, which ties it
to an implementation detail that can change without notice. A construct whose
natural form happens to be fast is fine; one padded, reshaped, or reordered
only to steer one engine's optimizer is not, however well it is commented
(such as a regular expression's character class padded with an extra
character only so that V8 matches it through a table). When speed matters, the
tactic is an engine-neutral algorithm, such as a loop over character codes or
a lookup table; otherwise it is the plain form, at the plain form's speed.
Using a documented host facility where it exists, with a neutral fallback, is
a different matter and is fine (`Uint8Array.fromBase64()`, `TextDecoder`; see
"Runtime neutrality" in the [JavaScript guidelines](./javascript.md)).

The one exception is a drastic difference, in orders of magnitude of time or
memory rather than a modest gain, that no engine-neutral form achieves: then
code may be shaped to one engine's observed behavior. Such code carries a
comment naming the engine and the version it was observed on, what was measured,
and what the plain form would be, so that the claim is not taken later for a
current fact and can be measured again. `TextSink`'s `#fold()`, which reads the
first character of what was written, so that it is held as one string and not as
a tree of small pieces, is an example.

## Caching

The project has no caches, for now: no cache of data derived from values (an
encoding, a hash, a parsed form) is added as an optimization, even where
`labs` has one and a benchmark shows the gap it makes. Where a cache accounts
for a measured difference, the difference and its cause are noted instead, as
the comparison of hashing with `labs` does ("Comparing hashing with `labs`"
in `docs/development/building.md`).

The one exception is shared empty storage: a class may keep one private
object as the storage of every empty instance, as `FabricRecord` keeps one
empty `Map` for every empty record, and `FabricArray` and `FabricBlob` one
empty array each. It is a constant, made once and never grown or changed,
and nothing selects it but the instance being empty: it is keyed by no
input. Nothing else is shared this way.

A bounded memo of a pure function over small keys that do not depend on any
program (at most a few thousand entries, cleared when full) is not a cache of
data derived from values, and may be process-wide. A cache of anything tied to a program or to
one run's values (an AST, a translation) is scoped to the act that builds it,
and dropped when that act ends.

## Counterparts in `labs`

Before writing or reworking a hot path that has a counterpart in `labs`, read
the `labs` one first: much of it has been measured and tuned at length, and
copying and adapting it is welcome, with the attribution described above. In a
`labs` checkout:

* Base64 and `bigint` parsing and stringifying: `base/bytes/`
  (`src/base64url.ts`, `src/bigint.ts`, and `bench/bigint.bench.ts`), and
  `base/data-model/src/codec-json/BigIntCodec.ts`.
* Value hashing: `base/data-model/src/value-hash/`, and the incremental
  hashers in `base/content-hash/src/`. It hashes incrementally wherever it
  can, so it never builds up an array in order to hash it.

## Tooling worth keeping

A tool made along the way that would plausibly be wanted again (a measurement
harness, a differential tester, a comparison against `labs`, a generator of
probe inputs) is checked in rather than left as a scratch file: it goes in the
test tooling, `src/tester/`, in the project's style, and is documented where
it is run from (its `scripts/` command and `docs/development/building.md`, or
`src/tester/README.md`). A one-off probe stays scratch.
