Stack traces and vats
=====================

An [`Error`](../../src/flan-system/skeletons/core/base/Error.flan)'s stack trace
is visible to whatever code catches the error, so code can learn about the
frames of the code it called (or that called it). In object-capability terms
that is a leak: knowledge of another component's internals, given out without
anyone granting it.

The direction: an error thrown inside a vat would carry a stack trace that
is not observable in-model within that vat, while the vat's controller (the
vat that made it) could observe it when the error crosses to it, as a
call's error or as the cause of the vat's ending. The vat boundary would
then be exactly where debugging information is granted: a controller
acting as a debugger or supervisor sees its children's stacks; code within
a vat does not see stacks at all.

Open: whether hiding within a vat is optional (e.g. a grant when the vat
is made), and what `Error`'s stack getter gives where the stack is not
observable.
