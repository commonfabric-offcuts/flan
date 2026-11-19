import { FabrivalArgumentError, FabrivalSyntaxError } from '@this/error';

import { Utf8Problem } from '#x/Utf8Problem';

/**
 * Incremental strict UTF-8 decoder: takes bytes in chunks of any size, in
 * order, and yields the text they decode to as each chunk arrives, holding
 * back only the bytes of a sequence that a chunk boundary splits until the
 * rest of it comes. The rule is exactly the well-formed byte sequences of the
 * Unicode Standard (no overlong forms, no surrogate code points, nothing past
 * `U+10FFFF`, no truncated sequences, no stray continuation bytes), the
 * byte-level rule of the FVAL1 manual chapter's "Text encoding" section, and an
 * invalid sequence is an error, never a replacement character. The error
 * locates the sequence by byte offset, line, and column, counted across
 * chunks exactly as a decode of the whole would count them.
 *
 * {@link Utf8Decoder#decode} takes each chunk, and {@link Utf8Decoder#finish}
 * ends the input, which is when a sequence still waiting for its remaining
 * bytes becomes an error.
 *
 * **Speed.** The rule is implemented here, by {@link #sequenceLength}, and this
 * class's own scan is what finds and locates a problem. Where the host has the
 * Encoding Standard's `TextDecoder` (every browser, Node, and Deno), we first
 * decode a chunk with it, in its `fatal` mode, which applies the same rule (the
 * WHATWG UTF-8 decoder, on which {@link #sequenceLength} is based) many times
 * faster; only if it throws for the bytes do we run the scan, to report the
 * problem exactly as it would have anyway. So `TextDecoder` is an optional,
 * detected acceleration (as the coding guidelines' "Runtime neutrality"
 * allows): without it, the scan decodes everything.
 */
export class Utf8Decoder {
  /** @type {?string} The path (or other designation) of the source, if any. */
  #path;

  /**
   * @type {Uint8Array} The bytes of a sequence that the last chunk ended in
   * the middle of, awaiting the rest; empty when the last chunk ended on a
   * sequence boundary.
   */
  #pending = new Uint8Array(0);

  /** @type {number} The byte offset of the first pending byte. */
  #offset = 0;

  /** @type {number} The 1-based line at the first pending byte. */
  #line = 1;

  /** @type {number} The 1-based column at the first pending byte. */
  #column = 1;

  /** @type {boolean} Whether {@link #finish} has been called. */
  #finished = false;

  /**
   * @type {boolean} Whether to use the host's decoder when there is one
   * (always, but for unit tests of the scan).
   */
  #useHost = true;

  /**
   * Constructs an instance.
   *
   * @param {?string} [path] The file path or other designation of the
   *   source, for the error's location; `null` if it has none.
   */
  constructor(path = null) {
    if ((path !== null) && (typeof path !== 'string')) {
      throw FabrivalArgumentError.mustBeOneOf('path', ['string', 'null']);
    }

    this.#path = path;
  }

  //
  // Instance members
  //

  /**
   * @returns {number} How many bytes have been decoded into text so far: the
   * offset of the first byte, if any, still awaiting the rest of its
   * sequence.
   */
  get byteOffset() {
    return this.#offset;
  }

