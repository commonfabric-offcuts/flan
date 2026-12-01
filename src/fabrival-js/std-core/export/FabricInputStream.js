import { Fval1Parser } from '@this/codec-fval1';
import { Fvj1Parser } from '@this/codec-fvj1';
import { JsonParser, JsoncParser } from '@this/codec-json';
import {
  BaseFabricValue, FabricBlob, FabricClass, FabricInt, FabricObject,
  FabricString
} from '@this/data-model';
import {
  FabrivalArgumentError, FabrivalError, FabrivalRuntimeError,
  FabrivalSyntaxError
} from '@this/error';
import { StringUtil, Utf8Decoder } from '@this/util';

import { ByteTally } from '#p/ByteTally';
import { ReadOptions } from '#p/ReadOptions';

/** @typedef {import('@this/data-model').FabricIota} FabricIota */

/**
 * @typedef {{ read: (buffer: Uint8Array) => number, close?: () => void }}
 * ByteSource Where an input stream's bytes come from, which whatever makes
 * the stream supplies: `read()` reads some bytes into the buffer, waiting
 * until there are some, and gives how many, `0` meaning the input has
 * ended; and, optionally, `close()` closes it, when the program closes the
 * stream. (A host's open input, such as a tool's `openSource()` gives, is
 * one.) A `read()` which
 * throws, as a host's does for an I/O error, fails the stream's read with a
 * runtime error which gives the message of what it threw: for a tool's
 * input, the host's error code, such as `EIO`.
 */

/**
 * An input stream, per the manual's runtime chapter: an object which is a
 * place to read from, such as the standard input. It is a value of type
 * `object`, of the class which has the methods `readByte`, `readBytes`,
 * `readAll`, and `readValue`. Where the bytes come from is its source, which
 * whatever made the stream supplied. Every read waits until its bytes are
 * there or the input has ended, and the end of the input is no value.
 *
 * The stream reads from its source in blocks and keeps what it has read but
 * not yet handed out, so that every read starts where the last one stopped,
 * whichever method made it. `readValue` decodes the text of a value from
 * those bytes, and takes the bytes of what it consumed (the text before the
 * value which the format skips, and the value), counted from the length of
 * that text as UTF-8, leaving the rest for the next read.
 *
 * The stream counts lines and columns over the bytes taken by every read,
 * so that a syntax error in a value read is located in the input as a whole
 * (see {@link ByteTally}). It counts lazily: bytes when they are let go of,
 * or when a value read starts, and not at every read.
 */
export class FabricInputStream extends FabricObject {
  /** @type {ByteSource} Where the bytes come from. */
  #source;

  /**
   * @type {Uint8Array} Where bytes read from the source are kept until they
   * are handed out: those from {@link #start} up to {@link #end}. It grows by
   * doubling, so that reading a long input costs time in proportion to it.
   */
  #buffer = new Uint8Array(0);

  /** @type {number} Where the bytes not yet handed out start. */
  #start = 0;

  /** @type {number} Where the bytes read so far end. */
  #end = 0;

  /** @type {boolean} Whether the source has said its input has ended. */
  #ended = false;

  /** @type {boolean} Whether the program has closed the stream. */
  #closed = false;

  /**
   * @type {number} How many bytes of the input came before the buffer's
   * start, and have been let go of.
   */
  #discarded = 0;

  /** @type {ByteTally} The lines and columns, through {@link #counted}. */
  #tally = new ByteTally();

  /**
   * @type {number} Where in the buffer the bytes {@link #tally} has not
   * counted start, at or before {@link #start}.
   */
  #counted = 0;

  /**
   * @type {boolean} Whether a `-separated` string read would give a string at
   * the end of the input: at its start (an empty input is one empty string)
   * and just after such a read has taken a separator (a separator ends a
   * final empty string), with nothing taken since.
   */
  #atStringStart = true;

  /**
   * Constructs an instance.
   *
   * @param {FabricIota} iota The stream's `iota`.
   * @param {ByteSource} source Where the bytes come from.
   */
  constructor(iota, source) {
    super(iota);

    if (typeof source?.read !== 'function') {
      throw FabrivalArgumentError.mustBe('source', 'ByteSource');
    }

    this.#source = source;
  }

  //
  // Instance members
  //

  /** @returns {boolean} Whether the stream is closed. */
  get closed() {
    return this.#closed;
  }

