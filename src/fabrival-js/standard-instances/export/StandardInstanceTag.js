import { StandardPayloadProblem } from '@this/error';

import { StandardInstanceField } from '#x/StandardInstanceField';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricRecord} FabricRecord */
/**
 * @typedef {(tag: string, values: ReadonlyArray<?BaseFabricValue>) =>
 *   ?StandardPayloadProblem} RuleCheck A check of the rules on a record
 *   payload beyond each field's own, given the tag and the value of each of
 *   the tag's fields, in order, `null` for one that is absent.
 */

/**
 * The description of one of the standard instance tags, per the manual's
 * `data-model/standard-instance-tags.md`: the six type tags of the `labs`
 * data model (`EpochNsec@1`, `EpochDay@1`, `DurationNsec@1`, `DurationDay@1`,
 * `KeyPair@1`, `Unavailable@1`) whose values this implementation holds as
 * plain `instance`s, and which FVJ1, and for four of them `fid1`, treat in a
 * way of their own. Each description states the payload its tag requires: an
 * `int` (a count), or a record of the fields it lists, with the rules on
 * their values. The FVJ1 codec recognizes all six, and takes and writes only
 * a payload the tag requires: a count as its integer state, and a record as
 * the record it is. The `fid1` hasher recognizes the four whose payload is a
 * count, for which the hash byte format has a tag byte of its own (see
 * {@link #hashTagByte}); to it, `KeyPair@1` and `Unavailable@1` are tags like
 * any other. Nothing else consults these tags; to the data model they are
 * tags like any other. The descriptions are fixed, and
 * {@link StandardInstanceTag.forFvj1} and {@link StandardInstanceTag.forFid1}
 * find one. Instances are frozen.
 */
export class StandardInstanceTag {
  /** @type {string} The tag. */
  #tag;

  /**
   * @type {?number} The tag byte of the hash stream, or `null` if `fid1`
   * hashes an instance under the tag as any instance.
   */
  #hashTagByte;

  /**
   * @type {?ReadonlyArray<StandardInstanceField>} The fields of the record
   * payload, or `null` for a count.
   */
  #fields;

  /**
   * @type {?Map<string, StandardInstanceField>} The fields by key, or `null`
   * for a count.
   */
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
   * @param {?number} hashTagByte The tag byte of the hash stream, or `null`
   *   if `fid1` hashes an instance under the tag as any instance.
   * @param {?Array<StandardInstanceField>} fields The fields of the record
   *   payload, or `null` for a count.
   * @param {?RuleCheck} [ruleCheck] Function that checks the rules on a
   *   record payload beyond each field's own.
   */
  constructor(tag, hashTagByte, fields, ruleCheck = null) {
    this.#tag         = tag;
    this.#hashTagByte = hashTagByte;
    this.#ruleCheck   = ruleCheck;

    if (fields === null) {
      this.#fields       = null;
      this.#fieldsByKey  = null;
      this.#requiredKeys = Object.freeze([]);
    } else {
      this.#fields       = Object.freeze([...fields]);
      this.#fieldsByKey  = new Map(fields.map((f) => [f.key, f]));
      this.#requiredKeys = Object.freeze(fields
        .filter((f) => !f.optional).map((f) => f.key).sort());
    }

    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {?ReadonlyArray<StandardInstanceField>} The fields of the record
   * payload, or `null` if the payload is a count.
   */
  get fields() {
    return this.#fields;
  }

  /**
   * @returns {?number} The tag byte of the hash stream, or `null` if `fid1`
   * hashes an instance under the tag as any instance.
   */
  get hashTagByte() {
    return this.#hashTagByte;
  }

  /** @returns {string} The tag. */
  get tag() {
    return this.#tag;
  }

