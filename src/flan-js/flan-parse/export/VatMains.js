import {
  BaseFabricValue, FabricArray, FabricPickle, FabricRecord, FabricSymbol
} from '@this/data-model';
import { FlanAstError, FlanRuntimeError } from '@this/error';
import {
  Arg, Block, Call, FlanAst, Function as FunctionNode, Import, Program,
  TopLevelBlocks, UniversalPrelude, VarRef
} from '@this/flan-ast';

import { FlanParser } from '#x/FlanParser';

/** @typedef {import('@this/flan-ast').Class} Class */
/** @typedef {import('#x/FlanParser').FlanExpression} FlanExpression */
/** @typedef {import('@this/flan-ast').Program['span']} FlanSpan */

/**
 * @typedef {{ body: string, emit: string, face: string, format: string,
 *   item: string, mark: string, print: string, resultFile: string,
 *   value: string }}
 *   FaceNames
 * The names the face of a top-level program binds (see
 * `VatMains.#faceOf()`).
 */

/**
 * @typedef {{
 *   program: Program,
 *   call: ?Call,
 *   init: FunctionNode,
 *   topLevel: ?{ body: FunctionNode, emit: FunctionNode, face: Class }
 * }} VatProgram
 * A program in the form a vat is made from: the desugared program, whose body
 * is the init function; `call`, the call in it by which the desugaring runs the
 * program's own code, of `main` or of a top-level program's body, or `null` if
 * the init function's own expression is that code; and the nodes in it which
 * are the desugaring's own making of objects, `init` (the init function), and,
 * for a top-level program, `body` (the function which is the program), `emit`
 * (the emit function), and `face` (the class of the face).
 */

/**
 * The desugaring of a program into the form a vat is made from (see the
 * manual's page on `vats`): a program whose body evaluates to the vat's
 * _init function_, which the vat's `init` calls, once, with the arguments it
 * is given, and which gives the vat's _face_, what the outside then calls.
 * That body is evaluated once, as the vat is initialized, and doing so runs
 * none of the program's own code. The program's free names stay free, for the
 * maker of the vat to bind to the vat's grant. There are three kinds:
 *
 * * A program which declares a function `main` at its top level: its init
 *   function evaluates the program's body (its top-level code, which defines
 *   `main` and does whatever else the program does first), then calls
 *   `main` with the init function's arguments, and gives what `main` gives as
 *   the face.
 * * A top-level program, as `fvi` runs one (its body a function of the emit
 *   function and, optionally, the value it runs against): its init function
 *   takes the keyword arguments `resultFile`, `format`, and, optionally,
 *   `print`, and gives as the face an object whose one method, `run`, runs the
 *   program, writing each result as it is made (see {@link #faceOf}).
 * * Any other program: its init function takes no arguments, runs the program's
 *   body, and gives its result as the face.
 *
 * Desugared as `Program` nodes, so that what a vat runs is an explicit AST.
 * The names the desugaring adds are not any name the program uses, however
 * written (a name with a space in it can be written with `#ident("...")`):
 * each is a base name, or the base and a number if the program uses the
 * base.
 */
export class VatMains {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {string} The name of the function a program's main is. */
  static MAIN_NAME = 'main';

