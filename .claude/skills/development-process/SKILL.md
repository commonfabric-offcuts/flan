---
name: development-process
description: How a change to Flan is built, checked, compared, benchmarked, and landed, pointing to `docs/development/building.md` for the commands. Use when setting up a worktree, before committing, before opening a pull request, or when a change could affect behavior or speed.
---

# Developing Flan

This skill is a map. The commands and their options are documented in
`docs/development/building.md`, which is authoritative; read the section
named for each step.

## The steps

* **Setup** ("First-time setup", "Prerequisites"): `scripts/dev-install-deps`
  installs what the other scripts need. They run with networking denied.
* **Work in a worktree**, under `.worktrees/`, on a branch of its own.
* **Check** ("Checking a change"): `scripts/dev-check` runs the everyday set
  before a commit is merged; `scripts/dev-check --full` runs everything, for
  releases. After a change to the CLIs' own code, also run
  `scripts/dev-conformance --sea`, the whole suite through the binary.
* **Conformance** ("Conformance", and `conformance/README.md`): a change in
  behavior comes with conformance cases; the manual's examples are run by
  `scripts/dev-lint --docs`.
* **Compare builds** ("Comparing two builds' behavior"): `scripts/dev-diff`
  against a baseline build shows every change in output, which should be
  only the intended ones.
* **Benchmark** ("Benchmarking"): `scripts/dev-bench` for a change that could
  affect speed, measured at a calm load; a regression is explained, removed,
  or accepted explicitly.
* **Land through a pull request**: with the branch's check passing, push
  the branch and open a pull request into `main`. CI ("Continuous
  integration") runs the everyday set on the pull request merged with
  `main`, again on each push, and the full set but for the JS build's
  conformance runs once it is merged. A person merges it; an agent does
  not.

## For comparison

`labs` documents its own gates in `labs` `docs/development/automated-gates.md`
and its review values in `labs` `.claude/skills/cf-review/SKILL.md`; the
values carry over (correctness first; docs, comments, and examples kept
coherent with behavior; tests that guard the principle, not the
implementation), though the commands do not.
