import { ModelValue } from './ModelValue.js';

/**
 * @typedef {'<' | '==' | '>'} Ordering How one value stands to another.
 */

/**
 * A model of how values compare: the rules of the manual's page on comparing
 * values (`docs/flan/comparing.md`), each written out as the page has it, and
 * with nothing of the implementation's. It is slow and plain, and is what
 * `comparisonRules.test.js` holds the implementation to.
 *
 * A comparison which is an error throws an `Error` whose message is that of the
 * runtime error.
 */
export class ComparisonModel {
  //
  // Static members
  //

  /** @type {number} The most levels which a comparison goes through. */
  static #MAX_LEVELS = 512;

  /** @type {Set<string>} The types whose values are levels of nesting. */
  static #NESTING_TYPES = new Set(['Array', 'Message', 'Pickle', 'Record']);

  /**
   * @type {{ [name: string]: function(ModelValue, ModelValue):
   *   (boolean|Ordering|null) }} What each operator gives for two values, with
   *   `null` for `void`.
   */
  static OPERATORS = Object.freeze({
    ':==:':  (a, b) => this.#equal(a, b, 1),
    ':!=:':  (a, b) => !this.#equal(a, b, 1),
    ':<:':   (a, b) => this.#order(a, b, 1) === '<',
    ':<=:':  (a, b) => this.#order(a, b, 1) !== '>',
    ':>:':   (a, b) => this.#order(a, b, 1) === '>',
    ':>=:':  (a, b) => this.#order(a, b, 1) !== '<',
    ':<=>:': (a, b) => this.#order(a, b, 1),
    '==':    (a, b) => this.#intraEqual(a, b),
    '!=':    (a, b) => !this.#intraEqual(a, b),
    '<':     (a, b) => this.#intraOrder(a, b) === '<',
    '<=':    (a, b) => ['<', '=='].includes(this.#intraOrder(a, b) ?? ''),
    '>':     (a, b) => this.#intraOrder(a, b) === '>',
    '>=':    (a, b) => ['>', '=='].includes(this.#intraOrder(a, b) ?? ''),
    '<=>':   (a, b) => this.#intraOrder(a, b)
  });

  /**
   * @type {{ [name: string]: function(ModelValue, ModelValue):
   *   (boolean|Ordering|null) }} What each method of the first value gives for
   *   the second.
   */
  static METHODS = Object.freeze({
    'op :==:':  (a, b) => this.#equal(a, b, 1),
    'op :<=>:': (a, b) => {
      this.#checkOneType(a, b);
      return this.#order(a, b, 1);
    },
    'op ==':    (a, b) => this.#intraEqual(a, b),
    'op <=>':   (a, b) => this.#intraOrder(a, b)
  });

  /**
   * Makes the check which comes first in an intra-type comparison.
   *
   * @param {ModelValue} a The first value.
   * @param {ModelValue} b The second.
   * @throws {Error} Thrown if the two are of different types, or are `quant`s
   *   of different units.
   */
  static #checkIntra(a, b) {
    this.#checkOneType(a, b);

    if (a.type === 'Quant') {
      const units = [a.content[0].content, b.content[0].content];

      if (units[0] !== units[1]) {
        throw new Error('Cannot compare quants of different units:'
          + ` \`${units[0]}\`, \`${units[1]}\`.`);
      }
    }
  }

  /**
   * Checks that two values are of one type.
   *
   * @param {ModelValue} a The first value.
   * @param {ModelValue} b The second.
   * @throws {Error} Thrown if they are not.
   */
  static #checkOneType(a, b) {
    if (a.type !== b.type) {
      throw new Error(`Cannot compare a value of class \`${a.className}\` with`
        + ` one of class \`${b.className}\`.`);
    }
  }

