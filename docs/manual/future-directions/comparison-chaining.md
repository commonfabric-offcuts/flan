Comparison chaining
===================

Writing `a < b < c` to mean `a < b && b < c`. Today chaining comparison
operators is a syntax error (see [operator
clusters](../flan/operators.md#operator-clusters)).

Decided so far: not yet, since it raises questions of evaluating the
middle operand twice. If chaining comes, the compare operators `<=>` and
`:<=>:` stay unchained.

Open: whether to have it at all; and, if so, how the middle operand is
evaluated (once, by definition, is the likely answer).
