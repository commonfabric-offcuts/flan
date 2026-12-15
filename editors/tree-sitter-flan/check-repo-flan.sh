#!/bin/bash
#
# Builds the Flan Tree-sitter grammar into `out/tree-sitter-flan/` and checks it:
# 1. Runs Tree-sitter corpus tests (`tree-sitter test`).
# 2. Validates all four query files against `fviMain.flan`.
# 3. Parses every `.flan` file under `src/flan-system/`, `conformance/flan/`,
#    and `docs/` and exits nonzero if any file has an `ERROR` or `MISSING` node.
#
# Everything is generated and run under `out/tree-sitter-flan/`, leaving the
# source tree untouched.
#
# Usage:
#     editors/tree-sitter-flan/check-repo-flan.sh [path-to-tree-sitter]

set -euo pipefail

scriptDir=$(cd "$(dirname "$0")" && pwd)
repoRoot=$(cd "${scriptDir}/../.." && pwd)
treeSitter="${1:-${TREE_SITTER:-tree-sitter}}"
outDir="${repoRoot}/out/tree-sitter-flan"

echo "==> Generating grammar in out/tree-sitter-flan/..."
"${scriptDir}/build-grammar.sh" "${treeSitter}"

echo "==> Running tree-sitter corpus tests..."
(cd "${outDir}" && "${treeSitter}" test)

echo "==> Validating query files against fviMain.flan..."
for q in highlights.scm brackets.scm indents.scm outline.scm; do
  (cd "${outDir}" && "${treeSitter}" query "queries/${q}" "${repoRoot}/src/flan-system/programs/fviMain.flan" >/dev/null)
done

echo "==> Parsing all repo .flan files..."
flanFiles=()
while IFS= read -r file; do
  flanFiles+=("${file}")
done < <(find "${repoRoot}/src/flan-system" "${repoRoot}/conformance/flan" "${repoRoot}/docs" -name '*.flan' 2>/dev/null | sort)

if [[ ${#flanFiles[@]} -eq 0 ]]; then
  echo "No .flan files found." >&2
  exit 1
fi

(cd "${outDir}" && "${treeSitter}" parse --quiet --stat "${flanFiles[@]}")
echo "All ${#flanFiles[@]} .flan files parsed cleanly."