  /**
   * @returns {{ path: ?string, line: number, column: number }} The location
   * just past the text decoded so far, per the manual's errors page: lines
   * are separated by `\n` alone, and a column counts code points.
   */
  get location() {
    return { path: this.#path, line: this.#line, column: this.#column };
  }

  /**
   * Decodes the next chunk of bytes.
   *
   * @param {Uint8Array} chunk The bytes.
   * @returns {string} The text of every sequence completed by this chunk,
   *   possibly empty.
   * @throws {FabrivalSyntaxError} Thrown if the bytes so far hold a
   *   sequence that is not well-formed UTF-8.
   * @throws {FabrivalArgumentError} Thrown if `chunk` is not a `Uint8Array`,
   *   or the decoder is finished.
   */
  decode(chunk) {
    if (!(chunk instanceof Uint8Array)) {
      throw FabrivalArgumentError.mustBe('chunk', 'Uint8Array');
    } else if (this.#finished) {
      throw FabrivalArgumentError.decoderFinished();
    }

    return this.#decodeElseThrow(chunk, false);
  }

  /**
   * Ends the input. A sequence still awaiting bytes is an error.
   *
   * @returns {string} The remaining text, which is always empty; the return
   *   is for symmetry with {@link #decode}, so that a caller can concatenate
   *   the results of every call.
   * @throws {FabrivalSyntaxError} Thrown if the input ended in the middle of
   *   a sequence.
   * @throws {FabrivalArgumentError} Thrown if the decoder is already
   *   finished.
   */
  finish() {
    if (this.#finished) {
      throw FabrivalArgumentError.decoderFinished();
    }

    this.#finished = true;

    return this.#decodeElseThrow(Utf8Decoder.#NO_BYTES, true);
  }

  /**
   * Stops this instance from using the host's decoder, so that unit tests
   * can check the scan's decoding against it.
   *
   * @returns {Utf8Decoder} This instance.
   */
  _testing_withoutHostDecoder() {
    this.#useHost = false;
    return this;
  }

  /**
   * Decodes a chunk, throwing the syntax error for a problem.
   *
   * @param {Uint8Array} chunk The bytes.
   * @param {boolean} final Whether this is the end of the input.
   * @returns {string} The decoded text.
   */
  #decodeElseThrow(chunk, final) {
    const fast = this.#decodeFast(chunk, final);

    if (fast !== null) {
      return fast;
    }

    const result = this.#scan(chunk, final, true);

    if (result instanceof Utf8Problem) {
      throw FabrivalSyntaxError.invalidUtf8(result.offset, {
        path:   this.#path,
        line:   result.line,
        column: result.column
      });
    }

    return result;
  }

  /**
   * Decodes the pending bytes plus a chunk with the host's `TextDecoder`, if
   * there is one and the bytes are well-formed, holding back a sequence that
   * the chunk ends in the middle of (unless this is the end of the input),
   * exactly as {@link #scan} would. We then count the line and column from
   * the decoded text.
   *
   * @param {Uint8Array} chunk The bytes.
   * @param {boolean} final Whether this is the end of the input.
   * @returns {?string} The text, or `null` if there is no `TextDecoder` or it
   *   throws for the bytes, in which case nothing has changed.
   */
  #decodeFast(chunk, final) {
    const decoder = Utf8Decoder.#FATAL_DECODER;

    if ((decoder === null) || !this.#useHost) {
      return null;
    }

    const bytes = (this.#pending.length === 0)
      ? chunk
      : Utf8Decoder.#concat(this.#pending, chunk);
    const end   = final ? bytes.length : Utf8Decoder.#completeLength(bytes);
    let   text;

    try {
      text = decoder.decode(bytes.subarray(0, end));
    } catch {
      // Not well-formed. The scan will say where.
      return null;
    }

    // The chunk is the caller's buffer, which it may reuse, so we keep a
    // copy.
    this.#pending = (end === bytes.length)
      ? Utf8Decoder.#NO_BYTES
      : bytes.slice(end);
    this.#offset += end;
    this.#countThrough(text);

    return text;
  }

  /**
   * Advances the line and column over decoded text, as {@link #scan} counts
   * them: a newline starts a line, and every other code point is a column.
   *
   * @param {string} text The text, which is well-formed (every surrogate is
   *   half of a pair).
   */
  #countThrough(text) {
    let newlines = 0;

