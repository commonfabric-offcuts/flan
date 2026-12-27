Agent Guidance
==============

Guidance for an AI coding agent working on this project, in addition to the
[coding guidelines](./README.md) that apply to everyone. It covers what follows
from an agent working differently from a human contributor, chiefly that an
agent can reproduce text it has seen without knowing that it is doing so.

## Possibly recalled code

An agent can reproduce code from memory, verbatim or nearly, so for an agent a
source "in view" includes one it recalls, not only one it has read while
working. So when an agent writes an implementation of something well known (a
decoder, a codec, a color table, a shim), it checks the result against the
public implementations it resembles, and then either attributes it, as
[attribution](./README.md#attribution) requires, or, where it cannot tell
whether a passage is recalled, lists the passage as possibly recalled. It does
not assert that such code is original.

A possibly recalled passage is listed under a `### Possibly recalled`
subsection of the package's References, in a bullet starting with the literal
tag `POSSIBLY-RECALLED:` (so `grep -rn POSSIBLY-RECALLED` finds every one),
naming the passage, what it resembles, and the reasoning. A maintainer resolves
each one, either into a "Based on" comment at the use site or by removing the
bullet; an agent does not resolve its own.

## References come from the source

The same goes for what a reference names: a section of a specification, a path
in another project, a URL, a version. An agent writes one from the source
itself, read while working, not from recall, which can be wrong or out of date
while sounding right. A path into the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project that was right for an
earlier state of it is the typical case.

## The other half of a mirrored design

When work builds one half of a design that mirrors another (the static side
of a class mirroring its instance side, say), an agent lists each feature of
the existing half and checks that the new half has a counterpart, or a stated
reason for not having one, and names each gap in its report, whether or not
the task mentioned it. Likewise, when a design states an equivalence (a
static block is, in effect, the class's constructor), the agent carries it
through to its consequences and checks them, rather than keeping a familiar
model from another language and patching around the difference.

## Checks to run after writing

Two mistakes are easy for an agent to make and hard to notice while writing:
restating a rule on every page where it is relevant, and describing a change
(what the code or text used to be, or a test that the old form is gone) rather
than the result. Both are rules for everyone, each with a mechanical check
beside it: [one statement per
rule](../documentation-guidelines.md#one-statement-per-rule) and [the project as
it is, not as it was](./README.md#the-project-as-it-is-not-as-it-was). An agent
runs those checks over its own change before calling it done, rather than
trusting a reread to catch them.

A third such mistake is prose which is compressed until it is hard to read, or
which has a figure of speech where a technical term would do. The rules are
[plain prose](../documentation-guidelines.md#plain-prose) and [word
choice](../documentation-guidelines.md#word-choice). They cover commit messages
and the descriptions of pull requests, too. An agent searches the lines which
its change adds for these, and rewrites each sentence which has one, unless the
use is literal:

* "answers", "spells", "meets", "refuses", and "rejects".
* "of which no", "which makes no", "as it runs", "as it stands", and "rests on".
* "alone" or "which ... does not" at the end of a sentence, which often marks a
  case stated by its complement.

For a change as a whole, an agent runs the checks that bear on it and leaves the
rest to the pull request's CI (see [checking a
change](../building.md#checking-a-change)). A change to syntax, to types, or to
output is also checked against a build made before it with `scripts/dev-diff`
(see [comparing two builds'
behavior](../building.md#comparing-two-builds-behavior)), not with a comparison
written for the occasion. An expectations file kept for such a check goes in
`src/tester/diff/examples/` with its removal date, and the files whose date has
passed are removed at the start of a work session (see [example expectation
files](../building.md#example-expectation-files)).

The dev scripts run with networking denied (see [no
networking](../building.md#no-networking)). In a new checkout or worktree,
`scripts/dev-install-deps` comes first, run directly, since it is the script
that fetches. If a script fails because it has no network, then either something
is not installed, or the script breaks the rule. The remedy is the install step
or a fix to the script, not `--unrestricted`.
