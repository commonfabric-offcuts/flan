import { FlanAst, Program } from '@this/flan-ast';

import { LanguageParser } from '#p/LanguageParser';

/** @typedef {import('@this/flan-ast').VarDef} VarDef */
/** @typedef {import('@this/flan-ast').Apply} Apply */
/** @typedef {import('@this/flan-ast').Call} Call */
/** @typedef {import('@this/flan-ast').Construction} Construction */
/** @typedef {import('@this/flan-ast').Intrinsics} Intrinsics */
/** @typedef {import('@this/flan-ast').Literal} Literal */
/** @typedef {import('@this/flan-ast').VarRef} VarRef */
/** @typedef {import('@this/flan-ast').VoidWrangler} VoidWrangler */
/** @typedef {import('#p/SourceText').TextSpan} TextSpan */
/**
 * @typedef {Literal|VarRef|Construction|Call|Apply|VoidWrangler|Intrinsics}
 * FlanExpression An expression node.
 */
/** @typedef {Program|FlanExpression} ParseRoot What a parse can produce. */

/**
 * The parsing of Flan text, per the manual's Flan page: a statement list,
 * which is what a program is, or the text of one expression. Each method
 * parses one text; a syntax error in it throws a `FabrivalSyntaxError`,
 * located in the text. Every node of the result has a span (see the
 * manual's page on Flan AST types); the source's path, if it has one, is in
 * the root's span alone, and the other nodes inherit it.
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
   * @returns {FlanExpression} The parsed expression's node.
   * @throws {Error} Thrown (as a `FabrivalSyntaxError`) if the text is not a
   *   valid expression.
   */
  static parseExpression(source, path = null) {
    const parser = new LanguageParser(source, path);

    return FlanParser.#rooted(
      parser.expressionOf(parser.parseExpression(false)), path);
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
        return FlanParser.#rooted(
          Program.of(statements, FlanParser.#spanCovering(statements)), path);
      }
    }
  }

  /**
   * Gives the root of a parse the source's path, if there is one, which the
   * nodes inside it inherit.
   *
   * @template {ParseRoot} T
   * @param {T} root The root.
   * @param {?string} path The path, or `null` for none.
   * @returns {T} The root, with the path in its span if there is one.
   */
  static #rooted(root, path) {
    return (path === null) ? root : FlanAst.withPath(root, path);
  }

  /**
   * Gets the span from the start of the first of some nodes through the end
   * of the last.
   *
   * @param {Array<*>} nodes The nodes, at least one, each
   *   with a span from the parser.
   * @returns {TextSpan} The span.
   */
  static #spanCovering(nodes) {
    const first = /** @type {TextSpan} */ (nodes[0].span);
    const last  = /** @type {TextSpan} */ (nodes[nodes.length - 1].span);

    return {
      start:  first.start,
      length: (last.start + last.length) - first.start
    };
  }

  static {
    Object.freeze(this);
  }
}
