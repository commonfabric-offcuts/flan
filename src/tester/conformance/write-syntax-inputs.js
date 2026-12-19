/**
 * Writes out the conformance suite's texts in one syntax, for an editor
 * grammar's check to parse. Usage:
 *
 *     node write-syntax-inputs.js <conformance-dir> <syntax> <out-dir>
 *
 * `<syntax>` is `flan` or `fval1`. `SyntaxInputs` states which of the cases'
 * files are texts in it, and which of them are skipped. `<out-dir>`, replaced
 * if it exists, gets:
 *
 * * `inputs/`: each text that must parse, as
 *   <code><i>case</i>/<i>name</i></code>, with the case's name and the
 *   file's, whether the file is in a case directory or inline.
 * * `inputs.list`: the absolute paths of those, one per line.
 * * `skipped.list`: the path and the reason for each text skipped, one per
 *   line.
 *
 * Reports the two counts on stdout. Exits 0 if it wrote any inputs, 1 if there
 * are none or a case file is malformed, 2 on usage problems.
 */

import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { argv, exit } from 'node:process';

import { CaseFile } from './CaseFile.js';
import { SyntaxInputs } from './SyntaxInputs.js';
import { loadFiles } from './loadFiles.js';

const args = argv.slice(2);

if ((args.length !== 3) || !SyntaxInputs.SYNTAXES.includes(args[1])) {
  console.error('Usage: node write-syntax-inputs.js <conformance-dir> '
    + `${SyntaxInputs.SYNTAXES.join('|')} <out-dir>`);
  exit(2);
}

const [conformanceDir, syntax] = args;
const outDir                   = resolve(args[2]);

// A `values` section holds bytes for a command to read, in no one syntax, so
// there is no need of the library, which decodes them.
const decodeValues = () => new Uint8Array(0);

const caseFiles = [];
let   errors    = 0;

for (const { caseFile, error } of CaseFile.parseEach(
  await loadFiles(conformanceDir), decodeValues)) {
  if (caseFile === null) {
    console.error(error?.message);
    errors++;
  } else {
    caseFiles.push(caseFile);
  }
}

if (errors !== 0) {
  exit(1);
}

const all     = SyntaxInputs.of(caseFiles, syntax);
const inputs  = all.filter((input) => input.skipReason === null);
const skipped = all.filter((input) => input.skipReason !== null);
const pathOf  = (input) => join(outDir, 'inputs', input.path);
const linesOf = (lines) => lines.map((line) => `${line}\n`).join('');

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

for (const input of inputs) {
  await mkdir(dirname(pathOf(input)), { recursive: true });
  await writeFile(pathOf(input), input.bytes);
}

await writeFile(join(outDir, 'inputs.list'), linesOf(inputs.map(pathOf)));
await writeFile(join(outDir, 'skipped.list'),
  linesOf(skipped.map(({ path, skipReason }) => `${path}: ${skipReason}`)));

console.log(`Wrote ${inputs.length} ${syntax} input(s) of the conformance `
  + `suite. Skipped ${skipped.length}, listed with the reasons in `
  + `${join(outDir, 'skipped.list')}.`);

if (inputs.length === 0) {
  console.error('No inputs found.');
  exit(1);
}
