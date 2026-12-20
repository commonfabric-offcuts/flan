import { FabricSymbol } from '@this/data-model';
import { FormatLimits } from '@this/util';

/**
 * This implementation's FVJ1 guarantees (the manual's `fvj1.md`,
 * "Implementation guarantees"): how large a value it guarantees to encode
 * and decode, by the measures section 12 of the wire-format specification
 * names, each at the specification's floor. Past one of these the
 * implementation may still handle a value; only depth and a symbol's length
 * are limits the reader and writer check, the very figures
 * `FormatLimits.MAX_DEPTH` and `FabricSymbol.MAX_LENGTH` (a symbol's length
 * being the format's limit as well as its floor). The specification measures a
 * record's key apart from a symbol's, at the same figure; a record's keys are
 * symbols here, so {@link #SYMBOL_LENGTH} is for both.
 * `core:implementation`'s `limits` serves these as its `fvj1` record.
 */
export class Fvj1Guarantees {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {number} The length of an array, its holes counted, in elements:
   * 2^24.
   */
  static ARRAY_LENGTH = 2 ** 24;

  /** @type {number} The length of a `blob`, in bytes: 2^24. */
  static BLOB_LENGTH = 2 ** 24;

  /**
   * @type {number} The size of an `int`, in bits of its minimal
   * two's-complement state: 2^19 (2^16 bytes), within `FabricInt.MAX_BITS`
   * (a state of that many bits has a magnitude of one bit fewer).
   */
  static INT_BITS = 2 ** 19;

  /**
   * @type {number} The depth, in containers: 2^9, the limit the reader and
   * writer check (`FormatLimits.MAX_DEPTH`).
   */
  static NESTING_DEPTH = FormatLimits.MAX_DEPTH;

  /**
   * @type {number} The properties of a record, a type's state included:
   * 2^14.
   */
  static RECORD_PROPERTIES = 2 ** 14;

  /** @type {number} The length of a string, in code points: 2^24. */
  static STRING_LENGTH = 2 ** 24;

  /**
   * @type {number} The length of a symbol, in code points: 2^10, which is
   * also the format's limit, and the data model's (`FabricSymbol.MAX_LENGTH`).
   */
  static SYMBOL_LENGTH = FabricSymbol.MAX_LENGTH;

  static {
    Object.freeze(this);
  }
}
