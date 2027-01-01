import { AstWalk } from '#p/AstWalk';
import { NameScope } from '#p/NameScope';
import { Block } from '#x/Block';
import { VarId } from '#x/VarId';

/** @typedef {import('#x/FreeVariables').FlanNode} FlanNode */
/** @typedef {import('#x/VarRef').VarRef} VarRef */

/**
 * The check of an AST given as data that it refers to the breaker of a
 * `return`, a `break`, or a `continue` only as the text of one does: as the
 * target of a call of `break`; and for a `return`, from the function whose
 * block that is. Whether a `break` or `continue` has a loop is for
 * `LoopBreaks`, as it is in a program's text.
 */
export class EscapeTargets {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {ReadonlySet<import('#x/VarId').Id>} The ids which this is of. */
  static #IDS = new Set([VarId.BREAK, VarId.CONTINUE, VarId.RETURN]);

  /**
   * Finds the first reference in a tree which breaks the rule, depth first in
   * each node's field order.
   *
   * @param {FlanNode} root The tree's root.
   * @returns {?{ message: string, path: ReadonlyArray<string|number> }} What is
   *   wrong, and where; or `null` if nothing is.
   */
  static firstOf(root) {
    // Find, making no paths for an error's sake; then, only if something is
    // found, walk again with paths, to say where.
    return (EscapeTargets.#find(root, null) === null)
      ? null
      : EscapeTargets.#find(root, []);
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

    return AstWalk.firstOf(root, path, new NameScope(null), null,
      (node, at, inScope) => {
        if ((node.kind === 'call') && (node.name === Block.BREAK_METHOD)) {
          targets.add(node.target);
          return null;
        } else if ((node.kind !== 'varRef')
            || !EscapeTargets.#IDS.has(node.id)) {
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

  static {
    Object.freeze(this);
  }
}