  /**
   * Checks a payload against the tag: its type, and for a record, each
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
    const typeName = payload.typeName;

    if (fields === null) {
      return (typeName === 'int')
        ? null
        : StandardPayloadProblem.wrongType(tag, 'int', typeName);
    } else if (typeName !== 'record') {
      return StandardPayloadProblem.wrongType(tag, 'record', typeName);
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
        return StandardPayloadProblem.propertyWrongType(
          tag, key, field.typeName, value.typeName);
      }

      if (!field.optional) {
        required++;
      }

      if (field.nonEmpty && (emptyKey === null)
          && (/** @type {*} */ (value).value === '')) {
        emptyKey = key;
      }
    }

    if (required !== requiredKeys.length) {
      for (const key of requiredKeys) {
        if (record.getOrNull(key) === null) {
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
    const fields = /** @type {ReadonlyArray<StandardInstanceField>} */
      (this.#fields);
    const values = [];

    for (const field of fields) {
      values.push(record.getOrNull(field.key));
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
   * @type {Map<string, StandardInstanceTag>} The descriptions of all six
   * tags, which FVJ1 recognizes, by tag.
   */
  static #FVJ1_BY_TAG = new Map([
    new StandardInstanceTag('EpochNsec@1', 0x27, null),
    new StandardInstanceTag('EpochDay@1', 0x28, null),
    new StandardInstanceTag('DurationNsec@1', 0x2e, null),
    new StandardInstanceTag('DurationDay@1', 0x2f, null),
    new StandardInstanceTag('KeyPair@1', null, [
      new StandardInstanceField('algorithm', 'string', { nonEmpty: true }),
      new StandardInstanceField('publicKey', 'blob'),
      new StandardInstanceField('privateKey', 'blob')
    ]),
    new StandardInstanceTag('Unavailable@1', null, [
      new StandardInstanceField('reason', 'string'),
      new StandardInstanceField('errorKind', 'string', { optional: true }),
      new StandardInstanceField('message', 'string', { optional: true })
    ], (tag, values) => StandardInstanceTag.#unavailableProblemOf(tag, values))
  ].map((d) => [d.tag, d]));

  /**
   * @type {Map<string, StandardInstanceTag>} The descriptions of the tags
   * `fid1` recognizes, those with a tag byte of their own, by tag.
   */
  static #FID1_BY_TAG = new Map(
    [...StandardInstanceTag.#FVJ1_BY_TAG]
      .filter(([_unused, d]) => d.hashTagByte !== null));

  /**
   * @returns {Array<StandardInstanceTag>} All the descriptions: the four that
   * `fid1` recognizes, in the order of their hash tag bytes, and then the
   * two that only FVJ1 does.
   */
  static get ALL() {
    return [...StandardInstanceTag.#FVJ1_BY_TAG.values()];
  }

  /**
   * Finds the description of a tag, if `fid1` recognizes it: one of the
   * standard instance tags with a tag byte of its own.
   *
   * @param {string} tag The tag.
   * @returns {?StandardInstanceTag} The description, or `null` if the tag is
   *   not one of them.
   */
  static forFid1(tag) {
    return StandardInstanceTag.#FID1_BY_TAG.get(tag) ?? null;
  }

  /**
   * Finds the description of a tag, if FVJ1 recognizes it: any of the
   * standard instance tags.
   *
   * @param {string} tag The tag.
   * @returns {?StandardInstanceTag} The description, or `null` if the tag is
   *   not one of them.
   */
  static forFvj1(tag) {
    return StandardInstanceTag.#FVJ1_BY_TAG.get(tag) ?? null;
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
    const reason  = /** @type {*} */ (values[0]).value;
    const kind    = /** @type {*} */ (values[1])?.value;
    const message = values[2];

    if (!StandardInstanceTag.#REASONS.has(reason)) {
      return StandardPayloadProblem.unavailableUnknownReason(tag, reason);
    } else if (reason === 'error') {
      if (kind === undefined) {
        return StandardPayloadProblem.unavailableErrorNeedsKind(tag);
      } else if (!StandardInstanceTag.#ERROR_KINDS.has(kind)) {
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
