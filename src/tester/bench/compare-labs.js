/**
 * Compares fabrival's hashing with that of the Common Fabric `labs` project:
 * the same logical values, built on each side from one seeded source
 * (`HashCompareCase`), hashed with `fid1` by fabrival under Node
 * (`compare-labs-node.js`, over a built tree) and by `labs`' value hasher
 * under Deno (`compare-labs-deno.js`, over a `labs` checkout). First each
 * side hashes every value of every selected case once, and we compare the
 * digests: we report any difference and end the run (status 1) before
 * timing anything, since a comparison of different work means nothing.
 * Then we time the two sides alternately, for several rounds, each side in
 * a fresh process per round, the rounds alternating which side goes first;
 * each round's figure for a case is the median of its runs
 * (`HashCompareSide` states how they are made). The report gives the load
 * average at the start, each side's runtime and the `labs` commit, and one
 * table (`FigureComparison`): per case, nanoseconds per hash on each side,
 * the median over the rounds with its spread, the ratio of fabrival's
 * median to `labs`', and a verdict; then the SHA-256 backends of each side
 * on 32 bytes, 1 KiB, and 1 MiB, in nanoseconds per digest. Node-only; the
 * logic with branches is in the runtime-neutral classes beside it.
 *
 * The `labs` side runs as `deno run --frozen --cached-only --no-check` with
 * the configuration of `labs`' `base/data-model` member and in its directory
 * (so that the `labs` modules' imports resolve through its import map), with
 * permission to read the checkout and this directory and nothing else: it
 * writes nothing, reaches no network (`--cached-only` fails rather than
 * fetching a dependency Deno has not cached), and leaves `labs`' lockfile
 * as it is (`--frozen`). If the `labs` checkout has uncommitted changes, we
 * print why and exit with status 2 without timing anything, since what we
 * time would then be no commit of `labs`.
 *
 * Usage: `node compare-labs.js <tree-dir> --labs=<dir> [--deno=<path>]
 * [--rounds=<n>] [--time=<ms>] [--only=<text>]`, where `<tree-dir>` is a
 * built product tree (`out/fabrival-js`) and `--labs` a `labs` checkout.
 * `--deno` is the Deno to run (default `deno`, found on the `PATH`);
 * `--rounds` is how many times each side is timed (default 3); `--time` is
 * how long each case is timed per round, in msec (default 1000); `--only`
 * restricts the run to the cases whose name contains the text.
 * `scripts/dev-bench --labs` wraps this, and finds the checkout and Deno.
 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cpus, loadavg } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { argv, execPath, exit, stderr } from 'node:process';
import { fileURLToPath } from 'node:url';

import { FigureComparison } from './FigureComparison.js';
import { HashCompareSide } from './HashCompareSide.js';

/** @type {string} This directory, which holds the two sides' scripts. */
const THIS_DIR = dirname(fileURLToPath(import.meta.url));

/** @type {string} The label of the `labs` side. */
const LABS = 'labs';

/** @type {string} The label of the fabrival side. */
const FABRIVAL = 'fabrival';

/**
 * Parses the command line.
 *
 * @returns {?{ treeDir: string, labsDir: string, deno: string,
 *   rounds: number, time: number, only: string }} The options, or `null` if
 *   the command line is bad.
 */
function parseArgs() {
  let treeDir = null;
  let labsDir = null;
  let deno    = 'deno';
  let rounds  = 3;
  let time    = 1000;
  let only    = '';

  for (const arg of argv.slice(2)) {
    if (arg.startsWith('--labs=')) {
      labsDir = resolve(arg.slice('--labs='.length));
    } else if (arg.startsWith('--deno=')) {
      deno = arg.slice('--deno='.length);
    } else if (arg.startsWith('--rounds=')) {
      rounds = Number(arg.slice('--rounds='.length));
    } else if (arg.startsWith('--time=')) {
      time = Number(arg.slice('--time='.length));
    } else if (arg.startsWith('--only=')) {
      only = arg.slice('--only='.length);
    } else if (!arg.startsWith('--') && (treeDir === null)) {
      treeDir = resolve(arg);
    } else {
      return null;
    }
  }

  if ((treeDir === null) || (labsDir === null)
      || !Number.isSafeInteger(rounds) || (rounds < 1) || !(time > 0)) {
    return null;
  }

  return { treeDir, labsDir, deno, rounds, time, only };
}

/**
 * Runs a command, giving what it writes to stdout.
 *
 * @param {string} command The command.
 * @param {Array<string>} args Its arguments.
 * @param {?string} [cwd] Its working directory, if not this process's.
 * @returns {string} Its stdout.
 * @throws {Error} Thrown if it does not exit with status 0.
 */
function run(command, args, cwd = null) {
  const result = spawnSync(command, args, {
    cwd:       cwd ?? undefined,
    encoding:  'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio:     ['ignore', 'pipe', 'inherit']
  });

  if (result.error) {
    throw result.error;
  } else if (result.status !== 0) {
    throw new Error(`\`${command}\` failed (status ${result.status}, `
      + `signal ${result.signal}).`);
  }

  return result.stdout;
}

/**
 * Checks the `labs` checkout: that it has the modules the `labs` side
 * imports, and no uncommitted changes.
 *
 * @param {string} labsDir The checkout.
 * @returns {?string} Its commit, or `null` (after printing why to stderr)
 *   if a module is missing or the checkout has uncommitted changes.
 */
