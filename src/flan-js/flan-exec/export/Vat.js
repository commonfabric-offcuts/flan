import { IotaFactory } from '@this/data-model';
import { BuiltIns } from '@this/std-builtins';
import { FabricBreaker } from '@this/std-core';

import { Environment } from '#x/Environment';

/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('@this/std-core').FabricOutputStream} FabricOutputStream */

/**
 * A vat, per the manual's runtime chapter: the place where identity-bearing
 * objects are made, with one thread of control. It has the maker of the
 * `iota`s made in it by evaluation (an {@link IotaFactory}), and it makes
 * the standard global environment, in which its built-in objects are bound
 * (`@this/std-builtins`' `BuiltIns`). Expressions that are to share identities
 * are evaluated in environments made from one vat's
 * {@link Vat#globalEnvironment}; an object of one vat means nothing in
 * another.
 */
export class Vat {
  /** @type {IotaFactory} The maker of this vat's `iota`s. */
  #iotaFactory = new IotaFactory();

  /** @type {Environment} The standard global environment. */
  #globalEnvironment;

  /** @type {?FabricBreaker} The exit breaker, if the vat has one. */
  #exit;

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
   *   the name is not bound. And `exit`: whether the vat has an exit breaker,
   *   bound to `exit` (`false` by default); a host which asks for one must
   *   catch its escape at a program's top, with {@link #exitStatusOf}. And
   *   `terminal`: the facility the terminal object reaches the controlling
   *   terminal through (see `FabricTerminal`), `null` (the default) for
   *   none; the vat has a terminal object either way, which without one
   *   answers as "no terminal."
   */
  constructor(options = {}) {
    this.#globalEnvironment = Environment.fromBindings(
      BuiltIns.make(this.#iotaFactory, options), this.#iotaFactory);

    const exit =
      this.#globalEnvironment.lookupElseNull(FabricBreaker.EXIT_NAME);

    this.#exit = (exit instanceof FabricBreaker) ? exit : null;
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
   * Gets the exit status a thrown value gives, if it is an escape by this
   * vat's exit breaker (a call of `exit.break(...)`): what a host which runs
   * a program in this vat catches at the program's top, to end the run with
   * that status.
   *
   * @param {*} thrown A value which was thrown.
   * @returns {?number} The status, 0 through 255, or `null` if `thrown` is
   *   not an escape by the exit breaker (or the vat has none).
   */
  exitStatusOf(thrown) {
    return (this.#exit === null) ? null : this.#exit.exitStatusOf(thrown);
  }

  /**
   * Marks the program run in this vat as finished: after this, a call of
   * `exit.break(...)` is an error. A host calls this when the program ends,
   * however it ends.
   */
  finish() {
    this.#exit?.finish();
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
