Changelog
==
## Unreleased

* **A class's members are separated as statements are**: a member after a
  block body's `}` (a method's, a helper function's, the constructor's, a
  static block's, or a member class's), or after an instance variable with
  no initializer, on the same line with no `;`, is now a syntax error
  (``Unexpected token `<token>`; expected end of statement or `}`.``), as
  the classes page and the grammar already said. And the grammar now says
  what the parser already took: a constructor's body may be `=>` and an
  expression, as a method's may, the value not used.

* **No list ends with a `,`**: a trailing comma is one syntax error,
  `Trailing comma not allowed.`, located at the comma, in every list of
  Flan and of FVAL1 (arrays, records, arguments, keyword ones included,
  template holes, a braced `throw`, parameters, and an import's names).
  An import's names and a function's parameters took one before (the
  latter against the grammar); now neither does. The arrays, records, and
  arguments, which already refused one, now say so at the comma, where
  they said `Unexpected token` at the closing delimiter.

* **Names are written alike wherever a name goes**: the grammar has one
  production for a name that is declared or referred to by itself, `name`
  (an identifier which is not a reserved word, or `#ident("...")`), and one
  for a name of a method or a keyword, `memberName` (an identifier, a
  reserved word included, or a string), and every position takes one of
  the two. So `#ident("...")` now names a function, a class, a parameter
  of each kind, a class's member, a `catch`, a `block` (and after `break`
  and `breaker`), an import's binding, and `new`'s class, as it named a
  variable and a declaration before; and a keyword, in a call and in a
  parameter list, and a public method's name may be a string or a reserved
  word (`f("a b": 1)`, `fn f(if: x)`, `public if()`), as the name after a
  `.` may. An import's key may be a string (`import { "json": j } from
  ...`). An import's source and a template hole's directive stay plain
  identifiers. Error changes: `block if {}` and the like now give ``Cannot
  declare `if`: it is a reserved word.``, and `public class()` gives the
  error for a method every object has, rather than the reserved-word one.

* **An indexed entry with an optional value is omitted where the value
  produces `void`**, as an optional entry of a record is: `[1, 2, 3, 1:
  ?void]` and `[1, 2, 3, 5: ?void]` are both `[1, 2, 3]`, where they were
  `[1, hole, 3]` and `[1, 2, 3, hole * 3]`. A hole is written `1: hole`.
  Behind it, arrays' `.with()` of one argument, an index alone, sets
  nothing and is the array itself, as records' `.with()` of a key alone is
  (it was a hole at the index, as `.without()` makes); the index is still
  checked.

* **`instanceof` is a comparison operator, and `as` a cluster of its
  own**: the class-operand cluster is gone. `instanceof` follows the rules
  of the comparison operators: it does not chain, it is an operand of `&&`
  and `||` as it stands, and beside any other operator, `as` included, it
  needs parentheses. No program changes meaning or validity. Two errors
  change their text: `x instanceof C instanceof D` (was ``Cannot chain
  `instanceof`.``) and `x instanceof C == true` and the like (was ``Cannot
  mix `instanceof` with `==` without parentheses.``) are now both `Cannot
  chain comparison operators.`
* **A float's dot has a digit on each side**: in FVAL1 and in Flan, a
  float is written `0.5` or `5.0`, and `.5`, `5.`, `1.e5`, `1_.5`, and
  `1._5` are not floats (in FVAL1, each is a syntax error). FVAL1 output,
  `debug` included, writes a whole-valued float with `.0` (`5.0`, `-0.0`,
  `1000000000000000.0`). A
  number takes a `.` only where a digit directly follows it, so in Flan
  `1.type` and `1.5.type` are getter calls on `1` and `1.5` rather than an
  invalid number, and `x[0..3]` reads as a slice without a special rule.

* **A named `break` has no `=>`**: `break k` ends the `block` named `k`
  with `void`, and `break k <value>` with the value; whatever follows the
  name is the value (`break k (x)`, `break k -1`). A `break` is named when
  the name of a `block` around it follows the word, and is otherwise a
  loop's `break`, so the parser tells the four forms (`break`, `break
  <value>`, `break k`, `break k <value>`) apart by the block names in
  scope. `break k => v` is now a syntax error (``Cannot use a `=>` after
  `break k`: write `break k <value>`.``). A name may not be both a
  `block`'s and a variable's where both are in scope (``Cannot use `<name>`
  as both a block's name and a variable's name where both are in
  scope.``, at the second declaration), so a misspelled block name after
  `break` is an unbound variable. `?void` after an escape is no longer
  read as "no value": `break ?void` and `break k ?void` give an optional
  argument, as `?x` does, so they are errors where the value is not used.
  `breaker k` and `#ident("break k")` are unchanged.

* **A record entry which removes its key is written `delete`**: in a Flan
  record literal, `{ ...r, b: delete }` and `{ (k): delete }` remove the
  key from what the entries before them built, as `b: void` did; `delete`
  is a reserved word, and a syntax error anywhere else (``Unexpected word:
  `delete`.``). `void` there is now the ordinary expression: `{ b: void }`
  is the runtime error for a value which produces `void`, and `{ b: ?void }`
  adds nothing. Flan syntax only: FVAL1 admits neither.

