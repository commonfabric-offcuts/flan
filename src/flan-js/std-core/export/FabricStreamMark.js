import {
  FabricBoolean, FabricClass, FabricObject
} from '@this/data-model';
import { FlanArgError } from '@this/error';

import { RewindableState } from '#p/RewindableState';
import { ActiveReads } from '#x/ActiveReads';

/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('#p/RewindableState').RewindMark} RewindMark */

/**
 * A mark placed on a `RewindableInputStream`, per the manual's page on
 * `StreamMark`: an object of class `StreamMark`, with `.rewind()`,
 * `.release()`, and `.isLive`.
 *
 * A mark stays live across `.rewind()` until `.release()`, invalidation by
 * rewinding to an earlier mark, or closing either stream. It is not
 * constructable with `new`; programs obtain one from
 * `RewindableInputStream#mark()`. Across vats, a `StreamMark` crosses as a
 * `Forwarder`.
 */
export class FabricStreamMark extends FabricObject {
  /** @type {RewindableState} The owning rewindable stream state. */
  #rewindState;

  /** @type {RewindMark} The underlying mark handle. */
  #mark;

  /** @type {?string} The stream name for closed-stream errors, or `null`. */
  #path;

  /**
   * Constructs an instance.
   *
   * @param {FabricIota} iota The mark's `iota`.
   * @param {RewindableState} rewindState The owning rewindable state.
   * @param {RewindMark} mark The underlying mark handle.
   * @param {?string} path The stream's name, or `null`.
   */
  constructor(iota, rewindState, mark, path) {
    super(iota);

    if (!(rewindState instanceof RewindableState)) {
      throw FlanArgError.mustBe('rewindState', 'RewindableState');
    } else if ((typeof mark !== 'object') || (mark === null)) {
      throw FlanArgError.mustBe('mark', 'RewindMark');
    }

    this.#rewindState = rewindState;
    this.#mark        = mark;
    this.#path        = path;
  }

  //
  // Instance members
  //

  /**
   * Releases this mark, freeing any recorded bytes no longer needed.
   * Idempotent.
   */
  release() {
    if (ActiveReads.active) {
      ActiveReads.run(this.#rewindState, () => {
        this.#rewindState.release(this.#mark);
      });
      return;
    }

    this.#rewindState.release(this.#mark);
  }

  /**
   * Rewinds the stream to where this mark was placed, keeping this mark live
   * and invalidating marks strictly past its position.
   */
  rewind() {
    if (ActiveReads.active) {
      ActiveReads.run(this.#rewindState, () => {
        this.#rewindState.rewind(this.#mark, this.#path);
      });
      return;
    }

    this.#rewindState.rewind(this.#mark, this.#path);
  }

  /**
   * Applies the model method `get isLive`: whether this mark has not been
   * released or invalidated and its stream is still open.
   *
   * @returns {FabricBoolean} The result.
   */
  ['_model_get isLive']() {
    return FabricBoolean.from(this.#mark.isLive);
  }

  /**
   * Applies the model method `release`: releases this mark, freeing any
   * recorded bytes no longer needed. Idempotent.
   *
   * @returns {null} `void`.
   */
  _model_release() {
    this.release();
    return null;
  }

  /**
   * Applies the model method `rewind`: rewinds the stream to where this mark
   * was placed, keeping this mark live and invalidating marks strictly past
   * its position.
   *
   * @returns {null} `void`.
   */
  _model_rewind() {
    this.rewind();
    return null;
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'StreamMark';

  /** @type {FabricClass} The class of these objects, `StreamMark`. */
  static CLASS = FabricClass.define('StreamMark');

  static {
    Object.freeze(this);
  }
}
