/** @typedef {import('@this/codec-json').JsonEntry} JsonEntry */
/** @typedef {import('@this/codec-json').JsonNode} JsonNode */
/**
 * @typedef {InstanceType<
 *   typeof import('@this/data-model').FabricArray.Builder>} ArrayBuilder
 */
/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricSymbol} FabricSymbol */
/**
 * @typedef {import('@this/standard-pickles').StandardPickleTag}
 *   StandardPickleTag
 */

/**
 * One array, record, pickle, or message being decoded in `Fvj1Decoder`'s
 * decoding loop, which keeps a stack of these, so that the depth of what it
 * decodes is bounded by memory, not by the engine's call stack. A frame is the
 * loop's own working state, made and changed only by that loop and never
 * shared, so it is a plain mutable shape rather than a frozen value. Each
 * kind uses only the fields listed for it, leaving the others at their
 * initial values.
 */
export class Fvj1DecodeFrame {
  /**
   * @type {string} What is open: `array`, `record`, `pickle`, or `message`.
   */
  kind;

  /**
   * @type {number} The nesting depth of this value, as the format counts it:
   * one more than the frame below it.
   */
  depth;

  /**
   * @type {boolean} Whether this value's contents are decoded literally, as
   * inside `/quote`: no key reserved and no object a tagged form. For an
   * array or a record.
   */
  literal;

  /**
   * @type {?JsonNode} The node of the value to decode next for this frame, once
   * there is one.
   */
  next = null;

  /**
   * @type {number} How many of the items or entries are decoded. For an
   * array or a record.
   */
  index = 0;

  /**
   * @type {ReadonlyArray<JsonNode>} The array's items. For an array, and for
   * a message, its `args` and `keywords`, of which {@link #index} counts the
   * ones decoded.
   */
  items;

  /** @type {?ArrayBuilder} The array so far. For an array. */
  builder = null;

  /**
   * @type {ReadonlyArray<JsonEntry>} The record's entries, as the JSON has
   * them. For a record.
   */
  entries;

  /**
   * @type {?Array<[string, BaseFabricValue]>} The record's properties so far.
   * For a record.
   */
  properties = null;

  /**
   * @type {?FabricSymbol} The tag. For a pickle, and for a message, its
   * name.
   */
  tag = null;

  /**
   * @type {?BaseFabricValue} The positional arguments, once decoded. For a
   * message.
   */
  args = null;

  /**
   * @type {?StandardPickleTag} The description of the tag, if it is a
   * standard pickle tag, whose state the decoder checks once it is read.
   * For a pickle.
   */
  standard = null;

  /**
   * Constructs an instance.
   *
   * @param {string} kind What is open; see {@link #kind}.
   * @param {number} depth The nesting depth; see {@link #depth}.
   * @param {boolean} literal Whether the contents are decoded literally; see
   *   {@link #literal}.
   */
  constructor(kind, depth, literal) {
    this.kind    = kind;
    this.depth   = depth;
    this.literal = literal;
    this.items   = Fvj1DecodeFrame.#NONE;
    this.entries = Fvj1DecodeFrame.#NONE;
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<*>} The empty array, for the unused fields. */
  static #NONE = Object.freeze([]);

  static {
    Object.freeze(this);
  }
}
