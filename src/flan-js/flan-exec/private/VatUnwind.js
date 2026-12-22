/**
 * What is thrown through the code of a vat which has ended while it was in the
 * middle of a call into another vat (see `VatSides.call()`): none of that code
 * may run again, so this is nothing which a `catch` or a `finally` in it takes
 * (see `ErrorValues.endsVat()`). It goes no further than the call into the
 * ended vat, which gives its caller what the caller is to have.
 */
export class VatUnwind {
  /**
   * @type {*} What is on its way past the ended vat, to something further out:
   * a breaker's escape, or a failure of a vat which a host made itself; or
   * `null` for nothing.
   */
  passing;

  /**
   * Constructs an instance.
   *
   * @param {*} passing What is on its way past the ended vat, or `null` for
   *   nothing.
   */
  constructor(passing) {
    this.passing = passing;
    Object.freeze(this);
  }

  static {
    Object.freeze(this);
  }
}
