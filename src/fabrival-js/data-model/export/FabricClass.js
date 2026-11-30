import { FabrivalArgumentError } from '@this/error';

import { FabricBoolean } from '#x/FabricBoolean';
import { FabricIota } from '#x/FabricIota';
import { FabricObject } from '#x/FabricObject';
import { FabricSymbol } from '#x/FabricSymbol';

/** @typedef {import('#x/BaseFabricValue').BaseFabricValue} BaseFabricValue */

/**
 * A class, per the manual's runtime chapter: an object which is the class of
 * other objects, which `.class` yields. Its own class is `Class`, the class
 * of classes, which is its own class. Every class but `Base`, the root, has a
 * superclass.
 *
 * The built-in classes are made once and shared by every vat, as the
 * intrinsics object is: each has a fixed negative sequence number, after
 * those of the built-in objects (see "Built-in objects' sequence numbers" in
 * `docs/development/implementation-notes.md`). A class of objects is made
 * with {@link FabricClass.define} by the JS class of its objects, as that
 * class's static `CLASS`.
 */
export class FabricClass extends FabricObject {
  /** @type {string} The class's name. */
  #className;

  /** @type {?FabricClass} The superclass, or `null` for the root. */
  #superclass;

  /**
   * Constructs an instance. Classes are made only by this class's statics
   * and {@link FabricClass.define}.
   *
   * @param {FabricIota} iota The class's `iota`, whose name is the class's.
   * @param {string} className The class's name.
   * @param {?FabricClass} superclass The superclass, or `null` for the root.
   */
  constructor(iota, className, superclass) {
    super(iota);

    this.#className  = className;
    this.#superclass = superclass;
  }

  //
  // Instance members
  //

  /** @returns {string} The class's name, as a plain JS string. */
  get classNameString() {
    return this.#className;
  }

  /** @returns {?FabricClass} The superclass, or `null` for the root. */
  get superclass() {
    return this.#superclass;
  }

  /**
   * Indicates whether a value is an instance of this class: whether it is an
   * object whose class is this one or a subclass of it. A value which is not
   * an object has no class, and is an instance of none.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {boolean} The answer.
   */
  isInstance(value) {
    if (!(value instanceof FabricObject)) {
      return false;
    }

    /** @type {?FabricClass} */
    let cls = FabricClass.classOf(value);

    while (cls !== null) {
      if (cls === this) {
        return true;
      }

      cls = cls.#superclass;
    }

    return false;
  }

  /**
   * @returns {FabricSymbol} The model method `get name`: the class's name, as
   * a `symbol`.
   */
  ['_model_get name']() {
    return new FabricSymbol(this.#className);
  }

  /**
   * @returns {?FabricClass} The model method `get superclass`: the
   * superclass, or no value for the root.
   */
  ['_model_get superclass']() {
    return this.#superclass;
  }

  /**
   * The model method `isInstance`.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {FabricBoolean} Whether it is an instance of this class.
   */
  _model_isInstance(value) {
    return FabricBoolean.from(this.isInstance(value));
  }

  //
  // Static members
  //

  /** @override */
  static CLASS_NAME = 'Class';

  /** @type {FabricClass} The root class, `Base`. */
  static BASE = new FabricClass(new FabricIota(-6n, 'Base'), 'Base', null);

  /** @type {FabricClass} The class of classes, `Class`. */
  static CLASS =
    new FabricClass(new FabricIota(-7n, 'Class'), 'Class', FabricClass.BASE);

  /**
   * Gets the class of an object: its JS class's static `CLASS`.
   *
   * @param {FabricObject} object The object.
   * @returns {FabricClass} Its class.
   */
  static classOf(object) {
    const cls = /** @type {{ CLASS?: FabricClass }} */ (object.constructor);

    return /** @type {FabricClass} */ (cls.CLASS);
  }

  /**
   * Makes a built-in class whose superclass is `Base`, for the JS class of
   * its objects to hold as its static `CLASS`.
   *
   * @param {string} className The class's name.
   * @param {bigint} sequence The fixed sequence number of its `iota`.
   * @returns {FabricClass} The class.
   */
  static define(className, sequence) {
    if (typeof className !== 'string') {
      throw FabrivalArgumentError.mustBe('className', 'string');
    } else if ((typeof sequence !== 'bigint') || (sequence >= 0n)) {
      throw FabrivalArgumentError.mustBe('sequence', 'negative bigint');
    }

    return new FabricClass(
      new FabricIota(sequence, className), className, FabricClass.BASE);
  }

  static {
    Object.freeze(this);
  }
}
