/**
 * Checks that each format's writer and reader agree on how deep a value may
 * nest: for values built through the API in many shapes, at depths around
 * `FormatLimits.MAX_DEPTH`, the writer writes a value exactly when the reader
 * reads text of that value, and what it writes reads back as the value.
 */

import {
  FabricArray, FabricBytes, FabricFloat, FabricInstance, FabricKeyPair,
  FabricRecord, FabricSymbol, FabrivalRuntimeError, FabrivalSyntaxError,
  FormatLimits, Fval1Parser, Fval1Stringifier, Fvj1Parser, Fvj1Stringifier,
  JsonParser, JsonStringifier
} from '@this/fabrival';

const MAX = FormatLimits.MAX_DEPTH;

/**
 * @type {object} For each shape of level, how to make it around a value, and
 * how each format writes it as text (an opener and a closer), or `null` if
 * the format has no such level.
 */
const LEVELS = {
  array: {
    make:  (v) => new FabricArray([v]),
    fval1: ['[', ']'],
    fvj1:  ['[', ']'],
    json:  ['[', ']']
  },
  record: {
    make:  (v) => new FabricRecord([['a', v]]),
    fval1: ['{a:', '}'],
    fvj1:  ['{"a":', '}'],
    json:  ['{"a":', '}']
  },
  slashRecord: {
    make:  (v) => new FabricRecord([['/a', v]]),
    fval1: ['{"/a":', '}'],
    fvj1:  ['{"/object":{"/a":', '}}'],
    json:  ['{"/a":', '}']
  },
  holeArray: {
    make:  (v) => {
      const elements = [];
      elements[1] = v;
      return new FabricArray(elements);
    },
    fval1: ['[void,', ']'],
    fvj1:  ['[{"/hole":1},', ']'],
    json:  null
  },
  instance: {
    make:  (v) => new FabricInstance(new FabricSymbol('T@1'), v),
    fval1: ['#T@1(', ')'],
    fvj1:  ['{"/T@1":', '}'],
    json:  null
  }
};

/**
 * @type {object} The values at the bottom, and how each format writes them.
 */
const LEAVES = {
  float: {
    make:  () => new FabricFloat(1),
    fval1: '1.0',
    fvj1:  '1',
    json:  '1'
  },
  keyPair: {
    make:  () => new FabricKeyPair('A',
      new FabricBytes(new Uint8Array([1])),
      new FabricBytes(new Uint8Array([2]))),
    fval1: '##keyPair{algorithm:"A",privateKey:[:0x 02:],publicKey:[:0x 01:]}',
    fvj1:  '{"/KeyPair@1":{"algorithm":"A","privateKey":"Ag","publicKey":"AQ"}}',
    json:  null
  }
};

/** @type {object} Each format's reader and writer. */
const FORMATS = {
  fval1: {
    read:  (text) => Fval1Parser.parseOne(text),
    write: (value) =>
      Fval1Stringifier.stringify(value, Fval1Stringifier.COMPACT)
  },
  fvj1: {
    read:  (text) => Fvj1Parser.parseOne(`fvj1:${text}`),
    write: (value) => Fvj1Stringifier.stringify(value)
  },
  json: {
    read:  (text) => JsonParser.parseOne(text),
    write: (value) => JsonStringifier.stringify(value, JsonStringifier.COMPACT)
  }
};

/**
 * Makes a sequence of level shapes, pseudo-randomly from a seed, of those a
 * format has.
 *
 * @param {number} seed The seed.
 * @param {number} depth How many levels.
 * @param {string} format The format.
 * @returns {Array<string>} The shapes, outermost first.
 */
function shapesOf(seed, depth, format) {
  const names = Object.keys(LEVELS).filter((n) => LEVELS[n][format] !== null);
  const result = [];
  let   state  = seed;

  for (let i = 0; i < depth; i++) {
    state = ((state * 1103515245) + 12345) % 2147483648;
    result.push(names[state % names.length]);
  }

  return result;
}

/**
 * Makes a value of the given levels around a leaf.
 *
 * @param {Array<string>} shapes The level shapes, outermost first.
 * @param {string} leaf The leaf's name.
 * @returns {*} The value.
 */
function valueOf(shapes, leaf) {
  let value = LEAVES[leaf].make();

  for (let i = shapes.length - 1; i >= 0; i--) {
    value = LEVELS[shapes[i]].make(value);
  }

  return value;
}

/**
 * Makes a format's text of the given levels around a leaf.
 *
 * @param {Array<string>} shapes The level shapes, outermost first.
 * @param {string} leaf The leaf's name.
 * @param {string} format The format.
 * @returns {string} The text.
 */
function textOf(shapes, leaf, format) {
  const opens  = shapes.map((s) => LEVELS[s][format][0]).join('');
  const closes = shapes.map((s) => LEVELS[s][format][1]).reverse().join('');

  return opens + LEAVES[leaf][format] + closes;
}

/**
 * Gets what a function throws, or `null` if it returns.
 *
 * @param {() => *} fn The function.
 * @returns {*} What it throws.
 */
function thrownBy(fn) {
  try {
    fn();
  } catch (e) {
    return e;
  }

  return null;
}

describe.each(Object.keys(FORMATS))('%s', (format) => {
  const { read, write } = FORMATS[format];
  const leaves = Object.keys(LEAVES).filter((l) => LEAVES[l][format] !== null);
  const cases  = [];

  for (const depth of [MAX - 2, MAX - 1, MAX, MAX + 1, MAX + 2]) {
    for (let seed = 1; seed <= 8; seed++) {
      for (const leaf of leaves) {
        cases.push({ depth, seed, leaf });
      }
    }
  }

  test.each(cases)('depth $depth, shapes from seed $seed, $leaf at the bottom: the writer writes it exactly when the reader reads it', ({ depth, seed, leaf }) => {
    const shapes  = shapesOf(seed, depth, format);
    const value   = valueOf(shapes, leaf);
    const text    = textOf(shapes, leaf, format);
    const written = thrownBy(() => write(value));
    const readErr = thrownBy(() => read(text));

    if (depth <= MAX) {
      expect(written).toBeNull();
      expect(readErr).toBeNull();
      expect(read(text).equals(value)).toBe(true);

      const writtenText = write(value);
      const readBack    = (format === 'fvj1')
        ? Fvj1Parser.parseOne(writtenText)
        : read(writtenText);

      expect(readBack.equals(value)).toBe(true);
    } else {
      expect(written).toBeInstanceOf(FabrivalRuntimeError);
      expect(written.message)
        .toBe(`Cannot write the value: nesting too deep: more than ${MAX} levels.`);
      expect(readErr).toBeInstanceOf(FabrivalSyntaxError);
      expect(readErr.message)
        .toMatch(new RegExp(`Nesting too deep: more than ${MAX} levels\\.$`));
    }
  });
});
