Coding Guidelines: JavaScript
=============================

These apply to the JavaScript trees under `src/` (`flan-js` and
`flan-js-wasm`). They are adapted from the conventions of the
[Lactoserv](https://github.com/danfuzz/lactoserv) project. For a point this
document does not cover, see
[points these guidelines do not cover](./README.md#points-these-guidelines-do-not-cover).

## Basic style and language conformance

Basic style (indentation, quoting, semicolons, JSDoc shape, and so on) is
enforced by `eslint` with the `@stylistic` plugin. See `src/eslint.config.mjs`
for the rules and `scripts/dev-lint` to run them. Anything the linter reports
is a problem to be fixed before merging to `main`.

There is no separate formatter. The lint rules _are_ the layout rules, and they
allow (and the code uses) column-aligned object values, which a formatter such
as Prettier would undo.

TLDR of the enforced style, for orientation:

* Two-space indentation; 80-column lines for code and comments alike. The
  exceptions are long string and template literals (error messages, for
  instance) and long unit test names, which may run past the limit.
* Single quotes; semicolons; no trailing commas; `1tbs` braces.
* `const` by default and never `var`; `===` always.
* Every `case` in a `switch` is a braced block, with a blank line between
  case blocks, unless every case is a one-liner (such as `case 'x':
  return 1;`), in which case none are braced and no blank lines separate
  them. Each `case` label is on its own line (stacked labels are not joined
  on one line), and a comment about a case goes on the line above it, not
  on the `case` line. The linter checks.
* Core Node modules are imported with the `node:` prefix.
* Unused variables and arguments are errors unless suffixed `_unused`.

### Imports

`import` statements come first in a file (after any header comment) and go
from "general" to "specific," in four sections with exactly one blank line
between sections and none within one: Node builtins (`node:` specifiers),
then external packages, then other packages of this project (`@this/*`, and
in tests the test tooling's `flan-tester/*`), then intra-package `#x/`
and `#p/` imports. Within a section, imports are sorted by specifier. One
blank line follows the last import. `scripts/dev-lint` checks all of this
(via `src/tester/lint/check-deps.js`).

### File header comments

Every file has a header comment stating what it is for, except four kinds:

* A file that defines a single thing: one class or one function, with the
  imports and the private helpers that serve it. That declaration's own doc
  comment is the file's documentation, and what a header would state goes there
  instead, so far as it is part of the definition's contract. If the file has a
  second export, or module-level code that does more than serve the one
  definition, it does have a header. A benchmark file
  (<code><i>Subject</i>.bench.js</code>) is a set of cases, and has one.
* A unit test file (<code><i>Subject</i>.test.js</code>), whose name and
  `describe()`s state what it tests. One that does something its name would not
  suggest (runs the conformance cases through the library, checks two read modes
  against each other) has a header stating it. A helper module under `test/` is
  an ordinary file.
* A re-export barrel, a package's `index.js`; the package's `README.md`
  states what the package is for.
* A test fixture whose content is the point, since a header would be part of
  that content.

A header is a JSDoc-style block comment, `/** ... */`, at the top of the file
(after a shebang, if any), followed by one blank line and then the imports. A
header that fits on one line is written as one line, `/** ... */`. It opens
with a claim, in a full sentence, rather than a title, and carries no
`@fileoverview` or `@module` tag. Line comments (`//`) are for remarks inside
code, not for file headers. These rules are those of the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project's
`docs/development/code-comment-style.md` ("File headers").

### Packages

A JS tree (such as `src/flan-js`) is a set of packages under the umbrella
name `@this`: one directory per package, named for the package
(`fval-syntax/` is `@this/fval-syntax`). Each package has:

* `package.json`: <code>"name": "@this/<i>pkg</i>"</code>, `"exports": { ".":
  "./index.js" }`, `"imports": { "#x/*": "./export/*.js", "#p/*":
  "./private/*.js" }`, and `"dependencies"` naming exactly the `@this/*`
  packages its runtime code imports, each as `"*"`.
* `index.js`: the entry point, one `export { Name } from '#x/Name';` line per
  exported class. An umbrella package such as `@this/flan` instead
  re-exports, by name, classes of other packages' entry points,
  <code>export { <i>Name</i>, ... } from '@this/<i>pkg</i>';</code>, never
  <code>export &#42;</code> (see [Public API and
  internals](#public-api-and-internals)).
* `export/`: the classes the package exports, one per file.
* `private/`: classes used only within the package. Present only when there is
  something to put in it.
* `test/`: the package's unit tests, <code><i>Subject</i>.test.js</code>.
* `bench/`: the package's benchmark cases, <code><i>Subject</i>.bench.js</code>,
  each exporting `CASES` for the runner in `src/tester/bench/`. Present only
  when there is something to put in it.
* `bin/`: CLI entry points, for a package that has them (`@this/fvi`).
* `README.md`: a sentence or two on what the package is for.

### Public API and internals

In JavaScript almost any safeguard can be worked around, so the aim is not to
make internals unreachable but to make the intended API look right, and
everything else plainly look and be marked as internal:

* The library's public API is what the umbrella package, `@this/flan`,
  exports, and it names each class it exports: what a host uses to set the
  library up, read, write, and hash values, make and run vats, print values,
  and catch errors. A class which its own package exports for the
  implementation's other packages, and which the umbrella does not, is
  internal, though a host can reach it. The umbrella's `README.md` lists the
  public API, grouped.
* A class used only within its package is in `private/`, not exported.
* What has to stay exported though it is not for hosts or other packages in
  general (a member one other package of the implementation uses, or one only
  the package's own classes call) says so at the start of its doc comment:
  <code>Internal: for <i>who</i> only.</code>, naming the package or class it
  is for (`ImportSources.SYSTEM`, for `@this/flan-system`).
* Members meant for subclasses or tests have their prefixes, `_impl_`,
  `_prot_`, and `_testing_` (see [member naming](#member-naming)).

Imports name what they import by where it lives: a sibling in the same package
as <code>#x/<i>Name</i></code> (exported) or <code>#p/<i>Name</i></code>
(private), and another package only by its entry point,
<code>@this/<i>pkg</i></code>. The implementation's packages import a class
from the package which defines it, not through the umbrella, so that each
package's declared dependencies are its real ones; the one class they take from
`@this/flan` is its own, `Flan`. A test (or a benchmark, under `bench/`) may
also import its own package's entry point and privates, and any other package's
entry point. The dependency checker (`src/tester/lint/check-deps.js`, run by
`scripts/dev-lint`) enforces all of this: every import resolves; no circular
dependencies between files, and none between packages; no reaching into another
package's files; an entry point re-exports only its own `export/` files or other
entry points, by name; no package imports through the umbrella what the umbrella
does not define; and each `package.json` declares exactly the `@this/*` packages
that the package's runtime files import (test-only and benchmark-only imports
need no entry, since the built tree makes every package available to every test
and benchmark).

Registration across packages is explicit: one package hooks into another
(as a hash algorithm registers with `BaseFabricValue`) during an `init()`
call, never as a side effect of importing a module, and that call is also
where a program supplies an implementation other than the default. For the
library, the call is `Flan.init()` (with its `hashAlgorithms` option),
which `fvi` makes at startup; a lower package's tests call the registration
method itself. Registration within a package is a different matter: the value
classes register their type names with `BaseFabricValue` from their own
static blocks.

`@this` is the development-time umbrella. A library distribution renames it by
rewriting package names and import specifiers mechanically; nothing else in the
source depends on the name. The build (`scripts/dev-build`) assembles a tree as
<code>out/<i>tree</i>/node&#95;modules/@this/<i>pkg</i>/</code>, so Node
resolves `@this/*` the ordinary way; see `docs/development/building.md`.

## Runtime neutrality

Every package's `export/`, `private/`, and `index.js`, apart from
`@this/cli-node`'s (below), runs unchanged in Node, in a browser, and (for
`flan-js-wasm`) wherever the transpiled component runs. So they use only ECMAScript built-ins: no `node:` imports, and no
`process`, `Buffer`, or filesystem access. Those belong in a package's `bin/`
(the CLI) and in build scripts. The linter enforces this per directory.

Within those runtime-neutral packages, the one kind of host dependency allowed
is optional, detected acceleration. `@this/sha256`, for one, picks its
implementation once, and its Node implementation
(`sha256/private/NodeHasher.js`) gets `node:crypto` from the host through
`globalThis.process?.getBuiltinModule()`, which is synchronous and is not an
`import`, so the module graph is the same, and loads, everywhere. The
selector always has a pure-JS fallback (`@noble/hashes`), so nothing depends
on the host module being there; outside Node, it imports the fallback on
demand, from `Sha256.init()` (which `Flan.init()` calls), not at module
load. No library module has a top-level `await`: one that does, reached both
statically and through a dynamic `import()`, can be seen half-initialized
under Jest's VM-modules loader.

Likewise, `@this/util`'s `Utf8Decoder` uses the host's `TextDecoder` (a web
platform API, not an ECMAScript built-in) when `globalThis` has one, in its
`fatal` mode, to decode well-formed input fast; its own scan, which defines
the rule and finds every problem, does the whole job where there is none. And
`Utf8.lengthOf()` counts the bytes of text with Node's `Buffer.byteLength()`,
which it gets as `NodeHasher` gets its module, or with a loop elsewhere.

In the same way, `@this/util`'s byte codecs (`Base64Url`, `Hex`, and
`TwosComplement`) use the `Uint8Array` base64 and hex methods
(`Uint8Array.fromBase64()` and the rest, ECMAScript built-ins too new to
assume) when the host has them, for all but small values, through the private
`HostByteCodec`; the plain-ECMAScript `PortableByteCodec` gives exactly the
same results and does the whole job where they are missing.

Some of ECMAScript's built-ins depend on the host's version of Unicode, which
need not be [the
release's](../../../src/flan-system/skeletons/core/implementation.flan#the-unicode-version):
`Intl`, and a regular expression's `\p{...}`. The library uses neither, but for
`\p{Cc}` and `\p{Cs}`, which are the same in every version. For everything else,
it has data of its own, in `@this/unicode`. The linter checks.

The one Node-only package is `@this/cli-node`: the Node side of the
command-line tools (`NodeIo`, which a tool's `bin/` makes and hands its
`run()`, and `TerminalQuery`, which asks the controlling terminal for its
background color through `/dev/tty`). It imports Node's modules directly, it
is used only by the tools' `bin/` entries, and its manifest marks it
`"flan": { "nodeOnly": true }`, which keeps its tests out of the browser
run. Everything else, `@this/cli-common`, `@this/fvi`, and `@this/flan-cmd`
included, is runtime-neutral: a tool's `run()` takes its I/O as arguments, so
the tools, and the in-process conformance suite that drives them, run in the
browser tests too. Any other use of a Node module outside `bin/` is an error.

## Code comments

Use GitHub-flavored Markdown in all code comments, JSDoc and otherwise, with
`*` for unordered list items.

Use JSDoc comments to document every class member and top-level module
definition (classes, functions, other variables). A missing JSDoc comment means
"I forgot to write a comment," not "no comment needed." A bare
`/** @override */` is the way to say "no comment needed" on an overriding
method.

A doc comment has a blank line before it, unless it is the first thing in the
file or directly under an opening brace. The exception is a block of `@typedef`
comments: one or more of them in a row, with no blank lines between them, and
a blank line before and after the block.

```js
import { Florp } from '@this/florp';

/** @typedef {import('@this/lexer').Token} Token */
/**
 * @typedef {{ name: string, count: number }} TypeTally A name and how many
 *   times it occurs.
 */

/**
 * Counts names.
 */
export class Tally {
```

The doc comment of a field or a getter starts with the tag that carries its
type for the typechecker, `@type {T}` on a field and `@returns {T}` on a
getter, and then states what it holds in a noun phrase:
`/** @returns {string} The format. */`, `/** @type {boolean} Whether the
digest has been taken. */`. A field that holds a function is described as
one (`Function that makes the value.`), not with a verb. This
is the `labs` project's rule for properties
(`docs/development/code-comment-style.md`, "How one starts"), where
TypeScript carries the type and the noun phrase stands alone.

Two conventional comments:

* `// @defaultConstructor` in place of an intentionally omitted constructor.
* `// @emptyBlock` as the sole line of an intentionally empty block, when there
  is nothing more specific to say.

### JSDoc types are checked

`scripts/dev-typecheck` runs the TypeScript compiler over the JavaScript, with
the JSDoc as the types. So a JSDoc type is a claim the compiler verifies: a
wrong `@param` type, a missing `@returns`, or a member used that the declared
type lacks is reported. Type syntax inside the braces is TypeScript's:
`typeof X` for a class as a value, `ReadonlyArray<T>` for a frozen array,
`?T` for nullable, `import('#p/X').T` for a type from another module, and
`@typedef` for a named shape. Closure's `function(new:X)` is not used. An
inline type assertion, `/** @type {X} */ (expr)`, is acceptable where the
compiler cannot follow what the code establishes. A test file marks each
deliberate type error, such as a wrong argument passed to assert that the
library rejects it, with <code>// @ts-expect-error: <i>reason</i></code> on the
line before it, always with a reason. That is the only `@ts-` comment the source
carries: no other one anywhere, and no `@ts-expect-error` outside tests. Two
patterns of diagnostic, each instance of which only a cast or a redundant guard
would silence, are suppressed as a whole by policy in
`src/tester/typecheck/filter-diagnostics.js`, rather than annotated at each
instance.

## Canonical order of items in a class declaration

Other than direct fields, each section of a class is sorted alphabetically,
unless there is a readability-related reason not to. Order of sections:

```javascript
export class BaseFlorp {
  #privateField;
  ...

  constructor() { ... }

  //
  // Subclass contract
  //

  _impl_declaredMethod() { ... }
  ...

  //
  // Instance members
  //

  get publicAccessor() { ... }
  set publicAccessor() { ... }
  ...

  publicMethod() { ... }
  ...

  _impl_overriddenMethod() { ... }
  ...
  _model_method() { ... }
  ...
  _prot_method() { ... }
  ...
  _testing_method() { ... }
  ...
  _unsafe_method() { ... }
  ...

  get #privateAccessor() { ... }
  #privateMethod() { ... }
  ...

  //
  // Static members
  //

  ... same order as instance members, plus ...

  static InnerClass = class InnerClass { ... }
  ...

  static {
    Object.freeze(this);
  }
}
```

The `//` blocks are section markers, each a title between two lines holding
only `//`, with a blank line above (unless it is directly under the class's
opening brace) and below. A section runs to the next marker or the end of the
class, and a class has a marker only for a section it has:

* `Subclass contract` heads the `_impl_` methods that the class declares, for
  its subclasses to override. An `_impl_` method that overrides a base class's
  is an instance member like any other.
* `Static members` heads the static members of a class that has any besides
  its freezing block, and of a class with a subclass contract.
* `Instance members` heads the accessors and methods of a class with one of
  the other two sections.

So a class whose only static member is its freezing block, and which declares
no `_impl_` method, has no markers. The scheme is that of the `labs` project's
`docs/development/DEVELOPMENT.md` ("Classes") and
`docs/development/code-comment-style.md` ("Section markers").

Three points the diagram does not cover:

* Fields, public and private alike, are one group, in the order their
  initializers need: instance field initializers run in source order, and so
  do static field initializers and static blocks. Among the static members,
  the fields come first.
* An `_impl_` method that overrides a base class's has `@override` in its doc
  comment, and one without it is one the class declares.
* A static `_impl_` method stays among the static members, in the place the
  diagram gives an `_impl_` method there, whether the class declares it or
  overrides it.

The linter checks the order of the sections and the markers (the local rule
`local/class-order`, in `src/eslint.config.mjs`), though not the alphabetical
order within a section. It does not check a class declared inside a function,
such as a fixture in a test.

Every class ends with the `static` block shown above, which freezes the class
itself (not its prototype or instances): no one can add, remove, or replace
static members after definition. It goes last so that it runs after every other
static initializer. The linter reports any library class without such a block.
A block in the wrong place causes an error in any case, since a static
initializer that runs after the freeze throws.

## Object-oriented style first

Code that works on some state over several steps is a class whose instances
hold that state, as a `CharStream` holds its buffer and its position. Its
methods are instance methods that use the instance's fields, not static
methods or module-level functions that pass the state to one another as
arguments. A class of only static methods is for functions that share no
state, such as `StringUtil` (a <code><i>Name</i>Util</code> class; see
[class naming](#class-naming)). Where code uses another structure because a
measurement showed that an instance costs too much, a comment at the class
states that, with the measurement.

Where the state of an operation is internal, the class whose instance holds it
is private to its package, and the package offers the operation through static
methods of an exported class, so that no public constructor takes internal
state: `Fvj1Stringifier.stringify()` makes an instance of the private
`Fvj1Writer`, one per write. A class exported for other packages to use
directly is a different matter, public API documented as such: `Fval1Writer`,
which writes the FVAL1 layout to a sink, is used by `@this/codec-debug` too,
with its own way of writing a tag.

## Class naming

* <code>Base<i>Name</i></code>: an abstract base class. Methods for subclasses
  to fill in are named <code>&#95;impl&#95;<i>name</i>()</code> (see below) and
  throw if the base implementation is reached.
* <code>Intf<i>Name</i></code>: an interface, used with `@interface` and
  `@implements` and as the declared type of variables and properties.
* <code>Type<i>Name</i></code>: a `@typedef`, used to annotate arguments and
  properties.
* <code><i>Name</i>Util</code>: a utility class with only `static` methods,
  never instantiated.
* <code>Fabric<i>Name</i></code>: a data model class, that is a value type,
  named for its type (`FabricInt` for `int`, `FabricRecord` for `record`), with
  the prefix the data model classes of the Common Fabric
  [`labs`](https://github.com/commonfabric/labs) project have.
* <code>Flan<i>Name</i></code>: a class of the library implementation itself,
  not a value (`FlanError`, `FlanSyntaxError`). A machinery class (a parser, a
  writer, an error) that has a project prefix has this one, and one without
  a prefix has none (`BaseParser`, `TextSink`). The two prefixes never mix.

A piece of structured data is a class, not a `@typedef` describing a plain
object's shape: its instances are always deep-frozen, its members are
`#private`, and its parts are read through getters. A `@typedef` is for a
non-object alias, such as a union of primitives, a constructor type, or an
instance type of an inner class. The one allowed exception to the freezing is
a transient made on a hot path, such as the lexer's `Token`, where the freeze
itself measurably costs: the constructor then carries a comment, where the
`Object.freeze(this)` would sit, saying why, and the class's interface stays
as-if frozen (private fields, getters only), so its state cannot be changed
through the class; only `Object.isFrozen()`, or adding a property from outside,
could show the difference, and the code does neither.

## Member naming

### Prefixes

* <code>&#95;impl&#95;<i>name</i>()</code>: declared by a base class, either
  abstract or with a default implementation, for subclasses to override. Called
  only by the defining base class. Members _not_ so marked are effectively
  `final`.
* <code>&#95;model&#95;<i>name</i>()</code>: a member which defines one of a
  type's Flan methods, as the manual specifies it. A value class defines one
  such member for each method its type has, named `_model_` and then the
  method's name, and declaring exactly the arguments the Flan method takes,
  since the runtime takes the arity from the function's `length`. A Flan
  optional argument is a JS argument with a default of `null`, declared to the
  base class with `_prot_optArgs()`; a Flan rest argument is one JS argument, an
  array of all the positional arguments, declared with `_prot_variadic()`, and
  never a JS rest argument, since each of those takes room on the engine's
  stack, and a program may give a million of them; keyword arguments, which the
  member receives as a `Map` after its positional arguments, are declared with
  `_prot_keywordArgs()` and taken by a last argument with a default of `null`;
  and a member returns `null` when its method produces `void`. The kinds of
  `object` are subclasses of `FabricObject`, each defining its kind's
  methods, and all of the one type. A method's name is any text, so most of these members
  have computed names: the method `get length`, which the getter call
  `.length` calls, is `['_model_get length']()`; the method `op []`, which the bracket
  form calls, is `['_model_op []'](key)`, on the types that have it; the
  method `hash` is `_model_hash(algorithm)`; and the method `op ()`, which a
  call calls, is `['_model_op ()'](args, keywords)`, which checks the arguments
  itself, since the function determines which arguments it takes.
  `BaseFabricValue` defines only `['_model_get class']()`, `_model_hash()`,
  `['_model_op :==:']()`, `['_model_op :<=>:']()`, `['_model_op ==']()`,
  `['_model_op <=>']()`, and `['_model_op as']()`, which every value has; the
  last is a default (`BaseFabricValue.isDefaultMethod()`), which a type, or a
  class a program defines, may override, as `FabricClass`'s
  `['_model_op as from']()` is for every class. Every one of these members
  yields a `FabricValue`. There is no other list of the names anywhere: the
  language runtime finds a method by looking the like-named member up on the
  value, so a class's definitions _are_ the table of its type's methods, and it
  reports a member a value lacks as a runtime error. The language runtime is the
  only code that reads these members on a value other than `this`; the linter
  checks. Plain-named members on the value classes are the implementation API,
  and may return host-language values (a JS `number` for `length`, a `string`
  for `tag`, and so on).
* <code>&#95;prot&#95;<i>name</i>()</code>: defined by a base class for
  subclasses to call; neither overridden nor used outside the class hierarchy.
  Effectively `protected final`.
* <code>&#95;testing&#95;<i>name</i>()</code>: exists only to let unit tests
  break encapsulation. Only test files may call it, and the linter checks.
* <code>&#95;unsafe&#95;<i>name</i>()</code>: skips a copy that would keep an
  immutable value safe, and relies on its caller to follow a rule instead.
  Either it returns the storage which the value holds, which the caller may only
  read, and neither keeps nor exposes (`FabricBlob._unsafe_borrowBuffer()`), or
  it takes over what the caller passes in, which the caller must never use again
  (`FabricBlob._unsafe_adoptBuffer()`). Only the files listed in
  `src/eslint.config.mjs` (`unsafeAccessFiles`) may use it, and the linter
  checks, so that each new use is a deliberate one.

### Morphemes

* `opt` and `arg`: in a name, "optional" is abbreviated `opt` and "argument"
  `arg` (`args` for the plural): `optKeyword`, `_prot_keywordArgs`. This holds
  for every identifier, including the kinds and fields of AST nodes. Prose,
  in documentation and in messages, keeps the full words.

* <code><i>thing</i>From<i>thing</i>()</code>: the pattern for conversions,
  phrased with "from" so that in `foo = fooFromBar(bar)` each name sits next to
  its label.
* <code>&#42;Else<i>thing</i>()</code>: the method has an alternative outcome,
  which the name joins on with `else`: `evaluateElseNull()` evaluates, or else
  returns `null`. The connector is `else` and not `or`, since with `or` it is
  ambiguous what the alternative binds to (`getFooOrNull` could be a getter
  of a thing called "foo or null"). What follows `else` names the actual
  thing returned or done: `ElseNull` for a method that returns `null`,
  `ElseThrow` for one that throws; `ElseNone` would be right only if there
  were a literal `none` to return. Often paired with a same-named method
  without the suffix, which treats the case as an error.
* `*OrNull*`: in an argument's position, the method accepts a nullable value
  without treating `null` as an error: `fooFromStringOrNull()` accepts `null`
  and always returns a `foo`.
* <code>mustBe<i>thing</i>()</code>: a `static` method that checks its
  argument's type and returns it, or an instance method that checks `this`. Both
  throw on mismatch.

## Testing

Unit tests live in each package's `test/`, in files named
<code><i>Subject</i>.test.js</code>, and use Jest's `describe()`, `test()`, and
`expect()`. Disabled (`.skip`) and focused (`.only`) tests are lint errors. The
same test files run in Node and, via Playwright, in Chromium; see "Testing" in
[building](../building.md#testing).

Tests that are clearly about one class are in a file named for that class, in
the package that defines it, and not combined with tests of other classes or
things without a real reason to be. Tests that are genuinely about several
classes together (a round trip through a reader and a writer, a property every
error class has) are in a file named in lowerCamel for what they test
(`roundTrips.test.js`), with the header comment described under
[file header comments](#file-header-comments). A helper that tests in several
packages share is a module of the test tooling, under `src/tester/unit/`,
which tests import as <code>flan-tester/unit/<i>name</i>.js</code>.

## Errors

Everything the library reports goes through its own error classes, all
subclasses of `FlanError`, each with a `static NAME`:

* `FlanSyntaxError`: text does not parse. Carries a location.
* `FlanAstError`: a value given as a Flan AST is not one. Its message
  says where in the tree.
* `FlanRuntimeError`: a program cannot be evaluated, or a value cannot be
  written.
* `FlanArgError`: a caller misused the library's own API (an argument
  of the wrong type or out of range, or an attempt to construct a value the
  API hands out only as a fixed instance).
* `FlanInternalError`: a library invariant was violated, which is a bug in
  the library itself.

The first three are the language-level errors whose texts the manual specifies
(`docs/flan/errors.md`); the other two are about the JavaScript
API, and their texts are not specified. The linter forbids `new Error()`,
`new TypeError()`, and `new RangeError()` in library code (each package's
`export/`, `private/`, and `index.js`).

Each class composes its message text in `static` factory methods, one per
distinct situation, named for the situation:
`FlanRuntimeError.cannotConvert(className, toClassName)`,
`FlanSyntaxError.expected(what, location)`,
`FlanArgError.mustBe(argName, typeName)`, and so on. Code that
detects a problem calls the factory with the facts and never writes message
text itself, so the prose is collated on the error class and stays out of the
main logic. (`FlanAstError` is the one exception to "on the error class":
its factories are in `flan-ast`'s `FlanAstErrors`, the layer which finds the
problems, since the facts are about the AST's types.) A syntax-error factory
takes the facts followed by a `location`,
`{ path, line, column }`, which a parser gets from `_prot_location()`. A lower
layer's error is never passed through into a higher layer's message; the higher
layer detects the condition itself (or asks the lower layer to describe it
structurally) and uses its own factory.

Rendering a value or a string for a person to read (in an error message, a
log line, or anywhere else a value is shown) never uses `JSON.stringify()`.
The project's own output forms can differ from JSON's, and even where they
agree, the project is consistent with itself, not with JSON: render with the
project's own writer, or quote a literal plainly in backticks, as the manual's
[errors page](../../flan/errors.md#general-and-token-errors) states.
Reading and writing actual JSON, such as a `package.json` or a report passed
between tools, is a different matter, and so is reproducing another tool's own
output format, which is not rendering a value in this project's manner: the
browser test harness's Jest shim (`src/tester/browser/shim.js`) renders the
values in a test's name with `JSON.stringify()` because it reproduces what
Jest prints.

### Type checks the code does not need

Where the code knows a value's type by construction (from its own contract,
the branch it is in, or what made the value), it uses the value's members
directly. It makes no `typeName` comparison, `instanceof` test, or other
run-time check only so that the typechecker or linter can see the type; an
inline type assertion states the type at no run-time cost, or the
`typeName`-dispatch suppression covers the use (see "JSDoc types are checked"
above). If the value is of the wrong type anyway, using it throws, and that
exception is the report.

Where that exception would be uninformative, the code catches it and throws
the intended error from the class's factory instead. The `try` covers only the
operation whose failure means the wrong type, and the `catch` takes only that
failure (typically a `TypeError`), so that a bug elsewhere is not reported as a
type mismatch.

A check stays where it does real work:

* Choosing what to do by type, as a writer or an encoder does for each type
  it handles.
* Validating what comes from outside the code that relies on it: a program's
  values, command-line options, and the arguments of the library's API,
  especially where the error is specified.
* Guarding a use which a wrongly typed value would get through without
  throwing. Several members are shared across value classes (`value`, `size`,
  `get`), so a wrong type can give a wrong answer rather than an exception.

## Ledger of arbitrary decisions

* Anything the linter reports is fixed before merging to `main`.
* `'utf-8'` (with the hyphen) is the spelling of the UTF-8 encoding.
* Methods that throw on trouble are not specially named; methods that return
  `null` on trouble carry the `ElseNull` suffix.
* A CLI entry point under `bin/` may use `console`; library code may not.
* No copyright or license header comments; see "File headers" in the
  coding guidelines `README.md`.
