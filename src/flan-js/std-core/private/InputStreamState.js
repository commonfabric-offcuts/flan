import { FabricBlob } from '@this/data-model';
import {
  FlanArgError, FlanError, FlanRuntimeError, FlanSyntaxError
} from '@this/error';
import { StringUtil, Utf8Decoder } from '@this/util';

import { ByteTally } from '#p/ByteTally';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/**
 * @typedef {{ parseNext: (source: Iterator<string>, path?: ?string,
 * options?: *) => { value: ?BaseFabricValue, length: number },
 * parseOne: (source: Iterator<string>, path?: ?string, options?: *) =>
 * BaseFabricValue }} StreamParser A parser of a value format, as the
 * internal reading interface ({@link InputStreamState#readNext},
 * {@link InputStreamState#readWhole}) takes one: a codec's parser class.
 * `parseNext()` parses the next value of a series from text, given in
 * chunks, and says how much of the text it consumed, in UTF-16 code units;
 * `parseOne()` parses all of the text as exactly one value. Each locates a
 * syntax error from the given `origin` option.
 * {@link InputStreamState#readNext} also makes an instance, `new parser(source,
 * path, options)` over text given in chunks, whose `parseNext()` parses
 * the next value of the series, again and again, whose `consumedLength`
 * says how much of the text it has consumed so far, and whose `rewindFloor`
 * says the earliest position it can still rewind to.
 */

/**
 * @typedef {{ text: string, charStart: number, byteStart: number,
 * byteEnd: number }} SeriesChunk
 * A chunk of text a series of value reads has given its parser: its text,
 * where it starts in the series' text (in UTF-16 code units), and the bytes
 * it was decoded from, counting from the series' start.
 */

/**
 * @typedef {{ parser: ?StreamParser, path: ?string, reader: *,
 * chunks: Array<SeriesChunk>, chars: number, bytes: number, at: number,
 * originBytes: number }} Series
 * The state of consecutive value reads of a series with one parser, which
 * share one parser instance over one run of text (see
 * {@link InputStreamState#readNext}): the parser class; the stream path the
 * parser locates errors with; its instance; the chunks of text given it which
 * reach past what the stream has taken; how much text the stream has taken
 * from the series' start so far, in UTF-16 code units, and the bytes that
 * took (including chunks released mid-value while a parse is in progress);
 * where in the input as a whole the last completed read left off, which is
 * where the next one must start for the series to go on; and where in the
 * input as a whole the series started, in bytes.
 */

/**
 * @typedef {{ read: (buffer: Uint8Array) => number, close?: () => void,
 * isTerminal?: boolean, closed?: boolean }}
 * ByteSource Where an input stream's bytes come from, which whatever makes
 * the stream supplies: `read()` reads some bytes into the buffer, waiting
 * until there are some, and gives how many, `0` meaning the input has
 * ended; and, optionally, `close()` closes it, when the program closes the
 * stream. (A host's open input, such as a tool's `openSource()` gives, is
 * one.) A `read()` which throws, as a host's does for an I/O error, fails the
 * stream's read with a runtime error which gives the message of what it threw:
 * for a tool's input, the host's error code, such as `EIO`. And optionally,
 * `isTerminal`, the host's fact of whether the bytes come from a terminal
 * (absent meaning not); and `closed`, whether whatever made the source has
 * closed it, as a tool closes stdin once it has read it itself, which may
 * become `true` (and then stays so) as the program runs: from then on, the
 * stream is closed, and a read of it is an error (absent meaning never).
 */

/**
 * @typedef {{ position: number, tally: ByteTally, atStringStart: boolean,
 *   afterReturn: boolean, buffered: ?Uint8Array }} InputStreamSnapshot
 * A point in an input stream's reading state: its byte position in the input
 * as a whole, a copy of its line and column tally, its string-split flags,
 * and (when requested) a copy of the unread bytes in its buffer.
 */

