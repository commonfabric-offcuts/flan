import { SystemIotas } from '@this/data-model';
import { FabricError } from '@this/std-core';

import { ErrorValues } from '#p/ErrorValues';
import { VatSides } from '#p/VatSides';

/** @typedef {import('@this/error').FlanRuntimeError} FlanRuntimeError */
/** @typedef {import('#p/VatSides').VatSide} VatSide */

/**
 * An error which no code is told of by a call which raised it, and so which is
 * for the supervisors above where it arose, or at last for the host (see
 * "Supervisors" on the manual's page on vats).
 */
export class UnhandledError {
  /** @type {FlanRuntimeError} The error, as a host is to have it. */
  #error;

  /**
   * @type {?VatSide} The vat which the `Error` that `#error` carries is of, or
   * `null` if it carries none, being the system's own.
   */
  #side;

  /**
   * Constructs an instance.
   *
   * @param {FlanRuntimeError} error The error. If `side` is `null`, it is of a
   *   problem which is data.
   * @param {?VatSide} [side] The vat which the `Error` that it carries is of,
   *   or `null` (the default) if it carries none.
   */
  constructor(error, side = null) {
    this.#error = error;
    this.#side  = side;
    Object.freeze(this);
  }

  /** @returns {FlanRuntimeError} The error, as a host is to have it. */
  get error() {
    return this.#error;
  }

  /**
   * Gets the error as an `Error` of a given vat's.
   *
   * @param {VatSide} to The vat.
   * @param {boolean} isReached Whether the vat's program is given it, and so
   *   whether it takes a number of the vat's. If not, it is only to cross into
   *   another vat.
   * @returns {FabricError} The `Error`.
   */
  valueIn(to, isReached) {
    if (this.#side !== null) {
      return VatSides.remade(
        /** @type {FabricError} */ (this.#error.value), this.#side, to);
    }

    const { name, facts } = /** @type {{ name: string, facts: * }} */ (
      this.#error.problem);

    const iotas = isReached ? to.iotaFactory : SystemIotas.INTERNAL;

    return new FabricError(
      iotas.makeIota(), ErrorValues.problemValueOf(name, facts), null, []);
  }

  static {
    Object.freeze(this);
  }
}
