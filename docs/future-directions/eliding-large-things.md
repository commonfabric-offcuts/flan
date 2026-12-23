Eliding large things
====================

The [`debug` form](../formats/debug.md#cutting-large-values-short) cuts a large
value short, by its depth, its number of items, and the length of its strings
and `blob`s, and states the size of what it cut. What is still to come:

* **A limit on the text as a whole.** A value can be within each limit and have
  an enormous text all the same, since each of 100 items may have 100 of its
  own, 50 levels down. One whose parts are shared many times over need not even
  be large itself: 60 arrays, each holding the next twice, have a text too
  long to be a `string`, which is an error.
* **The rest of what can be long.** An `int` can have over 150,000 digits, and a
  `hash` as many bytes as a `blob`. Neither is cut, and nor is a record key, a
  tag, or a name.
* **Error messages that quote program text.** A syntax error quotes the
  whole token it is about (``Unexpected token `...` ``), however long, so
  such a message can be enormous, and near the
  [string limit](../limits.md#text-strings-and-symbols) making it can fail
  outright.
* **Which writing of an object has its state.** An object has its state where it
  is written first, even where that is at the depth limit, and so cut, and the
  object is written again where it would not be.
* **Other summaries** a reader of a large value wants: lengths, counts, tags.

The reason: a person reading output or an error wants to see the shape of
a large thing and where it was cut, not all of it, and failing on a large
input that is otherwise within the stated limits is a defect in itself.

Open: what a limit on the whole text counts, and which parts it leaves out
first; and what the conformance suite pins of a shortened message, given that
the errors pages state message texts exactly.
