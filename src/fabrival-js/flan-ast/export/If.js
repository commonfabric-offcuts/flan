import { FabricInstance } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Call').FlanExpression} FlanExpression */

/**
 * An `if`, per the manual's Flan page: an expression which evaluates its
 * test, which must produce a `boolean`, and then exactly one of its
 * branches, `then` if the test is `true`, and `else` if it is `false`. It
 * produces what the branch it evaluates produces, value or no value; with
 * no `else`, a `false` test produces no value. The syntax `if (<test>)
 * <block> else <block>` gives blocks as the branches (or an `if` as the
 * `else`, for `else if`), but either branch may be any expression. Make one
 * with {@link If.of}.
 *
 * As a value, it is the instance `core.flan.ast.If@1 { test, then, else }`,
 * `else` only if there is one (see the manual's page on Flan AST types).
 */
export class If extends FabricInstance {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {FlanExpression} The test. */
  #test;

  /** @type {FlanExpression} The branch for a `true` test. */
  #then;

  /** @type {?FlanExpression} The branch for a `false` test, or `null`. */
  #else;

  /**
   * Constructs an instance. Use {@link If.of} rather than calling this
   * directly.
   *
   * @param {FlanExpression} test The test.
   * @param {FlanExpression} thenBranch The branch for a `true` test.
   * @param {?FlanExpression} [elseBranch] The branch for a `false` test, or
   *   `null` (the default) for none.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(test, thenBranch, elseBranch = null, span = null) {
    if (!AstPayload.isExpression(test)) {
      throw FabrivalArgumentError.mustBe('test', If.#EXPRESSION);
    } else if (!AstPayload.isExpression(thenBranch)) {
      throw FabrivalArgumentError.mustBe('then', If.#EXPRESSION);
    } else if ((elseBranch !== null) && !AstPayload.isExpression(elseBranch)) {
      throw FabrivalArgumentError.mustBe('else', If.#EXPRESSION);
    }

    const theSpan = AstPayload.spanOf(span);

    /** @type {Array<[string, *]>} */
    const fields = [['test', test], ['then', thenBranch]];

    if (elseBranch !== null) {
      fields.push(['else', elseBranch]);
    }

    super(If.TAG, AstPayload.payload(fields, theSpan));

    this.#test = test;
    this.#then = thenBranch;
    this.#else = elseBranch;
    this.#span = theSpan;
  }

  //
  // Instance members
  //

  /**
   * @returns {?FlanExpression} The branch for a `false` test, or `null` for
   * none.
   */
  get else() {
    return this.#else;
  }

  /** @returns {'if'} The kind of node this is. */
  get kind() {
    return 'if';
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  /** @returns {FlanExpression} The test. */
  get test() {
    return this.#test;
  }

  /** @returns {FlanExpression} The branch for a `true` test. */
  get then() {
    return this.#then;
  }

  //
  // Static members
  //

  /** @type {string} The word which begins an `if`. */
  static KEYWORD = 'if';

  /** @type {string} The word which begins an `if`'s `else` branch. */
  static ELSE_KEYWORD = 'else';

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('If');

  /** @type {string} What each part must be, for argument errors. */
  static #EXPRESSION =
    'Literal|VarRef|Call|Apply|VoidWrangler|Intrinsics|Block|If|Loop'
    + '|Function|IsVoid';

  /**
   * Makes an instance.
   *
   * @param {FlanExpression} test The test.
   * @param {FlanExpression} thenBranch The branch for a `true` test.
   * @param {?FlanExpression} [elseBranch] The branch for a `false` test, or
   *   `null` (the default) for none.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {If} The instance.
   */
  static of(test, thenBranch, elseBranch = null, span = null) {
    return new If(test, thenBranch, elseBranch, span);
  }

  static {
    Object.freeze(this);
  }
}
