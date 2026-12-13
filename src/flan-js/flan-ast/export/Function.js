import {
  FabricBoolean, FabricObject, FabricPickle, FabricRecord
} from '@this/data-model';
import { FlanArgError } from '@this/error';

import { AstPayload } from '#p/AstPayload';
import { OwnlessFunctions } from '#p/OwnlessFunctions';
import { SystemMadeFunctions } from '#p/SystemMadeFunctions';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Call').FlanExpression} FlanExpression */

/**
 * @typedef {import('#x/Function').Function} FlanFunction This class, by a
 * name which, unlike `Function` in a type, is not the global one.
 */

/**
 * @typedef {{ name: string,
 *   kind: 'required'|'opt'|'rest'|'keyword'|'optKeyword'|'keywordRest',
 *   key?: string, doc?: string }}
 *   FunctionParam
 * A function's parameter: the name it binds, its kind, for a keyword parameter
 * its keyword (`key`), and, if it has one, its doc comment's text (`doc`, which
 * the parser keeps only when asked to). A `required` parameter binds one
 * positional argument; an `opt` one binds one if the call gives it, and
 * otherwise binds its name to `void`; a `rest` one, the last positional one if
 * there is one, binds an array of the positional arguments after those the
 * others take. A `keyword` parameter binds the keyword argument of its keyword,
 * which the call must give; an `optKeyword` one binds it if the call gives it,
 * and otherwise binds its name to `void`. Keyword parameters come after all the
 * positional ones. A `keywordRest` one, the last parameter if there is one,
 * binds a record of the keyword arguments which no keyword parameter takes
 * (empty if there are none), and lets a call give keywords the function does
 * not otherwise take.
 */

/**
 * A `Function`, per the manual's page on Flan AST types: an expression whose
 * value is a new function, which closes over the environment the expression
 * is evaluated in. A call of it binds the parameters to the arguments, in a
 * scope inside that environment, and produces what the function's expression
 * produces there, value or `void`. A named one also binds its own name to
 * itself, in that scope, so that it can call itself. The syntax is `fn
 * <name>?(<params>) <block>`, or with `=> <expression>` in place of the
 * block. A call must produce a value, unless the function may produce `void`
 * (`resultOpt`), as one written `=> ?<expression>`, or with a block (whose
 * own result says), may. Make one with {@link Function.of}.
 *
 * A function statement may carry its doc comment's text, its `doc` (see
 * the manual's Flan page), which the parser keeps only when asked to; so may
 * each parameter.
 *
 * As a value, it is the pickle `core.flan.ast.Function@1 { name?, params,
 * expr, doc?, resultOpt? }`, `resultOpt` (`true`) only if so, whose `name`
 * is a `symbol`, whose `params` is an array of records `{ name, kind, key?,
 * doc? }`, each `name` a `symbol`, each `kind`
 * the symbol `@required`, `@opt`, `@rest`, `@keyword`, `@optKeyword`, or
 * `@keywordRest`, each `key` (a keyword parameter's only) a `symbol`, and
 * each `doc` a `string`, and whose `doc` is a `string` (see the manual's
 * page on Flan AST types); the getters give the names as strings.
 */
export class Function extends FabricPickle {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {?string} The function's name, or `null` for none. */
  #name;

  /** @type {ReadonlyArray<FunctionParam>} The parameters, in order. */
  #params;

  /** @type {FlanExpression} The expression a call evaluates. */
  #expr;

  /** @type {?string} The doc comment's text, or `null` for none. */
  #doc;

  /** @type {boolean} Whether a call may produce `void`. */
  #resultOpt;

