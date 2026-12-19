import {
  FlanRuntimeError, FlanSyntaxError, ProblemCatalog
} from '@this/error';

/**
 * @typedef {{ abortFromInterrupt: () => void }} InterruptibleReadTarget
 * A stream or reader closed if a crash or `Ctrl-C` stops a read partway.
 */

/**
 * Tracks rewindable streams and format readers whose read or mutation methods
 * are currently on the call stack during a REPL entry, so {@link #finish}
 * closes every affected stream and reader if a vat-ending crash or `Ctrl-C`
 * stops the entry partway through. When no REPL entry is running (`#depth ===
 * 0`), {@link #active} is `false`.
 */
export class ActiveReads {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {number} Nesting depth of active tracked REPL evaluations. */
  static #depth = 0;

  /** @type {boolean} Whether {@link #finish} is currently aborting reads. */
  static #aborting = false;

  /** @type {Array<InterruptibleReadTarget>} Active read targets, LIFO. */
  static #stack = [];

  /** @returns {boolean} Whether {@link #finish} is currently aborting reads. */
  static get aborting() {
    return ActiveReads.#aborting;
  }

  /** @returns {boolean} Whether a tracked REPL session is evaluating. */
  static get active() {
    return ActiveReads.#depth > 0;
  }

  /**
   * Begins tracking and returns the stack mark for {@link #finish}.
   *
   * @returns {number} The stack mark.
   */
  static begin() {
    ActiveReads.#depth++;

    return ActiveReads.#stack.length;
  }

  /**
   * Ends tracking for an entry, aborting any targets still above `mark`.
   *
   * @param {number} mark The mark from {@link #begin}.
   */
  static finish(mark) {
    if (ActiveReads.#stack.length > mark) {
      const prev = ActiveReads.#aborting;

      ActiveReads.#aborting = true;

      try {
        while (ActiveReads.#stack.length > mark) {
          const target = /** @type {InterruptibleReadTarget} */ (
            ActiveReads.#stack.pop());

          try {
            target.abortFromInterrupt();
          } catch {
            // Keep aborting remaining targets.
          }
        }
      } finally {
        ActiveReads.#aborting = prev;
        ActiveReads.#depth--;
      }

      return;
    }

    ActiveReads.#depth--;
  }

  /**
   * Runs `fn` with `target` recorded as active, popping on normal return or
   * an ordinary catchable Flan error and leaving it on the stack otherwise.
   *
   * @template T
   * @param {InterruptibleReadTarget} target The stream or reader.
   * @param {() => T} fn The operation.
   * @returns {T} What `fn` returns.
   */
  static run(target, fn) {
    const idx = ActiveReads.#stack.length;

    ActiveReads.#stack.push(target);

    try {
      const result = fn();

      ActiveReads.#stack.length = idx;

      return result;
    } catch (e) {
      if (ActiveReads.#isOrdinaryError(e)) {
        ActiveReads.#stack.length = idx;
      }

      throw e;
    }
  }

  /**
   * @param {*} error The thrown value.
   * @returns {boolean} `true` for a catchable Flan error.
   */
  static #isOrdinaryError(error) {
    if (error instanceof FlanRuntimeError) {
      return (error.problem === null)
        || !ProblemCatalog.endsRun(error.problem.name);
    }

    return (error instanceof FlanSyntaxError) && !error.endsRun;
  }

  static {
    Object.freeze(this);
  }
}
