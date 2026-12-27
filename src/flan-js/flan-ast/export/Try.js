import { FabricPickle } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { AstPayload } from '#p/AstPayload';
import { Arg } from '#x/Arg';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Call').FlanExpression} FlanExpression */

/**
 * A `try`, per the manual's page on `try` and `throw`: an expression which
 * evaluates its body and produces what the body produces, value or `void`. If
 * the body throws an error a `catch` catches, the handler is evaluated instead,
 * with the error bound to the catch name if there is one, and the `try`
 * produces what the handler produces. The `finally` expression, if there is
 * one, is evaluated on every way out, and its value is discarded. Breakers pass
 * through a `try` uncaught. There is a handler or a `finally`, or both. Make
 * one with {@link Try.of}.
 *
 * Its catch name is an argument declaration of the handler, its `catchArg`,
 * an `Arg`
 * of kind `required` with a name (no placeholder) and no doc comment, which
 * may be marked unused (`catch (unused e)`): bound and, on purpose, never
 * used (see `UnusedBindings`).
 *
 * As a value, it is the pickle `core.flan.ast.Try@1 { body, catchArg?,
 * handler?, finally? }`, each but `body` only if there is one (`catchArg`
 * only with `handler`).
 */
export class Try extends FabricPickle {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {FlanExpression} The body. */
  #body;

  /**
   * @type {?Arg} The argument declaration the caught error is bound to, or
   *   `null`.
   */
  #catchArg;

  /** @type {?FlanExpression} The handler, or `null` for none. */
  #handler;

  /** @type {?FlanExpression} The `finally` expression, or `null`. */
  #finally;

  /**
   * Constructs an instance. Use {@link Try.of} rather than calling this
   * directly.
   *
   * @param {FlanExpression} body The body.
   * @param {?Arg} catchArg The argument declaration the caught error is bound
   *   to,
   *   a `required` one with a name and no doc comment, or `null` for none
   *   (always `null` with no handler).
   * @param {?FlanExpression} handler The handler, or `null` for none.
   * @param {?FlanExpression} [finallyExpr] The `finally` expression, or
   *   `null` (the default) for none.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(body, catchArg, handler, finallyExpr = null, span = null) {
    if (!AstPayload.isExpression(body)) {
      throw FlanArgError.mustBe('body', Try.#EXPRESSION);
    } else if ((handler !== null) && !AstPayload.isExpression(handler)) {
      throw FlanArgError.mustBe('handler', Try.#EXPRESSION);
    } else if ((finallyExpr !== null)
        && !AstPayload.isExpression(finallyExpr)) {
      throw FlanArgError.mustBe('finally', Try.#EXPRESSION);
    } else if ((handler === null) && (finallyExpr === null)) {
      throw FlanArgError.mustBe('handler', 'an expression when there is no '
        + '`finally`');
    } else if ((catchArg !== null)
        && (!(catchArg instanceof Arg) || (handler === null)
          || (catchArg.argKind !== 'required')
          || (catchArg.name === null) || (catchArg.guard !== null)
          || (catchArg.doc !== null))) {
      throw FlanArgError.mustBe('catchArg', 'a `required` `Arg` with a '
        + 'name and no guard or doc comment, with a handler, or `null`');
    }

    const theSpan = AstPayload.spanOf(span);

    /** @type {Array<[string, *]>} */
    const fields = [['body', body]];

    if (catchArg !== null) {
      fields.push(['catchArg', catchArg]);
    }

    if (handler !== null) {
      fields.push(['handler', handler]);
    }

    if (finallyExpr !== null) {
      fields.push(['finally', finallyExpr]);
    }

    super(Try.TAG, AstPayload.payload(fields, theSpan));

    this.#body     = body;
    this.#catchArg = catchArg;
    this.#handler  = handler;
    this.#finally  = finallyExpr;
    this.#span     = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {FlanExpression} The body. */
  get body() {
    return this.#body;
  }

  /**
   * @returns {?Arg} The argument declaration the caught error is bound to, or
   *   `null` for none.
   */
  get catchArg() {
    return this.#catchArg;
  }

  /**
   * @returns {?string} The name the caught error is bound to, its
   * `catchArg`'s, or `null` for none.
   */
  get catchName() {
    return this.#catchArg?.name ?? null;
  }

  /** @returns {?FlanExpression} The `finally` expression, or `null`. */
  get finally() {
    return this.#finally;
  }

  /** @returns {?FlanExpression} The handler, or `null` for none. */
  get handler() {
    return this.#handler;
  }

  /** @returns {'try'} The kind of node this is. */
  get kind() {
    return 'try';
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  //
  // Static members
  //

  /** @type {string} The word which begins a `try`. */
  static KEYWORD = 'try';

  /** @type {string} The word which begins a `try`'s handler. */
  static CATCH_KEYWORD = 'catch';

  /** @type {string} The word which begins a `try`'s `finally`. */
  static FINALLY_KEYWORD = 'finally';

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Try');

  /** @type {string} What each part must be, for argument errors. */
  static #EXPRESSION = AstPayload.EXPRESSION_TYPES;

  /**
   * Makes a pickle.
   *
   * @param {FlanExpression} body The body.
   * @param {?Arg} catchArg The argument declaration the caught error is bound
   *   to,
   *   or `null` for none.
   * @param {?FlanExpression} handler The handler, or `null` for none.
   * @param {?FlanExpression} [finallyExpr] The `finally` expression, or
   *   `null` (the default) for none.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {Try} The instance.
   */
  static of(body, catchArg, handler, finallyExpr = null, span = null) {
    return new Try(body, catchArg, handler, finallyExpr, span);
  }

  static {
    Object.freeze(this);
  }
}
