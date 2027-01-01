import { AstWalk } from '#p/AstWalk';
import { NameScope } from '#p/NameScope';
import { Block } from '#x/Block';
import { VarId } from '#x/VarId';

/** @typedef {import('#x/FreeVariables').FlanNode} FlanNode */
/** @typedef {import('#x/Function').Function} FunctionNode */
/** @typedef {import('#x/VarRef').VarRef} VarRef */

/**
 * The check of an AST given as data that it has the ids of what the language
 * makes only where the AST of a text does:
 *
 * * It refers to the breaker of a `return`, a `break`, or a `continue` only as
 *   the target of a call of `break`; and to that of a `return`, from the
 *   function whose block that is. Whether a `break` or `continue` has a loop is
 *   for `LoopBreaks`, as it is in a program's text.
 * * It declares an emit function only as the first argument of a function which
 *   is a program's body, and that function is of the form which a top-level
 *   program's is.
 */
export class VarIdUses {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {ReadonlySet<import('#x/VarId').Id>} The ids of the breakers which
   * only a call of `break` may refer to.
   */
  static #CALLED_IDS = new Set([VarId.BREAK, VarId.CONTINUE, VarId.RETURN]);

  /** @type {string} The message for a misplaced emit function. */
  static #MISPLACED_EMIT = 'Cannot declare an emit function except as the '
    + 'first argument of a top-level program\'s function.';

  /** @type {string} The message for a function with one of another form. */
  static #TOP_LEVEL_FORM = 'A top-level program\'s function has one or two '
    + 'arguments, each `@required` with no `guard`, no `resultGuard`, and a '
    + '`Block` as its `expr`.';

  /**
   * Finds the first node in a tree which breaks a rule, depth first in each
   * node's field order.
   *
   * @param {FlanNode} root The tree's root.
   * @returns {?{ message: string, path: ReadonlyArray<string|number> }} What is
   *   wrong, and where; or `null` if nothing is.
   */
  static firstOf(root) {
    // Find, making no paths for an error's sake; then, only if something is
    // found, walk again with paths, to say where.
    return (VarIdUses.#find(root, null) === null)
      ? null
      : VarIdUses.#find(root, []);
  }

  /**
   * Does the work of {@link #firstOf}.
   *
   * @param {FlanNode} root The tree's root.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while only
   *   finding.
   * @returns {*} What {@link #firstOf} gives, with a `null` path while only
   *   finding.
   */
  static #find(root, path) {
    // The references which are the targets of calls of `break`. A call is
    // visited before its target.
    /** @type {WeakSet<VarRef>} */
    const targets = new WeakSet();
    // The function which may be a top-level program's: the program's, or what
    // is read by itself.
    const top     = (root.kind === 'program') ? root.body : root;

    return AstWalk.firstOf(root, path, new NameScope(null), null,
      (node, at, inScope) => {
        if ((node.kind === 'call') && (node.name === Block.BREAK_METHOD)) {
          targets.add(node.target);
          return null;
        } else if (node.kind === 'function') {
          return VarIdUses.#problemOfArgs(node, at, node === top);
        } else if ((node.kind === 'try')
            && (node.catchArg !== null) && (node.catchArg.id === VarId.EMIT)) {
          return {
            message: VarIdUses.#MISPLACED_EMIT,
            path:    AstWalk.step(at, 'catchArg')
          };
        } else if ((node.kind !== 'varRef')
            || !VarIdUses.#CALLED_IDS.has(node.id)) {
          return null;
        }

        const { id } = node;

        if (!targets.has(node)) {
          return {
            message: `Cannot use the breaker of a \`${id.role}\` except to call `
              + 'its `break`.',
            path: at
          };
        }

        const scope = /** @type {NameScope} */ (inScope);

        return ((id === VarId.RETURN) && (scope.bindingOf(id) !== 'breaker'))
          ? {
            message: 'Cannot use `return` here: no block which it ends '
              + 'encloses it in this function.',
            path: at
          }
          : null;
      });
  }

  /**
   * Finds what is wrong with a function's declaration of an emit function.
   *
   * @param {FunctionNode} node The function.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while only
   *   finding.
   * @param {boolean} isTop Whether it may be a top-level program's.
   * @returns {*} The problem, as {@link #find} gives one, or `null` if nothing
   *   is.
   */
  static #problemOfArgs(node, path, isTop) {
    const at = node.args.findIndex(
      ({ id }, i) => (id === VarId.EMIT) && !(isTop && (i === 0)));

    if (at !== -1) {
      return {
        message: VarIdUses.#MISPLACED_EMIT,
        path:    AstWalk.step(path, 'args', at)
      };
    }

    return (!node.isTopLevelProgram
        || ((node.args.length <= 2) && (node.resultGuard === null)
          && node.args.every(
            (a) => (a.argKind === 'required') && (a.guard === null))
          && (node.expr.kind === 'block')))
      ? null
      : { message: VarIdUses.#TOP_LEVEL_FORM, path };
  }

  static {
    Object.freeze(this);
  }
}
