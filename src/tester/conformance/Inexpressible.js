/**
 * Error thrown by `CaseUpdater` when an observation cannot be written as an
 * expectation. It adds nothing to `Error`, and exists so that a `catch` can
 * tell it apart with `instanceof`.
 */
export class Inexpressible extends Error {
  static {
    Object.freeze(this);
  }
}
