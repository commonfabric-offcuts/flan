import { FlanArgError, FlanSyntaxError } from '@this/error';
import {
  Call, ClassChecks, Completion, FlanAst, FreeVariables, IgnoredResults, Import,
  LoopBreaks, OwnDeclarationUses, PlainVoids, Program, UniversalPrelude,
  UnusedBindings, VarDef, VarRef
} from '@this/flan-ast';

import { LanguageParser } from '#p/LanguageParser';

/** @typedef {import('@this/flan-ast').Block} Block */
/** @typedef {import('@this/flan-ast').Message} Message */
/** @typedef {import('@this/flan-ast').Class} Class */
/** @typedef {import('@this/flan-ast').GuardCheck} GuardCheck */
/** @typedef {import('@this/flan-ast').If} If */
/** @typedef {import('@this/flan-ast').Intrinsics} Intrinsics */
/** @typedef {import('@this/flan-ast').Literal} Literal */
/** @typedef {import('@this/flan-ast').Loop} Loop */
/** @typedef {import('@this/flan-ast').Function} FlanFunction */
/** @typedef {import('@this/flan-ast').IsVoid} IsVoid */
/** @typedef {import('@this/flan-ast').Throw} Throw */
/** @typedef {import('@this/flan-ast').StaticRef} StaticRef */
/** @typedef {import('@this/flan-ast').Super} Super */
/** @typedef {import('@this/flan-ast').SuperConstruct} SuperConstruct */
/** @typedef {import('@this/flan-ast').Try} Try */
/** @typedef {import('@this/flan-ast').VoidWrangler} VoidWrangler */
/** @typedef {import('#p/SourceText').TextSpan} TextSpan */
/**
 * @typedef {(problem: FlanSyntaxError) => void} OnProblem
 * Function called with each problem which is found in a text once all of it is
 * parsed, by the checks of the whole of it.
 */
/**
 * @typedef {Parameters<
 *   typeof import('@this/flan-ast').Project.notAllowedMessageOf>[0]}
 *   NotInProject
 * A kind of program which cannot declare a project.
 */
/**
 * @typedef {Literal|VarRef|Call|Message|VoidWrangler|Intrinsics|Block|If
 *   |Loop|FlanFunction|Class|IsVoid|GuardCheck|Try|Throw|Super
 *   |SuperConstruct|StaticRef} FlanExpression
 *   An expression node.
 */
/** @typedef {FlanExpression|Program} ParseRoot What a parse can produce. */

/**
 * The parsing of Flan text, per the manual's pages on Flan: a program, as `fvi`
 * runs one (a top-level program) or as `flan` does (a block without braces),
 * each a `Program`, with its imports and its body; a block without braces
 * alone; or the text of one expression. Each method parses one text; a syntax
 * error in it throws a `FlanSyntaxError`, located in the text. Every node of
 * the result has a span (see the manual's page on Flan AST types); the source's
 * path, if it has one, is in the root's span alone, and the other nodes inherit
 * it.
 *
 * Each method takes the option `docs`: `true` to keep the text of the doc
 * comments in the result, as the `doc` of the `Program` (the file's), of a
 * declaration, a function statement, or a class or its member, and of an
 * argument (its entry in its function's `* args:`), and the `resultDoc` of
 * a function (its `* returns:`); or `false` (the
 * default) to leave it out. Either way, where each doc comment is, and a
 * function's section of arguments and result, are checked.
 */
export class FlanParser {
  //
  // Static members
  //

  /** @type {string} The name the top-level form binds its vat's exit to. */
  static #EXIT_NAME = 'exit';

