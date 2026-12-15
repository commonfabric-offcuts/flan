#!/bin/bash
#
# Tests the Flan Tree-sitter grammar:
# 1. Runs Tree-sitter corpus tests (`tree-sitter test`).
# 2. Verifies query files match between `editors/tree-sitter-flan/queries/`
#    and `editors/zed/languages/flan/`.
# 3. Parses every `.flan` file under `src/flan-system/`, `conformance/flan/`,
#    and `docs/` and exits nonzero if any file has an `ERROR` or `MISSING` node.
#
# Usage:
#     editors/tree-sitter-flan/check-repo-flan.sh [path-to-tree-sitter]

set -euo pipefail

scriptDir=$(cd "$(dirname "$0")" && pwd)
repoRoot=$(cd "${scriptDir}/../.." && pwd)
treeSitter="${1:-${TREE_SITTER:-tree-sitter}}"

if ! command -v "${treeSitter}" >/dev/null 2>&1; then
  echo "tree-sitter CLI not found: ${treeSitter}" >&2
  echo "Install tree-sitter-cli or pass its path as the first argument." >&2
  exit 1
fi

echo "==> Checking query sync between tree-sitter-flan and zed..."
diff -ru "${scriptDir}/queries" "${repoRoot}/editors/zed/languages/flan" --exclude=config.toml

echo "==> Running tree-sitter corpus tests..."
(cd "${scriptDir}" && "${treeSitter}" test)

echo "==> Validating query files against fviMain.flan..."
for q in highlights.scm brackets.scm indents.scm outline.scm; do
  (cd "${scriptDir}" && "${treeSitter}" query "queries/${q}" "${repoRoot}/src/flan-system/programs/fviMain.flan" >/dev/null)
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

(cd "${scriptDir}" && "${treeSitter}" parse --quiet --stat "${flanFiles[@]}")
echo "All ${#flanFiles[@]} .flan files parsed cleanly."
