/** @typedef {import('@this/lexer').Token} Token */

/**
 * The delimiters which are open in the text that a lookahead scans, so that it
 * can tell where that text ends: at a closing delimiter which does not close
 * the innermost one. What is after such a one may not be code at all. A `}` may
 * be that of a template's hole, for one, and then the template's text follows.
 */
export class OpenDelimiters {
  /** @type {Array<string>} The closers still to come, the innermost last. */
  #closers;

  /**
   * Constructs an instance.
   *
   * @param {...string} closers The closers of what is open to begin with, the
   *   innermost last.
   */
  constructor(...closers) {
    this.#closers = closers;
  }

  //
  // Instance members
  //

  /** @returns {boolean} Whether any delimiter is open. */
  get isAnyOpen() {
    return this.#closers.length !== 0;
  }

  /**
   * Notes a token of the text.
   *
   * @param {Token} token The token.
   * @returns {boolean} `false` if it is a closing delimiter which does not
   *   close the innermost open one, so that the text ends there, or `true` for
   *   any other token.
   */
  take(token) {
    if (token.kind !== 'punctuation') {
      return true;
    }

    const closer = OpenDelimiters.#CLOSERS.get(token.text);

    if (closer !== undefined) {
      this.#closers.push(closer);
      return true;
    }

    return !token.isCloser() || (this.#closers.pop() === token.text);
  }

  //
  // Static members
  //

  /** @type {ReadonlyMap<string, string>} Each delimiter's closer. */
  static #CLOSERS = new Map([['(', ')'], ['[', ']'], ['{', '}']]);

  static {
    Object.freeze(this);
  }
}
