import { FlanAst } from '@this/flan-ast';

import { LanguageParser } from '#p/LanguageParser';

/** @typedef {import('@this/flan-ast').Block} Block */
/** @typedef {import('@this/flan-ast').VarDef} VarDef */
/** @typedef {import('@this/flan-ast').Apply} Apply */
/** @typedef {import('@this/flan-ast').Call} Call */
/** @typedef {import('@this/flan-ast').If} If */
/** @typedef {import('@this/flan-ast').Import} Import */
/** @typedef {import('@this/flan-ast').Intrinsics} Intrinsics */
/** @typedef {import('@this/flan-ast').Literal} Literal */
/** @typedef {import('@this/flan-ast').Loop} Loop */
/** @typedef {import('@this/flan-ast').Function} FlanFunction */
/** @typedef {import('@this/flan-ast').IsVoid} IsVoid */
/** @typedef {import('@this/flan-ast').VarRef} VarRef */
/** @typedef {import('@this/flan-ast').VoidWrangler} VoidWrangler */
/** @typedef {import('#p/SourceText').TextSpan} TextSpan */
/**
 * @typedef {Literal|VarRef|Call|Apply|VoidWrangler|Intrinsics|Block|If
 *   |Loop|FlanFunction|IsVoid} FlanExpression An expression node.
 */
/** @typedef {FlanExpression} ParseRoot What a parse can produce. */

/**
 * The parsing of Flan text, per the manual's Flan page: a top-level program,
 * as `fvi` runs one; a block without braces, as `flan` runs one; or the text
 * of one expression. Each method
 * parses one text; a syntax error in it throws a `FlanSyntaxError`,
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
   * any other, since only a list of statements ends an expression at one (see
   * {@link #parseTopLevelProgram}). A `const` declaration is a statement and
   * not an expression, so its text is a syntax error here.
   *
   * @param {string|Iterator<string>} source The text, or an iterator of
   *   chunks delivering it (see `CharStream`).
   * @param {?string} [path] The file path or other designation of the
   *   source, for error locations; `null` if it has none.
   * @returns {FlanExpression} The parsed expression's node.
   * @throws {Error} Thrown (as a `FlanSyntaxError`) if the text is not a
   *   valid expression.
   */
  static parseExpression(source, path = null) {
    const parser = new LanguageParser(source, path);

    return FlanParser.#rooted(
      parser.expressionOf(parser.parseExpression(false)), path);
  }

  /**
   * Parses the text of a top-level program, as `fvi` runs one, per the
   * manual's Flan page: one or more statements, each an expression, a
   * declaration, or an assignment, each ended by a `;` or by a line break
   * outside every delimiter and comment, with a single `;` allowed at the
   * end. Line breaks between statements are whitespace. An empty program, an
   * empty element, a second declaration of a name, and a `=>` statement are
   * syntax errors. The program is a function (see
   * `LanguageParser#topLevelProgramOf`): of the function to emit its results
   * with, and of the value it runs against, if it has one, under the given
   * name; each expression statement emits its value, unless it produces
   * `void`.
   *
   * @param {string|Iterator<string>} source The text, or an iterator of
   *   chunks delivering it (see `CharStream`).
   * @param {?string} [path] The file path or other designation of the
   *   source, for error locations; `null` if it has none.
   * @param {?string} [item] The name the value the program runs against is
   *   bound to, or `null` (the default) if it runs against none.
   * @returns {FlanFunction} The parsed program.
   * @throws {Error} Thrown (as a `FlanSyntaxError`) if the text is not a
   *   valid top-level program.
   */
  static parseTopLevelProgram(source, path = null, item = null) {
    const parser     = new LanguageParser(source, path);
    /** @type {Array<Import>} */
    const imports    = [];
    const statements = [];

    parser.openImports();
    parser.skipToStatement();

    for (;;) {
      const statement = parser.parseStatement();

      if (statement.kind === 'import') {
        imports.push(/** @type {Import} */ (statement));
      } else {
        statements.push(statement);
      }

      if (!parser.consumeSeparator()) {
        break;
      }
    }

    if (statements.length === 0) {
      // Imports and nothing else: the program lacks its statement, as an
      // empty one does, and the parse of one reports it.
      parser.parseStatement();
    }

    return FlanParser.#rooted(
      parser.topLevelProgramOf(/** @type {*} */ (statements),
        FlanParser.#spanCovering([...imports, ...statements]), item, imports),
      path);
  }

  /**
   * Parses the text of a block without its braces, per the manual's Flan
   * page: statements, ended as a top-level program's are, and optionally a
   * final `=>` statement, whose expression is the block's result. A program
   * that `flan` runs is one. An empty text, an empty element, a second
   * declaration of a name, and a `=>` statement anywhere but last are syntax
   * errors.
   *
   * @param {string|Iterator<string>} source The text, or an iterator of
   *   chunks delivering it (see `CharStream`).
   * @param {?string} [path] The file path or other designation of the
   *   source, for error locations; `null` if it has none.
   * @param {{ origin?: object }} [options] The read options; see
   *   `CharStream.optionsFrom()`: `origin`, the line and column the text
   *   starts at, as an input stream gives it for text after earlier reads.
   * @returns {Block} The parsed block.
   * @throws {Error} Thrown (as a `FlanSyntaxError`) if the text is not a
   *   valid block.
   */
  static parseBlock(source, path = null, options = {}) {
    const parser = new LanguageParser(source, path, options);

    parser.openImports();

    return FlanParser.#rooted(
      FlanParser.#blockOf(parser, parser.parseBlockBody(null)), path);
  }

  /**
   * Parses text which is either one expression or a block without its
   * braces (see {@link #parseBlock}): one expression if it is a single
   * statement which is an expression, with no `;` and no `=>`, and a block
   * otherwise. For `flan --eval`, which prints the expression's value, or the
   * block's.
   *
   * @param {string|Iterator<string>} source The text, or an iterator of
   *   chunks delivering it (see `CharStream`).
   * @param {?string} [path] The file path or other designation of the
   *   source, for error locations; `null` if it has none.
   * @returns {FlanExpression} The parsed expression, which is a `Block` if
   *   the text is a block.
   * @throws {Error} Thrown (as a `FlanSyntaxError`) if the text is
   *   neither.
   */
  static parseExpressionOrBlock(source, path = null) {
    const parser = new LanguageParser(source, path);

    parser.openImports();

    const body   = parser.parseBlockBody(null);
    const { imports, statements, result, separated } = body;

    const root = ((result === null) && !separated && (statements.length === 1)
        && (imports.length === 0)
        && FlanAst.isExpression(statements[0])
        && !parser.isFunctionStatement(statements[0]))
      ? /** @type {FlanExpression} */ (statements[0])
      : FlanParser.#blockOf(parser, body);

    return FlanParser.#rooted(root, path);
  }

  /**
   * Makes the block for a parsed block without braces, whose span covers its
   * statements and result.
   *
   * @param {LanguageParser} parser The parser which parsed it.
   * @param {{ imports: Array<Import>, statements: Array<*>,
   *   result: ?FlanExpression }} body The parsed imports, statements, and
   *   result.
   * @returns {Block} The block.
   */
  static #blockOf(parser, { imports, statements, result }) {
    const parts = [...imports, ...statements];

    if (result !== null) {
      parts.push(result);
    }

    return parser.blockOf(statements, result,
      (parts.length === 0) ? null : FlanParser.#spanCovering(parts), null,
      imports);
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
