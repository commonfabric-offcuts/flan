Changelog
==
## Unreleased

* **Doc comments in any block**: a doc comment may stand before a `const`,
  `let`, function, or class statement in any block (a function's body, a
  loop's, an `if`'s, a block expression), not only at a program's top
  level, and goes on the AST node as it does there.

* **Unused bindings are errors**: a binding which nothing reads (a `const`,
  `let`, function, or class statement, a parameter, a catch name, or a
  class's variable, helper function, or member class) is an error, such as
  ``Unused parameter `i`: use it, or mark it `unused`.``, checked of a
  program's text and of an AST read from data alike. The new reserved word
  `unused` marks a binding meant to go unread (`fn (unused i, v) => v`),
  and a marked binding which is read is the error ``Cannot mark `i` unused:
  it is used.`` The AST records the mark as `unused: true`.

* **Parameters, catch names, and class variables are AST nodes**: `Param`
  (in a `Function`'s `params`, and a `Try`'s `catchParam`) and `ClassVar`
  (in a `Class`'s `instanceVars` and `staticVars`), each with a span, so
  that an error about a binding is located at the binding: `fn f(x, y) =>
  x` reports `y` at `1:9`, not `1:1`.

* **`fvi`'s top level is written in Flan**: the system program `fviMain`
  parses the user's program, makes and initializes its vat, reads the
  input, runs the program against each value, and reports what goes wrong,
  with the texts and exit statuses `fvi` gave before. `fvi`'s command line
  is described as data and parsed by `core:options`, so every argument
  which begins with `-` is an option word until the options end: a program
  which begins with `-` follows `--` (`fvi -- '-1 + 3'`). `--help` and
  `--version` act in the order given. The input is read through
  `core:dataFormats`' readers, through the same `stdin` the program has:
  once read to its end, it is closed for both (``Cannot read from `stdin`:
  it is closed.``, which a second `-` source now is too).

* **Modules, `export`, and `core:` sources written in Flan**: a module is
  Flan text which writes `export` before a top-level `const`, function, or
  class statement, and has no `=>` result (`export` is a reserved word, and
  an error anywhere else; the `Program` node has `exports`). A `core:`
  source's members may be a module's exports, which each vat makes its own
  of. The first is `core:options`, whose `parse(description, args)` parses a
  command line against a description of its options, in the POSIX and GNU
  syntax, with `CommandOption*` problems; and `core:tty`'s `overlayPalette`
  and `resolvePalette` are now written in Flan. `sys:` sources are the
  implementation's internal modules, which only its own Flan imports.

* **Record shorthand**: a record entry may be `:a`, for `a: a`, or `:?a`,
  for `a: ?a`, mixed with the other kinds of entry, as a keyword argument
  may. `{ a }` stays an error, which now points to the shorthand.

* **The `message` type**: a new type of the data model, a method's name
  with positional and keyword arguments (a call with its target taken
  out), of the class `Message` (`.name`, `.args`, `.keywords`). It is
  written `#.round(2, mode: @half)` in FVAL1 and in Flan (in Flan also
  `#.(expr)(...)`, its name computed), hashes under the tag byte `13`, and
  is `Message@1` in FVJ1. `target(*msg)` applies a message to a target.
  Every argument list takes a computed keyword, `(key): value`. In the
  AST, a `Call` is `{ target, message }`, a `Message` node where the call's
  shape is written out.

* **Vats are granted, then called through their face**, and `cap:` is
  gone: `vats.make(program)` runs none of the program; `vat.init(grant)`,
  once, hands the vat its grant, runs its initialization, and gives its
  face, which the caller then calls. A program which declares `main` gets
  the grant as `main`'s argument; any other uses the grant's names free, as
  a program run by `flan` or `fvi` uses what they grant it (`stdout`,
  `args`, and the rest) with no import. `vats.make(program, grantNames:
  [...])` reports a free name the grant will lack as an unbound variable,
  located in the program. `make`'s errors are catchable and located (the
  import problems and `UnboundVariable` have a `span`), and a vat which
  ends by an error keeps that error's stack in its `VatEnded` cause.

* **Objects cross between vats as forwarders**: what is passed into a vat
  or out of it crosses as data, as is; a built-in capability is made again
  in the receiving vat; and any other object (a function, a breaker, a
  passed `exit`) becomes a `Forwarder`, whose calls run in its own vat, and
  an `iota` a stand-in, the same one each time it crosses. `NotCrossable`
  and `NotGrantable` are gone.

* **Top-level programs in vats write their own results**: a top-level
  program's grant has, besides its free names, `results`, `format`, and
  optionally `print`, and its face's `run(?item)` runs it against a value
  (or none), writing each result as it is made, with
  `format.write(results, value, ...: print)`. `fvi` runs its program so.

* **`intrinsics`, `iota`s, and `exit`**: every program has `intrinsics`, its
  vat's own, in its universal prelude. `intrinsics.iota()` makes an `iota`
  (the function `iota` is gone), and `intrinsics.exit` is the vat's own exit
  breaker, which is no longer granted; a top-level program which uses
  `exit` without binding it has it.

* **`debugState`**: a capability, which `flan` and `fvi` grant, of the
  class `DebugState`, whose `write` writes a value in the `debug` form
  showing object state (`#object(Point) { x: 3, y: 4 }`).

* **An unmarked `=>` gives a value, and `op ?[]` is gone**: `x[k]` always
  calls `op []`, which gives `void` for a missing key, the usual error
  where a value is required (a top-level statement passes it on, so
  `fvi 'it[@name]'` skips values without `name`). A `=>` result (a
  block's, a program's, a function's, a constructor's) without a `?` which
  produces `void` is the error ``Cannot use an expression which produces
  `void` as the result of this block.`` (or ``... of this function.``);
  `=> ?x` may give `void`, which the AST records as `resultOpt`. A
  statement takes no `?`.

* **Templates**: the hole keyword `array:` renders an array element by
  element, joined as its record says (`sep`, `lastSep`, `pairSep`, `open`,
  `close`, `empty`, `map`); the text between holes takes a string's
  escapes (`\n` and the like, `\$` and `` \` `` being errors), and `` $` ``
  writes a backtick.

* **Errors which end the run, and the engine's failures**: a `throw` of what
  cannot be thrown, or with a `cause` or `stack` of the wrong type, is a
  catalogued problem (`ThrowWrongValue` and its kin) which ends the run. A
  failure of the engine, such as its stack overflowing, is the problem
  `EngineFailure`, which `fvi` and `flan` report with status 1 (`The
  engine failed: the stack overflowed.`) rather than crashing.

* **The library evaluates only in vats**: a `Vat` is the only public way to
  evaluate Flan (`vat.prepareExpression()` and the like); `FlanRuntime` is
  private.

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

* **A vat's children**: `vat.children :: [...Vat]` gives the vats a vat
  made, in the order made, ended ones included, each a `Vat` of the
  controller's own (the same object each time), and controllable:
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
