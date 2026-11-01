Runtime library
===============

The [language](../language) defines values, their syntax, and the expressions
that navigate them. An evaluating context, such as the `fvi` tool or a
program embedding the `fabrival` library, provides more than that: the
bindings an expression starts from, and values which exist only at run time
and describe the context itself. This section covers that **runtime
library**: what a context provides beyond the language, and how such values
behave.

Contents:

* [`globals`](./globals.md): the environment variables, the raw arguments of
  the invocation, and the arguments handed to the evaluation.

## Runtime values

A runtime value is an [`instance`](../language/datatypes/instance.md) whose
tag places it in a namespace reserved for the implementation, and whose
payload is a record of what it describes. It is an instance so that it needs
no type of its own: `.type` is `"instance"`, and `.tag` and `.payload` work
as for any instance. Each page here also names shortcut accessors for the
payload's fields.

The reserved namespace is **not yet designated**: the spelling that marks a
tag as implementation-reserved, and whether such a literal can be read at all
outside a debugging mode, are still to be decided. Until they are, the tags
shown on these pages are placeholders, and the language commits to nothing
about them. Two consequences follow, both in the spirit of "Death before
confusion!":

* **Writing is refused.** A runtime value has no output form in any format,
  FVAL's own forms included, so the placeholder tag never appears in output.
  Writing one, or a value containing one, is a
  [runtime error](../language/errors.md#fval-encoding-errors) which names it
  as the runtime value it is: ``Cannot write the runtime value `globals` as
  FVAL.`` An ordinary instance which merely shares the placeholder tag is
  not a runtime value, and is written like any other.
* **Hashing is refused.** A runtime value has no byte format, so `.hash` and
  `.hashUsing()` on one, or on a value containing one, are runtime errors:
  ``Cannot hash the runtime value `globals`.``

Once the namespace is designated, a runtime value will be writable in FVAL,
for debugging rather than interchange, and these rules will be revisited.
