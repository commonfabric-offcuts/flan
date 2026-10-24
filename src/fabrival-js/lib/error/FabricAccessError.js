import { FabricError } from '#x/error/FabricError';


/**
 * Error reported when an expression cannot be evaluated against a value: a
 * key or index that does not exist, or a getter the value does not support.
 */
export class FabricAccessError extends FabricError {
  // @defaultConstructor

  //
  // Static members
  //

  static {
    Object.freeze(this);
  }
}
