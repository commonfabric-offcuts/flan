import { DocNode } from './DocNode.js';

/**
 * What a doc comment holds, or the doc of an argument or a result in one, as
 * nodes, with the parts of it which the reference uses apart. Runtime-neutral.
 */
export class DocComment {
  /** @type {ReadonlyArray<DocNode>} The blocks, in order. */
  #blocks;

  /**
   * Constructs an instance.
   *
   * @param {ReadonlyArray<DocNode>} blocks The blocks, in order.
   */
  constructor(blocks) {
    this.#blocks = Object.freeze([...blocks]);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {ReadonlyArray<DocNode>} The blocks, in order. */
  get blocks() {
    return this.#blocks;
  }

  /**
   * @returns {Array<DocNode>} The first sentence, which the first paragraph
   * begins with, as inline nodes; or all of the paragraph, if no sentence ends
   * in it. A sentence ends at a `.`, `!`, or `?` outside code, with any closing
   * punctuation after it, and then whitespace or the paragraph's end.
   */
  get firstSentence() {
    const nodes = (this.#blocks[0]?.type === 'paragraph')
      ? this.#blocks[0].children
      : [];
    const text  = nodes.map((node) => DocComment.#textOutsideCode(node)).join('');
    const match = /[.!?][)"']*(?=\s|$)/.exec(text);

    return (match === null)
      ? [...nodes]
      : DocComment.#firstOf(nodes, match.index + match[0].length);
  }

  /**
   * @returns {{ description: Array<DocNode>, fields: ?DocNode,
   *   examples: Array<DocNode> }} The blocks in three: the blocks of code which
   * end them, its examples; the list before those, if it is one of a record's
   * fields, or else `null`; and what is before that. A list is one of fields if
   * any item of it begins with a field's key and type as code, and then a `:`.
   */
  get parts() {
    const blocks = [...this.#blocks];
    const end    = blocks.findLastIndex((block) => block.type !== 'codeBlock');

    const examples = blocks.splice(end + 1);
    const isFields = (blocks.at(-1)?.type === 'list')
      && blocks[end].children.some((item) => DocComment.#isField(item));
    const fields   = isFields ? blocks.pop() ?? null : null;

    return { description: blocks, fields, examples };
  }

  //
  // Static members
  //

  /** @type {RegExp} Matcher for a field's key and its type. */
  static #FIELD_REGEX = /^[a-zA-Z_][a-zA-Z0-9_]* :: [^`]+$/;

  /**
   * Gets the first part of a run of nodes.
   *
   * @param {ReadonlyArray<DocNode>} nodes The nodes.
   * @param {number} length How much of their text to have.
   * @returns {Array<DocNode>} The nodes which have just that text.
   */
  static #firstOf(nodes, length) {
    const result = [];
    let   left   = length;

    for (const node of nodes) {
      const { length: size } = node.plainText;

      if (left <= 0) {
        break;
      } else if (size <= left) {
        result.push(node);
      } else if (node.type === 'text') {
        result.push(DocNode.text(node.get('text').slice(0, left)));
      } else {
        result.push(
          node.withChildren(DocComment.#firstOf(node.children, left)));
      }

      left -= size;
    }

    return result;
  }

  /**
   * Indicates whether an item of a list is a field's.
   *
   * @param {DocNode} item The `item`.
   * @returns {boolean} `true` iff it is.
   */
  static #isField(item) {
    const [code, after] = item.children[0]?.children ?? [];

    return (code?.type === 'code')
      && DocComment.#FIELD_REGEX.test(code.plainText)
      && (after?.type === 'text') && /^:(?:\s|$)/.test(after.get('text'));
  }

  /**
   * Gets the text in a node, as `DocNode.plainText` does, but with each
   * character which is in code replaced by one which ends no sentence.
   *
   * @param {DocNode} node The node.
   * @returns {string} The text.
   */
  static #textOutsideCode(node) {
    return (node.type === 'code')
      ? '-'.repeat(node.plainText.length)
      : (node.children.map((each) => DocComment.#textOutsideCode(each)).join('')
        || node.plainText);
  }

  static {
    Object.freeze(this);
  }
}
