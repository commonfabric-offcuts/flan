import { FabricPickle } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */
/** @typedef {import('#x/Call').Call} Call */
/** @typedef {import('#x/Call').FlanExpression} FlanExpression */

/**
 * A message whose shape is known as written, per the manual's page on Flan
 * AST types: the method name {@link #name}, the positional arguments
 * {@link #args}, each an expression node, and the plain keyword arguments
 * {@link #keywords}, keywords with their expressions. Evaluating it makes the
 * `message` of those parts, the arguments evaluated in order, positional
 * then keyword. Every form which applies to a value has one as its
 * {@link Call}'s message, and so does a message written in the text,
 * `#.<name>(<arguments>)`, whose arguments are plain. A message whose shape is
 * decided only at run time (a computed name, a spread, an optional argument, a
 * computed keyword, or a keyword spread) is instead a call of the intrinsics
 * object's method `message`. Make one with {@link Message.of}.
 *
 * As a value, it is the pickle `core.flan.ast.Message@1 { name, args,
 * keywords? }` (see the manual's page on Flan AST types), whose `name` is a
 * `symbol`, and whose `keywords`, present only when there are keyword
 * arguments, is an array of pairs, each keyword's `symbol` followed by its
 * expression, as `.with()` takes its arguments; the getter {@link #name}
 * gives the name as a plain JS string, as {@link Message.of} takes it, and
 * {@link #keywords} gives the keywords as plain JS strings likewise.
 */
export class Message extends FabricPickle {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {string} The name of the method. */
  #name;

  /** @type {ReadonlyArray<FlanExpression>} The arguments. */
  #args;

  /**
   * @type {boolean} Whether every argument is a literal (or there are none).
   */
  #argsAreLiterals;

  /**
   * @type {?ReadonlyArray<string|FlanExpression>} The keyword arguments, as
   * pairs of a keyword and its expression, in the order written; or `null`
   * for none.
   */
  #keywords;

  /**
   * Constructs an instance. Use {@link Message.of} rather than calling this
   * directly.
   *
   * @param {string} name The name of the method.
   * @param {Array<FlanExpression>} args The arguments, each an expression
   *   node.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {?Array<string|FlanExpression>} [keywords] The keyword arguments,
   *   as pairs of a keyword (a string) and its expression node, in the order
   *   written, no keyword twice; or `null` (the default) or an empty array
   *   for none.
   */
  constructor(name, args, span = null, keywords = null) {
    if (typeof name !== 'string') {
      throw FlanArgError.mustBe('name', 'string');
    } else if (!Array.isArray(args)
        || !args.every((arg) => AstPayload.isExpression(arg))) {
      throw FlanArgError.mustBe(
        'args', `Array<${Message.#EXPRESSION_TYPES}>`);
    } else if ((keywords !== null) && !Message.#isKeywords(keywords)) {
      throw FlanArgError.mustBe('keywords',
        `pairs of string and ${Message.#EXPRESSION_TYPES}, no key twice, `
        + 'or null');
    }

    const theArgs     = Object.freeze([...args]);
    const theKeywords = ((keywords === null) || (keywords.length === 0))
      ? null
      : Object.freeze([...keywords]);
    const theSpan     = AstPayload.spanOf(span);

    /** @type {Array<[string, import('@this/data-model').BaseFabricValue]>} */
    const fields = [['args', AstPayload.array(theArgs)]];

    if (theKeywords !== null) {
      fields.push(['keywords', AstPayload.array(theKeywords.map((k, i) =>
        ((i % 2) === 0)
          ? AstPayload.symbol(/** @type {string} */ (k))
          : /** @type {FlanExpression} */ (k)))]);
    }

    fields.push(['name', AstPayload.symbol(name)]);

    super(Message.TAG, AstPayload.payload(fields, theSpan));

    this.#name            = name;
    this.#args            = theArgs;
    this.#argsAreLiterals = theArgs.every((a) => a.kind === 'literal');
    this.#keywords        = theKeywords;
    this.#span            = theSpan;
  }

  //
  // Instance members
  //

  /**
   * @returns {ReadonlyArray<FlanExpression>} The arguments, in order;
   * frozen.
   */
  get args() {
    return this.#args;
  }

  /**
   * @returns {boolean} Whether every argument is a literal, and none
   * anything which needs evaluating (`true` if there are none).
   */
  get argsAreLiterals() {
    return this.#argsAreLiterals;
  }

  /**
   * @returns {?ReadonlyArray<string|FlanExpression>} The keyword arguments,
   * as pairs of a keyword and its expression, in the order written; or
   * `null` for none. Frozen.
   */
  get keywords() {
    return this.#keywords;
  }

  /** @returns {'message'} The kind of node this is. */
  get kind() {
    return 'message';
  }

  /** @returns {string} The name of the method. */
  get name() {
    return this.#name;
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  //
  // Static members
  //

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Message');

  /** @type {string} The expression node types, for argument errors. */
  static #EXPRESSION_TYPES = AstPayload.EXPRESSION_TYPES;

  /**
   * Makes a pickle.
   *
   * @param {string} name The name of the method.
   * @param {Array<FlanExpression>} args The arguments.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {?Array<string|FlanExpression>} [keywords] The keyword arguments,
   *   as pairs of a keyword and its expression, or `null` (the default) or
   *   an empty array for none.
   * @returns {Message} The instance.
   */
  static of(name, args, span = null, keywords = null) {
    return new Message(name, args, span, keywords);
  }

  /**
   * Tells whether something is keyword arguments as the constructor takes
   * them: an array of pairs, each a string (the keyword) followed by an
   * expression node, with no keyword twice.
   *
   * @param {*} keywords The thing.
   * @returns {boolean} Whether it is.
   */
  static #isKeywords(keywords) {
    if (!Array.isArray(keywords) || ((keywords.length % 2) !== 0)) {
      return false;
    }

    const seen = new Set();

    for (let i = 0; i < keywords.length; i += 2) {
      const key = keywords[i];

      if ((typeof key !== 'string') || seen.has(key)
          || !AstPayload.isExpression(keywords[i + 1])) {
        return false;
      }

      seen.add(key);
    }

    return true;
  }

  static {
    Object.freeze(this);
  }
}