  /**
   * @type {VarDef} The declaration of the top-level form's `exit`, which a
   * top-level program has when it uses the name without binding it: the
   * vat's own exit breaker, from its intrinsics, without a span, since the
   * program does not write it.
   */
  static #EXIT_DECLARATION = VarDef.of(FlanParser.#EXIT_NAME,
    Call.of(VarRef.of(UniversalPrelude.INTRINSICS_NAME),
      `get ${FlanParser.#EXIT_NAME}`, []));

  /**
   * Parses the text of one expression. A line break in it is whitespace like
   * any other, since only a list of statements ends an expression at one (see
   * {@link #parseTopLevelProgram}). A `const` declaration is a statement and
   * not an expression, so its text is a syntax error here.
   *
   * @param {string} source The text.
   * @param {?string} [path] The file path or other designation of the
   *   source, for error locations; `null` if it has none.
   * @param {{ docs?: boolean }} [options] The parse options (see the class
   *   header).
   * @returns {FlanExpression} The parsed expression's node.
   * @throws {Error} Thrown (as a `FlanSyntaxError`) if the text is not a
   *   valid expression.
   */
  static parseExpression(source, path = null, options = {}) {
    const parser = FlanParser.#parserOf(source, path, options);

    return FlanParser.#rooted(parser,
      parser.expressionOf(parser.parseExpression(false)), path);
  }

  /**
   * Parses the text of a top-level program, as `fvi` runs one, per the manual's
   * page on programs: its imports, if it has any, and then its statements, if
   * it has any, each an expression, a declaration, or an assignment, each ended
   * by a `;` or by a line break outside every delimiter and comment, with a
   * single `;` allowed at the end of one. Line breaks between statements are
   * whitespace. An empty element, a second declaration of a name, and a `=>`
   * statement are syntax errors, and so is an import of the name the value the
   * program runs against is bound to. The program's body is a function (see
   * `LanguageParser#topLevelProgramOf`): of the function to emit its results
   * with, and of the value it runs against, if it has one, under the given
   * name; each expression statement emits its value, unless it produces `void`.
   * Its imports are around the function.
   *
   * @param {string} source The text.
   * @param {?string} [path] The file path or other designation of the
   *   source, for error locations; `null` if it has none.
   * @param {?string} [itemName] The name the value the program runs
   *   against is bound to, or `null` (the default) if it runs against none.
   * @param {ReadonlyArray<Import>} [prelude] Imports the program has without
   *   writing them, after the universal prelude's (see {@link
   *   #preludeOf}) and before its own: a command-line program's prelude,
   *   or none (the default); see {@link #parseEvalProgram}.
   * @param {{ docs?: boolean }} [options] The parse options (see the class
   *   header).
   * @returns {Program} The parsed program, whose body is a `Function`.
   * @throws {Error} Thrown (as a `FlanSyntaxError`) if the text is not a
   *   valid top-level program.
   */
  static parseTopLevelProgram(source, path = null, itemName = null,
      prelude = [], options = {}) {
    const whole = FlanParser.#preludeOf(prelude);
    const { parser, parsed } = FlanParser.#parsedOf(source, path, options,
      (toOpen, taken) => {
        toOpen.openImports(
          (itemName === null) ? [] : [itemName], whole, [], taken);
        toOpen.openProject('topLevel');
      },
      FlanParser.#topLevelStatementsOf);
    const { imports, statements } = parsed;

    const span     = FlanParser.#spanCovering([...imports, ...statements]);
    const bodySpan = FlanParser.#spanCovering(statements);
    let   body     = parser.topLevelProgramOf(
      /** @type {*} */ (statements), bodySpan, itemName);

    if (FlanParser.#usesExit(body, [...whole, ...imports])) {
      // The top-level form's prelude: `exit`, the vat's own exit breaker,
      // for a program which uses the name where it does not bind it.
      body = parser.topLevelProgramOf(
        /** @type {*} */ (statements), bodySpan, itemName,
        FlanParser.#EXIT_DECLARATION);
    }

    return FlanParser.#rooted(parser,
      Program.of(FlanParser.#importsOf(parser, whole, imports, body), body,
        span, parser.fileDoc),
      path);
  }

  /**
   * Parses the text of a prelude: import statements and nothing else, the
   * imports a program is then parsed after (as a vat's maker writes the
   * imports its program gets; see the manual's page on `vats`).
   *
   * @param {string} source The text.
   * @param {?string} [path] The designation of the source, for error
   *   locations; `null` if it has none.
   * @returns {Array<Import>} The imports, in order. Each has the path in its
   *   span, as the program which has them is of another text.
   * @throws {Error} Thrown (as a `FlanSyntaxError`) if the text has anything
   *   but import statements.
   */
  static parseImports(source, path = null) {
    const parser = FlanParser.#parserOf(source, path, {});

    parser.openImports([], FlanParser.#preludeOf([]));
    parser.openPrelude();

    const { imports } = parser.parseBlockBody(null);

    return (path === null)
      ? imports
      : imports.map((node) => FlanAst.withPath(node, path));
  }

  /**
   * Parses the text of a program as `flan` runs one, per the manual's page on
   * programs: the declaration of its project, if it has one, then its imports,
   * if it has any, and then a block without its braces (see {@link
   * #parseBlock}), the program's body. Its prelude is the universal one (see
   * {@link #preludeOf}).
   *
   * @param {string} source The text.
   * @param {?string} [path] The file path or other designation of the
   *   source, for error locations; `null` if it has none.
   * @param {{ origin?: object, docs?: boolean,
   *   notInProject?: ?NotInProject, onProblem?: ?OnProblem }} [options]
   *   The read and parse options: `origin`, the line and column the text starts
   *   at, as an input stream gives it for text after earlier reads (see
   *   `CharStream.optionsFrom()`); `docs` (see the class header); and
   *   `notInProject`, the kind of program it is, if it is one which cannot
   *   declare a project (`null`, by default, for one which can); and
   *   `onProblem`, function to call with each problem which does not keep the
   *   text from being parsed (`null`, by default, to throw the first).
   * @param {Array<Import>} [prelude] The imports of a prelude, before the
   *   program's own (see {@link #parseImports}); none by default.
   * @returns {Program} The parsed program, whose body is a `Block`.
   * @throws {Error} Thrown (as a `FlanSyntaxError`) if the text is not a
   *   valid program.
   */
  static parseProgram(source, path = null, options = {}, prelude = []) {
    const {
      notInProject = null, onProblem = null, ...parseOptions
    } = options ?? {};

    if ((notInProject !== null) && (typeof notInProject !== 'string')) {
      throw FlanArgError.mustBe('notInProject', 'string|null');
    }

    const whole = FlanParser.#preludeOf(prelude);
    const { parser, parsed } = FlanParser.#parsedOf(source, path, parseOptions,
      (toOpen, taken) => {
        toOpen.openImports([], whole, [], taken);
        toOpen.openProject(notInProject);
      },
      (toParse) => toParse.parseBlockBody(null));
    const body   = FlanParser.#blockOf(parser, parsed);

    return FlanParser.#rooted(parser,
      FlanParser.#programOf(
        FlanParser.#importsOf(parser, whole, parsed.imports, body),
        parsed.imports, body, parser),
      path, {}, [], onProblem);
  }

  /**
   * Parses the text of a module, per the manual's page on import sources: a
   * program as {@link #parseProgram} parses one, whose top-level `const`,
   * function, and class statements may be written with `export`, and which
   * has no `=>` statement at its top level. The program's `exports` are the
   * names exported, in order.
   *
   * The option `builtIns` is for a module which declares what is built in, as
   * a declaration skeleton does: the names of what it declares. The universal
   * prelude of the module lacks those names, so that the module can declare
   * them, and the classes so named may have the methods which no other class
   * may define (see `ClassChecks.allOf()`). Only the implementation uses it:
   * no program can.
   *
   * @param {string} source The text.
   * @param {?string} [path] The source's designation, for error locations;
   *   `null` if it has none.
   * @param {{ origin?: object, docs?: boolean,
   *   builtIns?: ReadonlyArray<string>, onProblem?: ?OnProblem }} [options]
   *   The read and parse options (see {@link #parseProgram}), and `builtIns`
   *   (none, by default).
   * @param {ReadonlyArray<Import>} [prelude] The imports of a prelude, before
   *   the module's own (see {@link #parseImports}); none by default.
   * @returns {Program} The parsed module.
   * @throws {Error} Thrown (as a `FlanSyntaxError`) if the text is not a
   *   valid module.
   */
  static parseModule(source, path = null, options = {}, prelude = []) {
    const {
      builtIns = [], onProblem = null, ...parseOptions
    } = options ?? {};

    if (!(Array.isArray(builtIns)
        && builtIns.every((name) => (typeof name === 'string')))) {
      throw FlanArgError.mustBe('builtIns', 'Array<string>');
    }

    const whole = FlanParser.#preludeOf(prelude, builtIns);
    const { parser, parsed } = FlanParser.#parsedOf(source, path, parseOptions,
      (toOpen, taken) => {
        toOpen.openImports([], whole, builtIns, taken);
        toOpen.openProject('module');
        toOpen.openModule();
      },
      (toParse) => toParse.parseBlockBody(null));
    const body   = FlanParser.#blockOf(parser, parsed);

    return FlanParser.#rooted(parser,
      FlanParser.#programOf(
        FlanParser.#importsOf(parser, whole, parsed.imports, body),
        parsed.imports, body, parser, parsed.exports),
      path, {}, builtIns, onProblem);
  }

  /**
   * Parses the text of a block without its braces, per the manual's page on
   * blocks: statements, ended as a top-level program's are, and optionally a
   * final `=>` statement, whose expression is the block's result. A program's
   * body is one (see {@link #parseProgram}), but the text here is the block
   * alone, so an `import` in it is a syntax error. An empty element, a second
   * declaration of a name, and a `=>` statement anywhere but last are syntax
   * errors too; an empty text is a block with no statements.
   *
   * @param {string} source The text.
   * @param {?string} [path] The file path or other designation of the
   *   source, for error locations; `null` if it has none.
   * @param {{ origin?: object, docs?: boolean }} [options] The read and
   *   parse options; see {@link #parseProgram}. A block has nowhere to keep
   *   the file's doc comment's text.
   * @returns {Block} The parsed block.
   * @throws {Error} Thrown (as a `FlanSyntaxError`) if the text is not a
   *   valid block.
   */
  static parseBlock(source, path = null, options = {}) {
    const parser = FlanParser.#parserOf(source, path, options);

    return FlanParser.#rooted(parser,
      FlanParser.#blockOf(parser, parser.parseBlockBody(null)), path);
  }

  /**
   * Parses the text of a program as `flan --eval` runs one: as {@link
   * #parseProgram} does, but with a body which is one expression if the
   * program, after its imports, is a single statement which is an
   * expression, with no `;` and no `=>`, and a block otherwise. For `flan
   * --eval`, which prints the expression's value, or the block's. A prelude
   * is imports the program has without writing them: the universal one
   * (see {@link #preludeOf}), and the given one, if any, as a command-line
   * program has its context's. They are the first of the program's
   * imports, and declared as its own are, so that the program may not
   * declare their names again; a namespace import among them binds what
   * the program's references to it name, as the program's own do.
   *
   * @param {string} source The text.
   * @param {?string} [path] The file path or other designation of the
   *   source, for error locations; `null` if it has none.
   * @param {ReadonlyArray<Import>} [prelude] The given prelude's imports,
   *   in order, or none (the default).
   * @param {{ docs?: boolean }} [options] The parse options (see the class
   *   header).
   * @returns {Program} The parsed program, whose body is the expression or
   *   the `Block`.
   * @throws {Error} Thrown (as a `FlanSyntaxError`) if the text is not a
   *   valid program.
   */
  static parseEvalProgram(source, path = null, prelude = [], options = {}) {
    return FlanParser.#evalProgramOf(
      source, path, prelude, options, 'eval').program;
  }

  /**
   * Parses the text of a program whose body is to be one expression: as
   * {@link #parseEvalProgram} does, where the text has one. The node of an
   * expression may be a `Block`, as that of a `while` is, so a program's body
   * does not tell whether it was written as one.
   *
   * @param {string} source The text.
   * @param {?string} [path] The file path or other designation of the
   *   source, for error locations; `null` if it has none.
   * @param {ReadonlyArray<Import>} [prelude] The given prelude's imports,
   *   in order, or none (the default).
   * @returns {?Program} The parsed program, or `null` if its text is a valid
   *   program, but one of statements.
   * @throws {Error} Thrown (as a `FlanSyntaxError`) if the text is not a
   *   valid program.
   */
  static parseExpressionProgram(source, path = null, prelude = []) {
    const { isExpression, program } =
      FlanParser.#evalProgramOf(source, path, prelude, {}, 'expression');

    return isExpression ? program : null;
  }

  /**
   * Parses the text of one interactive REPL entry: as {@link
   * #parseEvalProgram} does, except that `priorBindings` supplies the names
   * already declared in the session (for assignment mutability and
   * redeclaration checks), a plain top-level assignment `x = expr` to an
   * undeclared name declares `x` as a `let`, when there is no `=>` and the
   * last top-level statement is an expression its value is the entry's value
   * (whether or not a `;` follows, allowing `void`), and top-level
   * definitions and imports are not flagged as unused (because later entries
   * may read them).
   *
   * @param {string} source The entry's text.
   * @param {?string} [path] The designation of the source for error
   *   locations, or `null` (the default) for none.
   * @param {ReadonlyMap<string, string>} [priorBindings] The session's prior
   *   declared bindings, by name and kind (`const`, `let`, `let?`, `function`,
   *   `class`, `import`, `namespace`); empty by default.
   * @param {ReadonlyArray<Import>} [prelude] Prelude imports (including the
   *   command-line prelude and any namespace imports from earlier entries);
   *   empty by default.
   * @param {{ docs?: boolean }} [options] The parse options (see the class
   *   header).
   * @returns {{ program: Program, topBlocks: Readonly<Set<Block>> }} The
   *   parsed entry and the set of synthesized top-level `Block` nodes (empty
   *   when the body is a single expression).
   * @throws {Error} Thrown (as a `FlanSyntaxError`) if the text is not a
   *   valid entry.
   */
  static parseReplEntry(source, path = null, priorBindings = new Map(),
      prelude = [], options = {}) {
    const whole = FlanParser.#preludeOf(prelude);
    const { parser, parsed } = FlanParser.#parsedOf(source, path, options,
      (toOpen, taken) => {
        toOpen.openImports([], whole, [], taken);
        toOpen.openProject('session');
        toOpen.openRepl(priorBindings);
      },
      (toParse) => toParse.parseBlockBody(null));
    const { imports, statements, result } = parsed;
    /** @type {Set<Block>} */
    const topBlocks = new Set();
    let   body;

    if ((result === null) && (statements.length !== 0)) {
      const last = statements[statements.length - 1];
      const lastIsExpr = FlanAst.isExpression(last)
        && !parser.isFunctionStatement(last);

      if (lastIsExpr && (statements.length === 1)) {
        body = /** @type {FlanExpression} */ (last);
      } else if (lastIsExpr) {
        body = FlanParser.#blockOf(parser, {
          statements: statements.slice(0, -1),
          result:     /** @type {FlanExpression} */ (last),
          resultOpt:  true
        }, topBlocks);
      } else {
        body = FlanParser.#blockOf(parser, parsed, topBlocks);
      }
    } else {
      body = FlanParser.#blockOf(parser, parsed, topBlocks);
    }

    const program = FlanParser.#rooted(parser,
      FlanParser.#programOf(
        FlanParser.#importsOf(parser, whole, imports, body), imports, body,
        parser),
      path, {
        allowUnusedTopBlocks: (topBlocks.size === 0) ? null : topBlocks,
        allowUnusedImports:   true
      });

    return Object.freeze({ program, topBlocks });
  }

  /**
   * Makes the block for a parsed block without braces, whose span covers its
   * statements and result.
   *
   * @param {LanguageParser} parser The parser which parsed it.
   * @param {{ statements: Array<*>, result: ?FlanExpression,
   *   resultOpt: boolean }} body The parsed statements and result, and
   *   whether the result is marked with `?`.
   * @param {?Set<Block>} [outBlocks] When non-null, every synthesized `Block`
   *   is added to this set.
   * @returns {Block} The block.
   */
  static #blockOf(parser, { statements, result, resultOpt }, outBlocks = null) {
    const parts = [...statements];

    if (result !== null) {
      parts.push(result);
    }

    return parser.blockOf(statements, result,
      FlanParser.#spanCovering(parts), null, resultOpt, outBlocks);
  }

  /**
   * Parses the text of a program as {@link #parseEvalProgram} does, and tells
   * whether its body is one expression as written.
   *
   * @param {string} source The text.
   * @param {?string} path The source's designation, or `null` for none.
   * @param {ReadonlyArray<Import>} prelude The given prelude's imports.
   * @param {{ docs?: boolean }} options The parse options.
   * @param {NotInProject} notInProject The kind of program it is, which cannot
   *   declare a project.
   * @returns {{ program: Program, isExpression: boolean }} The program, and
   *   whether it is one of an expression, rather than of statements.
   */
  static #evalProgramOf(source, path, prelude, options, notInProject) {
    const whole = FlanParser.#preludeOf(prelude);
    const { parser, parsed } = FlanParser.#parsedOf(source, path, options,
      (toOpen, taken) => {
        toOpen.openImports([], whole, [], taken);
        toOpen.openProject(notInProject);
      },
      (toParse) => toParse.parseBlockBody(null));
    const { imports, statements, result, separated } = parsed;

    const isExpression = (result === null) && !separated
      && (statements.length === 1) && FlanAst.isExpression(statements[0])
      && !parser.isFunctionStatement(statements[0]);
    const body         = isExpression
      ? /** @type {FlanExpression} */ (statements[0])
      : FlanParser.#blockOf(parser, parsed);
    const program      = FlanParser.#rooted(parser,
      FlanParser.#programOf(
        FlanParser.#importsOf(parser, whole, imports, body), imports, body,
        parser),
      path);

    return { isExpression, program };
  }

  /**
   * Indicates whether a top-level program's body uses `exit` without
   * binding it: whether it refers to the name free, and no import (the
   * prelude's or its own) binds it.
   *
   * @param {FlanFunction} body The program's body.
   * @param {ReadonlyArray<Import>} imports The program's imports, the
   *   prelude's and its own.
   * @returns {boolean} The result.
   */
  static #usesExit(body, imports) {
    const name = FlanParser.#EXIT_NAME;

    if (!FreeVariables.of(body).includes(name)) {
      return false;
    }

    return !imports.some((node) => (node.namespace === name)
      || node.bindings.some((b) => b.name === name));
  }

  /**
   * Gets a parsed program's imports, whole (see
   * `LanguageParser#importsWithRefs`): the prelude's, of those the program
   * uses, and then its own. The prelude makes its names available as imports
   * which the program does not write. The program's AST has only those of them
   * whose names the program refers to, since any other would have no effect on
   * it.
   *
   * @param {LanguageParser} parser The parser which parsed it.
   * @param {ReadonlyArray<Import>} prelude The prelude's imports.
   * @param {ReadonlyArray<Import>} imports The program's own imports.
   * @param {FlanExpression} body The program's body.
   * @returns {Array<Import>} The imports, in order.
   */
  static #importsOf(parser, prelude, imports, body) {
    const whole = parser.importsWithRefs([...prelude, ...imports]);

    if (prelude.length === 0) {
      return whole;
    }

    const used = new Set(FreeVariables.of(body));
    /** @type {Array<Import>} */
    const result = [];

    for (const [i, node] of whole.entries()) {
      if (i >= prelude.length) {
        result.push(node);
      } else if (node.namespace !== null) {
        if (node.bindings.length !== 0) {
          result.push(node);
        }
      } else {
        const bindings = node.bindings.filter((b) => used.has(b.name));

        if (bindings.length !== 0) {
          result.push(Import.of(node.source, [...bindings], node.span));
        }
      }
    }

    return result;
  }

  /**
   * Gets the whole prelude of a program parse: the universal prelude's
   * imports (`UniversalPrelude`), which every program has, then the given
   * prelude's.
   *
   * @param {ReadonlyArray<Import>} prelude The given prelude's imports.
   * @param {ReadonlyArray<string>} [without] The names which the universal
   *   prelude is to lack (none, by default).
   * @returns {Array<Import>} The whole prelude's imports, in order.
   */
  static #preludeOf(prelude, without = []) {
    const universal = (without.length === 0)
      ? UniversalPrelude.IMPORTS
      : UniversalPrelude.importsOfUsed(
        UniversalPrelude.CLASS_NAMES, new Set(without));

    return [...universal, ...prelude];
  }

  /**
   * Makes the program for parsed imports and a body, with the file's doc
   * comment, the project, and the exports of modules which the parser has read.
   * Its span covers the declaration of the project, the imports and the exports
   * of modules the text wrote, and the body.
   *
   * @param {Array<Import>} imports The imports, a prelude's included.
   * @param {Array<Import>} written The imports the text wrote.
   * @param {FlanExpression} body The body.
   * @param {LanguageParser} parser The parser which parsed it.
   * @param {Array<string>} [exports] The names a module exports; none by
   *   default.
   * @returns {Program} The program.
   */
  static #programOf(imports, written, body, parser, exports = []) {
    const { fileDoc, moduleExports, project, projectSpan } = parser;
    // The imports and the exports of modules are in any order.
    const parts = [
      { span: projectSpan },
      ...[...written, ...moduleExports].sort(
        (a, b) => (a.span?.start ?? 0) - (b.span?.start ?? 0)),
      body
    ].filter((part) => part.span !== null);

    return Program.of(imports, body, FlanParser.#spanCovering(parts), fileDoc,
      exports, project, [...moduleExports]);
  }

  /**
   * Parses what is in a program's text, once, or if the name which the parser
   * made for a namespace reference turns out to be another variable's, again,
   * with that and the like to avoid (see
   * `LanguageParser#takenNamesElseNull()`). An error of such a parse may only
   * come of the name, so it counts only if the last one has it.
   *
   * @template T
   * @param {string} source The text.
   * @param {?string} path The source's path, or `null` for none.
   * @param {{ docs?: boolean }} options The parse options.
   * @param {(parser: LanguageParser, taken: Iterable<string>) => void} open
   *   Function which readies a parser for the kind of program, given the names
   *   to avoid, for `LanguageParser#openImports()`.
   * @param {(parser: LanguageParser) => T} parse Function which parses what is
   *   in the text.
   * @returns {{ parser: LanguageParser, parsed: T }} The parser, and what the
   *   function gave.
   */
  static #parsedOf(source, path, options, open, parse) {
    /** @type {Iterable<string>} */
    let taken = [];

    for (;;) {
      const parser = FlanParser.#parserOf(source, path, options);
      let   parsed;
      let   error  = null;

      open(parser, taken);

      try {
        parsed = parse(parser);
      } catch (e) {
        error = e;
      }

      const nowTaken = parser.takenNamesElseNull();

      if (nowTaken !== null) {
        taken = nowTaken;
      } else if (error !== null) {
        throw error;
      } else {
        return { parser, parsed: /** @type {T} */ (parsed) };
      }
    }
  }

  /**
   * Makes the parser for a text, with the given read and parse options: the
   * read options go to the stream (see `CharStream.optionsFrom()`), and
   * `docs` (see the class header) to the parser.
   *
   * @param {string} source The text.
   * @param {?string} path The source's path, or `null` for none.
   * @param {{ docs?: boolean }} options The options.
   * @returns {LanguageParser} The parser.
   * @throws {FlanArgError} Thrown if `source` is not a string, or `docs` is
   *   not a `boolean`.
   */
  static #parserOf(source, path, options) {
    if (typeof source !== 'string') {
      throw FlanArgError.mustBe('source', 'string');
    } else if ((typeof options !== 'object') || (options === null)) {
      throw FlanArgError.mustBe('options', 'object');
    }

    const { docs = false, ...readOptions } = options;

    if (typeof docs !== 'boolean') {
      throw FlanArgError.mustBe('docs', 'boolean');
    }

    const parser = new LanguageParser(source, path, readOptions);

    if (docs) {
      parser.keepDocs();
    }

    return parser;
  }

  /**
   * Finishes the root of a parse: checks that every unnamed `break` and
   * `continue` in it has a loop in its function to refer to (see `LoopBreaks`),
   * that no statement in it is unreachable (see `Completion`), that no stated
   * result in it is unused (see `IgnoredResults`), that no `void` in it is
   * written where a value is required (see `PlainVoids`), that its classes keep
   * their rules (see `ClassChecks`), that no declaration in it uses its own
   * name in its expression (see `OwnDeclarationUses`), and that every binding
   * in it is used, or marked `unused` and not used (see `UnusedBindings`), each
   * a syntax error located where the problem is; and gives it the source's
   * path, if there is one, which the nodes inside it inherit.
   *
   * @template {ParseRoot} T
   * @param {LanguageParser} parser The parser which made it.
   * @param {T} root The root.
   * @param {?string} path The path, or `null` for none.
   * @param {{ allowUnusedTopBlocks?: ?Readonly<Set<Block>>,
   *   allowUnusedImports?: boolean }} [unusedOptions] Options for
   *   `UnusedBindings.allOf()` (none by default).
   * @param {ReadonlyArray<string>} [builtIns] The names of what it declares
   *   which is built in, for `ClassChecks.allOf()` (none by default).
   * @param {?OnProblem} [onProblem] Function to call with each problem, or
   *   `null` (the default) to throw the first. It is called with every problem
   *   which the checks find, but with only the first of those at one place in
   *   the text. A second one there would most often be of the same mistake.
   * @returns {T} The root, with the path in its span if there is one.
   * @throws {FlanSyntaxError} Thrown if a check fails, by default.
   */
  static #rooted(parser, root, path, unusedOptions = {},
      builtIns = [], onProblem = null) {
    const tree       = /** @type {*} */ (root);
    const locationOf = (/** @type {*} */ span) => {
      const start = span?.start ?? null;

      return (start === null)
        ? { path, line: null, column: null }
        : parser.locationOfSpan({ start, length: span?.length ?? 0 });
    };

    /** @type {Set<string>} */
    const places = new Set();
    const note   = (/** @type {FlanSyntaxError} */ problem) => {
      const place = `${problem.line}:${problem.column}`;

      if (onProblem === null) {
        throw problem;
      } else if (!places.has(place)) {
        places.add(place);
        onProblem(problem);
      }
    };

    /** @type {Set<?number>} Where each `break` is which is reported. */
    const breaks = new Set();

    for (const found of LoopBreaks.allOf(tree)) {
      breaks.add(found.span?.start ?? null);
      note(FlanSyntaxError.loopBreak(LoopBreaks.messageOf(found),
        locationOf(found.span)));
    }

    for (const found of new Completion(tree).allUnreachable()) {
      note(FlanSyntaxError.unreachableStatement(parser.valueFormBefore(found),
        locationOf(/** @type {*} */ (found.statement).span)));
    }

    for (const found of IgnoredResults.allOf(tree)) {
      if (found.kind === 'break') {
        breaks.add(found.span?.start ?? null);
      }

      note(FlanSyntaxError.resultNotUsed(IgnoredResults.messageOf(found),
        locationOf(found.span)));
    }

    // A `break` which may not be there, or may not have a value, is one mistake
    // with the value `void`.
    for (const found of PlainVoids.allOf(tree)) {
      if (!breaks.has(found.escapeStart)) {
        note(FlanSyntaxError.plainVoid(PlainVoids.messageOf(found),
          locationOf(found.span)));
      }
    }

    // The rules of classes which the parser itself finds broken come first. If
    // the tree of such a class is not what its text was meant to be, it is not
    // checked further.
    /** @type {Set<number>} */
    const misread = new Set();

    for (const { error, misreadClass } of parser.classProblems) {
      note(error);

      if (misreadClass !== null) {
        misread.add(misreadClass);
      }
    }

    for (const found of ClassChecks.allOf(tree, builtIns)) {
      const { message, span, isOfName = false, ofClass } = found;

      if (!misread.has(ofClass?.span?.start ?? -1)) {
        note(FlanSyntaxError.classRule(message, isOfName
          ? parser.locationOfDeclaredName(/** @type {TextSpan} */ (span))
          : locationOf(span)));
      }
    }

    for (const found of OwnDeclarationUses.allOf(tree)) {
      note(FlanSyntaxError.ownDeclarationUse(
        OwnDeclarationUses.messageOf(found), locationOf(found.span)));
    }

    for (const error of parser.unusedProblems) {
      note(error);
    }

    for (const found of UnusedBindings.allOf(tree, unusedOptions)) {
      const { name, span, what } = found;

      note(FlanSyntaxError.unusedBinding(UnusedBindings.messageOf(found),
        (what === 'import')
          ? parser.locationOfImportedName(/** @type {TextSpan} */ (span), name)
          : locationOf(span)));
    }

    return (path === null) ? root : FlanAst.withPath(root, path);
  }

  /**
   * Gets the span from the start of the first of some nodes through the end
   * of the last, or none if there are no nodes.
   *
   * @param {Array<*>} nodes The nodes, each with a span from the parser.
   * @returns {?TextSpan} The span, or `null` if there are no nodes.
   */
  static #spanCovering(nodes) {
    if (nodes.length === 0) {
      return null;
    }

    const first = /** @type {TextSpan} */ (nodes[0].span);
    const last  = /** @type {TextSpan} */ (nodes[nodes.length - 1].span);

    return {
      start:  first.start,
      length: (last.start + last.length) - first.start
    };
  }

  /**
   * Parses the imports and the statements of a top-level program.
   *
   * @param {LanguageParser} parser The parser, which is ready for one.
   * @returns {{ imports: Array<Import>, statements: Array<*> }} They, in order.
   */
  static #topLevelStatementsOf(parser) {
    /** @type {Array<Import>} */
    const imports    = [];
    const statements = [];

    parser.skipToStatement();

    for (;;) {
      const statement = parser.parseStatement();

      if (statement === null) {
        // The text ends: a program with no statements.
        break;
      } else if (statement.kind === 'import') {
        imports.push(/** @type {Import} */ (statement));
      } else {
        statements.push(statement);
      }

      if (!parser.consumeSeparator()) {
        break;
      }
    }

    return { imports, statements };
  }

  static {
    Object.freeze(this);
  }
}
