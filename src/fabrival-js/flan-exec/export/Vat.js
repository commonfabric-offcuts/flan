import { IotaFactory } from '@this/data-model';
import { BuiltIns } from '@this/std-core';

import { Environment } from '#x/Environment';

/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('@this/std-core').FabricOutputStream} FabricOutputStream */

/**
 * A vat, per the manual's runtime chapter: the place where identity-bearing
 * objects are made, with one thread of control. It has the maker of the
 * `iota`s made in it by evaluation (an {@link IotaFactory}), and it makes
 * the standard global environment, in which its built-in objects are bound
 * (`@this/std-core`'s `BuiltIns`). Expressions that are to share identities
 * are evaluated in environments made from one vat's
 * {@link Vat#globalEnvironment}; an object of one vat means nothing in
 * another.
 */
export class Vat {
  /** @type {IotaFactory} The maker of this vat's `iota`s. */
  #iotaFactory = new IotaFactory();

  /** @type {Environment} The standard global environment. */
  #globalEnvironment;

  /**
   * Constructs an instance, with nothing yet made in it but its built-in
   * objects.
   *
   * @param {object} [options] Options: `stdout` and `stderr`, each the print
   *   sink of the stream of that name, which is where what a program prints
   *   to the stream goes (see {@link FabricOutputStream}); `stdin`, the byte
   *   source the stream of that name reads from (see `@this/std-core`'s
   *   `FabricInputStream`); and `fileSystem`, the file opener the file
   *   system of that name opens files with (see `FabricFileSystem`). Each
   *   is `null` (the default) if the vat has no such object, in which case
   *   the name is not bound.
   */
  constructor(options = {}) {
    this.#globalEnvironment = Environment.fromBindings(
      BuiltIns.make(this.#iotaFactory, options), this.#iotaFactory);
    Object.freeze(this);
  }

  /**
   * @returns {Environment} The standard global environment: the bindings of
   * this vat's built-in objects, each under its name.
   */
  get globalEnvironment() {
    return this.#globalEnvironment;
  }

  /**
   * Makes an `iota`, with the next sequence number of this vat and no name.
   * This is what a call of the built-in function `iota` does.
   *
   * @returns {FabricIota} The `iota`.
   */
  makeIota() {
    return this.#iotaFactory.makeIota();
  }

  static {
    Object.freeze(this);
  }
}
