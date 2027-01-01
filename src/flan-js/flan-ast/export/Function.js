import { FabricBoolean, FabricPickle } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { AstPayload } from '#p/AstPayload';
import { OwnlessFunctions } from '#p/OwnlessFunctions';
import { Arg } from '#x/Arg';
import { VarId } from '#x/VarId';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Call').FlanExpression} FlanExpression */
/** @typedef {import('#x/OptionalGuard').OptionalGuard} OptionalGuard */
/** @typedef {import('#x/VarRef').VarRef} VarRef */
/** @typedef {import('#x/VoidGuard').VoidGuard} VoidGuard */

/**
 * @typedef {VarRef|OptionalGuard|VoidGuard} ResultGuard What a function's
 *   `resultGuard` may be.
 */

/**
 * @typedef {import('#x/Function').Function} FlanFunction This class, by a
 * name which, unlike `Function` in a type, is not the global one.
 */

/**
 * A `Function`, per the manual's page on Flan AST types: an expression whose
 * value is a new function, which closes over the environment the expression
 * is evaluated in. A call of it binds each declared argument to the value
 * passed for it, in a scope inside that environment, and produces what the
 * function's expression produces there, value or `void`. One with an id also
 * binds it to itself, in that scope, so that it can call itself.
 * The syntax is `fn <name>?(<args>) (:: (<guard>|?<guard>|void))? <block>`, or
 * with `=> <expression>` in place of the block (for a function without
 * `:: void`). A call's expression must produce a value, unless the function may
 * produce `void` (`resultOpt`). One written `=> ?<expression>` may, and so may
 * one written with a block, whose own result determines whether it does. But a
 * `return`, which leaves the expression, may give no value. A function with a
 * `VarRef` `resultGuard` checks every result against that guard and throws for
 * `void`, one with an `OptionalGuard` checks every result which is a value
 * against the guard inside it and may produce `void`, and one with a
 * `VoidGuard` always produces `void` (enforced at parse and AST read time, with
 * no runtime check). Make one with {@link Function.of}.
 *
 * A function statement (or a class's member) may carry its doc comment's
 * text, its `doc`, and the text of the doc comment's `* returns:`, its
 * `resultDoc` (see the manual's page on doc comments), which the parser keeps
 * only when asked to; so may each argument declaration (an `Arg`), the text
 * of its entry in `* args:`. A function statement (or a class's
 * helper function) may be marked `unused`, as may each argument declaration
 * (see `UnusedBindings`).
 *
 * As a value, it is the pickle `core.flan.ast.Function@1 { id?, name?,
 * args, resultGuard?, expr, doc?, resultDoc?, resultOpt?, unused? }`,
 * `resultOpt` and `unused` (`true`) only if so, whose `id` and `name` (a
 * method's, which has no `id`) are `symbol`s, whose `args`
 * is an array of `Arg`s, whose `resultGuard` is a `VarRef`, an
 * `OptionalGuard`, or a `VoidGuard`, and whose `doc` and `resultDoc` are
 * `string`s (see the manual's page on Flan AST types); the getters give the
 * names as strings.
 */
export class Function extends FabricPickle {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {?string} The function's id, or `null` for none. */
  #id;

  /** @type {?string} The name, for a class's method, or `null` for none. */
  #name;

  /** @type {boolean} Whether the function is marked unused. */
  #unused;

  /** @type {ReadonlyArray<Arg>} The argument declarations, in order. */
  #args;

  /** @type {?ResultGuard} The result guard, or `null` for none. */
  #resultGuard;

  /** @type {FlanExpression} The expression a call evaluates. */
  #expr;

  /** @type {?string} The doc comment's text, or `null` for none. */
  #doc;

  /**
   * @type {?string} The text of the doc comment's `* returns:`, or `null`
   * for none.
   */
  #resultDoc;

  /** @type {boolean} Whether a call may produce `void`. */
  #resultOpt;

