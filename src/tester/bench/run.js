/**
 * Runs the writing and reading benchmarks: finds every package's benchmark
 * cases (the `CASES` export of each `bench/*.bench.js` in a built product
 * tree), and times each case over the documents in `documents.js`, reporting
 * throughput: megabytes of text (UTF-8) per second, and values per second,
 * where every value counts, however deeply nested. A writing case (the
 * default `kind`, `write`) is timed writing each document, and the text is
 * what it writes. A reading case (`kind: 'read'`) writes each document once,
 * with its own `write` function (a stream document's values one per line),
 * optionally converts that text with its `prepare` function (to bytes, say),
 * and is timed reading it back with its `read` function, which is told
 * whether the document is a stream. A call case (`kind: 'call'`) is a
 * micro-benchmark, not timed over the documents: it has its own named
 * inputs, and a `run` function that calls the code under test on one input a
 * given number of times (its `callsPerRun`, or {@link CALLS_PER_RUN} by
 * default); each input is timed on its own, and reported in nanoseconds per
 * call. A memory case (`kind: 'memory'`) also has its own named inputs, and
 * a `run` function that reads one input once, calling a sampling function
 * as it goes; each input is measured on its own, after a garbage
 * collection, and reported as the heap's peak growth while it was read, in
 * bytes per character of its text (and the time the read took). A case of
 * any kind which is not available where it runs (needing a host feature
 * that is absent, say) says why in its `skipped`, and is reported as
 * skipped.
 * Usage: `node run.js <tree-dir>
 * [--time=<ms>] [--only=<text>] [--styled] [--dump=<dir>]`, where
 * `<tree-dir>` is a built product tree under `out/` (so that its packages
 * resolve). `--time` is how long to time each case (default 1000), after a
 * warmup of a quarter of that; `--only` restricts the run to the cases whose
 * name (`<case>/<document>`, or `<case>/<input>` for a call case) contains
 * the text; `--styled` also times the
 * writing cases marked as the styled path (spans, without rendering them);
 * `--dump` writes each case's text to a file in the given directory, for
 * comparing outputs across versions. `scripts/dev-bench` wraps this.
 */

