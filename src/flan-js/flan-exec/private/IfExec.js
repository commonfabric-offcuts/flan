import { FabricBoolean } from '@this/data-model';
import { FlanRuntimeError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').ExecFrame} ExecFrame */

/**
 * The executable form of an `If`: what evaluating an `if` does, which is to
 * evaluate its test, which must produce a `boolean`, and then the branch the
 * test chooses, and nothing else. One of the internal objects that
 * `Translator` makes from a parsed expression.
 */
export class IfExec {
  /** @type {ExpressionExec} The test. */
  #test;

  /** @type {ExpressionExec} The branch for a `true` test. */
  #then;

  /** @type {?ExpressionExec} The branch for a `false` test, or `null`. */
  #else;

  /** @type {?FlanSpan} The span to report errors with. */
  #span;

  /** @type {?FlanSpan} The test's span, for an error about its value. */
  #testSpan;

  /**
   * Constructs an instance.
   *
   * @param {ExpressionExec} test The test, translated.
   * @param {ExpressionExec} thenBranch The branch for a `true` test,
   *   translated.
   * @param {?ExpressionExec} elseBranch The branch for a `false` test,
   *   translated, or `null` for none.
   * @param {?FlanSpan} span The span to report errors with: the node's own,
   *   with any path it inherits filled in, or `null` if it has none.
   * @param {?FlanSpan} testSpan The test node's span, likewise, at which an
   *   error about the test's value is located: all of the test's text,
   *   whatever the test is (a whole block, not its result).
   */
  constructor(test, thenBranch, elseBranch, span, testSpan) {
    this.#test     = test;
    this.#then     = thenBranch;
    this.#else     = elseBranch;
    this.#span     = span;
    this.#testSpan = testSpan;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {?FlanSpan} The span an error about this `if` carries (that it
   * produces `void` where one is required), or `null` if it has none.
   */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates the test in the given frame, then the branch it chooses. An
   * error in the test or the branch is that expression's own; a test which
   * produces `void`, or a value other than a `boolean`, is an error located
   * at the test, by the test node's span.
   *
   * @param {ExecFrame} frame The activation frame.
   * @returns {?BaseFabricValue} What the chosen branch produces, or `null`
   *   if it produces `void` (or the test is `false` and there is no
   *   `else`).
   * @throws {FlanRuntimeError} Thrown if the test or the chosen branch
   *   fails, or the test is not a `boolean`.
   */
  evaluateElseNull(frame) {
    try {
      const value = this.#test.evaluateElseNull(frame);

      if (!(value instanceof FabricBoolean)) {
        throw FlanRuntimeError.withSpan((value === null)
          ? FlanRuntimeError.voidFor(IfExec.#TEST_USE)
          : FlanRuntimeError.partWrongClass(
            IfExec.#TEST_PART, 'Boolean', value.className),
        this.#testSpan);
      }

      if (value.value) {
        return this.#then.evaluateElseNull(frame);
      }

      return (this.#else === null)
        ? null
        : this.#else.evaluateElseNull(frame);
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, this.#span);
    }
  }

  //
  // Static members
  //

  /** @type {string} The test's name, for a type error. */
  static #TEST_PART = 'if test';

  /** @type {string} What the test's value is for, for the `void` error. */
  static #TEST_USE = 'an if test';

  static {
    Object.freeze(this);
  }
}
