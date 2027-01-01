import { FreeVariables } from '#x/FreeVariables';
import { LoopBreaks } from '#x/LoopBreaks';
import { OwnDeclarationUses } from '#x/OwnDeclarationUses';
import { VarId } from '#x/VarId';

/** @typedef {import('#x/FreeVariables').FlanNode} FlanNode */
/** @typedef {import('#x/VarRef').VarRef} VarRef */

/**
 * The check that something binds every variable which a program or expression
 * refers to, a `block`'s breaker included. Some references which nothing binds
 * are errors which {@link LoopBreaks} or {@link OwnDeclarationUses} finds. This
 * leaves out those, so that each mistake is reported just once.
 */
export class UnboundNames {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Finds the variables which nothing binds. What the program runs in binds no
   * breaker.
   *
   * @param {FlanNode} root The root of the program or expression.
   * @param {(name: string) => boolean} isBound Function which tells whether
   *   what the program runs in binds a name.
   * @returns {Array<VarRef>} The first occurrence of each which is not one of
   *   those other errors, in order (as {@link FreeVariables.occurrencesOf}
   *   gives them).
   */
  static allOf(root, isBound) {
    const unboundOf = (/** @type {?Set<FlanNode>} */ except) =>
      FreeVariables.occurrencesOf(root, except)
        .filter(({ id }) => (id instanceof VarId) || !isBound(id));

    const found = unboundOf(null);

    if (found.length === 0) {
      return found;
    }

    /** @type {Set<FlanNode>} */
    const others = new Set([
      ...LoopBreaks.allOf(root), ...OwnDeclarationUses.allOf(root)
    ].map(({ node }) => node));

    // A name whose first occurrence is another error may have a later one which
    // is not.
    return found.some((variable) => others.has(variable))
      ? unboundOf(others)
      : found;
  }

  static {
    Object.freeze(this);
  }
}
