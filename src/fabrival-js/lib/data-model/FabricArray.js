import { BaseFabricValue } from '#x/data-model/BaseFabricValue';
import { FabricInteger } from '#x/data-model/FabricInteger';
import { Hole } from '#x/data-model/Hole';
import { FabricAccessError } from '#x/error';


/**
 * A `FabricValue` of type `array`: an ordered sequence of elements, each a
 * `FabricValue` or a hole ({@link Hole.INSTANCE}). Holes count toward `length`
 * but not `size`, and indexing one is an error.
 */
export class FabricArray extends BaseFabricValue {
  /** @type {Array<BaseFabricValue|Hole>} The elements, frozen. */
  #elements;

  /**
   * Constructs an instance.
   *
   * @param {Array<BaseFabricValue|Hole>} elements The elements, which are
   *   copied. (Any iterable works.)
   */
  constructor(elements) {
    super();

    const copy = Object.freeze([...elements]);

    for (const element of copy) {
      if (!((element instanceof BaseFabricValue) || (element === Hole.INSTANCE))) {
        throw new TypeError('Array elements must be `FabricValue`s or `Hole.INSTANCE`.');
      }
    }

    this.#elements = copy;
    Object.freeze(this);
  }

  /** @returns {Array<BaseFabricValue|Hole>} The elements, as a frozen array. */
  get elements() {
    return this.#elements;
  }

  /** @returns {number} The length, holes included. */
  get length() {
    return this.#elements.length;
  }

  /** @returns {number} The count of elements, holes excluded. */
  get size() {
    return this.#elements.filter((e) => e !== Hole.INSTANCE).length;
  }

  /** @override */
  _impl_equals(other) {
    const a = this.#elements;
    const b = other.elements;

    if (a.length !== b.length) {
      return false;
    }

    for (let i = 0; i < a.length; i++) {
      const ea = a[i];
      const eb = b[i];

      if ((ea === Hole.INSTANCE) || (eb === Hole.INSTANCE)) {
        if (ea !== eb) {
          return false;
        }
      } else if (!ea.equals(eb)) {
        return false;
      }
    }

    return true;
  }

  /** @override */
  get _model_length() {
    return FabricInteger.from(this.length);
  }

  /** @override */
  get _model_size() {
    return FabricInteger.from(this.size);
  }

  /**
   * Gets the element at the given index.
   *
   * @param {BaseFabricValue} key The index, an integer.
   * @returns {BaseFabricValue} The element.
   * @throws {FabricAccessError} Thrown if the index is out of range or at a
   *   hole.
   */
  _model_get(key) {
    const index  = this._prot_indexFromKey(key, this.#elements.length);
    const result = this.#elements[index];

    if (result === Hole.INSTANCE) {
      throw new FabricAccessError(`Index ${index} is a hole.`);
    }

    return result;
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'array';

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
