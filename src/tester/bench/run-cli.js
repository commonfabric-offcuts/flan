/**
 * Runs the CLI bench: the built `fvi` executables as child processes, over
 * generated input files, through real descriptors (files, pipes, and
 * `/dev/null`), reporting each case's throughput and its process's peak
 * memory; a latency case, which feeds `fvi` a few values slowly through a
 * pipe and reports how long each one's result takes to come back; and a
 * first-byte case, which writes the one large value of the `records` input
 * in each write format, made whole and as it is made, and reports how long
 * the first byte of output takes to come, and the whole of it. This is
 * what the in-process bench (`run.js`, whose `fvi` cases make no system
 * calls) cannot show: the cost of the reads and writes themselves, how many
 * there are, and when they happen. Node-only; the logic with branches is in
 * the runtime-neutral classes beside it (`CliBenchCase`, `SampleSummary`,
 * `TimeReport`, `LineArrivals`).
 *
 * The executables are `node <tree-dir>/bin/fvi.js` (named `node`, with the
 * Node running this script) and, with `--sea`, the standalone binary
 * (`sea`). The inputs, made once per run into a fresh directory beside the
 * tree (`<tree-dir>/../cli-bench-<random>/`, removed at the end unless
 * `--keep`), are the in-process bench's documents written as `fvi`'s
 * in-process cases write them (`withSymbols()` and `inputOf()` of
 * `@this/fvi`'s `bench/Fvi.bench.js`, so that every identifier string is a
 * symbol): the stream of small values, repeated to the given size, in
 * compact FVAL1 and in FVJ1; and the record-heavy array, its records
 * repeated to about the same size, as one value. `CliBenchCase` states what
 * the cases are and what each one is for.
 *
 * We run each case `--runs` times, through `bash -c` with `set -o pipefail`
 * and an environment of only `PATH`, as a process group of its own, which we
 * end if a run takes longer than {@link RUN_TIMEOUT_MSEC}. We run each
 * executable's first case once more before that, as a warm-up, and do not
 * report it (the first run of a new binary can take far longer than the
 * rest, which is not the code under test). A run's time is the wall time of
 * the whole command line; its memory is the peak resident set size of the
 * `fvi` process alone, by `/usr/bin/time` (see `TimeReport`), or not
 * reported where that is not available. The report
 * gives, per case, the median of the runs (and their least and greatest
 * time), as megabytes of input per second, values per second (every value
 * counts, however deeply nested), and milliseconds per run, and the median
 * peak memory; first, the machine's load average, so that a reader can
 * judge the noise.
 *
 * Usage: `node run-cli.js <tree-dir> [--sea=<path>] [--runs=<n>]
 * [--size=<MB>] [--only=<text>] [--keep]`, where `<tree-dir>` is the built
 * tree `out/fabrival-js`. `--runs` is how many runs to report per case
 * (default 3); `--size` is the approximate size of each input, in megabytes
 * (default 10); `--only` restricts the run to the cases whose name contains
 * the text (the latency cases are named `<executable>/latency`, and the
 * first-byte cases `<executable>/first-byte/<format>`); `--keep`
 * leaves the inputs in place and reports where. `scripts/dev-bench --cli` wraps
 * this.
 */

