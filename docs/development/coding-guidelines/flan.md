Coding Guidelines: Flan
=======================

These apply to the Flan in this project: the system Flan modules under
`src/flan-system/`, the examples in the manual, and the Flan of the tests (the
unit tests', and the conformance suite's `.flan` files, inline or not, and
command lines), as far as the style guide's rule for tests, in [guards and their
docs](../../manual/flan/style.md#guards-and-their-docs), has it.

* **The manual's [style guide](../../manual/flan/style.md) is the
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
  [reference](../../reference/README.md), which is generated from them (see
  "Linting" in [building](../building.md#linting)). So those of the module and
  of what it exports are written for a reader who has only the page, as well as
  for one of the source:
  * The module, each export, and each export's arguments and result have docs.
    The generator reports any which is missing.
  * The first sentence stands on its own, since the summaries have it alone. It
    ends at the first `.`, `!`, or `?` before a space, so it has no abbreviation
    such as "e.g." in it.
  * The text does not refer to what only the source shows, such as a constant or
    a function which is not exported. What is about the file rather than the
    module goes into an ordinary comment.
  * The text does not depend on the order of the module's definitions, since a
    page has its exports in alphabetical order.
  * An example is a fenced `console` block at the end of the description. The
    page has it last, after the arguments and the result, and the docs lint runs
    it as it does any [command example](../building.md#command-examples).
  * A relative link is relative to the source file, and the generator rewrites
    it for the page. A link to another module's file becomes one to that
    module's page, where each export's entry is an anchor
    (`./core/options.flan#parse`), and a link which is just an anchor
    (`#widthof`) is to the module's own page.
  * There are no headings, since a page's headings are its entries. There is no
    code block made by indentation, since a fence does that.
* **Generated cases** (the areas under `conformance/labs/`) are as their
  generators make them.

## Skeletons

The reference's page for a `core:` source which is built in is made from a
**skeleton**, <code>src/flan-system/skeletons/core/<i>name</i>.flan</code>: a
module which declares what the source has, for the docs alone, and never runs.

* It is written as any module is, and its doc comments by the rules above. The
  manual is the authority on what it declares, but for the methods of a
  [class](#skeletons-of-classes), and the module's doc comment links to the
  manual's page. A comment after it says that it is a skeleton.
* It exports each built-in member of the source, and nothing else, but for its
  classes, each of which has a [file of its own](#skeletons-of-classes). Each
  is a function or a constant: there is no form for any other member.
* The body of each function is `{ throw #core.DocSkeleton@1 {} }`, which may be
  written over lines. So each argument is marked `unused`, which its page does
  not show.
* The value of each constant is the same `throw`, and it has a guard: `export
  const build :: Record = throw #core.DocSkeleton@1 {}`.
* The doc of a constant which is a record lists the record's
  [fields](#a-records-fields), all of them. Its text has no value which can
  change from one version to another.
* A guard which is not a class is a `const`, made as a module's is, with the
  constructors of `core:guards`: `const PickleOrError = union(Pickle, Error)`.
  The skeleton has nothing else which it does not export, but for the classes
  which declare [a constant's own methods](#a-constants-own-methods).
* A type which no class or union states, such as `Callable`, is such a `const`
  too, made with `from()` of a function with the same body:
  `const Callable = from(fn (-) { throw #core.DocSkeleton@1 {} })`. The pages
  have it by its name, and the doc of an argument with it links to where the
  manual describes it. It cannot be asked what it accepts, so it is not for a
  constant.
* A record of a documented shape, such as a
  [`Span`](../../manual/flan/ast/spans.md), has the guard `Record`, and its
  doc links to where the shape is documented.

The reference's generator checks all of that form, and checks the skeleton
against the built JS tree:

* The names of the members, and which of them are functions.
* How many arguments each function takes, which of them may be left out, and
  which are keyword arguments or a rest argument.
* That each constant's guard accepts its value.
* That the fields which the doc of a record lists are the ones it has, each of
  the class which the doc gives it.
* That a constant has just the methods which its class has, and those which the
  skeleton declares for it, each with the arguments it takes.

It cannot check a function's arguments' names, their guards, or its result,
which a function object has no record of, or the text of any doc. So a change to
what is built in brings its skeleton along.

### A constant's own methods

The value of a constant may have methods which its class does not, as each data
format does, which is a `Pickle`. Then the skeleton declares a class with those
methods, which it does not export, and which is the guard of each constant that
has them:

```scala
---
This format is only written, so it has nothing which reads or parses.
---
final class DebugFormat extends Pickle {
  // The methods.
}

---
The `debug` form, which has text for any value at all, for a person to read.
---
export const debug :: DebugFormat = throw #core.DocSkeleton@1 {}
```

* The class is `final`, extends the constants' own class, and has no
  constructor. It has just the methods which that class does not, each written as
  a [built-in class's](#skeletons-of-classes) is, with an example.
* No program can name the class, and the page does not. It gives each constant
  the class which its value is of, and names the methods by the constants which
  have them.
* Constants whose methods have the same names and arguments share one such class.
  The doc of an argument, or of the constant, states what differs from one to
  another, such as a keyword argument which is an error with one of them.
* The class's doc comment begins the section of the page which has the methods'
  entries, and has what applies to several of them.

The generator reports a constant which has methods of its own and no such class,
and whatever the class has which is not so of each of its constants.

### A source with a module too

Some of a source's members may be built in, and the rest written in Flan, as
`core:tty`'s are. Then it has both a skeleton, which exports just what is built
in, and a module, which exports the rest. The two make one page, with one import
and all of the members in alphabetical order. The namespace's doc comment is the
module's, written to cover both. The skeleton has none, and begins with the
comment which says that it is a skeleton, and which names the module.

The generator reports a member which both export, or a built-in one which neither
does, and so a module whose source has built-in members but no skeleton.

### Skeletons of classes

A built-in class has a file of its own,
<code>src/flan-system/skeletons/core/<i>name</i>/<i>ClassName</i>.flan</code>,
and a page of its own. The source's own skeleton, beside the directory, has the
doc of the source. A class with no file is not an error: the pages name it, with
a link to the manual. The skeleton is where its methods are specified, and the
documentation guidelines state [what goes
there](../documentation-guidelines.md#what-goes-where), and what goes into the
manual.

* It exports the one class, as a program declares one: `export final class
  String extends Value { ... }`. It has an `extends`, always written, but for
  `Any`, which is the root. It is `final` unless another class extends it, or
  can.
* A name of the [universal
  prelude](../../manual/runtime/imports.md#the-universal-prelude) needs no
  import, as in any module, and any other class is imported from `core:base`:
  `import { InputStream } from core:base`. The class's own name is the class
  itself.
* It has just the methods which the class itself defines, each `public`, with
  its doc comment, its guards, and the body of a skeleton's function. A getter
  is `public "get length"()`, and an operator's method is named as the operator
  calls it: `public "op []"(unused index :: Int)`. What every value or every
  object has is in `Any` and `Object`, and what a class inherits is in the class
  which defines it, even where the implementation does it another way. The
  exception is `op as` and `op as from`, defaults which a class defines anew.
* A getter's doc comment is about its value, as a constant's is, and has no
  `* returns:`. Where the value is a record of a fixed shape, it lists the
  record's [fields](#a-records-fields).
* It has a `constructor`, with its doc comment, if `new` makes instances of the
  class, and otherwise none. The class's doc states how else a program comes by
  one.
* The doc comment is the class's, and the file has none. It summarizes what a
  value of the class is, how a program gets one, and what applies to several of
  its methods, and links to the manual's page. It has an example only of the
  class as a whole, which is rare.
* Each method, and the constructor, has an example, which ends the description
  in its doc comment. The generator reports one with none.
  * It is one to three entries of a session, mostly, with no more set up than
    the method needs. It shows what the method does, and the edge which matters,
    if there is one, such as a `void` for what is not found.
  * One which needs an input is a command with a pipe, since a session has no
    `stdin` to read: `$ printf 'abc' | flan --eval 'stdin.readAll()'`.
  * One of several methods together, such as a mark, a read, and a rewind, is
    with the method which it is most about.
* Its methods may be in any order, as the page sorts them. Alphabetical order,
  without the `get`, is the one to write.

The generator checks the class against the built-in one: its superclass, whether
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

The page has the list under "Fields". A list is taken for one of fields if any
item of it begins that way, and then each of them must.
