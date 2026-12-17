import {
  FabricBlob, FabricBoolean, FabricClass, FabricInt, FabricObject,
  FabricString
} from '@this/data-model';
import {
  FlanArgError, FlanError, FlanRuntimeError,
  FlanSyntaxError
} from '@this/error';
import { StringUtil, Utf8Decoder } from '@this/util';

import { ByteTally } from '#p/ByteTally';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricIota} FabricIota */

/**
 * @typedef {{ parseNext: (source: Iterator<string>, path?: ?string,
 * options?: *) => { value: ?BaseFabricValue, length: number },
 * parseOne: (source: Iterator<string>, path?: ?string, options?: *) =>
 * BaseFabricValue }} StreamParser A parser of a value format, as the
 * internal reading interface ({@link FabricInputStream#readNext},
 * {@link FabricInputStream#readWhole}) takes one: a codec's parser class.
 * `parseNext()` parses the next value of a series from text, given in
 * chunks, and says how much of the text it consumed, in UTF-16 code units;
 * `parseOne()` parses all of the text as exactly one value. Each locates a
 * syntax error from the given `origin` option. {@link
 * FabricInputStream#readNext} also makes an instance, `new parser(source,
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
 * @typedef {{ parser: ?StreamParser, reader: *, chunks: Array<SeriesChunk>,
 * chars: number, bytes: number, at: number, originBytes: number }} Series
 * The state of consecutive value reads of a series with one parser, which
 * share one parser instance over one run of text (see
 * {@link FabricInputStream#readNext}): the parser class; its instance;
 * the chunks of text given it which reach past what the stream has taken;
 * how much text the stream has taken from the series' start so far, in UTF-16
 * code units, and the bytes that took (including chunks released mid-value
 * while a parse is in progress); where in the input as a whole the last
 * completed read left off, which is where the next one must start for the
 * series to go on; and where in the input as a whole the series started, in
 * bytes.
 */

/**
 * @typedef {{ read: (buffer: Uint8Array) => number, close?: () => void,
 * isTerminal?: boolean, closed?: boolean }}
 * ByteSource Where an input stream's bytes come from, which whatever makes
 * the stream supplies: `read()` reads some bytes into the buffer, waiting
 * until there are some, and gives how many, `0` meaning the input has
 * ended; and, optionally, `close()` closes it, when the program closes the
 * stream. (A host's open input, such as a tool's `openSource()` gives, is
 * one.) A `read()` which
 * throws, as a host's does for an I/O error, fails the stream's read with a
 * runtime error which gives the message of what it threw: for a tool's
 * input, the host's error code, such as `EIO`. And optionally,
 * `isTerminal`, the host's fact of whether the bytes come from a terminal
 * (absent meaning not); and `closed`, whether whatever made the source has
 * closed it, as a tool closes stdin once it has read it itself, which may
 * become `true` (and then stays so) as the program runs: from then on, the
 * stream is closed, and a read of it is an error (absent meaning never).
 */

