/**
 * Checks that a value written as it is made comes out byte for byte as it
 * does made whole, two ways. First, every command of the conformance suite
 * that the in-process run recognizes, run with `--incremental-writes=off` and
 * with `--incremental-writes=on` put ahead of its own arguments (except those
 * that use `argv`, which shows the arguments themselves): the two
 * agree on the status and on stderr, and on stdout when the command succeeds;
 * when it fails, what `off` wrote is the start of what `on` wrote. Second,
 * seeded random
 * values, written in every write format by each stringifier's `write()`,
 * through `TextPassSink` against `stringify()` and through `AnsiPassSink`
 * against `AnsiRenderer.render()` of `spans()`, at widths from 50 through 200,
 * at each color depth, in the default palettes and in one with a right margin
 * and a border.
 */

import { DebugStringifier } from '@this/codec-debug';
import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import { Fvj1Stringifier } from '@this/codec-fvj1';
import { JsonStringifier } from '@this/codec-json';
import { FabricSymbol } from '@this/data-model';
import { Flan } from '@this/flan';
import { SystemFlan } from '@this/flan-system';
import { Fvi } from '@this/fvi';
import { TextPassSink } from '@this/output';
import {
  AnsiPassSink, AnsiRenderer, Color, DefaultPalette, DepthColor, Palette, Style
} from '@this/std-tty';
import { Utf8 } from '@this/util';
import { CaseFile } from 'flan-tester/conformance/CaseFile.js';
import { CommandLine } from 'flan-tester/conformance/CommandLine.js';
import { InProcessRun } from 'flan-tester/conformance/InProcessRun.js';
import { ValuesDecoder } from 'flan-tester/conformance/ValuesDecoder.js';
import { CONFORMANCE_FILES } from 'flan-tester/conformance/generated/files.js';

const files = CaseFile.parseAll(
  CONFORMANCE_FILES, ValuesDecoder.forLibrary({ Fval1Parser, Utf8 }));

const { runCommand } = InProcessRun.forLibrary({ Fvi, Utf8 });

/**
 * Makes a deterministic pseudo-random number generator: Tommy Ettinger's
 * `mulberry32` (CC0), with bryc's JavaScript arithmetic (public domain, or
 * MIT), as in the benchmark documents (see `src/tester/README.md`).
 *
 * @param {number} seed The seed.
 * @returns {() => number} A function returning floats in `[0, 1)`.
 */
