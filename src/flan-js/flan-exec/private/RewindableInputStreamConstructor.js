import { FabricClass } from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { Call } from '@this/flan-ast';
import {
  FabricInputStream, FabricRewindableInputStream
} from '@this/std-core';

import { Frames } from '#p/Frames';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/**
 * Registers the Flan constructor (`op new`) for `RewindableInputStream`:
 * `new RewindableInputStream(stream)`, which wraps an `InputStream` using the
 * current vat's `iota` factory.
 */
export class RewindableInputStreamConstructor {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {boolean} Whether the constructor has been registered. */
  static #registered = false;

  /**
   * Registers `RewindableInputStream`'s constructor with `FabricClass`, once.
   */
  static register() {
    if (!RewindableInputStreamConstructor.#registered) {
      RewindableInputStreamConstructor.#registered = true;
      FabricClass.registerConstructor(FabricRewindableInputStream.CLASS,
        (args, keywords) =>
          RewindableInputStreamConstructor.#construct(args, keywords));
    }
  }

  /**
   * Constructs a `RewindableInputStream`, as the class's `op new` (`new
   * RewindableInputStream(stream)`): its one positional argument is an
   * `InputStream`, with no keyword arguments.
   *
   * @param {Array<BaseFabricValue>} args The positional arguments.
   * @param {ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments.
   * @returns {FabricRewindableInputStream} The rewindable wrapper stream.
   */
  static #construct(args, keywords) {
    const method = Call.NEW_METHOD;

    if (args.length !== 1) {
      throw FlanRuntimeError.methodArgCount(method, 1, args.length);
    }

    for (const [key] of keywords) {
      throw FlanRuntimeError.methodNoKeyword(method, key);
    }

    const stream = args[0];

    if (!(stream instanceof FabricInputStream)) {
      throw FlanRuntimeError.methodArgClass(
        method, 1, FabricInputStream.CLASS_NAME, stream.className);
    }

    const iotaFactory = Frames.iotaFactoryElseNull();

    if (iotaFactory === null) {
      throw FlanArgError.mustBe('the evaluation', 'one of a vat');
    }

    return new FabricRewindableInputStream(
      iotaFactory.makeIota(stream.name), iotaFactory, stream);
  }

  static {
    Object.freeze(this);
  }
}
