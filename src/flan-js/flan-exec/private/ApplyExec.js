import { FlanRuntimeError } from '@this/error';

import { ArgListExec } from '#p/ArgListExec';
import { Frames } from '#p/Frames';
import { KeywordListExec } from '#p/KeywordListExec';
import { MethodCaller } from '#p/MethodCaller';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricArray} FabricArray */
/** @typedef {import('@this/data-model').FabricRecord} FabricRecord */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#x/Environment').Environment} Environment */

/**
 * @type {{ top: *, callSite: * }} The state of the chain of activations (see
 * `Frames`), held here for a call site to record itself without a lookup.
 */
const FRAMES = Frames.state;

/**
 * The executable form of a call whose arguments are given as one array, and
 * whose keyword arguments, if any, as one record: what calling a method with
 * them does. A `Call` whose message is the call of the intrinsics object's
 * method `message` with a literal name (as a call with a spread among its
 * arguments is) is one of these, with the standard intrinsics, as is a
 * `SuperConstruct`. The target is evaluated, then the arguments'
 * expression, then the keyword arguments' expression, if any; then the
 * arguments must be an array with no holes and the keyword arguments a
 * record, as the method `message` requires of them too, reporting the same
 * errors; then the method is looked up on the target's value, the receiver,
 * its argument count checked against the array's length, and the method
 * called with the array's elements, and the record's entries as the keyword
 * arguments: each key a keyword, with its value (see `MethodCaller`, which
 * this shares with `CallExec`). Where the arguments'
 * expression is the parser's desugaring of plain and optional arguments only
 * (`f(a, ?x)`), `Translator` gives the arguments as an {@link ArgListExec}
 * instead, which evaluates them directly, to the same effect, without
 * building the array; and likewise, where the keyword arguments' expression
 * is the desugaring of plain and optional keyword arguments only
 * (`f(k: a, j: ?b)`), a {@link KeywordListExec}, without building the
 * record. One of the internal objects that `Translator` makes from a parsed
 * program or expression.
 */
export class ApplyExec {
  /** @type {ExpressionExec} The target, translated. */
  #target;

  /** @type {MethodCaller} The calling of the method. */
  #caller;

  /**
   * @type {ExpressionExec|ArgListExec} The arguments' expression, translated,
   * or the arguments as a list to evaluate directly.
   */
  #args;

  /**
   * @type {?(ExpressionExec|KeywordListExec)} The keyword arguments'
   * expression, translated, or the keyword arguments as a list to evaluate
   * directly, or `null` for none.
   */
  #keywords;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {ExpressionExec} target The target, translated.
   * @param {string} name The name of the method.
   * @param {ExpressionExec|ArgListExec} args The arguments' expression,
   *   translated, or the arguments as a list to evaluate directly.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   * @param {?(ExpressionExec|KeywordListExec)} [keywords] The keyword
   *   arguments' expression, translated, or the keyword arguments as a list
   *   to evaluate directly, or `null` (the default) for none.
   */
  constructor(target, name, args, span, keywords = null) {
    const caller = new MethodCaller(name);

    this.#target   = target;
    this.#caller   = caller;
    this.#args     = args;
    this.#keywords = keywords;
    this.#span     = span;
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
   * Evaluates this call in the given environment. A runtime error carries the
   * span of the innermost node which has one (see
   * `FlanRuntimeError.withSpan()`): of the target or the arguments'
   * expression if one of those failed, or the arguments were not an array
   * with no holes, or the method rejected one of them (which the method's
   * error says, `FlanRuntimeError#arg`); and otherwise this call's.
   *
   * @param {Environment} env The environment.
   * @returns {?BaseFabricValue} The result, or `null` if the method produces
   *   `void`.
   * @throws {FlanRuntimeError} Thrown if the target or the arguments'
   *   expression fails, the target or the arguments produce `void`, the
   *   arguments are not an array with no holes, the receiver lacks the
   *   method, the count is wrong, or the method fails.
   */
  evaluateElseNull(env) {
    const caller = this.#caller;

    try {
      const receiver = caller.receiverOf(this.#target.evaluateElseNull(env));
      const argsExec = this.#args;
      const kwExec   = this.#keywords;
      const argsPart = (argsExec instanceof ArgListExec)
        ? argsExec.valuesOf(env)
        : this.#partValue(argsExec, env, false);
      let   keywords = null;

      if (kwExec instanceof KeywordListExec) {
        keywords = kwExec.mapOf(env);
      } else if (kwExec !== null) {
        keywords = this.#keywordsMap(this.#partValue(kwExec, env, true),
          kwExec);
      }

      const args = Array.isArray(argsPart)
        ? argsPart
        : this.#argsList(/** @type {BaseFabricValue} */ (argsPart),
          /** @type {ExpressionExec} */ (argsExec));

      if (keywords !== null) {
        FRAMES.callSite = this.#span;
        return caller.invoke(receiver, args, keywords);
      }

      const method = caller.methodFor(receiver, args.length);

      FRAMES.callSite = this.#span;
      return method.apply(receiver, args);
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, this.#spanFor(e));
    }
  }