import { spawn, spawnSync } from 'node:child_process';
import { closeSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { cpus, loadavg } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { argv, env, execPath, exit, kill, platform } from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

import { CliBenchCase } from './CliBenchCase.js';
import { LineArrivals } from './LineArrivals.js';
import { SampleSummary } from './SampleSummary.js';
import { TimeReport } from './TimeReport.js';
import { countOf, documents, valueFrom } from './documents.js';

/**
 * @type {number} The longest a run may take, in msec, before we end it and
 * report its case as failed: generous, so that only a run gone badly
 * wrong (a cost per value that grows with the input, say) reaches it.
 */
const RUN_TIMEOUT_MSEC = 60_000;

/** @type {number} How many values the latency case times. */
const LATENCY_VALUES = 5;

/** @type {number} The pause before each timed value, in msec. */
const LATENCY_PAUSE_MSEC = 200;

/**
 * @type {number} How long the latency case waits for the result of its
 * first, untimed value (which waits on `fvi` starting up), in msec.
 */
const LATENCY_STARTUP_MSEC = 5000;

/** @type {string} The arguments to `fvi` in the latency case. */
const LATENCY_ARGS = '--write-format=compact';

/** @type {string} The input the first-byte cases read. */
const FIRST_BYTE_INPUT = 'records';

/**
 * Parses the command line.
 *
 * @returns {?{ treeDir: string, sea: ?string, runs: number, size: number,
 *   only: string, keep: boolean }} The options, or `null` if the command
 *   line is bad.
 */
function parseArgs() {
  let treeDir = null;
  let sea     = null;
  let runs    = 3;
  let size    = 10;
  let only    = '';
  let keep    = false;

  for (const arg of argv.slice(2)) {
    if (arg.startsWith('--sea=')) {
      sea = resolve(arg.slice('--sea='.length));
    } else if (arg.startsWith('--runs=')) {
      runs = Number(arg.slice('--runs='.length));
    } else if (arg.startsWith('--size=')) {
      size = Number(arg.slice('--size='.length));
    } else if (arg.startsWith('--only=')) {
      only = arg.slice('--only='.length);
    } else if (arg === '--keep') {
      keep = true;
    } else if (!arg.startsWith('--') && (treeDir === null)) {
      treeDir = resolve(arg);
    } else {
      return null;
    }
  }

  return ((treeDir === null) || !Number.isSafeInteger(runs) || (runs < 1)
      || !(size > 0))
    ? null
    : { treeDir, sea, runs, size, only, keep };
}

/**
 * Imports a module of the built tree by its path within the tree.
 *
 * @param {string} treeDir The tree.
 * @param {Array<string>} path The path's components.
 * @returns {Promise<object>} The module.
 */
async function importFrom(treeDir, ...path) {
  return import(pathToFileURL(join(treeDir, ...path)).href);
}

/**
 * Gets an entry of a map which is there by construction.
 *
 * @template T
 * @param {Map<string, T>} map The map.
 * @param {string} key The key.
 * @returns {T} The entry.
 * @throws {Error} Thrown if it is not there after all.
 */
function entryOf(map, key) {
  const result = map.get(key);

  if (result === undefined) {
    throw new Error(`Missing: ${key}`);
  }

  return result;
}

/**
 * Gets the message of something thrown.
 *
 * @param {*} e What was thrown.
 * @returns {string} Its message.
 */
function messageOf(e) {
  return (e instanceof Error) ? e.message : String(e);
}

/**
 * Writes a text to a file some number of times over.
 *
 * @param {string} path The file.
 * @param {string} text The text.
 * @param {number} times How many times.
 * @returns {number} How many bytes the file holds.
 */
function writeRepeated(path, text, times) {
  const bytes = Buffer.from(text, 'utf8');
  const fd    = openSync(path, 'w');

  try {
    for (let i = 0; i < times; i++) {
      writeSync(fd, bytes);
    }
  } finally {
    closeSync(fd);
  }

  return bytes.length * times;
}

/**
 * Makes the input files.
 *
 * @param {string} treeDir The built tree.
 * @param {string} dir Where to write them.
 * @param {Array<string>} names Which inputs to make.
 * @param {number} size Their approximate size, in megabytes.
 * @returns {Promise<Map<string, { path: string, bytes: number,
 *   values: number }>>} Each input by name: its file, its size in bytes, and
 *   how many values it holds, every nested one counted.
 */
async function makeInputs(treeDir, dir, names, size) {
  const library = await importFrom(
    treeDir, 'node_modules', '@this', 'fabrival', 'index.js');
  const { inputOf, withSymbols } = await importFrom(
    treeDir, 'node_modules', '@this', 'fvi', 'bench', 'Fvi.bench.js');
  const docs    = new Map(documents().map((d) => [d.name, d.value]));
  const target  = size * 1e6;
  const result  = new Map();

  const add = (name, text, times, values) => {
    const path  = join(dir, `${name}.txt`);
    const bytes = writeRepeated(path, text, times);

    result.set(name, { path, bytes, values: values * times });
  };

  if (names.includes('stream') || names.includes('stream-fvj1')) {
    const data   = entryOf(docs, 'stream');
    const values = data.map((d) => valueFrom(library, d));
    const count  = data.reduce((n, d) => n + countOf(d), 0);
    const fval1  = values.map((v) => `${inputOf(v)}\n`).join('');
    const times  =
      Math.max(1, Math.ceil(target / Buffer.byteLength(fval1, 'utf8')));

    if (names.includes('stream')) {
      add('stream', fval1, times, count);
    }

    if (names.includes('stream-fvj1')) {
      const fvj1 = values
        .map((v) => `${library.Fvj1Stringifier.stringify(withSymbols(v))}\n`)
        .join('');

      add('stream-fvj1', fvj1, times, count);
    }
  }

  if (names.includes('records')) {
    const data   = entryOf(docs, 'records');
    const once   = Buffer.byteLength(inputOf(valueFrom(library, data)), 'utf8');
    const copies = Math.max(1, Math.round(target / once));
    const all    = Array.from({ length: copies }, () => data).flat();

    add('records', `${inputOf(valueFrom(library, all))}\n`, 1, countOf(all));
  }

  return result;
}

/**
 * Finds out whether `/usr/bin/time` reports the peak resident set size here,
 * in a form {@link TimeReport} understands, by running it once.
 *
 * @param {string} dir A scratch directory.
 * @returns {?string} The option that makes it report, or `null` if it does
 *   not.
 */
function timeFlag(dir) {
  const flag = TimeReport.flagFor(platform);

  if (flag === null) {
    return null;
  }

  const file   = join(dir, 'time-probe.txt');
  const result = spawnSync('/usr/bin/time', [flag, '-o', file, 'true'],
    { stdio: 'ignore' });

  if ((result.error !== undefined) || (result.status !== 0)) {
    return null;
  }

  try {
    return (TimeReport.parse(readFileSync(file, 'utf8'), platform) === null)
      ? null
      : flag;
  } catch {
    return null;
  }
}

/**
 * Runs a command line through `bash -c`, with `set -o pipefail` and an
 * environment of only `PATH`, as a process group of its own, so that every
 * process of a pipeline can be ended at once if it runs too long.
 *
 * @param {string} text The command line.
 * @returns {Promise<number>} The wall time, in msec.
 * @throws {Error} Thrown if the command line fails or runs longer than
 *   {@link RUN_TIMEOUT_MSEC}.
 */
async function timeCommand(text) {
  const start    = performance.now();
  const child    = spawn('bash', ['-c', `set -o pipefail\n${text}`], {
    detached: true,
    stdio:    ['ignore', 'ignore', 'pipe'],
    env:      { PATH: env.PATH ?? '' }
  });
  const errors   = [];
  let   timedOut = false;

  child.stderr.on('data', (chunk) => errors.push(chunk));

  const timer = setTimeout(() => {
    // The negative of the group's leader's process ID names the group.
    if (child.pid !== undefined) {
      timedOut = true;
      kill(-child.pid, 'SIGKILL');
    }
  }, RUN_TIMEOUT_MSEC);

  const status = await new Promise((resolvePromise, reject) => {
    child.on('error', reject);
    child.on('close', resolvePromise);
  }).finally(() => clearTimeout(timer));
  const msec   = performance.now() - start;

  if (timedOut) {
    throw new Error(`timed out after ${RUN_TIMEOUT_MSEC / 1e3} s`);
  } else if (status !== 0) {
    throw new Error(
      `status ${status}: ${Buffer.concat(errors).toString().trim()}`);
  }

  return msec;
}

/**
 * Runs a case once.
 *
 * @param {CliBenchCase} benchCase The case.
 * @param {object} context What the runs share.
 * @param {Map<string, Array<string>>} context.executables How to run each
 *   executable.
 * @param {Map<string, { path: string }>} context.inputs The inputs.
 * @param {string} context.dir The scratch directory.
 * @param {?string} context.flag The option that makes `/usr/bin/time` report
 *   the peak resident set size, or `null` to not measure it.
 * @returns {Promise<{ msec: number, maxRss: ?number }>} The wall time, and
 *   the peak resident set size of `fvi` in bytes (or `null` if not
 *   measured).
 * @throws {Error} Thrown if the command line fails.
 */
async function runOnce(benchCase, { executables, inputs, dir, flag }) {
  const timeFile = join(dir, 'time.txt');
  const text     = benchCase.commandText({
    fvi:    entryOf(executables, benchCase.executable),
    input:  (benchCase.input === null)
      ? null
      : entryOf(inputs, benchCase.input).path,
    output: join(dir, 'output.txt'),
    time:   (flag === null) ? [] : ['/usr/bin/time', flag, '-o', timeFile]
  });

  rmSync(timeFile, { force: true });

  const msec = await timeCommand(text);
  let maxRss = null;

  if (flag !== null) {
    try {
      maxRss =
        TimeReport.parse(readFileSync(timeFile, 'utf8'), platform)?.maxRss
        ?? null;
    } catch {
      // No report; the memory goes unreported.
    }
  }

  return { msec, maxRss };
}

/**
 * Formats a number for the report, with three significant digits.
 *
 * @param {number} n The number.
 * @returns {string} The text.
 */
function formatted(n) {
  return n.toPrecision(3).padStart(9);
}

/**
 * Runs the throughput cases, reporting each.
 *
 * @param {Array<CliBenchCase>} cases The cases to run.
 * @param {number} runs How many runs to report per case.
 * @param {object} context What the runs share, as for {@link runOnce}.
 * @returns {Promise<void>} Fulfilled when they have all run.
 */
async function runCases(cases, runs, context) {
  const { inputs } = context;
  const warmed     = new Set();

  console.log(`${'case'.padEnd(46)} ${'MB/s'.padStart(9)} `
    + `${'values/s'.padStart(9)} ${'ms/run'.padStart(9)} `
    + `${'(min-max)'.padStart(13)} ${'RSS MB'.padStart(9)}`);

  for (const benchCase of cases) {
    const name = benchCase.name.padEnd(46);

    try {
      if (!warmed.has(benchCase.executable)) {
        warmed.add(benchCase.executable);
        await runOnce(benchCase, context);
      }

      const results = [];

      for (let i = 0; i < runs; i++) {
        results.push(await runOnce(benchCase, context));
      }

      const time   = SampleSummary.of(results.map((r) => r.msec));
      const rsses  = [];

      for (const { maxRss } of results) {
        if (maxRss !== null) {
          rsses.push(maxRss);
        }
      }

      const rss    = (rsses.length === runs) ? SampleSummary.of(rsses) : null;
      const input  = (benchCase.input === null)
        ? null
        : entryOf(inputs, benchCase.input);
      const rate   = (perRun) => (input === null)
        ? '-'.padStart(9)
        : formatted(perRun * 1e3 / time.median);
      const msec   = time.median.toFixed(0).padStart(9);
      const spread =
        `${time.min.toFixed(0)}-${time.max.toFixed(0)}`.padStart(13);

      console.log(`${name} ${rate((input?.bytes ?? 0) / 1e6)} `
        + `${rate(input?.values ?? 0)} ${msec} ${spread} `
        + `${(rss === null) ? '-'.padStart(9) : formatted(rss.median / 1e6)}`);
    } catch (e) {
      console.log(`${name} (failed: ${messageOf(e)})`);
    }
  }
}

/**
 * Runs the latency case for one executable: `cat | fvi
 * --write-format=compact`, fed one untimed value (whose result waits on
 * `fvi` starting up) and then, after a pause before each, the timed values,
 * one at a time, ending its input a pause after the last.
 *
 * @param {Array<string>} fvi How to run the executable.
 * @returns {Promise<{ delays: Array<?number>, startedMsec: ?number }>} The
 *   delay between writing each timed value and reading its result, in msec
 *   (`null` for a result that never came); and how long the untimed value's
 *   result took (`null` if it did not come within {@link
 *   LATENCY_STARTUP_MSEC}).
 * @throws {Error} Thrown if the command line fails.
 */
async function latencyOf(fvi) {
  const words    = fvi.map((w) => `'${w.replace(/'/g, '\'\\\'\'')}'`);
  const child    = spawn('bash',
    ['-c', `set -o pipefail\ncat | ${words.join(' ')} ${LATENCY_ARGS}`], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env:   { PATH: env.PATH ?? '' }
    });
  const arrivals = new LineArrivals();
  const errors   = [];
  const closed   = new Promise((resolvePromise, reject) => {
    child.on('error', reject);
    child.on('close', resolvePromise);
  });

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => arrivals.add(chunk, performance.now()));
  child.stderr.on('data', (chunk) => errors.push(chunk));

  const start = performance.now();

  child.stdin.write('{n: 0, name: @start}\n');

  while ((arrivals.count === 0)
      && ((performance.now() - start) < LATENCY_STARTUP_MSEC)) {
    await sleep(1);
  }

  const started    = arrivals.timeOf(0);
  const writeTimes = [];

  for (let i = 1; i <= LATENCY_VALUES; i++) {
    await sleep(LATENCY_PAUSE_MSEC);
    writeTimes.push(performance.now());
    child.stdin.write(`{n: ${i}, name: @value}\n`);
  }

  await sleep(LATENCY_PAUSE_MSEC);
  child.stdin.end();

  const status = await closed;

  if (status !== 0) {
    throw new Error(
      `status ${status}: ${Buffer.concat(errors).toString().trim()}`);
  }

  return {
    delays:      arrivals.delaysOf(writeTimes, 1),
    startedMsec: (started === null) ? null : (started - start)
  };
}

