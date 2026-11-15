import { BaseGenerator } from './BaseGenerator.js';

/**
 * Generator of deeply nested values: arrays, records, instances, and a mix of
 * them, at the limit on nesting (512 levels), one past it, and far past it.
 */
export class NestingGenerator extends BaseGenerator {
  /** Constructs an instance. */
  constructor() {
    super('nesting',
      'arrays, records, and instances nested to the limit of 512 levels, '
      + 'one past it, and far past it');
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @override */
  _impl_fixed() {
    const result = [];
    const limit  = NestingGenerator.#LIMIT;

    for (const depth of [limit - 1, limit, limit + 1, 100_000]) {
      const claim = (depth > limit) ? 'error' : null;

      result.push(this._prot_item(claim ?? 'array',
        `${'['.repeat(depth)}${']'.repeat(depth)}`));
      result.push(this._prot_item(claim ?? 'record',
        `${'{a:'.repeat(depth)}1${'}'.repeat(depth)}`));
      result.push(this._prot_item(claim ?? 'instance',
        `${'#N@1('.repeat(depth)}1${')'.repeat(depth)}`));
      result.push(this._prot_item(claim ?? 'array',
        NestingGenerator.#mixed(depth)));
    }

    return result;
  }

  /** @override */
  _impl_seeded(random) {
    const depth = random.inRange(1, NestingGenerator.#LIMIT);
    return this._prot_item('array', NestingGenerator.#mixed(depth));
  }

  //
  // Static members
  //

  /** @type {number} The limit on nesting, in levels. */
  static #LIMIT = 512;

  /**
   * Makes the text of an array, a record, and an instance nested in turn.
   *
   * @param {number} depth How many levels.
   * @returns {string} The text.
   */
  static #mixed(depth) {
    const opens  = ['[', '{k:', '#N@1('];
    const closes = [']', '}', ')'];
    let   open   = '';
    let   close  = '';

    for (let i = 0; i < depth; i++) {
      open += opens[i % 3];
      close = closes[i % 3] + close;
    }

    return `${open}0${close}`;
  }

  static {
    Object.freeze(this);
  }
}