  /**
   * Closes the stream, as the host does at the end of a program, which is
   * what the model method `close` does too: what was read but not handed
   * out is let go of, and the source is closed, if it can be. Closing a
   * closed stream does nothing.
   */
  close() {
    if (!this.#closed) {
      this.#closed = true;
      this.#buffer = new Uint8Array(0);
      this.#start  = 0;
      this.#end    = 0;
      this.#source.close?.();
    }
  }

  /**
   * Applies the model method `close`: closes the stream, after which a read
   * of it is an error. Closing a closed stream does nothing.
   *
   * @returns {null} No value.
   */
  _model_close() {
    this.close();
    return null;
  }

  /**
   * Applies the model method `readAll`: reads the rest of the input.
   *
   * @returns {FabricBlob} The bytes, possibly none.
   */
  _model_readAll() {
    this.#checkOpen();
    while (this.#fill(this.#available + 1)) {
      // Keep reading.
    }

    return this.#take(this.#available);
  }

  /**
   * Applies the model method `readByte`: reads the next byte.
   *
   * @returns {?FabricInt} The byte, or `null` (no value) at the end of the
   *   input.
   */
  _model_readByte() {
    this.#checkOpen();
    if (!this.#fill(1)) {
      return null;
    }

    const byte = this.#buffer[this.#start];

    this.#consume(1);

    return FabricInt.from(byte);
  }

  /**
   * Applies the model method `readBytes`: reads up to a count of bytes,
   * fewer only at the end of the input. A count of `0` gives an empty
   * `blob` without reading.
   *
   * @param {BaseFabricValue} count The count, an `int` at least `0`.
   * @returns {?FabricBlob} The bytes, or `null` (no value) if the input has
   *   already ended.
   * @throws {FabrivalRuntimeError} Thrown if the count is not an `int`, or is
   *   negative.
   */
  _model_readBytes(count) {
    // A program's value, so checked: what it is is not known by construction.
    if (!(count instanceof FabricInt)) {
      throw FabrivalRuntimeError.methodArgumentType(
        'readBytes', 1, 'int', count.typeName);
    }

    this.#checkOpen();

    const wanted = count.value;

    if (wanted < 0n) {
      throw FabrivalRuntimeError.methodArgumentNegative('readBytes', 1, wanted);
    } else if (wanted === 0n) {
      return new FabricBlob(new Uint8Array(0));
    }

    // Read until there are enough, or the input ends. A count beyond what
    // any input holds just reads to the end.
    const limit = (wanted > BigInt(Number.MAX_SAFE_INTEGER))
      ? Number.MAX_SAFE_INTEGER
      : Number(wanted);

    this.#fill(limit);

    if (this.#available === 0) {
      return null;
    }

    return this.#take(Math.min(limit, this.#available));
  }

  /**
   * Applies the model method `readValue`: reads the next value, in the
   * format the options give ({@link ReadOptions.fromOptions}), or FVAL1 with
   * none. For a value format, that is the text the format skips before a
   * value (whitespace, and comments where it has them) and the value, and
   * nothing after it; for `string`, the text up to the next separator or
   * terminator (or the end), and that. With `toEnd`, it is the whole rest of
   * the input, as one value.
   *
   * @param {?BaseFabricValue} [options] The options, a `record` value; an
   *   optional argument (see `_prot_optionalArguments()`).
   * @returns {?BaseFabricValue} The value, or `null` (no value) if the input
   *   has none left (never, with `toEnd`).
   * @throws {FabrivalRuntimeError} Thrown if the options are not as
   *   described.
   * @throws {FabrivalSyntaxError} Thrown if the input is not well-formed in
   *   the format, located in the input as a whole.
   */
  _model_readValue(options = null) {
    let format = ReadOptions.DEFAULT;

    if (options !== null) {
      BaseFabricValue.mustBeValue(options);

      if (options.typeName !== 'record') {
        throw FabrivalRuntimeError.methodArgumentType(
          'readValue', 1, 'record', options.typeName);
      }

      format = ReadOptions.fromOptions(options);
    }

    this.#checkOpen();

    if (format.toEnd) {
      return this.#readToEnd(format);
    }

    return format.isString
      ? this.#readString(format)
      : this.#readParsed(format);
  }