/**
 * Runs the latency cases, reporting each.
 *
 * @param {Array<string>} names The executables' names.
 * @param {Map<string, Array<string>>} executables How to run each.
 */
async function runLatency(names, executables) {
  console.log(`\nlatency: msec from writing a value to reading its result, `
    + `${LATENCY_VALUES} values ${LATENCY_PAUSE_MSEC} msec apart, through `
    + `\`cat | fvi ${LATENCY_ARGS}\`; startup: the first result`);

  for (const executable of names) {
    const name = `${executable}/latency`.padEnd(36);

    try {
      const { delays, startedMsec } =
        await latencyOf(entryOf(executables, executable));
      const shown = delays
        .map((d) => (d === null) ? '-'.padStart(9) : formatted(d))
        .join('');
      const start = (startedMsec === null)
        ? `none within ${LATENCY_STARTUP_MSEC} msec`
        : `${startedMsec.toFixed(0)} msec`;

      console.log(`${name}${shown}   (startup: ${start})`);
    } catch (e) {
      console.log(`${name} (failed: ${messageOf(e)})`);
    }
  }
}

/**
 * Runs `fvi` once over an input file on stdin (through `bash -c`, which
 * opens the file and then becomes `fvi`), with stdout a pipe, timing when its
 * output starts and when it ends.
 *
 * @param {Array<string>} fvi How to run the executable.
 * @param {Array<string>} args The arguments to `fvi`.
 * @param {string} input The input file.
 * @returns {Promise<{ firstMsec: number, endMsec: number }>} The msec from
 *   starting `fvi` to reading its first byte of output, and to its exit.
 * @throws {Error} Thrown if it fails or writes nothing.
 */
