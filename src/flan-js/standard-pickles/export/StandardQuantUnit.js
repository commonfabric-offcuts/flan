/**
 * The description of one of the standard quant units, per the reference's page
 * of `Quant` (`src/flan-system/skeletons/core/base/Quant.flan`): the four units
 * (`epochNsec`, `epochDay`, `durationNsec`, `durationDay`) of the temporal
 * values of the `labs` data model, which this implementation holds as `quant`s.
 * A `quant` under one of them with an `int` value is FVJ1's tagged form of its
 * unit (`EpochNsec@1` and so on), whose state is the `int`'s, and is fed to the
 * `fid1` stream as the hash byte format's form of the value, the unit's tag
 * byte and the `int`. This class is the one place that maps a unit to its FVJ1
 * tag and its tag byte, for the FVJ1 codec and the `fid1` hasher alike; to the
 * data model these units are units like any other. The descriptions are fixed,
 * and {@link StandardQuantUnit.forUnit} and
 * {@link StandardQuantUnit.forFvj1Tag} find one. Instances are frozen.
 */
export class StandardQuantUnit {
  /** @type {string} The unit. */
  #unit;

  /** @type {string} The FVJ1 tag. */
  #fvj1Tag;

  /** @type {number} The tag byte of the hash stream. */
  #hashTagByte;

  /**
   * Constructs an instance.
   *
   * @param {string} unit The unit.
   * @param {string} fvj1Tag The FVJ1 tag.
   * @param {number} hashTagByte The tag byte of the hash stream.
   */
  constructor(unit, fvj1Tag, hashTagByte) {
    this.#unit        = unit;
    this.#fvj1Tag     = fvj1Tag;
    this.#hashTagByte = hashTagByte;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {string} The FVJ1 tag. */
  get fvj1Tag() {
    return this.#fvj1Tag;
  }

  /** @returns {number} The tag byte of the hash stream. */
  get hashTagByte() {
    return this.#hashTagByte;
  }

  /** @returns {string} The unit. */
  get unit() {
    return this.#unit;
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<StandardQuantUnit>} All the descriptions, in the
   * order of their hash tag bytes: the values of section 2 of
   * `archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md`,
   * from the `labs` project, and the tags of section 3 of
   * `archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md`.
   */
  static #ALL = Object.freeze([
    new StandardQuantUnit('epochNsec', 'EpochNsec@1', 0x27),
    new StandardQuantUnit('epochDay', 'EpochDay@1', 0x28),
    new StandardQuantUnit('durationNsec', 'DurationNsec@1', 0x2e),
    new StandardQuantUnit('durationDay', 'DurationDay@1', 0x2f)
  ]);

  /** @type {Map<string, StandardQuantUnit>} The descriptions, by unit. */
  static #BY_UNIT = new Map(
    StandardQuantUnit.#ALL.map((d) => [d.unit, d]));

  /** @type {Map<string, StandardQuantUnit>} The descriptions, by FVJ1 tag. */
  static #BY_FVJ1_TAG = new Map(
    StandardQuantUnit.#ALL.map((d) => [d.fvj1Tag, d]));

  /**
   * @returns {ReadonlyArray<StandardQuantUnit>} All the descriptions, in the
   * order of their hash tag bytes.
   */
  static get ALL() {
    return StandardQuantUnit.#ALL;
  }

  /**
   * Finds the description of the unit whose FVJ1 tag is the given one.
   *
   * @param {string} tag The tag.
   * @returns {?StandardQuantUnit} The description, or `null` if the tag is
   *   not one of them.
   */
  static forFvj1Tag(tag) {
    return StandardQuantUnit.#BY_FVJ1_TAG.get(tag) ?? null;
  }

  /**
   * Finds the description of a unit.
   *
   * @param {string} unit The unit.
   * @returns {?StandardQuantUnit} The description, or `null` if the unit is
   *   not one of them.
   */
  static forUnit(unit) {
    return StandardQuantUnit.#BY_UNIT.get(unit) ?? null;
  }

  static {
    Object.freeze(this);
  }
}
