#!/bin/bash
#
# Stages a local Zed dev extension in `out/zed-flan/`, backed by a local Git
# repository containing the current `editors/tree-sitter-flan/` tree.
#
# Usage:
#     editors/zed/prepare-dev-extension.sh
#
# Then in Zed: open the Command Palette, run `zed: install dev extension`,
# and select `out/zed-flan`.

set -euo pipefail

scriptDir=$(cd "$(dirname "$0")" && pwd)
repoRoot=$(cd "${scriptDir}/../.." && pwd)
grammarSrc="${repoRoot}/editors/tree-sitter-flan"
extSrc="${repoRoot}/editors/zed"

outDir="${repoRoot}/out/zed-flan"
grammarRepo="${repoRoot}/out/zed-flan-grammar-repo"

if [[ ! -f "${grammarSrc}/src/parser.c" ]]; then
  echo "Missing ${grammarSrc}/src/parser.c; run 'tree-sitter generate --abi=14' first." >&2
  exit 1
fi

rm -rf "${grammarRepo}"
mkdir -p "${grammarRepo}"
cp -R "${grammarSrc}/grammar.js" "${grammarSrc}/package.json" "${grammarSrc}/tree-sitter.json" "${grammarSrc}/src" "${grammarSrc}/queries" "${grammarRepo}/"

git -C "${grammarRepo}" init -q
git -C "${grammarRepo}" add -A
git -C "${grammarRepo}" -c user.name="Flan Local" -c user.email="local@flan.invalid" \
  commit -q -m "Local tree-sitter-flan snapshot"
rev=$(git -C "${grammarRepo}" rev-parse HEAD)

# Preserve any compiled `grammars/` cache? Clear it so Zed picks up the new rev cleanly.
rm -rf "${outDir}"
mkdir -p "${outDir}"
cp -R "${extSrc}/languages" "${outDir}/languages"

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
