import {
  BaseFabricValue, FabricArray, FabricInt, FabricRecord, FabricString
} from '@this/data-model';
import { FormatLimits, StringUtil } from '@this/util';

import { BUILD_INFO } from '#generated/build';

/**
 * The namespace `core:implementation` (see the manual's runtime chapter):
 * what this implementation says of itself, as values a program can read,
 * the same in every vat.
 *
 * * `build`: a record of this build's `name` (`"flan-js"`) and `version`
 *   (the umbrella package's), both strings.
 * * `limits`: a record of this implementation's limits (the manual's
 *   `limits.md`, "Limits of this implementation"), each an `int`, each the
 *   figure the implementation enforces (past it, the run ends, as the
 *   manual's errors as values says) or, for `sourceNestingDepth` and
 *   `recursionDepth`, the figure it guarantees (past it, the engine may end
 *   the run). Each enforced figure is the very constant the implementation
 *   checks against.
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
  static SOURCE_NESTING_DEPTH = 256;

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
      ['comparisonDepth',
        FabricImplementation.#int(BaseFabricValue.MAX_EQUALS_DEPTH)],
      ['intBits',            FabricImplementation.#int(FabricInt.MAX_BITS)],
      ['nestingDepth',       FabricImplementation.#int(FormatLimits.MAX_DEPTH)],
      ['recursionDepth',
        FabricImplementation.#int(FabricImplementation.RECURSION_DEPTH)],
      ['sourceNestingDepth',
        FabricImplementation.#int(FabricImplementation.SOURCE_NESTING_DEPTH)],
      ['stringLength',       FabricImplementation.#int(StringUtil.MAX_LENGTH)]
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
