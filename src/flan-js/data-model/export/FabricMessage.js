import { FlanArgError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricArray } from '#x/FabricArray';
import { FabricRecord } from '#x/FabricRecord';
import { FabricSymbol } from '#x/FabricSymbol';

/**
 * A `FabricValue` of type `message`: a method call with its target taken
 * away, as data. It has three parts: a name, a `symbol`, which is any
 * symbol; positional arguments, an `array` with no holes; and keyword
 * arguments, a `record`, each of whose keys is a keyword. A message is
 * compared by its contents, like any data, so two messages of equal parts
 * are equal.
 */
export class FabricMessage extends BaseFabricValue {
  /** @type {FabricSymbol} The name. */
  #name;

  /** @type {FabricArray} The positional arguments. */
  #args;

  /** @type {FabricRecord} The keyword arguments. */
  #keywords;

  /**
   * Constructs an instance.
   *
   * @param {FabricSymbol} name The name.
   * @param {FabricArray} args The positional arguments, with no holes.
   * @param {FabricRecord} [keywords] The keyword arguments. Defaults to the
   *   empty record.
   */
  constructor(name, args, keywords = FabricMessage.#NO_KEYWORDS) {
    super();

    if (!(name instanceof FabricSymbol)) {
      throw FlanArgError.mustBe('name', 'FabricSymbol');
    } else if (!(args instanceof FabricArray)) {
      throw FlanArgError.mustBe('args', 'FabricArray');
    } else if (args.size !== args.length) {
      throw FlanArgError.mustHaveNoHoles('args');
    } else if (!(keywords instanceof FabricRecord)) {
      throw FlanArgError.mustBe('keywords', 'FabricRecord');
    }

    this.#name     = name;
    this.#args     = args;
    this.#keywords = keywords;
  }

  //
  // Instance members
  //

  /** @returns {FabricArray} The positional arguments. */
  get args() {
    return this.#args;
  }

  /** @returns {FabricRecord} The keyword arguments. */
  get keywords() {
    return this.#keywords;
  }

  /** @returns {FabricSymbol} The name. */
  get name() {
    return this.#name;
  }

  /** @override */
  _impl_equals(other) {
    return this.#name.equals(other.name) && this.#args.equals(other.args)
      && this.#keywords.equals(other.keywords);
  }

  /**
   * Order by name, then by positional arguments, and then by keyword
   * arguments.
   *
   * @override
   */
  _impl_compare(other) {
    const { args, keywords, name } = /** @type {FabricMessage} */ (other);

    return this.#name.compare(name) || this.#args.compare(args)
      || this.#keywords.compare(keywords);
  }

  /**
   * @returns {FabricArray} The model method `get args`: the positional
   * arguments.
   */
  ['_model_get args']() {
    return this.#args;
  }

  /**
   * @returns {FabricRecord} The model method `get keywords`: the keyword
   * arguments.
   */
  ['_model_get keywords']() {
    return this.#keywords;
  }

  /** @returns {FabricSymbol} The model method `get name`: the name. */
  ['_model_get name']() {
    return this.#name;
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'message';

  /** @override */
  static IS_CONTAINER = true;

  /** @type {FabricRecord} The keyword arguments of a message with none. */
  static #NO_KEYWORDS = new FabricRecord([]);

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
