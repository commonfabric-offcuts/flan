import { FreeVariables } from '#x/FreeVariables';
import { LoopBreaks } from '#x/LoopBreaks';
import { OwnDeclarationUses } from '#x/OwnDeclarationUses';

/** @typedef {import('#x/FreeVariables').FlanNode} FlanNode */
/** @typedef {import('#x/VarRef').VarRef} VarRef */

/**
 * The check that something binds every name which a program or expression
 * refers to. Some references which nothing binds are errors which {@link
 * LoopBreaks} or {@link OwnDeclarationUses} finds. This leaves out those, so
 * that each mistake is reported just once.
 */
export class UnboundNames {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Finds the names which nothing binds.
   *
   * @param {FlanNode} root The root of the program or expression.
   * @param {(name: string) => boolean} isBound Function which tells whether
   *   what the program runs in binds a name.
   * @returns {Array<VarRef>} The first occurrence of each, in order (as {@link
   *   FreeVariables.occurrencesOf} gives them).
   */
  static allOf(root, isBound) {
    const found =
      FreeVariables.occurrencesOf(root).filter(({ name }) => !isBound(name));

    if (found.length === 0) {
      return found;
    }

    /** @type {Set<FlanNode>} */
    const others = new Set([
      ...LoopBreaks.allOf(root), ...OwnDeclarationUses.allOf(root)
    ].map(({ node }) => node));

    return found.filter((variable) => !others.has(variable));
  }

  static {
    Object.freeze(this);
  }
}
