import { FlanArgError } from '@this/error';

import { AstWalk } from '#p/AstWalk';
import { Block } from '#x/Block';
import { FreeVariables } from '#x/FreeVariables';
import { Loop } from '#x/Loop';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */
/** @typedef {import('#x/FreeVariables').FlanNode} FlanNode */

/**
 * @typedef {{
 *   word: string,
 *   path: ?ReadonlyArray<string|number>,
 *   span: ?FlanSpan
 * }} LoopBreakProblem
 * An unnamed `break` or `continue` which no loop in its own function
 * encloses: `word`, which one; `path`, the steps from the root to the
 * function it is in (as an AST error's path is written; `null` only within
 * the check, while only finding, before a second walk says where); and
 * `span`, the span of the reference to the loop's breaker, or of the
 * nearest node around it with one, or `null`.
 */

/**
 * The check that an unnamed `break` or `continue` refers only to a loop in
 * its own function (see the manual's Flan page, "while"): its scope stops
 * at a function's boundary. A `while` binds its breakers under the names
 * `break break` and `break continue`, which no program text can write as
 * a name, so a function which refers to one of them free reaches for a loop
 * outside itself. The parser refuses that as it reads (`break` or
 * `continue` with no loop in its function); this check is how a tree read
 * from data is held to the same rule.
 */
export class LoopBreaks {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {string} The breaker name a `while`'s outer block binds. */
  static #BREAK_BREAK = Block.breakerNameOf(Loop.BREAK_KEYWORD);

  /** @type {string} The breaker name a `while`'s inner block binds. */
  static #BREAK_CONTINUE = Block.breakerNameOf(Loop.CONTINUE_KEYWORD);

  /**
   * Finds the first function in a tree, depth first in each node's field
   * order, which refers to a loop's breaker outside itself.
   *
   * @param {FlanNode} root The tree's root.
   * @returns {?LoopBreakProblem} The first such, or `null` if none.
   */
  static firstOf(root) {
    if (typeof root?.kind !== 'string') {
      throw FlanArgError.mustBe('root', 'a node of a parsed program');
    }

    // Find, making no paths for an error's sake (and keeping no names in
    // scope, which nothing here needs); then, only if something is found,
    // walk again with paths, to say where.
    return (LoopBreaks.#find(root, null) === null)
      ? null
      : LoopBreaks.#find(root, []);
  }

  /**
   * Composes the message for a problem, without its location, as the
   * manual's errors page catalogs it.
   *
   * @param {LoopBreakProblem} found The problem.
   * @returns {string} The message.
   */
  static messageOf(found) {
    return `Cannot use \`${found.word}\` here: no loop encloses it in this `
      + 'function.';
  }

  /**
   * Walks a tree for the first `break` or `continue` with no loop around it
   * in its function.
   *
   * @param {FlanNode} root The tree's root.
   * @param {?Array<string|number>} path The root's path (`[]`) when saying
   *   where, or `null` when only finding.
   * @returns {?LoopBreakProblem} The first such, or `null` if none.
   */
  static #find(root, path) {
    return AstWalk.firstOf(root, path, null, null,
      (node, at, shadow_unused, span) => (node.kind === 'function')
        ? LoopBreaks.#checkFunction(node, at, span)
        : null);
  }

  /**
   * Checks one function.
   *
   * @param {FlanNode} node The function.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while
   *   only finding.
   * @param {?FlanSpan} span The nearest span around it, its own included.
   * @returns {?LoopBreakProblem} The problem, or `null` if none.
   */
  static #checkFunction(node, path, span) {
    for (const ref of FreeVariables.occurrencesOf(node)) {
      if (ref.name === LoopBreaks.#BREAK_BREAK) {
        return { word: Loop.BREAK_KEYWORD, path, span: ref.span ?? span };
      } else if (ref.name === LoopBreaks.#BREAK_CONTINUE) {
        return { word: Loop.CONTINUE_KEYWORD, path, span: ref.span ?? span };
      }
    }

    return null;
  }

  static {
    Object.freeze(this);
  }
}
