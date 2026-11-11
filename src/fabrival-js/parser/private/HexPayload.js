import { Hex } from '@this/util';

import { AsciiCodes } from '#p/AsciiCodes';

/**
 * The hex digits of a hash form's payload, after its `0x` marker, decoded
 * run by run as the parser reads them. The digits are taken together, so a
 * run of an odd number of them leaves a digit over, which pairs with the
 * first digit of the next run. The bytes go into a buffer that grows as it
 * fills, and no text is gathered, so a payload costs memory in proportion to
 * its bytes however many runs it is written in. The digits as they were
 * written, which an error may quote, can still be had ({@link #digits}):
 * they are the bytes' digits and the digit over, in the case each was
 * written in, of which a record is kept only once a digit is uppercase.
 *
 * Like a `CharStream`, an instance is a stateful accumulator, not a piece of
 * data, so it is not frozen.
 */
export class HexPayload {
  /** @type {Uint8Array} The bytes so far, at the start of the buffer. */
  #buffer;

  /** @type {number} How many bytes so far. */
  #length = 0;

  /**
   * @type {number} The value of the digit over, which awaits the digit that
   * pairs with it, or `-1` if there is none.
   */
  #over = -1;

  /** @type {number} How many digits so far. */
  #digitCount = 0;

  /**
   * @type {?Uint8Array} Which digits so far are uppercase, a bit per digit
   * (the low bit of the first byte for the first digit), or `null` if none
   * is.
   */
  #uppercase = null;

  /**
   * Constructs an instance, with no digits.
   */
  constructor() {
    this.#buffer = HexPayload.#NO_BYTES;
  }

