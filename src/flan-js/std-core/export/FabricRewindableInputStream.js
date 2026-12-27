import {
  FabricBlob, FabricBoolean, FabricClass, FabricInt, FabricRecord, IotaFactory
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';

import { InputStreamState } from '#p/InputStreamState';
import { RewindableState } from '#p/RewindableState';
import { ActiveReads } from '#x/ActiveReads';
import { FabricInputStream } from '#x/FabricInputStream';
import { FabricStreamMark } from '#x/FabricStreamMark';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('#p/InputStreamState').ByteSource} ByteSource */

/**
 * A rewindable wrapper around an input stream, per the manual's page on
 * `RewindableInputStream`: a final built-in subclass of `InputStream`,
 * constructed in Flan with `new RewindableInputStream(stream)`. Within its own
 * vat it works wherever an `InputStream` does (all data formats' `.read()`,
 * `instanceof InputStream`, and `:: InputStream` guards) and adds
 * `.mark(maxBytes: ?n)` and `.location`.
 *
 * A wrapper counts bytes, lines, and columns from its own start (`byte: 0`,
 * `line: 1`, `column: 1`), whatever was read from the wrapped stream before
 * wrapping. All rewinding state, recorded byte blocks, and `maxBytes`
 * enforcement live in a lean {@link RewindableState} (with no inner
 * `InputStreamState`), private to the vat that created the wrapper. Wrapping
 * an existing `RewindableInputStream` in the same vat shares that state (no
 * nested buffers); across vats, a `RewindableInputStream` crosses as a
 * `Forwarder`.
 */
export class FabricRewindableInputStream extends FabricInputStream {
  /** @type {RewindableState} The shared rewindable state. */
  #rewindState;

  /** @type {IotaFactory} The vat's `iota` factory for minting marks. */
  #iotaFactory;

