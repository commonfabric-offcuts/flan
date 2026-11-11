/**
 * The documents the writing benchmarks (`run.js`) time, as plain JS data:
 * objects, arrays, numbers (all of them floats), strings, booleans, `null`,
 * and, for the types JSON has no form for, `Uint8Array`s (`bytes`),
 * `bigint`s (integers), and instances of {@link HashData} (hashes). They are
 * generated from a fixed seed, so every run (and any other implementation's
 * run over the same module) writes the same text. This module is
 * runtime-neutral and imports nothing, so that a benchmark of another
 * implementation (such as the `labs` FVJ1 encoder, under Deno) can import it
 * directly and time the same documents. It also exports what the runners
 * share over the documents: {@link countOf}, which counts a document's
 * values, and {@link valueFrom}, which makes a document into library values,
 * given the library.
 */

/**
 * A hash, as document data: its algorithm's tag and its bytes. (Plain JS has
 * no type for it, as it has `Uint8Array` for `bytes` and `bigint` for
 * integers.)
 */
export class HashData {
  /** @type {string} The tag. */
  #tag;

  /** @type {Uint8Array} The bytes. */
  #bytes;

  /**
   * Constructs an instance.
   *
   * @param {string} tag The tag.
   * @param {Uint8Array} bytes The bytes, at least one.
   */
  constructor(tag, bytes) {
    this.#tag   = tag;
    this.#bytes = bytes;
    Object.freeze(this);
  }

  /** @returns {Uint8Array} The bytes. */
  get bytes() {
    return this.#bytes;
  }

  /** @returns {string} The tag. */
  get tag() {
    return this.#tag;
  }

  static {
    Object.freeze(this);
  }
}

/**
 * Makes a deterministic pseudo-random number generator: Tommy Ettinger's
 * `mulberry32`, a public-domain 32-bit generator, transcribed here.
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

/** @type {ReadonlyArray<string>} Words, for names and prose. */
const WORDS = Object.freeze([
  'alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel',
  'india', 'juliett', 'kilo', 'lima', 'mike', 'november', 'oscar', 'papa',
  'quebec', 'romeo', 'sierra', 'tango', 'uniform', 'victor', 'whiskey',
  'xray', 'yankee', 'zulu', 'café', 'naïve', 'Zürich', 'smörgåsbord'
]);

/**
 * Makes a run of prose: words separated by spaces, with an occasional
 * newline, tab, or quoted word, so that a writer's escaping is exercised at a
 * realistic density.
 *
 * @param {() => number} random The generator.
 * @param {number} length The approximate length, in characters.
 * @returns {string} The prose.
 */