  /**
   * @returns {Uint8Array} The bytes so far, not counting a digit over: the
   * buffer, or a view of its start, valid until the next {@link #add}, and
   * not to be changed. The buffer is this instance's own (but for the empty
   * one every instance starts with), so a caller done with the instance may
   * take it over, as `FabricBytes.dangerouslyAdoptBytes()` does.
   */
  get bytes() {
    // A buffer just big enough is the bytes as it is; making a view of part
    // of one costs more than the decoding of a short payload.
    return (this.#length === this.#buffer.length)
      ? this.#buffer
      : this.#buffer.subarray(0, this.#length);
  }

  /** @returns {number} How many digits so far. */
  get digitCount() {
    return this.#digitCount;
  }

  /**
   * @returns {string} The digits so far, taken together, as they were
   * written. Made anew on each call, in time in proportion to their number,
   * so it is meant for errors only.
   */
  get digits() {
    const lower = Hex.encode(this.bytes)
      + ((this.#over === -1) ? '' : this.#over.toString(16));

    return (this.#uppercase === null) ? lower : this.#cased(lower);
  }

  /**
   * Indicates whether a digit over awaits its pair: whether the count of
   * digits so far is odd.
   *
   * @returns {boolean} `true` iff so.
   */
  get hasDigitOver() {
    return this.#over !== -1;
  }

  /**
   * Adds a run of digits. A run with a character that is not a hex digit is
   * refused, and the instance is not to be used after that: some of the
   * run's digits may have been added.
   *
   * @param {string} run The run.
   * @returns {boolean} `true` if the run is hex digits and was added, or
   *   `false` if not.
   */
  add(run) {
    const length = run.length;

    // A long run's even part goes through `Hex`, which uses the host's
    // decoder where there is one; the digit before it (to pair with one
    // over) and the digit after it (if one is left over) go one by one.
    if (length < HexPayload.#LONG_RUN) {
      // Just the bytes the digits make, with any digit over.
      this.#reserve((length + ((this.#over === -1) ? 0 : 1)) >> 1);
      return this.#addDigits(run, 0, length);
    }

    const start = (this.#over === -1) ? 0 : 1;
    const end   = start + ((length - start) & ~1);

    this.#reserve(start);

    if (!this.#addDigits(run, 0, start)) {
      return false;
    }

    const bytes = Hex.decodeOrNull(run.slice(start, end));

    if (bytes === null) {
      return false;
    }

    this.#append(bytes);

    if (HexPayload.#UPPERCASE_REGEX.test(run)) {
      this.#markUppercase(run, start, end);
    }

    this.#digitCount += end - start;

    return this.#addDigits(run, end, length);
  }

  /**
   * Adds runs of digits with whitespace between them (and perhaps before
   * and after), as a `hexRuns` token holds them: each character is a hex
   * digit or whitespace.
   *
   * @param {string} runs The runs.
   */
  addRuns(runs) {
    const values = HexPayload.#VALUES;
    const slice  = AsciiCodes.SLICE_LENGTH;
    const space  = HexPayload.#WHITESPACE;

    this.#reserve((runs.length + 1) >> 1);

    const buffer = this.#buffer;
    let   over   = this.#over;
    let   at     = this.#length;
    let   count  = this.#digitCount;

    for (let start = 0; start < runs.length; start += slice) {
      const codes  = AsciiCodes.of(
        runs, start, Math.min(start + slice, runs.length));
      const length = codes.length;

      // Two digits at a step where two come together, as they nearly always
      // do, and one at a step otherwise.
      for (let i = 0; i < length;) {
        const v0 = values[codes[i]];

        if (v0 === space) {
          i++;
          continue;
        }

        const v1 = ((i + 1) < length) ? values[codes[i + 1]] : space;

        if (v1 === space) {
          if (v0 >= 16) {
            this.#markUppercaseAt(count);
          }

          if (over === -1) {
            over = v0 & 15;
          } else {
            buffer[at++] = (over << 4) | (v0 & 15);
            over = -1;
          }

          count++;
          i += 2;
          continue;
        }

        if ((v0 | v1) >= 16) {
          if (v0 >= 16) {
            this.#markUppercaseAt(count);
          }
          if (v1 >= 16) {
            this.#markUppercaseAt(count + 1);
          }
        }

        if (over === -1) {
          buffer[at++] = ((v0 & 15) << 4) | (v1 & 15);
        } else {
          buffer[at++] = (over << 4) | (v0 & 15);
          over = v1 & 15;
        }

        count += 2;
        i     += 2;
      }
    }

    this.#over       = over;
    this.#length     = at;
    this.#digitCount = count;
  }

  /**
   * Adds digits of a run one by one.
   *
   * @param {string} run The run.
   * @param {number} start The index of the first digit to add.
   * @param {number} end The index just past the last.
   * @returns {boolean} `true` if they are hex digits, or `false` if not.
   */
  #addDigits(run, start, end) {
    const values = HexPayload.#VALUES;
    const buffer = this.#buffer;
    let   over   = this.#over;
    let   at     = this.#length;

    for (let i = start; i < end; i++) {
      const c = run.charCodeAt(i);
      const v = (c < 128) ? values[c] : HexPayload.#INVALID;

      if (v >= HexPayload.#WHITESPACE) {
        return false;
      } else if (v >= 16) {
        this.#markUppercaseAt(this.#digitCount + (i - start));
      }

      if (over === -1) {
        over = v & 15;
      } else {
        buffer[at++] = (over << 4) | (v & 15);
        over = -1;
      }
    }

    this.#over        = over;
    this.#length      = at;
    this.#digitCount += end - start;

    return true;
  }

  /**
   * Gets the digits so far as they were written, from their lowercase form,
   * given that some are uppercase. A slice of digits all in one case is
   * converted as a whole, and a slice of both, digit by digit.
   *
   * @param {string} lower The digits, lowercase.
   * @returns {string} The digits as they were written.
   */
  #cased(lower) {
    const uppercase = /** @type {Uint8Array} */ (this.#uppercase);
    const slice     = HexPayload.#CASE_SLICE;
    const parts     = [];

    for (let start = 0; start < lower.length; start += slice) {
      const end   = Math.min(start + slice, lower.length);
      const piece = lower.slice(start, end);
      let   count = 0;

      for (let i = start; i < end; i++) {
        count += (uppercase[i >> 3] >> (i & 7)) & 1;
      }

      if (count === 0) {
        parts.push(piece);
      } else if (count === (end - start)) {
        parts.push(piece.toUpperCase());
      } else {
        const codes = [];

        // Only the letters `a` through `f` are marked, each 32 above its
        // uppercase form.
        for (let i = start; i < end; i++) {
          const upper = (uppercase[i >> 3] >> (i & 7)) & 1;

          codes.push(lower.charCodeAt(i) - (upper * 32));
        }

        parts.push(String.fromCharCode.apply(null, codes));
      }
    }

    return parts.join('');
  }

  /**
   * Records which digits of part of a run are uppercase.
   *
   * @param {string} run The run.
   * @param {number} start The index of the first digit, which is digit
   *   number {@link #digitCount} of the payload.
   * @param {number} end The index just past the last.
   */
  #markUppercase(run, start, end) {
    for (let i = start; i < end; i++) {
      const c = run.charCodeAt(i);

      // `A` through `F`.
      if ((c >= 0x41) && (c <= 0x46)) {
        this.#markUppercaseAt(this.#digitCount + (i - start));
      }
    }
  }

  /**
   * Records that a digit is uppercase.
   *
   * @param {number} index The digit's index in the payload.
   */
  #markUppercaseAt(index) {
    let uppercase = this.#uppercase;

    // A bit for each digit the buffer has room for, and at least for this
    // one.
    if ((uppercase === null) || ((index >> 3) >= uppercase.length)) {
      const grown = new Uint8Array(Math.max(
        (index >> 3) + 1,
        (this.#buffer.length + 3) >> 2,
        (uppercase?.length ?? 0) * 2));

      if (uppercase !== null) {
        grown.set(uppercase);
      }

      uppercase       = grown;
      this.#uppercase = grown;
    }

    uppercase[index >> 3] |= 1 << (index & 7);
  }

  /**
   * Appends decoded bytes. With none before them, the bytes become the
   * buffer, uncopied.
   *
   * @param {Uint8Array} bytes The bytes, which this instance may keep.
   */
  #append(bytes) {
    if (this.#length === 0) {
      this.#buffer = bytes;
    } else {
      this.#reserve(bytes.length);
      this.#buffer.set(bytes, this.#length);
    }

    this.#length += bytes.length;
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
   * @type {number} The value in {@link #VALUES} of a character that is not
   * a hex digit. (First, because the table is made with it.)
   */
  static #INVALID = 0xff;

  /**
   * @type {number} The value in {@link #VALUES} of a whitespace character.
   * (First, because the table is made with it.)
   */
  static #WHITESPACE = 0xfe;

  /**
   * @type {number} How many digits {@link #cased} converts at a time.
   */
  static #CASE_SLICE = 4096;

  /**
   * @type {Uint8Array} The buffer an instance starts with, which has room
   * for nothing, and so is never written: the first run's bytes go into a
   * buffer of their own, just big enough.
   */
  static #NO_BYTES = new Uint8Array(0);

  /**
   * @type {number} The fewest digits in a run that {@link #add} decodes
   * through `Hex` rather than one by one: about where the extra copy that
   * takes costs less than it saves.
   */
  static #LONG_RUN = 256;

  /** @type {RegExp} Matcher for an uppercase hex digit. */
  static #UPPERCASE_REGEX = /[A-F]/;

  /**
   * @type {Uint8Array} The value of each hex digit by character code, for
   * codes below 128: the digit's value for `0` through `9` and `a` through
   * `f`, 16 more than that for `A` through `F`, {@link #WHITESPACE} for
   * whitespace, and {@link #INVALID} for the other codes.
   */
  static #VALUES = Uint8Array.from({ length: 128 }, (_unused, c) => {
    const index = '0123456789abcdefABCDEF'.indexOf(String.fromCharCode(c));

    if (index === -1) {
      return ' \t\n\r'.includes(String.fromCharCode(c))
        ? HexPayload.#WHITESPACE
        : HexPayload.#INVALID;
    }

    return (index < 16) ? index : (index + 10);
  });

  static {
    Object.freeze(this);
  }
}