  /**
   * Constructs an instance. Use {@link Function.of} rather than calling this
   * directly.
   *
   * @param {?string} id The function's id, or `null` for none.
   * @param {ReadonlyArray<Arg>} args The argument declarations, in order:
   *   the `required` ones, then the `opt` ones, then at most one
   *   `rest`, then the `keyword` and `optKeyword` ones in any order, then
   *   at most one `keywordRest`; no two with the same id, and no two
   *   keyword ones with the same key.
   * @param {FlanExpression} expr The expression a call evaluates.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {?string} [doc] The doc comment's text, or `null` (the default)
   *   for none.
   * @param {boolean} [resultOpt] Whether a call may produce `void`, as one of a
   *   function written `=> ?<operand>`, or with a block (whose own result
   *   determines whether it does), may; `false` (the default) for one whose
   *   calls must produce a value.
   * @param {boolean} [unused] Whether the function is marked unused (default
   *   `false`); only one with an id may be.
   * @param {?ResultGuard} [resultGuard] The result guard, or `null` (the
   *   default) for none.
   * @param {?string} [resultDoc] The text of the doc comment's `* returns:`,
   *   or `null` (the default) for none.
   * @param {?string} [name] The name, for a class's method, which has no id, or
   *   `null` (the default) for none.
   */
  constructor(id, args, expr, span = null, doc = null,
      resultOpt = false, unused = false, resultGuard = null,
      resultDoc = null, name = null) {
    if ((id !== null) && (typeof id !== 'string')) {
      throw FlanArgError.mustBe('id', 'string or null');
    } else if ((name !== null)
        && ((typeof name !== 'string') || (id !== null))) {
      throw FlanArgError.mustBe('name', 'string or null, `null` with an id');
    } else if (!AstPayload.isExpression(expr)) {
      throw FlanArgError.mustBe('expr', Function.#EXPRESSION);
    } else if ((doc !== null) && (typeof doc !== 'string')) {
      throw FlanArgError.mustBe('doc', 'string|null');
    } else if ((resultDoc !== null) && (typeof resultDoc !== 'string')) {
      throw FlanArgError.mustBe('resultDoc', 'string|null');
    } else if (typeof resultOpt !== 'boolean') {
      throw FlanArgError.mustBe('resultOpt', 'boolean');
    } else if ((typeof unused !== 'boolean') || (unused && (id === null))) {
      throw FlanArgError.mustBe('unused', 'boolean, `false` without an id');
    } else if ((resultGuard !== null)
        && (!(resultGuard instanceof FabricPickle)
          || !Function.RESULT_GUARD_KINDS.includes(
            /** @type {*} */ (resultGuard).kind))) {
      throw FlanArgError.mustBe('resultGuard',
        'VarRef|OptionalGuard|VoidGuard|null');
    } else if ((resultGuard !== null)
        && (/** @type {*} */ (resultGuard).kind === 'voidGuard')
        && !resultOpt) {
      throw FlanArgError.mustBe('resultOpt',
        'true for a `VoidGuard` result guard');
    }

    const theArgs = Function.#checkArgs(args);
    const theSpan = AstPayload.spanOf(span);

    /** @type {Array<[string, import('@this/data-model').BaseFabricValue]>} */
    const fields = [];

    if (id !== null) {
      fields.push(['id', AstPayload.symbol(id)]);
    }

    if (name !== null) {
      fields.push(['name', AstPayload.symbol(name)]);
    }

    fields.push(['args', AstPayload.array(theArgs)]);

    if (resultGuard !== null) {
      fields.push(['resultGuard', resultGuard]);
    }

    fields.push(['expr', expr]);

    if (doc !== null) {
      fields.push(['doc', AstPayload.string(doc)]);
    }

    if (resultDoc !== null) {
      fields.push(['resultDoc', AstPayload.string(resultDoc)]);
    }

    if (resultOpt) {
      fields.push(['resultOpt', FabricBoolean.TRUE]);
    }

    if (unused) {
      fields.push(['unused', FabricBoolean.TRUE]);
    }

    super(Function.TAG, AstPayload.payload(fields, theSpan));

    this.#id          = id;
    this.#name        = name;
    this.#args        = theArgs;
    this.#resultGuard = resultGuard;
    this.#expr       = expr;
    this.#doc        = doc;
    this.#resultDoc  = resultDoc;
    this.#resultOpt  = resultOpt;
    this.#unused     = unused;
    this.#span       = theSpan;
  }

  //
  // Instance members
  //

  /** @returns {ReadonlyArray<Arg>} The argument declarations, in order. */
  get args() {
    return this.#args;
  }

  /** @returns {?string} The doc comment's text, or `null` for none. */
  get doc() {
    return this.#doc;
  }

  /** @returns {FlanExpression} The expression a call evaluates. */
  get expr() {
    return this.#expr;
  }

  /**
   * @returns {?string} The text of the doc comment's `* returns:`, or `null`
   * for none.
   */
  get resultDoc() {
    return this.#resultDoc;
  }

  /** @returns {?ResultGuard} The result guard, or `null` for none. */
  get resultGuard() {
    return this.#resultGuard;
  }

  /**
   * @returns {?VarRef} The reference to the guard which the function's result
   * is checked against: its `resultGuard`, or the one inside it if it is an
   * `OptionalGuard`; or `null` if the result is checked against none.
   */
  get resultGuardRef() {
    const guard = this.#resultGuard;

    switch (guard?.kind) {
      case 'optionalGuard': return guard.guard;
      case 'varRef':        return guard;
      default:              return null;
    }
  }

  /**
   * @returns {boolean} Whether a call may produce `void`. A call of a
   * function which may not is a runtime error where it would produce `void`.
   */
  get resultOpt() {
    return this.#resultOpt;
  }

  /** @returns {'function'} The kind of node this is. */
  get kind() {
    return 'function';
  }

  /**
   * @returns {boolean} Whether the function (a function statement, or a
   * class's helper function) is marked unused: its name bound and, on
   * purpose, never used.
   */
  get unused() {
    return this.#unused;
  }

  /**
   * @returns {?string} The function's id, or `null` for none: what a function
   * expression or statement, or a class's helper function, is bound to.
   */
  get id() {
    return this.#id;
  }

  /**
   * @returns {?string} The name, for a class's method, or `null` for any other
   * function. Nothing binds it.
   */
  get name() {
    return this.#name;
  }

  /**
   * @returns {?string} The id which the function binds to itself in its
   * expression, as a function expression or statement with an id does; or
   * `null` if it binds none, as a class's helper function and a top-level
   * program's function do not.
   */
  get ownId() {
    return OwnlessFunctions.has(this) ? null : this.#id;
  }

  /**
   * @returns {boolean} Whether it is the function which a top-level program is
   * (see `FlanParser.parseTopLevelProgram()`): one whose first argument is the
   * function which it calls with each result to emit, whose id is `VarId.EMIT`.
   */
  get isTopLevelProgram() {
    return this.#args[0]?.id === VarId.EMIT;
  }

  /**
   * @returns {?string} What the function is called where something says which
   * it is, as a stack does: its id, or for a method, its name; or `null` if it
   * has neither.
   */
  get shownName() {
    return this.#id ?? this.#name;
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
   * @type {ReadonlyArray<string>} The kinds of node which may be a function's
   * `resultGuard`.
   */
  static RESULT_GUARD_KINDS = Object.freeze(
    ['varRef', 'optionalGuard', 'voidGuard']);

  /**
   * @type {string} The word which escapes the innermost function around it:
   * `return`, an invocation of the breaker a function whose body uses it
   * binds under `VarId.RETURN`.
   */
  static RETURN_KEYWORD = 'return';

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Function');

  /** @type {string} What the expression must be, for argument errors. */
  static #EXPRESSION = AstPayload.EXPRESSION_TYPES;

  /**
   * @type {ReadonlyMap<string, number>} The kinds of argument declaration,
   * each with its rank in the order they come in (the two keyword kinds
   * being of one rank).
   */
  static #KIND_RANKS = new Map([
    ['required', 0], ['opt', 1], ['rest', 2], ['keyword', 3],
    ['optKeyword', 3], ['keywordRest', 4]
  ]);

