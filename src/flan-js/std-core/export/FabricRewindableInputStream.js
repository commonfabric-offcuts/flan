import {
  FabricClass, FabricInt, IotaFactory
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';

import { InputStreamState } from '#p/InputStreamState';
import { RewindableState } from '#p/RewindableState';
import { FabricInputStream } from '#x/FabricInputStream';
import { FabricStreamMark } from '#x/FabricStreamMark';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('#p/InputStreamState').ByteSource} ByteSource */

/**
 * A rewindable wrapper around an input stream, per the manual's runtime
 * chapter: a final built-in subclass of `InputStream`, constructed in Flan
 * with `new RewindableInputStream(stream)`. It works wherever an `InputStream`
 * does (all data formats' `.read()`, `instanceof InputStream`, and
 * `:: InputStream` guards) and adds `.mark(maxBytes: ?n)`.
 *
 * All rewinding state, recorded byte blocks, and `maxBytes` enforcement live
 * in a shared {@link RewindableState}. Wrapping an existing
 * `RewindableInputStream` shares that state (no nested buffers); crossing a
 * vat via {@link #remake} also shares that state while binding the receiving
 * vat's `iota` factory for newly minted {@link FabricStreamMark} objects.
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
   * @param {FabricInputStream|RewindableState} source The stream to wrap, or
   *   a shared {@link RewindableState} (internal, for {@link #remake}).
   */
  constructor(iota, iotaFactory, source) {
    if (!(iotaFactory instanceof IotaFactory)) {
      throw FlanArgError.mustBe('iotaFactory', 'IotaFactory');
    }

    let rewindState;

    if (source instanceof RewindableState) {
      rewindState = source;
    } else if (source instanceof FabricRewindableInputStream) {
      rewindState = source.#rewindState;
    } else if (source instanceof FabricInputStream) {
      rewindState = new RewindableState(source.state, iota.name);
    } else {
      throw FlanArgError.mustBe('source', 'FabricInputStream');
    }

    // Hand the superclass a shared 0-byte placeholder state so no stream is
    // ever built without one, while avoiding pinning an old `#inner` buffer
    // across `rewind()`; every read routes through the overridden `state`.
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
   * @override
   * @returns {ByteSource} The wrapped stream's underlying byte source.
   */
  get source() {
    return this.#rewindState.source;
  }

  /**
   * @override
   * @returns {InputStreamState} The wrapper's current inner reading state.
   */
  get state() {
    return this.#rewindState.inner;
  }

  /**
   * Closes both this wrapper and its wrapped stream, freeing recorded history
   * and invalidating all live marks.
   *
   * @override
   */
  close() {
    this.#rewindState.close();
  }

  /**
   * Internal: for `VatSides` only. Makes another rewindable input stream
   * sharing this wrapper's {@link RewindableState} with a new `iota` and the
   * receiving vat's `iota` factory.
   *
   * @override
   * @param {FabricIota} iota The new stream's `iota`.
   * @param {IotaFactory} [iotaFactory] The receiving vat's `iota` factory.
   * @returns {FabricRewindableInputStream} The remade wrapper.
   */
  remake(iota, iotaFactory = this.#iotaFactory) {
    return new FabricRewindableInputStream(
      iota, iotaFactory, this.#rewindState);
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

    const mark = this.#rewindState.mark(limit, this.name);

    return new FabricStreamMark(
      this.#iotaFactory.makeIota(), this.#rewindState, mark, this.name);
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
   * `super()`, never read (this subclass overrides `get state()`).
   */
  static #UNUSED_STATE = new InputStreamState({ read: () => 0 });

  static {
    this._prot_keywordArgs('mark', ['maxBytes']);
    Object.freeze(this);
  }
}