/**
 * The mutable state of an input stream, held apart from `FabricInputStream`
 * so that every stream remade in another vat for the same underlying stream
 * (see `VatSides`) shares one source, one byte buffer, one byte position, one
 * line and column tally, one set of string-split flags, one active parser
 * series, and one closed state.
 *
 * Invariants:
 *
 * * `0 <= #counted <= #start <= #end <= #buffer.length`.
 * * `#position` (`#discarded + #start`) is the count of bytes handed out from
 *   the start of the stream.
 * * `#available` (`#end - #start`) is the count of bytes read from `#source`
 *   and not yet handed out.
 * * `#tally` holds the line and column count over the first
 *   `#discarded + #counted` bytes of the stream.
 * * `#makeRoom()` is the only place that compacts or discards bytes before
 *   `#start` (settling `#tally` through `#start` first), and
 *   `#releaseSeriesChunks()` is the only place that advances `#start` while a
 *   value read is still in progress.
 * * `#series` is reusable by {@link #readNext} exactly when its `parser` and
 *   `path` match and `series.at === #position`; any other read that advances
 *   `#position`, a different format or stream path, a read failure, a
 *   whole-input read, or closing the stream invalidates it.
 */
export class InputStreamState {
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
   * @type {boolean} Whether the last thing taken was a `-separated` newline
   * string read's carriage return, given before the next byte was read, so
   * that a newline after it, if the next read is such a read too, is the
   * second byte of the same break, and is skipped.
   */
  #afterReturn = false;

  /**
   * @type {?Series} The series of value reads in progress, which the next
   * value read with the same parser and path goes on with if nothing else has
   * been read since (see {@link #readNext}); or `null` for none.
   */
  #series = null;

  /**
   * @type {boolean} Whether a multi-field buffer/tally mutation is currently in
   * progress; if a stack overflow or `Ctrl-C` interrupts partway through, the
   * stream closes itself rather than continuing in an inconsistent state.
   */
  #inMutation = false;

  /**
   * Constructs an instance.
   *
   * @param {ByteSource} source Where the bytes come from.
   * @param {?InputStreamSnapshot} [initial] Optional starting position, tally,
   *   and string-split flags, or `null` (the default) to start at byte `0`.
   */
  constructor(source, initial = null) {
    if (typeof source?.read !== 'function') {
      throw FlanArgError.mustBe('source', 'ByteSource');
    }

    this.#source = source;

    if (initial !== null) {
      this.#discarded     = initial.position;
      this.#tally         = initial.tally.copy();
      this.#atStringStart = initial.atStringStart;
      this.#afterReturn   = initial.afterReturn;
    }
  }

  //
  // Instance members
  //

  /**
   * @returns {number} The capacity of the byte buffer, in bytes. For unit
   * tests that check the buffer stays bounded while reading a large value.
   */
  get bufferLength() {
    return this.#buffer.length;
  }

  /**
   * @returns {boolean} Whether the stream is closed: by the program (or the
   * host, at the end of a program), or by whatever made its source, which
   * says so through the source's `closed`.
   */
  get closed() {
    if (this.#inMutation) {
      this.close();
    }

    return this.#closed || (this.#source.closed === true);
  }

  /**
   * @returns {boolean} Whether the stream's bytes come from a terminal, as
   * the host gives it (`false` if the host says nothing).
   */
  get isTerminal() {
    return this.#source.isTerminal === true;
  }

  /** @returns {ByteSource} Where the stream's bytes come from. */
  get source() {
    return this.#source;
  }

  /**
   * Checks that the stream is open.
   *
   * @param {?string} path The calling stream's name, for errors, or `null`.
   * @throws {FlanRuntimeError} Thrown if it is closed.
   */
  checkOpen(path) {
    if (this.closed) {
      throw FlanRuntimeError.streamClosed(path, true);
    }
  }

