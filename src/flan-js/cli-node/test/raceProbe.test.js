/* global console */

import * as childProcess from 'node:child_process';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';

const path = (/** @type {string} */ p) =>
  fileURLToPath(new URL(p, import.meta.url));

test('TEMPORARY: repeats a session with `Ctrl-Z`', () => {
  for (const [runs, parallel, ...names] of [
    ['20', '4', 'kernel'], ['20', '4', 'in_entry'],
    ['100', '3', 'original', 'at_prompt', 'many'],
    ['150', '24', 'original', 'at_prompt', 'many']
  ]) {
    const res = childProcess.spawnSync('python3', [
      path('./raceProbe.py'), process.execPath,
      path('../../flan-cmd/bin/flan.js'), runs, parallel, ...names
    ], { encoding: 'utf-8', timeout: 400_000 });

    console.log(`RACE runs ${runs} parallel ${parallel}\n${res.stdout}${res.stderr}`);
  }
}, 900_000);