  /**
   * Makes a pickle.
   *
   * @param {?string} id The function's id, or `null` for none.
   * @param {ReadonlyArray<Arg>} args The argument declarations, in order.
   * @param {FlanExpression} expr The expression a call evaluates.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {?string} [doc] The doc comment's text, or `null` (the default)
   *   for none.
   * @param {boolean} [resultOpt] Whether a call may produce `void` (default
   *   `false`).
   * @param {boolean} [unused] Whether the function is marked unused (default
   *   `false`); only one with an id may be.
   * @param {?ResultGuard} [resultGuard] The result guard, or `null` (the
   *   default) for none.
   * @param {?string} [resultDoc] The text of the doc comment's `* returns:`,
   *   or `null` (the default) for none.
   * @returns {FlanFunction} The instance.
   */
  static of(id, args, expr, span = null, doc = null, resultOpt = false,
      unused = false, resultGuard = null, resultDoc = null) {
    return new Function(id, args, expr, span, doc, resultOpt, unused,
      resultGuard, resultDoc);
  }

  /**
   * Makes a pickle of a class's method.
   *
   * @param {string} name The method's name.
   * @param {ReadonlyArray<Arg>} args The argument declarations, in order.
   * @param {FlanExpression} expr The expression a call evaluates.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {?string} [doc] The doc comment's text, or `null` (the default)
   *   for none.
   * @param {boolean} [resultOpt] Whether a call may produce `void` (default
   *   `false`).
   * @param {?ResultGuard} [resultGuard] The result guard, or `null` (the
   *   default) for none.
   * @param {?string} [resultDoc] The text of the doc comment's `* returns:`,
   *   or `null` (the default) for none.
   * @returns {FlanFunction} The instance.
   */
  static methodOf(name, args, expr, span = null, doc = null,
      resultOpt = false, resultGuard = null, resultDoc = null) {
    return new Function(null, args, expr, span, doc, resultOpt, false,
      resultGuard, resultDoc, name);
  }

