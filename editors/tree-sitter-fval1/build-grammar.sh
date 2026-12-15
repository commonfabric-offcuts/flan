#!/bin/bash
#
# Copies the FVAL1 Tree-sitter grammar sources into `out/tree-sitter-fval1/`
# and runs `tree-sitter generate --abi=14` there, leaving the source tree
# untouched.
#
# Usage:
#     editors/tree-sitter-fval1/build-grammar.sh [path-to-tree-sitter]

set -euo pipefail

scriptDir=$(cd "$(dirname "$0")" && pwd)
repoRoot=$(cd "${scriptDir}/../.." && pwd)
treeSitter="${1:-${TREE_SITTER:-tree-sitter}}"
outDir="${repoRoot}/out/tree-sitter-fval1"

if ! command -v "${treeSitter}" >/dev/null 2>&1; then
  echo "tree-sitter CLI not found: ${treeSitter}" >&2
  echo "Install tree-sitter-cli or pass its path as the first argument." >&2
  exit 1
fi

rm -rf "${outDir}"
mkdir -p "${outDir}"
cp -R \
  "${scriptDir}/grammar.js" \
  "${scriptDir}/package.json" \
  "${scriptDir}/tree-sitter.json" \
  "${scriptDir}/src" \
  "${scriptDir}/queries" \
  "${scriptDir}/test" \
  "${outDir}/"

(cd "${outDir}" && "${treeSitter}" generate --abi=14)
