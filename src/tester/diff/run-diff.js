/**
 * Compares the behavior of two builds of `fvi`, or of `flan`, over a corpus,
 * and reports where they differ; `scripts/dev-diff` wraps it, and its
 * `--help` states the options. Node-only; the tool is `DiffTool`.
 *
 * Usage: `node run-diff.js <tree-dir> --baseline=<build> [<option>...]`,
 * where `<tree-dir>` is a built tree (`out/flan-js`) whose library
 * decodes the conformance suite's `values` sections and writes the generated
 * documents, and which is the build under test unless `--tree` names
 * another. `node run-diff.js --list` lists the modes and the generators.
 */

import { argv, exit } from 'node:process';

import { DiffTool } from './DiffTool.js';
import { FlanMode } from './FlanMode.js';
import { Generators } from './Generators.js';
import { Mode } from './Mode.js';

if (argv[2] === '--list') {
  const lists = [
    { title: 'Modes (`--only`):', list: Mode.ALL },
    { title: 'Modes, with `--tool=flan`:', list: FlanMode.ALL },
    { title: 'Generators (`--generate`):', list: Generators.VALUES },
    { title: 'Generators, with `--tool=flan`, beside those:',
      list:  Generators.PROGRAMS }
  ];
  const width = Math.max(...[
    ...Mode.ALL, ...FlanMode.ALL, ...Generators.ALL
  ].map((x) => x.name.length));

  for (const { title, list } of lists) {
    console.log(title);

    for (const { name, description } of list) {
      console.log(`  ${name.padEnd(width)}  ${description}`);
    }
  }

  exit(0);
}

exit(await DiffTool.main(argv.slice(2)));