/**
 * An input stream, per the manual's runtime chapter: an object which is a
 * place to read from, such as the standard input. It is a value of type
 * `object`, of the class which has the methods `readByte`, `readBytes`,
 * `readAll`, and `close`, and the getter `isTerminal`, the host's fact of
 * whether its bytes come from a terminal. Where the bytes come from is its
 * source, which whatever made the stream supplied. Every read waits until
 * its bytes are there or the input has ended, and the end of the input is
 * `void`. The stream knows no format: reading a value is the business of a
 * data format (see `FabricDataFormat`), whose `read` takes the stream as its
 * argument and reads through the stream's internal reading interface: the
 * plain methods {@link #readNext}, {@link #readWhole}, {@link #readSplit},
 * and {@link #readRestText}, which no program reaches.
 *
 * The stream reads from its source in blocks and keeps what it has read but
 * not yet handed out, so that every read starts where the last successful one
 * stopped, whichever method made it. A value read decodes the text of a value
 * from those bytes, a piece at a time as its parser pulls ahead, releasing
 * chunks whose text lies before the parser's `rewindFloor` as the parse goes
 * so the buffer stays bounded during a large value. On success, the read has
 * taken only the bytes of what the parser consumed (the text before the value
 * which the format skips, and the value), counted from the length of that
 * text as UTF-8, leaving the rest for the next read; on a syntax error, how
 * much of the input it took is unspecified.
 *
 * The stream counts lines and columns over the input taken by every read, so
 * that a syntax error in a value read is located in the input as a whole (see
 * {@link ByteTally}). Chunks released from a value read are tallied from
 * their already-decoded text as they are dropped, and other bytes are counted
 * lazily when the buffer lets go of them or when a value read starts.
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
   * @type {boolean} Whether the last thing taken was a `-separated` newline
   * string read's carriage return, given before the next byte was read, so
   * that a newline after it, if the next read is such a read too, is the
   * second byte of the same break, and is skipped.
   */
  #afterReturn = false;

  /**
   * @type {?Series} The series of value reads in progress, which the next
   * value read with the same parser goes on with if nothing else has been
   * read since (see {@link #readNext}); or `null` for none.
   */
  #series = null;

  /**
   * Constructs an instance.
   *
   * @param {FabricIota} iota The stream's `iota`.
   * @param {ByteSource} source Where the bytes come from.
   */
  constructor(iota, source) {
    super(iota);

    if (typeof source?.read !== 'function') {
      throw FlanArgError.mustBe('source', 'ByteSource');
    }

    this.#source = source;
  }

  //
  // Instance members
  //

  /**
   * @returns {ByteSource} Where the stream's bytes come from: what a stream
   * made again in another vat (see the manual's page on `vats`) reads from
   * too, with a buffer of its own.
   */
  get source() {
    return this.#source;
  }

  /**
   * @returns {boolean} Whether the stream is closed: by the program (or the
   * host, at the end of a program), or by whatever made its source, which
   * says so through the source's `closed`.
   */
  get closed() {
    return this.#closed || (this.#source.closed === true);
  }

  /**
   * Closes the stream, as the host does at the end of a program, which is
   * what the model method `close` does too: what was read but not handed
   * out is let go of, and the source is closed, if it can be. Closing a
   * closed stream does nothing.
   */
  close() {
    if (!this.closed) {
      this.#closed = true;
      this.#buffer = new Uint8Array(0);
      this.#start  = 0;
      this.#end    = 0;
      this.#source.close?.();
    }
  }

  /**
   * Reads the next value of a series in a value format, for a data format's
   * `read`: on success, takes the text the format skips before a value
   * (whitespace, and comments where it has them) and the value, and nothing
   * after it. On a syntax error (including invalid UTF-8), how much of the
   * input was taken is unspecified, so what a later read gives is unspecified
   * too. This is part of the internal reading interface, not a model method.
   *
   * @param {StreamParser} parser The format's parser.
   * @returns {?BaseFabricValue} The value, or `null` (`void`) if the input
   *   has none left.
   * @throws {FlanRuntimeError} Thrown if the stream is closed, or its
   *   source fails to read.
   * @throws {FlanSyntaxError} Thrown if the input is not well-formed in
   *   the format, located in the input as a whole.
   */
  readNext(parser) {
    this.#checkOpen();

    // Consecutive reads with the same parser, with nothing else read between
    // them, go on with one parser over one run of text, as a series is read
    // in one pass; anything else starts a series anew where the input is.
    let series = this.#series;

    if ((series === null) || (series.parser !== parser)
        || (series.at !== this.#position)) {
      this.#settle();
      series        = this.#newSeries(parser);
      series.reader = new (/** @type {*} */ (parser))(
        this.#textChunks(series, false), this.name,
        { origin: this.#tally.origin });
      this.#series  = series;
    }

    let value;

    try {
      value = series.reader.parseNext();
    } catch (e) {
      this.#series = null;
      throw e;
    }

    const chars = series.reader.consumedLength;
    const bytes = FabricInputStream.#bytesThrough(series, chars);

    this.#consume(bytes - series.bytes);
    series.chars = chars;
    series.bytes = bytes;
    series.at    = this.#position;
    this.#dropConsumed(series);

    return value;
  }


  /**
   * Reads the rest of the input as text, for a data format's `read`: all of
   * it, which may be empty. The input is then at its end. This is part of
   * the internal reading interface, not a model method.
   *
   * @returns {string} The text.
   * @throws {FlanRuntimeError} Thrown if the stream is closed, its
   *   source fails to read, or the text is longer than a string can be.
   * @throws {FlanSyntaxError} Thrown if the bytes are not well-formed
   *   UTF-8, located in the input as a whole.
   */
  readRestText() {
    this.#checkOpen();
    this.#fillAll();

    const rest = this.#available;
    const text = this.#decodeText(rest);

    this.#consume(rest);
    this.#atStringStart = false;

    return text;
  }

  /**
   * Reads the next string of `string` input, for a data format's `read`:
   * the text up to the next break (which is part of the string with a
   * `-terminated` split) or the end of the input, and the break. A newline
   * is `\n`, `\r`, or the pair `\r\n`; a null is the byte `0x00`. This is
   * part of the internal reading interface, not a model method.
   *
   * @param {boolean} newline Whether the break is a newline (and not a
   *   null).
   * @param {boolean} terminated Whether each string ends with its break and
   *   includes it (and is not what lies between breaks).
   * @returns {?FabricString} The string, or `null` (`void`) if there is none
   *   left.
   * @throws {FlanRuntimeError} Thrown if the stream is closed, or its
   *   source fails to read.
   */
  readSplit(newline, terminated) {
    this.#checkOpen();

    return this.#readString(newline, terminated);
  }

  /**
   * Reads the whole rest of the input as exactly one value in a value
   * format, for a data format's `read` (as `fvi`'s `whole-file` variant
   * reads a whole input): none, or a second one, is an error. Reads and
   * parses incrementally as input arrives, so a syntax error may be reported
   * before the end of the input (and before a later read error); on success
   * the input is at its end, and on a syntax error how much of the input was
   * taken is unspecified. This is part of the internal reading interface, not
   * a model method.
   *
   * @param {StreamParser} parser The format's parser.
   * @returns {BaseFabricValue} The value.
   * @throws {FlanRuntimeError} Thrown if the stream is closed, or its
   *   source fails to read.
   * @throws {FlanSyntaxError} Thrown if the input is not exactly one
   *   well-formed value in the format, located in the input as a whole.
   */
  readWhole(parser) {
    this.#checkOpen();
    this.#settle();

    const series = this.#newSeries();
    const value  = parser.parseOne(
      this.#textChunks(series, true), this.name,
      { origin: this.#tally.origin });

    this.#consume(this.#available);

    return value;
  }

  /**
   * Applies the model method `get isTerminal`: whether the stream's bytes
   * come from a terminal, as the host gives it (`false` if the host says
   * nothing). Reading it is fine on a closed stream.
   *
   * @returns {FabricBoolean} The answer.
   */
  ['_model_get isTerminal']() {
    return (this.#source.isTerminal === true)
      ? FabricBoolean.TRUE
      : FabricBoolean.FALSE;
  }

  /**
   * Applies the model method `close`: closes the stream, after which a read
   * of it is an error. Closing a closed stream does nothing.
   *
   * @returns {null} `void`.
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
    this.#fillAll();

    return this.#take(this.#available);
  }

  /**
   * Applies the model method `readByte`: reads the next byte.
   *
   * @returns {?FabricInt} The byte, or `null` (`void`) at the end of the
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
   * @returns {?FabricBlob} The bytes, or `null` (`void`) if the input has
   *   already ended.
   * @throws {FlanRuntimeError} Thrown if the count is not an `int`, or is
   *   negative.
   */
  _model_readBytes(count) {
    // A program's value, so checked: what it is is not known by construction.
    if (!(count instanceof FabricInt)) {
      throw FlanRuntimeError.methodArgClass(
        'readBytes', 1, 'Int', count.className);
    }

    this.#checkOpen();

    const wanted = count.value;

    if (wanted < 0n) {
      throw FlanRuntimeError.methodArgNegative('readBytes', 1, wanted);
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
   * Gets the capacity of the stream's byte buffer, in bytes. For unit tests,
   * which check that the buffer stays bounded while reading a large value.
   *
   * @returns {number} The buffer's length, in bytes.
   */
  _testing_bufferLength() {
    return this.#buffer.length;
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
   * @returns {string} The text.
   * @throws {FlanSyntaxError} Thrown if the bytes are not well-formed
   *   UTF-8, located in the input as a whole.
   * @throws {FlanRuntimeError} Thrown if the text is longer than a string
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
          throw FlanRuntimeError.textTooLong(max);
        }

        pieces.push(text);
      }

      decoder.finish();
    } catch (e) {
      if (e instanceof FlanSyntaxError) {
        const problem = Utf8Decoder.problemOf(this.#bytesAt(0, count));

        throw this.#utf8Error(problem?.offset ?? count);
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
   * Checks that the stream is open.
   *
   * @throws {FlanRuntimeError} Thrown if it is closed.
   */
  #checkOpen() {
    if (this.closed) {
      throw FlanRuntimeError.streamClosed(this.name, true);
    }
  }

  /**
   * Reads from the source until at least a count of bytes are available, or
   * the input ends.
   *
   * @param {number} count The count wanted.
   * @returns {boolean} Whether that many are available.
   * @throws {FlanRuntimeError} Thrown if the source fails to read.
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
        if (e instanceof FlanError) {
          throw e;
        }

        throw FlanRuntimeError.inputReadFailed(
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
   * Reads a string of `string` input: the text up to the next break (which
   * is part of the string with a `-terminated` split) or the end of the
   * input, and the break. A newline is `\n`, `\r`, or the pair `\r\n`; a
   * null is the byte `0x00`.
   *
   * @param {boolean} newline Whether the break is a newline (and not a
   *   null).
   * @param {boolean} terminated Whether each string includes its break.
   * @returns {?FabricString} The string, or `null` if there is none left.
   */
  #readString(newline, terminated) {
    if (this.#afterReturn) {
      // The last string ended at a carriage return given before the byte
      // after it was read: a newline here is the rest of that break.
      this.#afterReturn = false;

      if (newline && !terminated && this.#fill(1)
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
    // the byte after a carriage return. With a `-separated` split, whose
    // strings do not include their breaks, a carriage return whose next
    // byte has not been read yet ends the string at once, without waiting
    // for that byte (as for interactive input), and the next such read
    // skips a newline there.
    const isReturn = newline && (this.#buffer[this.#start + at] === 0x0d);
    const early    = isReturn && !terminated && (this.#available < (at + 2));
    const isPair   = isReturn && !early
      && this.#fill(at + 2)
      && (this.#buffer[this.#start + at + 1] === 0x0a);
    const breakLength = isPair ? 2 : 1;
    const text = this.#decodeText(terminated ? (at + breakLength) : at);

    this.#consume(at + breakLength);
    this.#atStringStart = !terminated;
    this.#afterReturn   = early;

    return new FabricString(text);
  }

  /**
   * Reads from the source until the input ends.
   *
   * @throws {FlanRuntimeError} Thrown if the source fails to read.
   */
  #fillAll() {
    while (this.#fill(this.#available + 1)) {
      // Keep reading.
    }
  }

  /**
   * Makes a series, starting at the first byte not yet handed out (see
   * {@link #textChunks}), its reader not yet made.
   *
   * @param {?StreamParser} [parser] The parser, or `null` (the default) for
   *   a read which reads text once, and is no series.
   * @returns {Series} The series.
   */
  #newSeries(parser = null) {
    const at = this.#position;

    return {
      parser, reader: null, chunks: [], chars: 0, bytes: 0, at,
      originBytes: at
    };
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
   * @yields {string} Each chunk, not empty.
   */
  *#textChunks(series, releaseAll) {
    const decoder = new Utf8Decoder(this.name);
    let   fed     = 0;
    let   chars   = 0;
    let   piece   = FabricInputStream.#FIRST_PIECE_SIZE;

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

      if ((at === this.#available) && !this.#fill(at + 1)) {
        try {
          decoder.finish();
        } catch (e) {
          if (e instanceof FlanSyntaxError) {
            throw this.#utf8Error(decoder.byteOffset - series.bytes);
          }

          throw e;
        }

        return;
      }

      const to        = Math.min(this.#available, at + piece);
      const byteStart = decoder.byteOffset;
      let   text;
      let   problem   = null;

      piece = Math.min(piece * 2, FabricInputStream.#BLOCK_SIZE);

      try {
        text = decoder.decode(this.#bytesAt(at, to));
      } catch (e) {
        if (!(e instanceof FlanSyntaxError)) {
          throw e;
        }

        // The text up to the problem is given out first. The decoder has not
        // changed, and holds the bytes from `byteOffset` to `fed`. Where the
        // problem is counts from the series' start, since the series' reads
        // may take more before the parser asks for more and meets it.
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
        throw this.#utf8Error(problem - series.bytes);
      }
    }
  }


  /**
   * Makes the syntax error for a byte sequence which is not well-formed
   * UTF-8, located in the input as a whole.
   *
   * @param {number} offset Where the sequence starts, counting from the first
   *   byte not yet handed out.
   * @returns {FlanSyntaxError} The error.
   */
  #utf8Error(offset) {
    this.#settle();

    const tally = this.#tally.copy();

    tally.add(this.#buffer, this.#start, this.#start + offset);

    const { line, column } = tally.origin;

    return FlanSyntaxError.invalidUtf8(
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
          : FabricInputStream.#utf8LengthOf(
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
