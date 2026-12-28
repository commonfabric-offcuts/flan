Eliding large things
====================

The [`debug` form](../formats/debug.md#cutting-large-values-short) cuts a large
value short, by its depth, its number of items, the length of its strings and
`blob`s, and the length or lines of the whole text, and states what it cut. What is still
to come:

* **The rest of what can be long.** An `int` can have over 150,000 digits, and a
  `hash` as many bytes as a `blob`. Neither is cut, and a record key, a tag, or
  a name is not cut either.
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

Open: whether a text which is too long as a whole should lose its deepest parts
first, and not its end; and what the conformance suite pins of a shortened
message, given that the errors pages state message texts exactly.
