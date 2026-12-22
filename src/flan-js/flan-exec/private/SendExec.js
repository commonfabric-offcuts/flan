import { FlanRuntimeError } from '@this/error';

import { Evaluation } from '#p/Evaluation';
import { Frames } from '#p/Frames';
import { MethodCaller } from '#p/MethodCaller';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricMessage} FabricMessage */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */

/**
 * @type {{ top: *, callSite: * }} The state of the chain of activations (see
 * `Frames`), held here for a call site to record itself without a lookup.
 */
const FRAMES = Frames.state;

/**
 * The executable form of a `Call` whose message is made as it runs and
 * applied, `<target>(*<message>)` (one whose message is a `Message` node is a
 * `CallExec`, and one whose message is made by the intrinsics object's
 * method `message` with a literal name an `ApplyExec`): the target is
 * evaluated, then the message, which must be a `message`; then the method
 * the message names is looked up on the target's value, the receiver, and
 * called with the message's arguments, as any call's method is (see
 * `MethodCaller`). One of the internal objects that `Translator` makes from
 * a parsed program or expression.
 */
export class SendExec {
  /**
   * @type {?ExpressionExec} The target, translated, or `null` for a call of a
   * chain of calls, which is given its target's value (see `ChainExec`).
   */
  #target;

  /** @type {ExpressionExec} The message, translated. */
  #message;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {?ExpressionExec} target The target, translated, or `null` for a
   *   call of a chain of calls, which is given its target's value (see
   *   `ChainExec`).
   * @param {ExpressionExec} message The message, translated.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   */
  constructor(target, message, span) {
    this.#target  = target;
    this.#message = message;
    this.#span    = span;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {?FlanSpan} The span an error about this call carries, or `null`
   * if it has none.
   */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates this call in the given frame. A runtime error carries the
   * span of the innermost node which has one (see
   * `FlanRuntimeError.withSpan()`): of the target or the message if one of
   * those failed, or of the message if it is not a `message`; and otherwise
   * this call's.
   *
   * @param {ExecFrame} frame The activation frame.
   * @param {?BaseFabricValue} [targetValue] The target's value, for a call
   *   of a chain of calls, which has no target of its own (see `ChainExec`);
   *   else ignored.
   * @returns {?BaseFabricValue} The result, or `null` if the method produces
   *   `void`.
   * @throws {FlanRuntimeError} Thrown if the target or the message fails,
   *   either produces `void`, the message is not a `message`, the receiver
   *   lacks the method, the count is wrong, or the method fails.
   */
  evaluateElseNull(frame, targetValue = null) {
    const target = this.#target;

    try {
      const receiver = (target === null)
        ? targetValue
        : target.evaluateElseNull(frame);

      if (receiver === null) {
        throw FlanRuntimeError.voidFor(SendExec.#RECEIVER_USE);
      }

      const message  = this.#messageOf(frame);
      const caller   = new MethodCaller(message.name.string);
      const args     = [];
      const items    = message.args.items();

      // A message's positional arguments have no holes.
      while (items.next()) {
        args.push(/** @type {BaseFabricValue} */ (items.element));
      }

      FRAMES.callSite = this.#span;
      return caller.invoke(receiver, args, new Map(message.keywords.entries()));
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, this.#span);
    }
  }

  /**
   * Gets the span an error which arose in this call's target is to carry, if
   * it has none yet, as this call gives it to such an error: for a call of a
   * chain of calls, whose target's errors arise outside it (see `ChainExec`).
   *
   * @param {*} error_unused The error.
   * @returns {?FlanSpan} The span: this call's.
   */
  spanForTargetError(error_unused) {
    return this.#span;
  }

  /**
   * Evaluates the message, which must be a `message`.
   *
   * @param {ExecFrame} frame The activation frame.
   * @returns {FabricMessage} The message.
   * @throws {FlanRuntimeError} Thrown if the message's expression fails,
   *   produces `void`, or produces a value of another class.
   */
  #messageOf(frame) {
    const exec  = this.#message;
    const value = exec.evaluateElseNull(frame);

    if (value === null) {
      throw FlanRuntimeError.withSpan(
        FlanRuntimeError.voidFor(SendExec.#MESSAGE_USE), exec.span);
    } else if (value.typeName !== 'message') {
      throw FlanRuntimeError.withSpan(
        FlanRuntimeError.partWrongClass(
          'message to apply', 'Message', value.className),
        exec.span);
    }

    return /** @type {FabricMessage} */ (value);
  }

  //
  // Static members
  //

  /** @type {string} What the message's value is for, in an error. */
  static #MESSAGE_USE = Evaluation.withArticle('message to apply');

  /** @type {string} What the target's value is for, in an error. */
  static #RECEIVER_USE = 'the receiver of an applied message';

  static {
    Object.freeze(this);
  }
}
