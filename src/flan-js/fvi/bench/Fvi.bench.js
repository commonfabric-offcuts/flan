/**
 * Benchmark cases for `fvi`'s per-value loop, run in-process: `Fvi.run()`
 * reading a document's text as stdin (FVAL1, in the chunks of bytes it reads
 * in, a stream document one value per line), evaluating the default expression
 * list (`it`) against each value, and writing each result, through an I/O
 * environment which encodes what is written to UTF-8 as the CLI does but makes
 * no system calls. So the cases time everything `fvi` does per value except the
 * reads and writes themselves; a stream document is the series case, many small
 * values each written on its own. The `fvi-fval1-` cases make each result's
 * text whole and then write it, as `fvi` does by default when the output is
 * not a terminal; the `fvi-incremental-` cases write it as it is made
 * (`--incremental-writes=on`), and are named apart so that `--warm=fval1-` does
 * not run them (which would make the writers' calls of their sink see two
 * kinds of sink); and the `fvi-styled-compact` case writes each result
 * styled, in color (`--tty={ color: @rgb }`), as `fvi` writes to a
 * terminal. We write the input with every string that is an
 * identifier as a symbol instead, so that symbols are read too (the documents,
 * plain JS data, have none). `scripts/dev-bench` times them over its documents;
 * see `src/tester/bench/`. The CLI bench (`src/tester/bench/run-cli.js`) makes
 * its inputs with this module's {@link withSymbols} and {@link inputOf}, so
 * that the two benches read the same text.
 */

/* global TextEncoder */

import { Fval1Stringifier } from '@this/codec-fval1';
import {
  FabricArray, FabricRecord, FabricString, FabricSymbol
} from '@this/data-model';
import { Flan } from '@this/flan';
import { Fvi } from '@this/fvi';
import { IdentifierUtil } from '@this/text-syntax';
import { Utf8 } from '@this/util';

// `fvi` registers the hash algorithms at startup, and so does this module,
// which plays its part. (Registering is synchronous; the promise is only for
// a fallback hasher, which nothing here uses.)
Flan.init();

/** @type {TextEncoder} The encoder for {@link encodeAll}. */
const ENCODER = new TextEncoder();

/**
 * @type {Uint8Array} Where {@link encodeAll} encodes, reused, as the CLI's
 * `write()` reuses its buffer.
 */
const ENCODE_BUFFER = new Uint8Array(Fvi.OUTPUT_BUFFER_SIZE * 3);

/**
 * Encodes text to UTF-8 a buffer-full at a time, as the CLI does to write it.
 *
 * @param {string} text The text.
 * @returns {number} How many bytes it encodes to.
 */
function encodeAll(text) {
  let total = 0;

  for (let rest = text; rest !== '';) {
    const { read, written } = ENCODER.encodeInto(rest, ENCODE_BUFFER);

    total += written;
    rest   = rest.slice(read);
  }

  return total;
}

/**
 * Runs `fvi` in-process over bytes as its stdin.
 *
 * @param {Array<string>} args The arguments.
 * @param {Uint8Array} bytes The input.
 * @returns {number} How many bytes of output it wrote.
 */
function runOver(args, bytes) {
  let at     = 0;
  let output = 0;

  const status = Fvi.run(args, {
    argv:            ['fvi', ...args],
    isTTY:           false,
    columns:         null,
    env:             {},
    write:           (fd, text) => {
      if (fd !== 1) {
        throw new Error(`Unexpected output to ${fd}: ${text}`);
      }
      output += encodeAll(text);
    },
    kindOf:     () => null,
    openOutput: () => {
      throw new Error('Unexpected output to a file.');
    },
    openSource: () => ({
      read: (buffer) => {
        const count = Math.min(buffer.length, bytes.length - at);

        buffer.set(bytes.subarray(at, at + count));
        at += count;
        return count;
      },
      close: () => null
    })
  });

  if (status !== 0) {
    throw new Error(`Unexpected exit status: ${status}`);
  }

  return output;
}

/**
 * Makes a copy of a value with every string that is an identifier made a
 * symbol, at every depth.
 *
 * @param {*} value The value.
 * @returns {*} The copy.
 */
export function withSymbols(value) {
  if (value instanceof FabricString) {
    return IdentifierUtil.isIdentifier(value.value)
      ? new FabricSymbol(value.value)
      : value;
  } else if (value instanceof FabricArray) {
    const builder = new FabricArray.Builder();
    const items   = value.items();

    while (items.next()) {
      if (items.holeCount === 0) {
        builder.addElement(withSymbols(items.element));
      } else {
        builder.addHoles(items.holeCount);
      }
    }

    return builder.build();
  } else if (value instanceof FabricRecord) {
    return new FabricRecord([...value.entries()].map(
      ([k, v]) => [k, withSymbols(v)]));
  }

  return value;
}

/**
 * Writes a value as compact FVAL1, with symbols per {@link withSymbols}, as
 * the input to read.
 *
 * @param {*} value The value.
 * @returns {string} The text.
 */
export function inputOf(value) {
  return Fval1Stringifier.stringify(
    withSymbols(value), Fval1Stringifier.COMPACT);
}

/**
 * @type {ReadonlyArray<{ name: string, kind: string,
 *   write: (value: *) => string, prepare: (text: string) => Uint8Array,
 *   read: (bytes: Uint8Array) => number }>} The cases: each a name, the
 *   writing function that makes the input text, the conversion of that text
 *   to bytes, and the run over them.
 */
export const CASES = Object.freeze([
  {
    name:    'fvi-fval1-compact',
    kind:    'read',
    write:   inputOf,
    prepare: (text) => Utf8.encode(text),
    read:    (bytes) => runOver(['--write-format=compact'], bytes)
  },
  {
    name:    'fvi-fval1-indented',
    kind:    'read',
    write:   inputOf,
    prepare: (text) => Utf8.encode(text),
    read:    (bytes) => runOver([], bytes)
  },
  {
    name:    'fvi-incremental-compact',
    kind:    'read',
    write:   inputOf,
    prepare: (text) => Utf8.encode(text),
    read:    (bytes) =>
      runOver(['--write-format=compact', '--incremental-writes=on'], bytes)
  },
  {
    name:    'fvi-incremental-indented',
    kind:    'read',
    write:   inputOf,
    prepare: (text) => Utf8.encode(text),
    read:    (bytes) => runOver(['--incremental-writes=on'], bytes)
  },
  {
    name:    'fvi-styled-compact',
    kind:    'read',
    write:   inputOf,
    prepare: (text) => Utf8.encode(text),
    read:    (bytes) =>
      runOver(['--write-format=compact', '--tty={ color: @rgb }'], bytes)
  }
].map((c) => Object.freeze(c)));
