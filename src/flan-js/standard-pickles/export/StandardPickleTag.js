import { StandardPayloadProblem } from '@this/error';

import { StandardPickleField } from '#x/StandardPickleField';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricRecord} FabricRecord */
/** @typedef {import('@this/data-model').FabricString} FabricString */
/**
 * @typedef {(tag: string, values: ReadonlyArray<?BaseFabricValue>) =>
 *   ?StandardPayloadProblem} RuleCheck A check of the rules on a record
 *   payload beyond each field's own, given the tag and the value of each of
 *   the tag's fields, in order, `null` for one that is absent.
 */

/**
 * The description of one of the standard pickle tags, per the manual's
 * `flan/standard-pickle-tags.md`: the two type tags of the `labs` data model
 * (`KeyPair@1`, `Unavailable@1`) whose values this implementation holds as
 * plain `pickle`s, and which FVJ1 treats in a way of its own. Each description
 * states the record payload its tag requires: the fields it lists, with the
 * rules on their values. The FVJ1 codec recognizes both, and takes and writes
 * only a payload the tag requires. Nothing else consults these tags; to the
 * data model, and to the `fid1` hasher, they are tags like any other. The
 * descriptions are fixed, and {@link StandardPickleTag.forFvj1} finds one.
 * Instances are frozen.
 */
export class StandardPickleTag {
  /** @type {string} The tag. */
  #tag;

  /**
   * @type {ReadonlyArray<StandardPickleField>} The fields of the record
   * payload.
   */
  #fields;

  /** @type {Map<string, StandardPickleField>} The fields by key. */
  #fieldsByKey;

  /**
   * @type {ReadonlyArray<string>} The keys of the required fields, in code
   * point order.
   */
  #requiredKeys;

  /**
   * @type {?RuleCheck} Function that checks the rules on a record payload
   * beyond each field's own, or `null` if there are none.
   */
  #ruleCheck;

  /**
   * Constructs an instance.
   *
   * @param {string} tag The tag.
   * @param {Array<StandardPickleField>} fields The fields of the record
   *   payload.
   * @param {?RuleCheck} [ruleCheck] Function that checks the rules on a
   *   record payload beyond each field's own.
   */
  constructor(tag, fields, ruleCheck = null) {
    this.#tag          = tag;
    this.#ruleCheck    = ruleCheck;
    this.#fields       = Object.freeze([...fields]);
    this.#fieldsByKey  = new Map(fields.map((f) => [f.key, f]));
    this.#requiredKeys = Object.freeze(fields
      .filter((f) => !f.opt).map((f) => f.key).sort());

    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {ReadonlyArray<StandardPickleField>} The fields of the record
   * payload.
   */
  get fields() {
    return this.#fields;
  }

  /** @returns {string} The tag. */
  get tag() {
    return this.#tag;
  }

  /**
   * Checks a payload against the tag: that it is a record, and then each
   * property's key and type, the required ones' presence, the non-empty
   * ones' content, and then the rules on the whole, in that order. We check a
   * record's properties in one pass, counting the required ones and noting
   * the first empty one that must not be, and look for the missing one only
   * when the count is short.
   *
   * @param {BaseFabricValue} payload The payload.
   * @returns {?StandardPayloadProblem} The first problem found, or `null` if
   *   the payload is one the tag takes.
   */
  payloadProblemOf(payload) {
    const tag      = this.#tag;
    const fields   = this.#fieldsByKey;
    if (payload.typeName !== 'record') {
      return StandardPayloadProblem.wrongClass(
        tag, 'Record', payload.className);
    }

    const record       = /** @type {FabricRecord} */ (payload);
    const requiredKeys = this.#requiredKeys;
    let   required     = 0;
    let   emptyKey     = null;

    for (const [key, value] of record.entries()) {
      const field = fields.get(key);

      if (field === undefined) {
        return StandardPayloadProblem.extraProperty(tag, key);
      } else if (value.typeName !== field.typeName) {
        return StandardPayloadProblem.propertyWrongClass(
          tag, key, field.className, value.className);
      }

      if (!field.opt) {
        required++;
      }

      if (field.nonEmpty && (emptyKey === null)
          && (/** @type {FabricString} */ (value).text === '')) {
        emptyKey = key;
      }
    }

    if (required !== requiredKeys.length) {
      for (const key of requiredKeys) {
        if (record.getElseNull(key) === null) {
          return StandardPayloadProblem.missingProperty(tag, key);
        }
      }
    }

    if (emptyKey !== null) {
      return StandardPayloadProblem.emptyProperty(tag, emptyKey);
    }

    const ruleCheck = this.#ruleCheck;

    return (ruleCheck === null)
      ? null
      : ruleCheck(tag, this.#valuesOfRecord(record));
  }

  /**
   * Gets the value of each of {@link #fields} in a record payload, in order,
   * `null` for one that is absent.
   *
   * @param {FabricRecord} record The payload.
   * @returns {Array<?BaseFabricValue>} The values.
   */
  #valuesOfRecord(record) {
    const values = [];

    for (const field of this.#fields) {
      values.push(record.getElseNull(field.key));
    }

    return values;
  }

