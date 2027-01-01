Coding Guidelines: Flan
=======================

These apply to the Flan in this project: the system Flan modules under
`src/flan-system/`, the example programs under
[`src/examples/`](../../../src/examples/README.md), and the examples in the
manual. They apply to the Flan of the tests too (the unit tests', and the
conformance suite's `.flan` files, inline or not, and command lines), but only
as far as the style guide's rule for tests states, in [guards and their
docs](../../flan/style.md#guards-and-their-docs).

* **The manual's [style guide](../../flan/style.md) is the
  authority** on how Flan is written here, as it is for anyone writing Flan.
* **A deliberate departure says why.** A case or an example which shows a
  form the guide otherwise avoids keeps that form, with a comment saying so:
  a `;` at a line's end in a test of line breaks, a record key written as a
  string in a test of string keys, comparisons without parentheses in a
  test of precedence, records written out of key order in a test that the
  order makes no difference, a table of cases whose rows run past 80
  columns. The comment is:
  * in a conformance case file, a `#` comment beginning `Style departure:`,
    in the file's header when it applies to the whole file, and otherwise
    just above the command it applies to;
  * in the manual, the prose around the example, or a Flan comment in it.
* **The Flan stays consistent with the guide at every commit.** A change
  which adds or touches Flan writes it to the guide, and a change to the
  guide brings the existing Flan to it in the same change.
* **A system Flan module's doc comments are also its page** in the
  [reference](../../../src/flan-system/), which is made from them when the
  [site](../building.md#building-the-manual-as-a-site) is built. So those of the
  module and of what it exports are written for a reader who has only the page,
  as well as for one of the source:
  * The module, each export, and each export's arguments and result have docs.
    The docs lint reports any which is missing (see
    [Linting](../building.md#linting)).
  * The first sentence makes sense without the rest, since the summaries have
    only that sentence. It ends at the first `.`, `!`, or `?` before a space, so
    it has no abbreviation such as "e.g." in it.
  * The text does not refer to what only the source shows, such as a constant or
    a function which is not exported. What is about the file rather than the
    module goes into an ordinary comment.
  * The text does not depend on the order of the module's definitions, since a
    page has its exports in alphabetical order.
  * An example is a fenced `console` block at the end of the description. The
    page has it last, after the arguments and the result, and the docs lint runs
    it as it does any [command example](../building.md#command-examples).
  * A relative link is relative to the source file. A link to another module's
    file leads, on the page, to that module's page, where each export's entry is
    an anchor (`./core/options.flan#parse`), and a link which is just an anchor
    (`#widthof`) is to the module's own page. The docs lint checks each.
  * The doc comment of a class has headings for its
    [sections](#skeletons-of-classes), and that of a module may have them, in
    the same form. No other doc comment has headings, since a page's other
    headings are those of its entries. A code block is made with a fence, not by
    indentation.
* **Generated cases** (the areas under `conformance/labs/`) are as their
  generators make them.

## Skeletons

The reference's page for a `core:` source which is built in is made from a
**skeleton**, <code>src/flan-system/skeletons/core/<i>name</i>.flan</code>: a
module which declares what the source has. It is only for the docs, and never
runs.

* It is written as any module is, and its doc comments by the rules above. Its
  doc comments are the authority on what it declares. The module's doc comment
  is that of the namespace, and may have sections, as a
  [class's](#skeletons-of-classes) has. A comment after it says that it is a
  skeleton.
* It exports each built-in member of the source except the classes, each of
  which has a [file of its own](#skeletons-of-classes), and it exports nothing
  else. Each export is a function or a constant: there is no form for any other
  member.
* The body of each function is `{ throw #core.DocSkeleton@1 {} }`, which may be
  written over lines. So each argument is marked `unused`, which its page does
  not show.
* The value of each constant is the same `throw`, and it has a guard: `export
  const build :: Record = throw #core.DocSkeleton@1 {}`.
* The doc of a constant which is a record lists the record's
  [fields](#a-records-fields), all of them. The doc's text states no value which
  can change from one version to another.
* A guard which is not a class is a `const`, made as a module's is, with the
  constructors of `core:guards`: `const PickleOrError = union(Pickle, Error)`.
  Such constants are the only things in a skeleton which it does not export.
* A type which no class or union states, such as `Callable`, is such a `const`
  too, made with `from()` of a function with the same body:
  `const Callable = from(fn (-) { throw #core.DocSkeleton@1 {} })`. The pages
  show its name, and the doc of an argument with this guard links to where the
  manual describes the type. A constant does not have such a guard, since the
  guard cannot check a value.
* The guard for a record of a documented shape, such as a
  [`Span`](../../flan/ast/spans.md), is `Record`, and the doc links to where the
  shape is documented.

The docs lint checks all of that form, and checks the skeleton against the built
JS tree:

* The names of the members, and which of them are functions.
* How many arguments each function takes, which of them may be left out, and
  which are keyword arguments or a rest argument.
* That each constant's guard accepts its value.
* That the fields which the doc of a record lists are the ones it has, each of
  the class which the doc gives it.

It cannot check the names or the guards of a function's arguments, or the
function's result, since a function object has no record of these. Nor can it
check the text of any doc. So a change to what is built in updates its skeleton
too.

### A source with a module too

Some of a source's members may be built in, and the rest written in Flan, as
`core:tty`'s are. Then it has both a skeleton, which exports just what is built
in, and a module, which exports the rest. The two make one page, with one import
and all of the members in alphabetical order. The namespace's doc comment is the
module's, written to cover both. The skeleton has none, and begins with the
comment which says that it is a skeleton, and which names the module.

The docs lint reports a member which both of them export, and a built-in member
which neither exports. So it reports a source which has built-in members but no
skeleton.

### Skeletons of classes

Each built-in class has a file of its own,
<code>src/flan-system/skeletons/core/<i>name</i>/<i>ClassName</i>.flan</code>,
and a page of its own. The source's own skeleton, beside the directory, has the
doc of the source. The docs lint reports a class with no file. The skeleton is
where the class is specified, and the documentation guidelines state [what goes
there](../documentation-guidelines.md#what-goes-where), and what goes into the
manual.

* It exports the one class, as a program declares one: `export final class
  String extends Value { ... }`. Its `extends` is always written, except for
  `Any`, which is the root and has none. It is `final` unless another class
  extends it, or can.
* A name of the [universal
  prelude](../../flan/imports.md#the-universal-prelude) needs no
  import, as in any module, and any other class is imported from `core:base`:
  `import { InputStream } from core:base`. The class's own name is the class
  itself.
* It has just the methods which the class itself defines, each `public`, with
  its doc comment, its guards, and the body of a skeleton's function. A getter
  is `public "get length"()`, and an operator's method is named as the operator
  calls it: `public "op []"(unused index :: Int)`. A method which every value or
  every object has is in `Any` or `Object`, and a method which a class inherits
  is in the class which defines it, even where the implementation does it
  another way. The exceptions are `op as` and `op as from`, which have defaults:
  they are also in each class which defines its own in place of the default.
* A getter's doc comment is about its value, as a constant's is, and has no
  `* returns:`. Where the value is a record of a fixed shape, it lists the
  record's [fields](#a-records-fields).
* It has a `constructor`, with its doc comment, if `new` makes instances of the
  class, and otherwise none. The class's doc states how else a program comes by
  one.
* The doc comment is the class's, and the file has none of its own. All of the
  class's page except its methods is made from it (see [what goes
  where](../documentation-guidelines.md#what-goes-where)). It begins with an
  introduction: a first sentence which states what a value of the class is, and
  how a program gets one.
* After the introduction come sections, each headed `##`, and `###` within one.
  "Overview and semantics" is the first. Then come any topics of the class's
  own, "What the methods share", if there is anything to state there, and
  "References", which the class's page has at its end. A class of one of the
  [data model](../../flan/values.md)'s types has the sections of a type's page
  (below). The page puts the others before the summary of the methods, and lists
  all of its sections after the introduction. A heading may not have the same
  anchor as any other heading on the page, including an entry's. The docs lint
  reports one which does.
* The sections of a type's page are these, in this order:
  * "Overview and semantics": what a value of the type is, and which part of
    the data model of the Common Fabric
    [`labs`](https://github.com/commonfabric/labs) project it corresponds to.
  * "FVAL1 syntax": how a value of the type is written in FVAL1, as productions
    in the [notation](../../formats/fval1/README.md#notation) of FVAL1's page
    and the rules that go with them. That page collects every type's productions
    into one [grammar](../../formats/fval1/README.md#grammar).
  * "Canonical output syntax": the one text that FVAL1 writes for a value of the
    type, in each of the [output
    forms](../../formats/fval1/README.md#output-forms).
  * "Flan syntax": what Flan adds to the type's FVAL1 syntax.
  * A topic of the type's own, if it has one, such as the display width of a
    [`string`](../../../src/flan-system/skeletons/core/base/String.flan#display-width).
  * "What the methods share", and "References", the part of the `labs` data
    model's specification among them.
* Each method, and the constructor, has an example, which ends the description
  in its doc comment. The docs lint reports one with none.
  * It is one to three entries of a session, mostly, with no more setup than the
    method needs. It shows what the method does, and the edge case which
    matters, if there is one, such as a `void` for what is not found.
  * One which needs an input is a command with a pipe, since a session has no
    `stdin` to read: `$ printf 'abc' | flan --eval 'stdin.readAll()'`.
  * One of several methods together, such as a mark, a read, and a rewind, is
    with the method which it is most about.
* Write its methods in alphabetical order, ignoring a `get`. Nothing depends on
  that, since the page sorts them.

The docs lint checks the class against the built-in one: its superclass, whether
it is `final`, whether it has a constructor, the names of its methods, and the
arguments of each, as it checks a function's. It cannot check a constructor's
arguments, which the implementation has no record of, or a getter's guard or
fields, since it has no object to ask for the value.

## A record's fields

A guard does not state a record's fields. So the doc of a constant which is a
record of a fixed shape, or of a getter which gives one, lists them, in a
Markdown list which ends its description, before any examples:

```
---
The build which is running.

* `name :: String`: The implementation's name.
* `version :: String`: The version of the build's packages.
---
```

* Each item begins with the field's name and type, in one code span, and a `:`.
  In a skeleton, the type is the name of a class of `core:base`.
* A field which is itself such a record has its own fields in a list nested in
  its item.
* The fields are in alphabetical order.

The page has the list under "Fields". If any item of a list begins that way, the
list is taken as one of fields, and then every item in it must begin that way.
