Operators on bare `class`
=========================

Inside a class's body, [`class.x`](../flan/classes.md#class-side-references)
names the enclosing class's getter or static state, and `class` alone is
an error. Allowing `class` alone as a value, with operators applied to it
calling the class's operator methods (`class + x` calling its `op +`),
would be a compatible change.

Decided so far: probably not useful, but not ruled out.

Open: whether there is a need.
