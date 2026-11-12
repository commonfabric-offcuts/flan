import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricString } from '#x/FabricString';

/**
 * A `FabricValue` of type `unavailable`: a marker standing in for data that is
 * not available, saying why. The reason is `pending`, `syncing`, or `error`;
 * only `error` carries an error kind, and optionally an error message.
 */
export class FabricUnavailable extends BaseFabricValue {
  /** @type {FabricString} The reason. */
  #reason;

  /** @type {?FabricString} The error kind, if the reason is `error`. */
  #errorKind;

  /** @type {?FabricString} The error message, if any. */
  #errorMessage;

  /**
   * Constructs an instance.
   *
   * @param {string|FabricString} reason The reason, one of
   *   {@link FabricUnavailable.REASONS}.
   * @param {?(string|FabricString)} [errorKind] The error kind, one of
   *   {@link FabricUnavailable.ERROR_KINDS}. Required iff `reason` is
   *   `error`.
   * @param {?(string|FabricString)} [errorMessage] The error message. Only
   *   allowed when `reason` is `error`.
   */
  constructor(reason, errorKind = null, errorMessage = null) {
    super();

    this.#reason       = FabricString.from(reason);
    this.#errorKind    = (errorKind === null)
      ? null
      : FabricString.from(errorKind);
    this.#errorMessage = (errorMessage === null)
      ? null
      : FabricString.from(errorMessage);

    const isError = (this.#reason.value === 'error');

    if (!FabricUnavailable.REASONS.includes(this.#reason.value)) {
      throw FabrivalArgumentError.unavailableUnknownReason(this.#reason.value);
    } else if (isError && (this.#errorKind === null)) {
      throw FabrivalArgumentError.unavailableErrorNeedsKind();
    } else if (!isError && (this.#errorKind !== null)) {
      throw FabrivalArgumentError.unavailableReasonTakesNoKind(
        this.#reason.value);
    } else if (!isError && (this.#errorMessage !== null)) {
      throw FabrivalArgumentError.unavailableReasonTakesNoMessage(
        this.#reason.value);
    } else if (isError
        && !FabricUnavailable.ERROR_KINDS.includes(this.#errorKind.value)) {
      throw FabrivalArgumentError.unavailableUnknownErrorKind(
        this.#errorKind.value);
    }
  }

  //
  // Instance members
  //

  /** @returns {?string} The error kind, or `null` if this value has none. */
  get errorKind() {
    return this.#errorKind?.value ?? null;
  }

  /** @returns {?string} The error message, or `null` if this value has none. */
  get errorMessage() {
    return this.#errorMessage?.value ?? null;
  }

  /** @returns {string} The reason. */
  get reason() {
    return this.#reason.value;
  }

  /** @override */
  _impl_equals(other) {
    return (this.reason === other.reason)
      && (this.errorKind === other.errorKind)
      && (this.errorMessage === other.errorMessage);
  }

  /**
   * @returns {FabricString} The error kind.
   * @throws {FabrivalRuntimeError} Thrown if this value carries no error kind.
   */
  get _model_errorKind() {
    if (this.#errorKind === null) {
      throw FabrivalRuntimeError.noErrorKind(this.reason);
    }

    return this.#errorKind;
  }

  /**
   * @returns {FabricString} The error message.
   * @throws {FabrivalRuntimeError} Thrown if this value carries no error
   *   message.
   */
  get _model_errorMessage() {
    if (this.#errorMessage === null) {
      throw FabrivalRuntimeError.noErrorMessage();
    }

    return this.#errorMessage;
  }

  /** @returns {FabricString} The model accessor `.reason`: the reason. */
  get _model_reason() {
    return this.#reason;
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'unavailable';

  /** @type {ReadonlyArray<string>} The allowed reasons. */
  static REASONS = Object.freeze(['pending', 'syncing', 'error']);

  /** @type {ReadonlyArray<string>} The allowed error kinds. */
  static ERROR_KINDS = Object.freeze([
    'general', 'schemaMismatch', 'invalidInput', 'network', 'decode', 'compile', 'provider', 'sync'
  ]);

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
