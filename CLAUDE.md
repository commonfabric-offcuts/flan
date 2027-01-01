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

The ground truth for the data model is this project's own copy of its
specification, `archive/labs/docs/specs/space-model-formal-spec/`
(`1-fabric-values.md` for the values, `2-hash-byte-format.md` for FID1,
`3-json-encoding.md` for FVJ1). `labs` has another data model now, which Flan
doesn't follow. See "Where the model comes from" in `docs/flan/values.md`.

The conformance fixtures this project imports come from `labs`:
`base/data-model/test/fixtures/` there, brought into `conformance/labs/` by
`scripts/dev-sync-labs-fixtures`.

## This project's own rules

* The manual (`docs/`, but for `docs/development/`), together with its
  reference, which is the doc comments of `src/flan-system/`, is the authority
  on syntax and behavior. "What goes where" in
  `docs/development/documentation-guidelines.md` states which of them covers
  what.
* How code is written: the `writing-code` skill.
* How a change is built, checked, and landed: the `development-process` skill.

## Temporary files

Use `/tmp/flan/`, not `/tmp/`, creating it first (`mkdir -p /tmp/flan`).
