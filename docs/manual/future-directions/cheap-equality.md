Cheap equality
==============

Making the data-model equality `:==:` very inexpensive, by having equal
values come to share their underlying storage: interning values as they are
made, or redirecting one to the other the first time two are found equal, or
the like. Equality then becomes, in the common case, a check that two values
are the same stored thing.

Decided so far: designs that would let equal values share storage later are
preferred, and a measured cost of equality today is weighed against this
direction rather than optimized away on its own.

Open: which of the techniques, when, and with what effect on memory use and
on the cost of making values.
