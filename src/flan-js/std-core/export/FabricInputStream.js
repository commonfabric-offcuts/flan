import {
  FabricBlob, FabricBoolean, FabricClass, FabricInt, FabricObject,
  FabricString
} from '@this/data-model';
import { FlanRuntimeError } from '@this/error';

import { InputStreamState } from '#p/InputStreamState';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('#p/InputStreamState').ByteSource} ByteSource */
/** @typedef {import('#p/InputStreamState').StreamParser} StreamParser */

/**
 * An input stream, per the manual's runtime chapter: an object which is a
 * place to read from, such as the standard input. It is a value of type
 * `object`, of the class which has the methods `readByte`, `readBytes`,
 * `readSome`, `readAll`, and `close`, and the getter `isTerminal`, the host's
 * fact of whether its bytes come from a terminal. Where the bytes come from is
 * its source, which whatever made the stream supplied. Every read waits until
 * its bytes are there or the input has ended, and the end of the input is
 * `void`. The stream knows no format: reading a value is the business of a
 * data format (see `FabricDataFormat`), whose `read` takes the stream as its
 * argument and reads through the stream's internal reading interface: the
 * plain methods {@link #readNext}, {@link #readWhole}, {@link #readSplit},
 * and {@link #readRestText}, which no program reaches.
 *
 * All mutable reading state (the source, byte buffer, byte position, line
 * and column tally, string-split flags, active parser series, and closed
 * state) lives in a shared {@link InputStreamState}, so that a stream remade
 * in another vat via {@link #remake} shares that state with the original.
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
 * `ByteTally`). Chunks released from a value read are tallied from their
 * already-decoded text as they are dropped, and other bytes are counted
 * lazily when the buffer lets go of them or when a value read starts.
 */
export class FabricInputStream extends FabricObject {
  /** @type {InputStreamState} The stream's shared mutable state. */
  #state;

  /**
   * Constructs an instance.
   *
   * @param {FabricIota} iota The stream's `iota`.
   * @param {ByteSource|InputStreamState} source Where the bytes come from, or
   *   a shared {@link InputStreamState} (internal).
   */
  constructor(iota, source) {
    super(iota);

    this.#state = (source instanceof InputStreamState)
      ? source
      : new InputStreamState(source);
  }

  //
  // Instance members
  //

  /**
   * @returns {boolean} Whether the stream is closed: by the program (or the
   * host, at the end of a program), or by whatever made its source, which
   * says so through the source's `closed`.
   */
  get closed() {
    return this.state.closed;
  }

  /**
   * @returns {ByteSource} Where the stream's bytes come from: shared with
   * every stream made again from this one in another vat (see {@link
   * #remake}).
   */
  get source() {
    return this.state.source;
  }

  /**
   * Internal: for `FabricRewindableInputStream` only.
   *
   * @returns {InputStreamState} The active reading state for this stream.
   * Subclasses that wrap another stream override this to supply their own
   * inner state.
   */
  get state() {
    return this.#state;
  }

