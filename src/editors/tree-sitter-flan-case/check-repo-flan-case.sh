#!/bin/bash
#
# Builds the case file Tree-sitter grammar into `out/tree-sitter-flan-case/` and
# checks it:
# 1. Runs the Tree-sitter corpus tests (`tree-sitter test`).
# 2. Validates all query files (`highlights.scm`, `injections.scm`,
#    `brackets.scm`, `overrides.scm`) against a case file.
# 3. Parses every case file under `conformance/` and exits nonzero if any file
#    has an `ERROR` or `MISSING` node.
#
# Everything is generated and run under `out/tree-sitter-flan-case/`, leaving
# the source tree untouched.
#
# Usage:
#     src/editors/tree-sitter-flan-case/check-repo-flan-case.sh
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
grammarDir="${outDir}/tree-sitter-flan-case"

echo "==> Generating grammar in out/tree-sitter-flan-case/..."
"${scriptDir}/build-grammar.sh"

echo "==> Running tree-sitter corpus tests..."
(cd "${grammarDir}" && run-tree-sitter test)

caseFiles=()
while IFS= read -r file; do
  caseFiles+=("${file}")
done < <(find "${projectDir}/conformance" -name '*.txt' | sort)

if [[ ${#caseFiles[@]} -eq 0 ]]; then
  echo "No case files found." >&2
  exit 1
fi

echo "==> Validating query files..."
for q in highlights.scm injections.scm brackets.scm overrides.scm; do
  (cd "${grammarDir}" && run-tree-sitter query "queries/${q}" "${caseFiles[0]}" >/dev/null)
done

echo "==> Parsing all case files under conformance/..."
(cd "${grammarDir}" && run-tree-sitter parse --quiet --stat "${caseFiles[@]}")
echo "All ${#caseFiles[@]} case files parsed cleanly."
