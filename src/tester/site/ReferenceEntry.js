import { SignatureText } from '../reference/SignatureText.js';
import { DocNode } from './DocNode.js';
import { NodeUtil } from './NodeUtil.js';

/**
 * @typedef {import('../reference/ReferenceFunction.js').ReferenceFunction}
 *   ReferenceFunction
 */
/** @typedef {import('./DocComment.js').DocComment} DocComment */
/** @typedef {import('./NodeUtil.js').TypeInline} TypeInline */

/**
 * The layout of the reference's entries, each what is under the heading of one
 * export or of one member of a class. See "A method reference" in
 * `docs/development/documentation-guidelines.md`. Runtime-neutral.
 */
export class ReferenceEntry {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Makes the entry of a function: its signature, its description, its
   * arguments, its result, and then its examples.
   *
   * @param {ReferenceFunction} item The function.
   * @param {(text: string) => DocComment} docOf Function which reads a doc of
   *   the function's.
   * @param {Array<string>} [signature] The signature's lines, by default a
   *   function's.
   * @returns {Array<DocNode>} The blocks.
   */
  static ofFunction(
      item, docOf, signature = SignatureText.signatureOf(item)) {
    const { resultDoc, resultIsOptional, resultType } = item;
    const { description, fields, examples } = docOf(item.doc).parts;
    const named  = item.args.filter((arg) => arg.name !== null);
    const blocks = [
      ReferenceEntry.#signature(signature.join('\n')), ...description
    ];

    if (fields !== null) {
      blocks.push(fields);
    }

    if (named.length !== 0) {
      blocks.push(
        NodeUtil.paragraph(NodeUtil.strong('Arguments:')),
        NodeUtil.list(named.map((arg) => NodeUtil.item(
          ...ReferenceEntry.#labeled([
            NodeUtil.code(SignatureText.argOf(arg)),
            arg.isOptional ? ' (optional): ' : ': '
          ], docOf(arg.doc ?? ''))))));
    }

    if (resultDoc !== null) {
      const label = (resultType === null)
        ? [NodeUtil.strong('Returns:'), ' ']
        : [
          NodeUtil.strong('Returns'), ' ',
          NodeUtil.code(`${resultIsOptional ? '?' : ''}${resultType}`), ': '
        ];

      blocks.push(...ReferenceEntry.#labeled(label, docOf(resultDoc)));
    }

    return [...blocks, ...ReferenceEntry.#examples(examples)];
  }

  /**
   * Makes the entry of a value, a constant or what a getter gives: its
   * signature, its description, the fields its doc lists, if it is a record,
   * any other facts of it, and then its examples.
   *
   * @param {DocComment} doc Its doc.
   * @param {?string} signature Its signature, or `null` for none.
   * @param {Array<DocNode>} [facts] The blocks of the other facts, by default
   *   none.
   * @returns {Array<DocNode>} The blocks.
   */
  static ofValue(doc, signature, facts = []) {
    const { description, fields, examples } = doc.parts;

    return [
      ...((signature === null) ? [] : [ReferenceEntry.#signature(signature)]),
      ...description,
      ...((fields === null)
        ? []
        : [NodeUtil.paragraph(NodeUtil.strong('Fields:')), fields]),
      ...facts,
      ...ReferenceEntry.#examples(examples)
    ];
  }

  /**
   * Makes the examples of an entry, under their label.
   *
   * @param {Array<DocNode>} examples The examples.
   * @returns {Array<DocNode>} The blocks; none, for no examples.
   */
  static #examples(examples) {
    return (examples.length === 0)
      ? []
      : [NodeUtil.paragraph(NodeUtil.strong('Example:')), ...examples];
  }

  /**
   * Puts a label at the start of a doc, in its first paragraph.
   *
   * @param {Array<TypeInline>} label The label.
   * @param {DocComment} doc The doc.
   * @returns {Array<DocNode>} The blocks.
   */
  static #labeled(label, { blocks }) {
    const [first, ...rest] = blocks;

    return (first?.type === 'paragraph')
      ? [NodeUtil.paragraph(...label, ...first.children), ...rest]
      : [NodeUtil.paragraph(...label), ...blocks];
  }

  /**
   * Makes the block of a signature.
   *
   * @param {string} text The signature.
   * @returns {DocNode} The block.
   */
  static #signature(text) {
    return NodeUtil.codeBlock('signature', 'types', text);
  }

  static {
    Object.freeze(this);
  }
}
