import {
  FabricArray, FabricPickle, FabricRecord, FabricSymbol
} from '@this/data-model';
import { FlanAstError } from '@this/error';
import {
  Block, Call, FlanAst, FreeVariables, Function as FunctionNode, Import,
  Literal, Program, UniversalPrelude, VarRef, VoidWrangler
} from '@this/flan-ast';

import { FlanParser } from '#x/FlanParser';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#x/FlanParser').FlanExpression} FlanExpression */

/**
 * @typedef {{ body: string, emit: string, face: string, format: string,
 *   item: string, mark: string, print: string, results: string,
 *   value: string }}
 *   FaceNames
 * The names the face of a top-level program binds (see
 * `VatMains.#faceOf()`).
 */

/**
 * The desugaring of a program into the form a vat is made from (see the
 * manual's page on `vats`): a program whose body evaluates to the vat's
 * _init function_, which the vat's `init` calls, once, with the vat's
 * grant (or with nothing), and which gives the vat's _face_, what the
 * outside then calls. Making a vat evaluates that body once, which runs
 * none of the program's own code. There are three kinds:
 *
 * * A program which declares a function `main` at its top level: its init
 *   function evaluates the program's body (its top-level code, which defines
 *   `main` and does whatever else the program does first), then calls
 *   `main` with the init function's arguments (the grant), and gives what
 *   `main` gives as the face.
 * * A top-level program, as `fvi` runs one (its body a function of the emit
 *   function and, optionally, the value it runs against): its init function
 *   takes `results`, `format`, and `print` from the grant, binds the
 *   program's free names from the rest of it (see {@link #withGrantOf}),
 *   and gives as the face an object whose one method, `run`, runs the
 *   program, writing each result as it is made (see {@link #faceOf}).
 * * Any other program: its init function binds the program's free names
 *   from the grant (see {@link #withGrantOf}), runs the program's body, and
 *   gives its result as the face.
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
   * some are parameters, which text names only by an identifier.
   */
  static #FACE_NAMES = Object.freeze({
    body:    'vatBody',
    emit:    'vatEmit',
    face:    'VatFace',
    format:  'vatFormat',
    item:    'vatItem',
    mark:    'vatBodyMark',
    print:   'vatPrint',
    results: 'vatResults',
    value:   'vatValue'
  });

  /**
   * @type {ReadonlyArray<string>} The keys of the grant a top-level
   * program's init function takes for its writing of results (see {@link
   * #faceOf}), in order: `results`, `format`, and `print` (which may be
   * absent).
   */
  static #WRITING_KEYS = Object.freeze(['results', 'format', 'print']);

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
   * and so is initialized by calling it with the grant (see {@link
   * #programOf}). A top-level program (as `fvi` runs one) declares none.
   *
   * @param {Program} program The program.
   * @returns {boolean} Whether it declares `main`.
   */
  static declaresMain(program) {
    const body = program.body;

    return (body instanceof Block)
      && VatMains.#declares(VatMains.#chainOf(body), VatMains.MAIN_NAME);
  }

  /**
   * Desugars a program into the form a vat is made from: one whose body
   * evaluates to the vat's init function.
   *
   * @param {Program} program The program.
   * @returns {Program} The desugared program.
   * @throws {FlanAstError} Thrown if the program declares `main` and also
   *   has a result of its own (`=>` at its top level), which nothing would
   *   use.
   */
  static programOf(program) {
    const body  = program.body;
    const used  = VatMains.#namesOf(program);
    const fresh = (/** @type {string} */ base) =>
      VatMains.#freshName(base, used);

    /** @type {FlanExpression} */
    let init;
    const imports = [...program.imports];

    if (VatMains.#isTopLevel(body)) {
      init = VatMains.#topLevelInitOf(program,
        /** @type {FunctionNode} */ (body), fresh);

      // The face's class extends `Object`, which the universal prelude
      // imports, so the program has it, though it may not use it.
      if (!program.importedNames.includes(VatMains.#OBJECT_NAME)) {
        imports.unshift(Import.of(UniversalPrelude.SOURCE,
          [{ key: VatMains.#OBJECT_NAME, name: VatMains.#OBJECT_NAME }]));
      }
    } else {
      const chain   = (body instanceof Block) ? VatMains.#chainOf(body) : [];
      const hasMain = VatMains.#declares(chain, VatMains.MAIN_NAME);

      init = hasMain
        ? VatMains.#mainInitOf(chain, fresh)
        : VatMains.#withGrantOf(program, body, fresh);
    }

    return Program.of(imports, init, program.span, program.doc);
  }

  /**
   * Makes the init function of a program which declares `main`: of any
   * arguments (the grant), which it calls `main` with, after the program's
   * top-level code, giving what `main` gives.
   *
   * @param {Array<Block>} chain The program's top-level blocks (see
   *   {@link #chainOf}).
   * @param {(base: string) => string} fresh Gives a fresh name for a base.
   * @returns {FlanExpression} The init function.
   */
  static #mainInitOf(chain, fresh) {
    const innermost = /** @type {Block} */ (chain.at(-1));

    if (innermost.result !== null) {
      throw new FlanAstError(
        'A program which declares `main` has no result of its own.');
    }

    const args     = fresh('vat args');
    const keywords = fresh('vat keywords');

    // The body ends by calling `main`, and giving what it gives.
    const ending = Call.applyOf(VarRef.of(VatMains.MAIN_NAME, null), 'op ()',
      VarRef.of(args, null), null, VarRef.of(keywords, null));

    let body = VatMains.#withResult(innermost, ending);

    for (let i = chain.length - 2; i >= 0; i--) {
      body = VatMains.#withResult(chain[i], body,
        chain[i].result === null);
    }

    /** @type {Array<*>} */
    const params =
      [{ kind: 'rest', name: args }, { kind: 'keywordRest', name: keywords }];

    return FunctionNode.of(null, params, body, null, null, true);
  }

  /**
   * Makes the init function of a program which takes its grant through its
   * free names (a top-level program, or a plain one): a function of the
   * grant, optionally (a record; none is an empty one), which calls a
   * function whose keyword parameters are the program's free names, in the
   * order they first appear, and whose keyword rest takes the grant's other
   * keys, with the grant's entries as its keyword arguments. So each free
   * name is bound to the grant's entry of that key, and one the grant lacks
   * is that call's missing keyword argument.
   *
   * @param {Program} program The program, whose free names are bound.
   * @param {FlanExpression} inner What the function of the free names
   *   evaluates: the program's body, or a top-level program's face's
   *   block.
   * @param {(base: string) => string} fresh Gives a fresh name for a base.
   * @returns {FlanExpression} The init function.
   */
  static #withGrantOf(program, inner, fresh) {
    const grant = fresh('vat grant');
    const bound = VatMains.#boundOf(program, inner, fresh);
    const call  = Call.applyOf(bound, 'op ()',
      Literal.of(new FabricArray([])), null,
      VoidWrangler.of([VarRef.of(grant, null),
        Literal.of(new FabricRecord([]))]));

    return VatMains.#fnOf([{ kind: 'opt', name: grant }], call);
  }

  /**
   * Makes the function which binds a program's free names (see {@link
   * #withGrantOf}): a function whose keyword parameters are the
   * names the program uses free, in the order they first appear, and whose
   * keyword rest takes any other keys, which evaluates what it is given.
   *
   * @param {Program} program The program, whose free names are bound.
   * @param {FlanExpression} inner What the function evaluates.
   * @param {(base: string) => string} fresh Gives a fresh name for a base.
   * @returns {FunctionNode} The function.
   */
  static #boundOf(program, inner, fresh) {
    /** @type {Array<*>} */
    const params = FreeVariables.of(program).map(
      (name) => ({ kind: 'keyword', name, key: name }));

    params.push({ kind: 'keywordRest', name: fresh('vat rest') });

    return VatMains.#fnOf(params, inner);
  }

  /**
   * Makes the init function of a top-level program: a function of the
   * grant, optionally (a record; none is an empty one), which takes from it,
   * under fresh names, `results`, the output stream the program's results
   * are written to, `format`, the format they are written in (a data format,
   * or anything with such a `write`), and, optionally, `print`, a record of
   * the keyword arguments `write` is given; and calls a function of the
   * rest of the grant which binds the program's free names (see {@link
   * #withGrantOf}) and gives the program's face (see {@link #faceOf}). A
   * grant which lacks `results` or `format` is that call's missing keyword
   * argument.
   *
   * @param {Program} program The program.
   * @param {FunctionNode} topLevel The program's body: a function of the
   *   emit function and, optionally, of the value it runs against.
   * @param {(base: string) => string} fresh Gives a fresh name for a base.
   * @returns {FlanExpression} The init function.
   */
  static #topLevelInitOf(program, topLevel, fresh) {
    const n = /** @type {FaceNames} */ (Object.fromEntries(
      Object.entries(VatMains.#FACE_NAMES)
        .map(([key, name]) => [key, fresh(name)])));
    const [resultsKey, formatKey, printKey] = VatMains.#WRITING_KEYS;
    const grant  = fresh('vat grant');
    const rest   = fresh('vat rest');
    /** @type {Array<*>} */
    const params = [
      { kind: 'keyword',    name: n.results, key: resultsKey },
      { kind: 'keyword',    name: n.format,  key: formatKey },
      { kind: 'optKeyword', name: n.print,   key: printKey },
      { kind: 'keywordRest', name: rest }
    ];
    const bound  = VatMains.#boundOf(program, VatMains.#faceOf(topLevel, n),
      fresh);
    const take   = Call.applyOf(bound, 'op ()', Literal.of(new FabricArray([])),
      null, VarRef.of(rest, null));
    const call   = Call.applyOf(VatMains.#fnOf(params, take), 'op ()',
      Literal.of(new FabricArray([])), null,
      VoidWrangler.of([VarRef.of(grant, null),
        Literal.of(new FabricRecord([]))]));

    return VatMains.#fnOf([{ kind: 'opt', name: grant }], call);
  }

  /**
   * Makes what a top-level program's face is made by (inside the binding of
   * its free names; see {@link #topLevelInitOf}), per the manual's page on
   * `vats`: a block which defines the program's body as a function, and the
   * emit function, which writes a result (unless it is `void`) with
   * `format.write(results, value, ...: print)`; and a class, whose one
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
    const hasItem = (topLevel.params.length === 2);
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
          ${n.format}.write(${n.results}, ${v}, ...: (${n.print} ?? {}))
        }
      }
      class ${n.face} {
        public run(${item}) => ?${n.body}(${n.emit}${hasItem ? ', ' : ''}${item})
      }
      => new ${n.face}()`;
  }

  /**
   * Makes an anonymous function of the desugaring, with no span (being none
   * of the program's text).
   *
   * @param {ReadonlyArray<*>} params The parameters.
   * @param {FlanExpression} expr The expression a call evaluates.
   * @returns {FunctionNode} The function.
   */
  static #fnOf(params, expr) {
    return FunctionNode.of(null, params, expr, null, null, true);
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

    const params = /** @type {FunctionNode} */ (body).params;

    return (params.length >= 1) && (params.length <= 2)
      && (params[0].name === FunctionNode.EMIT_NAME)
      && params.every((p) => p.kind === 'required')
      && (/** @type {FunctionNode} */ (body).expr instanceof Block);
  }

  /**
   * Tells whether a program declares a function of a given name at its top
   * level (in any of its top-level blocks).
   *
   * @param {Array<Block>} chain The program's top-level blocks.
   * @param {string} name The name.
   * @returns {boolean} Whether it does.
   */
  static #declares(chain, name) {
    return chain.some((b) => b.funcs.some(
      (f) => (f.kind === 'function') && (f.name === name)));
  }

  /**
   * Gets the top-level blocks of a program's body: the body, then each
   * block nested in it, as text whose definitions follow statements is
   * parsed: a block without a breaker which begins with a definition, and
   * which is the block's result or, where it has none, its last statement.
   *
   * @param {Block} body The body.
   * @returns {Array<Block>} The blocks, outermost first.
   */
  static #chainOf(body) {
    const result = [body];

    for (let block = VatMains.#nestedIn(body); block !== null;
      block = VatMains.#nestedIn(block)) {
      result.push(block);
    }

    return result;
  }

  /**
   * Gets the block nested in a block, as {@link #chainOf} describes it, if
   * there is one.
   *
   * @param {Block} block The block.
   * @returns {?Block} The nested block, or `null` if there is none.
   */
  static #nestedIn(block) {
    const { result, statements } = block;
    const last                   = (result === null)
      ? (statements.at(-1) ?? null)
      : result;

    return ((last instanceof Block) && (last.breaker === null)
        && ((last.vars.length !== 0) || (last.funcs.length !== 0)))
      ? last
      : null;
  }

  /**
   * Makes a block like a given one, with another result, and without its
   * last statement if asked (where that statement is a nested block, which
   * the result replaces).
   *
   * @param {Block} block The block.
   * @param {FlanExpression} result The result.
   * @param {boolean} [dropLast] Whether to drop its last statement.
   * @returns {Block} The new block.
   */
  static #withResult(block, result, dropLast = false) {
    const statements = dropLast
      ? block.statements.slice(0, -1)
      : [...block.statements];

    return Block.of(statements, result, block.span, block.breaker,
      [...block.vars], [...block.funcs], true);
  }

  /**
   * Gets every name a program's AST holds anywhere: every symbol in it, as
   * its node values' payloads hold names as symbols (and some symbols which
   * are not names, which is no harm here).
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
