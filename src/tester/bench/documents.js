/**
 * The documents the writing benchmarks (`run.js`) time, as plain JS data:
 * objects, arrays, numbers (all of them floats), strings, booleans, `null`,
 * and, for the types JSON has no form for, `Uint8Array`s (`blob`s),
 * `bigint`s (`int`s), and instances of {@link HashData} (hashes). They are
 * generated from a fixed seed, so every run (and any other implementation's
 * run over the same module) writes the same text. This module is
 * runtime-neutral and imports only `HashData.js` beside it, so that a
 * benchmark of another implementation (such as the `labs` FVJ1 encoder, under
 * Deno) can import it directly and time the same documents. It also exports
 * what the runners share over the documents: {@link countOf}, which counts a
 * document's values, and {@link valueFrom}, which makes a document into
 * library values, given the library; and what makes them, for the diff
 * tool's generators (`../diff/`) to make documents of the same shapes from
 * other seeds and in other sizes: {@link randomFrom}, the seeded generator,
 * and {@link DocumentMaker}.
 */

import { HashData } from './HashData.js';

/**
 * Makes a deterministic pseudo-random number generator: Tommy Ettinger's
 * `mulberry32`, a 32-bit generator dedicated to the public domain (CC0),
 * transcribed here from its C original, with `Math.imul()` and the division
 * by 2^32 based on bryc's JavaScript form of it in `jshash/PRNGs.md` (public
 * domain, or MIT; see this tooling's `README.md`).
 *
 * @param {number} seed The seed.
 * @returns {() => number} A function returning floats in `[0, 1)`.
 */
