import { Base64Url } from '@this/util';

import { AsciiCodes } from '#p/AsciiCodes';

/**
 * The base64 digits of a digits form (`#base64[...]`), decoded run by run as
 * the parser reads them. The digits are taken together, so a run need not end
 * on a group of four: the bits of the digits since the last whole byte are
 * carried into the next run. The bytes go into a buffer that grows as it
 * fills, and no text is gathered, so a payload costs memory in proportion to
 * its bytes however many runs it is written in.
 *
 * The runs are the tokenizer's, which may also hold `+`, `/`, and `=`, so that
 * the parser can report those topically. A payload with any of them is not
 * valid, so from the first such run on, we only note the runs, and do not
 * decode them: for the first `+` or `/` ({@link #standardCharacter}), and
 * whether there was an `=` ({@link #padded}). We find what makes the rest of a
 * payload invalid ({@link #problem}) from the digit count and the bits left
 * over, as `Base64Url` finds it in a whole text.
 *
 * Like a `CharStream`, an instance is a stateful accumulator, not a piece of
 * data, so it is not frozen.
 */
export class Base64UrlPayload {
  /** @type {Uint8Array} The bytes so far, at the start of the buffer. */
  #buffer;

  /** @type {number} How many bytes so far. */
  #length = 0;

  /** @type {number} The bits since the last whole byte, as a number. */
  #bits = 0;

  /** @type {number} How many bits {@link #bits} holds: 0, 2, 4, or 6. */
  #bitCount = 0;

  /** @type {number} How many digits so far. */
  #digitCount = 0;

  /**
   * @type {?string} The first `+` or `/` of the runs so far, or `null` if
   * there is none.
   */
  #standardCharacter = null;

  /** @type {boolean} Whether a run so far has an `=`. */
  #padded = false;

  /**
   * Constructs an instance, with no digits.
   */
  constructor() {
    this.#buffer = Base64UrlPayload.#NO_BYTES;
  }

  //
  // Instance members
  //