  /**
   * Constructs an instance.
   *
   * @param {FabricIota} iota The wrapper stream's `iota`.
   * @param {IotaFactory} iotaFactory The vat's `iota` factory.
   * @param {FabricInputStream} source The stream to wrap.
   */
  constructor(iota, iotaFactory, source) {
    if (!(iotaFactory instanceof IotaFactory)) {
      throw FlanArgError.mustBe('iotaFactory', 'IotaFactory');
    }

    let rewindState;

    if (source instanceof FabricRewindableInputStream) {
      rewindState = source.#rewindState;
    } else if (source instanceof FabricInputStream) {
      rewindState = new RewindableState(source.state, iota.name);
    } else {
      throw FlanArgError.mustBe('source', 'FabricInputStream');
    }

    super(iota, FabricRewindableInputStream.#UNUSED_STATE);

    this.#rewindState = rewindState;
    this.#iotaFactory = iotaFactory;
  }

  //
  // Instance members
  //

  /**
   * @override
   * @returns {boolean} Whether the wrapper or its wrapped stream is closed.
   */
  get closed() {
    return this.#rewindState.closed;
  }

  /**
   * Internal: for `@this/std-builtins` same-vat format-reader fast path only.
   *
   * @returns {RewindableState} The wrapper's rewindable state.
   */
  get rewindState() {
    return this.#rewindState;
  }

  /**
   * @override
   * @returns {ByteSource} The wrapped stream's underlying byte source.
   */
  get source() {
    return this.#rewindState.source;
  }

  /**
   * @override
   * @returns {?string} The name of the wrapped stream's source, or this
   * stream's name if that has none of its own.
   */
  get sourceName() {
    return this.#rewindState.sourceName ?? this.name;
  }

  /**
   * Closes both this wrapper and its wrapped stream, freeing recorded history
   * and invalidating all live marks.
   *
   * @override
   */
  close() {
    if (ActiveReads.active && !ActiveReads.aborting) {
      ActiveReads.run(this.#rewindState, () => this.#rewindState.close());
      return;
    }

    this.#rewindState.close();
  }

  /**
   * Applies the model method `get isTerminal`: whether the wrapped stream's
   * bytes come from a terminal. Readable whether or not closed.
   *
   * @override
   * @returns {FabricBoolean} The result.
   */
  ['_model_get isTerminal']() {
    return this.#rewindState.isTerminal
      ? FabricBoolean.TRUE
      : FabricBoolean.FALSE;
  }

  /**
   * Applies the model method `get location`: the `0`-based byte offset and
   * `1`-based line and column of the next byte to be read, counted from where
   * this wrapper started. Readable whether or not the stream is closed.
   *
   * @returns {FabricRecord} `{ byte, column, line }`.
   */
  ['_model_get location']() {
    const { byte, line, column } = this.#track(
      () => this.#rewindState.location);

    return new FabricRecord([
      ['byte', FabricInt.from(byte)],
      ['column', FabricInt.from(column)],
      ['line', FabricInt.from(line)]
    ]);
  }

  /**
   * Applies the model method `close`.
   *
   * @override
   * @returns {null} `void`.
   */
  _model_close() {
    this.close();
    return null;
  }

  /**
   * Applies the model method `mark`: places a mark at the current reading
   * position, optionally bounded by the keyword argument `maxBytes`.
   *
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] Keyword
   *   arguments (optional `maxBytes :: Int`), or `null` for none.
   * @returns {FabricStreamMark} The new mark.
   * @throws {FlanRuntimeError} Thrown if `maxBytes` is not a non-negative
   *   `Int`, or if the stream is closed.
   */
  _model_mark(keywords = null) {
    let limit = Infinity;

    if (keywords !== null) {
      const value = keywords.get('maxBytes');

      if (value !== undefined) {
        if (!(value instanceof FabricInt)) {
          throw FlanRuntimeError.optionClass(
            'maxBytes', ['Int'], value.className, 'keyword');
        }

        const n = value.value;

        if (n < 0n) {
          throw FlanRuntimeError.optionNegative('maxBytes', n, 'keyword');
        }

        limit = (n > BigInt(Number.MAX_SAFE_INTEGER)) ? Infinity : Number(n);
      }
    }

    return this.#track(() => {
      const mark = this.#rewindState.mark(limit, this.name);

      return new FabricStreamMark(
        this.#iotaFactory.makeIota(), this.#rewindState, mark, this.name);
    });
  }

  /**
   * Applies the model method `readAll`: reads the rest of the input.
   *
   * @override
   * @returns {FabricBlob} The bytes, possibly none.
   */
  _model_readAll() {
    return this.#track(() => this.#rewindState.readAll(this.name));
  }

  /**
   * Applies the model method `readByte`: reads the next byte.
   *
   * @override
   * @returns {?FabricInt} The byte, or `null` (`void`) at EOF.
   */
  _model_readByte() {
    return this.#track(() => {
      const byte = this.#rewindState.readByte(this.name);

      return (byte === null) ? null : FabricInt.from(byte);
    });
  }

  /**
   * Applies the model method `readBytes`: reads up to a count of bytes, fewer
   * only at EOF.
   *
   * @override
   * @param {BaseFabricValue} count The count, an `int` at least `0`.
   * @returns {?FabricBlob} The bytes, or `null` (`void`) at EOF.
   */
  _model_readBytes(count) {
    if (!(count instanceof FabricInt)) {
      throw FlanRuntimeError.methodArgClass(
        'readBytes', 1, 'Int', count.className);
    }

    this.#rewindState.checkOpen(this.name);

    const wanted = count.value;

    if (wanted < 0n) {
      throw FlanRuntimeError.methodArgNegative('readBytes', 1, wanted);
    } else if (wanted === 0n) {
      return new FabricBlob(new Uint8Array(0));
    }

    const limit = (wanted > BigInt(Number.MAX_SAFE_INTEGER))
      ? Number.MAX_SAFE_INTEGER
      : Number(wanted);

    return this.#track(() => this.#rewindState.readBytes(limit, this.name));
  }

  /**
   * Applies the model method `readSome`: reads what has arrived (1..`maxBytes`
   * bytes) without waiting for more than one underlying read, or `void` at
   * EOF.
   *
   * @override
   * @param {BaseFabricValue} maxBytes The maximum count, an `int` at least `0`.
   * @returns {?FabricBlob} The bytes, or `null` (`void`) at EOF.
   */
  _model_readSome(maxBytes) {
    if (!(maxBytes instanceof FabricInt)) {
      throw FlanRuntimeError.methodArgClass(
        'readSome', 1, 'Int', maxBytes.className);
    }

    this.#rewindState.checkOpen(this.name);

    const wanted = maxBytes.value;

    if (wanted < 0n) {
      throw FlanRuntimeError.methodArgNegative('readSome', 1, wanted);
    } else if (wanted === 0n) {
      return new FabricBlob(new Uint8Array(0));
    }

    const limit = (wanted > BigInt(Number.MAX_SAFE_INTEGER))
      ? Number.MAX_SAFE_INTEGER
      : Number(wanted);

    return this.#track(() => this.#rewindState.readSomeBlob(limit, this.name));
  }

  /**
   * Gets the number of recorded history blocks currently allocated. For unit
   * tests.
   *
   * @returns {number} Allocated 64 KiB block count.
   */
  _testing_historyBlockCount() {
    return this.#rewindState.historyBlockCount;
  }

  /**
   * Gets the number of recorded history bytes currently retained. For unit
   * tests.
   *
   * @returns {number} Retained history bytes.
   */
  _testing_historyBytes() {
    return this.#rewindState.historyBytes;
  }

  /**
   * Runs `fn` under {@link ActiveReads} when a REPL entry is evaluating.
   *
   * @template T
   * @param {() => T} fn The stream operation.
   * @returns {T} What `fn` returns.
   */
  #track(fn) {
    return ActiveReads.active
      ? ActiveReads.run(this.#rewindState, fn)
      : fn();
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'RewindableInputStream';

  /**
   * @type {FabricClass} The class of these objects, `RewindableInputStream`,
   * a built-in subclass of `InputStream`.
   */
  static CLASS = FabricClass.define(
    'RewindableInputStream', FabricInputStream.CLASS);

  /**
   * @type {InputStreamState} Shared 0-byte placeholder state passed to
   * `super()`, never used (all reads and state route through `#rewindState`).
   */
  static #UNUSED_STATE = new InputStreamState({ read: () => 0 });

  static {
    this._prot_keywordArgs('mark', ['maxBytes']);
    Object.freeze(this);
  }
}
