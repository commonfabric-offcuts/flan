import { FabricPickle } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Apply').Apply} Apply */
/** @typedef {import('#x/Block').Block} Block */
/** @typedef {import('#x/Class').Class} Class */
/** @typedef {import('#x/Function').Function} FlanFunction */
/** @typedef {import('#x/If').If} If */
/** @typedef {import('#x/Intrinsics').Intrinsics} Intrinsics */
/** @typedef {import('#x/Iota').Iota} Iota */
/** @typedef {import('#x/IsVoid').IsVoid} IsVoid */
/** @typedef {import('#x/Literal').Literal} Literal */
/** @typedef {import('#x/Loop').Loop} Loop */
/** @typedef {import('#x/StaticRef').StaticRef} StaticRef */
/** @typedef {import('#x/Super').Super} Super */
/** @typedef {import('#x/SuperConstruct').SuperConstruct} SuperConstruct */
/** @typedef {import('#x/VarDef').VarDef} VarDef */
/** @typedef {import('#x/VarRef').VarRef} VarRef */
/** @typedef {import('#x/Throw').Throw} Throw */
/** @typedef {import('#x/Try').Try} Try */
/** @typedef {import('#x/VarSet').VarSet} VarSet */
/** @typedef {import('#x/VoidWrangler').VoidWrangler} VoidWrangler */

/**
 * @typedef {Literal|VarRef|Call|Apply|VoidWrangler|Intrinsics|Iota|Block|If
 *   |Loop|FlanFunction|Class|IsVoid|Try|Throw|Super|SuperConstruct|StaticRef}
 *   FlanExpression
 * An expression node: any node which evaluates to a value (or, for some, to
 * `void`).
 */

/**
 * @typedef {FlanExpression|VarSet} FlanStatement
 * A statement of a block: an expression or an assignment.
 */

/**
 * A call of a method, per the manual's page on Flan AST types: the method
 * named {@link #name} of the value of the expression {@link #target}, with
 * the values of {@link #args} as its arguments. Every form which applies to a
 * value is one of these, as the manual defines it: a getter call `.<name>` is
 * a call of the method `get <name>` with no arguments; the bracket form
 * `[<key>]`, of the method `op []` with the key; the slice forms
 * `[<start>..<end>]` and `[<start>..!<end>]`, of the methods `op [..]` and
 * `op [..!]` with the start and the end (or the start alone for an open end,
 * and `0` for an open start); a call `(<arguments>)`, of
 * the method `op ()`; a method call `.<name>(<arguments>)`, of the method it
 * names; a prefix operator, of the operand's method it is defined as
 * calling; and a comparison operator, or a pickle literal with an
 * expression in it, of the intrinsics object's method it is defined as
 * calling, with an {@link Intrinsics} node as the target. Each argument is an
 * expression node. A call may also have plain keyword arguments
 * ({@link #keywords}): keywords with their expressions, which are evaluated
 * after the positional arguments, in the order written. A call whose shape
 * is decided only as it runs (a spread, an optional argument `?<operand>`,
 * or an optional keyword argument `<name>: ?<operand>`) is an
 * {@link Apply} instead. Make one with {@link Call.of}.
 *
 * As a value, it is the pickle `core.flan.ast.Call@1 { target, name, args,
 * keywords? }` (see the manual's page on Flan AST types), whose `name` is a
 * `symbol`, and whose `keywords`, present only when there are keyword
 * arguments, is an array of pairs, each keyword's `symbol` followed by its
 * expression, as `.with()` takes its arguments; the getter {@link #name}
 * gives the name as a plain JS string, as {@link Call.of} takes it, and
 * {@link #keywords} gives the keywords as plain JS strings likewise.
 */
export class Call extends FabricPickle {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {FlanExpression} The target, whose method this calls. */
  #target;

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
   * Constructs an instance. Use {@link Call.of} rather than calling this
   * directly.
   *
   * @param {FlanExpression} target The target, an expression node.
   * @param {string} name The name of the method.
   * @param {Array<FlanExpression>} args The arguments, each an expression
   *   node.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {?Array<string|FlanExpression>} [keywords] The keyword arguments,
   *   as pairs of a keyword (a string) and its expression node, in the order
   *   written, no keyword twice; or `null` (the default) or an empty array
   *   for none.
   */
  constructor(target, name, args, span = null, keywords = null) {
    if (!AstPayload.isExpression(target)) {
      throw FlanArgError.mustBe('target', Call.#EXPRESSION_TYPES);
    } else if (typeof name !== 'string') {
      throw FlanArgError.mustBe('name', 'string');
    } else if (!Array.isArray(args)
        || !args.every((arg) => AstPayload.isExpression(arg))) {
      throw FlanArgError.mustBe(
        'args', `Array<${Call.#EXPRESSION_TYPES}>`);
    } else if ((keywords !== null) && !Call.#isKeywords(keywords)) {
      throw FlanArgError.mustBe('keywords',
        `pairs of string and ${Call.#EXPRESSION_TYPES}, no key twice, or null`);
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

    fields.push(['name', AstPayload.symbol(name)], ['target', target]);

    super(Call.TAG, AstPayload.payload(fields, theSpan));

    this.#target          = target;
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

  /** @returns {'call'} The kind of node this is. */
  get kind() {
    return 'call';
  }

  /** @returns {string} The name of the method. */
  get name() {
    return this.#name;
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  /** @returns {FlanExpression} The target, whose method this calls. */
  get target() {
    return this.#target;
  }

  //
  // Static members
  //

  /** @type {string} The name of the method which the bracket form calls. */
  static BRACKET_METHOD = 'op []';

  /**
   * @type {string} The name of the method which a bracket form (`x[k]`)
   * calls in a position which accepts `void`, producing `void` where
   * `op []` fails for a missing key. No syntax names it directly.
   */
  static VOID_BRACKET_METHOD = 'op ?[]';

  /**
   * @type {string} The name of the method which the slice form with an
   * inclusive end (`x[a..b]`) calls.
   */
  static SLICE_METHOD = 'op [..]';

  /**
   * @type {string} The name of the method which the slice form with an
   * exclusive end (`x[a..!b]`) calls.
   */
  static EXCLUSIVE_SLICE_METHOD = 'op [..!]';

  /** @type {string} The name of the method which a call calls. */
  static CALL_METHOD = 'op ()';

  /**
   * @type {string} The name of the method which `new <class>(<args>)` calls
   * on the class: a class's own method, which makes an instance of it.
   */
  static NEW_METHOD = 'op new';

  /** @type {string} The word which begins construction, `new`. */
  static NEW_KEYWORD = 'new';

  /**
   * @type {string} What the name of the method which a getter call calls
   * begins with, before the getter call's own name.
   */
  static GETTER_PREFIX = 'get ';

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Call');

  /** @type {string} The expression node types, for argument errors. */
  static #EXPRESSION_TYPES = AstPayload.EXPRESSION_TYPES;

  /**
   * Makes a pickle.
   *
   * @param {FlanExpression} target The target.
   * @param {string} name The name of the method.
   * @param {Array<FlanExpression>} args The arguments.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {?Array<string|FlanExpression>} [keywords] The keyword arguments,
   *   as pairs of a keyword and its expression, or `null` (the default) or
   *   an empty array for none.
   * @returns {Call} The instance.
   */
  static of(target, name, args, span = null, keywords = null) {
    return new Call(target, name, args, span, keywords);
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
