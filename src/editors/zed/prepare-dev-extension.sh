#!/bin/bash
#
# Builds the Flan, FVAL1, and case file Tree-sitter grammars under `out/` and
# stages a local Zed dev extension under `out/zed-flan/`, backed by local Git
# snapshots of the built grammars under `out/`. The extension's version is that
# of the `flan` package, which is the project's.
#
# Usage:
#     src/editors/zed/prepare-dev-extension.sh
#
# Then in Zed: open the Command Palette, run `zed: install dev extension`,
# and select `out/zed-flan`.
#
# Runs the Tree-sitter CLI (`tree-sitter`) that `scripts/dev-install-deps`
# installs into `out/editors/` (with `--editors`, or with no scope); if it is
# not installed, says so, names that command, and exits nonzero. Runs with
# networking denied; `--unrestricted` opts out (see "No networking" in
# `docs/development/building.md`).

. "$(dirname "$0")/../../../scripts/lib/dev-common.sh" || exit "$?"

for arg in "$@"; do
  case "${arg}" in
    --help|-h)
      sed -n '3,/^$/p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown option: ${arg}" 1>&2
      exit 2
      ;;
  esac
done

require-tree-sitter
exit-if-missing-deps

set -euo pipefail

extSrc="${projectDir}/src/editors/zed"
extDir="${outDir}/zed-flan"
version=$(node -p 'require(process.argv[1]).version' \
  "${srcDir}/flan-js/flan/package.json")

snapshot_grammar() {
  local name="$1"
  local buildDir="${outDir}/tree-sitter-${name}"
  local repoDir="${outDir}/zed-${name}-grammar-repo"

  "${projectDir}/src/editors/tree-sitter-${name}/build-grammar.sh"

  rm -rf "${repoDir}"
  mkdir -p "${repoDir}"
  cp -R \
    "${buildDir}/grammar.js" \
    "${buildDir}/package.json" \
    "${buildDir}/tree-sitter.json" \
    "${buildDir}/src" \
    "${buildDir}/queries" \
    "${repoDir}/"

  git -C "${repoDir}" init -q
  git -C "${repoDir}" add -A
  git -C "${repoDir}" -c user.name="Flan Local" -c user.email="local@flan.invalid" \
    commit -q -m "Local tree-sitter-${name} snapshot"
}

snapshot_grammar flan
snapshot_grammar fval1
snapshot_grammar flan-case

flanRepo="${outDir}/zed-flan-grammar-repo"
fval1Repo="${outDir}/zed-fval1-grammar-repo"
flanCaseRepo="${outDir}/zed-flan-case-grammar-repo"
flanRev=$(git -C "${flanRepo}" rev-parse HEAD)
fval1Rev=$(git -C "${fval1Repo}" rev-parse HEAD)
flanCaseRev=$(git -C "${flanCaseRepo}" rev-parse HEAD)

rm -rf "${extDir}"

for name in flan fval1 flan-case; do
  mkdir -p "${extDir}/languages/${name}"
  cp "${extSrc}/languages/${name}/config.toml" "${extDir}/languages/${name}/"
  cp "${outDir}/tree-sitter-${name}/queries/"*.scm "${extDir}/languages/${name}/"
done

cat > "${extDir}/extension.toml" << EOF
id = "flan"
name = "Flan"
version = "${version}"
schema_version = 1
authors = ["Common Fabric"]
description = "Syntax highlighting for Flan, FVAL1, and conformance case files."
repository = "https://github.com/commonfabric-offcuts/flan"

[grammars.flan]
repository = "file://${flanRepo}"
rev = "${flanRev}"

[grammars.fval1]
repository = "file://${fval1Repo}"
rev = "${fval1Rev}"

[grammars.flan_case]
repository = "file://${flanCaseRepo}"
rev = "${flanCaseRev}"
EOF

echo "Staged local Zed dev extension, version ${version}, at: ${extDir}"
echo "In Zed, run 'zed: install dev extension' and select that directory."
