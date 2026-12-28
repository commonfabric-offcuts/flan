import { BaseGenerator } from './BaseGenerator.js';
import { CorpusItem } from './CorpusItem.js';

/** @typedef {import('./GeneratorRandom.js').GeneratorRandom} GeneratorRandom */

/**
 * Generator of programs which work on collections and text: templates, with
 * directives and options; array and record literals with spreads, keys, and
 * holes; slices; the methods which search, split, and join; and `forEach`,
 * `map`, and `filter` with functions which give a value, give `void`, throw,
 * and break out.
 */
export class CollectionGenerator extends BaseGenerator {
  /** Constructs an instance. */
  constructor() {
    super('collections',
      'programs of templates, spreads, slices, and collection methods');
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @override */
  _impl_fixed() {
    return [];
  }

  /** @override */
  _impl_seeded(random) {
    const make = random.pick([
      () => CollectionGenerator.#array(random),
      () => CollectionGenerator.#iteration(random),
      () => CollectionGenerator.#join(random),
      () => CollectionGenerator.#record(random),
      () => CollectionGenerator.#search(random),
      () => CollectionGenerator.#slice(random),
      () => CollectionGenerator.#template(random)
    ]);
    const lines = [
      `const x = ${CollectionGenerator.#value(random)}`,
      `const y = ${CollectionGenerator.#value(random)}`,
      `=> [x, y, ${make()}]`
    ];

    return this._prot_item('any', `${lines.join('\n')}\n`,
      CorpusItem.PROGRAM_FORMAT);
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<string>} Sequences: arrays, strings, and blobs. */
  static #SEQUENCES = Object.freeze([
    '[]', '[1, 2, 3]', '[1, hole, 3]', '[hole]', '["a", "b", "c"]',
    '[[1], [2]]', '[1, "x", @s, 1.5, null]', '[2: "z"]', '[1, 2, 1, 2, 3]',
    '[#char("a"), #char("\\u{d800}"), #char("b")]',
    '""', '"abc"', '"a\u{1f600}b"', '"a\\u{d800}b"', '"a,b,,c"',
    '"\u5b57\u5b57"', '"e\\u{301}"', '"aaa"', '"x y z"',
    '#0x[]', '#0x[01 02 03]', '#0x[ff 00 ff]'
  ]);

  /** @type {ReadonlyArray<string>} Records. */
  static #RECORDS = Object.freeze([
    '{}', '{ a: 1 }', '{ b: 2, a: 1 }', '{ "x y": [2], b: @c }'
  ]);

  /** @type {ReadonlyArray<string>} Values which are not collections. */
  static #OTHERS =
    Object.freeze(['1', '1.5', '@s', 'true', 'null', 'Int', '#a@1 { k: 1 }']);

  /** @type {ReadonlyArray<string>} Indexes. */
  static #INDEXES =
    Object.freeze(['', '0', '1', '2', '-1', '-3', '99', '2 ** 70', '@a']);

  /** @type {ReadonlyArray<string>} The methods which search and split. */
  static #SEARCHES = Object.freeze([
    'startsWith', 'endsWith', 'startsWithSeq', 'endsWithSeq', 'locate',
    'locateLast', 'locateSeq', 'locateLastSeq', 'split'
  ]);

  /** @type {ReadonlyArray<string>} Functions for a collection's methods. */
  static #FUNCTIONS = Object.freeze([
    'fn (i, x) => [i, x]', 'fn (-, x) => x', 'fn (i, -) => i',
    'fn (-, -) => true', 'fn (i, -) => i == 1', 'fn (-, -) => ?void',
    'fn (-, -) { throw #t@1 {} }', 'fn (x) => x', 'fn (-, x) => `${x}`',
    'fn (-, x) { if (x == 2) { break k x }; => x }', '5',
    'fn (-, x) => (x instanceof Char) ? x + 1 : x', 'intrinsics."infix +"'
  ]);

  /** @type {ReadonlyArray<string>} The parts of a template between holes. */
  static #TEMPLATE_TEXTS = Object.freeze([
    '', 'a', ' ', '$$', '$`', '\\n', '\\t', '\\u{e9}', '\\u{d800}',
    '\\u{dc00}', 'x$5', '\\\\', '"', '\u{1f600}'
  ]);

  /** @type {ReadonlyArray<string>} Directives of a template's hole. */
  static #DIRECTIVES = Object.freeze(
    ['', '', '', 'quote', 'fval1', 'fvj1', 'json', 'debug', 'nope']);

  /** @type {ReadonlyArray<string>} Options of a template's hole. */
  static #HOLE_OPTIONS = Object.freeze([
    'minWidth: 0', 'minWidth: 8', 'minWidth: -1', 'maxWidth: 3',
    'maxWidth: "2"', 'layout: @compact', 'layout: @x', 'indent: 4',
    'prefixed: true', 'array: { sep: "," }',
    'array: { sep: ", ", lastSep: " and " }',
    'array: { sep: ",", open: "[", close: "]", empty: "none" }',
    'array: { sep: ",", map: fn (i, x) => [i, x] }',
    'array: { sep: ",", map: 5 }', 'array: {}', 'array: 1', 'nope: 1',
    '...: { minWidth: 4 }'
  ]);

  /**
   * Makes an array literal.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} The expression.
   */
  static #array(random) {
    const value    = () => CollectionGenerator.#value(random);
    const elements = Array.from({ length: random.inRange(1, 4) },
      () => random.pick([
        () => `...${value()}`,
        () => `${random.pick(['0', '1', '3', '(1 + 1)', '-1'])}: ${random.pick(['5', 'hole', '?void'])}`,
        () => 'hole',
        value
      ])());

    return `[${elements.join(', ')}]`;
  }

  /**
   * Makes a call of a method which calls a function for each element.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} The expression.
   */
  static #iteration(random) {
    const method = random.pick(['forEach', 'map', 'filter']);
    const target = CollectionGenerator.#value(random);
    const fn     = random.pick(CollectionGenerator.#FUNCTIONS);
    const call   = `${target}.${method}(${fn})`;

    // Only a function which breaks out of the block uses its name.
    return fn.includes('break k')
      ? `(block k { => ${call} } ?? @none)`
      : `(${call} ?? @none)`;
  }

  /**
   * Makes a call of a method which joins.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} The expression.
   */
  static #join(random) {
    const target = random.pick(CollectionGenerator.#SEQUENCES);
    const method = random.pick(['append', 'concat']);
    const args   = Array.from({ length: random.below(4) },
      () => random.pick([
        '0', '255', '256', '"a"', '"\u{1f600}"', '"\\u{dc00}"',
        '#char("a")', '#char("\u{1f600}")', '#char("\\u{dc00}")',
        CollectionGenerator.#value(random)
      ]));

    if (random.chance(0.1)) {
      args.push('k: 1');
    }

    return `${target}.${method}(${args.join(', ')})`;
  }

  /**
   * Makes a record literal.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} The expression.
   */
  static #record(random) {
    const value  = () => CollectionGenerator.#value(random);
    const fields = Array.from({ length: random.inRange(1, 4) },
      () => random.pick([
        () => `...${value()}`,
        () => random.pick([':x', ':?y']),
        () => `${random.pick(['a', 'b', '(@q)', '"s t"'])}: ${random.pick(['1', '?void', '?2', 'hole', 'delete'])}`,
        () => `k${random.below(3)}: ${value()}`
      ])());

    return `{ ${fields.join(', ')} }`;
  }

  /**
   * Makes a call of a method which searches or splits.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} The expression.
   */
  static #search(random) {
    const target = random.pick(CollectionGenerator.#SEQUENCES);
    const method = random.pick(CollectionGenerator.#SEARCHES);
    const arg    = random.pick([
      '1', '2', '"a"', '""', '","', '"b"', '[1, 2]', '[]', '#0x[01]', '#0x[]',
      '"\u{1f600}"', '"\\u{d800}"', '255', '#char("a")', '#char(",")',
      '#char("\u{1f600}")', '#char("\\u{d800}")'
    ]);
    const extra  =
      random.pick(['', '', ', from: 1', ', from: -1', ', from: "x"', ', 1']);

    return `(${target}.${method}(${arg}${extra}) ?? @none)`;
  }

  /**
   * Makes a slice.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} The expression.
   */
  static #slice(random) {
    const target = random.pick(CollectionGenerator.#SEQUENCES);
    const from   = random.pick(CollectionGenerator.#INDEXES);
    const to     = random.pick(CollectionGenerator.#INDEXES);

    return `${target}[${from}${random.pick(['..', '..!'])}${to}]`;
  }

  /**
   * Makes a template.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} The expression.
   */
  static #template(random) {
    const text  = () => random.pick(CollectionGenerator.#TEMPLATE_TEXTS);
    const parts = [];

    for (let i = random.inRange(1, 3); i > 0; i--) {
      const value   = random.chance(0.15)
        ? `?${random.pick(['void', 'x'])}`
        : random.pick(['x', 'y', CollectionGenerator.#value(random)]);
      const options = Array.from({ length: random.below(3) },
        () => random.pick(CollectionGenerator.#HOLE_OPTIONS));

      parts.push(text(), '$', random.pick(CollectionGenerator.#DIRECTIVES),
        `{${[value, ...options].join(', ')}}`);
    }

    return `\`${parts.join('')}${text()}\``;
  }

  /**
   * Makes a value.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} The expression.
   */
  static #value(random) {
    return random.pick(random.pick([
      CollectionGenerator.#SEQUENCES, CollectionGenerator.#RECORDS,
      CollectionGenerator.#OTHERS
    ]));
  }

  static {
    Object.freeze(this);
  }
}