function labsCommitOf(labsDir) {
  const needed = [
    'base/data-model/deno.jsonc',
    'base/data-model/src/value-hash/ValueHasher.ts',
    'base/content-hash/src/sha256-deno.ts'
  ];

  for (const path of needed) {
    if (!existsSync(join(labsDir, path))) {
      console.error(`Not a \`labs\` checkout with \`${path}\`: ${labsDir}`);
      return null;
    }
  }

  const status = run('git', ['-C', labsDir, 'status', '--porcelain']);

  if (status !== '') {
    console.error('Not timing a `labs` checkout with uncommitted changes '
      + `(what is timed would be no commit): ${labsDir}`);
    return null;
  }

  return run('git', ['-C', labsDir, 'rev-parse', 'HEAD']).trim();
}

/**
 * Runs one side, giving its result.
 *
 * @param {string} side The side's label.
 * @param {object} options The options.
 * @param {Array<string>} sideArgs The arguments after the side's script and
 *   its tree or checkout.
 * @returns {object} The side's result, as `HashCompareSide` made it.
 */
function runSide(side, options, sideArgs) {
  if (side === FABRIVAL) {
    return JSON.parse(run(execPath, [
      join(THIS_DIR, 'compare-labs-node.js'), options.treeDir, ...sideArgs
    ]));
  }

  const memberDir = join(options.labsDir, 'base', 'data-model');

  return JSON.parse(run(options.deno, [
    'run', '--frozen', '--cached-only', '--no-check',
    `--config=${join(memberDir, 'deno.jsonc')}`,
    `--allow-read=${options.labsDir},${THIS_DIR}`,
    join(THIS_DIR, 'compare-labs-deno.js'), options.labsDir, ...sideArgs
  ], memberDir));
}

/**
 * Makes the comparison of the two sides' SHA-256 backends, a row per size
 * and backend, grouped by size, each size's backends in the order the sides
 * name them (`labs` first). A backend of one side only has a row with only
 * that side measured.
 *
 * @param {{ [side: string]:
 *   Array<{ [size: string]: { [backend: string]: number } }> }} backends
 *   Each side's backend times, per round, as `HashCompareSide`'s `times()`
 *   gives them.
 * @returns {FigureComparison} The comparison.
 */
function backendComparisonOf(backends) {
  const result = new FigureComparison(LABS, FABRIVAL);
  const sizes  = Object.keys(backends[LABS][0]);

  for (const size of sizes) {
    const names = new Set();

    for (const side of [LABS, FABRIVAL]) {
      for (const name of Object.keys(backends[side][0][size])) {
        names.add(name);
      }
    }

    for (const name of names) {
      for (const side of [LABS, FABRIVAL]) {
        for (const round of backends[side]) {
          const ns = round[size][name];

          if (ns !== undefined) {
            result.add(side, `sha256/${size}/${name}`, 'ns/call', ns);
          }
        }
      }
    }
  }

  return result;
}

function main() {
  const options = parseArgs();

  if (options === null) {
    console.error('Usage: compare-labs.js <tree-dir> --labs=<dir> '
      + '[--deno=<path>] [--rounds=<n>] [--time=<ms>] [--only=<text>]');
    return 2;
  }

  const commit = labsCommitOf(options.labsDir);

  if (commit === null) {
    return 2;
  }

  const load    = loadavg().map((n) => n.toFixed(2)).join(' ');
  const onlyArg = `--only=${options.only}`;

  console.log(`load average at start: ${load} (1, 5, 15 min; `
    + `${cpus().length} CPUs)`);
  console.log(`labs: ${options.labsDir} at ${commit}`);
  console.log(`fabrival: ${options.treeDir}`);

  stderr.write('digests\n');

  const labsDigests     = runSide(LABS, options, ['digests', onlyArg]);
  const fabrivalDigests = runSide(FABRIVAL, options, ['digests', onlyArg]);
  const mismatches      = HashCompareSide.mismatchesOf(
    labsDigests.digests, fabrivalDigests.digests);
  const caseCount       = Object.keys(labsDigests.digests).length;
  const valueCount      = Object.values(labsDigests.digests)
    .reduce((n, d) => n + d.length, 0);

  console.log(`${LABS} runtime: ${labsDigests.runtime}`);
  console.log(`${FABRIVAL} runtime: ${fabrivalDigests.runtime}`);

  if (mismatches.length !== 0) {
    console.log(`DIGESTS DIFFER, so nothing is timed (${mismatches.length} `
      + 'difference(s)):');
    for (const m of mismatches) {
      console.log(`  ${m}`);
    }
    return 1;
  } else if (caseCount === 0) {
    console.log(`No case's name contains \`${options.only}\`.`);
    return 2;
  }

  console.log(`digests: identical on all ${valueCount} value(s) of `
    + `${caseCount} case(s)`);

  const comparison = new FigureComparison(LABS, FABRIVAL);
  const sides      = [LABS, FABRIVAL];
  const timeArgs   = ['times', onlyArg, `--time=${options.time}`];
  /**
   * @type {{ [side: string]:
   *   Array<{ [size: string]: { [backend: string]: number } }> }}
   */
  const backends   = { [LABS]: [], [FABRIVAL]: [] };

  for (let round = 1; round <= options.rounds; round++) {
    stderr.write(`round ${round} of ${options.rounds}\n`);

    // Odd rounds run `labs` first; even rounds, fabrival.
    const order = ((round % 2) === 1) ? sides : [...sides].reverse();

    for (const side of order) {
      const result = runSide(side, options, timeArgs);

      for (const [name, ns] of Object.entries(result.cases)) {
        comparison.add(side, name, 'ns/hash', ns);
      }

      backends[side].push(result.backends);
    }
  }

  console.log(`(${options.rounds} round(s); ratio is ${FABRIVAL} over `
    + `${LABS}; a verdict needs the spreads apart)`);

  for (const line of comparison.format()) {
    console.log(line);
  }

  console.log('');

  for (const line of backendComparisonOf(backends).format()) {
    console.log(line);
  }

  return 0;
}

exit(main());
