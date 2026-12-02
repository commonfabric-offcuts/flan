import { FabricClass, FabricObject } from '@this/data-model';
import { FabrivalRuntimeError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricIota} FabricIota */

/**
 * What a call of an escaper's `escape` throws to end the evaluation of the
 * `escape` which made the escaper: not an error, and caught only there (see
 * {@link FabricEscaper#escapeOf}). It is a plain object rather than an
 * `Error`, since it never needs a stack.
 */
class EscapeSignal {
  /** @type {FabricEscaper} The escaper whose `escape` was called. */
  escaper;

  /** @type {?BaseFabricValue} The value to produce, or `null` for none. */
  value;

  /**
   * Constructs an instance.
   *
   * @param {FabricEscaper} escaper The escaper whose `escape` was called.
   * @param {?BaseFabricValue} value The value to produce, or `null` for none.
   */
  constructor(escaper, value) {
    this.escaper = escaper;
    this.value   = value;
    Object.freeze(this);
  }

  static {
    Object.freeze(this);
  }
}

/**
 * An escaper, per the manual's runtime chapter: an `object` of class
 * `Escaper`, which an `escape` makes for the evaluation of its expression.
 * Its one method, `escape`, ends that evaluation at once, the `escape`
 * producing the value it is given, or no value if it is given none. Once the
 * `escape` which made it has finished, a call of `escape` is a runtime
 * error. Each escaper is new, with the next `iota` of its vat.
 */
export class FabricEscaper extends FabricObject {
  /** @type {boolean} Whether the `escape` which made this is unfinished. */
  #active = true;

  /**
   * @type {?string} The name this escaper is bound to (e.g. `escape
   * return`), or `null` if unknown; it chooses the wording of the error for
   * an escape after this escaper is finished.
   */
  #bindingName;

  /**
   * Constructs an instance, active until {@link #finish} is called.
   *
   * @param {FabricIota} iota The escaper's `iota`.
   * @param {?string} [bindingName] The name the escaper is bound to, or
   *   `null` (the default) if unknown.
   */
  constructor(iota, bindingName = null) {
    super(iota);
    this.#bindingName = bindingName;
  }

  //
  // Instance members
  //

  /**
   * Gets what an escape by this escaper produces, if the given thrown value
   * is one: so the `escape` which made this escaper catches what its own
   * escaper's `escape` throws, and nothing else.
   *
   * @param {*} thrown A value which was thrown.
   * @returns {?{ value: ?BaseFabricValue }} What the escape produces (`value`
   *   is `null` for no value), or `null` if `thrown` is not an escape by this
   *   escaper.
   */
  escapeOf(thrown) {
    return ((thrown instanceof EscapeSignal) && (thrown.escaper === this))
      ? { value: thrown.value }
      : null;
  }

  /**
   * Marks the `escape` which made this escaper as finished: after this, a
   * call of `escape` is an error.
   */
  finish() {
    this.#active = false;
  }

  /**
   * The model method `escape`: ends the evaluation of the `escape` which
   * made this escaper, which then produces the given value, or no value. It
   * never returns.
   *
   * @param {?BaseFabricValue} [value] The value to produce, or `null` (the
   *   default, which is also what no argument is) for no value. An optional
   *   argument (see `_prot_optionalArguments()`).
   * @returns {never} Never returns.
   * @throws {FabrivalRuntimeError} Thrown if the `escape` which made this
   *   escaper has finished.
   */
  _model_escape(value = null) {
    if (!this.#active) {
      throw FabrivalRuntimeError.escaperFinished(this.#bindingName);
    }

    throw new EscapeSignal(this, value);
  }

  //
  // Static members
  //

  /** @type {string} The name of the class. */
  static CLASS_NAME = 'Escaper';

  /** @type {FabricClass} The class, as a value. */
  static CLASS = FabricClass.define('Escaper', -12n);

  static {
    this._prot_optionalArguments('escape', 1);
    Object.freeze(this);
  }
}
