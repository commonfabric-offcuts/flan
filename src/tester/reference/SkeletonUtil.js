/** @typedef {import('./ModuleText.js').ModuleText} ModuleText */

/**
 * @typedef {{ arity: number, optCount: number, hasRest: boolean,
 *   keywords: ReadonlyArray<{ key: string, opt: boolean }>,
 *   hasKeywordRest: boolean }} TypeArgShape
 * The arguments which a function or a method takes, as a `FabricFunction` has
 * them: everything but their names and guards.
 */

/**
 * What the checks of a skeleton's functions, constants, and classes share: what
 * stands in for the implementation, and the form in which the arguments a
 * declaration has are compared with the ones which what is built in takes.
 * Runtime-neutral.
 */
export class SkeletonUtil {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {string} The value of a skeleton's constant. */
  static VALUE = 'throw #core.DocSkeleton@1 {}';

  /** @type {string} The body of a skeleton's function, on one line. */
  static BODY = `{ ${SkeletonUtil.VALUE} }`;

  /**
   * Writes the arguments a declaration has as a list, as
   * {@link SkeletonUtil.argsWritten} does.
   *
   * @param {ReadonlyArray<*>} args The `Arg` nodes.
   * @returns {string} The list.
   */
  static argsDeclared(args) {
    const countOf = (kind) =>
      args.filter((arg) => arg.argKind === kind).length;

    return SkeletonUtil.argsWritten({
      arity:          countOf('required'),
      optCount:       countOf('opt'),
      hasRest:        countOf('rest') !== 0,
      keywords:       args
        .filter(({ argKind }) =>
          (argKind === 'keyword') || (argKind === 'optKeyword'))
        .map(({ key, argKind }) => ({ key, opt: argKind === 'optKeyword' })),
      hasKeywordRest: countOf('keywordRest') !== 0
    });
  }

  /**
   * Writes arguments as a list of placeholders, in the form of a declaration's,
   * with the keyword arguments in the order of their keywords. With a rest
   * argument, the optional ones are left out, since a function object has no
   * dependable count of them then.
   *
   * @param {TypeArgShape} args The arguments.
   * @returns {string} The list, in its parentheses.
   */
  static argsWritten({ arity, optCount, hasRest, keywords, hasKeywordRest }) {
    const written = [
      ...Array(arity).fill('-'),
      ...(hasRest ? ['...-'] : Array(optCount).fill('?-')),
      ...keywords.map(({ key, opt }) => `${key}: ${opt ? '?' : ''}-`).sort(),
      ...(hasKeywordRest ? ['...: -'] : [])
    ];

    return `(${written.join(', ')})`;
  }

  /**
   * Indicates whether a declaration's body, which its text ends with, is the
   * one which a skeleton's has.
   *
   * @param {ModuleText} text The skeleton's text.
   * @param {*} span The span of the body, or of what ends with it.
   * @param {boolean} [isWhole] Whether the span is of the body alone (`true`,
   *   by default).
   * @returns {boolean} Whether it is.
   */
  static hasBody(text, span, isWhole = true) {
    const written = text.textAt(span).replace(/\s+/g, ' ');

    return isWhole
      ? (written === SkeletonUtil.BODY)
      : written.endsWith(`) ${SkeletonUtil.BODY}`);
  }

  static {
    Object.freeze(this);
  }
}
