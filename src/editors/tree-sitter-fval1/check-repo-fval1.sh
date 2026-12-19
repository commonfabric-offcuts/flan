#!/bin/bash
#
# Builds the FVAL1 Tree-sitter grammar into `out/tree-sitter-fval1/` and checks
# it:
# 1. Runs the Tree-sitter corpus and highlight tests (`tree-sitter test`).
# 2. Validates all query files (`highlights.scm`, `brackets.scm`, `indents.scm`,
#    `overrides.scm`).
# 3. Parses every `.fval` and `.fval1` file of the conformance suite's cases,
#    written out to `out/tree-sitter-fval1/conformance/` (but for those which
#    the suite expects to be syntax errors; see
#    `src/tester/conformance/SyntaxInputs.js`), and exits nonzero if any has an
#    `ERROR` or `MISSING` node.
#
# Everything is generated and run under `out/tree-sitter-fval1/`, leaving the
# source tree untouched.
#
# Usage:
#     src/editors/tree-sitter-fval1/check-repo-fval1.sh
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
grammarDir="${outDir}/tree-sitter-fval1"
suiteDir="${grammarDir}/conformance"

echo "==> Generating grammar in out/tree-sitter-fval1/..."
"${scriptDir}/build-grammar.sh"

echo "==> Running tree-sitter corpus and highlight tests..."
(cd "${grammarDir}" && run-tree-sitter test)

echo "==> Writing out the conformance suite's .fval and .fval1 files..."
node "${srcDir}/tester/conformance/write-syntax-inputs.js" \
  "${projectDir}/conformance" fval1 "${suiteDir}"
IFS= read -r firstFile < "${suiteDir}/inputs.list"

echo "==> Validating query files..."
for q in highlights.scm brackets.scm indents.scm overrides.scm; do
  (cd "${grammarDir}" && run-tree-sitter query "queries/${q}" "${firstFile}" >/dev/null)
done

echo "==> Parsing the conformance suite's .fval and .fval1 files..."
(cd "${grammarDir}" \
  && run-tree-sitter parse --quiet --stat --paths "${suiteDir}/inputs.list")
echo "All $(wc -l < "${suiteDir}/inputs.list" | tr -d ' ') .fval and .fval1" \
  "files parsed cleanly" \
  "($(wc -l < "${suiteDir}/skipped.list" | tr -d ' ') skipped)."
