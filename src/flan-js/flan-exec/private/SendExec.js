import { FlanRuntimeError } from '@this/error';

import { CallSite } from '#p/CallSite';
import { Evaluation } from '#p/Evaluation';
import { Frames } from '#p/Frames';
import { MethodCaller } from '#p/MethodCaller';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricMessage} FabricMessage */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */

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
  /** @type {ExpressionExec} The target, translated. */
  #target;

  /** @type {ExpressionExec} The message, translated. */
  #message;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /**
   * @type {boolean} Whether this is a program's outermost call (see
   * `CallSite.isOutermost`).
   */
  #isOutermost;

  /**
   * Constructs an instance.
   *
   * @param {ExpressionExec} target The target, translated.
   * @param {ExpressionExec} message The message, translated.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   * @param {boolean} [isOutermost] Whether this is a program's outermost call
   *   (see `CallSite.isOutermost`; `false` by default).
   */
  constructor(target, message, span, isOutermost = false) {
    this.#target      = target;
    this.#message     = message;
    this.#span        = span;
    this.#isOutermost = isOutermost;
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
   * `Frames.errorOfCall()`): of the target or the message if one of
   * those failed, or of the message if it is not a `message`; and otherwise
   * this call's.
   *
   * @param {ExecFrame} frame The activation frame.
   * @returns {?BaseFabricValue} The result, or `null` if the method produces
   *   `void`.
   * @throws {FlanRuntimeError} Thrown if the target or the message fails,
   *   either produces `void`, the message is not a `message`, the receiver
   *   lacks the method, the count is wrong, or the method fails.
   */
  evaluateElseNull(frame) {
    // The site's method is known only once the message is.
    let site = new CallSite(this.#span);

    try {
      const receiver = this.#target.evaluateElseNull(frame);

      if (receiver === null) {
        throw FlanRuntimeError.voidFor(SendExec.#RECEIVER_USE);
      }

      const message  = this.#messageOf(frame);
      const name     = message.name.string;
      const caller   = new MethodCaller(name);
      const args     = [];
      const items    = message.args.items();

      // A message's positional arguments have no holes.
      while (items.next()) {
        args.push(/** @type {BaseFabricValue} */ (items.element));
      }

      site = new CallSite(this.#span, name, CallSite.NONE, null,
        this.#isOutermost);

      return caller.invoke(
        receiver, args, new Map(message.keywords.entries()), site);
    } catch (e) {
      throw Frames.errorOfCall(e, site);
    }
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
