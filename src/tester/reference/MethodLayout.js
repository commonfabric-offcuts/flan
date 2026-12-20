import { LayoutUtil } from './LayoutUtil.js';
import { MethodName } from './MethodName.js';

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

  /**
   * Gets the name of a method, as the pages write it, which depends on its
   * arguments too, for some operators'.
   *
   * @param {ReferenceFunction} item The method.
   * @returns {MethodName} The name.
   */
  static nameOf({ name, args }) {
    const countOf = (kind) => args.filter((arg) => arg.kind === kind).length;

    return new MethodName(name,
      { arity: countOf('required'), optCount: countOf('opt') },
      args[0]?.name ?? null);
  }

  static {
    Object.freeze(this);
  }
}
