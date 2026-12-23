import { FabricArray, FabricMessage, FabricRecord, FabricSymbol } from '@this/data-model';
import { FlanRuntimeError } from '@this/error';

import { Evaluation } from '#p/Evaluation';
import { LiteralExec } from '#p/LiteralExec';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */

/**
 * The executable form of a `Message` which stands by itself, as an
 * expression (a `Call`'s is called without the message being made; see
 * `CallExec`): what evaluating it does, which is to make the message of its
 * name and its arguments' values, each argument evaluated in order, the
 * positional ones and then the keyword ones. A message whose arguments are
 * all literals is the same every time, and is made once. One of the internal
 * objects that `Translator` makes from a parsed program or expression.
 */
export class MessageExec {
  /** @type {FabricSymbol} The name. */
  #name;

  /** @type {ReadonlyArray<ExpressionExec>} The arguments, translated. */
  #args;

  /**
   * @type {?ReadonlyArray<string>} The keywords of the keyword arguments, in
   * the order written, or `null` for none.
   */
  #keywordNames;

  /**
   * @type {?ReadonlyArray<ExpressionExec>} The keyword arguments'
   * expressions, translated, parallel to {@link #keywordNames}; or `null`
   * for none.
   */
  #keywordExecs;

  /**
   * @type {?FabricMessage} The message, if its arguments are all literals,
   * which make the same message every time; otherwise `null`.
   */
  #constant;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /**
   * Constructs an instance.
   *
   * @param {string} name The name.
   * @param {Array<ExpressionExec>} args The arguments, translated.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   * @param {?Array<string|ExpressionExec>} [keywords] The keyword arguments,
   *   as pairs of a keyword and its expression, translated, in the order
   *   written; or `null` (the default) for none.
   */
  constructor(name, args, span, keywords = null) {
    const names = [];
    const execs = [];

    if (keywords !== null) {
      for (let i = 0; i < keywords.length; i += 2) {
        names.push(/** @type {string} */ (keywords[i]));
        execs.push(/** @type {ExpressionExec} */ (keywords[i + 1]));
      }
    }

    this.#name         = new FabricSymbol(name);
    this.#args         = Object.freeze([...args]);
    this.#keywordNames = (keywords === null) ? null : Object.freeze(names);
    this.#keywordExecs = (keywords === null) ? null : Object.freeze(execs);
    this.#span         = span;
    this.#constant     = [...args, ...execs]
      .every((exec) => exec instanceof LiteralExec)
      ? this.#make(null)
      : null;

    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {?FlanSpan} The span an error about this message carries, or
   * `null` if it has none.
   */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates this message in the given frame: the message of its name and
   * its arguments' values.
   *
   * @param {ExecFrame} frame The activation frame.
   * @returns {FabricMessage} The message.
   * @throws {FlanRuntimeError} Thrown if an argument fails or produces
   *   `void`.
   */
  evaluateElseNull(frame) {
    if (this.#constant !== null) {
      return this.#constant;
    }

    try {
      return this.#make(frame);
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, this.#span);
    }
  }

  /**
   * Makes the message, evaluating its arguments in order.
   *
   * @param {?ExecFrame} frame The activation frame, or `null` for arguments
   *   which are all literals, which need none.
   * @returns {FabricMessage} The message.
   * @throws {FlanRuntimeError} Thrown if an argument fails or produces
   *   `void`.
   */
  #make(frame) {
    const valueOf = (/** @type {ExpressionExec} */ exec,
        /** @type {string} */ use) => {
      const value = exec.evaluateElseNull(/** @type {*} */ (frame));

      if (value === null) {
        throw FlanRuntimeError.withSpan(
          FlanRuntimeError.voidFor(use), exec.span);
      }

      return value;
    };

    const args = this.#args.map((exec) =>
      valueOf(exec, MessageExec.#ARG_USE));
    const names = this.#keywordNames;

    if (names === null) {
      return new FabricMessage(this.#name, new FabricArray(args));
    }

    const execs = /** @type {ReadonlyArray<ExpressionExec>} */ (
      this.#keywordExecs);

    return new FabricMessage(this.#name, new FabricArray(args),
      new FabricRecord(names.map((name, i) =>
        [name, valueOf(execs[i], MessageExec.#KEYWORD_ARG_USE)])));
  }

  //
  // Static members
  //

  /**
   * @type {string} What a positional argument's value is for, in an error.
   */
  static #ARG_USE = Evaluation.withArticle('message argument');

  /** @type {string} What a keyword argument's value is for, in an error. */
  static #KEYWORD_ARG_USE = Evaluation.withArticle('keyword argument');

  static {
    Object.freeze(this);
  }
}
