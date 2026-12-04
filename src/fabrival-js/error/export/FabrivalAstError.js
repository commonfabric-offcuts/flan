import { FabrivalError } from '#x/FabrivalError';

/**
 * Error reported when a value given as a Flan AST is not one: a node of an
 * unknown type, a field missing or of the wrong form, and so on, per the
 * manual's page on Flan AST types. It is the AST counterpart of
 * `FabrivalSyntaxError`: a problem with a program as given, found before it
 * runs. Each message begins with where in the tree the problem is,
 * ``At `<path>`: `` (or `At the root: `). The factories which compose the
 * messages live with the code which finds the problems, in `flan-ast`'s
 * `FlanAstErrors`.
 */
export class FabrivalAstError extends FabrivalError {
  // @defaultConstructor

  //
  // Static members
  //

  /** @override */
  static NAME = 'FabrivalAstError';

  static {
    Object.freeze(this);
  }
}
