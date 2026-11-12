import { FabrivalArgumentError } from '@this/error';

/**
 * What is wrong with a string that is not valid base64url: its kind, and for
 * a bad character, which character. See {@link Base64UrlProblem.KINDS}.
 */
export class Base64UrlProblem {
  /** @type {string} The kind, one of {@link Base64UrlProblem.KINDS}. */
  #kind;

  /** @type {string} For `badCharacter`, the character; otherwise `''`. */
  #char;

  /**
   * Constructs an instance.
   *
   * @param {string} kind The kind, one of {@link Base64UrlProblem.KINDS}.
   * @param {?string} [char] For `badCharacter`, the offending character.
   */
  constructor(kind, char = null) {
    if (!Base64UrlProblem.KINDS.includes(kind)) {
      throw FabrivalArgumentError.mustBeOneOf('kind', Base64UrlProblem.KINDS);
    } else if ((kind === 'badCharacter') !== (typeof char === 'string')) {
      throw FabrivalArgumentError.mustBe('char', 'string for `badCharacter`');
    }

    this.#kind = kind;
    this.#char = (typeof char === 'string') ? char : '';
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {string} For `badCharacter`, the offending character.
   * @throws {FabrivalArgumentError} Thrown if this is not a `badCharacter`
   *   problem.
   */
  get char() {
    if (this.#kind !== 'badCharacter') {
      throw FabrivalArgumentError.mustBe('problem', '`badCharacter` problem');
    }

    return this.#char;
  }

  /** @returns {string} The kind, one of {@link Base64UrlProblem.KINDS}. */
  get kind() {
    return this.#kind;
  }

  /**
   * Gets the argument error which reports this problem, for a caller that
   * was handed invalid base64url directly.
   *
   * @returns {FabrivalArgumentError} The error, ready to throw.
   */
  toArgumentError() {
    switch (this.#kind) {
      case 'badLength': {
        return FabrivalArgumentError.base64urlBadLength();
      }

      case 'badCharacter': {
        return FabrivalArgumentError.base64urlBadCharacter(this.#char);
      }

      case 'nonCanonical': {
        return FabrivalArgumentError.base64urlNonCanonical();
      }

      default: {
        return FabrivalArgumentError.base64urlBadPadding();
      }
    }
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<string>} The kinds: `badLength` (the length is 1
   * more than a multiple of 4), `badCharacter` (a character outside the
   * alphabet), `nonCanonical` (the final character carries non-zero leftover
   * bits), and `badPadding` (padding which standard base64 would not write).
   */
  static KINDS = Object.freeze(
    ['badLength', 'badCharacter', 'nonCanonical', 'badPadding']);

  static {
    Object.freeze(this);
  }
}
