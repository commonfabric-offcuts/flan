import { FabricInstance } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Apply').Apply} Apply */
/** @typedef {import('#x/Block').Block} Block */
/** @typedef {import('#x/Function').Function} FlanFunction */
/** @typedef {import('#x/FunctionDefs').FunctionDefs} FunctionDefs */
/** @typedef {import('#x/If').If} If */
/** @typedef {import('#x/Intrinsics').Intrinsics} Intrinsics */
/** @typedef {import('#x/IsVoid').IsVoid} IsVoid */
/** @typedef {import('#x/Literal').Literal} Literal */
/** @typedef {import('#x/Loop').Loop} Loop */
/** @typedef {import('#x/VarDef').VarDef} VarDef */
/** @typedef {import('#x/VarRef').VarRef} VarRef */
/** @typedef {import('#x/VarSet').VarSet} VarSet */
/** @typedef {import('#x/VoidWrangler').VoidWrangler} VoidWrangler */

/**
 * @typedef {Literal|VarRef|Call|Apply|VoidWrangler|Intrinsics|Block|If|Loop
 *   |FlanFunction|IsVoid}
 *   FlanExpression
 * An expression node: any node which evaluates to a value (or, for some, to
 * `void`).
 */

/**
 * @typedef {FlanExpression|VarDef|FunctionDefs|VarSet} FlanStatement
 * A statement of a statement sequence or a block: an expression, a
 * declaration (`const` or `let`), a run of function definitions, or an
 * assignment.
 */

/**
 * A call of a method, per the manual's page on Flan AST types: the method
 * named {@link #name} of the value of the expression {@link #target}, with
 * the values of {@link #args} as its arguments. Every form which applies to a
 * value is one of these, as the manual defines it: a getter call `.<name>` is
 * a call of the method `get <name>` with no arguments; the bracket form
 * `[<key>]`, of the method `op []` with the key; a call `(<arguments>)`, of
 * the method `op ()`; a method call `.<name>(<arguments>)`, of the method it
 * names; a prefix operator, of the operand's method it is defined as
 * calling; and a comparison operator, or an instance literal with an
 * expression in it, of the intrinsics object's method it is defined as
 * calling, with an {@link Intrinsics} node as the target. Each argument is an
 * expression node; a call or method call with a spread among its arguments
 * is an {@link Apply} instead. Make one with {@link Call.of}.
 *
 * As a value, it is the instance `core.flan.ast.Call@1 { target, name, args }`
 * (see the manual's page on Flan AST types), whose `name` is a `symbol`; the
 * getter {@link #name} gives it as a plain JS string, as {@link Call.of}
 * takes it.
 */
export class Call extends FabricInstance {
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
   * Constructs an instance. Use {@link Call.of} rather than calling this
   * directly.
   *
   * @param {FlanExpression} target The target, an expression node.
   * @param {string} name The name of the method.
   * @param {Array<FlanExpression>} args The arguments, each an expression
   *   node.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(target, name, args, span = null) {
    if (!AstPayload.isExpression(target)) {
      throw FabrivalArgumentError.mustBe('target', Call.#EXPRESSION_TYPES);
    } else if (typeof name !== 'string') {
      throw FabrivalArgumentError.mustBe('name', 'string');
    } else if (!Array.isArray(args)
        || !args.every((arg) => AstPayload.isExpression(arg))) {
      throw FabrivalArgumentError.mustBe(
        'args', `Array<${Call.#EXPRESSION_TYPES}>`);
    }

    const theArgs = Object.freeze([...args]);
    const theSpan = AstPayload.spanOf(span);

    super(Call.TAG, AstPayload.payload([
      ['args',   AstPayload.array(theArgs)],
      ['name',   AstPayload.symbol(name)],
      ['target', target]
    ], theSpan));

    this.#target          = target;
    this.#name            = name;
    this.#args            = theArgs;
    this.#argsAreLiterals = theArgs.every((a) => a.kind === 'literal');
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

  /** @type {string} The name of the method which a call calls. */
  static CALL_METHOD = 'op ()';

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
   * Makes an instance.
   *
   * @param {FlanExpression} target The target.
   * @param {string} name The name of the method.
   * @param {Array<FlanExpression>} args The arguments.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {Call} The instance.
   */
  static of(target, name, args, span = null) {
    return new Call(target, name, args, span);
  }

  static {
    Object.freeze(this);
  }
}