  /**
   * Constructs an instance. Use {@link Function.of} rather than calling this
   * directly.
   *
   * @param {?string} name The function's name, or `null` for none.
   * @param {ReadonlyArray<FunctionParam>} params The parameters, in order:
   *   the `required` ones, then the `opt` ones, then at most one
   *   `rest`, then the `keyword` and `optKeyword` ones in any order, then
   *   at most one `keywordRest`; no two with the same name, and no two
   *   keyword ones with the same key.
   * @param {FlanExpression} expr The expression a call evaluates.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {?string} [doc] The doc comment's text, or `null` (the default)
   *   for none.
   * @param {boolean} [resultOpt] Whether a call may produce `void`, as a
   *   function written `=> ?<operand>`, or with a block (whose own result
   *   says), may; `false` (the default) for one whose calls must produce a
   *   value.
   */
  constructor(name, params, expr, span = null, doc = null,
      resultOpt = false) {
    if ((name !== null) && (typeof name !== 'string')) {
      throw FlanArgError.mustBe('name', 'string or null');
    } else if (!AstPayload.isExpression(expr)) {
      throw FlanArgError.mustBe('expr', Function.#EXPRESSION);
    } else if ((doc !== null) && (typeof doc !== 'string')) {
      throw FlanArgError.mustBe('doc', 'string|null');
    } else if (typeof resultOpt !== 'boolean') {
      throw FlanArgError.mustBe('resultOpt', 'boolean');
    }

    const theParams = Function.#checkParams(params);
    const theSpan   = AstPayload.spanOf(span);

    /** @type {Array<[string, import('@this/data-model').BaseFabricValue]>} */
    const fields = [];

    if (name !== null) {
      fields.push(['name', AstPayload.symbol(name)]);
    }

    fields.push(['params', AstPayload.array(theParams.map((p) => {
      /** @type {Array<[string, import('@this/data-model').BaseFabricValue]>} */
      const paramFields = [];

      if (p.doc !== undefined) {
        paramFields.push(['doc', AstPayload.string(p.doc)]);
      }

      if (p.key !== undefined) {
        paramFields.push(['key', AstPayload.symbol(p.key)]);
      }

      paramFields.push(['kind', AstPayload.symbol(p.kind)],
        ['name', AstPayload.symbol(p.name)]);

      return new FabricRecord(paramFields);
    }))]);
    fields.push(['expr', expr]);

    if (doc !== null) {
      fields.push(['doc', AstPayload.string(doc)]);
    }

    if (resultOpt) {
      fields.push(['resultOpt', FabricBoolean.TRUE]);
    }

    super(Function.TAG, AstPayload.payload(fields, theSpan));

    this.#name   = name;
    this.#params = theParams;
    this.#expr   = expr;
    this.#doc       = doc;
    this.#resultOpt = resultOpt;
    this.#span      = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {?string} The doc comment's text, or `null` for none. */
  get doc() {
    return this.#doc;
  }

  /** @returns {FlanExpression} The expression a call evaluates. */
  get expr() {
    return this.#expr;
  }

  /**
   * @returns {boolean} Whether a call may produce `void`. A call of a
   * function which may not is a runtime error where it would produce `void`.
   */
  get resultOpt() {
    return this.#resultOpt;
  }

  /**
   * @returns {boolean} Whether the function is system-made (see {@link
   * #asSystemMade}): each function it makes takes a new `iota` from the
   * vat's system-made sequence, rather than from the program's, as a
   * function the program wrote does.
   */
  get systemMade() {
    return SystemMadeFunctions.has(this);
  }

  /**
   * @returns {?string} The name of the `iota`s a system-made function makes
   * (see {@link #asSystemMade}), or `null` for none, or if it is not
   * system-made.
   */
  get systemIotaName() {
    return SystemMadeFunctions.iotaNameElseNull(this);
  }

  /** @returns {'function'} The kind of node this is. */
  get kind() {
    return 'function';
  }

  /** @returns {?string} The function's name, or `null` for none. */
  get name() {
    return this.#name;
  }

  /**
   * @returns {boolean} Whether the function binds its own name (see {@link
   * #ownName}) in its expression, as a function expression or statement
   * does; a class's member (its constructor, a method, or a helper
   * function) and a top-level program's function do not.
   */
  get bindsOwnName() {
    return !OwnlessFunctions.has(this);
  }

  /**
   * @returns {string} The name the function has, which its expression binds
   * if it binds one (see {@link #bindsOwnName}): its `name`, or
   * `(anonymous)` for an anonymous function.
   */
  get ownName() {
    return this.#name ?? FabricObject.ANONYMOUS_NAME;
  }

  /** @returns {ReadonlyArray<FunctionParam>} The parameters, in order. */
  get params() {
    return this.#params;
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  //
  // Static members
  //

  /**
   * @type {string} The name of a top-level program's first parameter, the
   * function it calls with each result to emit (see
   * `FlanParser.parseTopLevelProgram()`): no identifier, so a program can
   * refer to it only by `#ident()`.
   */
  static EMIT_NAME = 'emit result';

  /** @type {string} The word which begins a function. */
  static KEYWORD = 'fn';

  /**
   * @type {string} The word which escapes the innermost function around it:
   * `return`, an invocation of the breaker a function whose body uses it
   * binds under `break return`.
   */
  static RETURN_KEYWORD = 'return';

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Function');

  /** @type {string} What the expression must be, for argument errors. */
  static #EXPRESSION = AstPayload.EXPRESSION_TYPES;

  /**
   * @type {ReadonlyMap<string, number>} The kinds of parameter, each with its
   * rank in the order they come in (the two keyword kinds being of one rank).
   */
  static #KIND_RANKS = new Map([
    ['required', 0], ['opt', 1], ['rest', 2], ['keyword', 3],
    ['optKeyword', 3], ['keywordRest', 4]
  ]);

  /**
   * Makes a pickle.
   *
   * @param {?string} name The function's name, or `null` for none.
   * @param {ReadonlyArray<FunctionParam>} params The parameters, in order.
   * @param {FlanExpression} expr The expression a call evaluates.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {?string} [doc] The doc comment's text, or `null` (the default)
   *   for none.
   * @param {boolean} [resultOpt] Whether a call may produce `void` (default
   *   `false`).
   * @returns {FlanFunction} The instance.
   */
  static of(name, params, expr, span = null, doc = null, resultOpt = false) {
    return new Function(name, params, expr, span, doc, resultOpt);
  }

  /**
   * Marks a function as system-made (see {@link #systemMade}): one which a
   * desugaring makes, which the program did not write, so that making it
   * takes none of the program's sequence numbers. Each function it makes
   * still has an `iota` of its own, which no other `iota` of the vat has. The
   * mark is no part of the node as a value, so a node made from this one
   * (rebuilt, or read back from its value) has none.
   *
   * @param {FlanFunction} node The function.
   * @param {?string} [iotaName] The name of the `iota`s it makes, or `null`
   *   (the default) for none.
   * @returns {FlanFunction} `node`.
   */
  static asSystemMade(node, iotaName = null) {
    SystemMadeFunctions.note(node, iotaName);

    return node;
  }

  /**
   * Checks the parameters given to the constructor, and makes the frozen
   * copy an instance keeps.
   *
   * @param {*} params The parameters.
   * @returns {ReadonlyArray<FunctionParam>} The copy.
   */
  static #checkParams(params) {
    const what = 'array of `{ name: string, kind: '
      + '\'required\'|\'opt\'|\'rest\'|\'keyword\''
      + '|\'optKeyword\'|\'keywordRest\', key?: string, doc?: string }`, '
      + 'in that order '
      + 'of kind (keyword kinds mixed), at most one `rest` and one '
      + '`keywordRest`, `key` for exactly the keyword kinds, no name or key '
      + 'twice';

    if (!Array.isArray(params)) {
      throw FlanArgError.mustBe('params', what);
    }

    const names  = new Set();
    const keys   = new Set();
    let   order  = 0;
    const result = params.map((param) => {
      const { name, kind, key, doc } = param ?? {};
      const kindOrder = Function.#KIND_RANKS.get(kind) ?? -1;
      const isKeyword = (kindOrder === 3);

      if ((typeof name !== 'string') || (kindOrder < 0)
          || names.has(name) || (kindOrder < order)
          || ((kind === 'rest') && (order === 2))
          || ((kind === 'keywordRest') && (order === 4))
          || (isKeyword
            ? ((typeof key !== 'string') || keys.has(key))
            : (key !== undefined))
          || ((doc !== undefined) && (typeof doc !== 'string'))) {
        throw FlanArgError.mustBe('params', what);
      }

      names.add(name);
      order = kindOrder;

      /** @type {FunctionParam} */
      const checked = { name, kind };

      if (isKeyword) {
        keys.add(key);
        checked.key = key;
      }

      if (doc !== undefined) {
        checked.doc = doc;
      }

      return Object.freeze(checked);
    });

    return Object.freeze(result);
  }

  static {
    Object.freeze(this);
  }
}
