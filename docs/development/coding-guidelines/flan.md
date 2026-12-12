Coding Guidelines: Flan
=======================

These apply to all the Flan in this project: the system Flan modules under
`src/flan-system/`, the programs in the conformance suite (command lines and
`.flan` file sections), and the examples in the manual. A test's one-liner
is no exception: people and agents alike write new Flan after the Flan
already here, and there is little of it, so each line is a large part of
what they learn from.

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
* **Generated cases** (the areas under `conformance/labs/`) are as their
  generators make them.