export function randomFrom(seed) {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** @type {ReadonlyArray<string>} Words, for names and prose. */
const WORDS = Object.freeze([
  'alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel',
  'india', 'juliett', 'kilo', 'lima', 'mike', 'november', 'oscar', 'papa',
  'quebec', 'romeo', 'sierra', 'tango', 'uniform', 'victor', 'whiskey',
  'xray', 'yankee', 'zulu', 'café', 'naïve', 'Zürich', 'smörgåsbord'
]);

/**
 * Maker of documents from one generator's sequence, each method taking what it
 * makes from the generator in turn.
 */
export class DocumentMaker {
  /** @type {() => number} The generator. */
  #random;

  /**
   * Constructs an instance.
   *
   * @param {number} seed The generator's seed.
   */
  constructor(seed) {
    this.#random = randomFrom(seed);
  }

  /**
   * Makes a document rich in the types JSON has no form for: an array of
   * records as content-addressed, signed data has them (entries of a log or
   * a ledger), each with hashes, keys and a signature as `blob`s, and integers
   * past the range of a float. Its sizes are those such data tends to have:
   * mostly small (32-byte digests and keys, a 64-byte signature, a nonce of
   * tens of bytes, integers of 64 to 512 bits), and, in one record of a
   * hundred, an attachment of a few kilobytes, which writes in indented form
   * as many lines.
   *
   * @param {number} count How many records.
   * @returns {Array<object>} The document.
   */
  binaryRecordsOf(count) {
    const random = this.#random;
    const result = [];

    for (let i = 0; i < count; i++) {
      const record = {
        id:        (1n << 40n) + BigInt(i),
        digest:    this.hashOf('sha256'),
        parents:   [this.hashOf('fid1')],
        key:       this.bytesOf(32),
        signature: this.bytesOf(64),
        nonce:     this.bytesOf(12 + Math.floor(random() * 24)),
        amount:    this.integerOf((random() < 0.5) ? 64 : 128, true),
        balance:   this.integerOf(256, false),
        name:      WORDS[Math.floor(random() * WORDS.length)]
      };

      if (random() < 0.5) {
        record.parents.push(this.hashOf('fid1'));
      }

      if (random() < 0.1) {
        record.proof = this.integerOf(512, false);
      }

      if ((i % 100) === 50) {
        record.attachment =
          this.bytesOf(1024 * (1 + Math.floor(random() * 4)));
      }

      result.push(record);
    }

    return result;
  }

  /**
   * Makes random bytes.
   *
   * @param {number} length How many.
   * @returns {Uint8Array} The bytes.
   */
  bytesOf(length) {
    const random = this.#random;
    const result = new Uint8Array(length);

    for (let i = 0; i < length; i++) {
      result[i] = Math.floor(random() * 256);
    }

    return result;
  }

  /**
   * Makes a float as data tends to have them: a whole number half the time,
   * otherwise one with a few decimal places, across a range of magnitudes.
   *
   * @returns {number} The float.
   */
  floatOf() {
    const random    = this.#random;
    const magnitude = 10 ** Math.floor(random() * 7);
    const value     = (random() - 0.5) * magnitude;

    return (random() < 0.5)
      ? Math.round(value)
      : Math.round(value * 1000) / 1000;
  }

  /**
   * Makes a random hash.
   *
   * @param {string} tag The tag.
   * @returns {HashData} The hash.
   */
  hashOf(tag) {
    return new HashData(tag, this.bytesOf(32));
  }

  /**
   * Makes a random integer of about the given size, non-negative or of either
   * sign.
   *
   * @param {number} bits The size, in bits.
   * @param {boolean} signed Whether it may be negative.
   * @returns {bigint} The integer.
   */
  integerOf(bits, signed) {
    const random = this.#random;
    let   result = 0n;

    for (let i = 0; i < bits; i += 16) {
      result = (result << 16n) | BigInt(Math.floor(random() * 0x10000));
    }

    return (signed && (random() < 0.5)) ? -result : result;
  }

  /**
   * Makes a run of prose: words separated by spaces, with an occasional
   * newline, tab, or quoted word, so that a writer's escaping is exercised at a
   * realistic density.
   *
   * @param {number} length The approximate length, in characters.
   * @returns {string} The prose.
   */
  proseOf(length) {
    const random = this.#random;
    const parts  = [];
    let   size   = 0;

    while (size < length) {
      const word = WORDS[Math.floor(random() * WORDS.length)];
      const roll = random();
      let   text = `${word} `;

      if (roll < 0.02) {
        text = `"${word}"`;
      } else if (roll < 0.04) {
        text = `${word}\n`;
      } else if (roll < 0.05) {
        text = `${word}\t`;
      }

      parts.push(text);
      size += text.length;
    }

    return parts.join('');
  }

  /**
   * Makes a record-heavy document: an array of records, each with a dozen
   * properties of mixed types, including a nested record and an array.
   *
   * @param {number} count How many records.
   * @returns {Array<object>} The document.
   */
  recordsOf(count) {
    const random = this.#random;
    const result = [];

    for (let i = 0; i < count; i++) {
      const word = () => WORDS[Math.floor(random() * WORDS.length)];

      // One key that is not an identifier, which some formats quote.
      result.push({
        'id':        i,
        'name':      `${word()} ${word()}`,
        'active':    random() < 0.5,
        'score':     this.floatOf(),
        'ratio':     Math.round(random() * 1e6) / 1e6,
        'parent':    (random() < 0.3) ? null : Math.floor(random() * count),
        'kebab-key': word(),
        'tags':      [word(), word(), word()],
        'location':  {
          lat:  Math.round((random() * 180 - 90) * 1e5) / 1e5,
          long: Math.round((random() * 360 - 180) * 1e5) / 1e5,
          city: word()
        },
        'note':      this.proseOf(40)
      });
    }

    return result;
  }

  /**
   * Makes the stream of small values: what a program writing one value per
   * result (or per line) produces, cycling through a small record, a string, a
   * float, and a short array.
   *
   * @param {number} count How many values.
   * @returns {Array<*>} The values, each written on its own.
   */
  smallValuesOf(count) {
    const random = this.#random;
    const result = [];

    for (let i = 0; i < count; i++) {
      switch (i % 4) {
        case 0: {
          const name = WORDS[i % WORDS.length];
          result.push({ id: i, ok: random() < 0.5, name });
          break;
        }

        case 1: {
          result.push(this.proseOf(16).trimEnd());
          break;
        }

        case 2: {
          result.push(this.floatOf());
          break;
        }

        default: {
          result.push([this.floatOf(), this.floatOf(), this.floatOf()]);
          break;
        }
      }
    }

    return result;
  }

  /**
   * Makes a record-heavy document like {@link #recordsOf}'s, with the same
   * shape and kinds of values, whose keys are tags rather than identifiers:
   * versioned (`Tag@1`) and hierarchical (`com.example.Thing@2`), each of which
   * a writer may leave unquoted and a reader takes unquoted, along with the one
   * key that is not a tag.
   *
   * @param {number} count How many records.
   * @returns {Array<object>} The document.
   */
  tagRecordsOf(count) {
    const random = this.#random;
    const result = [];

    for (let i = 0; i < count; i++) {
      const word = () => WORDS[Math.floor(random() * WORDS.length)];

      result.push({
        'Id@1':                i,
        'com.example.Name@2':  `${word()} ${word()}`,
        'Active@1':            random() < 0.5,
        'com.example.Score@1': this.floatOf(),
        'Ratio@2':             Math.round(random() * 1e6) / 1e6,
        'org.sample.Parent@1': (random() < 0.3)
          ? null
          : Math.floor(random() * count),
        'kebab-key':           word(),
        'app.Tags@3':          [word(), word(), word()],
        'geo.Location@1':      {
          'Lat@1':  Math.round((random() * 180 - 90) * 1e5) / 1e5,
          'Long@1': Math.round((random() * 360 - 180) * 1e5) / 1e5,
          'City@1': word()
        },
        'Note@1':              this.proseOf(40)
      });
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}

/**
 * Makes the benchmark's documents. Each has a name (for the report), whether
 * it is a stream (an array whose elements are each written on their own)
 * rather than one document, whether JSON can carry it (whether it has only
 * floats, strings, booleans, `null`, arrays, and records), and the value.
 * All of them come from one generator's sequence, in a fixed order, and a
 * document added to the set is made after the rest, so that adding one
 * leaves the others as they were.
 *
 * @returns {Array<{ name: string, stream: boolean, json: boolean,
 *   value: * }>} The documents.
 */
export function documents() {
  const maker  = new DocumentMaker(0x5eed);
  const floats = [];

  for (let i = 0; i < 100_000; i++) {
    floats.push(maker.floatOf());
  }

  const strings = [];

  for (let i = 0; i < 100; i++) {
    strings.push(maker.proseOf(10_000));
  }

  // In the fixed order: see above.
  const records    = maker.recordsOf(5_000);
  const stream     = maker.smallValuesOf(20_000);
  const tagRecords = maker.tagRecordsOf(5_000);
  const binary     = maker.binaryRecordsOf(2_000);

  return [
    { name: 'records', stream: false, json: true, value: records },
    { name: 'numbers', stream: false, json: true, value: floats },
    { name: 'strings', stream: false, json: true, value: strings },
    { name: 'stream', stream: true, json: true, value: stream },
    { name: 'tag-records', stream: false, json: true, value: tagRecords },
    { name: 'binary', stream: false, json: false, value: binary }
  ];
}

/**
 * Converts plain JS data to library values: numbers become floats,
 * `bigint`s `int`s, `Uint8Array`s `blob`s, and {@link HashData}s hashes.
 *
 * @param {object} library The `@this/data-model` exports.
 * @param {*} data The data.
 * @returns {*} The value.
 */
export function valueFrom(library, data) {
  const {
    FabricArray, FabricBlob, FabricBoolean, FabricFloat, FabricHash,
    FabricInt, FabricNull, FabricRecord, FabricString, FabricSymbol
  } = library;

  if (data === null) {
    return FabricNull.INSTANCE;
  }

  switch (typeof data) {
    case 'bigint': {
      return new FabricInt(data);
    }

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

  if (data instanceof Uint8Array) {
    return new FabricBlob(data);
  } else if (data instanceof HashData) {
    return new FabricHash(
      new FabricSymbol(data.tag), new FabricBlob(data.bytes));
  } else if (Array.isArray(data)) {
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
export function countOf(data) {
  if ((data === null) || (typeof data !== 'object')
      || (data instanceof Uint8Array) || (data instanceof HashData)) {
    return 1;
  }

  let count = 1;

  for (const d of Object.values(data)) {
    count += countOf(d);
  }

  return count;
}