async function firstByteOnce(fvi, args, input) {
  const words  = [...fvi, ...args, '<', input]
    .map((w) => (w === '<') ? w : `'${w.replace(/'/g, '\'\\\'\'')}'`);
  const start  = performance.now();
  const child  = spawn('bash', ['-c', `exec ${words.join(' ')}`], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env:   { PATH: env.PATH ?? '' }
  });
  const errors = [];
  let   first  = null;

  child.stdout.on('data', () => {
    first ??= performance.now();
  });
  child.stderr.on('data', (chunk) => errors.push(chunk));

  const status = await new Promise((resolvePromise, reject) => {
    child.on('error', reject);
    child.on('close', resolvePromise);
  });
  const end    = performance.now();

  if ((status !== 0) || (first === null)) {
    throw new Error(
      `status ${status}: ${Buffer.concat(errors).toString().trim()}`);
  }

  return { firstMsec: first - start, endMsec: end - start };
}

/**
 * Runs the first-byte cases, reporting each: the median over the runs of the
 * msec to the first byte of output and to the end of the run.
 *
 * @param {Array<string>} names The cases' names, each
 *   `<executable>/first-byte/<format>`.
 * @param {number} runs How many runs to report per case.
 * @param {Map<string, Array<string>>} executables How to run each
 *   executable.
 * @param {{ path: string }} input The input.
 */
