/** @typedef {import('#x/JsonNode').JsonNode} JsonNode */
/**
 * @typedef {InstanceType<
 *   typeof import('@this/data-model').FabricArray.Builder>} ArrayBuilder
 */
/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/**
 * One array or object node being decoded in `BaseJsonParser`'s decoding loop,
 * which keeps a stack of these, so that the depth of what it decodes is
 * bounded by memory, not by the engine's call stack. A frame is the loop's
 * own working state, made and changed only by that loop and never shared, so
 * it is a plain mutable shape rather than a frozen value.
 */
export class JsonDecodeFrame {
  /** @type {JsonNode} The array or object node. */
  node;

  /** @type {number} How many of its elements or members are decoded. */
  index = 0;

  /** @type {?ArrayBuilder} The array so far. For an array. */
  builder = null;

  /**
   * @type {?Array<[string, BaseFabricValue]>} The record's properties so far.
   * For an object.
   */
  properties = null;

  /**
   * Constructs an instance.
   *
   * @param {JsonNode} node The array or object node.
   */
  constructor(node) {
    this.node = node;
  }

  static {
    Object.freeze(this);
  }
}
