import { FlanArgError } from '@this/error';
import { IdentifierUtil } from '@this/text-syntax';

import { AstWalk } from '#p/AstWalk';
import { NameScope } from '#p/NameScope';
import { Block } from '#x/Block';
import { Loop } from '#x/Loop';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */
/** @typedef {import('#x/FreeVariables').FlanNode} FlanNode */
/** @typedef {import('#x/VarRef').VarRef} VarRef */

/**
 * @typedef {{
 *   word: string,
 *   inFunction: boolean,
 *   blockName: ?string,
 *   node: VarRef,
 *   path: ?ReadonlyArray<string|number>,
 *   span: ?FlanSpan
 * }} LoopBreakProblem
 * An unnamed `break` or `continue` which no loop in its own function
 * encloses: `word`, which one; `inFunction`, whether a loop outside its
 * function encloses it (which it cannot reach); `blockName`, for a `break`
 * with no loop around it at all whose value is just the name of a `block`
 * around it, that name, and otherwise `null`; `node`, the reference to the
 * loop's breaker; `path`, the steps from the root to that (as an AST error's
 * path is written; `null` only within the check, while only finding, before a
 * second walk says where); and `span`, the span of that reference, or of
 * the nearest node around it with one, or `null`.
 */

/**
 * The check that an unnamed `break` or `continue` refers to a loop, and only
 * to a loop in its own function (see the manual's page on blocks, "while"): its
 * scope stops at a function's boundary. A `while` binds its breakers under the
 * names `break break` and `break continue`, and `break` and `continue` refer to
 * them by those names; a reference which no loop's breaker around it in its own
 * function binds is the error. A program may declare something else by such a
 * name (by `#ident(...)`), and a reference to that is not one to a loop. This
 * is the one place the rule is checked, for a tree parsed from text (the parser
 * builds the tree as written) and for one read from data alike.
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

  /** @type {ReadonlySet<string>} Both of those. */
  static #LOOP_NAMES =
    new Set([LoopBreaks.#BREAK_BREAK, LoopBreaks.#BREAK_CONTINUE]);

  /**
   * Finds the references in a tree, depth first in each node's field order, to
   * a loop's breaker which no loop in the function of each binds.
   *
   * @param {FlanNode} root The tree's root.
   * @returns {Array<LoopBreakProblem>} All of them, in order.
   */
  static allOf(root) {
    if (typeof root?.kind !== 'string') {
      throw FlanArgError.mustBe('root', 'a node of a parsed program');
    }

    // Find, making no paths for an error's sake; then, only if something is
    // found, walk again with paths, to say where.
    if (LoopBreaks.#walk(root, null, (problem) => problem) === null) {
      return [];
    }

    // A call's target is found with the call, which its message depends on, and
    // then by itself.
    /** @type {Map<VarRef, LoopBreakProblem>} */
    const found = new Map();

    LoopBreaks.#walk(root, [], (problem) => {
      if (!found.has(problem.node)) {
        found.set(problem.node, problem);
      }

      return null;
    });

    return [...found.values()];
  }

  /**
   * Finds the first of what {@link #allOf} does.
   *
   * @param {FlanNode} root The tree's root.
   * @returns {?LoopBreakProblem} The first, or `null` if there is none.
   */
  static firstOf(root) {
    return LoopBreaks.allOf(root)[0] ?? null;
  }

  /**
   * Composes the message for a problem, without its location, as the
   * manual's errors page catalogs it.
   *
   * @param {LoopBreakProblem} found The problem.
   * @returns {string} The message.
   */
  static messageOf(found) {
    const { word, inFunction, blockName } = found;

    if (inFunction) {
      return `Cannot use \`${word}\` here: no loop encloses it in this `
        + 'function.';
    }

    const hint = (blockName === null)
      ? ''
      : `; to break the block \`${blockName}\`, write `
        + `\`break ${blockName} <value>\` or \`break ${blockName}\``;

    return `Cannot use \`${word}\` outside a loop${hint}.`;
  }

  /**
   * Walks a tree for the references to a loop's breaker which no loop in the
   * function of each binds.
   *
   * @param {FlanNode} root The tree's root.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while
   *   only finding.
   * @param {(problem: LoopBreakProblem) => ?LoopBreakProblem} note Function
   *   called with each, which gives it back to end the walk with it, or `null`
   *   to go on.
   * @returns {?LoopBreakProblem} What `note` ended the walk with, or `null`.
   */
  static #walk(root, path, note) {
    return AstWalk.firstOf(root, path, new NameScope(null), null,
      (node, at, inScope, span) => {
        const names = /** @type {NameScope} */ (inScope);

        switch (node.kind) {
          case 'call': {
            const target = node.target;

            return LoopBreaks.#isLoopless(target, names)
              ? note(LoopBreaks.#problemOf(target,
                AstWalk.step(at, 'target'), span, names, node.args ?? []))
              : null;
          }

          case 'varRef': {
            return LoopBreaks.#isLoopless(node, names)
              ? note(LoopBreaks.#problemOf(node, at, span, names, []))
              : null;
          }

          default: {
            return null;
          }
        }
      });
  }

  /**
   * Indicates whether a node is a reference to a loop's breaker which no loop
   * in its function binds. One of the same name which refers to what a
   * declaration binds is not.
   *
   * @param {FlanNode} node The node.
   * @param {NameScope} names The names in scope.
   * @returns {boolean} `true` if so.
   */
  static #isLoopless(node, names) {
    if ((node.kind !== 'varRef') || !LoopBreaks.#isLoopName(node.name)) {
      return false;
    }

    const binding = names.bindingOf(node.name);

    return (binding === null) || (binding === 'outerBreaker');
  }

  /**
   * Indicates whether a name is that of a `block`, in whatever function.
   *
   * @param {string} name The name.
   * @param {NameScope} names The names in scope.
   * @returns {boolean} `true` if so.
   */
  static #isBlockName(name, names) {
    const binding = names.bindingOf(Block.breakerNameOf(name));

    return (binding === 'breaker') || (binding === 'outerBreaker');
  }

  /**
   * Indicates whether a name is one of a loop's breakers'.
   *
   * @param {string} name The name.
   * @returns {boolean} `true` if so.
   */
  static #isLoopName(name) {
    return LoopBreaks.#LOOP_NAMES.has(name);
  }

  /**
   * Makes the problem for a reference to a loop's breaker which no loop in its
   * function binds: the work of an error, done only once there is one.
   *
   * @param {VarRef} ref The reference.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null`.
   * @param {?FlanSpan} span The nearest span around it.
   * @param {NameScope} names The names in scope.
   * @param {ReadonlyArray<*>} args The arguments of the call of it, if it
   *   is called, or `[]`.
   * @returns {LoopBreakProblem} The problem.
   */
  static #problemOf(ref, path, span, names, args) {
    const inFunction = names.bindingOf(ref.name) !== null;
    const word       = (ref.name === LoopBreaks.#BREAK_BREAK)
      ? Loop.BREAK_KEYWORD
      : Loop.CONTINUE_KEYWORD;

    // With no loop around at all, a `break` whose value is just the name of
    // a `block` around it was probably meant to break that block.
    const value     = (args.length === 1) ? args[0] : null;
    const blockName = (!inFunction && (word === Loop.BREAK_KEYWORD)
        && (value?.kind === 'varRef')
        && IdentifierUtil.isIdentifier(value.name)
        && LoopBreaks.#isBlockName(value.name, names))
      ? value.name
      : null;

    return {
      word, inFunction, blockName, node: ref, path, span: ref.span ?? span
    };
  }

  static {
    Object.freeze(this);
  }
}