  /**
   * Compares two lists, by the first items which differ, and then by length.
   *
   * @template T
   * @param {Array<T>} a The first list.
   * @param {Array<T>} b The second.
   * @param {function(T, T): Ordering} compare What compares two items.
   * @returns {Ordering} How they stand.
   */
  static #compareLists(a, b, compare) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const result = compare(a[i], b[i]);

      if (result !== '==') {
        return result;
      }
    }

    return this.#compareJs(a.length, b.length);
  }

  /**
   * Compares two JS values by JS's `<`.
   *
   * @param {number|bigint|boolean} a The first.
   * @param {number|bigint|boolean} b The second.
   * @returns {Ordering} How they stand.
   */
  static #compareJs(a, b) {
    if (a < b) {
      return '<';
    }

    return (a > b) ? '>' : '==';
  }

  /**
   * Compares two texts, by code point.
   *
   * @param {string} a The first.
   * @param {string} b The second.
   * @returns {Ordering} How they stand.
   */
  static #compareText(a, b) {
    const pointsOf = (/** @type {string} */ text) =>
      [...text].map((char) => /** @type {number} */ (char.codePointAt(0)));

    return this.#compareLists(pointsOf(a), pointsOf(b), this.#compareJs);
  }

  /**
   * Tells whether two values are equal.
   *
   * @param {ModelValue} a The first value.
   * @param {ModelValue} b The second.
   * @param {number} level The level of nesting which the two are at.
   * @returns {boolean} Whether they are.
   */
  static #equal(a, b, level) {
    if (a.type !== b.type) {
      return false;
    } else if (this.#isSame(a, b, level)) {
      return true;
    }

    const [x, y]     = [a.content, b.content];
    const partsEqual = (/** @type {*} */ p, /** @type {*} */ q) =>
      this.#equal(p, q, level + 1);

    switch (a.type) {
      case 'Array': {
        const sizeOf = (/** @type {Array<*>} */ items) =>
          items.filter((item) => item !== ModelValue.HOLE).length;

        return (x.length === y.length) && (sizeOf(x) === sizeOf(y))
          && x.every((/** @type {*} */ item, /** @type {number} */ i) => {
            return (item === ModelValue.HOLE)
              || ((y[i] !== ModelValue.HOLE) && partsEqual(item, y[i]));
          });
      }

      case 'Blob':
      case 'Object': {
        return (x.length === y.length)
          && x.every((/** @type {*} */ item, /** @type {number} */ i) => {
            return item === y[i];
          });
      }

      case 'Float': {
        return Object.is(x, y);
      }

      case 'Hash':
      case 'Message':
      case 'Pickle':
      case 'Quant': {
        return x.every((/** @type {*} */ part, /** @type {number} */ i) => {
          return partsEqual(part, y[i]);
        });
      }

      case 'Record': {
        const keys = this.#keysOf(a);

        return (x.size === y.size)
          && this.#keysOf(b).every((key, i) => {
            return (key === keys[i]) && partsEqual(x.get(key), y.get(key));
          });
      }

      default: {
        return x === y;
      }
    }
  }

  /**
   * Tells whether two values are equal by the intra-type comparison.
   *
   * @param {ModelValue} a The first value.
   * @param {ModelValue} b The second.
   * @returns {boolean} Whether they are.
   * @throws {Error} Thrown if the two are not of one type, or of one unit.
   */
  static #intraEqual(a, b) {
    this.#checkIntra(a, b);

    switch (a.type) {
      case 'Float': {
        return a.content === b.content;
      }

      case 'Quant': {
        return this.#intraEqual(a.content[1], b.content[1]);
      }

      default: {
        return this.#equal(a, b, 1);
      }
    }
  }

  /**
   * Orders two values by the intra-type comparison.
   *
   * @param {ModelValue} a The first value.
   * @param {ModelValue} b The second.
   * @returns {?Ordering} How they stand, or `null` if they are unordered.
   * @throws {Error} Thrown if the two are not of one type, or of one unit.
   */
  static #intraOrder(a, b) {
    this.#checkIntra(a, b);

    switch (a.type) {
      case 'Float': {
        return (Number.isNaN(a.content) || Number.isNaN(b.content))
          ? null
          : this.#compareJs(a.content, b.content);
      }

      case 'Quant': {
        return this.#intraOrder(a.content[1], b.content[1]);
      }

      default: {
        return this.#order(a, b, 1);
      }
    }
  }

  /**
   * Settles what two values of one type are before looking into them.
   *
   * @param {ModelValue} a The first value.
   * @param {ModelValue} b The second.
   * @param {number} level The level of nesting which the two are at.
   * @returns {boolean} Whether they are equal by being the same value.
   * @throws {Error} Thrown if they are not, and are past the limit.
   */
  static #isSame(a, b, level) {
    if (this.#NESTING_TYPES.has(a.type)) {
      if (a === b) {
        return true;
      } else if (level > this.#MAX_LEVELS) {
        throw new Error('Cannot compare the values: nesting too deep: more'
          + ` than ${this.#MAX_LEVELS} levels.`);
      }
    }

    return false;
  }

  /**
   * Gets the keys of a `record`, in order.
   *
   * @param {ModelValue} record The record.
   * @returns {Array<string>} The keys.
   */
  static #keysOf(record) {
    const signs = { '<': -1, '==': 0, '>': 1 };

    return [...record.content.keys()]
      .sort((a, b) => signs[this.#compareText(a, b)]);
  }

  /**
   * Orders two values, in the order of all values.
   *
   * @param {ModelValue} a The first value.
   * @param {ModelValue} b The second.
   * @param {number} level The level of nesting which the two are at.
   * @returns {Ordering} How they stand.
   */
  static #order(a, b, level) {
    if (a.type !== b.type) {
      // Objects are last, and otherwise it is by the names of the classes.
      const last = this.#compareJs(a.type === 'Object', b.type === 'Object');

      return (last === '==') ? this.#compareText(a.type, b.type) : last;
    } else if (this.#isSame(a, b, level)) {
      return '==';
    }

    const [x, y]     = [a.content, b.content];
    const orderParts = (/** @type {*} */ p, /** @type {*} */ q) =>
      this.#order(p, q, level + 1);

    switch (a.type) {
      case 'Array': {
        return this.#compareLists(x, y, (p, q) => {
          const holes = [p === ModelValue.HOLE, q === ModelValue.HOLE];

          return holes.includes(true)
            ? this.#compareJs(!holes[0], !holes[1])
            : orderParts(p, q);
        });
      }

      case 'Blob': {
        return this.#compareLists(x, y, this.#compareJs);
      }

      case 'Float': {
        if (Number.isNaN(x) || Number.isNaN(y)) {
          return this.#compareJs(Number.isNaN(x), Number.isNaN(y));
        }

        // The two zeros are told apart by the signs of their reciprocals.
        return ((x === 0) && (y === 0))
          ? this.#compareJs(1 / x, 1 / y)
          : this.#compareJs(x, y);
      }

      case 'Hash':
      case 'Message':
      case 'Pickle':
      case 'Quant': {
        return this.#compareLists(x, y, orderParts);
      }

      case 'Null':
      case 'Undefined': {
        return '==';
      }

      case 'Object': {
        const byName = this.#compareText(x[0], y[0]);

        return (byName === '==')
          ? this.#compareLists(x.slice(1), y.slice(1), this.#compareJs)
          : byName;
      }

      case 'Record': {
        return this.#compareLists(this.#keysOf(a), this.#keysOf(b),
          (p, q) => {
            const byKey = this.#compareText(p, q);

            return (byKey === '==') ? orderParts(x.get(p), y.get(q)) : byKey;
          });
      }

      case 'String':
      case 'Symbol': {
        return this.#compareText(x, y);
      }

      default: {
        return this.#compareJs(x, y);
      }
    }
  }
}
