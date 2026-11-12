Coding Guidelines
=================

Coding guidelines for this project. This is the authoritative record for
style, layout, and other details. Some of these decisions are arbitrary, with
the point being that _consistency_ across the codebase is important and helps
with understanding and maintenance.

## File headers

Source files carry no copyright or license header comments, in any language.
The `commonfabric` project has not yet settled on a license; when it does, the
header convention gets defined here and applied to existing files.

## Attribution

Code copied or adapted from another source, or written with a specific
implementation in view and following its shape, carries a comment at the use
site naming that source (and its license, where known). Each package's
`README.md` lists its references: the specifications the code adheres to and the
projects it draws on, including the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project and `lactoserv`.

A passage that resembles a known public implementation without a source having
been consulted (an agent can reproduce code from memory) is listed under a
`### Possibly recalled` subsection of the package's References, in a bullet
starting with the literal tag `POSSIBLY-RECALLED:` (so `grep -rn
POSSIBLY-RECALLED` finds every one), naming the passage, what it resembles, and
the reasoning. Resolving one either turns it into a "Based on" comment at the
use site or removes the bullet.

## Checks that exist for the sake of an error message

A check whose only purpose is a nicer error message must be free when nothing
is wrong. Checks that improve an error at no measurable cost on the no-error
path are welcome: a comparison against a size the code already knows, a test
on a path that is already slow or rare, a count the code keeps anyway. A check
that costs something measurable on ordinary input, and exists only so that a
failure reads better, does not belong: make it free, or remove it and let the
underlying error show through.

"Measurable" means that it shows in the benchmarks on ordinary input
(`scripts/dev-bench --baseline=<tree>` compares two builds; see
`docs/development/building.md`). A check that is needed for correctness (one
without which the code would produce a wrong result rather than a worse
message) is a different matter, and this rule does not weigh against it.
