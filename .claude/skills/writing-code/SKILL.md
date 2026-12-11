---
name: writing-code
description: Which documents govern code and docs in Flan, and the order in which to consult them (this project's guidelines first, then `labs` and `lactoserv`). Use before writing or changing code, tests, or documentation anywhere in this repository.
---

# Writing code in Flan

This skill is a map, not a copy of the rules. The rules live in the documents
below; read them there, since copies go stale.

All paths are relative to the repo root unless they say `labs`.

## Read these first

* `docs/development/coding-guidelines/README.md`: the rules for every
  language, and how to settle a point they don't cover.
* The language's own page beside it: `javascript.md`, `rust.md`, or
  `flan.md` (Flan in the system, the tests, and the manual).
* `docs/development/coding-guidelines/agent-guidance.md`: what applies to an
  AI agent and not to a human contributor (possibly recalled code, among
  other things).
* `docs/development/documentation-guidelines.md`: for any documentation,
  doc comments, error messages, and the changelog.
* `docs/development/implementation-notes.md`: the design rules the code
  follows.

## Where this project's guidelines are silent

As the coding guidelines say, consult the conventions of `labs` and of
[`lactoserv`](https://github.com/danfuzz/lactoserv): if only one covers the
point, follow it; if both do and agree, follow them; if they differ, ask.
Either way, the settled answer is then written into this project's
guidelines. The `labs` documents to consult:

* `labs` `docs/development/DEVELOPMENT.md`: style, design principles, and
  "Word choice".
* `labs` `docs/development/code-comment-style.md`: how comments are written.
* `labs` `.claude/skills/writing-code/SKILL.md`: the same kind of map for
  `labs` (TypeScript and Deno; take what is language-neutral).

The deliberate differences from `labs` are listed in the coding guidelines,
under "Deliberate differences from `labs`". Those are not reopened by
consulting `labs`.
