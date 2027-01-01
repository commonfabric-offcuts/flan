import { IdentifierUtil, MessageText } from '@this/text-syntax';

/**
 * What is wrong with the payload of a pickle under one of the standard
 * pickle tags (`@this/standard-pickles`'s `StandardPickleTag`), as a
 * piece of data: the tag, the property at fault if the problem is with one,
 * and the problem, which make the text of the error that reports it. One
 * problem is reported two ways, by the same words: as a syntax error when an
 * FVJ1 state is read (`FlanSyntaxError.fvj1StateProblem()`), and as a
 * runtime error when such a pickle is written as FVJ1
 * (`FlanRuntimeError.fvj1BadPayload()`). The check itself is
 * `StandardPickleTag`'s, which makes a problem with the static factory for
 * its situation and never writes message text. A key, a reason, a kind, or
 * a class's name in the text is shown as the manual's errors page states
 * (by `MessageText.contentOf()`). Instances are frozen.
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
      tag, key, `\`${MessageText.contentOf(key)}\` must be non-empty.`);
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
      tag, key, `unexpected property \`${MessageText.contentOf(key)}\`.`);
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
      tag, null, `missing property \`${MessageText.contentOf(key)}\`.`);
  }

  /**
   * A record payload's property whose value is of the wrong class.
   *
   * @param {string} tag The tag.
   * @param {string} key The property.
   * @param {string} expectedClassName The name of the class the value must
   *   be of.
   * @param {string} actualClassName The name of its class.
   * @returns {StandardPayloadProblem} The problem.
   */
  static propertyWrongClass(tag, key, expectedClassName, actualClassName) {
    return new StandardPayloadProblem(tag, key,
      `\`${MessageText.contentOf(key)}\` must be`
        + ` ${StandardPayloadProblem.#aClass(expectedClassName)}; got a value`
        + ` of class \`${IdentifierUtil.loneNameTextOf(actualClassName)}\`.`);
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
      `Unavailable reason \`${MessageText.contentOf(reason)}\` does not take an error kind.`);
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
      `Unavailable reason \`${MessageText.contentOf(reason)}\` does not take a message.`);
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
      `Unknown unavailable error kind: \`${MessageText.contentOf(kind)}\`.`);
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
      `Unknown unavailable reason: \`${MessageText.contentOf(reason)}\`.`);
  }

  /**
   * A payload of the wrong class: not the `record` the tag takes.
   *
   * @param {string} tag The tag.
   * @param {string} expectedClassName The name of the class the payload
   *   must be of.
   * @param {string} actualClassName The name of its class.
   * @returns {StandardPayloadProblem} The problem.
   */
  static wrongClass(tag, expectedClassName, actualClassName) {
    return new StandardPayloadProblem(tag, null,
      `expected ${StandardPayloadProblem.#aClass(expectedClassName)}; `
        + `got a value of class \`${IdentifierUtil.loneNameTextOf(actualClassName)}\`.`);
  }

  /**
   * Names a class with its article, as a message names a value of it (`an
   * \`Int\``).
   *
   * @param {string} className The class's name.
   * @returns {string} The name, in backticks, after its article.
   */
  static #aClass(className) {
    return `${/^[AEIOU]/.test(className) ? 'an' : 'a'} \`${IdentifierUtil.loneNameTextOf(className)}\``;
  }

  static {
    Object.freeze(this);
  }
}
