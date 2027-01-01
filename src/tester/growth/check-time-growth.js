/**
 * Checks that the time a `flan` takes grows no faster than its input: runs each
 * program of `TimeCase`, or checks it with `--check`, at one size and at 4
 * times that, and fails if the larger takes too many times as long
 * (`GrowthLimits`). Node-only; `scripts/dev-check-rust` runs it.
 *
 * Usage: `node check-time-growth.js <flan>`, where `<flan>` is an executable.
 *
 * Each time is the least of several runs, less the least that a trivial program
 * takes: what else the machine is doing only ever adds to a time. A case which
 * takes too long is measured again, twice more, and fails only if it takes too
 * long each time, since such a defect is there every time.
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { argv, exit, hrtime } from 'node:process';

import { GrowthLimits } from './GrowthLimits.js';
import { TimeCase } from './TimeCase.js';

/** @type {number} How many runs each time is the least of. */
const RUN_COUNT = 5;

/** @type {number} How many times to measure a case which takes too long. */
const ATTEMPT_COUNT = 3;

/** @type {number} The most a run may take, in msec. */
const TIMEOUT_MSEC = 60000;

/**
 * Times a program.
 *
 * @param {string} flan The executable.
 * @param {string} text The program.
 * @param {?string} checkPath The path to write the program to, to check it
 *   there with `--check`, or `null` to run it.
 * @returns {number} The least time that a run takes, in msec.
 * @throws {Error} Thrown if a run fails, or if a check finds no problem.
 */
function timeOf(flan, text, checkPath) {
  const args = (checkPath === null) ? ['-'] : ['--check', checkPath];
  let result = Infinity;

  if (checkPath !== null) {
    writeFileSync(checkPath, text);
  }

  for (let i = 0; i < RUN_COUNT; i++) {
    const start = hrtime.bigint();
    const run   = spawnSync(flan, args,
      { input: text, timeout: TIMEOUT_MSEC, maxBuffer: 1024 * 1024 * 1024 });
    const msec  = Number(hrtime.bigint() - start) / 1e6;

    if (run.status !== ((checkPath === null) ? 0 : 1)) {
      const why = run.error?.message
        ?? `status ${run.status ?? run.signal}: ${run.stderr.toString().slice(0, 500)}`;
      throw new Error(`Cannot run the program: ${why}`);
    }

    result = Math.min(result, msec);
  }

  return result;
}

/**
 * Checks one case, and reports it.
 *
 * @param {string} flan The executable.
 * @param {TimeCase} timeCase The case.
 * @param {string} dir A directory to write to.
 * @returns {boolean} Whether its time grows no faster than it may.
 */
function check(flan, timeCase, dir) {
  const { name, size, isCheck } = timeCase;
  const small     = timeCase.textOf(size);
  const large     = timeCase.textOf(size * GrowthLimits.TIME_FACTOR);
  const checkPath = isCheck ? join(dir, 'case.flan') : null;

  for (let attempt = 1; attempt <= ATTEMPT_COUNT; attempt++) {
    const startMsec = timeOf(flan, 'void', null);
    const smallMsec = timeOf(flan, small, checkPath) - startMsec;
    const largeMsec = timeOf(flan, large, checkPath) - startMsec;
    const isTooLong = GrowthLimits.isTimeTooLong(smallMsec, largeMsec);
    const ratio     = (largeMsec / smallMsec).toFixed(1);
    const verdict   = isTooLong ? '  TOO LONG' : '';

    console.log(`${ratio.padStart(6)} times  ${smallMsec.toFixed(1).padStart(8)} ms `
      + `${largeMsec.toFixed(1).padStart(8)} ms  ${name} (${size})${verdict}`);

    if (!isTooLong) {
      return true;
    }
  }

  return false;
}

const flan = argv[2];

if (flan === undefined) {
  console.error('Usage: check-time-growth.js <flan>');
  exit(2);
}

const dir = mkdtempSync(join(tmpdir(), 'flan-time-growth-'));
let   failed;

try {
  failed = TimeCase.ALL.filter((c) => !check(flan, c, dir));
} finally {
  rmSync(dir, { recursive: true });
}

for (const { name } of failed) {
  console.log(`The time grows faster than the input: ${name}`);
}

exit((failed.length === 0) ? 0 : 1);
