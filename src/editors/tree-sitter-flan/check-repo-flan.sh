#!/bin/bash
#
# Builds the Flan Tree-sitter grammar into `out/tree-sitter-flan/` and checks it:
# 1. Runs the Tree-sitter corpus and highlight tests (`tree-sitter test`).
# 2. Validates all five query files against `fviMain.flan`.
# 3. Parses every `.flan` file under `src/flan-system/`, `conformance/flan/`,
#    and `docs/` and exits nonzero if any file has an `ERROR` or `MISSING` node.
#
# Everything is generated and run under `out/tree-sitter-flan/`, leaving the
# source tree untouched.
#
# Usage:
#     src/editors/tree-sitter-flan/check-repo-flan.sh
#
# Runs the Tree-sitter CLI (`tree-sitter`) that `scripts/dev-install-deps`
# installs into `out/editors/` (with `--editors`, or with no scope), which
# compiles the parser with the C compiler (`cc`); if either is missing, says
# so and how to install it, and exits nonzero. Runs with networking denied;
# `--unrestricted` opts out (see "No networking" in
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

require-scope editors
exit-if-missing-deps

set -euo pipefail

scriptDir=$(cd "$(dirname "$0")" && pwd)
grammarDir="${outDir}/tree-sitter-flan"

echo "==> Generating grammar in out/tree-sitter-flan/..."
"${scriptDir}/build-grammar.sh"

echo "==> Running tree-sitter corpus and highlight tests..."
(cd "${grammarDir}" && run-tree-sitter test)

echo "==> Validating query files against fviMain.flan..."
for q in highlights.scm brackets.scm indents.scm outline.scm overrides.scm; do
  (cd "${grammarDir}" && run-tree-sitter query "queries/${q}" "${projectDir}/src/flan-system/programs/fviMain.flan" >/dev/null)
done

echo "==> Parsing all repo .flan files..."
flanFiles=()
while IFS= read -r file; do
  flanFiles+=("${file}")
done < <(find "${projectDir}/src/flan-system" "${projectDir}/conformance/flan" "${projectDir}/docs" -name '*.flan' 2>/dev/null | sort)

if [[ ${#flanFiles[@]} -eq 0 ]]; then
  echo "No .flan files found." >&2
  exit 1
fi

(cd "${grammarDir}" && run-tree-sitter parse --quiet --stat "${flanFiles[@]}")
echo "All ${#flanFiles[@]} .flan files parsed cleanly."
