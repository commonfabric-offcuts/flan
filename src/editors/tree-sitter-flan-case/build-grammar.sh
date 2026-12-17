#!/bin/bash
#
# Copies the case file Tree-sitter grammar sources into
# `out/tree-sitter-flan-case/` and runs `tree-sitter generate --abi=14` there,
# leaving the source tree untouched.
#
# Usage:
#     src/editors/tree-sitter-flan-case/build-grammar.sh
#
# Runs the Tree-sitter CLI (`tree-sitter`) that `scripts/dev-install-deps`
# installs into `out/editors/` (with `--editors`, or with no scope); if it is
# not installed, says so, names that command, and exits nonzero. Runs with
# networking denied; `--unrestricted` opts out (see "No networking" in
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

require-tree-sitter
exit-if-missing-deps

set -euo pipefail

scriptDir=$(cd "$(dirname "$0")" && pwd)
grammarDir="${outDir}/tree-sitter-flan-case"

rm -rf "${grammarDir}"
mkdir -p "${grammarDir}"
cp -R \
  "${scriptDir}/grammar.js" \
  "${scriptDir}/package.json" \
  "${scriptDir}/tree-sitter.json" \
  "${scriptDir}/src" \
  "${scriptDir}/queries" \
  "${scriptDir}/test" \
  "${grammarDir}/"

(cd "${grammarDir}" && run-tree-sitter generate --abi=14)
