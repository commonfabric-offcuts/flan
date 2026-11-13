/**
 * @typedef {InstanceType<
 *   typeof import('@this/data-model').FabricArray.Builder>} ArrayBuilder
 */
/** @typedef {import('@this/data-model').FabricSymbol} FabricSymbol */
/** @typedef {import('@this/lexer').Token} Token */

/**
 * One container open in `BaseValueParser`'s reading loop, which keeps a stack
 * of these, so that the depth of what it reads is bounded by memory, not by
 * the engine's call stack. A frame is the loop's own working state, made and
 * changed only by that loop and never shared, so it is a plain mutable shape
 * rather than a frozen value. It is one class for every kind of container
 * (a class per kind reads no faster), and each kind uses only the fields
 * listed for it, leaving the others at their initial values.
 */
export class ValueFrame {
  /**
   * @type {string} What is open: `array`, `record`, `instance`, or
   * `primitive` (a primitive form).
   */
  kind;

  /**
   * @type {number} The nesting depth of this container, as the reader counts
   * it: one more than the frame below it, except that a primitive form and
   * the container which is its payload count nothing.
   */
  depth;

  /**
   * @type {?Token} The first token of the value to parse next for this frame,
   * once there is one.
   */
  token = null;

  /**
   * @type {?string} The value position of the value to parse next for this
   * frame, as `BaseValueParser._impl_parsePart()` names them, or `null` if it
   * is not one.
   */
  position = null;

  /**
   * @type {number} The parser's count of parts and `void` record entries
   * when this container opened, for telling at its close whether it holds
   * any, at any depth. For a record, an instance, or a primitive form (an
   * array keeps {@link #items} instead).
   */
  nonValues = 0;

  /**
   * @type {?ArrayBuilder} The array so far, until it holds a part.
   * For an array.
   */
  builder = null;

  /**
   * @type {?Array<*>} The array's items, once it holds a part, as
   * `BaseValueParser._impl_construct()` takes them. For an array.
   */
  items = null;

  /**
   * @type {number} The array's length so far, holes included, a part
   * counting as one. For an array.
   */
  length = 0;

  /**
   * @type {?Array<Array<*>>} The `[key, value]` entries so far. For a
   * record.
   */
  entries = null;

  /**
   * @type {*} The key of the entry whose value is parsed next: a string, or a
   * part. For a record.
   */
  key = null;

  /** @type {?Token} The `{` token, for errors. For a record. */
  open = null;

  /**
   * @type {?FabricSymbol|object} The tag (a symbol, or a part). For an
   * instance.
   */
  tag = null;

  /** @type {?string} The primitive type name. For a primitive form. */
  typeName = null;

  /**
   * @type {?Token} The payload's first token, for errors: the token after a
   * `(`, or else the `(`, `[`, or `{`. For an instance or a primitive form.
   */
  first = null;

  /**
   * @type {boolean} Whether a `)` closes the payload. For an instance or a
   * primitive form.
   */
  closeParen = false;

  /**
   * Constructs an instance.
   *
   * @param {string} kind What is open; see {@link #kind}.
   * @param {number} depth The nesting depth; see {@link #depth}.
   */
  constructor(kind, depth) {
    this.kind  = kind;
    this.depth = depth;
  }

  static {
    Object.freeze(this);
  }
}