  //
  // Static members
  //

  /** @type {Set<string>} The reasons an `Unavailable@1` payload may give. */
  static #REASONS = new Set(['pending', 'syncing', 'error']);

  /**
   * @type {Set<string>} The error kinds an `Unavailable@1` payload with
   * reason `error` may give.
   */
  static #ERROR_KINDS = new Set([
    'general', 'schemaMismatch', 'invalidInput', 'network', 'decode',
    'compile', 'provider', 'sync'
  ]);

  /**
   * @type {Map<string, StandardPickleTag>} The descriptions of both tags,
   * which FVJ1 recognizes, by tag.
   */
  static #FVJ1_BY_TAG = new Map([
    new StandardPickleTag('KeyPair@1', [
      new StandardPickleField('algorithm', 'string', { nonEmpty: true }),
      new StandardPickleField('publicKey', 'blob'),
      new StandardPickleField('privateKey', 'blob')
    ]),
    new StandardPickleTag('Unavailable@1', [
      new StandardPickleField('reason', 'string'),
      new StandardPickleField('errorKind', 'string', { opt: true }),
      new StandardPickleField('message', 'string', { opt: true })
    ], (tag, values) => StandardPickleTag.#unavailableProblemOf(tag, values))
  ].map((d) => [d.tag, d]));

  /**
   * @returns {Array<StandardPickleTag>} All the descriptions: `KeyPair@1`
   * and then `Unavailable@1`.
   */
  static get ALL() {
    return [...StandardPickleTag.#FVJ1_BY_TAG.values()];
  }

  /**
   * Finds the description of a tag, if FVJ1 recognizes it: either of the
   * standard pickle tags.
   *
   * @param {string} tag The tag.
   * @returns {?StandardPickleTag} The description, or `null` if the tag is
   *   not one of them.
   */
  static forFvj1(tag) {
    return StandardPickleTag.#FVJ1_BY_TAG.get(tag) ?? null;
  }

  /**
   * Checks the rules on an `Unavailable@1` payload beyond each field's own.
   *
   * @param {string} tag The tag.
   * @param {ReadonlyArray<?BaseFabricValue>} values The payload's values: the
   *   reason, the error kind, and the message.
   * @returns {?StandardPayloadProblem} The first problem found, or `null` if
   *   there is none.
   */
  static #unavailableProblemOf(tag, values) {
    const reason  = /** @type {*} */ (values[0]).text;
    const kind    = /** @type {*} */ (values[1])?.text;
    const message = values[2];

    if (!StandardPickleTag.#REASONS.has(reason)) {
      return StandardPayloadProblem.unavailableUnknownReason(tag, reason);
    } else if (reason === 'error') {
      if (kind === undefined) {
        return StandardPayloadProblem.unavailableErrorNeedsKind(tag);
      } else if (!StandardPickleTag.#ERROR_KINDS.has(kind)) {
        return StandardPayloadProblem.unavailableUnknownErrorKind(tag, kind);
      }
    } else if (kind !== undefined) {
      return StandardPayloadProblem.unavailableReasonTakesNoKind(tag, reason);
    } else if (message !== null) {
      return StandardPayloadProblem.unavailableReasonTakesNoMessage(
        tag, reason);
    }

    return null;
  }

  static {
    Object.freeze(this);
  }
}
