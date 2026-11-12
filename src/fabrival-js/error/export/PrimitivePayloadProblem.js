/**
 * What is wrong with a primitive form's payload, as a piece of data: the
 * primitive type and the problem, which make the text of the error that
 * reports it. One problem is reported two ways, by the same words: as a
 * syntax error when a literal primitive form is read
 * (`FabrivalSyntaxError.badPrimitivePayload()`), and as a runtime error when
 * a primitive form with parts is evaluated
 * (`FabrivalRuntimeError.badPrimitivePayload()`). The check itself is the
 * parser's (`@this/parser`'s `PrimitiveFormUtil`), which makes a problem with
 * the static factory for its situation and never writes message text.
 * Instances are frozen.
 */
export class PrimitivePayloadProblem {
  /** @type {string} The primitive type name. */
  #typeName;

  /** @type {string} The rest of the message, after the type. */
  #detail;

  /**
   * Constructs an instance. Use the static factories, one per situation.
   *
   * @param {string} typeName The primitive type name.
   * @param {string} detail The rest of the message, after the type.
   */
  constructor(typeName, detail) {
    this.#typeName = typeName;
    this.#detail   = detail;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {string} The text of the error that reports this problem:
   * `Bad payload for `<type>`: <detail>`.
   */
  get message() {
    return `Bad payload for \`${this.#typeName}\`: ${this.#detail}`;
  }

  /** @returns {string} The primitive type name. */
  get typeName() {
    return this.#typeName;
  }

  //
  // Static members
  //

  /**
   * A record payload's property which must be non-empty but is empty.
   *
   * @param {string} typeName The primitive type name.
   * @param {string} key The property.
   * @returns {PrimitivePayloadProblem} The problem.
   */
  static emptyProperty(typeName, key) {
    return new PrimitivePayloadProblem(
      typeName, `\`${key}\` must be non-empty.`);
  }

  /**
   * A record payload's property which is not allowed for the type.
   *
   * @param {string} typeName The primitive type name.
   * @param {string} key The property.
   * @returns {PrimitivePayloadProblem} The problem.
   */
  static extraProperty(typeName, key) {
    return new PrimitivePayloadProblem(
      typeName, `unexpected property \`${key}\`.`);
  }

  /**
   * A record payload's property which is required but missing.
   *
   * @param {string} typeName The primitive type name.
   * @param {string} key The property.
   * @returns {PrimitivePayloadProblem} The problem.
   */
  static missingProperty(typeName, key) {
    return new PrimitivePayloadProblem(
      typeName, `missing property \`${key}\`.`);
  }

  /**
   * A record payload's property whose value is of the wrong type.
   *
   * @param {string} typeName The primitive type name.
   * @param {string} key The property.
   * @param {string} expectedTypeName The type the value must have.
   * @param {string} actualTypeName The type it has.
   * @returns {PrimitivePayloadProblem} The problem.
   */
  static propertyWrongType(typeName, key, expectedTypeName, actualTypeName) {
    return new PrimitivePayloadProblem(typeName,
      `\`${key}\` must be a value of type \`${expectedTypeName}\`; `
        + `got \`${actualTypeName}\`.`);
  }

  /**
   * An `unavailable` payload with reason `error` but no error kind.
   *
   * @returns {PrimitivePayloadProblem} The problem.
   */
  static unavailableErrorNeedsKind() {
    return new PrimitivePayloadProblem('unavailable',
      'Unavailable reason `error` requires an error kind.');
  }

  /**
   * An `unavailable` payload with an error kind but a reason other than
   * `error`.
   *
   * @param {string} reason The reason.
   * @returns {PrimitivePayloadProblem} The problem.
   */
  static unavailableReasonTakesNoKind(reason) {
    return new PrimitivePayloadProblem('unavailable',
      `Unavailable reason \`${reason}\` does not take an error kind.`);
  }

  /**
   * An `unavailable` payload with an error message but a reason other than
   * `error`.
   *
   * @param {string} reason The reason.
   * @returns {PrimitivePayloadProblem} The problem.
   */
  static unavailableReasonTakesNoMessage(reason) {
    return new PrimitivePayloadProblem('unavailable',
      `Unavailable reason \`${reason}\` does not take an error message.`);
  }

  /**
   * An `unavailable` payload whose error kind is not one of the kinds.
   *
   * @param {string} kind The error kind.
   * @returns {PrimitivePayloadProblem} The problem.
   */
  static unavailableUnknownErrorKind(kind) {
    return new PrimitivePayloadProblem('unavailable',
      `Unknown unavailable error kind: \`${kind}\`.`);
  }

  /**
   * An `unavailable` payload whose reason is not one of the reasons.
   *
   * @param {string} reason The reason.
   * @returns {PrimitivePayloadProblem} The problem.
   */
  static unavailableUnknownReason(reason) {
    return new PrimitivePayloadProblem('unavailable',
      `Unknown unavailable reason: \`${reason}\`.`);
  }

  /**
   * A payload of the wrong type: not the type itself, for a type with a
   * direct syntax, or not the integer or record the type takes.
   *
   * @param {string} typeName The primitive type name.
   * @param {string} expectedTypeName The type the payload must have.
   * @param {string} actualTypeName The type it has.
   * @returns {PrimitivePayloadProblem} The problem.
   */
  static wrongType(typeName, expectedTypeName, actualTypeName) {
    return new PrimitivePayloadProblem(typeName,
      `expected a value of type \`${expectedTypeName}\`; `
        + `got \`${actualTypeName}\`.`);
  }

  static {
    Object.freeze(this);
  }
}
