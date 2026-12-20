import { LayoutUtil } from './LayoutUtil.js';

/** @typedef {import('./MethodName.js').MethodName} MethodName */
/**
 * @typedef {import('./ReferenceFunction.js').ReferenceFunction}
 *   ReferenceFunction
 */

/**
 * The layout of a method, the same on a class's page as on that of a namespace
 * whose constants have methods of their own. Runtime-neutral.
 */
export class MethodLayout {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Writes a method as a summary has it, with no types: the uses of an
   * operator, the name of a getter, or the name of another with its arguments.
   *
   * @param {MethodName} name Its name.
   * @param {ReferenceFunction} item The method.
   * @returns {string} The Markdown, as code.
   */
  static briefOf(name, item) {
    return (name.isOperator || name.isGetter)
      ? name.uses.map((use) => `\`${use}\``).join(', ')
      : `\`${name.called}${LayoutUtil.briefArgsOf(item)}\``;
  }

  /**
   * Renders the entry of a method: a getter's as a constant's is, and any
   * other's as a function's.
   *
   * @param {MethodName} name Its name.
   * @param {ReferenceFunction} item The method.
   * @param {(text: string) => string} linked Function which rewrites a doc's
   *   links for the page.
   * @returns {Array<string>} The lines after the entry's heading.
   */
  static entryOf(name, item, linked) {
    return name.isGetter
      ? LayoutUtil.valueEntry(item.doc, LayoutUtil.typed(
        name.called, item.resultType, item.resultIsOptional), linked)
      : LayoutUtil.functionEntry(
        item, linked, LayoutUtil.signatureOf(item, name.called));
  }

  static {
    Object.freeze(this);
  }
}
