/**
 * The text of a module, by the spans of its AST's nodes. Runtime-neutral.
 */
export class ModuleText {
  /** @type {ReadonlyArray<string>} The code points, which a span counts. */
  #codePoints;

  /**
   * Constructs an instance.
   *
   * @param {string} text The whole text.
   */
  constructor(text) {
    this.#codePoints = Object.freeze([...text]);
    Object.freeze(this);
  }

  /**
   * Gets the text of a node.
   *
   * @param {{ start: number, length: number }} span The node's span.
   * @returns {string} The text.
   */
  textAt({ start, length }) {
    return this.#codePoints.slice(start, start + length).join('');
  }

  static {
    Object.freeze(this);
  }
}