function proseOf(random, length) {
  const parts = [];
  let   size  = 0;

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
 * Makes a float as data tends to have them: a whole number half the time,
 * otherwise one with a few decimal places, across a range of magnitudes.
 *
 * @param {() => number} random The generator.
 * @returns {number} The float.
 */
function floatOf(random) {
  const magnitude = 10 ** Math.floor(random() * 7);
  const value     = (random() - 0.5) * magnitude;

  return (random() < 0.5)
    ? Math.round(value)
    : Math.round(value * 1000) / 1000;
}

/**
 * Makes a record-heavy document: an array of records, each with a dozen
 * properties of mixed types, including a nested record and an array.
 *
 * @param {() => number} random The generator.
 * @param {number} count How many records.
 * @returns {Array<object>} The document.
 */
function recordsOf(random, count) {
  const result = [];

  for (let i = 0; i < count; i++) {
    const word = () => WORDS[Math.floor(random() * WORDS.length)];

    // One key that is not an identifier, which some formats quote.
    result.push({
      'id':        i,
      'name':      `${word()} ${word()}`,
      'active':    random() < 0.5,
      'score':     floatOf(random),
      'ratio':     Math.round(random() * 1e6) / 1e6,
      'parent':    (random() < 0.3) ? null : Math.floor(random() * count),
      'kebab-key': word(),
      'tags':      [word(), word(), word()],
      'location':  {
        lat:  Math.round((random() * 180 - 90) * 1e5) / 1e5,
        long: Math.round((random() * 360 - 180) * 1e5) / 1e5,
        city: word()
      },
      'note':      proseOf(random, 40)
    });
  }

  return result;
}

/**
 * Makes a record-heavy document like {@link recordsOf}'s, with the same
 * shape and kinds of values, whose keys are tags rather than identifiers:
 * versioned (`Tag@1`) and hierarchical (`com.example.Thing@2`), each of which
 * a writer may leave unquoted and a reader takes unquoted, along with the one
 * key that is not a tag.
 *
 * @param {() => number} random The generator.
 * @param {number} count How many records.
 * @returns {Array<object>} The document.
 */
function tagRecordsOf(random, count) {
  const result = [];

  for (let i = 0; i < count; i++) {
    const word = () => WORDS[Math.floor(random() * WORDS.length)];

    result.push({
      'Id@1':                i,
      'com.example.Name@2':  `${word()} ${word()}`,
      'Active@1':            random() < 0.5,
      'com.example.Score@1': floatOf(random),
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
      'Note@1':              proseOf(random, 40)
    });
  }

  return result;
}

/**
 * Makes random bytes.
 *
 * @param {() => number} random The generator.
 * @param {number} length How many.
 * @returns {Uint8Array} The bytes.
 */
function bytesOf(random, length) {
  const result = new Uint8Array(length);

  for (let i = 0; i < length; i++) {
    result[i] = Math.floor(random() * 256);
  }

  return result;
}

/**
 * Makes a random hash. Its payload never begins with the base64 digits
 * `0x` or `0X`, which FVAL1 writes and then reads as the hex marker (so
 * that every reading case can read the document back); about one random
 * payload in 2048 does, and has its first byte made again.
 *
 * @param {() => number} random The generator.
 * @param {string} tag The tag.
 * @returns {HashData} The hash.
 */
function hashOf(random, tag) {
  const bytes = bytesOf(random, 32);

  for (;;) {
    // The values of the first two base64 digits: `0` is 52, and `x` and `X`
    // are 49 and 23.
    const first  = bytes[0] >> 2;
    const second = ((bytes[0] & 0x03) << 4) | (bytes[1] >> 4);

    if ((first !== 52) || ((second !== 49) && (second !== 23))) {
      return new HashData(tag, bytes);
    }

    bytes[0] = Math.floor(random() * 256);
  }
}

/**
 * Makes a random integer of about the given size, non-negative or of either
 * sign.
 *
 * @param {() => number} random The generator.
 * @param {number} bits The size, in bits.
 * @param {boolean} signed Whether it may be negative.
 * @returns {bigint} The integer.
 */
function integerOf(random, bits, signed) {
  let result = 0n;

  for (let i = 0; i < bits; i += 16) {
    result = (result << 16n) | BigInt(Math.floor(random() * 0x10000));
  }

  return (signed && (random() < 0.5)) ? -result : result;
}

/**
 * Makes a document rich in the types JSON has no form for: an array of
 * records as content-addressed, signed data has them (entries of a log or
 * a ledger), each with hashes, keys and a signature as `bytes`, and integers
 * past the range of a float. Its sizes are those such data tends to have:
 * mostly small (32-byte digests and keys, a 64-byte signature, a nonce of
 * tens of bytes, integers of 64 to 512 bits), and, in one record of a
 * hundred, an attachment of a few kilobytes, which writes in indented form
 * as many lines.
 *
 * @param {() => number} random The generator.
 * @param {number} count How many records.
 * @returns {Array<object>} The document.
 */
function binaryRecordsOf(random, count) {
  const result = [];

  for (let i = 0; i < count; i++) {
    const record = {
      id:        (1n << 40n) + BigInt(i),
      digest:    hashOf(random, 'sha256'),
      parents:   [hashOf(random, 'fid1')],
      key:       bytesOf(random, 32),
      signature: bytesOf(random, 64),
      nonce:     bytesOf(random, 12 + Math.floor(random() * 24)),
      amount:    integerOf(random, (random() < 0.5) ? 64 : 128, true),
      balance:   integerOf(random, 256, false),
      name:      WORDS[Math.floor(random() * WORDS.length)]
    };

    if (random() < 0.5) {
      record.parents.push(hashOf(random, 'fid1'));
    }

    if (random() < 0.1) {
      record.proof = integerOf(random, 512, false);
    }

    if ((i % 100) === 50) {
      record.attachment =
        bytesOf(random, 1024 * (1 + Math.floor(random() * 4)));
    }

    result.push(record);
  }

  return result;
}

/**
 * Makes the stream of small values: what a program writing one value per
 * result (or per line) produces, cycling through a small record, a string, a
 * float, and a short array.
 *
 * @param {() => number} random The generator.
 * @param {number} count How many values.
 * @returns {Array<*>} The values, each written on its own.
 */
function smallValuesOf(random, count) {
  const result = [];

  for (let i = 0; i < count; i++) {
    switch (i % 4) {
      case 0: {
        const name = WORDS[i % WORDS.length];
        result.push({ id: i, ok: random() < 0.5, name });
        break;
      }

      case 1: {
        result.push(proseOf(random, 16).trimEnd());
        break;
      }

      case 2: {
        result.push(floatOf(random));
        break;
      }

      default: {
        result.push([floatOf(random), floatOf(random), floatOf(random)]);
        break;
      }
    }
  }

  return result;
}

/**
 * Makes the benchmark's documents. Each has a name (for the report), whether
 * it is a stream (an array whose elements are each written on their own)
 * rather than one document, whether JSON can carry it (whether it has only
 * floats, strings, booleans, `null`, arrays, and records), and the value.
 * They are made from one generator's sequence in a fixed order, with each
 * document added to the set made after the rest, so that adding one leaves
 * the others as they were.
 *
 * @returns {Array<{ name: string, stream: boolean, json: boolean,
 *   value: * }>} The documents.
 */
export function documents() {
  const random = randomFrom(0x5eed);
  const floats = [];

  for (let i = 0; i < 100_000; i++) {
    floats.push(floatOf(random));
  }

  const strings = [];

  for (let i = 0; i < 100; i++) {
    strings.push(proseOf(random, 10_000));
  }

  // In the fixed order: see above.
  const records    = recordsOf(random, 5_000);
  const stream     = smallValuesOf(random, 20_000);
  const tagRecords = tagRecordsOf(random, 5_000);
  const binary     = binaryRecordsOf(random, 2_000);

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
 * `bigint`s integers, `Uint8Array`s `bytes`, and {@link HashData}s hashes.
 *
 * @param {object} library The `@this/data-model` exports.
 * @param {*} data The data.
 * @returns {*} The value.
 */
export function valueFrom(library, data) {
  const {
    FabricArray, FabricBoolean, FabricBytes, FabricFloat, FabricHash,
    FabricInteger, FabricNull, FabricRecord, FabricString, FabricSymbol
  } = library;

  if (data === null) {
    return FabricNull.INSTANCE;
  }

  switch (typeof data) {
    case 'bigint': {
      return new FabricInteger(data);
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
    return new FabricBytes(data);
  } else if (data instanceof HashData) {
    return new FabricHash(
      new FabricSymbol(data.tag), new FabricBytes(data.bytes));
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
