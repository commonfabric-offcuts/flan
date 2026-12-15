#!/bin/bash
#
# Builds the Flan and FVAL1 Tree-sitter grammars under `out/` and stages a
# local Zed dev extension under `out/zed-flan/`, backed by local Git snapshots
# of both built grammars under `out/`.
#
# Usage:
#     editors/zed/prepare-dev-extension.sh [path-to-tree-sitter]
#
# Then in Zed: open the Command Palette, run `zed: install dev extension`,
# and select `out/zed-flan`.

set -euo pipefail

scriptDir=$(cd "$(dirname "$0")" && pwd)
repoRoot=$(cd "${scriptDir}/../.." && pwd)
treeSitter="${1:-${TREE_SITTER:-tree-sitter}}"
extSrc="${repoRoot}/editors/zed"
outDir="${repoRoot}/out/zed-flan"

snapshot_grammar() {
  local name="$1"
  local buildDir="${repoRoot}/out/tree-sitter-${name}"
  local repoDir="${repoRoot}/out/zed-${name}-grammar-repo"

  "${repoRoot}/editors/tree-sitter-${name}/build-grammar.sh" "${treeSitter}"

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

flanRepo="${repoRoot}/out/zed-flan-grammar-repo"
fval1Repo="${repoRoot}/out/zed-fval1-grammar-repo"
flanRev=$(git -C "${flanRepo}" rev-parse HEAD)
fval1Rev=$(git -C "${fval1Repo}" rev-parse HEAD)

rm -rf "${outDir}"
mkdir -p "${outDir}/languages/flan" "${outDir}/languages/fval1"

cp "${extSrc}/languages/flan/config.toml" "${outDir}/languages/flan/"
cp "${repoRoot}/out/tree-sitter-flan/queries/"*.scm "${outDir}/languages/flan/"

cp "${extSrc}/languages/fval1/config.toml" "${outDir}/languages/fval1/"
cp "${repoRoot}/out/tree-sitter-fval1/queries/"*.scm "${outDir}/languages/fval1/"

cat > "${outDir}/extension.toml" << EOF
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

echo "Staged local Zed dev extension at: ${outDir}"
echo "In Zed, run 'zed: install dev extension' and select that directory."
