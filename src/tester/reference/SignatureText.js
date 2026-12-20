/** @typedef {import('./ReferenceArg.js').ReferenceArg} ReferenceArg */
/**
 * @typedef {import('./ReferenceFunction.js').ReferenceFunction}
 *   ReferenceFunction
 */

/**
 * The text of signatures, and of their parts, in the docs' notation (see "Form"
 * in `docs/development/documentation-guidelines.md`). Runtime-neutral.
 */
export class SignatureText {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {number} The most characters which a signature has on one line. */
  static WIDTH = 80;

  /**
   * Writes an argument as a signature does.
   *
   * @param {ReferenceArg} arg The argument.
   * @param {?string} [type] The type to give it: by default, its own; or
   *   `null` for none.
   * @returns {string} The text.
   */
  static argOf(arg, type = arg.type) {
    const written = SignatureText.typed(
      arg.name ?? '-', type, arg.isOptional);

    switch (arg.kind) {
      case 'rest':        return `...${written}`;
      case 'keywordRest': return `...: ${written}`;
      case 'keyword':     return `${arg.key}: ${written}`;
      case 'optKeyword':  return `${arg.key}: ${written}`;
      default:            return written;
    }
  }

  /**
   * Writes a function's arguments as a summary has them, with no types. A
   * keyword argument whose name is its keyword is in the shorthand for that,
   * `:name`.
   *
   * @param {ReferenceFunction} item The function.
   * @returns {string} The arguments, in their parentheses.
   */
  static briefArgsOf(item) {
    const args = item.args.map((arg) => {
      const { name, key, isOptional } = arg;

      return ((key !== null) && (key === name))
        ? `:${SignatureText.typed(name, null, isOptional)}`
        : SignatureText.argOf(arg, null);
    });

    return `(${args.join(', ')})`;
  }

  /**
   * Writes a function's signature: on one line if it fits, and otherwise with
   * an argument on each.
   *
   * @param {ReferenceFunction} item The function.
   * @param {string} [name] The name to write, by default the function's.
   * @returns {Array<string>} The lines.
   */
  static signatureOf(item, name = item.name) {
    const { args, resultType, resultIsOptional } = item;
    const written = args.map((arg) => SignatureText.argOf(arg));
    const result  = (resultType === null)
      ? ''
      : ` :: ${resultIsOptional ? '?' : ''}${resultType}`;
    const line    = `${name}(${written.join(', ')})${result}`;

    if ((line.length <= SignatureText.WIDTH) || (args.length === 0)) {
      return [line];
    }

    return [
      `${name}(`,
      ...written.map((arg, i) =>
        `  ${arg}${(i === written.length - 1) ? '' : ','}`),
      `)${result}`
    ];
  }

  /**
   * Writes a name with its type, and with a `?` if it may be absent: before
   * the type, or after the name if it has none.
   *
   * @param {string} name The name.
   * @param {?string} type The type, or `null` for none.
   * @param {boolean} isOptional Whether what it names may be absent.
   * @returns {string} The text.
   */
  static typed(name, type, isOptional) {
    const opt = isOptional ? '?' : '';

    return (type === null) ? `${name}${opt}` : `${name} :: ${opt}${type}`;
  }

  static {
    Object.freeze(this);
  }
}