  /**
   * @returns {Uint8Array} The bytes, once every run has been added and
   * there is no {@link #problem}: the buffer, or a view of its start, valid
   * until the next {@link #add}, and not to be changed. The buffer is this
   * instance's own (but for the empty one every instance starts with), so a
   * caller done with the instance may take it over, as
   * `FabricBlob._unsafe_adoptBuffer()` does.
   */
  get bytes() {
    // A buffer just big enough is the bytes as it is; making a view of part
    // of one costs more than the decoding of a short payload.
    return (this.#length === this.#buffer.length)
      ? this.#buffer
      : this.#buffer.subarray(0, this.#length);
  }

  /** @returns {number} How many digits so far, of any kind. */
  get digitCount() {
    return this.#digitCount;
  }

  /** @returns {boolean} Whether a run so far has an `=`. */
  get padded() {
    return this.#padded;
  }

  /**
   * @returns {?string} What is wrong with the digits so far, taken together
   * as a whole payload, given that none is `+`, `/`, or `=`: `badLength` for
   * a count of digits one more than a multiple of four, `nonCanonical` for
   * bits past the last whole byte that are not zero, or `null` if nothing
   * is.
   */
  get problem() {
    if ((this.#digitCount % 4) === 1) {
      return 'badLength';
    }

    // The bits left are those past the last whole byte (none after a group
    // of four, four after two digits, two after three).
    return (this.#bits === 0) ? null : 'nonCanonical';
  }

  /**
   * @returns {?string} The first `+` or `/` of the runs so far, or `null` if
   * there is none.
   */
  get standardCharacter() {
    return this.#standardCharacter;
  }

  /**
   * @returns {boolean} Whether every run so far has been decoded: whether none
   * so far has a `+`, `/`, or `=`.
   */
  get isDecoding() {
    return (this.#standardCharacter === null) && !this.#padded;
  }

  /**
   * Adds a run of the tokenizer's characters: base64url digits, `+`, `/`,
   * and `=`.
   *
   * @param {string} run The run.
   */
  add(run) {
    const length = run.length;

    this.#digitCount += length;

    if (this.isDecoding && !Base64UrlPayload.#OTHER_REGEX.test(run)) {
      this.#decode(run, length);
      return;
    }

    // Not valid: from here on, we note only what the parser reports.
    if (this.#standardCharacter === null) {
      this.#standardCharacter =
        Base64UrlPayload.#STANDARD_REGEX.exec(run)?.[0] ?? null;
    }

    if (run.includes('=')) {
      this.#padded = true;
    }
  }

  /**
   * Adds runs of base64url digits with whitespace between them (and perhaps
   * before and after), as a `base64urlRuns` token holds them: each
   * character is a base64url digit or whitespace. Nothing before them is
   * `+`, `/`, or `=`, since a `base64urlRuns` token is read only for a
   * payload valid so far.
   *
   * @param {string} runs The runs.
   */
  addRuns(runs) {
    const values = Base64UrlPayload.#VALUES;
    const slice  = AsciiCodes.SLICE_LENGTH;
    const space  = Base64UrlPayload.#WHITESPACE;

    this.#reserve(((runs.length + 3) >> 2) * 3);

    const buffer   = this.#buffer;
    let   bits     = this.#bits;
    let   bitCount = this.#bitCount;
    let   at       = this.#length;
    let   count    = this.#digitCount;

    for (let start = 0; start < runs.length; start += slice) {
      const codes = AsciiCodes.of(
        runs, start, Math.min(start + slice, runs.length));

      for (let i = 0; i < codes.length; i++) {
        const v = values[codes[i]];

        if (v === space) {
          continue;
        }

        count++;
        bits      = (bits << 6) | v;
        bitCount += 6;

        if (bitCount >= 8) {
          bitCount -= 8;
          buffer[at++] = bits >> bitCount;
          bits &= (1 << bitCount) - 1;
        }
      }
    }

    this.#bits       = bits;
    this.#bitCount   = bitCount;
    this.#length     = at;
    this.#digitCount = count;
  }

  /**
   * Decodes a run of base64url digits, onto the bits carried from the runs
   * before it.
   *
   * @param {string} run The run.
   * @param {number} length Its length.
   */
  #decode(run, length) {
    // A long run's whole groups go through `Base64Url`, which uses the
    // host's decoder where there is one; the digits before them (to finish
    // a group the runs before began) and those after go one by one.
    if (length < Base64UrlPayload.#LONG_RUN) {
      this.#reserve(this.#byteCountOf(length));
      this.#decodeDigits(run, 0, length);
      return;
    }

    // Digits already counted, and whether they end a group, decide where
    // the whole groups of this run start.
    const before = (this.#digitCount - length) & 3;
    const start  = (before === 0) ? 0 : (4 - before);
    const end    = start + ((length - start) & ~3);

    // Room for the bytes of the digits before the groups (which finish a
    // group), of the groups (which go straight into the buffer), and of the
    // digits after.
    this.#reserve(this.#byteCountOf(length));
    this.#decodeDigits(run, 0, start);
    this.#length += Base64Url.decodeGroupsInto(
      run.slice(start, end), this.#buffer, this.#length);
    this.#decodeDigits(run, end, length);
  }

  /**
   * Gets how many bytes more digits make, after the bits carried from the
   * digits before them.
   *
   * @param {number} count How many more digits.
   * @returns {number} How many bytes they make.
   */
  #byteCountOf(count) {
    return Math.floor((this.#bitCount + (count * 6)) / 8);
  }

  /**
   * Decodes base64url digits of a run one by one.
   *
   * @param {string} run The run.
   * @param {number} start The index of the first digit.
   * @param {number} end The index just past the last.
   */
  #decodeDigits(run, start, end) {
    const values   = Base64UrlPayload.#VALUES;
    const buffer   = this.#buffer;
    let   bits     = this.#bits;
    let   bitCount = this.#bitCount;
    let   at       = this.#length;
    let   i        = start;

    // One digit at a time until the digits so far end a group (when no bits
    // are carried), then a group of four (three bytes) at a time, then one
    // at a time again.
    for (; (i < end) && ((bitCount !== 0) || ((end - i) < 4)); i++) {
      bits      = (bits << 6) | values[run.charCodeAt(i)];
      bitCount += 6;

      if (bitCount >= 8) {
        bitCount -= 8;
        buffer[at++] = bits >> bitCount;
        bits &= (1 << bitCount) - 1;
      }
    }

    for (; (end - i) >= 4; i += 4) {
      const group = (values[run.charCodeAt(i)] << 18)
        | (values[run.charCodeAt(i + 1)] << 12)
        | (values[run.charCodeAt(i + 2)] << 6)
        | values[run.charCodeAt(i + 3)];

      buffer[at]     = group >> 16;
      buffer[at + 1] = group >> 8;
      buffer[at + 2] = group;
      at += 3;
    }

    for (; i < end; i++) {
      bits      = (bits << 6) | values[run.charCodeAt(i)];
      bitCount += 6;

      if (bitCount >= 8) {
        bitCount -= 8;
        buffer[at++] = bits >> bitCount;
        bits &= (1 << bitCount) - 1;
      }
    }

    this.#bits     = bits;
    this.#bitCount = bitCount;
    this.#length   = at;
  }


  /**
   * Makes sure the buffer has room for more bytes, growing it by doubling.
   *
   * @param {number} count How many more bytes.
   */
  #reserve(count) {
    const needed = this.#length + count;

    if (needed <= this.#buffer.length) {
      return;
    }

    const grown = new Uint8Array(Math.max(needed, this.#buffer.length * 2));

    grown.set(this.bytes);
    this.#buffer = grown;
  }

  //
  // Static members
  //

  /**
   * @type {Uint8Array} The buffer an instance starts with, which has room
   * for nothing, and so is never written: the first run's bytes go into a
   * buffer of their own, just big enough.
   */
  static #NO_BYTES = new Uint8Array(0);

  /**
   * @type {number} The fewest digits in a run that {@link #decode} decodes
   * through `Base64Url` rather than one by one: about where the extra copy
   * that takes costs less than it saves.
   */
  static #LONG_RUN = 256;

  /**
   * @type {RegExp} Matcher for a character of a run that is not a base64url
   * digit.
   */
  static #OTHER_REGEX = /[+/=]/;

  /** @type {RegExp} Matcher for a standard-base64 character. */
  static #STANDARD_REGEX = /[+/]/;

  /**
   * @type {number} The value in {@link #VALUES} of a whitespace character.
   * (First, because the table is made with it.)
   */
  static #WHITESPACE = 0xff;

  /**
   * @type {Uint8Array} The value of each base64url digit, by character code,
   * for codes below 128 (the digits being known valid where it is read), and
   * {@link #WHITESPACE} for whitespace.
   */
  static #VALUES = Uint8Array.from({ length: 128 }, (_unused, c) => {
    const char = String.fromCharCode(c);

    return ' \t\n\r'.includes(char)
      ? Base64UrlPayload.#WHITESPACE
      : Math.max(0,
        'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
          .indexOf(char));
  });

  static {
    Object.freeze(this);
  }
}
