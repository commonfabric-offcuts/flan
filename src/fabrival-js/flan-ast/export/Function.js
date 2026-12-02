import { FabricInstance, FabricRecord } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Call').FlanExpression} FlanExpression */

/**
 * @typedef {import('#x/Function').Function} FlanFunction This class, by a
 * name which, unlike `Function` in a type, is not the global one.
 */

/**
 * @typedef {{ name: string, kind: 'required'|'optional'|'rest' }}
 *   FunctionParam
 * A function's parameter: the name it binds, and its kind. A `required`
 * parameter binds one argument; an `optional` one binds one argument if the
 * call gives it, and otherwise binds its name to no value; a `rest` one, the
 * last if there is one, binds an array of the arguments after those the
 * others take.
 */

/**
 * A `Function`, per the manual's page on Flan AST types: an expression whose
 * value is a new function, which closes over the environment the expression
 * is evaluated in. A call of it binds the parameters to the arguments, in a
 * scope inside that environment, and produces what the function's expression
 * produces there, value or no value. A named one also binds its own name to
 * itself, in that scope, so that it can call itself. The syntax is `fn
 * <name>?(<params>) <block>`, or with `=> <expression>` in place of the
 * block. Make one with {@link Function.of}.
 *
 * As a value, it is the instance `core.flan.ast.Function@1 { name?, params,
 * expr }`, whose `name` is a `symbol` and whose `params` is an array of
 * records `{ name, kind }`, each `name` a `symbol` and each `kind` the symbol
 * `@required`, `@optional`, or `@rest` (see the manual's page on Flan AST
 * types); the getters give the names as strings.
 */
export class Function extends FabricInstance {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {?string} The function's name, or `null` for none. */
  #name;

  /** @type {ReadonlyArray<FunctionParam>} The parameters, in order. */
  #params;

  /** @type {FlanExpression} The expression a call evaluates. */
  #expr;

  /**
   * Constructs an instance. Use {@link Function.of} rather than calling this
   * directly.
   *
   * @param {?string} name The function's name, or `null` for none.
   * @param {ReadonlyArray<FunctionParam>} params The parameters, in order:
   *   the `required` ones, then the `optional` ones, then at most one
   *   `rest`; no two with the same name.
   * @param {FlanExpression} expr The expression a call evaluates.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(name, params, expr, span = null) {
    if ((name !== null) && (typeof name !== 'string')) {
      throw FabrivalArgumentError.mustBe('name', 'string or null');
    } else if (!AstPayload.isExpression(expr)) {
      throw FabrivalArgumentError.mustBe('expr', Function.#EXPRESSION);
    }

    const theParams = Function.#checkParams(params);
    const theSpan   = AstPayload.spanOf(span);

    /** @type {Array<[string, import('@this/data-model').BaseFabricValue]>} */
    const fields = [];

    if (name !== null) {
      fields.push(['name', AstPayload.symbol(name)]);
    }

    fields.push(['params', AstPayload.array(theParams.map((p) =>
      new FabricRecord([
        ['kind', AstPayload.symbol(p.kind)],
        ['name', AstPayload.symbol(p.name)]
      ])))]);
    fields.push(['expr', expr]);

    super(Function.TAG, AstPayload.payload(fields, theSpan));

    this.#name   = name;
    this.#params = theParams;
    this.#expr   = expr;
    this.#span   = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {FlanExpression} The expression a call evaluates. */
  get expr() {
    return this.#expr;
  }

  /** @returns {'function'} The kind of node this is. */
  get kind() {
    return 'function';
  }

  /** @returns {?string} The function's name, or `null` for none. */
  get name() {
    return this.#name;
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

  /** @type {string} The word which begins a function. */
  static KEYWORD = 'fn';

  /**
   * @type {string} The word which escapes the innermost function around it:
   * `return`, an invocation of the escaper a function whose body uses it
   * binds under `escape return`.
   */
  static RETURN_KEYWORD = 'return';

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Function');

  /** @type {string} What the expression must be, for argument errors. */
  static #EXPRESSION =
    'Literal|VarRef|Call|Apply|VoidWrangler|Intrinsics|Block|If|Loop'
    + '|Function|IsVoid';

  /** @type {ReadonlyArray<string>} The kinds of parameter. */
  static #KINDS = Object.freeze(['required', 'optional', 'rest']);

  /**
   * Makes an instance.
   *
   * @param {?string} name The function's name, or `null` for none.
   * @param {ReadonlyArray<FunctionParam>} params The parameters, in order.
   * @param {FlanExpression} expr The expression a call evaluates.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {FlanFunction} The instance.
   */
  static of(name, params, expr, span = null) {
    return new Function(name, params, expr, span);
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
      + '\'required\'|\'optional\'|\'rest\' }`, in that order of kind, '
      + 'at most one `rest`, no name twice';

    if (!Array.isArray(params)) {
      throw FabrivalArgumentError.mustBe('params', what);
    }

    const names  = new Set();
    let   order  = 0;
    const result = params.map((param, i) => {
      const { name, kind } = param ?? {};
      const kindOrder      = Function.#KINDS.indexOf(kind);

      if ((typeof name !== 'string') || (kindOrder < 0)
          || names.has(name) || (kindOrder < order)
          || ((kind === 'rest') && (i !== (params.length - 1)))) {
        throw FabrivalArgumentError.mustBe('params', what);
      }

      names.add(name);
      order = kindOrder;

      return Object.freeze({ name, kind });
    });

    return Object.freeze(result);
  }

  static {
    Object.freeze(this);
  }
}
