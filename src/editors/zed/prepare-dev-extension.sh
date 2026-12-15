#!/bin/bash
#
# Builds the Flan and FVAL1 Tree-sitter grammars under `out/` and stages a
# local Zed dev extension under `out/zed-flan/`, backed by local Git snapshots
# of both built grammars under `out/`.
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

flanRepo="${outDir}/zed-flan-grammar-repo"
fval1Repo="${outDir}/zed-fval1-grammar-repo"
flanRev=$(git -C "${flanRepo}" rev-parse HEAD)
fval1Rev=$(git -C "${fval1Repo}" rev-parse HEAD)

rm -rf "${extDir}"
mkdir -p "${extDir}/languages/flan" "${extDir}/languages/fval1"

cp "${extSrc}/languages/flan/config.toml" "${extDir}/languages/flan/"
cp "${outDir}/tree-sitter-flan/queries/"*.scm "${extDir}/languages/flan/"

cp "${extSrc}/languages/fval1/config.toml" "${extDir}/languages/fval1/"
cp "${outDir}/tree-sitter-fval1/queries/"*.scm "${extDir}/languages/fval1/"

cat > "${extDir}/extension.toml" << EOF
id = "flan"
name = "Flan"
version = "0.1.0"
schema_version = 1
authors = ["Common Fabric"]
description = "Syntax highlighting for Flan and FVAL1."
repository = "https://github.com/commonfabric-offcuts/flan"

[grammars.flan]
repository = "file://${flanRepo}"
rev = "${flanRev}"

[grammars.fval1]
repository = "file://${fval1Repo}"
rev = "${fval1Rev}"
EOF

echo "Staged local Zed dev extension at: ${extDir}"
echo "In Zed, run 'zed: install dev extension' and select that directory."