  /**
   * Closes the stream: what was read but not handed out is let go of, any
   * active value-read series is cleared, and the source is closed, if it can
   * be. Closing a closed stream does nothing.
   */
  close() {
    if (!this.#closed && (this.#source.closed !== true)) {
      this.#inMutation = false;
      this.#closed     = true;
      this.#buffer     = new Uint8Array(0);
      this.#start      = 0;
      this.#end        = 0;
      this.#counted    = 0;
      this.#series     = null;
      this.#source.close?.();
    } else {
      this.#inMutation = false;
    }
  }

  /**
   * Reads the rest of the input as a `blob`.
   *
   * @param {?string} path The calling stream's name, for errors, or `null`.
   * @returns {FabricBlob} The bytes, possibly none.
   */
  readAll(path) {
    this.checkOpen(path);
    this.#fillAll(path);

    return this.#take(this.#available);
  }

  /**
   * Reads the next byte.
   *
   * @param {?string} path The calling stream's name, for errors, or `null`.
   * @returns {?number} The byte (`0` through `255`), or `null` at the end of
   *   the input.
   */
  readByte(path) {
    this.checkOpen(path);
    if (!this.#fill(1, path)) {
      return null;
    }

    const byte = this.#buffer[this.#start];

    this.#consume(1);

    return byte;
  }

  /**
   * Reads up to a positive count of bytes, fewer only at the end of the
   * input. The caller has checked that the stream is open and `limit > 0`.
   *
   * @param {number} limit The positive count of bytes wanted.
   * @param {?string} path The calling stream's name, for errors, or `null`.
   * @returns {?FabricBlob} The bytes, or `null` if the input has already
   *   ended.
   */
  readBytes(limit, path) {
    this.#fill(limit, path);

    if (this.#available === 0) {
      return null;
    }

    return this.#take(Math.min(limit, this.#available));
  }

