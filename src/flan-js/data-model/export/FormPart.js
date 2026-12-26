import { FlanRuntimeError } from '@this/error';

import { BaseFabricValue } from '#x/BaseFabricValue';

/**
 * What the parts of the value forms take: a `quant`'s unit, a pickle's tag, and
 * so on. The intrinsics object's methods which make such a value check what
 * they are given by this, and so does the parser, for a part which is a literal
 * (see the manual on literals of which no value can be made).
 */
export class FormPart {
  //
  // Static members
  //

  /**
   * @type {ReadonlyMap<string, ReadonlyArray<string>>} The names of the types
   * which each part may be of, by what an error calls the part.
   */
  static #TYPES = new Map([
    ['hash payload', ['blob']],
    ['hash tag',     ['symbol']],
    ['message name', ['symbol']],
    ['pickle tag',   ['symbol']],
    ['quant unit',   ['symbol']],
    ['quant value',  ['int', 'float']]
  ]);

  /**
   * Checks that a value is of a type which a part may be of.
   *
   * @param {string} part What an error calls the part, such as `quant unit`.
   * @param {BaseFabricValue} value The value.
   * @throws {FlanRuntimeError} Thrown if it is not.
   */
  static check(part, value) {
    const types = /** @type {ReadonlyArray<string>} */ (
      FormPart.#TYPES.get(part));

    if (!types.includes(value.typeName)) {
      throw FlanRuntimeError.partWrongClass(part,
        types.map((name) => BaseFabricValue.classNameForType(name)),
        value.className);
    }
  }

  static {
    Object.freeze(this);
  }
}
