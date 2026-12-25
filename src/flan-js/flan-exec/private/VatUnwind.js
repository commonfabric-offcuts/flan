/**
 * What is thrown through the code of a vat which has ended while it was in the
 * middle of a call into another vat (see `VatSides.call()`): none of that code
 * may run again, so this is nothing which a `catch` or a `finally` in it takes
 * (see `ErrorValues.endsVat()`). It goes no further than the call into the
 * ended vat, which gives its caller what the caller is to have.
 */
export class VatUnwind {
  /** Constructs an instance. */
  constructor() {
    Object.freeze(this);
  }

  static {
    Object.freeze(this);
  }
}