  /**
   * Reads the next value of a series in a value format, for a data format's
   * `read`: on success, takes the text the format skips before a value
   * (whitespace, and comments where it has them) and the value, and nothing
   * after it. On a syntax error (including invalid UTF-8), how much of the
   * input was taken is unspecified, so what a later read gives is unspecified
   * too.
   *
   * @param {StreamParser} parser The format's parser.
   * @param {?string} path The calling stream's name, for errors, or `null`.
   * @returns {?BaseFabricValue} The value, or `null` (`void`) if the input
   *   has none left.
   * @throws {FlanRuntimeError} Thrown if the stream is closed, or its
   *   source fails to read.
   * @throws {FlanSyntaxError} Thrown if the input is not well-formed in
   *   the format, located in the input as a whole.
   */
  readNext(parser, path) {
    this.checkOpen(path);

    // Consecutive reads with the same parser and path, with nothing else read
    // between them, go on with one parser over one run of text, as a series is
    // read in one pass; anything else starts a series anew where the input is.
    let series = this.#series;

    if ((series === null) || (series.parser !== parser)
        || (series.path !== path) || (series.at !== this.#position)) {
      this.#settle();
      series        = this.#newSeries(parser, path);
      series.reader = new (/** @type {*} */ (parser))(
        this.#textChunks(series, false, path), path,
        { origin: this.#tally.origin });
    }

    // Clear `#series` before parsing so an error, stack overflow, or `Ctrl-C`
    // interrupt (which skips `catch`) never leaves a half-advanced parser.
    this.#series = null;

    const value = series.reader.parseNext();
    const chars = series.reader.consumedLength;
    const bytes = InputStreamState.#bytesThrough(series, chars);

    this.#inMutation = true;

    try {
      this.#consume(bytes - series.bytes);
      series.chars = chars;
      series.bytes = bytes;
      series.at    = this.#position;
      this.#dropConsumed(series);
      this.#series     = series;
      this.#inMutation = false;
    } catch (e) {
      this.close();
      throw e;
    }

    return value;
  }

  /**
   * Reads the rest of the input as text, for a data format's `read`: all of
   * it, which may be empty. The input is then at its end.
   *
   * @param {?string} path The calling stream's name, for errors, or `null`.
   * @returns {string} The text.
   * @throws {FlanRuntimeError} Thrown if the stream is closed, its
   *   source fails to read, or the text is longer than a string can be.
   * @throws {FlanSyntaxError} Thrown if the bytes are not well-formed
   *   UTF-8, located in the input as a whole.
   */
  readRestText(path) {
    this.checkOpen(path);
    this.#fillAll(path);

    const rest = this.#available;
    const text = this.#decodeText(rest, path);

    this.#consume(rest);
    this.#atStringStart = false;

    return text;
  }

  /**
   * Reads some bytes into a buffer without waiting for more than one
   * underlying read: takes what is already buffered, or performs at most one
   * read from the source if the buffer is empty.
   *
   * @param {Uint8Array} buffer The buffer to write bytes into.
   * @param {?string} path The calling stream's name, for errors, or `null`.
   * @returns {number} The number of bytes written (`0` at the end of the
   *   input, or if `buffer` is empty).
   * @throws {FlanRuntimeError} Thrown if the stream is closed, or its
   *   source fails to read.
   */
  readSome(buffer, path) {
    this.checkOpen(path);

    if (buffer.length === 0) {
      return 0;
    }

    if ((this.#available === 0)
        && (buffer.length >= InputStreamState.#BLOCK_SIZE)) {
      if (this.#ended) {
        return 0;
      }

      let got;

      try {
        got = this.#source.read(buffer);
      } catch (e) {
        if (e instanceof FlanError) {
          throw e;
        }

        throw FlanRuntimeError.inputReadFailed(
          path, (e instanceof Error) ? e.message : String(e));
      }

      if (got === 0) {
        this.#ended = true;
        return 0;
      }

      this.#discarded += got;

      return got;
    }

    if ((this.#available === 0) && !this.#fill(1, path)) {
      return 0;
    }

    const count = Math.min(this.#available, buffer.length);

    buffer.set(this.#bytesAt(0, count), 0);
    this.#consume(count);

    return count;
  }

  /**
   * Reads some bytes as a `blob` without waiting for more than one underlying
   * read: takes what is already buffered (up to `limit`), or performs at most
   * one read from the source if the buffer is empty. The caller has checked
   * that the stream is open and `limit > 0`.
   *
   * @param {number} limit The positive maximum count of bytes wanted.
   * @param {?string} path The calling stream's name, for errors, or `null`.
   * @returns {?FabricBlob} At least one byte and at most `limit` bytes, or
   *   `null` (`void`) at the end of the input.
   * @throws {FlanRuntimeError} Thrown if the source fails to read.
   */
  readSomeBlob(limit, path) {
    if ((this.#available === 0) && !this.#fill(1, path)) {
      return null;
    }

    return this.#take(Math.min(limit, this.#available));
  }

  /**
   * Reads the next string of `string` input, for a data format's `read`:
   * the text up to the next break (which is part of the string with a
   * `-terminated` split) or the end of the input, and the break. A newline
   * is `\n`, `\r`, or the pair `\r\n`; a null is the byte `0x00`.
   *
   * @param {boolean} newline Whether the break is a newline (and not a
   *   null).
   * @param {boolean} terminated Whether each string ends with its break and
   *   includes it (and is not what lies between breaks).
   * @param {?string} path The calling stream's name, for errors, or `null`.
   * @returns {?string} The text, or `null` (`void`) if there is none left.
   * @throws {FlanRuntimeError} Thrown if the stream is closed, or its
   *   source fails to read.
   */
  readSplit(newline, terminated, path) {
    this.checkOpen(path);

    return this.#readString(newline, terminated, path);
  }

  /**
   * Reads the whole rest of the input as exactly one value in a value
   * format, for a data format's `read` (as `fvi`'s `whole-file` variant
   * reads a whole input): none, or a second one, is an error. Reads and
   * parses incrementally as input arrives, so a syntax error may be reported
   * before the end of the input (and before a later read error); on success
   * the input is at its end, and on a syntax error how much of the input was
   * taken is unspecified.
   *
   * @param {StreamParser} parser The format's parser.
   * @param {?string} path The calling stream's name, for errors, or `null`.
   * @returns {BaseFabricValue} The value.
   * @throws {FlanRuntimeError} Thrown if the stream is closed, or its
   *   source fails to read.
   * @throws {FlanSyntaxError} Thrown if the input is not exactly one
   *   well-formed value in the format, located in the input as a whole.
   */
  readWhole(parser, path) {
    this.checkOpen(path);
    this.#series = null;
    this.#settle();

    const series = this.#newSeries(null, path);
    const value  = parser.parseOne(
      this.#textChunks(series, true, path), path,
      { origin: this.#tally.origin });

    this.#consume(this.#available);

    return value;
  }

  /**
   * Captures the stream's current reading position, line and column tally,
   * and string-split flags, optionally with a copy of the unread bytes
   * currently buffered. Does not consume any bytes or read from the source.
   *
   * @param {boolean} [withBuffered] Whether to include a copy of the unread
   *   bytes in the buffer (default `false`).
   * @returns {InputStreamSnapshot} The snapshot.
   */
  snapshot(withBuffered = false) {
    this.#settle();

    return {
      position:      this.#position,
      tally:         this.#tally.copy(),
      atStringStart: this.#atStringStart,
      afterReturn:   this.#afterReturn,
      buffered:      withBuffered
        ? this.#buffer.slice(this.#start, this.#end)
        : null
    };
  }

  /** @returns {number} How many bytes are read and not yet handed out. */
  get #available() {
    return this.#end - this.#start;
  }

  /**
   * @returns {number} Where the first byte not yet handed out is in the
   * input as a whole: how many bytes have been handed out.
   */
  get #position() {
    return this.#discarded + this.#start;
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
      this.#afterReturn   = false;
    }
  }

  /**
   * Decodes the first bytes not yet handed out as UTF-8 text, as one string.
   *
   * @param {number} count How many bytes.
   * @param {?string} path The calling stream's name, for errors, or `null`.
   * @returns {string} The text.
   * @throws {FlanSyntaxError} Thrown if the bytes are not well-formed
   *   UTF-8, located in the input as a whole.
   * @throws {FlanRuntimeError} Thrown if the text is longer than a string
   *   can be.
   */
  #decodeText(count, path) {
    const decoder = new Utf8Decoder(path);
    const max     = StringUtil.MAX_LENGTH;
    const step    = InputStreamState.#BLOCK_SIZE;
    const pieces  = [];
    let   length  = 0;

    try {
      for (let at = 0; at < count; at += step) {
        const end  = Math.min(count, at + step);
        const text = decoder.decode(this.#bytesAt(at, end));

        length += text.length;

        if (length > max) {
          throw FlanRuntimeError.textTooLong(max);
        }

        pieces.push(text);
      }

      decoder.finish();
    } catch (e) {
      if (e instanceof FlanSyntaxError) {
        const problem = Utf8Decoder.problemOf(this.#bytesAt(0, count));

        throw this.#utf8Error(problem?.offset ?? count, path);
      }

      throw e;
    }

    return pieces.join('');
  }

  /**
   * Lets a series go of the chunks wholly before what its reads have taken,
   * tallying each dropped chunk from its already-decoded text when the
   * stream's tally has not yet passed it.
   *
   * @param {Series} series The series.
   */
  #dropConsumed(series) {
    const chunks = series.chunks;
    let   count  = 0;

    while ((count < chunks.length)
        && ((chunks[count].charStart + chunks[count].text.length)
          <= series.chars)) {
      const chunk      = chunks[count];
      const chunkStart = series.originBytes + chunk.byteStart;
      const chunkEnd   = series.originBytes + chunk.byteEnd;
      const counted    = this.#discarded + this.#counted;

      if (counted === chunkStart) {
        this.#tally.addText(chunk.text);
        this.#counted = chunkEnd - this.#discarded;
      } else if (counted < chunkEnd) {
        const end = chunkEnd - this.#discarded;

        this.#tally.add(this.#buffer, this.#counted, end);
        this.#counted = end;
      }

      count++;
    }

    if (count !== 0) {
      chunks.splice(0, count);
    }
  }

  /**
   * Reads from the source until at least a count of bytes are available, or
   * the input ends.
   *
   * @param {number} count The count wanted.
   * @param {?string} path The calling stream's name, for errors, or `null`.
   * @returns {boolean} Whether that many are available.
   * @throws {FlanRuntimeError} Thrown if the source fails to read.
   */
  #fill(count, path) {
    while (this.#available < count) {
      if (this.#ended) {
        return false;
      }

      const size = InputStreamState.#BLOCK_SIZE;

      this.#makeRoom(size);

      const into = this.#buffer.subarray(this.#end, this.#end + size);
      let   got;

      try {
        got = this.#source.read(into);
      } catch (e) {
        if (e instanceof FlanError) {
          throw e;
        }

        throw FlanRuntimeError.inputReadFailed(
          path, (e instanceof Error) ? e.message : String(e));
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
   * Reads from the source until the input ends.
   *
   * @param {?string} path The calling stream's name, for errors, or `null`.
   * @throws {FlanRuntimeError} Thrown if the source fails to read.
   */
  #fillAll(path) {
    while (this.#fill(this.#available + 1, path)) {
      // Keep reading.
    }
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

    this.#inMutation = true;

    try {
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
      this.#inMutation = false;
    } catch (e) {
      this.close();
      throw e;
    }
  }

  /**
   * Makes a series, starting at the first byte not yet handed out (see
   * {@link #textChunks}), its reader not yet made.
   *
   * @param {?StreamParser} parser The parser, or `null` for a read which
   *   reads text once, and is no series.
   * @param {?string} path The calling stream's name, or `null`.
   * @returns {Series} The series.
   */
  #newSeries(parser, path) {
    const at = this.#position;

    return {
      parser, path, reader: null, chunks: [], chars: 0, bytes: 0, at,
      originBytes: at
    };
  }

  /**
   * Reads a string of `string` input: the text up to the next break (which
   * is part of the string with a `-terminated` split) or the end of the
   * input, and the break. A newline is `\n`, `\r`, or the pair `\r\n`; a
   * null is the byte `0x00`.
   *
   * @param {boolean} newline Whether the break is a newline (and not a
   *   null).
   * @param {boolean} terminated Whether each string includes its break.
   * @param {?string} path The calling stream's name, for errors, or `null`.
   * @returns {?string} The text, or `null` if there is none left.
   */
  #readString(newline, terminated, path) {
    if (this.#afterReturn) {
      // The last string ended at a carriage return given before the byte
      // after it was read: a newline here is the rest of that break.
      this.#afterReturn = false;

      if (newline && !terminated && this.#fill(1, path)
          && (this.#buffer[this.#start] === 0x0a)) {
        this.#consume(1);
        this.#atStringStart = true;
      }
    }

    let at = this.#indexOfBreak(newline, 0);

    // Read until there is a break, or the input ends, looking at each byte
    // once.
    while (at < 0) {
      const scanned = this.#available;

      if (!this.#fill(scanned + 1, path)) {
        break;
      }

      at = this.#indexOfBreak(newline, scanned);
    }

    if (at < 0) {
      // The input ended with no break.
      const rest = this.#available;

      if (rest !== 0) {
        const text = this.#decodeText(rest, path);

        this.#consume(rest);

        return text;
      } else if (terminated || !this.#atStringStart) {
        return null;
      }

      this.#atStringStart = false;

      return '';
    }

    // A carriage return and a newline after it are one break, so we look at
    // the byte after a carriage return. With a `-separated` split, whose
    // strings do not include their breaks, a carriage return whose next
    // byte has not been read yet ends the string at once, without waiting
    // for that byte (as for interactive input), and the next such read
    // skips a newline there.
    const isReturn = newline && (this.#buffer[this.#start + at] === 0x0d);
    const early    = isReturn && !terminated && (this.#available < (at + 2));
    const isPair   = isReturn && !early
      && this.#fill(at + 2, path)
      && (this.#buffer[this.#start + at + 1] === 0x0a);
    const breakLength = isPair ? 2 : 1;
    const text = this.#decodeText(terminated ? (at + breakLength) : at, path);

    this.#consume(at + breakLength);
    this.#atStringStart = !terminated;
    this.#afterReturn   = early;

    return text;
  }

  /**
   * Consumes, tallies, and drops the chunks of a series whose text lies before
   * its parser's rewind floor, so that `#buffer` stays bounded while reading a
   * large value.
   *
   * @param {Series} series The series.
   * @param {number} floor The parser's rewind floor, in UTF-16 code units from
   *   the series' start, or `Infinity` when every decoded chunk may be
   *   released (as for {@link #readWhole}).
   */
  #releaseSeriesChunks(series, floor) {
    const chunks = series.chunks;
    let   last   = -1;

    while (((last + 1) < chunks.length)
        && ((chunks[last + 1].charStart + chunks[last + 1].text.length)
          <= floor)) {
      last++;
    }

    if (last < 0) {
      return;
    }

    const chunk = chunks[last];
    const delta = chunk.byteEnd - series.bytes;

    if (delta > 0) {
      this.#consume(delta);
      series.bytes = chunk.byteEnd;
    }

    series.chars = chunk.charStart + chunk.text.length;
    this.#dropConsumed(series);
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
   * bytes after a value need not be text. The chunks go on past what the
   * series' reads take, from the series' start (see {@link #readNext}).
   *
   * @param {Series} series The series the chunks are for, where each chunk
   *   given out is recorded, for {@link #bytesThrough}.
   * @param {boolean} releaseAll Whether every decoded chunk may be released
   *   as soon as the parser asks for the next (as for {@link #readWhole}),
   *   rather than only chunks before the parser's `rewindFloor`.
   * @param {?string} path The calling stream's name, for errors, or `null`.
   * @yields {string} Each chunk, not empty.
   */
  *#textChunks(series, releaseAll, path) {
    const decoder = new Utf8Decoder(path);
    let   fed     = 0;
    let   chars   = 0;
    let   piece   = InputStreamState.#FIRST_PIECE_SIZE;

    for (;;) {
      // Release chunks the parser has already moved past before pulling more
      // bytes, so `#buffer` stays bounded during a large value.
      if (series.chunks.length !== 0) {
        const floor = releaseAll ? Infinity : series.reader.rewindFloor;

        this.#releaseSeriesChunks(series, floor);
      }

      // The bytes fed, counting from the first byte not yet handed out:
      // the series' reads (and mid-value releases) have taken some of those
      // it was fed.
      const at = fed - series.bytes;

      if ((at === this.#available) && !this.#fill(at + 1, path)) {
        try {
          decoder.finish();
        } catch (e) {
          if (e instanceof FlanSyntaxError) {
            throw this.#utf8Error(decoder.byteOffset - series.bytes, path);
          }

          throw e;
        }

        return;
      }

      const to        = Math.min(this.#available, at + piece);
      const byteStart = decoder.byteOffset;
      let   text;
      let   problem   = null;

      piece = Math.min(piece * 2, InputStreamState.#BLOCK_SIZE);

      try {
        text = decoder.decode(this.#bytesAt(at, to));
      } catch (e) {
        if (!(e instanceof FlanSyntaxError)) {
          throw e;
        }

        // The text up to the problem is given out first. The decoder has not
        // changed, and holds the bytes from `byteOffset` to `fed`. Where the
        // problem is counts from the series' start, since the series' reads
        // may take more before the parser asks for more and reaches it.
        const from  = decoder.byteOffset - series.bytes;
        const found = Utf8Decoder.problemOf(this.#bytesAt(from, to));
        const end   = from + (found?.offset ?? (to - from));

        problem = end + series.bytes;
        text    = (end > at)
          ? decoder.decode(this.#bytesAt(at, end))
          : '';
      }

      fed += to - at;

      if (text !== '') {
        series.chunks.push({
          text, charStart: chars, byteStart, byteEnd: decoder.byteOffset
        });
        chars += text.length;
        yield text;
      }

      if (problem !== null) {
        throw this.#utf8Error(problem - series.bytes, path);
      }
    }
  }

  /**
   * Makes the syntax error for a byte sequence which is not well-formed
   * UTF-8, located in the input as a whole.
   *
   * @param {number} offset Where the sequence starts, counting from the first
   *   byte not yet handed out.
   * @param {?string} path The calling stream's name, for errors, or `null`.
   * @returns {FlanSyntaxError} The error.
   */
  #utf8Error(offset, path) {
    this.#settle();

    const tally = this.#tally.copy();

    tally.add(this.#buffer, this.#start, this.#start + offset);

    const { line, column } = tally.origin;

    return FlanSyntaxError.invalidUtf8(
      this.#discarded + this.#start + offset,
      { path, line, column });
  }

  //
  // Static members
  //

  /** @type {number} How many bytes the stream asks its source for at once. */
  static #BLOCK_SIZE = 65536;

  /**
   * @type {number} How many bytes a value read decodes at first, before it
   * decodes more as the parser asks.
   */
  static #FIRST_PIECE_SIZE = 256;

  /**
   * Gets how many bytes a series' text takes, from the series' start through
   * a point in it: those of the chunks wholly before the point, as they
   * were decoded, and those of the start of the chunk it falls in, counted
   * as UTF-8. Only the chunks from the one holding the series' last point
   * on are kept, so this costs as much as the text between the two points.
   *
   * @param {Series} series The series.
   * @param {number} chars The point, in UTF-16 code units from the series'
   *   start, at or after the last one, and not splitting a surrogate pair.
   * @returns {number} The bytes through it.
   */
  static #bytesThrough(series, chars) {
    let bytes = series.bytes;
    let from  = series.chars;

    for (const chunk of series.chunks) {
      const end = chunk.charStart + chunk.text.length;

      if (end <= from) {
        continue;
      } else if ((from === chunk.charStart) && (chars >= end)) {
        // The whole chunk.
        bytes = chunk.byteEnd;
        from  = end;
      } else {
        const stop = Math.min(chars, end);

        // A chunk whose bytes are as many as its characters is all ASCII, a
        // byte a character.
        bytes += ((chunk.byteEnd - chunk.byteStart) === chunk.text.length)
          ? (stop - from)
          : InputStreamState.#utf8LengthOf(
            chunk.text, from - chunk.charStart, stop - chunk.charStart);
        from = stop;
      }

      if (from === chars) {
        break;
      }
    }

    return bytes;
  }

  /**
   * Gets the length, as UTF-8, of part of some text.
   *
   * @param {string} text The text.
   * @param {number} from Where the part starts, in UTF-16 code units, not
   *   splitting a surrogate pair.
   * @param {number} to Where it ends, likewise.
   * @returns {number} Its length, in bytes.
   */
  static #utf8LengthOf(text, from, to) {
    let bytes = 0;

    for (let i = from; i < to; i++) {
      const c = text.charCodeAt(i);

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

    return bytes;
  }

  static {
    Object.freeze(this);
  }
}
