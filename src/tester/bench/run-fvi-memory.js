/**
 * Shows where one run of `fvi` uses memory: runs `Fvi.run()` in-process over
 * an input file, reading the file in chunks, as the CLI does, and encoding
 * the output as UTF-8 a part at a time into one buffer, as the CLI does,
 * but writing it nowhere; and samples the heap and the process's memory at
 * the boundaries of the run's phases: at the start, at the first read of the
 * input, at the last read that delivered input, at the read that found its
 * end, before the first write of output, after that write's text is encoded,
 * and at the end. For one large value, the read that finds the end of the
 * input also parses the value, and the first write makes its text. Encoding
 * is where the engine makes a text that was put together from pieces into
 * one string, a second copy of it for as long as that takes, so the sample
 * after it shows what a write costs beyond the text. Each sample gives the
 * resident set size, the heap in use, the heap the engine has reserved, and
 * the memory outside the heap that Node counts (`external`, and of that,
 * `arrayBuffers`); the
 * report ends with the process's peak resident set size. With `--gc`, we
 * force a garbage collection before each sample, so that the heap in use is
 * what is live, at the cost of changing what the run does; comparing a run
 * with and without it separates live data from garbage not yet collected.
 * Node-only.
 *
 * Usage: `node run-fvi-memory.js <tree-dir> [--gc] <input-file>
 * [<fvi-arg>...]`, where `<tree-dir>` is a built product tree
 * (`out/flan-js`), and the arguments after the input file are `fvi`'s
 * (`--write-format=compact`, say).
 */

import { closeSync, openSync, readSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { argv, exit, memoryUsage, resourceUsage, stderr } from 'node:process';
import { pathToFileURL } from 'node:url';
import { getHeapStatistics, setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

/**
 * @typedef {{ name: string, rss: number, used: number, total: number,
 *   external: number, arrayBuffers: number }} TypeSample A sample: the name
 *   of the point in the run it was taken at, and the memory figures then, in
 *   bytes.
 */

/**
 * Parses the command line.
 *
 * @returns {?{ treeDir: string, gc: boolean, input: string,
 *   fviArgs: Array<string> }} The options, or `null` if the command line is
 *   bad.
 */
function parseArgs() {
  const args    = argv.slice(2);
  const treeDir = args.shift();
  const gc      = (args[0] === '--gc');

  if (gc) {
    args.shift();
  }

  const input = args.shift();

  return ((treeDir === undefined) || (input === undefined)
      || input.startsWith('--'))
    ? null
    : { treeDir: resolve(treeDir), gc, input, fviArgs: args };
}

/**
 * Makes the sampling function.
 *
 * @param {?Function} gc The collector to call before each sample, or `null`
 *   for none.
 * @returns {(name: string) => TypeSample} The function, which takes a sample
 *   named for the point it is taken at.
 */
function sampler(gc) {
  return (name) => {
    gc?.();

    const { rss, external, arrayBuffers } = memoryUsage();
    const heap = getHeapStatistics();

    return {
      name, rss, used: heap.used_heap_size, total: heap.total_heap_size,
      external, arrayBuffers
    };
  };
}

/**
 * Formats a count of bytes in mebibytes, for the report.
 *
 * @param {number} bytes The count.
 * @returns {string} The text.
 */
function mib(bytes) {
  return (bytes / (1024 * 1024)).toFixed(1).padStart(9);
}

async function main() {
  const options = parseArgs();

  if (options === null) {
    stderr.write('Usage: node run-fvi-memory.js <tree-dir> [--gc] '
      + '<input-file> [<fvi-arg>...]\n');
    exit(2);
  }

  const { treeDir, input, fviArgs } = options;
  const { Flan } = await import(pathToFileURL(
    join(treeDir, 'node_modules', '@this', 'flan', 'index.js')).href);
  const { Fvi } = await import(pathToFileURL(
    join(treeDir, 'node_modules', '@this', 'fvi', 'index.js')).href);

  await Flan.init();

  // Node makes the collector callable only by a flag; this sets the flag
  // and gets the function it exposes, in a context made after the setting.
  if (options.gc) {
    setFlagsFromString('--expose-gc');
  }

  const sample   =
    sampler(options.gc ? runInNewContext('globalThis.gc') : null);
  const samples  = [sample('start')];
  let   reads    = 0;
  let   lastRead = null;
  let   writes   = 0;
  let   written  = 0;

  const encoder     = new TextEncoder();
  const writeBuffer = new Uint8Array(Fvi.OUTPUT_BUFFER_SIZE * 3);

  const status = Fvi.run(fviArgs, {
    argv:            ['fvi', ...fviArgs],
    isTTY:           false,
    columns:         null,
    env:             {},
    write:           (fd, text) => {
      if (fd !== 1) {
        stderr.write(text);
        return;
      }

      const first = (writes === 0);

      if (first) {
        if (lastRead !== null) {
          samples.push(lastRead);
          lastRead = null;
        }
        samples.push(sample('first write'));
      }

      // As the CLI's `write()` does: `encodeInto()` takes as much as fits.
      for (let rest = text; rest !== '';) {
        const { read } = encoder.encodeInto(rest, writeBuffer);

        rest = rest.slice(read);
      }

      if (first) {
        samples.push(sample('first write, encoded'));
      }

      writes++;
      written += text.length;
    },
    kindOf:     () => null,
    openOutput: () => {
      throw new Error('Unexpected output to a file.');
    },
    openSource: () => {
      const fd = openSync(input, 'r');

      return {
        read: (buffer) => {
          if (reads === 0) {
            samples.push(sample('first read'));
          }

          const count = readSync(fd, buffer, 0, buffer.length, null);

          reads++;

          if (count === 0) {
            if (lastRead !== null) {
              samples.push(lastRead);
              lastRead = null;
            }
            samples.push(sample('end of input'));
          } else {
            lastRead = sample('last read of input');
          }

          return count;
        },
        close: () => closeSync(fd)
      };
    }
  });

  samples.push(sample('end'));

  const gcNote = options.gc ? ', after a forced collection at each sample' : '';

  console.log(`fvi exit status ${status}; ${reads} reads; ${writes} writes `
    + `of ${written} UTF-16 code units; MiB${gcNote}:`);
  console.log(`${'point'.padEnd(22)}${'rss'.padStart(9)}`
    + `${'heap used'.padStart(10)}${'heap total'.padStart(11)}`
    + `${'external'.padStart(9)}${'buffers'.padStart(9)}`);

  for (const s of samples) {
    console.log(`${s.name.padEnd(22)}${mib(s.rss)} ${mib(s.used)}  `
      + `${mib(s.total)}${mib(s.external)}${mib(s.arrayBuffers)}`);
  }

  // Node gives the peak in kilobytes.
  console.log(`peak rss ${mib(resourceUsage().maxRSS * 1024).trim()}`);
}

main();
