Opt-in tail calls
=================

A way for a call site to declare itself an eliminated tail call: the
calling function's frame is replaced, so the call takes no further stack
and does not count toward the [recursion
guarantee](../limits.md#recursion-depth).

Today tail-call elimination is neither guaranteed nor allowed: an error's
[stack](../../src/flan-system/skeletons/core/base/Error.flan#stack) shows every call,
so eliminating one would be visible to a program. Every call is a call.

Decided so far:

* Elimination would be opt-in at the call site, with syntax yet to be
  designed, and an implementation would be required to honor it; there
  would be no implicit elimination.
* A call in the tail position of a function with a
  [result guard](../flan/functions.md#result-guards) is not a tail call on its
  own, since the caller's result check follows it. A declared tail call there
  could still be eliminated when the called function declares a compatible
  result guard so that its own check covers the caller's -- starting with the
  exact same guard, by identity, checked at call time (since the callee is
  known only then). Because argument and result guards are evaluated once
  when each function is constructed and stored with it, that identity check
  compares the two stored guards directly with no extra lookup.
* `while` stays as surface syntax either way. Its AST form might become
  a loop written in tail-call style, with the preparation of a program
  (or a [bytecode](./bytecode.md) compiler) turning tail calls into loops.

Open: the opt-in syntax, and what it may mark (a call only in tail
position, an error elsewhere); what a declared tail call in a result-guarded
function does when the caller's and callee's result guards differ (an error,
or carrying the caller's pending check with the eliminated frame,
deduplicated by identity so that recursion stays in constant space); and what
a stack shows for an eliminated call, if anything.
