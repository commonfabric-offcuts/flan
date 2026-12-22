import { FlanSyntaxError } from '@this/error';

/** @typedef {import('@this/lexer').Token} Token */

/**
 * What an argument list allows, as `LanguageParser` reads it: the rules of a
 * call's, and the base class for those of the other lists which are read as
 * one. The parser tells it of each argument as soon as it is known what kind
 * the argument is, before the rest of it is read, so that an argument which may
 * not be there is the error reported, whatever is wrong with what follows. An
 * instance is for one list.
 *
 * In a call's, no positional argument follows a keyword one, and no keyword is
 * given twice (though a keyword spread, or a computed keyword, may give one
 * that another argument also does).
 */
export class ArgRules {
  /** @type {Set<string>} The keywords given so far. */
  #keys = new Set();

  /** @type {boolean} Whether there has been a keyword argument. */
  #hadKeyword = false;

  // @defaultConstructor

  //
  // Subclass contract
  //

  /**
   * Checks a keyword argument. The default checks nothing.
   *
   * @param {?string} key_unused The keyword, or `null` for a computed one or a
   *   spread.
   * @param {Token} token_unused The argument's first token.
   */
  _impl_checkKeyword(key_unused, token_unused) {
    // @emptyBlock
  }

  /**
   * Checks a positional argument. The default is the rule of a call's.
   *
   * @param {string} kind_unused What it is: `value`, `spread`, or `optional`.
   * @param {Token} token The argument's first token.
   */
  _impl_checkPositional(kind_unused, token) {
    if (this.#hadKeyword) {
      throw FlanSyntaxError.positionalAfterKeyword(token.location);
    }
  }

  //
  // Instance members
  //

  /**
   * Notes a keyword argument, whose keyword has just been read.
   *
   * @param {?string} key The keyword, or `null` for a computed one or a spread.
   * @param {Token} token The argument's first token.
   * @throws {FlanSyntaxError} Thrown if the list does not allow it.
   */
  keywordAt(key, token) {
    this._impl_checkKeyword(key, token);
    this.#hadKeyword = true;

    if (key !== null) {
      if (this.#keys.has(key)) {
        throw FlanSyntaxError.keywordArgTwice(key, token.location);
      }

      this.#keys.add(key);
    }
  }

  /**
   * Notes a positional argument, whose first token (or whose marker) has just
   * been read.
   *
   * @param {string} kind What it is: `value`, `spread`, or `optional`.
   * @param {Token} token The argument's first token.
   * @throws {FlanSyntaxError} Thrown if the list does not allow it.
   */
  positionalAt(kind, token) {
    this._impl_checkPositional(kind, token);
  }

  //
  // Static members
  //

  static {
    Object.freeze(this);
  }
}
