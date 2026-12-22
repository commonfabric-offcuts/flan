/**
 * Checks that an interactive `flan` session does not hold more and more memory:
 * types the entries of each `SessionCase` over and over, and fails if the most
 * that a session of many entries holds is too much more (`GrowthLimits`) than
 * the most that one of fewer does. Node-only; `scripts/dev-check-rust` runs it.
 *
 * Usage: `node check-memory-growth.js <flan>`, where `<flan>` is an executable.
 *
 * `run-long-session.py` runs the sessions. A case which grows too much is run
 * again, and fails only if it does so again, since a session which keeps
 * something for each entry always does.
 */

import { spawnSync } from 'node:child_process';
import { argv, exit } from 'node:process';
import { fileURLToPath } from 'node:url';

import { GrowthLimits } from './GrowthLimits.js';
import { SessionCase } from './SessionCase.js';

/** @type {string} The program which runs a session. */
const RUNNER = fileURLToPath(new URL('./run-long-session.py', import.meta.url));

/** @type {number} How many times to run a case which grows too much. */
const ATTEMPT_COUNT = 2;

/** @type {number} The most a session may take, in msec. */
const TIMEOUT_MSEC = 10 * 60000;

/**
 * Runs a session over a case's entries, and measures its memory.
 *
 * @param {string} flan The executable.
 * @param {SessionCase} sessionCase The case.
 * @param {number} count How many entries to type.
 * @returns {number} The most that it holds, in KiB.
 * @throws {Error} Thrown if the session does not get through its entries.
 */
function measure(flan, sessionCase, count) {
  const run = spawnSync('python3', [
    RUNNER, JSON.stringify(sessionCase.entries), String(count), flan
  ], { encoding: 'utf-8', timeout: TIMEOUT_MSEC });

  if (run.status !== 0) {
    throw new Error(
      `Cannot run the session: ${run.error?.message ?? run.stderr}`);
  }

  return Number(run.stdout);
}

/**
 * Checks one case, and reports it.
 *
 * @param {string} flan The executable.
 * @param {SessionCase} sessionCase The case.
 * @returns {boolean} Whether the session grows by no more than it may.
 */
function check(flan, sessionCase) {
  for (let attempt = 1; attempt <= ATTEMPT_COUNT; attempt++) {
    const [short, long] = GrowthLimits.SESSION_ENTRIES
      .map((count) => measure(flan, sessionCase, count));
    const isTooLarge    = GrowthLimits.isSessionTooLarge(short, long);
    const verdict       = isTooLarge ? '  TOO LARGE' : '';

    console.log(`${String(long - short).padStart(6)} KiB more  `
      + `(${short} KiB, and ${long} KiB)  ${sessionCase.name}${verdict}`);

    if (!isTooLarge) {
      return true;
    }
  }

  return false;
}

const flan = argv[2];

if (flan === undefined) {
  console.error('Usage: check-memory-growth.js <flan>');
  exit(2);
}

console.log(`Sessions of ${GrowthLimits.SESSION_ENTRIES.join(' and ')} entries:`);

const failed = SessionCase.ALL.filter((c) => !check(flan, c));

for (const { name } of failed) {
  console.log(`The session's memory grows with each entry: ${name}`);
}

exit((failed.length === 0) ? 0 : 1);
