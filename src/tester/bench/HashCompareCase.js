import { documents } from './documents.js';

/**
 * A case of the hashing comparison with `labs` (`compare-labs.js`): a name
 * and the values it hashes, each on its own, as plain JS data of the kinds
 * `documents.js` uses (numbers, strings, booleans, `null`, arrays, which may
 * have holes, plain objects, and, for the types JSON has no form for,
 * `Uint8Array`s, `bigint`s, and `HashData`s), which each side converts to
 * its own values. A case makes its values on first use, so that a run which
 * selects a few cases makes only theirs. Runtime-neutral, and importing only
 * `documents.js`, so that both sides (Node and Deno) make the same values
 * from the same source.
 *
 * The cases ({@link HashCompareCase.all}): the bench documents
 * (`doc-<name>`), each hashed whole, but for the stream, whose values are
 * hashed one by one; the values of `labs`' own hashing bench
 * (`base/data-model/bench/hashing.bench.ts`, as `labs-<name>`); and strings
 * (`string-<kind>`), short and long, of ASCII, of other characters, and
 * with unpaired surrogates. A long string is hashed by the digest of its
 * encoding, which `labs` keeps in a cache of string encodings (of 8 MiB), so
 * that a long string hashed again costs it little; the `distinct-<kind>`
 * cases are a thousand different strings of about 12k code units each, more
 * than that cache holds, so that each hash encodes and digests its string.
 */
export class HashCompareCase {
  /** @type {string} The name. */
  #name;

  /** @type {() => Array<*>} Function that makes the values. */
  #make;

  /** @type {?ReadonlyArray<*>} The values, once made. */
  #values = null;

  /**
   * Constructs an instance.
   *
   * @param {string} name The name.
   * @param {() => Array<*>} make Makes the values, as plain data: at least
   *   one.
   */
  constructor(name, make) {
    this.#name = name;
    this.#make = make;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The name. */
  get name() {
    return this.#name;
  }

  /** @returns {ReadonlyArray<*>} The values, each hashed on its own. */
  get values() {
    if (this.#values === null) {
      const values = this.#make();

      if (!Array.isArray(values) || (values.length === 0)) {
        throw new Error(`Case ${this.#name} has no values.`);
      }

      this.#values = Object.freeze(values);
    }

    return this.#values;
  }

  //
  // Static members
  //

  /**
   * Makes every case, in a fixed order.
   *
   * @returns {ReadonlyArray<HashCompareCase>} The cases.
   */
  static all() {
    let docs = null;

    const docCase = (name) => new HashCompareCase(`doc-${name}`, () => {
      docs ??= documents();

      const doc = docs.find((d) => d.name === name);

      return doc.stream ? [...doc.value] : [doc.value];
    });

    const docNames = [
      'records', 'numbers', 'strings', 'stream', 'tag-records', 'binary'
    ];

    return Object.freeze([
      ...docNames.map(docCase),
      ...HashCompareCase.#labsCases(),
      ...HashCompareCase.#stringCases()
    ]);
  }

  /**
   * Selects the cases whose name contains the given text.
   *
   * @param {ReadonlyArray<HashCompareCase>} cases The cases.
   * @param {string} only The text; empty to select every case.
   * @returns {Array<HashCompareCase>} The selected cases, in order.
   */
  static select(cases, only) {
    return cases.filter((c) => c.name.includes(only));
  }

  /**
   * Makes an assertion as `labs`' hashing bench has them.
   *
   * @param {string} content The content.
   * @returns {object} The assertion.
   */
  static #assertionOf(content) {
    return {
      the: 'application/json',
      of:  'did:key:z6Mktest1234567890',
      is:  { content, id: 'bench-id' }
    };
  }

  /**
   * Makes the cases of `labs`' hashing bench's values. Based on `labs`
   * `base/data-model/bench/hashing.bench.ts` (the Common Fabric `labs`
   * project, 0BSD), whose values these reproduce.
   *
   * @returns {Array<HashCompareCase>} The cases.
   */
  static #labsCases() {
    const medium = () => {
      const result = {};

      for (let i = 0; i < 15; i++) {
        result[`key_${i}`] = {
          value:  `value_${i}`,
          count:  i * 10,
          nested: { a: i, b: `nested_${i}`, flag: (i % 2) === 0 }
        };
      }

      return result;
    };

    const treeOf = (depth, breadth) => {
      if (depth === 0) {
        return { leaf: true, value: 42.5, label: 'leaf-node' };
      }

      const children = {};

      for (let i = 0; i < breadth; i++) {
        children[`child_${i}`] = treeOf(depth - 1, breadth);
      }

      return { depth, children };
    };

    const sparse = () => {
      const result = new Array(100);

      for (let i = 0; i < 100; i += 3) {
        result[i] = { index: i, value: `sparse_${i}` };
      }

      return result;
    };

    const make = (name, value) => new HashCompareCase(`labs-${name}`,
      () => [value()]);

    return [
      make('small-object', () =>
        ({ name: 'Alice', age: 30, active: true, score: 95.5, tag: null })),
      make('medium-object', medium),
      make('large-tree', () => treeOf(6, 3)),
      make('small-array', () => [1, 'hello', true, null, 42.5]),
      make('large-array', () => Array.from({ length: 200 },
        (_unused, i) => ({ id: i, name: `item_${i}`, value: i * 1.5 }))),
      make('unclaimed', () =>
        ({ the: 'application/json', of: 'did:key:z6Mktest1234567890' })),
      make('assertion-16KB',
        () => HashCompareCase.#assertionOf('X'.repeat((16 * 1024) - 100))),
      make('sparse-array', sparse)
    ];
  }

  /**
   * Makes the string cases.
   *
   * @returns {Array<HashCompareCase>} The cases.
   */
  static #stringCases() {
    const ascii     = ['lorem', 'ipsum', 'dolor', 'sit', 'amet'];
    const nonAscii  = ['lörem', 'ípsum', 'dolor', 'sít', '\u{1f600}'];
    const surrogate = ['lorem', 'ip\ud800sum', 'dolor', 'sit', '\udc00amet'];
    const words     = (count, list) => Array.from(
      { length: count }, (_unused, i) => list[i % list.length]).join(' ');
    const many      = (make) => Array.from({ length: 1000 }, make);

    return [
      new HashCompareCase('string-short-ascii', () => many((_unused, i) =>
        `word${i} ${words(3, ['alpha', 'beta', 'gamma'])}`.slice(0, 20))),
      new HashCompareCase('string-short-nonascii', () => many((_unused, i) =>
        `wörd${i} ${words(3, ['ålpha', 'βeta', '€uro'])}`.slice(0, 16))),
      new HashCompareCase('string-long-ascii', () => [words(2000, ascii)]),
      new HashCompareCase('string-long-nonascii',
        () => [words(2000, nonAscii)]),
      new HashCompareCase('string-long-lone-surrogates',
        () => [words(2000, surrogate)]),
      new HashCompareCase('distinct-long-ascii',
        () => many((_unused, i) => `${i} ${words(2000, ascii)}`)),
      new HashCompareCase('distinct-long-nonascii',
        () => many((_unused, i) => `${i} ${words(2000, nonAscii)}`)),
      new HashCompareCase('distinct-long-lone-surrogates',
        () => many((_unused, i) => `${i} ${words(2000, surrogate)}`)),
      new HashCompareCase('distinct-assertion-16KB', () => many((_unused, i) =>
        HashCompareCase.#assertionOf(`${i}${'X'.repeat((16 * 1024) - 100)}`)))
    ];
  }

  static {
    Object.freeze(this);
  }
}
