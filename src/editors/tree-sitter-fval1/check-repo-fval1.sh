#!/bin/bash
#
# Builds the FVAL1 Tree-sitter grammar into `out/tree-sitter-fval1/` and checks
# it:
# 1. Runs the Tree-sitter corpus and highlight tests (`tree-sitter test`).
# 2. Validates all query files (`highlights.scm`, `brackets.scm`, `indents.scm`,
#    `overrides.scm`).
# 3. Extracts valid FVAL1 inputs from `conformance/fval1/` into
#    `out/tree-sitter-fval1/conformance-fval/` (skipping `-rejects.txt` and
#    error-expecting fixtures) and verifies every one parses with no `ERROR` or
#    `MISSING` nodes.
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
fvalOutDir="${grammarDir}/conformance-fval"

echo "==> Generating grammar in out/tree-sitter-fval1/..."
"${scriptDir}/build-grammar.sh"

echo "==> Running tree-sitter corpus and highlight tests..."
(cd "${grammarDir}" && run-tree-sitter test)

echo "==> Extracting valid FVAL1 conformance fixtures into out/tree-sitter-fval1/conformance-fval/..."
rm -rf "${fvalOutDir}"
mkdir -p "${fvalOutDir}"

node - "${projectDir}/conformance/fval1" "${fvalOutDir}" << 'EOF'
const fs = require('node:fs');
const path = require('node:path');

const [conformanceRoot, outDir] = process.argv.slice(2);

function walk(dir) {
  const result = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      result.push(...walk(full));
    } else if (entry.name.endsWith('.txt')) {
      result.push(full);
    }
  }
  return result.sort();
}

let written = 0;
let skippedErrorFixtures = 0;

for (const file of walk(conformanceRoot)) {
  const rel = path.relative(conformanceRoot, file);
  if (rel.includes('rejects')) {
    continue;
  }

  const text = fs.readFileSync(file, 'utf8');
  const lines = text.split('\n');

  // Collect embedded `*.fval:` file blocks and track which filenames are only
  // used in commands that expect a non-zero exit status (syntax-error tests).
  const embedded = [];
  const commands = [];

  let i = 0;
  while (i < lines.length) {
    const fileMatch = /^([a-zA-Z0-9_.-]+\.fval):$/.exec(lines[i]);
    if (fileMatch) {
      const name = fileMatch[1];
      i++;
      const body = [];
      while (i < lines.length && lines[i] !== '--' && !lines[i].startsWith('-- ')) {
        body.push(lines[i]);
        i++;
      }
      embedded.push({ name, content: body.join('\n') });
      i++;
      continue;
    }

    if (lines[i].startsWith('$ ')) {
      let cmd = lines[i];
      i++;
      let expected = '';
      while (i < lines.length && !lines[i].startsWith('$ ') && !/^[a-zA-Z0-9_.-]+\.fval:$/.test(lines[i])) {
        expected += lines[i] + '\n';
        i++;
      }
      const failed = /\bexit\s+[12]\b/.test(expected);
      commands.push({ cmd, failed });
      continue;
    }

    i++;
  }

  for (const item of embedded) {
    const referencing = commands.filter(c => c.cmd.includes(item.name));
    if (referencing.length > 0 && referencing.every(c => c.failed)) {
      skippedErrorFixtures++;
      continue;
    }
    written++;
    const safeName = `${String(written).padStart(4, '0')}_${rel.replace(/[^a-zA-Z0-9]/g, '_')}_${item.name}`;
    fs.writeFileSync(path.join(outDir, safeName), item.content + '\n');
  }
}

console.log(`Extracted ${written} valid FVAL1 fixtures (skipped ${skippedErrorFixtures} error-expecting fixtures).`);
EOF

fvalFiles=()
while IFS= read -r file; do
  fvalFiles+=("${file}")
done < <(find "${fvalOutDir}" -name '*.fval' | sort)

if [[ ${#fvalFiles[@]} -eq 0 ]]; then
  echo "No .fval fixtures extracted." >&2
  exit 1
fi

echo "==> Validating query files..."
for q in highlights.scm brackets.scm indents.scm overrides.scm; do
  (cd "${grammarDir}" && run-tree-sitter query "queries/${q}" "${fvalFiles[0]}" >/dev/null)
done

echo "==> Parsing all extracted conformance/fval1/ fixtures..."
(cd "${grammarDir}" && run-tree-sitter parse --quiet --stat "${fvalFiles[@]}")
echo "All ${#fvalFiles[@]} FVAL1 conformance fixtures parsed cleanly."
