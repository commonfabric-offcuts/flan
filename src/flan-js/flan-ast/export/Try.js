import { FabricBoolean, FabricPickle, FabricSymbol } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Call').FlanExpression} FlanExpression */

/**
 * A `try`, per the manual's Flan page: an expression which evaluates its
 * body and produces what the body produces, value or `void`. If the body
 * throws an error a `catch` catches, the handler is evaluated instead, with
 * the error bound to the catch name if there is one, and the `try` produces
 * what the handler produces. The `finally` expression, if there is one, is
 * evaluated on every way out, its value going nowhere. Breakers pass
 * through a `try` uncaught. There is a handler or a `finally`, or both.
 * Make one with {@link Try.of}.
 *
 * Its catch name may be marked unused (`catch (unused e)`): bound and, on
 * purpose, never used (see `UnusedBindings`).
 *
 * As a value, it is the pickle `core.flan.ast.Try@1 { body, catchName,
 * catchUnused, handler, finally }`, each but `body` only if there is one
 * (`catchName` only with `handler`, and `catchUnused`, `true`, only with
 * `catchName`).
 */
export class Try extends FabricPickle {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {FlanExpression} The body. */
  #body;

  /** @type {?string} The name the caught error is bound to, or `null`. */
  #catchName;

  /** @type {boolean} Whether the catch name is marked unused. */
  #catchUnused;

  /** @type {?FlanExpression} The handler, or `null` for none. */
  #handler;

  /** @type {?FlanExpression} The `finally` expression, or `null`. */
  #finally;

  /**
   * Constructs an instance. Use {@link Try.of} rather than calling this
   * directly.
   *
   * @param {FlanExpression} body The body.
   * @param {?string} catchName The name the caught error is bound to, or
   *   `null` for none (always `null` with no handler).
   * @param {?FlanExpression} handler The handler, or `null` for none.
   * @param {?FlanExpression} [finallyExpr] The `finally` expression, or
   *   `null` (the default) for none.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {boolean} [catchUnused] Whether the catch name is marked unused
   *   (`false` by default, and always without one).
   */
  constructor(body, catchName, handler, finallyExpr = null, span = null,
      catchUnused = false) {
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
    } else if ((catchName !== null)
        && ((typeof catchName !== 'string') || (handler === null))) {
      throw FlanArgError.mustBe('catchName',
        'a string, with a handler, or `null`');
    } else if ((typeof catchUnused !== 'boolean')
        || (catchUnused && (catchName === null))) {
      throw FlanArgError.mustBe('catchUnused',
        'boolean, `false` without a catch name');
    }

    const theSpan = AstPayload.spanOf(span);

    /** @type {Array<[string, *]>} */
    const fields = [['body', body]];

    if (catchName !== null) {
      fields.push(['catchName', new FabricSymbol(catchName)]);
    }

    if (catchUnused) {
      fields.push(['catchUnused', FabricBoolean.TRUE]);
    }

    if (handler !== null) {
      fields.push(['handler', handler]);
    }

    if (finallyExpr !== null) {
      fields.push(['finally', finallyExpr]);
    }

    super(Try.TAG, AstPayload.payload(fields, theSpan));

    this.#body      = body;
    this.#catchName   = catchName;
    this.#catchUnused = catchUnused;
    this.#handler     = handler;
    this.#finally   = finallyExpr;
    this.#span      = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {FlanExpression} The body. */
  get body() {
    return this.#body;
  }

  /**
   * @returns {?string} The name the caught error is bound to, or `null` for
   * none.
   */
  get catchName() {
    return this.#catchName;
  }

  /**
   * @returns {boolean} Whether the catch name is marked unused: bound and,
   * on purpose, never used.
   */
  get catchUnused() {
    return this.#catchUnused;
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
   * @param {?string} catchName The name the caught error is bound to, or
   *   `null` for none.
   * @param {?FlanExpression} handler The handler, or `null` for none.
   * @param {?FlanExpression} [finallyExpr] The `finally` expression, or
   *   `null` (the default) for none.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {boolean} [catchUnused] Whether the catch name is marked unused
   *   (`false` by default).
   * @returns {Try} The instance.
   */
  static of(body, catchName, handler, finallyExpr = null, span = null,
      catchUnused = false) {
    return new Try(body, catchName, handler, finallyExpr, span, catchUnused);
  }

  static {
    Object.freeze(this);
  }
}