async function runFirstByte(names, runs, executables, input) {
  console.log(`
first byte: msec to the first byte of output and to the `
    + `end, writing the \`${FIRST_BYTE_INPUT}\` input's one value to a pipe`);
  console.log(`${'case'.padEnd(46)} ${'first'.padStart(9)} `
    + `${'end'.padStart(9)}`);

  for (const name of names) {
    const [executable, , format] = name.split('/');
    const fvi  = entryOf(executables, executable);
    const args = CliBenchCase.writeArgsOf(format);

    try {
      // One run untimed, as a warm-up.
      await firstByteOnce(fvi, args, input.path);

      const results = [];

      for (let i = 0; i < runs; i++) {
        results.push(await firstByteOnce(fvi, args, input.path));
      }

      const first = SampleSummary.of(results.map((r) => r.firstMsec));
      const end   = SampleSummary.of(results.map((r) => r.endMsec));

      console.log(`${name.padEnd(46)} ${first.median.toFixed(0).padStart(9)} `
        + `${end.median.toFixed(0).padStart(9)}`);
    } catch (e) {
      console.log(`${name.padEnd(46)} (failed: ${messageOf(e)})`);
    }
  }
}

async function main() {
  const options = parseArgs();

  if (options === null) {
    console.error('Usage: run-cli.js <tree-dir> [--sea=<path>] [--runs=<n>] '
      + '[--size=<MB>] [--only=<text>] [--keep]');
    return 2;
  }

  const begin       = performance.now();
  const executables = new Map([
    ['node', [execPath, join(options.treeDir, 'bin', 'fvi.js')]]
  ]);

  if (options.sea !== null) {
    executables.set('sea', [options.sea]);
  }

  const names   = [...executables.keys()];
  const cases   = CliBenchCase.selected(
    CliBenchCase.matrix(names), options.only);
  const latency = names.filter((n) => `${n}/latency`.includes(options.only));
  const first   = names
    .flatMap((n) => CliBenchCase.FORMATS.map((f) => `${n}/first-byte/${f}`))
    .filter((n) => n.includes(options.only));
  const dir     = await mkdtemp(join(dirname(options.treeDir), 'cli-bench-'));

  try {
    const flag   = timeFlag(dir);
    const load   = loadavg().map((n) => n.toFixed(2)).join(' ');
    const needed = CliBenchCase.inputsOf(cases);

    if ((first.length !== 0) && !needed.includes(FIRST_BYTE_INPUT)) {
      needed.push(FIRST_BYTE_INPUT);
    }

    const inputs = await makeInputs(options.treeDir, dir, needed, options.size);

    console.log(`load average at start: ${load} (1, 5, 15 min; `
      + `${cpus().length} CPUs)`);
    console.log((flag === null)
      ? 'RSS: not measured (no `/usr/bin/time` here that reports it)'
      : 'RSS: peak resident set size of `fvi` alone, by '
        + `\`/usr/bin/time ${flag}\``);

    for (const [name, { bytes, values }] of inputs) {
      console.log(`input ${name}: ${formatted(bytes / 1e6).trim()} MB, `
        + `${values} values`);
    }

    console.log(`runs per case: ${options.runs}, after one warm-up run per `
      + 'executable\n');

    if (cases.length !== 0) {
      await runCases(cases, options.runs, { executables, inputs, dir, flag });
    }

    if (latency.length !== 0) {
      await runLatency(latency, executables);
    }

    if (first.length !== 0) {
      await runFirstByte(first, options.runs, executables,
        entryOf(inputs, FIRST_BYTE_INPUT));
    }

    console.log(`\ntotal: ${((performance.now() - begin) / 1e3).toFixed(1)} s`);
  } finally {
    if (options.keep) {
      console.log(`inputs kept in ${dir}`);
    } else {
      await rm(dir, { recursive: true, force: true });
    }
  }

  return 0;
}

exit(await main());
