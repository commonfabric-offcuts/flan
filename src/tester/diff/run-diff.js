/**
 * Compares the behavior of two builds of `fvi` over a corpus, and reports
 * where they differ; `scripts/dev-diff` wraps it, and its `--help` states
 * the options. Node-only; the tool is `DiffTool`.
 *
 * Usage: `node run-diff.js <tree-dir> --baseline=<build> [<option>...]`,
 * where `<tree-dir>` is a built tree (`out/fabrival-js`) whose library
 * decodes the conformance suite's `values` sections and writes the generated
 * documents, and which is the build under test unless `--tree` names
 * another. `node run-diff.js --list` lists the modes and the generators.
 */

import { argv, exit } from 'node:process';

import { DiffTool } from './DiffTool.js';
import { Generators } from './Generators.js';
import { Mode } from './Mode.js';

if (argv[2] === '--list') {
  const width = Math.max(...[...Mode.ALL, ...Generators.ALL]
    .map((x) => x.name.length));

  console.log('Modes (`--only`):');

  for (const mode of Mode.ALL) {
    console.log(`  ${mode.name.padEnd(width)}  ${mode.description}`);
  }

  console.log('Generators (`--generate`):');

  for (const generator of Generators.ALL) {
    console.log(`  ${generator.name.padEnd(width)}  ${generator.description}`);
  }

  exit(0);
}

exit(await DiffTool.main(argv.slice(2)));
