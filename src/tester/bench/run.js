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
 * and is timed reading it back with its `read` function, which also takes
 * whether the document is a stream. A call case (`kind: 'call'`) is a
 * micro-benchmark, not timed over the documents: it has its own named
 * inputs, and a `run` function that calls the code under test on one input a
 * given number of times (its `callsPerRun`, or {@link CALLS_PER_RUN} by
 * default); each input is timed on its own, and reported in nanoseconds per
 * call. A memory case (`kind: 'memory'`) also has its own named inputs, and
 * a `run` function that reads one input once, calling a sampling function
 * as it goes; each input is measured on its own, after a garbage
 * collection, and reported as the heap's peak growth while it was read, in
 * bytes per character of its text (and the time the read took). A memory
 * case may instead read some of the documents (`documents`, which names
 * them, with `write` to make each one's text), and may report per value
 * (`unit: 'value'`) rather than per character; one with `retained` also
 * reports, on a line of its own, the heap in use after a collection forced
 * once the read is done, with what it read still held. A case of
 * any kind which is not available where it runs (needing a host feature
 * that is absent, say) gives the reason in its `skipped`, and is reported
 * as skipped. A writing or reading case whose text is JSON sets `json`, and
 * is reported as skipped for each document that JSON cannot carry (see
 * `documents.js`).
 * Usage: `node run.js <tree-dir>
 * [--time=<ms>] [--only=<text>] [--warm=<text>] [--styled] [--dump=<dir>]`,
 * where `<tree-dir>` is a built product tree under `out/` (so that its
 * packages resolve). `--time` is how long to time each case (default 1000),
 * after a warmup of a quarter of that; `--only` restricts the run to the
 * cases whose name (`<case>/<document>`, or `<case>/<input>` for a call case)
 * contains the text; `--warm` first runs the writing, reading, and call cases
 * whose names contain its text, for a quarter of `--time` each, timing and
 * reporting nothing, so that the timed cases run in a process that has run
 * those too (FVAL1 reading after Flan parsing, say); `--styled` also times the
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

import { countOf, documents, valueFrom } from './documents.js';

/**
 * Parses the command line.
 *
 * @returns {?{ treeDir: string, time: number, only: string, warm: ?string,
 *   styled: boolean, dump: ?string }} The options, or `null` if the command
 *   line is bad.
 */
function parseArgs() {
  let treeDir = null;
  let time    = 1000;
  let only    = '';
  let warm    = null;
  let styled  = false;
  let dump    = null;

  for (const arg of argv.slice(2)) {
    if (arg.startsWith('--time=')) {
      time = Number(arg.slice('--time='.length));
    } else if (arg.startsWith('--only=')) {
      only = arg.slice('--only='.length);
    } else if (arg.startsWith('--warm=')) {
      warm = arg.slice('--warm='.length);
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
    : { treeDir, time, only, warm, styled, dump };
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
 * @typedef {{ name: string, kind?: string, styled?: boolean, json?: boolean,
 *   write?: (value: *) => *, prepare?: (text: string) => *,
 *   read?: (input: *, stream: boolean) => void,
 *   inputs?: ReadonlyArray<{ name: string, input: * }>,
 *   run?: (input: *, arg: *, keep: (result: *) => void) => number,
 *   callsPerRun?: number, documents?: ReadonlyArray<string>,
 *   unit?: string, retained?: boolean, skipped?: string }} TypeBenchCase A
 *   benchmark case, as a package's `bench/*.bench.js` exports it in `CASES`: a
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
 *   the length of its text; or, with `unit: 'value'`, the count of values
 *   it read). A memory case with `documents` has, in place of `inputs`, the
 *   names of the documents it reads, and `write`, which makes each one's
 *   text as a reading case's does; its input is then `{ text, stream,
 *   count }`, `count` being the document's values. A memory case with
 *   `retained` set hands what it read to `keep`, the third argument of
 *   `run`, and is also reported as the heap in use after a collection, with
 *   that still held. A case of any kind that is not available
 *   here has `skipped`, giving the reason, in place of what it would time; a
 *   writing or reading case whose text is JSON has `json` set, and is
 *   skipped for each document that JSON cannot carry.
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
 * @type {number} The characters {@link consume} has read, combined: stored,
 * so that an optimizing compiler does not drop the reads as unused, and the
 * flattening with them, though nothing reads it.
 */
let consumed_unused = 0;

/**
 * Consumes a writer's result as a caller would, so that work an engine
 * defers is counted: reading a character of a string built by concatenation
 * makes V8 flatten it, which writing it out would do anyway.
 *
 * @param {*} result The result, a string or an array of spans.
 */
function consume(result) {
  if (typeof result === 'string') {
    consumed_unused ^= result.charCodeAt(result.length - 1);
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
 * the case gives its own `callsPerRun`.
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
 * @param {boolean} warmOnly Whether to run the warmup only, reporting
 *   nothing.
 */
function timeCallCase(benchCase, options, warmOnly) {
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

    if (warmOnly) {
      continue;
    }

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
 * growth while each is read, in bytes per unit of the input (per character
 * of its text, or per value with `unit: 'value'`): the most heap in use at
 * any sample (taken by the case as it reads, and once after) less what was
 * in use after a garbage collection before the read. For a case with
 * `retained` set, it also forces a collection after the read, while what
 * the case read is still held (the case hands it to `keep`), and reports
 * the heap in use then, less the same base, as the input's name with
 * `/retained` after it. The collector is what Node exposes under
 * `--expose-gc`; where there is none to call, each input is reported as
 * skipped.
 *
 * @param {TypeBenchCase} benchCase The case, a memory case (so `run`, and
 *   `inputs` or `documents`, are there).
 * @param {{ only: string }} options The options.
 * @param {ReadonlyArray<{ name: string, stream: boolean, count: number,
 *   values: Array<*> }>} docs The documents.
 */
function measureMemoryCase(benchCase, options, docs) {
  const run  = /** @type {NonNullable<TypeBenchCase['run']>} */
    (benchCase.run);
  const unit = `B/${benchCase.unit ?? 'char'}`;

  // Node makes the collector callable only by a flag; this sets the flag
  // and gets the function it exposes, in a context made after the setting.
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('globalThis.gc') ?? null;

  const inputs = memoryInputsOf(benchCase, docs, options.only);

  // What the case read, which it hands to `keep`. It lives outside the loop
  // so that each input lets go of the one before when it starts: the
  // engine's frame can keep a variable of a finished loop pass alive.
  let   kept;
  const keep = (result) => {
    kept = result;
  };

  for (const { name: inputName, input } of inputs) {
    const name = `${benchCase.name}/${inputName}`;

    if (!name.includes(options.only)) {
      continue;
    } else if (typeof gc !== 'function') {
      console.log(`${name.padEnd(40)} (skipped: no garbage collector to `
        + 'call; Node exposes one with `--expose-gc`)');
      continue;
    }

    const prepared = benchCase.prepare ? benchCase.prepare(input) : input;

    kept = null;
    gc();

    const base   = getHeapStatistics().used_heap_size;
    let   peak   = base;
    const sample = () => {
      peak = Math.max(peak, getHeapStatistics().used_heap_size);
    };
    const start  = performance.now();
    const length = run(prepared, sample, keep);
    const msec   = performance.now() - start;

    console.log(`${name.padEnd(40)} ${formatted((peak - base) / length)} `
      + `${unit} ${formatted(msec)} ms`);

    if (benchCase.retained) {
      gc();

      const retained = getHeapStatistics().used_heap_size - base;

      console.log(`${`${name}/retained`.padEnd(40)} `
        + `${formatted(retained / length)} ${unit}`
        + ((kept === null) ? ' (nothing kept)' : ''));
    }
  }
}

/**
 * Gets a memory case's inputs: its own, or, for a case that reads
 * documents, the documents it names that the run selects, each written as
 * the case writes it (a stream document's values one per line).
 *
 * @param {TypeBenchCase} benchCase The case, a memory case.
 * @param {ReadonlyArray<{ name: string, stream: boolean, count: number,
 *   values: Array<*> }>} docs The documents.
 * @param {string} only The text a selected input's name contains.
 * @returns {Array<{ name: string, input: * }>} The inputs.
 */
function memoryInputsOf(benchCase, docs, only) {
  if (benchCase.documents === undefined) {
    return [...(benchCase.inputs ?? [])];
  }

  const write = /** @type {(value: *) => string} */ (benchCase.write);

  return docs
    .filter((doc) => benchCase.documents?.includes(doc.name)
      && `${benchCase.name}/${doc.name}`.includes(only))
    .map((doc) => {
      const text = doc.values.map((v) => write(v)).join('\n');

      // We flatten the text here, so that the read does not, and so that the
      // pieces flattening frees do not count against what the read retains.
      consume(text);

      return {
        name:  doc.name,
        input: { text, stream: doc.stream, count: doc.count }
      };
    });
}

/**
 * Runs the cases whose names contain the `only` text of the options: times
 * and reports each, or, for a warmup, runs each for a quarter of the time,
 * reporting nothing (and leaving out the memory cases).
 *
 * @param {Array<TypeBenchCase>} cases The cases.
 * @param {ReadonlyArray<{ name: string, stream: boolean, json: boolean,
 *   count: number, values: Array<*> }>} docs The documents.
 * @param {{ time: number, only: string, dump: ?string }} options The
 *   options.
 * @param {boolean} warmOnly Whether this is a warmup.
 */
async function runCases(cases, docs, options, warmOnly) {
  for (const benchCase of cases) {
    if (benchCase.skipped !== undefined) {
      if (!warmOnly && benchCase.name.includes(options.only)) {
        console.log(`${benchCase.name.padEnd(40)} (skipped: `
          + `${benchCase.skipped})`);
      }
      continue;
    } else if (benchCase.kind === 'call') {
      timeCallCase(benchCase, options, warmOnly);
      continue;
    } else if (benchCase.kind === 'memory') {
      if (!warmOnly) {
        measureMemoryCase(benchCase, options, docs);
      }
      continue;
    }

    for (const doc of docs) {
      const name = `${benchCase.name}/${doc.name}`;

      if (!name.includes(options.only)) {
        continue;
      } else if (benchCase.json && !doc.json) {
        if (!warmOnly) {
          console.log(`${name.padEnd(40)} (skipped: JSON has no form for `
            + 'its bytes, hashes, and integers)');
        }
        continue;
      }

      let texts;

      const write = /** @type {(value: *) => *} */ (benchCase.write);

      try {
        texts = doc.values.map((v) => write(v));
      } catch (e) {
        if (!warmOnly) {
          console.log(`${name.padEnd(32)} (cannot write: ${e.message})`);
        }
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

      if (!warmOnly && (options.dump !== null)) {
        await writeFile(join(options.dump, `${benchCase.name}-${doc.name}.txt`),
          text);
      }

      timeOf(run, options.time / 4);

      if (warmOnly) {
        continue;
      }

      const msec = timeOf(run, options.time);

      console.log(`${name.padEnd(32)} ${formatted(bytes / 1e3 / msec)} `
        + `${formatted(doc.count * 1e3 / msec)} ${formatted(msec)}`);
    }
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
      + '[--warm=<text>] [--styled] [--dump=<dir>]');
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

  if (options.warm !== null) {
    await runCases(cases, docs, { ...options, only: options.warm }, true);
  }

  await runCases(cases, docs, options, false);

  return 0;
}

exit(await main());
