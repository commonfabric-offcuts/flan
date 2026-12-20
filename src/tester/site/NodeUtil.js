import { CodePart } from './CodePart.js';
import { DocNode } from './DocNode.js';

/** @typedef {import('./CodePart.js').TypeCodeKind} TypeCodeKind */
/** @typedef {import('./CodePart.js').TypeLanguage} TypeLanguage */
/**
 * @typedef {string | DocNode} TypeInline An inline node, or a string for a
 *   `text`.
 */

/**
 * Functions which make the nodes of a document tree, for a page which is laid
 * out by code. Runtime-neutral.
 */
export class NodeUtil {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Makes a `code` of just text.
   *
   * @param {string} text The text.
   * @returns {DocNode} The node.
   */
  static code(text) {
    return new DocNode('code', {}, [DocNode.text(text)]);
  }

  /**
   * Makes a `codeBlock` which is all in one language, if it is in any.
   *
   * @param {TypeCodeKind} kind What the code is.
   * @param {TypeLanguage} language The language.
   * @param {string} text The code.
   * @returns {DocNode} The node.
   */
  static codeBlock(kind, language, text) {
    return new DocNode('codeBlock',
      { kind, parts: [new CodePart([{ text, languages: [language] }])] });
  }

  /**
   * Makes a `heading`.
   *
   * @param {number} level The level.
   * @param {string} anchor The anchor.
   * @param {...TypeInline} parts What it holds.
   * @returns {DocNode} The node.
   */
  static heading(level, anchor, ...parts) {
    return new DocNode('heading', { level, anchor }, NodeUtil.inlines(parts));
  }

  /**
   * Makes the nodes of a run of text.
   *
   * @param {ReadonlyArray<TypeInline>} parts The parts.
   * @returns {Array<DocNode>} The nodes.
   */
  static inlines(parts) {
    return parts.map((part) =>
      (typeof part === 'string') ? DocNode.text(part) : part);
  }

  /**
   * Makes an `item`.
   *
   * @param {...DocNode} blocks The blocks which it holds.
   * @returns {DocNode} The node.
   */
  static item(...blocks) {
    return new DocNode('item', {}, blocks);
  }

  /**
   * Puts a separator between nodes.
   *
   * @param {ReadonlyArray<TypeInline>} parts The nodes.
   * @param {string} [separator] The separator.
   * @returns {Array<TypeInline>} The nodes, with the separators.
   */
  static joined(parts, separator = ', ') {
    return parts.flatMap((part, i) => (i === 0) ? [part] : [separator, part]);
  }

  /**
   * Makes a `link` to a file of the project, as such.
   *
   * @param {string} path The path of the file.
   * @param {...TypeInline} parts What it holds.
   * @returns {DocNode} The node.
   */
  static linkToFile(path, ...parts) {
    return new DocNode(
      'link', { path, anchor: null }, NodeUtil.inlines(parts));
  }

  /**
   * Makes a `link` to a page.
   *
   * @param {string} page The path of the page.
   * @param {?string} anchor The anchor on it, or `null` for none.
   * @param {...TypeInline} parts What it holds.
   * @returns {DocNode} The node.
   */
  static linkToPage(page, anchor, ...parts) {
    return new DocNode('link', { page, anchor }, NodeUtil.inlines(parts));
  }

  /**
   * Makes a `list` which is not numbered. It is a tight one, unless an item has
   * two paragraphs, which only space tells apart.
   *
   * @param {Array<DocNode>} items The items.
   * @returns {DocNode} The node.
   */
  static list(items) {
    const isTight = items.every(({ children }) =>
      children.filter(({ type }) => type === 'paragraph').length <= 1);

    return new DocNode('list', { start: null, isTight }, items);
  }

  /**
   * Makes a `paragraph`.
   *
   * @param {...TypeInline} parts What it holds.
   * @returns {DocNode} The node.
   */
  static paragraph(...parts) {
    return new DocNode('paragraph', {}, NodeUtil.inlines(parts));
  }

  /**
   * Makes a `strong`.
   *
   * @param {...TypeInline} parts What it holds.
   * @returns {DocNode} The node.
   */
  static strong(...parts) {
    return new DocNode('strong', {}, NodeUtil.inlines(parts));
  }

  static {
    Object.freeze(this);
  }
}
