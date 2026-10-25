import { BaseFabricValue } from '#x/data-model/BaseFabricValue';
import { FabricString } from '#x/data-model/FabricString';


/**
 * A `FabricValue` of type `symbol`: a name used as a value, like a Lisp symbol
 * or a registered JS `Symbol`. Two symbols with the same string are equal.
 */
export class FabricSymbol extends BaseFabricValue {
  /** @type {FabricString} The symbol's string. */
  #string;

  /**
   * Constructs an instance.
   *
   * @param {string|FabricString} string The symbol's string.
   */
  constructor(string) {
    super();

    this.#string = FabricString.from(string);
    Object.freeze(this);
  }

  /** @returns {string} The symbol's string. */
  get string() {
    return this.#string.value;
  }

  /** @override */
  _impl_equals(other) {
    return this.string === other.string;
  }

  /** @override */
  get _model_string() {
    return this.#string;
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'symbol';

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