    for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) {
      newlines++;
    }

    // The code points after the last newline: the code units, less one for
    // each pair, found by its high half.
    const highs     = Utf8Decoder.#HIGH_SURROGATE_REGEX;
    const lineStart = text.lastIndexOf('\n') + 1;
    let   columns   = text.length - lineStart;

    for (highs.lastIndex = lineStart; highs.test(text); columns--) {
      // The test is the work.
    }

    this.#line  += newlines;
    this.#column = ((newlines === 0) ? this.#column : 1) + columns;
  }

  /**
   * Scans the pending bytes plus a chunk, decoding as it goes if asked,
   * stopping at the first invalid sequence, or at the start of a sequence
   * which the chunk ends in the middle of (which then becomes the pending
   * bytes, unless this is the end of the input, in which case it is a
   * problem).
   *
   * @param {Uint8Array} chunk The bytes.
   * @param {boolean} final Whether this is the end of the input.
   * @param {boolean} wantText Whether to produce the decoded text.
   * @returns {string|Utf8Problem} The text (`''` when not wanted), or the
   *   problem.
   */
  #scan(chunk, final, wantText) {
    const bytes = (this.#pending.length === 0)
      ? chunk
      : Utf8Decoder.#concat(this.#pending, chunk);
    const parts = [];
    let   codePoints = [];
    let   line       = this.#line;
    let   column     = this.#column;
    let   at         = 0;

    const flush = () => {
      if (codePoints.length !== 0) {
        parts.push(String.fromCodePoint(...codePoints));
        codePoints = [];
      }
    };

    while (at < bytes.length) {
      const length = Utf8Decoder.#sequenceLength(bytes, at);

      if (length < 0) {
        // Well-formed so far but incomplete: wait for more, unless there is
        // no more.
        if (!final) {
          break;
        }
        return new Utf8Problem(this.#offset + at, line, column);
      } else if (length === 0) {
        return new Utf8Problem(this.#offset + at, line, column);
      }

      const codePoint = Utf8Decoder.#codePointAt(bytes, at, length);

      if (wantText) {
        codePoints.push(codePoint);
        if (codePoints.length >= Utf8Decoder.#CODE_POINTS_PER_PART) {
          flush();
        }
      }

      if (codePoint === 0x0a) {
        line++;
        column = 1;
      } else {
        column++;
      }

      at += length;
    }

    flush();

    // The chunk is the caller's buffer, which it may reuse, so we keep a
    // copy.
    this.#pending = (at === bytes.length)
      ? Utf8Decoder.#NO_BYTES
      : bytes.slice(at);
    this.#offset += at;
    this.#line    = line;
    this.#column  = column;

    return parts.join('');
  }


  //
  // Static members
  //

  /** @type {RegExp} Global matcher for a high surrogate. */
  static #HIGH_SURROGATE_REGEX = /[\ud800-\udbff]/g;

  /** @type {Uint8Array} The empty byte array. */
  static #NO_BYTES = new Uint8Array(0);

  /**
   * @type {?{ decode: function(Uint8Array): string }} The host's strict UTF-8
   * decoder, a `TextDecoder` in its `fatal` mode (which throws on a byte
   * sequence that is not well-formed) that keeps a byte order mark as text,
   * as {@link #scan} does; or `null` if the host has none.
   */
  static #FATAL_DECODER = (typeof globalThis.TextDecoder === 'function')
    ? new globalThis.TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    : null;

  /**
   * @type {number} How many code points to decode before joining them into
   * a string, which keeps `String.fromCodePoint()` argument lists bounded.
   */
  static #CODE_POINTS_PER_PART = 4096;

  /**
   * Finds the first invalid UTF-8 sequence in bytes taken as a whole input,
   * if any.
   *
   * @param {Uint8Array} bytes The bytes.
   * @returns {?Utf8Problem} The problem, or `null` if the bytes are
   *   well-formed.
   */
  static problemOf(bytes) {
    if (!(bytes instanceof Uint8Array)) {
      throw FabrivalArgumentError.mustBe('bytes', 'Uint8Array');
    }

    const result = new Utf8Decoder().#scan(bytes, true, false);

    return (result instanceof Utf8Problem) ? result : null;
  }

  /**
   * Finds how many of the bytes form complete sequences, as far as can be
   * told from their end: all of them, unless they end in the first bytes of
   * a sequence that is well-formed so far (which {@link #sequenceLength}
   * indicates by a negative length), in which case we hold those back. We
   * do not hold back bytes that are not well-formed, so a decoder of the
   * rest finds them.
   *
   * @param {Uint8Array} bytes The bytes.
   * @returns {number} The length of the complete part.
   */
  static #completeLength(bytes) {
    const length = bytes.length;
    let   lead   = length - 1;

    // A sequence is at most four bytes: a lead and continuation bytes
    // (`10xxxxxx`).
    while ((lead > 0) && (lead > (length - 4))
        && ((bytes[lead] & 0xc0) === 0x80)) {
      lead--;
    }

    return ((lead >= 0) && (Utf8Decoder.#sequenceLength(bytes, lead) < 0))
      ? lead
      : length;
  }

  /**
   * Concatenates two byte arrays.
   *
   * @param {Uint8Array} first The first.
   * @param {Uint8Array} second The second.
   * @returns {Uint8Array} The concatenation.
   */
  static #concat(first, second) {
    const result = new Uint8Array(first.length + second.length);

    result.set(first, 0);
    result.set(second, first.length);

    return result;
  }

  /**
   * Classifies the UTF-8 sequence starting at a byte offset: its length when
   * it is complete and well-formed; the negation of its expected length when
   * the bytes end before it does but are well-formed as far as they go; or
   * `0` when no well-formed sequence starts there. The byte ranges are those
   * of Table 3-7, Well-Formed UTF-8 Byte Sequences, in section 3.9 of the
   * Unicode Standard. Based on the UTF-8 decoder algorithm of the WHATWG
   * Encoding Standard (<https://encoding.spec.whatwg.org/#utf-8-decoder>),
   * which applies those ranges as a lower and an upper boundary that the lead
   * byte narrows; this method classifies a whole sequence at once rather than
   * decoding byte by byte.
   *
   * @param {Uint8Array} bytes The bytes.
   * @param {number} at The offset.
   * @returns {number} The sequence length, `1` through `4`; `-2` through
   *   `-4` for an incomplete sequence; or `0`.
   */
  static #sequenceLength(bytes, at) {
    const lead = bytes[at];
    let   expected;
    let   low  = 0x80;
    let   high = 0xbf;

    // The second byte's range depends on the lead byte, for the forms where
    // the plain continuation range would admit an overlong form, a surrogate,
    // or a code point past `U+10FFFF`.
    if (lead <= 0x7f) {
      return 1;
    } else if ((lead >= 0xc2) && (lead <= 0xdf)) {
      expected = 2;
    } else if (lead === 0xe0) {
      expected = 3;
      low      = 0xa0;
    } else if (((lead >= 0xe1) && (lead <= 0xec))
        || (lead === 0xee) || (lead === 0xef)) {
      expected = 3;
    } else if (lead === 0xed) {
      expected = 3;
      high     = 0x9f;
    } else if (lead === 0xf0) {
      expected = 4;
      low      = 0x90;
    } else if ((lead >= 0xf1) && (lead <= 0xf3)) {
      expected = 4;
    } else if (lead === 0xf4) {
      expected = 4;
      high     = 0x8f;
    } else {
      return 0;
    }

    for (let i = 1; i < expected; i++) {
      if ((at + i) >= bytes.length) {
        return -expected;
      }

      const b = bytes[at + i];

      if ((b < low) || (b > high)) {
        return 0;
      }

      low  = 0x80;
      high = 0xbf;
    }

    return expected;
  }

  /**
   * Gets the code point of a well-formed sequence.
   *
   * @param {Uint8Array} bytes The bytes.
   * @param {number} at The offset of the sequence.
   * @param {number} length Its length, from {@link #sequenceLength}.
   * @returns {number} The code point.
   */
  static #codePointAt(bytes, at, length) {
    const lead = bytes[at];

    switch (length) {
      case 1: return lead;
      case 2: return ((lead & 0x1f) << 6) | (bytes[at + 1] & 0x3f);
      case 3: return ((lead & 0x0f) << 12) | ((bytes[at + 1] & 0x3f) << 6)
        | (bytes[at + 2] & 0x3f);
      default: return ((lead & 0x07) << 18) | ((bytes[at + 1] & 0x3f) << 12)
        | ((bytes[at + 2] & 0x3f) << 6) | (bytes[at + 3] & 0x3f);
    }
  }

  static {
    Object.freeze(this);
  }
}