  /**
   * Gets the arguments from the value of their expression, which must be an
   * array with no holes. An array with none has as many elements as its
   * length, so the check costs nothing then; otherwise we walk its items to
   * the first run of holes, each run being one item however long it is.
   *
   * @param {BaseFabricValue} value The value.
   * @param {ExpressionExec} exec The expression, for an error's location.
   * @returns {Array<BaseFabricValue>} The arguments.
   * @throws {FlanRuntimeError} Thrown if the value is not an array with no
   *   holes.
   */
  #argsList(value, exec) {
    if (value.typeName !== 'array') {
      throw FlanRuntimeError.withSpan(
        FlanRuntimeError.partWrongType('arguments', 'array', value.typeName),
        exec.span);
    }

    const items = /** @type {FabricArray} */ (value).items();
    const args  = [];

    while (items.next()) {
      if (items.holeCount !== 0) {
        throw FlanRuntimeError.withSpan(
          FlanRuntimeError.argsHaveHole(items.index), exec.span);
      }

      args.push(/** @type {BaseFabricValue} */ (items.element));
    }

    return args;
  }

  /**
   * Gets the keyword arguments from the value of their expression, which
   * must be a record.
   *
   * @param {BaseFabricValue} value The value.
   * @param {ExpressionExec} exec The expression, for an error's location.
   * @returns {Map<string, BaseFabricValue>} The keyword arguments, from each
   *   keyword's name to its value.
   * @throws {FlanRuntimeError} Thrown if the value is not a record.
   */
  #keywordsMap(value, exec) {
    if (value.typeName !== 'record') {
      throw FlanRuntimeError.withSpan(
        FlanRuntimeError.partWrongType(
          'keyword arguments', 'record', value.typeName),
        exec.span);
    }

    return new Map(/** @type {FabricRecord} */ (value).entries());
  }

  /**
   * Evaluates the arguments' or the keyword arguments' expression, which
   * must produce a value.
   *
   * @param {ExpressionExec} exec The expression.
   * @param {Environment} env The environment.
   * @param {boolean} keywords Whether it is the keyword arguments'.
   * @returns {BaseFabricValue} The value.
   * @throws {FlanRuntimeError} Thrown if the expression fails or produces
   *   `void`.
   */
  #partValue(exec, env, keywords) {
    const value = exec.evaluateElseNull(env);

    if (value === null) {
      throw FlanRuntimeError.withSpan(
        FlanRuntimeError.voidFor(
          MethodCaller.argsUseOf(this.#caller.name, keywords)),
        exec.span);
    }

    return value;
  }

  /**
   * Gets the span an error which arose in this call is to carry, if it has
   * none yet: the span of the arguments' expression, if the error is about
   * one of this call's arguments and that expression has a span, and
   * otherwise this call's.
   *
   * @param {*} error The error.
   * @returns {?FlanSpan} The span.
   */
  #spanFor(error) {
    const errorArg = (error instanceof FlanRuntimeError)
      ? error.arg
      : null;

    return ((errorArg !== null) && (errorArg.method === this.#caller.name))
      ? (this.#args.span ?? this.#span)
      : this.#span;
  }

  static {
    Object.freeze(this);
  }
}