  /**
   * Checks the argument declarations given to the constructor, and makes the
   * frozen copy an instance keeps.
   *
   * @param {*} args The argument declarations.
   * @returns {ReadonlyArray<Arg>} The copy.
   */
  static #checkArgs(args) {
    const what = 'array of `Arg`, in order of kind (keyword kinds mixed), '
      + 'at most one `rest` and one `keywordRest`, no id or key twice';

    if (!Array.isArray(args)) {
      throw FlanArgError.mustBe('args', what);
    }

    const ids   = new Set();
    const keys  = new Set();
    let   order = 0;

    for (const arg of args) {
      if (!(arg instanceof Arg)) {
        throw FlanArgError.mustBe('args', what);
      }

      const { id, argKind: kind, key } = arg;
      const kindOrder = /** @type {number} */ (Function.#KIND_RANKS.get(kind));

      if (((id !== null) && ids.has(id)) || (kindOrder < order)
          || ((kind === 'rest') && (order === 2))
          || ((kind === 'keywordRest') && (order === 4))
          || ((key !== null) && keys.has(key))) {
        throw FlanArgError.mustBe('args', what);
      }

      ids.add(id);
      order = kindOrder;

      if (key !== null) {
        keys.add(key);
      }
    }

    return Object.freeze([...args]);
  }

  static {
    Object.freeze(this);
  }
}
