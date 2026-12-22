import { FlanSyntaxError } from '@this/error';

import { ArgRules } from '#p/ArgRules';

/**
 * What a template's hole allows: one value first, which is not a spread, and
 * then keyword arguments. An error in the count of values is located at the
 * hole.
 */
export class HoleArgRules extends ArgRules {
  /** @type {() => object} Function that gets the hole's location. */
  #locate;

  /** @type {boolean} Whether there has been a value. */
  #hadValue = false;

  /**
   * Constructs an instance.
   *
   * @param {() => object} locate Function that gets the hole's location, called
   *   only for an error.
   */
  constructor(locate) {
    super();
    this.#locate = locate;
  }

  /**
   * Checks the hole at its end.
   *
   * @throws {FlanSyntaxError} Thrown if it had no value.
   */
  end() {
    if (!this.#hadValue) {
      throw FlanSyntaxError.templateHoleNoValue(this.#locate());
    }
  }

  /** @override */
  _impl_checkKeyword(key_unused, token_unused) {
    this.end();
  }

  /** @override */
  _impl_checkPositional(kind, token) {
    if (this.#hadValue) {
      throw FlanSyntaxError.templateHoleOneValue(this.#locate());
    } else if (kind === 'spread') {
      throw FlanSyntaxError.templateHoleSpread(token.location);
    }

    this.#hadValue = true;
  }

  static {
    Object.freeze(this);
  }
}