  /**
   * @type {FaceNames} The names the face of a top-level program binds (see
   * {@link #faceOf}), before any is made fresh: identifier-shaped, since
   * some are declared arguments, which text names only by an identifier.
   */
  static #FACE_NAMES = Object.freeze({
    body:       'vatBody',
    emit:       'vatEmit',
    face:       'VatFace',
    format:     'vatFormat',
    item:       'vatItem',
    mark:       'vatBodyMark',
    print:      'vatPrint',
    resultFile: 'vatResultFile',
    value:      'vatValue'
  });

  /** @type {string} The name of the method which initializes a vat. */
  static #INIT_NAME = 'init';

  /**
   * @type {ReadonlyArray<string>} The keyword arguments a top-level program's
   * init function takes for its writing of results (see {@link #faceOf}), in
   * order: `resultFile`, `format`, and `print` (which may be absent).
   */
  static #WRITING_KEYS = Object.freeze(['resultFile', 'format', 'print']);

  /**
   * @type {ReadonlyArray<string>} The {@link #WRITING_KEYS} which must be
   * given, in order.
   */
  static #REQUIRED_WRITING_KEYS = Object.freeze(['resultFile', 'format']);

  /** @type {string} The name of the class the face's class extends. */
  static #OBJECT_NAME = 'Object';

  /**
   * @type {ReadonlyArray<Block>} The template of a top-level program's face
   * (see {@link #faceParsedOf}), with {@link #FACE_NAMES}, for a program
   * which runs against no value and for one which runs against a value:
   * parsed once, as the module loads, so that making a vat does not parse
   * it again, nor under the limits in effect then.
   */
  static #FACE_PARSED = Object.freeze([false, true].map((hasItem) =>
    VatMains.#faceParsedOf(VatMains.#FACE_NAMES, hasItem)));

  /**
   * Tells whether a program declares a function `main` at its top level,
   * and so is initialized by calling it (see {@link #programOf}). A top-level
   * program (as `fvi` runs one) declares none.
   *
   * @param {Program} program The program.
   * @returns {boolean} Whether it declares `main`.
   */
  static declaresMain(program) {
    const body = program.body;

    return (body instanceof Block)
      && VatMains.#declares(body, VatMains.MAIN_NAME);
  }

  /**
   * Gets the error of a call of a vat's `init` with arguments which its
   * program's init function does not take (see {@link #programOf}), as an
   * error of that call: one about the function itself would be about the
   * desugaring, which is not part of any program's text.
   *
   * @param {Program} program The program, not desugared.
   * @param {ReadonlyArray<BaseFabricValue>} args The positional arguments.
   * @param {?ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments, or `null` for none.
   * @returns {?FlanRuntimeError} The error, with no span, about the first
   *   thing wrong, in the order a function's call has them; or `null` if the
   *   arguments fit, as any do a program which declares `main`, whose `main`
   *   checks them.
   */
  static initErrorElseNull(program, args, keywords) {
    if (VatMains.declaresMain(program)) {
      return null;
    }

    const isTopLevel = VatMains.#isTopLevel(program.body);
    const isTaken    = (/** @type {string} */ key) =>
      isTopLevel && VatMains.#WRITING_KEYS.includes(key);
    const given      = [...(keywords?.keys() ?? [])];
    const name       = VatMains.#INIT_NAME;

    if (args.length !== 0) {
      return FlanRuntimeError.methodArgCount(name, 0, args.length);
    } else if (!given.every(isTaken)) {
      return FlanRuntimeError.methodNoKeyword(name,
        BaseFabricValue.keysNotTaken(given, isTaken));
    }

    const missing = isTopLevel
      ? VatMains.#REQUIRED_WRITING_KEYS.find((key) => !given.includes(key))
      : undefined;

    return (missing === undefined)
      ? null
      : FlanRuntimeError.methodMissingKeyword(name, missing);
  }

  /**
   * Tells whether a program is a top-level program, as `fvi` runs one.
   *
   * @param {Program} program The program.
   * @returns {boolean} Whether it is.
   */
  static isTopLevel(program) {
    return VatMains.#isTopLevel(program.body);
  }

  /**
   * Desugars a program into the form a vat is made from (see
   * {@link #vatProgramOf}), giving the desugared program alone.
   *
   * @param {Program} program The program.
   * @returns {Program} The desugared program.
   * @throws {FlanAstError} Thrown as `vatProgramOf()` does.
   */
  static programOf(program) {
    return VatMains.vatProgramOf(program).program;
  }

  /**
   * Desugars a program into the form a vat is made from: one whose body
   * evaluates to the vat's init function.
   *
   * @param {Program} program The program.
   * @returns {VatProgram} The desugared program, and what was added.
   * @throws {FlanAstError} Thrown if the program declares `main` and also
   *   has a result of its own (`=>` at its top level), which nothing would
   *   use.
   */
  static vatProgramOf(program) {
    const body  = program.body;
    const used  = VatMains.#namesOf(program);
    const fresh = (/** @type {string} */ base) =>
      VatMains.#freshName(base, used);

    /** @type {FunctionNode} */
    let init;
    /** @type {?Call} */
    let call      = null;
    /** @type {VatProgram['topLevel']} */
    let topLevel  = null;
    const imports = [...program.imports];

    if (VatMains.#isTopLevel(body)) {
      init = VatMains.#topLevelInitOf(
        /** @type {FunctionNode} */ (body), fresh);

      // See `#faceTextOf()`.
      const face = /** @type {Block} */ (init.expr);

      topLevel = Object.freeze({
        body: /** @type {FunctionNode} */ (face.vars[0].expr),
        emit: /** @type {FunctionNode} */ (face.vars[1].expr),
        face: /** @type {Class} */ (face.funcs[0])
      });
      call = /** @type {Call} */ (topLevel.face.instanceMethods[0].expr);

      // The face's class extends `Object`, which the universal prelude
      // imports, so the program has it, though it may not use it.
      if (!program.importedNames.includes(VatMains.#OBJECT_NAME)) {
        imports.unshift(Import.of(UniversalPrelude.SOURCE,
          [{ key: VatMains.#OBJECT_NAME, name: VatMains.#OBJECT_NAME }]));
      }
    } else if (VatMains.declaresMain(program)) {
      ({ call, init } =
        VatMains.#mainInitOf(
          /** @type {Block} */ (body), program.span, fresh));
    } else {
      init = VatMains.#fnOf([], body, program.span);
    }

    return Object.freeze({
      program: Program.of(imports, init, program.span, program.doc),
      call, init, topLevel
    });
  }

  /**
   * Makes the init function of a program which declares `main`: of any
   * arguments, which it calls `main` with, after the program's top-level
   * code, giving what `main` gives.
   *
   * @param {Block} body The program's body.
   * @param {?FlanSpan} span The program's span, or `null` for none.
   * @param {(base: string) => string} fresh Gives a fresh name for a base.
   * @returns {{ call: Call, init: FunctionNode }} The init function, and the
   *   call of `main` in it.
   */
  static #mainInitOf(body, span, fresh) {
    const innermost =
      /** @type {Block} */ (TopLevelBlocks.chainOf(body).at(-1));

    if (innermost.result !== null) {
      throw new FlanAstError(
        'A program which declares `main` has no result of its own.');
    }

    const args     = fresh('vat args');
    const keywords = fresh('vat keywords');

    // The body ends by calling `main`, and giving what it gives.
    const call = Call.applyOf(VarRef.of(VatMains.MAIN_NAME, null), 'op ()',
      VarRef.of(args, null), null, VarRef.of(keywords, null));

    /** @type {Array<*>} */
    const argDecls =
      [Arg.of(args, 'rest'), Arg.of(keywords, 'keywordRest')];

    return {
      call,
      init: FunctionNode.of(null, argDecls,
        TopLevelBlocks.withResult(body, call, true), span, null, true)
    };
  }

  /**
   * Makes the init function of a top-level program: a function of keyword
   * arguments, bound to fresh names, `resultFile`, the output stream the
   * program's results are written to, `format`, the format they are written in
   * (a data format, such as `debugger.format`, or anything with such a
   * `write`), and, optionally, `print`, a record of the keyword arguments
   * `write` is given; which gives the program's face (see {@link #faceOf}).
   *
   * @param {FunctionNode} topLevel The program's body: a function of the
   *   emit function and, optionally, of the value it runs against.
   * @param {(base: string) => string} fresh Gives a fresh name for a base.
   * @returns {FunctionNode} The init function.
   */
  static #topLevelInitOf(topLevel, fresh) {
    const n = /** @type {FaceNames} */ (Object.fromEntries(
      Object.entries(VatMains.#FACE_NAMES)
        .map(([key, name]) => [key, fresh(name)])));
    const [resultFileKey, formatKey, printKey] = VatMains.#WRITING_KEYS;

    return VatMains.#fnOf(
      [
        Arg.of(n.resultFile, 'keyword',    { key: resultFileKey }),
        Arg.of(n.format,     'keyword',    { key: formatKey }),
        Arg.of(n.print,      'optKeyword', { key: printKey })
      ],
      VatMains.#faceOf(topLevel, n));
  }

  /**
   * Makes what a top-level program's face is made by, per the manual's page on
   * `vats`: a block which defines the program's body as a function, and the
   * emit function, which writes a result (unless it is `void`) with
   * `format.write(resultFile, value, ...: print)`; and a class, whose one
   * method, `run`, takes the value the program runs against (if it runs
   * against one), and calls the body with the emit function and it, so
   * that each result is written as it is made; and which gives a new
   * object of that class, the face.
   *
   * @param {FunctionNode} topLevel The program's body: a function of the
   *   emit function and, optionally, of the value it runs against.
   * @param {FaceNames} n The names.
   * @returns {Block} The block.
   */
  static #faceOf(topLevel, n) {
    const hasItem = (topLevel.args.length === 2);
    const base    = VatMains.#FACE_NAMES;
    // The template, as parsed once with the base names, unless the program
    // uses one of them.
    const parsed  = Object.entries(base).every(
      ([key, name]) => (n[/** @type {keyof FaceNames} */ (key)] === name))
      ? VatMains.#FACE_PARSED[hasItem ? 1 : 0]
      : VatMains.#faceParsedOf(n, hasItem);

    // The program's body goes where the template has the mark.
    return /** @type {Block} */ (FlanAst.rewritten(parsed, (node) =>
      (((node.kind === 'varRef') && (node.name === n.mark))
        ? topLevel
        : null)));
  }

  /**
   * Parses the template of a top-level program's face (see {@link
   * #faceOf}), with the given names, its spans dropped.
   *
   * @param {FaceNames} n The names.
   * @param {boolean} hasItem Whether the program runs against a value.
   * @returns {Block} The parsed template.
   */
  static #faceParsedOf(n, hasItem) {
    return FlanAst.withoutSpans(
      FlanParser.parseBlock(VatMains.#faceTextOf(n, hasItem)));
  }

  /**
   * Makes the text of a top-level program's face (see {@link #faceOf}),
   * with a reference to `n.mark` where the program's body goes.
   *
   * @param {FaceNames} n The names.
   * @param {boolean} hasItem Whether the program runs against a value.
   * @returns {string} The text.
   */
  static #faceTextOf(n, hasItem) {
    const v    = n.value;
    const item = hasItem ? n.item : '';

    return `
      const ${n.body} = ${n.mark}
      const ${n.emit} = fn (?${v}) {
        if (${v}?) {
          ${n.format}.write(${n.resultFile}, ${v}, ...: (${n.print} ?? {}))
        }
      }
      class ${n.face} {
        public run(${item}) => ?${n.body}(${n.emit}${hasItem ? ', ' : ''}${item})
      }
      => new ${n.face}()`;
  }

  /**
   * Makes an anonymous function of the desugaring.
   *
   * @param {ReadonlyArray<Arg>} argDecls The argument declarations.
   * @param {FlanExpression} expr The expression a call evaluates.
   * @param {?FlanSpan} [span] The program's span, for a function whose code is
   *   the program's; or `null` (the default) for one which is not a part of the
   *   program's text.
   * @returns {FunctionNode} The function.
   */
  static #fnOf(argDecls, expr, span = null) {
    return FunctionNode.of(null, argDecls, expr, span, null, true);
  }

  /**
   * Tells whether a program's body is a top-level program's: a function of
   * the emit function and, optionally, the value it runs against.
   *
   * @param {FlanExpression} body The body.
   * @returns {boolean} Whether it is.
   */
  static #isTopLevel(body) {
    if (body.kind !== 'function') {
      return false;
    }

    const fn       = /** @type {FunctionNode} */ (body);
    const argDecls = fn.args;

    return (argDecls.length >= 1) && (argDecls.length <= 2)
      && (argDecls[0].name === FunctionNode.EMIT_NAME)
      && (fn.resultGuard === null)
      && argDecls.every((a) => (a.argKind === 'required') && (a.guard === null))
      && (fn.expr instanceof Block);
  }

  /**
   * Tells whether a program declares a function of a given name at its top
   * level (in any of its top-level blocks; see `TopLevelBlocks`).
   *
   * @param {Block} body The program's body.
   * @param {string} name The name.
   * @returns {boolean} Whether it does.
   */
  static #declares(body, name) {
    return TopLevelBlocks.definitionsOf(body).some(
      (d) => (d.kind === 'function') && (d.name === name));
  }

  /**
   * Gets every name a program's AST holds anywhere: every symbol in it, as
   * its node values' payloads hold names as symbols (and some symbols which
   * are not names, which does no harm here).
   *
   * @param {BaseFabricValue} value The program, or a part of it.
   * @param {Set<string>} [names] The names so far.
   * @returns {Set<string>} The names.
   */
  static #namesOf(value, names = new Set()) {
    if (value instanceof FabricSymbol) {
      names.add(value.string);
    } else if (value instanceof FabricPickle) {
      VatMains.#namesOf(value.payload, names);
    } else if (value instanceof FabricRecord) {
      for (const [key, v] of value.entries()) {
        names.add(key);
        VatMains.#namesOf(v, names);
      }
    } else if (value instanceof FabricArray) {
      // By item, so that a long run of holes (in a literal) is one step.
      const items = value.items();

      while (items.next()) {
        const element = items.element;

        if (element !== null) {
          VatMains.#namesOf(element, names);
        }
      }
    }

    return names;
  }

  /**
   * Gets a fresh name: the base, or the base and a number (after a space, for
   * a base with one), the first which is not among the given names.
   *
   * @param {string} base The base.
   * @param {Set<string>} used The names in use, to which this adds the
   *   result.
   * @returns {string} The name.
   */
  static #freshName(base, used) {
    // A base with a space takes a number after a space; an identifier-shaped
    // one, directly, so that it stays an identifier.
    const sep  = /\s/.test(base) ? ' ' : '';
    let   name = base;

    for (let n = 2; used.has(name); n++) {
      name = `${base}${sep}${n}`;
    }

    used.add(name);
    return name;
  }

  static {
    Object.freeze(this);
  }
}
