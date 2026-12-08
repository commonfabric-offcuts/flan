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
 * The executable form of an `Apply`: what calling a method with its arguments
 * given as one array does. The target is evaluated, then the arguments'
 * expression, which must yield an array with no holes; then the method is
 * looked up on the target's value, the receiver, its argument count checked
 * against the array's length, and the method called with the array's
 * elements, and, if it has keyword arguments, their expression's value, which
 * must be a record, as the keyword arguments: each key a keyword, with its
 * value (see `MethodCaller`, which this shares with `CallExec`). Where the
 * arguments' expression is the parser's desugaring of plain and optional
 * arguments only (`f(a, ?x)`), `Translator` gives the arguments as an
 * {@link ArgListExec} instead, which evaluates them directly, to the same
 * effect, without building the array; and likewise, where the keyword
 * arguments' expression is the desugaring of plain and optional keyword
 * arguments only (`f(k: a, j: ?b)`), a {@link KeywordListExec}, without
 * building the record. One of the internal objects that `Translator` makes
 * from a parsed program or expression.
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
      let   args;

      if (argsExec instanceof ArgListExec) {
        args = argsExec.valuesOf(env);
      } else {
        const items = this.#argsArray(env).items();

        args = [];
        while (items.next()) {
          args.push(/** @type {BaseFabricValue} */ (items.element));
        }
      }

      const keywords = this.#keywordsMap(env);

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
   * Evaluates the arguments' expression, and checks that the result is an
   * array with no holes. An array with none has as many elements as its
   * length, so the check costs nothing then; otherwise we walk its items to
   * the first run of holes, each run being one item however long it is.
   *
   * @param {Environment} env The environment.
   * @returns {FabricArray} The array.
   * @throws {FlanRuntimeError} Thrown if the expression fails or produces
   *   `void`, or its value is not an array with no holes.
   */
  #argsArray(env) {
    const exec  = /** @type {ExpressionExec} */ (this.#args);
    const value = exec.evaluateElseNull(env);

    if (value === null) {
      throw FlanRuntimeError.withSpan(
        FlanRuntimeError.voidFor(
          MethodCaller.argsUseOf(this.#caller.name, false)),
        exec.span);
    }

    if (value.typeName !== 'array') {
      throw FlanRuntimeError.withSpan(
        FlanRuntimeError.partWrongType(
          'arguments', 'array', value.typeName),
        exec.span);
    }

    const array = /** @type {FabricArray} */ (value);

    if (array.size !== array.length) {
      const items = array.items();
      let   index = 0;

      while (items.next()) {
        if (items.holeCount !== 0) {
          throw FlanRuntimeError.withSpan(
            FlanRuntimeError.argsHaveHole(index), exec.span);
        }

        index++;
      }
    }

    return array;
  }

  /**
   * Evaluates the keyword arguments' expression, if there is one, which must
   * yield a record, or the keyword arguments as a list.
   *
   * @param {Environment} env The environment.
   * @returns {?Map<string, BaseFabricValue>} The keyword arguments, from each
   *   keyword's name to its value, or `null` if the call has none.
   * @throws {FlanRuntimeError} Thrown if the expression fails, produces
   *   `void`, or yields a value which is not a record.
   */
  #keywordsMap(env) {
    const exec = this.#keywords;

    if (exec === null) {
      return null;
    } else if (exec instanceof KeywordListExec) {
      return exec.mapOf(env);
    }

    const value = exec.evaluateElseNull(env);

    if (value === null) {
      throw FlanRuntimeError.withSpan(
        FlanRuntimeError.voidFor(
          MethodCaller.argsUseOf(this.#caller.name, true)),
        exec.span);
    }

    if (value.typeName !== 'record') {
      throw FlanRuntimeError.withSpan(
        FlanRuntimeError.partWrongType(
          'keyword arguments', 'record', value.typeName),
        exec.span);
    }

    return new Map(/** @type {FabricRecord} */ (value).entries());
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
