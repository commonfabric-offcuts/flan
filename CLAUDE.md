Flan: Guidance for Coding Agents
================================

## Context

Flan is an experimental project of the Common Fabric organization. The
organization's dominant projects are
[`labs`](https://github.com/commonfabric/labs) (the Common Fabric runtime) and
`weaver`, each usually checked out beside this one (`../labs`, `../weaver`).
Where this project's own guidelines are silent, `labs` is the first place to
look.

In `labs` and other Common Fabric contexts, describe Flan as an experimental
prototype that helps drive the main implementations, not as a second
implementation of the data model.

`labs` is also where this project's ground truth lives:

* The data model's specification: `docs/specs/space-model-formal-spec/` in
  `labs` (`1-fabric-values.md` for the values, `2-hash-byte-format.md`,
  `3-json-encoding.md` for FVJ1).
* The conformance fixtures this project imports:
  `base/data-model/test/fixtures/` in `labs`, brought into `conformance/labs/`
  by `scripts/dev-sync-labs-fixtures`.

## This project's own rules

* The manual (`docs/manual/`), together with the generated reference
  (`docs/reference/`), is the authority on syntax and behavior. "What goes
  where" in `docs/development/documentation-guidelines.md` has which of them
  states what.
* How code is written: the `writing-code` skill.
* How a change is built, checked, and landed: the `development-process` skill.

## Temporary files

Use `/tmp/flan/`, not `/tmp/`, creating it first (`mkdir -p /tmp/flan`).
