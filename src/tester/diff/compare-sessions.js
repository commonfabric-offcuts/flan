/**
 * Compares the interactive sessions of two builds of `flan`: gives both the
 * same generated keys, at a terminal each (the conformance harness's `session`,
 * which `conformance/README.md` specifies), and compares what the terminals
 * then show, and the exit statuses. `scripts/dev-check-rust` runs it over the
 * JS `flan` and the Rust one.
 *
 * Usage: `compare-sessions.js [--seed=<n>] [--count=<n>] [--jobs=<n>] <flan>
 * <flan>`
 *
 * What is generated leaves out what would make a session depend on timing (see
 * the same section): `Ctrl-L`, and a `Ctrl-C` in an entry which is running.
 *
 * Exits 0 if every session is the same in both, 1 if any is not, and 2 on usage
 * problems.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { argv, exit } from 'node:process';

import { ShellHarness } from '../conformance/ShellHarness.js';
import { GeneratorRandom } from './GeneratorRandom.js';

/** @type {ReadonlyArray<string>} What may be typed as it is. */
const TEXTS = Object.freeze([
  'a', '1', '1 +', '(1 + 2)', 'foo_bar', 'x y', '  ', '.', '"s"', '"', '"""',
  '{ ', '}', '// c', '=> 1', '_', 'const q = 1', 'nope', '[1, 2]', '/help',
  '/zork', 'word another word_three', 'stdout.printStr("hi")', 'x'.repeat(30)
]);

/** @type {ReadonlyArray<string>} The keys which may be pressed anywhere. */
const KEYS = Object.freeze([
  'Backspace', 'Delete', 'Down', 'End', 'Enter', 'Enter', 'Enter', 'Home',
  'Left', 'Left', 'Opt-Enter', 'Right', 'Up', 'Up', 'Ctrl-A', 'Ctrl-B',
  'Ctrl-E', 'Ctrl-F', 'Ctrl-H', 'Ctrl-I', 'Ctrl-K', 'Ctrl-N', 'Ctrl-P',
  'Ctrl-U', 'Ctrl-W', 'Opt-B', 'Opt-F', 'Opt-X'
]);

/**
 * @type {ReadonlyArray<ReadonlyArray<string>>} Steps which go together, so that
 * a second `Ctrl-C` seldom ends the session, and a `Ctrl-D` never does.
 */
const GROUPS = Object.freeze([['Ctrl-C', '2'], ['ab', 'Left', 'Ctrl-D']]);

/**
 * @type {ReadonlyArray<string>} The steps which end every session. The `Ctrl-C`
 * is of an entry with something in it, so as not to end the session itself.
 */
const LAST_STEPS = Object.freeze(['0', 'Ctrl-C', '/exit', 'Enter']);

/** @type {number} The most sessions which differ to show. */
const MAX_SHOWN = 5;

/**
 * Generates the steps of a session.
 *
 * @param {GeneratorRandom} random The source of randomness.
 * @returns {Array<string>} The steps.
 */
function generateSteps(random) {
  const steps = [];

  for (let left = random.inRange(4, 30); left > 0; left--) {
    if (random.chance(0.08)) {
      steps.push(...random.pick(GROUPS));
    } else {
      steps.push(random.pick(random.chance(0.45) ? TEXTS : KEYS));
    }
  }

  return [...steps, ...LAST_STEPS];
}

/**
 * Renders an outcome for the report.
 *
 * @param {{ status: ?number, stdout: Buffer, stderr: Buffer }} result The
 *   outcome.
 * @returns {string} The rendering, indented.
 */
function show({ status, stdout, stderr }) {
  return `${stdout}${stderr}exit ${status}`.replace(/^/gm, '    ');
}

async function main() {
  const options = { seed: 1, count: 100, jobs: availableParallelism() };
  const flans   = [];

  for (const arg of argv.slice(2)) {
    const [, name, value] = /^--(seed|count|jobs)=(\d+)$/.exec(arg) ?? [];

    if (name === undefined) {
      flans.push(arg);
    } else {
      options[name] = Number(value);
    }
  }

  if ((flans.length !== 2) || flans.some((f) => f.startsWith('-'))
      || (options.jobs === 0)) {
    console.error('Usage: compare-sessions.js [--seed=<n>] [--count=<n>] '
      + '[--jobs=<n>] <flan> <flan>');
    return 2;
  }

  const { seed, count, jobs } = options;
  const runDir                = await mkdtemp(join(tmpdir(), 'flan-sessions-'));

  try {
    const harness  = await ShellHarness.make(runDir, ['false']);
    const commands = flans
      .map((flan) => ShellHarness.commandOfPath(resolve(flan)))
      .map((words) => words.map(ShellHarness.shellQuote).join(' '));
    const compare  = async (i) => {
      const steps   = generateSteps(new GeneratorRandom(seed, `session-${i}`))
        .map(ShellHarness.shellQuote).join(' ');
      const results = [];

      for (const command of commands) {
        results.push(await harness.run(
          `session ${command} --tty=none -- ${steps}`, runDir));
      }

      const [one, two] = results.map(show);

      return (one === two) ? null : { steps, one, two };
    };
    const tasks     = Array.from(
      { length: count }, (value_unused, i) => () => compare(i));
    const differing = (await ShellHarness.runAll(tasks, jobs))
      .filter((d) => d !== null);

    for (const { steps, one, two } of differing.slice(0, MAX_SHOWN)) {
      console.log(`session flan --tty=none -- ${steps}`);
      console.log(`  ${flans[0]}:\n${one}\n  ${flans[1]}:\n${two}\n`);
    }

    console.log(`Sessions: ${count} compared; ${differing.length} differ.`);

    return (differing.length === 0) ? 0 : 1;
  } finally {
    await rm(runDir, { recursive: true, force: true });
  }
}

exit(await main());
