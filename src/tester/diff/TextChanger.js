/** @typedef {import('./GeneratorRandom.js').GeneratorRandom} GeneratorRandom */

/**
 * Maker of texts which mostly do not parse, out of ones which do, by changes to
 * a few tokens: so that errors, and where they are located, are compared.
 * Runtime-neutral.
 */
export class TextChanger {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {RegExp} Matcher for a token, or for a run of whitespace. */
  static #TOKEN_REGEX = /\s+|\w+|"(?:[^"\\\n]|\\.)*"|=>|\.{2,3}|./gsu;

  /** @type {ReadonlyArray<string>} What may replace a token. */
  static REPLACEMENTS = Object.freeze([
    '(', ')', '[', ']', '{', '}', ',', ';', ':', '::', '?', '??', '=>', '=',
    '.', '..', '...', '#', '@', '$', '`', '"', '\\', '\n', '//', '/*', '-',
    '!', '&&', '0', '1.5', 'x', 'fn', 'const', 'let', 'if', 'hole', 'void',
    'class', 'return', '\u00e9', '\u{1f600}', '\u0000', '\u2028'
  ]);

  /**
   * Makes a text of a program's, with one or two of its tokens left out,
   * repeated, or replaced by another.
   *
   * @param {GeneratorRandom} random The random source.
   * @param {string} text The program's text.
   * @returns {string} The changed text.
   */
  static changed(random, text) {
    const tokens = text.match(TextChanger.#TOKEN_REGEX) ?? [];
    const count  = random.chance(0.25) ? 2 : 1;

    for (let i = 0; (i < count) && (tokens.length > 0); i++) {
      const at = random.below(tokens.length);

      tokens.splice(at, 1, ...random.pick([
        [],
        [tokens[at], tokens[at]],
        [random.pick(TextChanger.REPLACEMENTS)]
      ]));
    }

    return tokens.join('');
  }

  static {
    Object.freeze(this);
  }
}
