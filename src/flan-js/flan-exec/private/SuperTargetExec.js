import { SuperReceiver } from '#p/SuperReceiver';

/** @typedef {import('@this/data-model').FabricClass} FabricClass */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */
/** @typedef {import('#p/LexicalScope').SlotRef} SlotRef */

/**
 * The executable form of `super` as the target of a call (a `Super` node,
 * which a class's code writes only so; see `ClassChecks`): what evaluating it
 * does, which is to make the receiver of the call, `this` seen through the
 * superclass (see `SuperReceiver`), from the resolved `this` and `super` slots
 * in the activation frame.
 */
export class SuperTargetExec {
  /** @type {boolean} Whether `this` is in `frame.locals`. */
  #thisFromLocal;

  /** @type {number} The slot index of `this`. */
  #thisSlot;

  /** @type {boolean} Whether `super` is in `frame.locals`. */
  #superFromLocal;

  /** @type {number} The slot index of `super`. */
  #superSlot;

  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {SlotRef} thisRef Resolved slot of `this`.
   * @param {SlotRef} superRef Resolved slot of `super`.
   * @param {?FlanSpan} span The span, or `null` for none.
   */
  constructor(thisRef, superRef, span) {
    this.#thisFromLocal  = (thisRef.kind === 'localValue');
    this.#thisSlot       = thisRef.slot;
    this.#superFromLocal = (superRef.kind === 'localValue');
    this.#superSlot      = superRef.slot;
    this.#span           = span;
    Object.freeze(this);
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates this.
   *
   * @param {ExecFrame} frame The activation frame.
   * @returns {*} The receiver of the call.
   */
  evaluateElseNull(frame) {
    const receiver   = this.#thisFromLocal
      ? frame.locals[this.#thisSlot]
      : frame.captures[this.#thisSlot];
    const superclass = this.#superFromLocal
      ? frame.locals[this.#superSlot]
      : frame.captures[this.#superSlot];

    return new SuperReceiver(receiver,
      /** @type {FabricClass} */ (superclass));
  }

  static {
    Object.freeze(this);
  }
}
