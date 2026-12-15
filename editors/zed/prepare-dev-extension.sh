#!/bin/bash
#
# Builds the Flan Tree-sitter grammar under `out/tree-sitter-flan/` and stages a
# local Zed dev extension under `out/zed-flan/`, backed by a local Git snapshot
# of the built grammar under `out/zed-flan-grammar-repo/`.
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
grammarBuildDir="${repoRoot}/out/tree-sitter-flan"
extSrc="${repoRoot}/editors/zed"

outDir="${repoRoot}/out/zed-flan"
grammarRepo="${repoRoot}/out/zed-flan-grammar-repo"

"${repoRoot}/editors/tree-sitter-flan/build-grammar.sh" "${treeSitter}"

rm -rf "${grammarRepo}"
mkdir -p "${grammarRepo}"
cp -R \
  "${grammarBuildDir}/grammar.js" \
  "${grammarBuildDir}/package.json" \
  "${grammarBuildDir}/tree-sitter.json" \
  "${grammarBuildDir}/src" \
  "${grammarBuildDir}/queries" \
  "${grammarRepo}/"

git -C "${grammarRepo}" init -q
git -C "${grammarRepo}" add -A
git -C "${grammarRepo}" -c user.name="Flan Local" -c user.email="local@flan.invalid" \
  commit -q -m "Local tree-sitter-flan snapshot"
rev=$(git -C "${grammarRepo}" rev-parse HEAD)

rm -rf "${outDir}"
mkdir -p "${outDir}/languages/flan"
cp "${extSrc}/languages/flan/config.toml" "${outDir}/languages/flan/"
cp "${grammarBuildDir}/queries/"*.scm "${outDir}/languages/flan/"

cat > "${outDir}/extension.toml" << EOF
id = "flan"
name = "Flan"
version = "0.1.0"
schema_version = 1
authors = ["Common Fabric"]
description = "Syntax highlighting for the Flan language."
repository = "https://github.com/commonfabric-offcuts/flan"

[grammars.flan]
repository = "file://${grammarRepo}"
rev = "${rev}"
EOF

echo "Staged local Zed dev extension at: ${outDir}"
echo "In Zed, run 'zed: install dev extension' and select that directory."
