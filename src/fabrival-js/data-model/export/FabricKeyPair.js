import { FabrivalArgumentError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricBytes } from '#x/FabricBytes';
import { FabricString } from '#x/FabricString';

/**
 * A `FabricValue` of type `keyPair`: an asymmetric key pair, as the name of
 * its algorithm plus the raw bytes of its public and private keys. The
 * language attaches no meaning to the algorithm name and does not validate the
 * key bytes against it.
 */
export class FabricKeyPair extends BaseFabricValue {
  /** @type {FabricString} The algorithm name. */
  #algorithm;

  /** @type {FabricBytes} The public key. */
  #publicKey;

  /** @type {FabricBytes} The private key. */
  #privateKey;

  /**
   * Constructs an instance.
   *
   * @param {string|FabricString} algorithm The algorithm name, non-empty.
   * @param {FabricBytes} publicKey The public key.
   * @param {FabricBytes} privateKey The private key.
   */
  constructor(algorithm, publicKey, privateKey) {
    super();

    this.#algorithm = FabricString.from(algorithm);

    if (this.#algorithm.value === '') {
      throw FabrivalArgumentError.mustBeNonEmpty('algorithm');
    } else if (!(publicKey instanceof FabricBytes)) {
      throw FabrivalArgumentError.mustBe('publicKey', 'FabricBytes');
    } else if (!(privateKey instanceof FabricBytes)) {
      throw FabrivalArgumentError.mustBe('privateKey', 'FabricBytes');
    }

    this.#publicKey  = publicKey;
    this.#privateKey = privateKey;
  }

  //
  // Instance members
  //

  /** @returns {string} The algorithm name. */
  get algorithm() {
    return this.#algorithm.value;
  }

  /** @returns {FabricBytes} The private key. */
  get privateKey() {
    return this.#privateKey;
  }

  /** @returns {FabricBytes} The public key. */
  get publicKey() {
    return this.#publicKey;
  }

  /** @override */
  _impl_equals(other) {
    return (this.algorithm === other.algorithm)
      && this.#publicKey.equals(other.publicKey)
      && this.#privateKey.equals(other.privateKey);
  }

  /** @returns {FabricString} The model accessor `.algorithm`: the algorithm. */
  get _model_algorithm() {
    return this.#algorithm;
  }

  /**
   * @returns {FabricBytes} The model accessor `.privateKey`: the private
   * key.
   */
  get _model_privateKey() {
    return this.#privateKey;
  }

  /** @returns {FabricBytes} The model accessor `.publicKey`: the public key. */
  get _model_publicKey() {
    return this.#publicKey;
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'keyPair';

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
