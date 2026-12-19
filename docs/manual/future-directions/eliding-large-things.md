Eliding large things
====================

One mechanism for showing a large thing cut short, which states that it
was cut and by how much, designed once and used wherever output or a
message would otherwise be unbounded:

* **Deep values in the `debug` form.** Writing the `debug` form has no
  depth limit and is recursive, so a value nested past about 3,600 levels
  ends the run with the engine's own stack error (see
  [nesting depth](../limits.md#nesting-depth)) instead of a value cut
  short.
* **Long strings, `blob`s, and arrays in the `debug` form,** if the same
  mechanism bounds width as well as depth.
* **Error messages that quote program text.** A syntax error quotes the
  whole token it is about (``Unexpected token `...` ``), however long, so
  such a message can be enormous, and near the
  [string limit](../limits.md#text-strings-and-symbols) making it can fail
  outright.

The reason: a person reading output or an error wants to see the shape of
a large thing and where it was cut, not all of it, and failing on a large
input that is otherwise within the stated limits is a defect in itself.

Open: what stands for the elided part and what it states (the depth cut
at, the class and size of what was left out); where the cut falls by
default, and whether an option sets it; how eliding meets
[incremental writing](../fvi/README.md#incremental-writing); how the
`debug` form shows other summaries a reader of a large value wants
(lengths, counts, tags); and what the conformance suite pins, given that
the errors pages state message texts exactly.
