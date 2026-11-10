import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';
import { FabricInteger } from '#x/FabricInteger';
import { Hole } from '#x/Hole';

/**
 * A `FabricValue` of type `array`: an ordered sequence of elements, each a
 * `FabricValue` or a hole ({@link Hole.INSTANCE}). Holes count toward `length`
 * but not `size`, and indexing one is an error.
 */
export class FabricArray extends BaseFabricValue {
  /** @type {ReadonlyArray<BaseFabricValue|Hole>} The elements, frozen. */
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
      if (!((element instanceof BaseFabricValue)
          || (element === Hole.INSTANCE))) {
        throw FabrivalArgumentError.mustBeOneOf('element', ['FabricValue', 'Hole']);
      }
    }

    this.#elements = copy;
  }

  /** @returns {ReadonlyArray<BaseFabricValue|Hole>} The elements, frozen. */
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

      if ((ea instanceof Hole) || (eb instanceof Hole)) {
        if (ea !== eb) {
          return false;
        }
      } else if (!ea.equals(eb)) {
        return false;
      }
    }

    return true;
  }

  /** @returns {FabricInteger} The model accessor `.length`: the length. */
  get _model_length() {
    return FabricInteger.from(this.length);
  }

  /** @returns {FabricInteger} The model accessor `.size`: the size. */
  get _model_size() {
    return FabricInteger.from(this.size);
  }

  /**
   * Gets the element at the given index.
   *
   * @param {BaseFabricValue} key The index, an integer.
   * @returns {BaseFabricValue} The element.
   * @throws {FabrivalRuntimeError} Thrown if the index is out of range or at a
   *   hole.
   */
  ['_model_[]'](key) {
    const index  = this._prot_indexFromKey(key, this.#elements.length);
    const result = this.#elements[index];

    if (result instanceof Hole) {
      throw FabrivalRuntimeError.indexIsHole(index);
    }

    return result;
  }

  //
  // Static members
  //

  /** @override */
  static TYPE_NAME = 'array';

  // A structural type: no primitive form.
  /** @override */
  static HAS_PRIMITIVE_FORM = false;

  /**
   * @type {number} The most elements, holes included, that an array can
   * hold in this implementation: 2^27, the bound the JS engine (V8) puts on
   * an array's backing store. Not a rule of the data model; a reader refuses
   * a longer array (which a hole run can make cheaply) with an error of its
   * own rather than letting the engine's error escape.
   */
  static MAX_LENGTH = 2 ** 27;

  static {
    this._prot_register();
    Object.freeze(this);
  }
}
