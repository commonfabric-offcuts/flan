Familiar syntax
===============

Forms which a JavaScript or TypeScript programmer reaches for and which
Flan does not have yet, added where they fit Flan, as syntax defined by a
rewrite into the core forms (see [desugaring](../flan/desugaring.md)).

The first case is the `for` loop. Flan's one loop is
[`while`](../flan/blocks.md#while), beside the method `forEach`, which visits
a value's elements, so a loop over a range of numbers keeps its own index
in a `let` variable. A `for` loop, in C's form or over a compound's
elements (as JavaScript's `for...of`), would express that directly.

Decided so far: `for` loops are intended. Other familiar forms may join
them here.

Open: which forms of `for`, and how they are written; how one over a
compound relates to the loop constructs of [cheaper loops over
values](./cheaper-loops-over-values.md); and which familiar forms come next.
