import { BaseFabricValue } from '@this/data-model';
import { FlanSyntaxError } from '@this/error';
import { Throw } from '@this/flan-ast';
import { IdentifierUtil } from '@this/text-syntax';

import { ArgRules } from '#p/ArgRules';

/** @typedef {import('@this/lexer').Token} Token */

/**
 * What a braced `throw` allows: its problem first, a plain value, and then the
 * keyword arguments `cause` and `stack`. The error for any other keyword names
 * every such keyword of the `throw`. So the parser does not throw it at the
 * first one: it reads on, to find the others, and throws the error at the end,
 * or in place of any other error it finds before then (see
 * {@link #keywordError}).
 */
export class ThrowArgRules extends ArgRules {
  /** @type {Token} The word `throw`. */
  #keyword;

  /** @type {boolean} Whether there has been a problem. */
  #hadProblem = false;

  /** @type {Set<string>} The keys not allowed. */
  #wrongKeys = new Set();

  /** @type {boolean} Whether there has been a computed keyword (no key). */
  #hadComputed = false;

  /** @type {boolean} Whether there has been a keyword spread (no key). */
  #hadSpread = false;

  /** @type {?Token} The first token of the first argument not allowed. */
  #firstWrong = null;

  /**
   * Constructs an instance.
   *
   * @param {Token} keyword The word `throw`.
   */
  constructor(keyword) {
    super();
    this.#keyword = keyword;
  }

  /**
   * @returns {?FlanSyntaxError} The error for the keywords so far which are not
   * allowed, or `null` if there are none. It names them in key order, and after
   * them what has no key: a computed keyword, and then a spread.
   */
  get keywordError() {
    if (this.#firstWrong === null) {
      return null;
    }

    const texts = [
      ...BaseFabricValue.keysNotTaken(this.#wrongKeys)
        .map((key) => IdentifierUtil.loneNameTextOf(key)),
      ...(this.#hadComputed ? ['(...):'] : []),
      ...(this.#hadSpread   ? ['...:']   : [])
    ];

    return FlanSyntaxError.throwKeyword(texts, this.#firstWrong.location);
  }

  /**
   * Checks the arguments at their end.
   *
   * @throws {FlanSyntaxError} Thrown if there was no problem, or a keyword was
   *   not allowed.
   */
  end() {
    if (!this.#hadProblem) {
      throw FlanSyntaxError.throwNoProblem(this.#keyword.location);
    } else if (this.keywordError !== null) {
      throw this.keywordError;
    }
  }

  /** @override */
  _impl_checkKeyword(key, token) {
    if (!this.#hadProblem) {
      throw FlanSyntaxError.throwNoProblem(this.#keyword.location);
    } else if ((key !== null) && Throw.KEYWORD_NAMES.includes(key)) {
      return;
    }

    if (key !== null) {
      this.#wrongKeys.add(key);
    } else if (token.isPunctuation('...')) {
      this.#hadSpread = true;
    } else {
      this.#hadComputed = true;
    }

    this.#firstWrong ??= token;
  }

  /** @override */
  _impl_checkPositional(kind, token_unused) {
    if (this.#hadProblem) {
      throw FlanSyntaxError.throwOneProblem(this.#keyword.location);
    } else if (kind !== 'value') {
      throw FlanSyntaxError.throwNoProblem(this.#keyword.location);
    }

    this.#hadProblem = true;
  }

  static {
    Object.freeze(this);
  }
}