import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { argv, exit } from 'node:process';
import { pathToFileURL } from 'node:url';
import { getHeapStatistics, setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

import { documents } from './documents.js';

/**
 * Parses the command line.
 *
 * @returns {?{ treeDir: string, time: number, only: string, styled: boolean,
 *   dump: ?string }} The options, or `null` if the command line is bad.
 */
function parseArgs() {
  let treeDir = null;
  let time    = 1000;
  let only    = '';
  let styled  = false;
  let dump    = null;

  for (const arg of argv.slice(2)) {
    if (arg.startsWith('--time=')) {
      time = Number(arg.slice('--time='.length));
    } else if (arg.startsWith('--only=')) {
      only = arg.slice('--only='.length);
    } else if (arg === '--styled') {
      styled = true;
    } else if (arg.startsWith('--dump=')) {
      dump = resolve(arg.slice('--dump='.length));
    } else if (!arg.startsWith('--') && (treeDir === null)) {
      treeDir = resolve(arg);
    } else {
      return null;
    }
  }

  return ((treeDir === null) || !(time > 0))
    ? null
    : { treeDir, time, only, styled, dump };
}

/**
 * Converts plain JS data to library values: numbers become floats.
 *
 * @param {object} library The `@this/data-model` exports.
 * @param {*} data The data.
 * @returns {*} The value.
 */
function valueFrom(library, data) {
  const {
    FabricArray, FabricBoolean, FabricFloat, FabricNull, FabricRecord,
    FabricString
  } = library;

  if (data === null) {
    return FabricNull.INSTANCE;
  }

  switch (typeof data) {
    case 'boolean': {
      return FabricBoolean.from(data);
    }

    case 'number': {
      return new FabricFloat(data);
    }

    case 'string': {
      return new FabricString(data);
    }
  }

  if (Array.isArray(data)) {
    return new FabricArray(data.map((d) => valueFrom(library, d)));
  }

  return new FabricRecord(
    Object.entries(data).map(([k, v]) => [k, valueFrom(library, v)]));
}

/**
 * Counts the values in plain JS data, every nested one included.
 *
 * @param {*} data The data.
 * @returns {number} The count.
 */
function countOf(data) {
  if ((data === null) || (typeof data !== 'object')) {
    return 1;
  }

  let count = 1;

  for (const d of Object.values(data)) {
    count += countOf(d);
  }

  return count;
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
 * @typedef {{ name: string, kind?: string, styled?: boolean,
 *   write?: (value: *) => *, prepare?: (text: string) => *,
 *   read?: (input: *, stream: boolean) => void,
 *   inputs?: ReadonlyArray<{ name: string, input: * }>,
 *   run?: (input: *, arg: *) => number,
 *   callsPerRun?: number, skipped?: string }} TypeBenchCase A benchmark
 *   case, as a package's `bench/*.bench.js` exports it in `CASES`: a
 *   writing case (`write`), a
 *   reading case (`kind: 'read'`, with `write`, `read`, and optionally
 *   `prepare`), a call case (`kind: 'call'`, with `inputs` and `run`, which
 *   calls the code under test `count` times on one input and returns
 *   something derived from the results, so that the calls cannot be
 *   optimized away; and optionally `callsPerRun`, for calls slow enough that
 *   fewer than {@link CALLS_PER_RUN} make a timed run), or a memory case
 *   (`kind: 'memory'`, with `inputs`, optionally `prepare`, which makes what
 *   is read of an input before the measuring, and `run`, which reads it
 *   once, calling the sampling function it is given as it goes, and returns
 *   the length of its text). A case of any kind that is not available
 *   here has `skipped`, saying why, in place of what it would time.
 */

/**
 * Finds the benchmark cases of every package in the tree, in package and file
 * order.
 *
 * @param {string} treeDir The tree.
 * @returns {Promise<Array<TypeBenchCase>>} The cases.
 */
async function casesOf(treeDir) {
  const packagesDir = join(treeDir, 'node_modules', '@this');
  const result      = [];

  for (const pkg of (await readdir(packagesDir)).sort()) {
    let files;

    try {
      files = await readdir(join(packagesDir, pkg, 'bench'));
    } catch {
      continue; // No benchmarks in this package.
    }

    for (const file of files.filter((f) => f.endsWith('.bench.js')).sort()) {
      const module = await importFrom(packagesDir, pkg, 'bench', file);
      result.push(...module.CASES);
    }
  }

  return result;
}

/**
 * Consumes a writer's result as a caller would, so that work an engine
 * defers is counted: reading a character of a string built by concatenation
 * makes V8 flatten it, which writing it out would do anyway.
 *
 * @param {*} result The result, a string or an array of spans.
 */
function consume(result) {
  if (typeof result === 'string') {
    result.charCodeAt(result.length - 1);
  }
}

/**
 * Makes the function a reading case times: it reads the text (as the case
 * prepares it) back, as a stream of values or as one.
 *
 * @param {TypeBenchCase} benchCase The case, a reading one (so `read` is
 *   there).
 * @param {string} text The text the case wrote.
 * @param {boolean} stream Whether the text is a stream of values.
 * @returns {() => void} The function.
 */
function readerOf(benchCase, text, stream) {
  const read  = /** @type {(input: *, stream: boolean) => void} */
    (benchCase.read);
  const input = benchCase.prepare ? benchCase.prepare(text) : text;

  return () => read(input, stream);
}

/**
 * Runs a function repeatedly for a while.
 *
 * @param {() => void} fn The function.
 * @param {number} time How long to run it, in msec.
 * @returns {number} The average time per call, in msec.
 */
function timeOf(fn, time) {
  const start = performance.now();
  let   count = 0;
  let   now   = start;

  while ((now - start) < time) {
    fn();
    count++;
    now = performance.now();
  }

  return (now - start) / count;
}

/**
 * @type {number} How many calls each timed run of a call case makes, unless
 * the case says otherwise.
 */
const CALLS_PER_RUN = 1000;

/**
 * Times a call case over each of its inputs, reporting nanoseconds per call.
 * Each timed function makes the case's `callsPerRun` calls ({@link
 * CALLS_PER_RUN} by default), so that the timer's own cost is spread thin.
 *
 * @param {TypeBenchCase} benchCase The case, a call case (so `inputs` and
 *   `run` are there).
 * @param {{ time: number, only: string }} options The options.
 */
function timeCallCase(benchCase, options) {
  const run    = /** @type {(input: *, count: number) => number} */
    (benchCase.run);
  const inputs = benchCase.inputs ?? [];
  const calls  = benchCase.callsPerRun ?? CALLS_PER_RUN;
  let   sink   = 0;

  for (const { name: inputName, input } of inputs) {
    const name = `${benchCase.name}/${inputName}`;

    if (!name.includes(options.only)) {
      continue;
    }

    const fn = () => {
      sink += run(input, calls);
    };

    timeOf(fn, options.time / 4);
    const msec = timeOf(fn, options.time);

    console.log(`${name.padEnd(40)} ${formatted(msec * 1e6 / calls)} `
      + 'ns/call');
  }

  if (sink === -1) {
    console.log('(unreachable)');
  }
}

/**
 * Measures a memory case over each of its inputs, reporting the heap's peak
 * growth while each is read, in bytes per character of its text: the most
 * heap in use at any sample (taken by the case as it reads, and once after)
 * less what was in use after a garbage collection before the read.
 *
 * @param {TypeBenchCase} benchCase The case, a memory case (so `inputs` and
 *   `run` are there).
 * @param {{ only: string }} options The options.
 */
function measureMemoryCase(benchCase, options) {
  const run = /** @type {(input: *, sample: () => void) => number} */
    (benchCase.run);

  // Node makes the collector callable only by a flag; this sets the flag
  // and gets the function it exposes.
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc');

  for (const { name: inputName, input } of benchCase.inputs ?? []) {
    const name = `${benchCase.name}/${inputName}`;

    if (!name.includes(options.only)) {
      continue;
    }

    const prepared = benchCase.prepare ? benchCase.prepare(input) : input;

    gc();

    const base   = getHeapStatistics().used_heap_size;
    let   peak   = base;
    const sample = () => {
      peak = Math.max(peak, getHeapStatistics().used_heap_size);
    };
    const start  = performance.now();
    const length = run(prepared, sample);
    const msec   = performance.now() - start;

    console.log(`${name.padEnd(40)} ${formatted((peak - base) / length)} `
      + `B/char ${formatted(msec)} ms`);
  }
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

async function main() {
  const options = parseArgs();

  if (options === null) {
    console.error('Usage: run.js <tree-dir> [--time=<ms>] [--only=<text>] '
      + '[--styled] [--dump=<dir>]');
    return 2;
  }

  const library = await importFrom(
    options.treeDir, 'node_modules', '@this', 'data-model', 'index.js');
  const cases   = (await casesOf(options.treeDir))
    .filter((c) => options.styled || !c.styled);
  const docs    = documents().map((d) => ({
    ...d,
    count:  countOf(d.value),
    values: d.stream
      ? d.value.map((v) => valueFrom(library, v))
      : [valueFrom(library, d.value)]
  }));

  if (options.dump !== null) {
    await mkdir(options.dump, { recursive: true });
  }

  console.log(`${'case'.padEnd(32)} ${'MB/s'.padStart(9)} `
    + `${'values/s'.padStart(9)} ${'ms/doc'.padStart(9)}`);

  for (const benchCase of cases) {
    if (benchCase.skipped !== undefined) {
      if (benchCase.name.includes(options.only)) {
        console.log(`${benchCase.name.padEnd(40)} (skipped: `
          + `${benchCase.skipped})`);
      }
      continue;
    } else if (benchCase.kind === 'call') {
      timeCallCase(benchCase, options);
      continue;
    } else if (benchCase.kind === 'memory') {
      measureMemoryCase(benchCase, options);
      continue;
    }

    for (const doc of docs) {
      const name = `${benchCase.name}/${doc.name}`;

      if (!name.includes(options.only)) {
        continue;
      }

      let texts;

      const write = /** @type {(value: *) => *} */ (benchCase.write);

      try {
        texts = doc.values.map((v) => write(v));
      } catch (e) {
        console.log(`${name.padEnd(32)} (cannot write: ${e.message})`);
        continue;
      }

      if (Array.isArray(texts[0])) {
        texts = texts.map((spans) => spans.map((s) => s.text).join(''));
      }

      const text  = texts.join('\n');
      const bytes = new TextEncoder().encode(text).length;
      const run   = (benchCase.kind === 'read')
        ? readerOf(benchCase, text, doc.stream)
        : () => {
          for (const v of doc.values) {
            consume(write(v));
          }
        };

      if (options.dump !== null) {
        await writeFile(join(options.dump, `${benchCase.name}-${doc.name}.txt`),
          text);
      }

      timeOf(run, options.time / 4);
      const msec = timeOf(run, options.time);

      console.log(`${name.padEnd(32)} ${formatted(bytes / 1e3 / msec)} `
        + `${formatted(doc.count * 1e3 / msec)} ${formatted(msec)}`);
    }
  }

  return 0;
}

exit(await main());