* **`void` is an ordinary expression**: after `return`, a loop's `break`,
  and a named `break`'s name, the word `void` is no longer a marker for "no
  value" but the expression which produces `void`, so `return void`,
  `break void`, and `break k void` are runtime errors (``Cannot use an
  expression which produces `void` as the value of a `break` or
  `return`.``), as for any value which produces `void`; `throw void` is the
  runtime error for a `throw`'s problem rather than a syntax error. No
  value is written as the form alone (`return`, `break`, `break k`).

* **A hole is written `hole`**: an array's hole is `hole`, and a run of
  them `hole * 3`, in FVAL1 (read and written, `debug` included) and in
  Flan's array literals (an indexed entry's hole is `0: hole`); `hole` is
  a reserved word. `void` is no longer a hole: in FVAL1 it is not a value
  (``Unexpected word: `void`.``), and in a Flan array it is an expression
  which produces no value, so the usual runtime error. FVJ1, which writes a
  hole as `/hole`, is unchanged.

* **A vat is initialized, then run** (a change to the protocol):
  `vats.make(...)` runs none of the program; `vat.init(...args) :: void`
  runs its initialization, once, before any run (`run` before `init` is
  the error `VatNotInitialized`, a second `init` is `VatAlreadyInitialized`,
  and an initialization which raises an error ends the vat, with
  `VatInitFailed`); and `vat.run(...)` only runs. A program which declares
  `fn main` has its other top-level code run by `init`, and may declare
  `fn init(...)`, which `vat.init(...)` calls with its arguments.

* **Top-level programs run in vats as state machines**: a vat of a program
  parsed with `form: @topLevel` gives its results one at a time:
  `vat.run(v)` starts a run against `v` and gives its first result,
  `vat.run()` the next, and either gives `void` once the run is exhausted.
  `flanCode.parse` takes `item:`, the name the value is bound under.

* **`fvi` runs its program in a vat**, as a top-level program: `init` once,
  then, per value read, `run(value)` and `run()` until `void` (with
  `--no-read`, `run()` alone), writing each result. Its output, errors, and
  exit statuses are as before. The program now has `stdin` (at its end
  where `fvi` reads its input from stdin) and `fileSystem`, as `flan`'s
  does. The functions which make a top-level program a state machine (the
  emit function among them) take none of the program's sequence numbers,
  so the program numbers its `iota`s and objects in a vat as it does when
  run directly; each has an `iota` of its own, a negative number which no
  other `iota` of the vat has.

* **A vat granted `exit` gets only that**: it no longer also has a
  `terminal` (one of no terminal) which it was not granted, beside any it
  was.

* **A vat is run with `vat.run(...)`**, a method of its own, in place of
  calling it (`vat(...)`, the method `op ()`), which a `Vat` no longer has.

* **A vat's children**: `vat.children :: [...Vat]` gives the vats a vat
  made, in the order made, ended ones included, each a `Vat` of the
  controller's own (the same object each time), callable and controllable:
  a controller reaches its whole tree of vats. A child stays listed, ended
  ones included, until the controller reaps it with `vat.reap(child)`,
  which takes only an ended child (else `VatNotEnded`, or `NotAChildVat` for
  one not listed); an ended vat keeps only why it ended and its children.

## 0.2.0 (2026-12-10)

Expressions over values have grown into a programming language. In brief:

* **Flan, the language** (and the project's new name): programs, functions,
  control flow, templates, and doc comments, with every operation defined
  as a method call, a documented AST, and the `flan` command to run
  programs.
* **Classes**, in the classic object-oriented mold, with a careful model of
  initialization.
* **Errors as values**, with `try`/`catch`/`finally`, catalogued problems,
  and errors that end the run where continuing would be unsafe.
* **Capabilities and vats**: no ambient authority; programs import what
  they're granted, and can run other programs in isolated vats.
* **Major progress on the data model and formats**, including classes for
  every value and limits chosen to be portable across JavaScript engines.
* **The manual and the conformance suite**, both much expanded.

## 0.1.0 (2026-10-31)

The first versioned release: the JavaScript reference implementation of the
`flan` library and the `fvi` CLI tool, with the manual as the authority
for everything below.

* **FVAL**, the Fabric Value syntax: every `FabricValue` type, including
  pickles `[: :]`, primitives `[= =]`, bytes and hashes `[# #]`, holes, and
  comments; the optional `fval1:` prefix; canonical simple-indented and
  compact output forms.
* **Formats**: FVJ1 (the Common Fabric JSON wire format), and JSON and JSONC
  in both directions, with `--write-format=<format>[:<variants>]`. Non-JSON
  types are refused rather than converted ("Death before confusion!").
* **Hashing**: `.hash` and `.hashUsing()`, with `fid1` built in and other
  algorithms registered through `Flan.init()`.
* **Expressions**: bracket, getter, and method steps over `value`, a literal,
  or a parenthesized expression; `;`-separated lists; `--read=nothing` for
  evaluating without input.
* **Terminal output**: colored output with light and dark default palettes,
  background detection, user palettes inline or from a file, width, right
  margin, border, and wrapping with a continuation marker; display width by
  grapheme cluster, with `.displayWidth` on strings.
* **Delivery**: `fvi` as a Node program and as a standalone binary; the
  library for Node and browsers.
* **Conformance suite**: 2327 cases in a shell-based format that any
  implementation can run, including the imported Common Fabric fixtures.
