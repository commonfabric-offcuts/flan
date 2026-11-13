/**
 * Compares two built trees with the in-process bench (`run.js`): runs it over
 * a baseline tree (a copy of `out/fabrival-js` saved before a change, say)
 * and over the tree under test, alternately, for several rounds, so that both
 * see the same load on the machine, and reports each case's median and
 * spread on each side, the ratio of the medians, and a verdict
 * (`FigureComparison` states how it is reached). Each round runs the runner
 * once per tree and per `--only` text, each run in a fresh process; the
 * rounds alternate which tree goes first, so that a drift in the machine's
 * load over a round favors neither. The bench cases come from each tree's
 * own `bench/` files, so a case added since the baseline is reported for
 * the tree under test alone. Node-only; the parsing and the table are in
 * the runtime-neutral classes beside it (`BenchFigure`, `FigureComparison`,
 * `SampleSummary`).
 *
 * Usage: `node run-ab.js <tree-dir> --baseline=<tree-dir> [--rounds=<n>]
 * [--time=<ms>] [--warm=<text>] [--styled] [--only=<text>]...`, where each
 * `<tree-dir>` is a built product tree (`out/fabrival-js` or a copy of one).
 * `--rounds` is how many times each tree is run (default 3); `--time`,
 * `--warm`, and `--styled` pass to the runner (how long to time each case,
 * default 1000; which cases to run untimed first, in every run; and whether to
 * add the styled path's cases); `--only` passes to the runner, and may be
 * given more than once, to run each text's cases in turn (default: every
 * case). The load average is reported at the start and at the end.
 * `scripts/dev-bench --baseline=<tree-dir>` wraps this.
 */

import { spawnSync } from 'node:child_process';
import { cpus, loadavg } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { argv, execPath, exit, stderr } from 'node:process';
import { fileURLToPath } from 'node:url';

import { BenchFigure } from './BenchFigure.js';
import { FigureComparison } from './FigureComparison.js';

/** @type {string} The bench runner, beside this file. */
const RUNNER = join(dirname(fileURLToPath(import.meta.url)), 'run.js');

/** @type {string} The label of the baseline tree. */
const BASELINE = 'baseline';

/** @type {string} The label of the tree under test. */
const TREE = 'tree';

/**
 * Parses the command line.
 *
 * @returns {?{ treeDir: string, baselineDir: string, rounds: number,
 *   time: ?string, warm: ?string, styled: boolean, only: Array<string> }} The
 *   options, or `null` if the command line is bad.
 */
function parseArgs() {
  let treeDir     = null;
  let baselineDir = null;
  let rounds      = 3;
  let time        = null;
  let warm        = null;
  let styled      = false;
  const only      = [];

  for (const arg of argv.slice(2)) {
    if (arg.startsWith('--baseline=')) {
      baselineDir = resolve(arg.slice('--baseline='.length));
    } else if (arg.startsWith('--rounds=')) {
      rounds = Number(arg.slice('--rounds='.length));
    } else if (arg.startsWith('--time=')) {
      time = arg.slice('--time='.length);
    } else if (arg.startsWith('--warm=')) {
      warm = arg.slice('--warm='.length);
    } else if (arg === '--styled') {
      styled = true;
    } else if (arg.startsWith('--only=')) {
      only.push(arg.slice('--only='.length));
    } else if (!arg.startsWith('--') && (treeDir === null)) {
      treeDir = resolve(arg);
    } else {
      return null;
    }
  }

  if ((treeDir === null) || (baselineDir === null)
      || !Number.isSafeInteger(rounds) || (rounds < 1)) {
    return null;
  }

  return { treeDir, baselineDir, rounds, time, warm, styled, only };
}

/**
 * Gets the load average, for the report.
 *
 * @returns {string} The text.
 */
function loadText() {
  return `${loadavg().map((n) => n.toFixed(2)).join(' ')} (1, 5, 15 min; `
    + `${cpus().length} CPUs)`;
}

/**
 * Runs the bench runner once over a tree, adding what it reports to the
 * comparison.
 *
 * @param {FigureComparison} comparison The comparison.
 * @param {string} side The tree's label.
 * @param {string} treeDir The tree.
 * @param {Array<string>} runnerArgs The runner's other arguments.
 */
function runOnce(comparison, side, treeDir, runnerArgs) {
  const result = spawnSync(execPath, [RUNNER, treeDir, ...runnerArgs], {
    encoding:  'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio:     ['ignore', 'pipe', 'inherit']
  });

  if (result.status !== 0) {
    throw new Error(`The runner failed over ${treeDir} `
      + `(status ${result.status}, signal ${result.signal}).`);
  }

  for (const line of result.stdout.split('\n')) {
    const figure = BenchFigure.parse(line);

    if (figure !== null) {
      comparison.add(side, figure.name, figure.unit, figure.value);
    }
  }
}

function main() {
  const options = parseArgs();

  if (options === null) {
    console.error('Usage: run-ab.js <tree-dir> --baseline=<tree-dir> '
      + '[--rounds=<n>] [--time=<ms>] [--warm=<text>] [--styled] '
      + '[--only=<text>]...');
    return 2;
  }

  const comparison = new FigureComparison(BASELINE, TREE);
  const sides      = [
    [BASELINE, options.baselineDir],
    [TREE, options.treeDir]
  ];
  const onlys      = (options.only.length === 0) ? [''] : options.only;
  const runnerArgs   = [
    ...((options.time === null) ? [] : [`--time=${options.time}`]),
    ...((options.warm === null) ? [] : [`--warm=${options.warm}`]),
    ...(options.styled ? ['--styled'] : [])
  ];

  console.log(`load average at start: ${loadText()}`);
  console.log(`${BASELINE}: ${options.baselineDir}`);
  console.log(`${TREE}: ${options.treeDir}`);

  for (let round = 1; round <= options.rounds; round++) {
    stderr.write(`round ${round} of ${options.rounds}\n`);

    // Odd rounds run the baseline first; even rounds, the tree under test.
    const order = ((round % 2) === 1) ? sides : [...sides].reverse();

    for (const only of onlys) {
      for (const [side, treeDir] of order) {
        runOnce(comparison, side, treeDir, [...runnerArgs, `--only=${only}`]);
      }
    }
  }

  console.log(`load average at end: ${loadText()}`);
  console.log(`(${options.rounds} round(s); ratio is ${TREE} over `
    + `${BASELINE}; a verdict needs the spreads apart)`);

  for (const line of comparison.format()) {
    console.log(line);
  }

  return 0;
}

exit(main());
