import { BaseFabricValue } from '#x/data-model/BaseFabricValue';
import { FabricString } from '#x/data-model/FabricString';
import { FabricAccessError } from '#x/error';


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
    this.#errorKind    = (errorKind === null) ? null : FabricString.from(errorKind);
    this.#errorMessage = (errorMessage === null) ? null : FabricString.from(errorMessage);

    const isError = (this.#reason.value === 'error');

    if (!FabricUnavailable.REASONS.includes(this.#reason.value)) {
      throw new TypeError(`Unknown unavailable reason: ${JSON.stringify(this.#reason.value)}.`);
    } else if (isError && (this.#errorKind === null)) {
      throw new TypeError('Unavailable reason `error` requires an error kind.');
    } else if (!isError && (this.#errorKind !== null)) {
      throw new TypeError(`Unavailable reason \`${this.#reason.value}\` does not take an error kind.`);
    } else if (!isError && (this.#errorMessage !== null)) {
      throw new TypeError(`Unavailable reason \`${this.#reason.value}\` does not take an error message.`);
    } else if (isError && !FabricUnavailable.ERROR_KINDS.includes(this.#errorKind.value)) {
      throw new TypeError(`Unknown unavailable error kind: ${JSON.stringify(this.#errorKind.value)}.`);
    }

    Object.freeze(this);
  }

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
   * @throws {FabricAccessError} Thrown if this value carries no error kind.
   */
  get _model_errorKind() {
    if (this.#errorKind === null) {
      throw new FabricAccessError(`Cannot get \`.errorKind\` of an \`unavailable\` with reason \`${this.reason}\`.`);
    }

    return this.#errorKind;
  }

  /**
   * @returns {FabricString} The error message.
   * @throws {FabricAccessError} Thrown if this value carries no error message.
   */
  get _model_errorMessage() {
    if (this.#errorMessage === null) {
      throw new FabricAccessError('Cannot get `.errorMessage` of an `unavailable` that carries no message.');
    }

    return this.#errorMessage;
  }

  /** @override */
  get _model_reason() {
    return this.#reason;
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'unavailable';

  /** @type {Array<string>} The allowed reasons. */
  static REASONS = Object.freeze(['pending', 'syncing', 'error']);

  /** @type {Array<string>} The allowed error kinds. */
  static ERROR_KINDS = Object.freeze([
    'general', 'schemaMismatch', 'invalidInput', 'network', 'decode', 'compile', 'provider', 'sync'
  ]);

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
