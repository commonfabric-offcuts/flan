/**
 * What is wrong with the payload of an instance under one of the standard
 * instance tags (`@this/standard-instances`'s `StandardInstanceTag`), as a
 * piece of data: the tag, the property at fault if the problem is with one,
 * and the problem, which make the text of the error that reports it. One
 * problem is reported three ways, by the same words: as a syntax error when
 * an FVJ1 state is read (`FabrivalSyntaxError.fvj1StateProblem()`), and as a
 * runtime error when such an instance is written as FVJ1
 * (`FabrivalRuntimeError.fvj1BadPayload()`) or hashed
 * (`FabrivalRuntimeError.hashBadPayload()`). The check itself is
 * `StandardInstanceTag`'s, which makes a problem with the static factory for
 * its situation and never writes message text. Instances are frozen.
 */
export class StandardPayloadProblem {
  /** @type {string} The tag. */
  #tag;

  /**
   * @type {?string} The key of the property at fault, or `null` if the
   * problem is not with one property.
   */
  #key;

  /** @type {string} What is wrong, a sentence. */
  #detail;

  /**
   * Constructs an instance. Use the static factories, one per situation.
   *
   * @param {string} tag The tag.
   * @param {?string} key The key of the property at fault, or `null` if the
   *   problem is not with one property.
   * @param {string} detail What is wrong, a sentence.
   */
  constructor(tag, key, detail) {
    this.#tag    = tag;
    this.#key    = key;
    this.#detail = detail;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {string} What is wrong, a sentence, which each error reporting
   * the problem puts after its own words naming the tag.
   */
  get detail() {
    return this.#detail;
  }

  /**
   * @returns {?string} The key of the property at fault, or `null` if the
   * problem is not with one property.
   */
  get key() {
    return this.#key;
  }

  /** @returns {string} The tag. */
  get tag() {
    return this.#tag;
  }

  //
  // Static members
  //

  /**
   * A record payload's property which must be non-empty but is empty.
   *
   * @param {string} tag The tag.
   * @param {string} key The property.
   * @returns {StandardPayloadProblem} The problem.
   */
  static emptyProperty(tag, key) {
    return new StandardPayloadProblem(
      tag, key, `\`${key}\` must be non-empty.`);
  }

  /**
   * A record payload's property which the tag does not allow.
   *
   * @param {string} tag The tag.
   * @param {string} key The property.
   * @returns {StandardPayloadProblem} The problem.
   */
  static extraProperty(tag, key) {
    return new StandardPayloadProblem(
      tag, key, `unexpected property \`${key}\`.`);
  }

  /**
   * A record payload's property which is required but missing.
   *
   * @param {string} tag The tag.
   * @param {string} key The property.
   * @returns {StandardPayloadProblem} The problem.
   */
  static missingProperty(tag, key) {
    return new StandardPayloadProblem(
      tag, null, `missing property \`${key}\`.`);
  }

  /**
   * A record payload's property whose value is of the wrong type.
   *
   * @param {string} tag The tag.
   * @param {string} key The property.
   * @param {string} expectedTypeName The type the value must have.
   * @param {string} actualTypeName The type it has.
   * @returns {StandardPayloadProblem} The problem.
   */
  static propertyWrongType(tag, key, expectedTypeName, actualTypeName) {
    return new StandardPayloadProblem(tag, key,
      `\`${key}\` must be a value of type \`${expectedTypeName}\`; `
        + `got \`${actualTypeName}\`.`);
  }

  /**
   * An `Unavailable@1` payload with reason `error` but no error kind.
   *
   * @param {string} tag The tag.
   * @returns {StandardPayloadProblem} The problem.
   */
  static unavailableErrorNeedsKind(tag) {
    return new StandardPayloadProblem(tag, null,
      'Unavailable reason `error` requires an error kind.');
  }

  /**
   * An `Unavailable@1` payload with an error kind but a reason other than
   * `error`.
   *
   * @param {string} tag The tag.
   * @param {string} reason The reason.
   * @returns {StandardPayloadProblem} The problem.
   */
  static unavailableReasonTakesNoKind(tag, reason) {
    return new StandardPayloadProblem(tag, null,
      `Unavailable reason \`${reason}\` does not take an error kind.`);
  }

  /**
   * An `Unavailable@1` payload with a message but a reason other than
   * `error`.
   *
   * @param {string} tag The tag.
   * @param {string} reason The reason.
   * @returns {StandardPayloadProblem} The problem.
   */
  static unavailableReasonTakesNoMessage(tag, reason) {
    return new StandardPayloadProblem(tag, null,
      `Unavailable reason \`${reason}\` does not take a message.`);
  }

  /**
   * An `Unavailable@1` payload whose error kind is not one of the kinds.
   *
   * @param {string} tag The tag.
   * @param {string} kind The error kind.
   * @returns {StandardPayloadProblem} The problem.
   */
  static unavailableUnknownErrorKind(tag, kind) {
    return new StandardPayloadProblem(tag, null,
      `Unknown unavailable error kind: \`${kind}\`.`);
  }

  /**
   * An `Unavailable@1` payload whose reason is not one of the reasons.
   *
   * @param {string} tag The tag.
   * @param {string} reason The reason.
   * @returns {StandardPayloadProblem} The problem.
   */
  static unavailableUnknownReason(tag, reason) {
    return new StandardPayloadProblem(tag, null,
      `Unknown unavailable reason: \`${reason}\`.`);
  }

  /**
   * A payload of the wrong type: not the `int` or the `record` the tag
   * takes.
   *
   * @param {string} tag The tag.
   * @param {string} expectedTypeName The type the payload must have.
   * @param {string} actualTypeName The type it has.
   * @returns {StandardPayloadProblem} The problem.
   */
  static wrongType(tag, expectedTypeName, actualTypeName) {
    return new StandardPayloadProblem(tag, null,
      `expected a value of type \`${expectedTypeName}\`; `
        + `got \`${actualTypeName}\`.`);
  }

  static {
    Object.freeze(this);
  }
}
