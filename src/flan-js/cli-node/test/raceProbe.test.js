/* global console */

import * as childProcess from 'node:child_process';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';

const path = (/** @type {string} */ p) =>
  fileURLToPath(new URL(p, import.meta.url));

test('TEMPORARY: repeats a session with `Ctrl-Z`', () => {
  for (const [runs, parallel, ...names] of [
    ['60', '3', 'shell', 'shell_fast', 'shell_bg'], ['150', '24', 'shell', 'shell_fast', 'shell_bg', 'many']
  ]) {
    const res = childProcess.spawnSync('python3', [
      path('./raceProbe.py'), process.execPath,
      path('../../flan-cmd/bin/flan.js'), runs, parallel, ...names
    ], { encoding: 'utf-8', timeout: 400_000 });

    console.log(`RACE runs ${runs} parallel ${parallel}\n${res.stdout}${res.stderr}`);
  }
}, 900_000);