  /**
   * Closes the stream, as the host does at the end of a program, which is
   * what the model method `close` does too: what was read but not handed
   * out is let go of, and the source is closed, if it can be. Closing a
   * closed stream does nothing.
   */
  close() {
    this.state.close();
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
   * @throws {import('@this/error').FlanSyntaxError} Thrown if the input is
   *   not well-formed in the format, located in the input as a whole.
   */
  readNext(parser) {
    return this.state.readNext(parser, this.name);
  }

  /**
   * Reads the rest of the input as text, for a data format's `read`: all of
   * it, which may be empty. The input is then at its end. This is part of
   * the internal reading interface, not a model method.
   *
   * @returns {string} The text.
   * @throws {FlanRuntimeError} Thrown if the stream is closed, its
   *   source fails to read, or the text is longer than a string can be.
   * @throws {import('@this/error').FlanSyntaxError} Thrown if the bytes are
   *   not well-formed UTF-8, located in the input as a whole.
   */
  readRestText() {
    return this.state.readRestText(this.name);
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
    const text = this.state.readSplit(newline, terminated, this.name);

    return (text === null) ? null : new FabricString(text);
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
   * @throws {import('@this/error').FlanSyntaxError} Thrown if the input is
   *   not exactly one well-formed value in the format, located in the input
   *   as a whole.
   */
  readWhole(parser) {
    return this.state.readWhole(parser, this.name);
  }

  /**
   * Internal: for `VatSides` only. Makes another input stream sharing this
   * one's underlying {@link InputStreamState} (its source, buffered bytes,
   * position, line and column tally, string-split state, active parser
   * series, and closed state), with a new `iota`.
   *
   * @param {FabricIota} iota The new stream's `iota`.
   * @returns {FabricInputStream} The remade stream.
   */
  remake(iota) {
    return new FabricInputStream(iota, this.state);
  }

  /**
   * Applies the model method `get isTerminal`: whether the stream's bytes
   * come from a terminal, as the host gives it (`false` if the host says
   * nothing). Reading it is fine on a closed stream.
   *
   * @returns {FabricBoolean} The answer.
   */
  ['_model_get isTerminal']() {
    return this.state.isTerminal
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
    return this.state.readAll(this.name);
  }

  /**
   * Applies the model method `readByte`: reads the next byte.
   *
   * @returns {?FabricInt} The byte, or `null` (`void`) at the end of the
   *   input.
   */
  _model_readByte() {
    const byte = this.state.readByte(this.name);

    return (byte === null) ? null : FabricInt.from(byte);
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

    this.state.checkOpen(this.name);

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

    return this.state.readBytes(limit, this.name);
  }

  /**
   * Applies the model method `readSome`: reads what has arrived, at least one
   * byte and at most `maxBytes`, waiting only if nothing has arrived; `void`
   * at the end of the input. A `maxBytes` of `0` gives an empty `blob`
   * without reading.
   *
   * @param {BaseFabricValue} maxBytes The maximum count, an `int` at least
   *   `0`.
   * @returns {?FabricBlob} The bytes, or `null` (`void`) at the end of the
   *   input.
   * @throws {FlanRuntimeError} Thrown if `maxBytes` is not an `int`, or is
   *   negative, or if the stream is closed.
   */
  _model_readSome(maxBytes) {
    if (!(maxBytes instanceof FabricInt)) {
      throw FlanRuntimeError.methodArgClass(
        'readSome', 1, 'Int', maxBytes.className);
    }

    this.state.checkOpen(this.name);

    const wanted = maxBytes.value;

    if (wanted < 0n) {
      throw FlanRuntimeError.methodArgNegative('readSome', 1, wanted);
    } else if (wanted === 0n) {
      return new FabricBlob(new Uint8Array(0));
    }

    const limit = (wanted > BigInt(Number.MAX_SAFE_INTEGER))
      ? Number.MAX_SAFE_INTEGER
      : Number(wanted);

    return this.state.readSomeBlob(limit, this.name);
  }

  /**
   * Gets the capacity of the stream's byte buffer, in bytes. For unit tests,
   * which check that the buffer stays bounded while reading a large value.
   *
   * @returns {number} The buffer's length, in bytes.
   */
  _testing_bufferLength() {
    return this.state.bufferLength;
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'InputStream';

  /**
   * @type {FabricClass} The class of these objects, `InputStream`, sealed so
   * only built-in subclasses (`RewindableInputStream`) may extend it.
   */
  static CLASS = FabricClass.define(
    'InputStream', FabricClass.OBJECT, { sealed: true });

  /**
   * Internal: for `@this/std-builtins` only. Makes a shared stream state over
   * a byte source, so that multiple vats built from one import resolution
   * share the same buffered bytes, position, and closed state.
   *
   * @param {ByteSource} source Where the bytes come from.
   * @returns {InputStreamState} The shared state.
   */
  static makeState(source) {
    return new InputStreamState(source);
  }

  static {
    Object.freeze(this);
  }
}