  /** @returns {number} How many bytes are read and not yet handed out. */
  get #available() {
    return this.#end - this.#start;
  }

  /**
   * Gets some of the bytes not yet handed out, as a view of the buffer, valid
   * until the stream next reads from its source.
   *
   * @param {number} from Where they start, counting from the first byte not
   *   yet handed out.
   * @param {number} to Where they end, likewise.
   * @returns {Uint8Array} The bytes.
   */
  #bytesAt(from, to) {
    return this.#buffer.subarray(this.#start + from, this.#start + to);
  }

  /**
   * Takes bytes, which then count as handed out.
   *
   * @param {number} count How many, at most {@link #available}.
   */
  #consume(count) {
    this.#start += count;

    if (count !== 0) {
      this.#atStringStart = false;
    }
  }

  /**
   * Decodes the first bytes not yet handed out as UTF-8 text, as one string.
   *
   * @param {number} count How many bytes.
   * @returns {string} The text.
   * @throws {FabrivalSyntaxError} Thrown if the bytes are not well-formed
   *   UTF-8, located in the input as a whole.
   * @throws {FabrivalRuntimeError} Thrown if the text is longer than a string
   *   can be.
   */
  #decodeText(count) {
    const decoder = new Utf8Decoder(this.name);
    const max     = StringUtil.MAX_LENGTH;
    const step    = FabricInputStream.#BLOCK_SIZE;
    const pieces  = [];
    let   length  = 0;

    try {
      for (let at = 0; at < count; at += step) {
        const end  = Math.min(count, at + step);
        const text = decoder.decode(this.#bytesAt(at, end));

        length += text.length;

        if (length > max) {
          throw FabrivalRuntimeError.textTooLong(max);
        }

        pieces.push(text);
      }

      decoder.finish();
    } catch (e) {
      if (e instanceof FabrivalSyntaxError) {
        const problem = Utf8Decoder.problemOf(this.#bytesAt(0, count));

        throw this.#utf8Error(problem?.offset ?? count);
      }

      throw e;
    }

    return pieces.join('');
  }

  /**
   * Checks that the stream is open.
   *
   * @throws {FabrivalRuntimeError} Thrown if it is closed.
   */
  #checkOpen() {
    if (this.#closed) {
      throw FabrivalRuntimeError.streamClosed(this.name, true);
    }
  }

  /**
   * Reads from the source until at least a count of bytes are available, or
   * the input ends.
   *
   * @param {number} count The count wanted.
   * @returns {boolean} Whether that many are available.
   * @throws {FabrivalRuntimeError} Thrown if the source fails to read.
   */
  #fill(count) {
    while (this.#available < count) {
      if (this.#ended) {
        return false;
      }

      const size = FabricInputStream.#BLOCK_SIZE;

      this.#makeRoom(size);

      const into = this.#buffer.subarray(this.#end, this.#end + size);
      let   got;

      try {
        got = this.#source.read(into);
      } catch (e) {
        if (e instanceof FabrivalError) {
          throw e;
        }

        throw FabrivalRuntimeError.inputReadFailed(
          this.name, (e instanceof Error) ? e.message : String(e));
      }

      if (got === 0) {
        this.#ended = true;
        return false;
      }

      this.#end += got;
    }

    return true;
  }

  /**
   * Finds the first break of `string` input in the bytes not yet handed out,
   * from a point on: a newline or a carriage return, or a null.
   *
   * @param {boolean} newline Whether the break is a newline (and not a null).
   * @param {number} from Where to look from, counting from the first byte
   *   not yet handed out.
   * @returns {number} Where the break is, counted likewise, or `-1` if there
   *   is none among the bytes read so far.
   */
  #indexOfBreak(newline, from) {
    const bytes = this.#bytesAt(from, this.#available);
    let   at    = bytes.indexOf(newline ? 0x0a : 0x00);

    if (newline) {
      const cr = bytes.indexOf(0x0d);

      if ((cr >= 0) && ((at < 0) || (cr < at))) {
        at = cr;
      }
    }

    return (at < 0) ? -1 : (from + at);
  }

  /**
   * Makes sure the buffer has room for a count of bytes after those it
   * keeps, moving them to its start or growing it as need be, and letting go
   * of those before them, which are counted first.
   *
   * @param {number} count The count.
   */
  #makeRoom(count) {
    if ((this.#end + count) <= this.#buffer.length) {
      return;
    }

    this.#settle();

    const available = this.#available;
    const needed    = available + count;
    const buffer    = (needed <= this.#buffer.length)
      ? this.#buffer
      : new Uint8Array(Math.max(needed, this.#buffer.length * 2));

    buffer.set(this.#buffer.subarray(this.#start, this.#end), 0);

    this.#buffer     = buffer;
    this.#discarded += this.#start;
    this.#start      = 0;
    this.#end        = available;
    this.#counted    = 0;
  }

  /**
   * Reads a value in a value format: decodes the text from the bytes not
   * yet handed out, a piece at a time as the parser asks for more, parses
   * the next value, and takes the bytes of the text it consumed.
   *
   * @param {ReadOptions} options How to read: a value format.
   * @returns {?BaseFabricValue} The value, or `null` if there is none left.
   */
  #readParsed(options) {
    const parser = FabricInputStream.#parserFor(options.format);
    const chunks = [];

    this.#settle();

    const { value, length } = parser.parseNext(
      this.#textChunks(chunks), this.name, { origin: this.#tally.origin });

    this.#consume(FabricInputStream.#utf8LengthOf(chunks, length));

    return value;
  }

  /**
   * Reads a string of `string` input: the text up to the next break (which
   * is part of the string with a `-terminated` split) or the end of the
   * input, and the break. A newline is `\n`, `\r`, or the pair `\r\n`; a
   * null is the byte `0x00`.
   *
   * @param {ReadOptions} options How to read: `string`, and a split.
   * @returns {?FabricString} The string, or `null` if there is none left.
   */
  #readString(options) {
    const { newline, terminated } = options;
    let   at = this.#indexOfBreak(newline, 0);

    // Read until there is a break, or the input ends, looking at each byte
    // once.
    while (at < 0) {
      const scanned = this.#available;

      if (!this.#fill(scanned + 1)) {
        break;
      }

      at = this.#indexOfBreak(newline, scanned);
    }

    if (at < 0) {
      // The input ended with no break.
      const rest = this.#available;

      if (rest !== 0) {
        const text = this.#decodeText(rest);

        this.#consume(rest);

        return new FabricString(text);
      } else if (terminated || !this.#atStringStart) {
        return null;
      }

      this.#atStringStart = false;

      return new FabricString('');
    }

    // A carriage return and a newline after it are one break, so we look at
    // the byte after a carriage return.
    const isPair = newline
      && (this.#buffer[this.#start + at] === 0x0d)
      && this.#fill(at + 2)
      && (this.#buffer[this.#start + at + 1] === 0x0a);
    const breakLength = isPair ? 2 : 1;
    const text = this.#decodeText(terminated ? (at + breakLength) : at);

    this.#consume(at + breakLength);
    this.#atStringStart = !terminated;

    return new FabricString(text);
  }

  /**
   * Reads the whole rest of the input as one value, as `fvi`'s `whole-file`
   * variant reads a whole input: in a value format, exactly one value, with
   * none or a second one an error; as `string`, all the text left, which may
   * be empty. Either way, the input is then at its end.
   *
   * @param {ReadOptions} options How to read: a format, and `toEnd`.
   * @returns {BaseFabricValue} The value.
   */
  #readToEnd(options) {
    while (this.#fill(this.#available + 1)) {
      // Keep reading.
    }

    const rest = this.#available;

    if (options.isString) {
      const text = this.#decodeText(rest);

      this.#consume(rest);
      this.#atStringStart = false;

      return new FabricString(text);
    }

    const parser = FabricInputStream.#parserFor(options.format);

    this.#settle();

    const value = parser.parseOne(
      this.#textChunks([]), this.name, { origin: this.#tally.origin });

    this.#consume(rest);

    return value;
  }

  /**
   * Counts the bytes handed out since the last count.
   */
  #settle() {
    this.#tally.add(this.#buffer, this.#counted, this.#start);
    this.#counted = this.#start;
  }

  /**
   * Hands out the first bytes available.
   *
   * @param {number} count How many.
   * @returns {FabricBlob} The bytes.
   */
  #take(count) {
    const result = new FabricBlob(this.#bytesAt(0, count));

    this.#consume(count);

    return result;
  }

  /**
   * Decodes the bytes not yet handed out as UTF-8, as the chunks of text a
   * parser reads: each pull decodes the next piece of the bytes already
   * read, the pieces growing from small (so that a short value costs little
   * however many bytes are waiting) to a block, and reads more from the
   * source only when those have all been decoded. An invalid byte sequence
   * is an error only once the parser asks for text which reaches it, so that
   * bytes after a value need not be text.
   *
   * @param {Array<string>} chunks Where to record each chunk given out, in
   *   order, for {@link #utf8LengthOf}.
   * @yields {string} Each chunk, not empty.
   */
  *#textChunks(chunks) {
    const decoder = new Utf8Decoder(this.name);
    let   fed     = 0;
    let   piece   = FabricInputStream.#FIRST_PIECE_SIZE;

    for (;;) {
      if ((fed === this.#available) && !this.#fill(fed + 1)) {
        try {
          decoder.finish();
        } catch (e) {
          if (e instanceof FabrivalSyntaxError) {
            throw this.#utf8Error(decoder.byteOffset);
          }

          throw e;
        }

        return;
      }

      const to      = Math.min(this.#available, fed + piece);
      let   text;
      let   problem = null;

      piece = Math.min(piece * 2, FabricInputStream.#BLOCK_SIZE);

      try {
        text = decoder.decode(this.#bytesAt(fed, to));
      } catch (e) {
        if (!(e instanceof FabrivalSyntaxError)) {
          throw e;
        }

        // The text up to the problem is given out first. The decoder has not
        // changed, and holds the bytes from `byteOffset` to `fed`.
        const from  = decoder.byteOffset;
        const found = Utf8Decoder.problemOf(this.#bytesAt(from, to));

        problem = from + (found?.offset ?? (to - from));
        text    = (problem > fed)
          ? decoder.decode(this.#bytesAt(fed, problem))
          : '';
      }

      fed = to;

      if (text !== '') {
        chunks.push(text);
        yield text;
      }

      if (problem !== null) {
        throw this.#utf8Error(problem);
      }
    }
  }

  /**
   * Makes the syntax error for a byte sequence which is not well-formed
   * UTF-8, located in the input as a whole.
   *
   * @param {number} offset Where the sequence starts, counting from the first
   *   byte not yet handed out.
   * @returns {FabrivalSyntaxError} The error.
   */
  #utf8Error(offset) {
    this.#settle();

    const tally = this.#tally.copy();

    tally.add(this.#buffer, this.#start, this.#start + offset);

    const { line, column } = tally.origin;

    return FabrivalSyntaxError.invalidUtf8(
      this.#discarded + this.#start + offset,
      { path: this.name, line, column });
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'InputStream';

  /** @type {FabricClass} The class of these objects, `InputStream`. */
  static CLASS = FabricClass.define('InputStream', -10n);

  /** @type {number} How many bytes the stream asks its source for at once. */
  static #BLOCK_SIZE = 65536;

  /**
   * @type {number} How many bytes a value read decodes at first, before it
   * decodes more as the parser asks.
   */
  static #FIRST_PIECE_SIZE = 256;

  /**
   * Gets the parser class for a value format.
   *
   * @param {string} format The format, one of `ReadOptions.FORMATS` other
   *   than `string`.
   * @returns {*} The parser class, which has `parseNext()`.
   */
  static #parserFor(format) {
    switch (format) {
      case ReadOptions.FVJ1: {
        return Fvj1Parser;
      }

      case ReadOptions.JSON: {
        return JsonParser;
      }

      case ReadOptions.JSONC: {
        return JsoncParser;
      }

      default: {
        return Fval1Parser;
      }
    }
  }

  /**
   * Gets the length, as UTF-8, of the start of some text.
   *
   * @param {ReadonlyArray<string>} chunks The text, in chunks, none of which
   *   splits a surrogate pair.
   * @param {number} length How much of it, in UTF-16 code units, which does
   *   not split a surrogate pair.
   * @returns {number} The length of that much, in bytes.
   */
  static #utf8LengthOf(chunks, length) {
    let left  = length;
    let bytes = 0;

    for (const chunk of chunks) {
      const end = Math.min(left, chunk.length);

      for (let i = 0; i < end; i++) {
        const c = chunk.charCodeAt(i);

        if (c < 0x80) {
          bytes++;
        } else if (c < 0x800) {
          bytes += 2;
        } else if ((c >= 0xd800) && (c <= 0xdfff)) {
          // Each half of a pair, which is four bytes.
          bytes += 2;
        } else {
          bytes += 3;
        }
      }

      left -= end;

      if (left === 0) {
        break;
      }
    }

    return bytes;
  }

  static {
    this._prot_optionalArguments('readValue', 1);
    Object.freeze(this);
  }
}