function randomFrom(seed) {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * @type {ReadonlyArray<string>} Pieces of string content, as FVAL1 writes
 * them in a literal: plain text, wide and combining characters, emoji
 * sequences, and escapes.
 */
const STRING_PIECES = Object.freeze([
  'a', 'hello', ' ', 'world, ', '字漢', 'é', '\u{1F468}‍\u{1F469}',
  '\u{1F1EF}\u{1F1F5}', '\\n', '\\t', '\\"', '\\\\', '\\u{1}', '\u{10400}',
  'longer words of plain prose, '
]);

/** @type {ReadonlyArray<string>} Record keys, unquoted and quoted. */
const KEYS = Object.freeze([
  'a', 'b', 'name', 'value', 'x1', 'Tag@1', '"two words"', '"字"', '12'
]);

/**
 * Maker of random FVAL1 text, each method taking what it makes from the
 * generator in turn.
 */
class TextMaker {
  /** @type {() => number} The generator. */
  #random;

  /** @type {boolean} Whether to make only what JSON has a form for. */
  #jsonOnly;

  /**
   * Constructs an instance.
   *
   * @param {() => number} random The generator.
   * @param {boolean} jsonOnly Whether to make only what JSON has a form for.
   */
  constructor(random, jsonOnly) {
    this.#random   = random;
    this.#jsonOnly = jsonOnly;
  }

  /**
   * Makes the text of a value.
   *
   * @param {number} depth How many more levels of nesting may open.
   * @returns {string} The text.
   */
  value(depth) {
    const r = this.#random();

    if ((depth > 0) && (r < 0.3)) {
      const items = [];

      for (let n = this.#int(6); n > 0; n--) {
        items.push((!this.#jsonOnly && (this.#random() < 0.1))
          ? `hole * ${1 + this.#int(3)}`
          : this.value(depth - 1));
      }

      return `[${items.join(', ')}]`;
    } else if ((depth > 0) && (r < 0.5)) {
      const members = new Map();

      for (let n = this.#int(5); n > 0; n--) {
        members.set(this.#pick(KEYS), this.value(depth - 1));
      }

      return `{ ${[...members].map(([k, v]) => `${k}: ${v}`).join(', ')} }`;
    } else if (!this.#jsonOnly && (depth > 0) && (r < 0.55)) {
      return `#Thing@1(${this.value(depth - 1)})`;
    }

    return this.#atom();
  }

  /**
   * Makes the text of a value with no structure of its own.
   *
   * @returns {string} The text.
   */
  #atom() {
    const choices = this.#jsonOnly ? 4 : 9;

    switch (this.#int(choices)) {
      case 0: {
        return this.#string();
      }

      case 1: {
        return this.#pick(['1.5', '-0.25', '-0.0', '0.0', '1234.5678']);
      }

      case 2: {
        return this.#pick(['true', 'false']);
      }

      case 3: {
        return 'null';
      }

      case 4: {
        return this.#pick(['0', '42', '-7', '123456789012345678901234567890']);
      }

      case 5: {
        return this.#pick(['@sym', '@Tag@1', '@"odd sym"', 'undefined']);
      }

      case 6: {
        return `#0x[${'0123456789abcdef'.repeat(this.#int(20)).slice(0, 2 * this.#int(150))}]`;
      }

      case 7: {
        return `#base64[fid1: ${'AAEC'.repeat(1 + this.#int(30))}]`;
      }

      default: {
        return this.#string();
      }
    }
  }

  /**
   * Makes a random integer.
   *
   * @param {number} limit One past the largest.
   * @returns {number} An integer from `0` through `limit - 1`.
   */
  #int(limit) {
    return Math.floor(this.#random() * limit);
  }

  /**
   * Picks one of some choices.
   *
   * @param {ReadonlyArray<string>} choices The choices.
   * @returns {string} One of them.
   */
  #pick(choices) {
    return choices[this.#int(choices.length)];
  }

  /**
   * Makes the text of a string, now and then a long one.
   *
   * @returns {string} The text.
   */
  #string() {
    const pieces = [];
    const count  = (this.#random() < 0.2) ? 40 + this.#int(80) : this.#int(5);

    for (let i = 0; i < count; i++) {
      pieces.push(this.#pick(STRING_PIECES));
    }

    return `"${pieces.join('')}"`;
  }
}

/**
 * @type {ReadonlyArray<{ name: string, json: boolean, write: Function,
 * stringify: Function, spans: Function }>} The write formats, each with the
 * stringifier's three entries for it.
 */
const FORMATS = Object.freeze([
  ...Fval1Stringifier.FORMATS.map((format) => ({
    name:      `fval1 ${format}`,
    json:      false,
    write:     (value, out) => Fval1Stringifier.write(value, format, out),
    stringify: (value) => Fval1Stringifier.stringify(value, format),
    spans:     (value) => Fval1Stringifier.spans(value, format)
  })),
  {
    name:      'fvj1',
    json:      false,
    write:     (value, out) => Fvj1Stringifier.write(value, out),
    stringify: (value) => Fvj1Stringifier.stringify(value),
    spans:     (value) => Fvj1Stringifier.spans(value)
  },
  ...JsonStringifier.FORMS.map((form) => ({
    name:      `json ${form}`,
    json:      true,
    write:     (value, out) => JsonStringifier.write(value, form, out),
    stringify: (value) => JsonStringifier.stringify(value, form),
    spans:     (value) => JsonStringifier.spans(value, form)
  })),
  ...DebugStringifier.FORMATS.map((format) => ({
    name:      `debug ${format}`,
    json:      false,
    write:     (value, out) => DebugStringifier.write(value, format, out),
    stringify: (value) => DebugStringifier.stringify(value, format),
    spans:     (value) => DebugStringifier.spans(value, format)
  }))
]);

/**
 * Gets a default palette, resolved for a depth by `core:tty`'s
 * `resolvePalette()` (written in Flan), as `fvi` resolves it.
 *
 * @param {string} mode The color mode.
 * @param {string} depth The depth.
 * @returns {Palette} The palette.
 */
const defaultPaletteFor = (mode, depth) => Palette.fromValue(
  /** @type {*} */ (SystemFlan.coreSource('tty').getElseNull('resolvePalette'))
    .call([DefaultPalette.recordForMode(mode), new FabricSymbol(depth)]));

/**
 * @type {ReadonlyArray<(depth: string) => Palette>} The palettes the values
 * render in, each as a function of the depth its colors are resolved for.
 */
const PALETTES = Object.freeze([
  (depth) => defaultPaletteFor('light', depth),
  (depth) => defaultPaletteFor('dark', depth),
  (depth) => defaultPaletteFor('dark', depth).withOverrides(new Palette([
    ['rightMargin', new Style({ background: Color.WHITE })],
    ['border',      new Style({ background: Color.BLUE })]
  ]))
]);

beforeAll(async () => {
  await Flan.init();
});

describe('the conformance suite, written whole and as it is made', () => {
  let compared  = 0;
  let succeeded = 0;

  for (const file of files) {
    for (const command of file.commands) {
      const recognized = CommandLine.recognize(command.text);

      // `flan` has no `--incremental-writes`, and nothing it writes is a
      // result. A command which uses `argv` (from the command-line prelude,
      // or imported) shows the arguments themselves.
      if ((recognized === null) || (recognized.tool !== 'fvi')
          || /\bargv\b/.test(command.text)) {
        continue;
      }

      test(`${file.path}:${command.line}: ${command.text}`, () => {
        const off = runCommand(file, recognized, ['--incremental-writes=off']);
        const on  = runCommand(file, recognized, ['--incremental-writes=on']);

        expect(on.status).toBe(off.status);
        expect(on.stderr).toBe(off.stderr);

        if (off.status === 0) {
          expect(on.stdout).toBe(off.stdout);
          succeeded++;
        } else if (!recognized.quoted) {
          expect(on.stdout.startsWith(off.stdout)).toBe(true);
        }

        compared++;
      });
    }
  }

  test('compares most of the suite', () => {
    expect(compared).toBeGreaterThan(1000);
    expect(succeeded).toBeGreaterThan(compared / 2);
  });
});

describe('random values, written whole and as they are made', () => {
  const SEEDS = 200;
  let   compared = 0;

  test.each(Array.from({ length: SEEDS }, (_unused, i) => i + 1))('seed %d', (seed) => {
    const random   = randomFrom(seed);
    const width    = 50 + Math.floor(random() * 151);
    const palette  = PALETTES[seed % PALETTES.length];
    const batch    = 4 + Math.floor(random() * 300);
    const values   = [false, true].map((jsonOnly) =>
      Fval1Parser.parseOne(new TextMaker(random, jsonOnly).value(5)));

    for (const format of FORMATS) {
      const value  = values[format.json ? 1 : 0];
      const plain  = [];
      const out    = new TextPassSink((text) => plain.push(text),
        { batchLength: batch });

      format.write(value, out);
      out.end();
      expect(plain.join('')).toBe(format.stringify(value));
      compared++;

      for (const depth of DepthColor.DEPTHS) {
        const renderer = new AnsiRenderer(palette(depth), { width });
        const styled   = [];
        const sink     = new AnsiPassSink(renderer, (text) => styled.push(text),
          { batchLength: batch });

        format.write(value, sink);
        sink.end();
        expect(styled.join('')).toBe(renderer.render(format.spans(value)));
        compared++;
      }
    }
  });

  test('compares every seed in every format, plain and at each depth', () => {
    expect(compared)
      .toBe(SEEDS * FORMATS.length * (1 + DepthColor.DEPTHS.length));
  });
});
