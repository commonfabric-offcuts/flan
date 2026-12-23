import { FlanRuntimeError } from '@this/error';
import { Class } from '@this/flan-ast';

import { CallSite } from '#p/CallSite';
import { Frames } from '#p/Frames';
import { MethodCaller } from '#p/MethodCaller';
import { SuperConstruction } from '#p/SuperConstruction';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricClass} FabricClass */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */
/** @typedef {import('#p/LexicalScope').SlotRef} SlotRef */

/**
 * @type {{ top: *, callSite: * }} The state of the chain of activations (see
 * `Frames`).
 */
const FRAMES = Frames.state;

/**
 * The executable form of `super(<args>)` with positional arguments only:
 * runs the superclass's construction on the object being made (see
 * {@link SuperConstruction.superConstruct}) using the resolved `this` and
 * `super` slots in the activation frame, without making a receiver or a method
 * for it.
 */
export class SuperConstructExec {
  /** @type {ReadonlyArray<ExpressionExec>} The arguments. */
  #args;

  /** @type {boolean} Whether `this` is in `frame.locals`. */
  #thisFromLocal;

  /** @type {number} The slot index of `this`. */
  #thisSlot;

  /** @type {boolean} Whether `super` is in `frame.locals`. */
  #superFromLocal;

  /** @type {number} The slot index of `super`. */
  #superSlot;

  /** @type {CallSite} The call's site, which it records to make the call. */
  #site;

  /**
   * Constructs an instance.
   *
   * @param {ReadonlyArray<ExpressionExec>} args The arguments.
   * @param {SlotRef} thisRef Resolved slot of `this`.
   * @param {SlotRef} superRef Resolved slot of `super`.
   * @param {?FlanSpan} span The span, or `null` for none.
   */
  constructor(args, thisRef, superRef, span) {
    this.#args           = Object.freeze([...args]);
    this.#thisFromLocal  = (thisRef.kind === 'localValue');
    this.#thisSlot       = thisRef.slot;
    this.#superFromLocal = (superRef.kind === 'localValue');
    this.#superSlot      = superRef.slot;
    this.#site           = new CallSite(span, Class.SUPER_CONSTRUCT_METHOD);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#site.span;
  }

  /**
   * Evaluates this.
   *
   * @param {ExecFrame} frame The activation frame.
   * @returns {null} Nothing: `void`.
   */
  evaluateElseNull(frame) {
    // The call is not made yet, for `Frames.errorOfCall()` to tell.
    FRAMES.callSite = null;

    try {
      // The arguments' values, evaluated left to right, as `CallExec` does.
      const argExecs = this.#args;
      /** @type {Array<BaseFabricValue>} */
      const values   = [];

      for (let i = 0; i < argExecs.length; i++) {
        const arg   = argExecs[i];
        const value = arg.evaluateElseNull(frame);

        if (value === null) {
          throw FlanRuntimeError.withSpan(
            FlanRuntimeError.voidFor(
              MethodCaller.argUseOf(Class.SUPER_CONSTRUCT_METHOD)),
            arg.span);
        }

        values.push(value);
      }

      FRAMES.callSite = this.#site;

      const receiver   = this.#thisFromLocal
        ? frame.locals[this.#thisSlot]
        : frame.captures[this.#thisSlot];
      const superclass = this.#superFromLocal
        ? frame.locals[this.#superSlot]
        : frame.captures[this.#superSlot];

      return SuperConstruction.superConstruct(
        /** @type {*} */ (receiver),
        /** @type {FabricClass} */ (superclass),
        values, SuperConstructExec.#NO_KEYWORDS);
    } catch (e) {
      throw Frames.errorOfCall(e, this.#site);
    }
  }

  //
  // Static members
  //

  /** @type {ReadonlyMap<string, BaseFabricValue>} No keyword arguments. */
  static #NO_KEYWORDS = new Map();

  static {
    Object.freeze(this);
  }
}
