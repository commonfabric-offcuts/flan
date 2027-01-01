Documentation Guidelines
========================

How this project writes its documentation: the manual, the development
documents, and the READMEs. Comments in code follow the
[coding guidelines](./coding-guidelines/README.md), and two rules there,
[the project as it is, not as it was](./coding-guidelines/README.md#the-project-as-it-is-not-as-it-was)
and [self-contained text](./coding-guidelines/README.md#self-contained-text),
govern documentation as much as code.

## Where things are stated

* The [manual](../README.md) is everything in `docs/` except
  `docs/development/`, together with the **reference**, the part of the manual
  which is made from Flan source. Where this page distinguishes the two, "the
  manual" means the Markdown in `docs/`. That Markdown is the authority on the
  syntaxes, their semantics, the error texts, and `fvi`'s command line, and on
  everything else that a program can rely on, except what the reference is the
  authority on. Once a question which the manual leaves open is settled, the
  answer is written into the manual page it concerns, with conformance cases to
  match, and not into a README.
* The manual is the authority for both implementations alike. Neither the
  JavaScript nor the Rust one is a reference for the other: each is checked
  against the manual, and where the two differ, the manual states which is
  right. Text which is about one of them names it, as "the JavaScript
  implementation" or "the Rust implementation" ("the JS" and "the Rust" in the
  development documents and in comments), and not as "this implementation", but
  for what is in that implementation's own source tree. What is true of both is
  stated of both.
* Each [future direction](../future-directions/README.md) has a page of
  its own in the manual. The README there lists them, each as a link whose text
  is the page's title, and states nothing about the content of any of them.
* The [reference](../../src/flan-system/) is the doc comments of the system Flan
  modules, and of the [skeletons](./coding-guidelines/flan.md#skeletons) which
  declare what is built in. Its pages are made from them when the site is built,
  and are not in the repository. So it is read on the
  [site](https://commonfabric-offcuts.github.io/flan/core/), in a local build of
  it with `scripts/dev-build-site` (see
  [building](./building.md#building-the-manual-as-a-site)), or in the `.flan`
  files themselves, which have the same text. It is the authority on each
  `core:` namespace, with what it exports, and on each built-in class. [What
  goes where](#what-goes-where) has the rule for each kind of statement.
* The manual's [`README.md`](../README.md) is the one list of the manual's
  pages, including those of the reference, in the order to read them in. The
  site's navigation is made from it (see
  [building](./building.md#building-the-manual-as-a-site)). A change which adds,
  moves, or removes a page updates the list too.
* The entries of the manual's [catalog of runtime
  errors](../flan/errors.md#runtime-error-catalog) are made from the code
  when the site is built: each problem's tag, fields, and messages from
  `ProblemCatalog`, and its description from `ProblemDocs`, both in
  `src/flan-js/error/export/`. A description is written there, as Markdown, with
  its links relative to `docs/flan/errors.md`; the docs lint checks its
  links and examples there (see "Linting" in [building](./building.md#linting)).
  The page itself has, in place of the entries, a paragraph which links to them
  on the site, by its URL, so that a reader of the file on GitHub knows where to
  read them.
* Each <code>src/<i>tree</i>/README.md</code> is the authority on what that tree
  delivers: the library, the CLI, and the environments they run in.
* The top-level `README.md` is an overview, with pointers and a few examples.
  It carries no rules, and it is not exhaustive: leaving out something that
  the manual or a tree's README states is not an omission.
* The [coding guidelines](./coding-guidelines/README.md) and this page are the
  authority on how the project is written.
* Where a mechanism follows another language or system, the manual page
  describing that mechanism says so, with a citation. The
  [references](../flan/README.md#references) of the Flan chapter begin with the
  languages Flan takes direction from, without per-language details.

### What goes where

A built-in class has one page, its page in the reference, which is made from the
doc comments of its
[skeleton](./coding-guidelines/flan.md#skeletons-of-classes). Those doc comments
are the one source of what is true of the class, and, for a class of the [data
model](../flan/values.md), of its type. A `core:` namespace has one page
likewise, made from its skeleton, its module, or both. Each statement is in one
place, either there or in the manual:

* **The entry for a method** has all that is about that method alone: which form
  calls it, its arguments and their limits, its result, when it is an error, and
  whatever it does differently from what its name suggests.
* **The introduction of the class's doc comment** states what a value of the
  class is, in its first sentence, and how a program gets one.
* **The sections of the class's doc comment** cover the class as a whole: what a
  value of it is, its equality and order, its syntax, its output forms, and
  whatever happens to it other than by a method. "Overview and semantics" is the
  first. "What the methods share" has the rules which several of its methods
  follow, and "References" is the last. A class of the data model's has the
  sections of a type's page.
* **A topic of the class's own,** or one too long for an entry, is a section
  named for the topic. The entry has the gist, and links to it, as that of
  `.displayWidth` does to [display
  width](../../src/flan-system/skeletons/core/base/String.flan#display-width).
* **The sections of a namespace's doc comment** cover the namespace as a whole,
  or several of the classes of what it exports, as those of `core:dataFormats`
  do. "What the functions share" has the rules which its functions follow, and
  "References" is the last.
* **The manual** has a rule which several classes share, and a topic which is
  not one class's. An entry which relies on such a rule or topic repeats only
  its gist.
* **An example** is with what it shows: of a method, in its entry, and of the
  class or of a topic, in its section. Every entry for a class's member has one.
* **A link** about a method leads to the method's entry, and one about a class
  leads to the class's page, or to a section there.

A link to the reference, in any of the docs, is to the `.flan` file which the
page is made from, the module or the skeleton, with the entry's anchor:
`../../../src/flan-system/skeletons/core/base/Vat.flan#init`. The site makes it
a link to the page, and on GitHub it leads to the file, which has the same text.

* An entry's anchor is the one which GitHub's rules make from its heading (see
  [Form](#form)), so a name is all in lowercase. A section of the page, such as
  `#methods`, has one too.
* A source with both a module and a skeleton has one page. A link to an entry
  there is to whichever of the two declares it, and one to the whole page is to
  the module.
* A link to the reference as a whole is to the directory, `src/flan-system/`.
* A link which is about a module's source still leads to the page, and the page
  links to the source. So the text around the link states that it is about the
  source: "The source of the [tty policy
  module](../../src/flan-system/ttyPolicy.flan)".

A method which no built-in class has gets an entry of the [same shape](#form)
elsewhere. If an object has a method of its own in place of its class's, the
entry is in a section of the class's page, as is the one for the `.break()` of
[`exit`](../../src/flan-system/skeletons/core/base/Breaker.flan#break-of-exit).
If the object is of a class which no program can name, as the face of a
[top-level program](../flan/vats.md#run) is, the entry is in the manual.

## Live documentation

Every document other than a historical record (below) is live: it describes
the project as it is, and the work still intended, in the present tense. A
change to behavior that a live document describes updates the document in the
same change. A live document does not refer to earlier states of the design,
or justify a decision by contrast with a past choice; the instances of that
(a changed term, a sentence that makes sense only against a former design)
are under
[the project as it is, not as it was](./coding-guidelines/README.md#the-project-as-it-is-not-as-it-was).

## Historical records

A historical record is left as it was written: the changelog's entries for
past releases, and dated logs. A sweep for a change of syntax or naming does
not rewrite them, so the `0.1.0` entry of `CHANGELOG.md` keeps the syntax of
its release; the changelog records the change in the next release's entry
instead.

The changelog gets an entry when the version number changes, and not before:
it has no section for unreleased changes. The entry is written then, from the
commit history since the release before, and lists the half-dozen or so most
interesting changes, not every change. `scripts/dev-lint --docs` checks that
every section of the changelog is a release's (`check-changelog.js`).

## One statement per rule

A rule is stated once, where it is introduced, and other pages link to it
rather than restating it, so that a reader learning the system does not
encounter the same corner case on every page. Collecting is not restating: the
[grammar](../formats/fval1/README.md#grammar) gathers the productions
each type's page gives, and the [limits](../limits.md) page gathers
limits, each with a link to where it is defined. What does not belong is a
bare reminder that a rule exists, scattered across pages ("within its size
limits", "like every primitive, it can also be written in the long-hand
form"). After writing a sentence of that kind, search the documentation for
its phrase, and keep only the statement where the rule is introduced.

The [motto](../flan/README.md#the-motto) is an example: the Flan chapter
introduces it and states where it comes from, and anywhere else it is simply
named, with no attribution of its own.

## Naming things

* Something that has a name in the code is referred to by that name, in
  backticks, rather than by a paraphrase: "called only by instances of
  `CharStream.Mark`", not "called only by a mark". This goes for classes,
  members, files, packages, and options alike, in comments as in documents.
* A type of the data model is referred to by its name, in backticks, wherever
  the text is about the type or a value of it and the name says so correctly
  and unambiguously: "as an `int`", "a key that is not an `int`", "telling a
  hash from a `blob`", not "an integer" or "a byte array" there. The plain
  English word is for the thing as such, not the type: "a positive integer"
  for a count, "a decimal integer" for a version number, "a byte array" for a
  JS `Uint8Array`. Error messages follow the same rule.
* The first reference to `labs` in a documentation file (or in a section of a
  long one) names the organization and links the public home: "the Common
  Fabric [`labs`](https://github.com/commonfabric/labs) project". After that,
  just `labs` is enough. The rule is for documentation files only: in a source
  file, including its doc comments, just `labs` is enough throughout.
* The specification of the data model is [from
  `labs`](../flan/values.md#where-the-model-comes-from), and is cited by its
  copy in the [archive](../../archive/README.md), never as `labs` has it now. A
  documentation file names a document of it by its file name, as a link to the
  copy, and links each section which it cites to its heading there, so that the
  link check verifies both. A source file gives the copy's path from the top of
  the project.
* If a documentation file is named for something in code, the file's name has
  that name's case and style (`IfAst.md`), as the coding guidelines'
  [naming](./coding-guidelines/README.md#naming) rule states.
* Flan, the language, is a proper noun, written plainly rather than in
  backticks (`flan` where a directory name is wanted). `fvi` is one tool that
  evaluates Flan. What evaluates Flan is called "the language runtime", or just
  "the runtime". FVAL names the family of native formats and `fval1` its current
  version, as the [FVAL1](../formats/fval1/README.md) page defines.

## Form

* American English.
* Plain, literal wording, with one word per concept: see
  [plain prose](#plain-prose) and [word choice](#word-choice).
* The active voice, and "we" for a process. Text that walks a reader through
  what the code does uses the first-person plural, in which "we" is the
  reader and the code together ("We make a longer run by storing at the last
  index and then deleting that element"), not the passive ("A longer run is
  made by ..."). This is the rule of the `labs` project's
  `docs/development/code-comment-style.md` ('The royal "we" for process').
  That "we" is not the authors: a statement about how something was decided
  or measured does not describe what the code does, and is written without
  it, where the passive is fine ("The ratio is based on a measurement of
  ...", not "We chose the ratio from ...").
* A comment at a point in the code states what is true at that point, and
  then the step: "Every option has now been checked; read the program file",
  not "We read the program file once every option has been checked", which
  also reads as a condition.
* Markdown, wrapped at 80 columns, with `*` for bullets, `_underscores_` for
  italics, and backticks for paths and code.
* Lists, not tables, for definitions. The values of an option, the keys of
  a record, the kinds or fields of a thing, and anything else that is a name
  and what it means are written as a bulleted list, each item the name, in
  backticks where it is code, then `:` and the description. A table is for
  short values in columns that are compared with one another, such as figures
  or the members of a small set with their numbers. A table cell is on one line
  and never continues onto another row. If the cells would need sentences, use a
  list instead.
* A paragraph which is nothing but a link to a value (`.fval`) or a program
  (`.flan`) beside a page of the manual is a style demo: the site shows the
  value, or the program's value, in each default palette, as colored text, in
  place of the paragraph (see "Building the manual as a site" in
  [building](./building.md#building-the-manual-as-a-site)). Its link's text says
  so, for a reader of the file, as `` [`style-demo.fval`, in each default
  palette](./style-demo.fval) `` does. A link to such a file which is not meant
  as a style demo has other text in its paragraph.
* A fenced block whose first line begins with `$ ` is a command example, which
  `scripts/dev-lint --docs` runs, and is tagged `console`: see "Command
  examples" in [building](./building.md#command-examples).
* An example of the language or the library which shows several statements or
  values is an [interactive session](./building.md#interactive-sessions), with
  an entry for each, rather than one program which bundles them in an array or
  a record. A command (`flan --eval`, `fvi`) is for an example whose subject is
  the command, its options, its input, or a whole program.
* In the manual, a block of Flan is tagged `scala`, one of FVAL1 (a value)
  `json5`, and one of type declarations (below) `ts`, so that GitHub
  highlights them with those languages' highlighters, the nearest it has (it
  has none for Flan, FVAL1, or the type notation). A method signature, a
  grammar, or a diagram has no tag.
* A syntax synopsis, a block showing the form of a construct with
  metavariables, is an HTML `<pre>` block with each metavariable in `<i>`
  (`try { <i>body</i> } catch { <i>handler</i> }`), not a fenced block with
  `<angle>` metavariables. Code, examples, and output stay in fenced blocks.
  Inside `<pre>`, a literal `<` is written `&lt;` and a literal `&` is written
  `&amp;`, and Markdown is not interpreted. A synopsis wraps at 80 columns as
  rendered, so its source lines may be longer.
* In running text, code with a metavariable in it is written with HTML
  `<code>` and `<i>` (`<code>catch (<i>name</i>)</code>`), not in backticks
  with `<angle>` metavariables. Markdown is still interpreted inside an inline
  `<code>`, so besides `<` and `&`, the characters `` ` ``, `*`, `_`, `\`, `[`,
  `]`, `~`, and `$` are written as character references (`&#96;`, `&#42;`,
  `&#95;`, `&#92;`, `&#91;`, `&#93;`, `&#126;`, `&#36;`). A metavariable
  standing alone is in italics (`_name_`). Error-message templates, whose
  text has backticks of its own, are still written in double backticks with
  `<angle>` metavariables.
* Types are written as follows (a trial), with each class capitalized as it
  is named, `Any` for any value, and <code>[...<i>Type</i>]</code> for an
  array of <i>Type</i>s:
  * Wherever a name or key is given a type, it is written `name :: Type`, or
    `name :: ?Type` for one which may be absent: `index :: Int`, `why ::
    ?String`. The `?` applies to the whole of the type after it, as it does to a
    [guard](../flan/guards.md#guards-which-allow-void) in Flan: `width ::
    ?Int | @none` is an `Int`, `@none`, or absent. One which may be absent and
    is given no type is written `name?`, as in `{ span, name? }`. That covers
    function arguments, and the fields of a record's, a pickle's, or an AST
    node's shape, written as a literal of the value with each field given its
    type: `{ name :: Symbol, version :: String }`, `#core.flan.ast.If@1 { test
    :: ExpressionAst, then :: ExpressionAst, else :: ?ExpressionAst }`. `::`
    reads as "such that", and is distinct from the `:` of TypeScript and of
    Flan's own records and keyword arguments. Some uses of `::` are Flan syntax
    too (see [argument guards](../flan/functions.md#argument-guards),
    [guards](../flan/guards.md), and [result
    guards](../flan/functions.md#result-guards)). On function arguments and
    `const`/`let` declarations, and within an expression, that is `::` with a
    single guard name, which may have a `?` before it. On function results, it
    is the same, or `:: void`. Compound forms and shape fields are only
    documentation notation. The documentation keeps the word "type"
    (and `type Name = ...` below) for programmer familiarity and precedent with
    TypeScript, even though that syntax is meant to grow into Flan guards.
  * A method's or function's result is written after its arguments, `) ::
    Type`, and a rest argument as an array: `.append(...items :: [...Any])
    :: Array`. A getter is `.length :: Int`. A keyword argument is written
    in Flan's own form, `from: from :: ?Int`. An operator or a bracket form
    is headed by the method it calls, `."op +"(other :: Int) :: Int`,
    `."op []"(index :: Int) :: Any`, with the form itself in the prose.
  * A literal value as a type means exactly that value, as in TypeScript:
    `opt :: ?true`, `@light | @dark`.
  * `x | y` is a union, either type, as in TypeScript: `width :: ?Int | @none`.
    A result which may be `void` is written with a `?` likewise, as in
    `.locate(item :: Any, from: from :: ?Int) :: ?Int`. A result which is always
    `void`, that of a method called for its effect, is written `:: void`:
    `.forEach(function :: Callable) :: void`. Every signature states its result.
    Parentheses group a union within an array: `[...(Symbol | String)]`.
  * A type may be given a name, capitalized as a class is, by a declaration
    `type Name = Type`, as in TypeScript, in a fenced block (tagged `ts`) on
    the page which defines what it names: `type Span = { path :: ?String,
    start :: ?Int, length :: ?Int }`. The name then stands for the type
    wherever a type is written, and in prose about the type: `span ::
    ?Span`. A name is worth declaring where it makes a recurring type, or a
    long union, legible: `type Ordering = @"<" | @"==" | @">"`. A `type`
    declaration is documentation's notation, not Flan syntax.
  * `Callable` is a type which is defined by a description rather than a
    declaration, since no class or union states it: any
    [callable](../../src/flan-system/skeletons/core/base/Function.flan#callables),
    which is a value with the method `op ()`. It is the type of an argument
    which a method calls: `.map(function :: Callable)`.
  * The type of an AST node is named for its tag's name with `Ast` after it,
    `IfAst` for `core.flan.ast.If@1` and `ClassVarAst` for
    `core.flan.ast.ClassVar@1` (which keeps it apart from a class, as
    `FunctionAst` from `Function`), and its declaration is its shape: `type
    IfAst = #core.flan.ast.If@1 { test :: ExpressionAst, ... }`. The unions
    of node types, such as `ExpressionAst`, are declared in the AST types'
    [README](../flan/ast/README.md#types). Prose calls a node by its
    tag's name, "an `If`", "the `Block`'s `result`", and uses the type's
    name where it is about the type, "checked against `ProgramAst`".
* A method reference (a class's page in the [reference](../../src/flan-system/),
  or a section of a page there or in the manual for other methods: see [what
  goes where](#what-goes-where)) gives each method an entry of its own, in one
  shape: a heading one level below its section's; then the method's signature,
  in a fenced block, in the type notation above; then its description, minimal
  but sufficient. In the manual, that is a short paragraph. In the reference,
  its arguments, its result, and an example follow it, each as a separate part.
  A signature which does not fit on one line has one argument per line, as a
  list in Flan does, with the `)` and the result on a line of their own. In
  detail:
  * **Headings.** The heading is the method's name as called, with `()` for a
    method and without for a getter (`.filter()`, `.length`); a method whose
    name is not an identifier (an operator's or a bracket form's) is headed by
    the operator's name in words, then its uses, with simple variable names:
    Index operator `x[i]` (or `x[k]`, where the argument is a key), Coercion
    operator `x as C`, Call operator `f(x)`, Division operator `x / y`, Plus
    operators `+x` and `x + y`. The words come from a fixed table of the
    operator methods' names, which the reference's pages are made with too:
    * Index, Inclusive slice, Exclusive slice, Call, Construction, Coercion,
      Class-side coercion (`op as from`), Instance-test.
    * Plus, Minus, Multiplication, Division, Remainder, Exponentiation, Left
      shift, Right shift, Bitwise and, Bitwise exclusive or, Bitwise or, Bitwise
      not, Logical not.
    * For the comparison methods which every value has, Data-model equality,
      Trinary compare, Intra-type equality, Quaternary compare.
    * For the intrinsics object's others, Data-model or Intra-type, and then
      inequality, less-than, less-or-equal, greater-than, or greater-or-equal.

    An anchor has no punctuation, so the words alone make each operator's anchor
    unique on its page (`#division-operator-x--y`). The signature names the
    method (`."op /"(other :: Int) :: Int`).
  * **One method per entry,** in the order the page has them, with no
    other per-entry variation.
  * **Whose a method is.** Where a method is an object's own, in place of its
    class's, the heading of its entry adds whose it is: `.break()` of `exit`. If
    two methods on a page have the same name, the heading of each adds whose it
    is too. So an entry's anchor (`#break-of-exit`) never depends on the entries
    before it, as the numbered anchor of a repeated heading does.
  * **What is not an entry.** What applies to several of a type's methods (which
    other methods it has, shared rules, the order a method visits in) is stated
    once, in the section "What the methods share" of the class's page. Where a
    section of the manual has entries, its examples follow them, under an
    "Examples" heading.
  * **Functions and constants** which a namespace exports, in the
    [reference](../../src/flan-system/), have entries of the same shape, under
    "Constants" and "Functions", each in alphabetical order, with case ignored.
    A namespace's page begins with the import a program writes (none for a
    `sys:` source, which no program of a user's can import from) and a link to
    the module's source file, or, for a source which is built in, to the
    skeleton which declares it, or to both, for a source with some members of
    each kind. A function's heading has no dot before its name, since it is not
    a method (`parse()`). After its description come its arguments, as a list,
    each with its type, "(optional)" if it may be left out, and its doc; then
    its result; and then its examples. A constant's heading is its name alone,
    and its signature is its name and type, left out if it has no guard. After
    the description of a constant which is a record come its fields, as a list,
    each with its type and its doc, and then its examples. An argument or a
    result with no guard is written with no type. A guard which is a `const` of
    the module is written as the type it stands for: `Int | @none`, not
    `WidthOrNone`. The page's summary has each function's arguments with no
    types, and there a keyword argument whose name is its keyword is in Flan's
    shorthand: `exact(value, :name?, :span?)`. The import gives another name to
    a constant whose own is in the universal prelude: `import { intrinsics:
    coreIntrinsics } from core:intrinsics`.
  * **Constants of a class which a program imports,** as the data formats are,
    in the reference: after the description of the constant, and any fields, its
    entry names its class and lists the methods which that class defines, each a
    link to its entry on the class's page. If the constant's doc links to that
    page, the entry has no such list, since the doc itself states which of the
    class's methods the constant has, as the doc of the constant of
    `core:intrinsics` does.
  * **Built-in classes,** in the reference, each have a page, beside the page of
    the namespace, which lists them. A class's page begins with the import a
    program writes, or the statement that it needs none; then a list of its
    superclass, its subclasses, and its constructor; then its description. A
    summary of the methods follows, each with a link to its entry. In it, the
    names of the inherited methods are grouped by the class which defines them.
    Then come its constructor, its "Operators" (the methods headed in words, in
    the alphabetical order of the words), and its "Methods" (the rest, getters
    among them, in alphabetical order). A method's entry has the shape of a
    function's, and a getter's entry has the shape of a constant's, since a
    getter's description is of its value. Each has an example. If a class's
    description has sections, a list of the page's sections follows the
    introduction, and the sections come after that list and before the summary,
    except for "References", which is at the end of the page.
* The Flan in an example follows the manual's
  [style guide](../flan/style.md). An example which departs from it
  on purpose says why, in the prose around it or in a Flan comment (see the
  [Flan coding guidelines](./coding-guidelines/flan.md)).

## Plain prose

Documentation, code comments, messages, test descriptions, commit messages, and
the descriptions of pull requests are written for a reader who arrives with none
of the writer's context. Such a reader needs each sentence to have one meaning,
and to give it on the first reading.

* **The usual technical term, not a paraphrase of it.** Name the thing which the
  reader sees, and state what is wrong with it, or what happens to it, in the
  words which are usual for that: "a `#char(...)` form with an invalid
  argument", not "a literal which makes no `char`"; "is checked at run time",
  not "is checked as it runs". A compressed or literary phrase has to be worked
  out, and often can be worked out in more than one way.
* **One fact to a clause.** A noun phrase which nests others has the reader
  resolve them all at once. Give each thing and each step a clause of its own,
  in the order in which they happen: "A session saves a checkpoint before each
  entry. If the entry fails, the session restores that checkpoint", not "What a
  failed entry's session restores is the checkpoint its start saved".
* **The case itself, not its complement.** State the case which the code or the
  reader depends on: "returns `undefined` for everything other than a record",
  not "returns a length for a record alone".
* **A plain negative.** Negate the verb, name what the thing is, or say "other
  than", in place of "an x which is no y": "a directory that isn't a module",
  not "a directory which is no module"; "an error in a program other than a
  project file", not "an error in a program which is no project's". The same
  goes for "is not a module", not "is no module"; "and a program that isn't in a
  file has none either", not "nor has one which is in no file"; and "a file that
  isn't in a module", not "a file in none". "There is no `x`" and "no longer"
  are fine.
* **A change, stated as a change.** The title and the summary of a commit or a
  pull request state how the system differs after it: what it starts or stops
  accepting, doing, or requiring. They name the syntax or the function concerned
  as it is written in code. "Stop accepting `void` as a possible `export`
  value", not "Export no optional declaration", which reads as an account of
  something that the code does, or fails to do. Verbs which show a change are,
  for example, "add", "remove", "stop", "allow", "disallow", and "rename".
* **A clear referent.** Where "it", "this", or "that" could refer to more than
  one thing in the sentence or the one before, repeat the noun.
* **A term before its use.** A term which only this project uses, or only the
  change at hand, is defined or linked where the text first uses it. Otherwise
  the text uses ordinary words. The first paragraph of a pull request's
  description, above all, assumes nothing of the changes before it.
* **Measurements as amounts, with units.** A cost or a gain is given as before
  and after, in milliseconds, megabytes, or lines, for a stated piece of work:
  "reading a 10 MB document takes 210 ms, where it took 190 ms". A percentage
  can be added, but does not show by itself whether the cost matters. A count of
  instructions, which is for comparing builds on a busy machine, is named as
  that.

After writing, reread the first sentence of each paragraph as someone who has
not seen the code or the discussion.

## Word choice

Documentation, code comments, messages, test descriptions, and other text
recorded in the project use one word for one concept, and a literal word over a
figure of speech, so that a search for a word finds every use of it and two
places stating the same kind of fact read alike. The list after the first three
entries is that of the `labs` project's `docs/development/DEVELOPMENT.md` ("Word
choice", "One word per concept").

* **Literal verbs for documents.** A document, a comment, or a message does
  not "speak", "say", "know", "want", or "talk about" anything, and is not
  "silent": where a literal verb exists ("states", "covers", "has a rule for",
  "does not cover"), use it rather than a figure of speech.
* **What happens, not only that something is turned down.** "Refuses" and
  "rejects" by themselves do not state whether the code throws, returns
  `null`, or exits with an error status. State the outcome: "throws a syntax
  error", "returns `null`", "is a runtime error", "exits with status 2".
  "Rejects" with its manner stated is fine ("rejects it with an exception",
  "rejects it by returning `null`").
* **A dependency "creates" or "causes" a circular dependency,** and does not
  "close a cycle", since there is no cycle until the dependency is added.
* **"Returns", not "answers",** for what a call evaluates to: "`isTag()`
  returns `true`", and "the scanner's result", not its "answer". A terminal
  that replies to a query answers it, which is the literal sense.
* **"Denotes", "is written as", or "stands for", not "spells",** for the
  relation between a text or a construct and what it means: "texts that denote
  the same value", "a string literal, standing for any name", "a tag only
  the quoted syntax can write". Three uses stay: the noun for a surface form,
  where no word the manual already uses ("form", "text", "digits") fits
  ("the one spelling of the byte `0x01`"); the verb where the claim is about
  the form itself; and "spelled out", for something written in full
  ("`--read-format=fval1` is the default, spelled out").
* **"Encounters", "reads", "visits", "finds", or "reaches", not "meets",**
  for coming across something during a walk, a read, or a computation: "a
  reader may encounter adjacent hole runs", "a binary literal reaches the
  bound on tokens first". Pick the verb the site calls for. Meeting a
  requirement stays ("an entry with `requires` applies only to a reader that
  meets it").
