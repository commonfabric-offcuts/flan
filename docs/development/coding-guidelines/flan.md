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
  manual remains the authority on what it declares, and the module's doc comment
  links to the manual's page. A comment after it says that it is a skeleton.
* It exports each built-in member of the source, and nothing else. Each is a
  function or a constant: there is no form for any other member.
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
  The skeleton has nothing else which it does not export.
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

It cannot check a function's arguments' names, their guards, or its result,
which a function object has no record of, or the text of any doc. So a change to
what is built in brings its skeleton along.

### A source with a module too

Some of a source's members may be built in, and the rest written in Flan, as
`core:tty`'s are. Then it has both a skeleton, which exports just what is built
in, and a module, which exports the rest. The two make one page, with one import
and all of the members in alphabetical order. The namespace's doc comment is the
module's, written to cover both. The skeleton has none, and begins with the
comment which says that it is a skeleton, and which names the module.

The generator reports a member which both export, or a built-in one which neither
does, and so a module whose source has built-in members but no skeleton.

## A record's fields

A guard does not state a record's fields. So the doc of a constant which is a
record of a fixed shape lists them, in a Markdown list which ends its
description, before any examples:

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
