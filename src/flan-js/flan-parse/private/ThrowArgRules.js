import { FlanSyntaxError } from '@this/error';
import { Throw } from '@this/flan-ast';

import { ArgRules } from '#p/ArgRules';

/** @typedef {import('@this/lexer').Token} Token */

/**
 * What a braced `throw` allows: its problem first, a plain value, and then the
 * keyword arguments `cause` and `stack`. The error for any other keyword names
 * every such one of the `throw`, so it is not thrown where the first is met:
 * the parser reads on, to find the others, and throws it at the end, or in
 * place of any other error it meets first (see {@link #keywordError}).
 */
export class ThrowArgRules extends ArgRules {
  /** @type {Token} The word `throw`. */
  #keyword;

  /** @type {boolean} Whether there has been a problem. */
  #hadProblem = false;

  /** @type {Array<string>} The keywords not allowed, as written, each once. */
  #wrongKeywords = [];

  /** @type {?Token} The first token of the first argument with such a one. */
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
   * allowed, or `null` if there are none.
   */
  get keywordError() {
    return (this.#firstWrong === null)
      ? null
      : FlanSyntaxError.throwKeyword(
        this.#wrongKeywords, this.#firstWrong.location);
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

    let written = key;

    if (written === null) {
      written = token.isPunctuation('...') ? '...:' : '(...):';
    }

    if (!this.#wrongKeywords.includes(written)) {
      this.#wrongKeywords.push(written);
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
