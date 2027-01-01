import { Fvj1Guarantees } from '@this/codec-fvj1';
import {
  BaseFabricValue, FabricArray, FabricBlob, FabricInt, FabricRecord,
  FabricString, FabricSymbol
} from '@this/data-model';
import { FormatLimits, StringUtil } from '@this/util';

import { BUILD_INFO } from '#generated/build';

/**
 * The namespace `core:implementation` (see the manual's page on it): what this
 * implementation states of itself, as values a program can read, the same in
 * every vat.
 *
 * * `build`: a record of this build's `name` (`"flan-js"`) and `version`
 *   (the umbrella package's), both strings.
 * * `limits`: a record of this implementation's limits (the manual's
 *   `limits.md`, "Limits of the JavaScript implementation"), each but `fvj1` an
 *   `int`, the figure the implementation enforces (past it, the run ends, as
 *   the manual's errors page states in "Errors which end the run") or, for
 *   `sourceNestingDepth` and `recursionDepth`, the figure it guarantees (past
 *   it, the engine may end the run). Each enforced figure is the very constant
 *   the implementation checks against. `fvj1` is a record of this
 *   implementation's FVJ1 guarantees (`Fvj1Guarantees`; the manual's `fvj1.md`,
 *   "Implementation guarantees"), each an `int`.
 */
export class FabricImplementation {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {number} The levels of nesting through the Flan expression
   * grammar which this implementation guarantees to parse and evaluate (the
   * manual's `limits.md`, "Nesting depth"), which the conformance suite
   * tests. Deeper may work; it is not checked.
   */
  static SOURCE_NESTING_DEPTH = 64;

  /**
   * @type {number} The depth of recursion, in calls of Flan functions from
   * a program's top level, which this implementation guarantees (the
   * manual's `limits.md`, "Recursion depth"), which the conformance suite
   * tests. Deeper may work; it is not checked.
   */
  static RECURSION_DEPTH = 256;

  /** @type {FabricRecord} The namespace, as `core:implementation` serves it. */
  static RECORD = new FabricRecord([
    ['build', new FabricRecord([
      ['name',    FabricString.from(BUILD_INFO.name)],
      ['version', FabricString.from(BUILD_INFO.version)]
    ])],
    ['limits', new FabricRecord([
      ['arrayLength',        FabricImplementation.#int(FabricArray.MAX_LENGTH)],
      ['blobLength',         FabricImplementation.#int(FabricBlob.MAX_LENGTH)],
      ['comparisonDepth',
        FabricImplementation.#int(BaseFabricValue.MAX_EQUALS_DEPTH)],
      ['fvj1', new FabricRecord([
        ['arrayLength',
          FabricImplementation.#int(Fvj1Guarantees.ARRAY_LENGTH)],
        ['blobLength',
          FabricImplementation.#int(Fvj1Guarantees.BLOB_LENGTH)],
        ['intBits',
          FabricImplementation.#int(Fvj1Guarantees.INT_BITS)],
        ['nestingDepth',
          FabricImplementation.#int(Fvj1Guarantees.NESTING_DEPTH)],
        ['recordProperties',
          FabricImplementation.#int(Fvj1Guarantees.RECORD_PROPERTIES)],
        ['stringLength',
          FabricImplementation.#int(Fvj1Guarantees.STRING_LENGTH)],
        ['symbolLength',
          FabricImplementation.#int(Fvj1Guarantees.SYMBOL_LENGTH)]
      ])],
      ['intBits',            FabricImplementation.#int(FabricInt.MAX_BITS)],
      ['nestingDepth',       FabricImplementation.#int(FormatLimits.MAX_DEPTH)],
      ['recursionDepth',
        FabricImplementation.#int(FabricImplementation.RECURSION_DEPTH)],
      ['sourceNestingDepth',
        FabricImplementation.#int(FabricImplementation.SOURCE_NESTING_DEPTH)],
      ['stringLength',       FabricImplementation.#int(StringUtil.MAX_LENGTH)],
      ['symbolLength',       FabricImplementation.#int(FabricSymbol.MAX_LENGTH)]
    ])]
  ]);

  /**
   * Makes an `int` of a figure.
   *
   * @param {number} figure The figure.
   * @returns {FabricInt} The `int`.
   */
  static #int(figure) {
    return new FabricInt(BigInt(figure));
  }

  static {
    Object.freeze(this);
  }
}
