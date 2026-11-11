import { FabrivalError } from '@this/error';

/**
 * Recognizer of the engine's own stack-overflow error: what a JS engine
 * throws when a call would pass its bound on the call stack. Nothing about
 * that error is fixed by the language. V8 (Node, Chromium) and
 * JavaScriptCore throw a `RangeError`, and SpiderMonkey an `InternalError`,
 * each with a message of its own. V8 also reports a stack too short to
 * parse or compile a regular expression, which it does when one is first
 * used (and again when it optimizes one), as a `SyntaxError` naming the
 * expression, with one of several endings. So the error is recognized by
 * comparing it with samples the engine makes itself: on first need, this
 * class overflows the stack on purpose and keeps the error it gets, and on
 * the way back up compiles a fresh regular expression at each frame until
 * one compiles, keeping the first error, if any, that is not the overflow
 * itself. An error is the engine's overflow if it has the same prototype
 * and message as the first sample; or the same prototype as the second and
 * a message which begins as that one's does, up to the expression it
 * names. That is, any failure to compile a regular expression counts: every
 * expression this project compiles is fixed and valid, so that a failure
 * to compile one can only be the engine running out of room for it.
 */
export class StackOverflow {
  //
  // Static members
  //

  /**
   * @type {?{ overflow: Error, regExp: ?Error }} The samples, once made in
   * full (see {@link #sample}).
   */
  static #samples = null;

  /**
   * Gets what to throw for something caught: the given error, made now, if
   * it is the engine's stack overflow (as {@link #isOverflow} recognizes
   * it), or else the thing itself. For the outermost entry points of the
   * recursive traversals (the readers, writers, hashing, comparison, and the
   * language runtime), as a backstop for a caller that leaves them less of
   * the stack than a value within `BaseFabricValue.MAX_DEPTH` needs; each
   * catches what its traversal throws (`catch (e) { throw
   * StackOverflow.translate(e, ...) }`), which costs nothing on the way to
   * a result.
   *
   * @param {*} thrown What was caught.
   * @param {() => Error} makeError Makes the error for an overflow.
   * @returns {*} What to throw.
   */
  static translate(thrown, makeError) {
    return StackOverflow.isOverflow(thrown) ? makeError() : thrown;
  }

  /**
   * Indicates whether a thrown thing is the engine's stack-overflow error.
   * This project's own errors never are, and are told apart without making
   * the samples.
   *
   * @param {*} error The thrown thing.
   * @returns {boolean} `true` iff it is the engine's stack overflow.
   */
  static isOverflow(error) {
    if (!(error instanceof Error) || (error instanceof FabrivalError)) {
      return false;
    }

    const { overflow, regExp } =
      StackOverflow.#samples ?? StackOverflow.#sample();
    const proto   = Object.getPrototypeOf(error);
    const message = error.message;

    if ((proto === Object.getPrototypeOf(overflow))
        && (message === overflow.message)) {
      return true;
    } else if ((regExp === null) || (proto !== Object.getPrototypeOf(regExp))) {
      return false;
    }

    // The sample's message names its expression after a `/`.
    const sample = regExp.message;
    const prefix = sample.slice(0, sample.indexOf('/') + 1);

    return (prefix !== '') && message.startsWith(prefix);
  }

  /**
   * Overflows the stack on purpose, to sample the engine's errors (see the
   * class comment). The samples are kept for every later call once they are
   * made in full, which is once a regular expression has compiled on the
   * way back up (or failed to compile with an error of its own). Called
   * with so little of the stack left that none can, this returns what it
   * has (the overflow, at least) for the one call, and the samples are
   * made again next time.
   *
   * @returns {{ overflow: Error, regExp: ?Error }} The samples: the overflow
   *   itself, and the error a regular expression fails to compile with when
   *   the stack is too short, or `null` if none did.
   */
  static #sample() {
    /** @type {?Error} */
    let overflow = null;
    /** @type {?Error} */
    let regExp   = null;
    let done     = false;
    let count    = 0;

    const dive = () => {
      try {
        dive();
      } catch (e) {
        overflow ??= /** @type {Error} */ (e);

        if (!done) {
          try {
            // A fresh expression each time, so that none is compiled yet.
            new RegExp(`x(?:a|b${count++})*y`).test('xaby');
            done = true;
          } catch (e2) {
            if (Object.getPrototypeOf(e2) !== Object.getPrototypeOf(overflow)) {
              regExp = /** @type {Error} */ (e2);
              done   = true;
            }
          }
        }

        throw e;
      }
    };

    try {
      dive();
    } catch (e) {
      // With so little of the stack left that `dive()` could not even be
      // called, this is the overflow.
      overflow ??= /** @type {Error} */ (e);
    }

    const result = Object.freeze({
      overflow: /** @type {Error} */ (overflow),
      regExp
    });

    if (done) {
      StackOverflow.#samples = result;
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
