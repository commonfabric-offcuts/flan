import {
  FabricBlob, FabricBoolean, FabricClass, FabricInt, FabricObject
} from '@this/data-model';
import { FlanRuntimeError } from '@this/error';

import { InputStreamState } from '#p/InputStreamState';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('#p/InputStreamState').ByteSource} ByteSource */

/**
 * An input stream, per the manual's page on `InputStream`: an object which is a
 * place to read bytes from, such as the standard input. It is a value of type
 * `object`, of the class which has the methods `readByte`, `readBytes`,
 * `readSome`, `readAll`, and `close`, and the getter `isTerminal`, the host's
 * fact of whether its bytes come from a terminal. Where the bytes come from is
 * its source, which whatever made the stream supplied. Every read waits until
 * its bytes are there or the input has ended, and the end of the input is
 * `void`. The stream has no format of its own, does not rewind, and does not
 * count lines or columns: rewinding and locations live in
 * `FabricRewindableInputStream`, and format reading lives in
 * `@this/std-builtins`.
 *
 * All mutable reading state (the source, byte buffer, and closed state) lives
 * in a shared {@link InputStreamState}, so that a stream remade in another vat
 * via {@link #remake} shares that state with the original.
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
   * host, at the end of a program), or by whatever made its source, for which
   * the source's `closed` is `true`.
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
   * @returns {?string} What the locations of text read from the stream name its
   * source by, or `null` for nothing. It is the stream's name (a file's is its
   * path), but for a source which has a name of its own, as the standard input
   * does. It is the same for a stream made again from this one.
   */
  get sourceName() {
    return this.state.sourceName ?? this.name;
  }

  /**
   * Internal: for `FabricRewindableInputStream` and `@this/std-builtins` only.
   *
   * @returns {InputStreamState} The shared mutable byte-reading state.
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
   * Internal: for `VatSides` only. Makes another input stream sharing this
   * one's underlying {@link InputStreamState} (its source, buffered bytes,
   * and closed state), with a new `iota`.
   *
   * @param {FabricIota} iota The new stream's `iota`.
   * @returns {FabricInputStream} The remade stream.
   */
  remake(iota) {
    return new FabricInputStream(iota, this.state);
  }

  /**
   * Applies the model method `get isTerminal`: whether the stream's bytes
   * come from a terminal, as the host gives it (`false` if the host does not
   * give it). Reading it is fine on a closed stream.
   *
   * @returns {FabricBoolean} The result.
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
   * share the same buffered bytes and closed state.
   *
   * @param {ByteSource} source Where the bytes come from.
   * @param {?string} [sourceName] The source's name, if it is not that of the
   *   stream (see {@link #sourceName}), or `null`.
   * @returns {InputStreamState} The shared state.
   */
  static makeState(source, sourceName = null) {
    return new InputStreamState(source, sourceName);
  }

  static {
    Object.freeze(this);
  }
}
