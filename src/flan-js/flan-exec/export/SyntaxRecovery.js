import { FabricInt, FabricString } from '@this/data-model';
import { FlanArgError, FlanSyntaxError } from '@this/error';

import { Vat } from '#x/Vat';

/** @typedef {import('@this/data-model').FabricFunction} FabricFunction */
/** @typedef {import('@this/data-model').FabricRecord} FabricRecord */

/**
 * The finding of more than one syntax error in a text, for a host which reports
 * all that is wrong with a program. A parser stops at the first. The system
 * module `sys:syntaxRecovery` gives the text to parse next after each, and says
 * which are to be reported.
 */
export class SyntaxRecovery {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Finds the syntax errors in a text after its first.
   *
   * @param {Vat} vat A vat to evaluate the system module in.
   * @param {string} text The text.
   * @param {FlanSyntaxError} first Its first syntax error.
   * @param {(text: string) => *} parse Function which parses a text as this one
   *   was. It throws the first syntax error, but nothing for what else is
   *   wrong with a text which can be parsed.
   * @returns {Array<FlanSyntaxError>} The errors, in order.
   */
  static laterErrorsOf(vat, text, first, parse) {
    if (!(vat instanceof Vat)) {
      throw FlanArgError.mustBe('vat', 'Vat');
    } else if (!(first instanceof FlanSyntaxError)) {
      throw FlanArgError.mustBe('first', 'FlanSyntaxError');
    }

    const recoveryOf = /** @type {FabricFunction} */ (
      vat.systemModule('syntaxRecovery').getElseNull('recoveryOf'));
    const after      = /** @type {FabricFunction} */ (
      recoveryOf.call([FabricString.from(text)]));
    const result     = [];

    for (let error = first; ; /*empty*/) {
      const next = /** @type {FabricRecord} */ (after.call([
        FabricInt.from(/** @type {number} */ (error.line)),
        FabricInt.from(/** @type {number} */ (error.column)),
        FabricString.from(error.catalogMessage)
      ]));
      const left = /** @type {?FabricString} */ (next.getElseNull('text'));

      if ((error !== first)
          && /** @type {*} */ (next.getElseNull('isReported')).value) {
        result.push(error);
      }

      const found = (left === null)
        ? null
        : SyntaxRecovery.#errorElseNull(left.value, parse);

      if (found === null) {
        return result;
      }

      error = found;
    }
  }

  /**
   * Gets the first syntax error of a text.
   *
   * @param {string} text The text.
   * @param {(text: string) => *} parse As in {@link #laterErrorsOf}.
   * @returns {?FlanSyntaxError} The error, or `null` if it has none, or if it
   *   nests too deep for the engine to parse it that far.
   */
  static #errorElseNull(text, parse) {
    try {
      parse(text);
    } catch (e) {
      if (e instanceof FlanSyntaxError) {
        return e;
      } else if (!(e instanceof RangeError)) {
        throw e;
      }
    }

    return null;
  }

  static {
    Object.freeze(this);
  }
}
