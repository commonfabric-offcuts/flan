#!/bin/bash
#
# Builds the Flan Tree-sitter grammar into `out/tree-sitter-flan/` and checks it:
# 1. Runs the Tree-sitter corpus and highlight tests (`tree-sitter test`).
# 2. Checks the highlights of doc comments' sections of arguments and result
#    (`test/doc-sections/`).
# 3. Validates all five query files against `fviMain.flan`.
# 4. Parses every `.flan` file under `src/flan-system/`, `src/examples/`, and
#    `docs/`, and every `.flan` file of the conformance suite's cases, written
#    out to `out/tree-sitter-flan/conformance/` (but for those which the suite
#    expects to be syntax errors; see
#    `src/tester/conformance/SyntaxInputs.js`), and exits nonzero if any has an
#    `ERROR` or `MISSING` node.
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

# A doc comment's lines are its text, so `tree-sitter test`'s assertions (each
# a comment on a line after the one it checks) cannot reach into one. The
# keyword and parameter captures of the highlights query over a test file
# are compared with the expected ones instead, each as
# `<row>:<column>-<row>:<column> <capture> <text>`, from 0.
echo "==> Checking doc comment section highlights..."
docTestDir="${scriptDir}/test/doc-sections"
captureLine='s/^ *pattern: *[0-9]+, capture: [0-9]+ - '
captureLine+='(keyword|variable\.parameter), '
captureLine+='start: \(([0-9]+), ([0-9]+)\), end: \(([0-9]+), ([0-9]+)\), '
captureLine+='text: `([^`]*)`$/\2:\3-\4:\5 \1 \6/p'
(cd "${grammarDir}" \
  && run-tree-sitter query --captures queries/highlights.scm \
    "${docTestDir}/doc-sections.flan") \
  | sed -nE "${captureLine}" \
  | diff -u "${docTestDir}/doc-sections.expected" - \
  || {
    echo 'Doc comment section highlights differ from the expected ones.' 1>&2
    exit 1
  }

echo "==> Validating query files against fviMain.flan..."
for q in highlights.scm brackets.scm indents.scm outline.scm overrides.scm; do
  (cd "${grammarDir}" && run-tree-sitter query "queries/${q}" "${projectDir}/src/flan-system/programs/fviMain.flan" >/dev/null)
done

echo "==> Writing out the conformance suite's .flan files..."
suiteDir="${grammarDir}/conformance"
node "${srcDir}/tester/conformance/write-syntax-inputs.js" \
  "${projectDir}/conformance" flan "${suiteDir}"

echo "==> Parsing all repo .flan files..."
fileList="${grammarDir}/files.list"
find "${srcDir}/flan-system" "${srcDir}/examples" "${projectDir}/docs" \
    -name '*.flan' \
  | sort > "${fileList}"

if [[ ! -s ${fileList} ]]; then
  echo "No .flan files found." >&2
  exit 1
fi

cat "${suiteDir}/inputs.list" >> "${fileList}"

(cd "${grammarDir}" \
  && run-tree-sitter parse --quiet --stat --paths "${fileList}")
echo "All $(wc -l < "${fileList}" | tr -d ' ') .flan files parsed cleanly" \
  "($(wc -l < "${suiteDir}/skipped.list" | tr -d ' ') skipped)."
