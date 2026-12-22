import { BaseGenerator } from './BaseGenerator.js';
import { CorpusItem } from './CorpusItem.js';

/** @typedef {import('./GeneratorRandom.js').GeneratorRandom} GeneratorRandom */

/**
 * Generator of programs which make one call: of a function, of a method, or
 * making a message, with positional arguments, spreads, holes, optional
 * arguments, and keyword arguments of every form, and errors among them. The
 * function `mark` of some programs writes a mark and gives a value, so that a
 * program's output shows the order in which the parts of the call are
 * evaluated.
 */
export class CallGenerator extends BaseGenerator {
  /** Constructs an instance. */
  constructor() {
    super('calls',
      'programs which make a call or a message, with arguments of every form');
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @override */
  _impl_fixed() {
    return CallGenerator.#TARGETS.map(
      (target) => this.#program(`=> ${target.replace('ARGS', '1, 2')}`));
  }

  /** @override */
  _impl_seeded(random) {
    const args = [
      ...CallGenerator.#some(random, 3, CallGenerator.#positional),
      ...CallGenerator.#some(random, 5, CallGenerator.#keyword)
    ];
    const call = random.pick(CallGenerator.#TARGETS)
      .replace('ARGS', () => args.join(', '));

    return this.#program(random.pick([
      () => `=> ${call}`,
      () => `=> ${call}`,
      () => `=> try { => ${call} } catch (e) { => [e.problem, e.stack] }`,
      () => (call.startsWith('#')
        ? `=> [${call}.args, ${call}.keywords]`
        : `=> [${call}]`)
    ])());
  }

  /**
   * Makes the item of a program.
   *
   * @param {string} body What the program does, after its declarations.
   * @returns {CorpusItem} The item.
   */
  #program(body) {
    // Only what is used: anything else would be an error.
    const lines = CallGenerator.#DECLARATIONS
      .filter(({ name }) => new RegExp(`\\b${name}\\b`).test(body))
      .map(({ text }) => text);

    return this._prot_item('any', `${[...lines, body].join('\n')}\n`,
      CorpusItem.PROGRAM_FORMAT);
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<{ name: string, text: string }>} The declarations
   * which programs use. Each name is one which stands for nothing else in them.
   */
  static #DECLARATIONS = Object.freeze([
    { name: 'mark', text: 'fn mark(m, x) { stdout.printStr(m); => x }' },
    { name: 'five', text: 'const five = 5' },
    { name: 'arr', text: 'const arr = [1, 2]' },
    { name: 'holes', text: 'const holes = [hole, 1]' },
    { name: 'rec', text: 'const rec = { k: 1, j: 2 }' },
    { name: 'any', text: 'fn any(...xs, ...: kw) => [xs, kw]' },
    { name: 'two', text: 'fn two(x, y) => [x, y]' },
    { name: 'opt', text: 'fn opt(x, ?y, k: ?z) => [x, y ?? @none, z ?? @none]' }
  ]);

  /**
   * @type {ReadonlyArray<string>} The calls, with `ARGS` in place of their
   * arguments.
   */
  static #TARGETS = Object.freeze([
    'any(ARGS)', 'two(ARGS)', 'opt(ARGS)', '(fn (x, y) => [x, y])(ARGS)',
    '#.m(ARGS)', '#.(@m)(ARGS)', '#.(mark("@m ", @m))(ARGS)',
    'any(*#.x(ARGS))', '{ a: 1 }.with(ARGS)', '{ a: 1 }.get(ARGS)',
    '[1].concat(ARGS)', '[1].append(ARGS)', '"abcabc".locate(ARGS)',
    'intrinsics.array(ARGS)', 'intrinsics.record(ARGS)',
    'intrinsics.message(ARGS)'
  ]);

  /** @type {ReadonlyArray<string>} Values, some of them evaluated visibly. */
  static #VALUES = Object.freeze([
    '1', '0', '-1', '"s"', '@s', '@b', 'null', 'true', '[1, 2]', '{ a: 1 }',
    '1.5', '[]', '{}', 'five', 'arr', 'rec', '[five]', '(42)', '((five))',
    'mark("1 ", 1)', 'mark("five ", five)', 'mark("rec ", rec)', '(1 / 0)',
    '[1][@x]'
  ]);

  /** @type {ReadonlyArray<string>} Operands of a spread. */
  static #SPREADS = Object.freeze([
    'arr', 'holes', '[]', '[hole]', '[1, hole]', '[@c, 2]', '[hole * 2]',
    'five', '"ab"', 'mark("arr ", arr)', '(1 / 0)'
  ]);

  /** @type {ReadonlyArray<string>} Operands of a keyword spread. */
  static #KEYWORD_SPREADS = Object.freeze([
    'rec', '{}', '{ k: 9 }', '{ k: five }', 'mark("rec ", rec)',
    'mark("j ", { j: 7 })', 'five', '[1]', 'null'
  ]);

  /** @type {ReadonlyArray<string>} Keys of keyword arguments. */
  static #KEYS = Object.freeze([
    'k', 'j', 'z', 'from', 'if', '"k"', '"q q"', '(@k)', '("j")',
    '(mark("@k ", @k))', '(1)', '(1 / 0)', '(@"")', '(five)',
    `("${'x'.repeat(1025)}")`
  ]);

  /**
   * Makes a keyword argument, or a spread of them.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} The text.
   */
  static #keyword(random) {
    return random.chance(0.2)
      ? `...: ${random.pick(CallGenerator.#KEYWORD_SPREADS)}`
      : `${random.pick(CallGenerator.#KEYS)}: ${CallGenerator.#value(random)}`;
  }

  /**
   * Makes a positional argument, or a spread of them.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} The text.
   */
  static #positional(random) {
    return random.chance(0.35)
      ? `...${random.pick(CallGenerator.#SPREADS)}`
      : CallGenerator.#value(random);
  }

  /**
   * Makes some number of arguments.
   *
   * @param {GeneratorRandom} random The source.
   * @param {number} most The most to make.
   * @param {(random: GeneratorRandom) => string} make Function that makes one.
   * @returns {Array<string>} The arguments.
   */
  static #some(random, most, make) {
    return Array.from({ length: random.inRange(0, most) }, () => make(random));
  }

  /**
   * Makes the value of an argument, which may be optional.
   *
   * @param {GeneratorRandom} random The source.
   * @returns {string} The text.
   */
  static #value(random) {
    return random.chance(0.2)
      ? `?${random.pick(['void', 'stdout.printStr("v ")', ...CallGenerator.#VALUES])}`
      : random.pick(CallGenerator.#VALUES);
  }

  static {
    Object.freeze(this);
  }
}
