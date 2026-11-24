import { Program } from '@this/flan-ast';

import { LanguageParser } from '#p/LanguageParser';

/** @typedef {import('@this/flan-ast').Declaration} Declaration */
/** @typedef {import('@this/flan-ast').Expression} Expression */
/** @typedef {import('#p/SourceText').FlanSpan} FlanSpan */

/**
 * The parsing of Flan text, per the manual's Flan page: a statement list,
 * which is what a program is, or the text of one expression. Each method
 * parses one text; a syntax error in it throws a `FabrivalSyntaxError`,
 * located in the text.
 */
export class FlanParser {
  //
  // Static members
  //

  /**
   * Parses the text of one expression. A line break in it is whitespace like
   * any other, since only a statement list ends an expression at one (see
   * {@link #parseProgram}). A `const` declaration is a statement and not an
   * expression, so its text is a syntax error here.
   *
   * @param {string|Iterator<string>} source The text, or an iterator of
   *   chunks delivering it (see `CharStream`).
   * @param {?string} [path] The file path or other designation of the
   *   source, for error locations; `null` if it has none.
   * @returns {Expression} The parsed expression.
   * @throws {Error} Thrown (as a `FabrivalSyntaxError`) if the text is not a
   *   valid expression.
   */
  static parseExpression(source, path = null) {
    const parser = new LanguageParser(source, path);

    return parser.expressionOf(parser.parseExpression(false));
  }

  /**
   * Parses statement-list text, per the manual's Flan page: one or more
   * statements, each an expression or a `const` declaration, each ended by a
   * `;` or by a line break outside every delimiter and comment, with a single
   * `;` allowed at the end. Line breaks between statements are whitespace. An
   * empty list, an empty element, and a second declaration of a name are
   * syntax errors.
   *
   * @param {string|Iterator<string>} source The text, or an iterator of
   *   chunks delivering it (see `CharStream`).
   * @param {?string} [path] The file path or other designation of the
   *   source, for error locations; `null` if it has none.
   * @returns {Program} The parsed program.
   * @throws {Error} Thrown (as a `FabrivalSyntaxError`) if the text is not a
   *   valid statement list.
   */
  static parseProgram(source, path = null) {
    const parser     = new LanguageParser(source, path);
    const statements = [];

    parser.skipToStatement();

    for (;;) {
      statements.push(parser.parseStatement());

      if (!parser.consumeSeparator()) {
        return Program.of(statements, FlanParser.#spanCovering(statements));
      }
    }
  }

  /**
   * Gets the span from the start of the first of some nodes through the end
   * of the last, or `null` if either has none.
   *
   * @param {Array<Expression|Declaration>} nodes The nodes, at least one.
   * @returns {?FlanSpan} The span, or `null` for none.
   */
  static #spanCovering(nodes) {
    const first = nodes[0].span;
    const last  = nodes[nodes.length - 1].span;

    if ((first === null) || (last === null)) {
      return null;
    }

    return {
      path:   first.path,
      start:  first.start,
      length: (last.start + last.length) - first.start
    };
  }

  static {
    Object.freeze(this);
  }
}
