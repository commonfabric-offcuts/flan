/** @typedef {import('@this/lexer').Token} Token */
/** @typedef {import('#x/JsonEntry').JsonEntry} JsonEntry */
/** @typedef {import('#x/JsonNode').JsonNode} JsonNode */

/**
 * One array or object open in `JsonReader`'s reading loop, which keeps a
 * stack of these, so that the depth of what it reads is bounded by memory,
 * not by the engine's call stack. A frame is the loop's own working state,
 * made and changed only by that loop and never shared, so it is a plain
 * mutable shape rather than a frozen value. Each kind uses only the fields
 * listed for it, leaving the others at their initial values.
 */
export class JsonReadFrame {
  /** @type {string} What is open: `array` or `object`. */
  kind;

  /** @type {Token} The `[` or `{` token. */
  open;

  /**
   * @type {?Token} The first token of the value to read next for this frame,
   * once there is one.
   */
  token = null;

  /** @type {?Array<JsonNode>} The elements so far. For an array. */
  items = null;

  /** @type {?Array<JsonEntry>} The members so far. For an object. */
  entries = null;

  /**
   * @type {?Set<string>} The keys of the first {@link #keyCount} members,
   * once there are enough members for a set to be worth making. For an
   * object.
   */
  keys = null;

  /** @type {number} How many members' keys {@link #keys} holds. */
  keyCount = 0;

  /**
   * @type {?string} The key of the member whose value is read next. For an
   * object.
   */
  key = null;

  /** @type {?Token} That key's token. For an object. */
  keyToken = null;

  /**
   * Constructs an instance.
   *
   * @param {string} kind What is open; see {@link #kind}.
   * @param {Token} open The `[` or `{` token.
   */
  constructor(kind, open) {
    this.kind = kind;
    this.open = open;
  }

  static {
    Object.freeze(this);
  }
}
