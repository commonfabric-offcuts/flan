import { FabricString } from '@this/data-model';
import { FlanAstError, FlanRuntimeError, FlanSyntaxError } from '@this/error';
import { FlanAst, FreeVariables, Project, VarRef } from '@this/flan-ast';
import { FlanParser, VatMains } from '@this/flan-parse';

import { IotaPlan } from '#p/IotaPlan';
import { ModuleLoader } from '#p/ModuleLoader';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricFunction} FabricFunction */
/** @typedef {import('@this/data-model').FabricRecord} FabricRecord */
/** @typedef {import('@this/flan-ast').Program} Program */
/** @typedef {import('@this/flan-parse').VatProgram} VatProgram */
/** @typedef {import('#p/ModuleLoader').ModuleNeed} ModuleNeed */
/**
 * @typedef {import('#x/PreparedExpression').PreparedExpression}
 *   PreparedExpression
 */
/** @typedef {import('#x/Vat').Vat} Vat */

/**
 * The code of a vat which `VatMaker` made: its program, which it may not have
 * yet, and modules, each added as an AST, as a value (see `ModuleLoader`). This
 * is the host side of a `Loader` too. An error of what is added is one of the
 * call which adds it, so where it is in the AST is a fact of its problem.
 */
export class VatLoader {
  /** @type {Vat} The vat. */
  #vat;

  /** @type {FabricRecord} The vat's grant, as its own values. */
  #grant;

  /** @type {ModuleLoader} What loads the code. */
  #loader;

  /**
   * @type {?Program} The program, as given, or `null` until there is one, and
   * once the vat's initialization has begun.
   */
  #program = null;

  /**
   * Constructs an instance, with no code.
   *
   * @param {Vat} vat The vat.
   * @param {FabricRecord} grant What the vat is granted, as its own values.
   */
  constructor(vat, grant) {
    this.#vat    = vat;
    this.#grant  = grant;
    this.#loader = new ModuleLoader(vat, grant);
    Object.seal(this);
  }

  //
  // Instance members
  //

  /** @returns {?ModuleNeed} What is needed next, or `null` for nothing. */
  get needNext() {
    return this.#loader.need;
  }

  /**
   * @returns {?Program} The program, as given, or `null` if there is none yet,
   * or once the vat's initialization has begun.
   */
  get program() {
    return this.#program;
  }

  /**
   * Adds a module.
   *
   * @param {string} name The module's whole name.
   * @param {BaseFabricValue} module It, as an AST.
   * @param {?string} path What errors are to call it as it is loaded, or `null`
   *   for the path which its AST has.
   * @param {boolean} isPublic Whether it is public as if what it is directly in
   *   had exported it.
   * @returns {?ModuleNeed} What is needed next, or `null` for nothing.
   */
  addModule(name, module, path, isPublic) {
    const program = this.#checked(name, 'module', () =>
      VatLoader.programArg('addModule', 2, () =>
        FlanAst.moduleFromValue(module, path)));

    this.#loader.checkSameExports(name, program);

    return this.#adding(() => {
      this.#loader.addModule(name, program, path, isPublic);
    });
  }

  /**
   * Says what there is of a name.
   *
   * @param {string} name The whole name.
   * @param {'file'|'directory'|'plainDirectory'} kind What there is.
   * @param {?string} path The path of its file, if it is a module, for a
   *   message; or `null` for none.
   * @param {?string} why Why it is not a module, if it is not, for a message;
   *   or `null` for none.
   * @returns {?ModuleNeed} What is needed next, or `null` for nothing.
   */
  addName(name, kind, path, why) {
    return this.#adding(() => {
      this.#loader.addName(name, {
        isDirectory: (kind !== 'file'),
        isModule:    (kind !== 'plainDirectory'),
        path,
        whyNot:      why
      });
    });
  }

  /**
   * Adds the program of a file which is no project's, which can have no modules
   * of its own. So nothing is needed.
   *
   * @param {BaseFabricValue} value It, as its text or as an AST. Any location
   *   in an AST has the path which that has.
   * @param {string} path The path of the file.
   * @returns {null} What is needed next, which is nothing.
   */
  addLoneProgram(value, path) {
    const program = VatLoader.programArg('addProgram', 1, () => {
      if (value instanceof FabricString) {
        try {
          return FlanParser.parseProgram(
            value.value, path, { notInProject: 'otherFile' });
        } catch (e) {
          // As from the data format's `parse()`.
          throw (e instanceof FlanSyntaxError)
            ? FlanSyntaxError.withFormat(e, 'flanCode')
            : e;
        }
      }

      const parsed = FlanAst.programFromValue(value);

      FlanAst.checkNoProject(parsed, 'otherFile');

      return FlanAst.withPathWhereNone(parsed, path);
    });
    const parts   = VatLoader.programArg('addProgram', 1, () =>
      VatMains.vatProgramOf(program));

    VatLoader.checkBound(program, this.#grant);

    this.#program = program;
    this.#adding(() => {
      this.#loader.addProgram(
        program, false, parts.program, IotaPlan.forDesugaring(parts));
    });

    return null;
  }

  /**
   * Adds the program.
   *
   * @param {BaseFabricValue} value It, as an AST.
   * @param {?string} path What errors are to call it as it is loaded, or `null`
   *   for the path which its AST has.
   * @returns {?ModuleNeed} What is needed next, or `null` for nothing.
   */
  addProgram(value, path) {
    const loader = this.#loader;

    if (loader.hasProgram) {
      throw FlanRuntimeError.ofProblem('ProgramAlreadyAdded', {});
    } else if (loader.need !== null) {
      throw VatLoader.#codeNeeded(loader.need);
    }

    const program = VatLoader.programArg('addProgram', 1, () =>
      FlanAst.withOnePath(FlanAst.programFromValue(value), path));
    // As it runs, its locations have its name in place of a path.
    const parts   = VatLoader.programArg('addProgram', 1, () =>
      VatMains.vatProgramOf(FlanAst.withPath(
        program, ModuleLoader.pathOf(Project.FILE_MODULE_NAME))));

    VatLoader.checkBound(program, this.#grant);

    this.#program = program;

    return this.#adding(() => {
      loader.addProgram(
        program, true, parts.program, IotaPlan.forDesugaring(parts));
    });
  }

  /**
   * Checks that the vat has its program, and all of the code which that needs.
   *
   * @throws {FlanRuntimeError} Thrown if not.
   */
  checkReady() {
    const loader = this.#loader;

    if (!loader.hasProgram) {
      throw VatLoader.#codeNeeded(loader.isAddingProgram ? loader.need : null);
    }
  }

  /**
   * Checks that there is a module which is loaded, whose exports can be had by
   * its name, from outside the vat's program.
   *
   * @param {string} name The module's whole name.
   * @param {boolean} allowPrivate Whether it may be private.
   * @throws {FlanRuntimeError} Thrown if not: the error of an import; or
   *   `CodeNeeded` if the module or something on the way to it is not loaded;
   *   or `ModuleNotReady` if it, or one which it needs, can't be evaluated.
   */
  checkHasExports(name, allowPrivate) {
    const need = this.#loader.needForExports(name, allowPrivate);

    if (need !== null) {
      throw VatLoader.#codeNeeded(need);
    }

    this.#loader.checkCanEvaluate(name);
  }

  /**
   * Gets what a module exports, evaluating it first if it is not yet, and
   * whatever that needs. This is done in the vat.
   *
   * @param {string} name The module's whole name, which is checked already.
   * @returns {FabricRecord} The record of its exports, the vat's own.
   */
  exportsOf(name) {
    return this.#loader.exportsOf(name);
  }

  /**
   * Says that there is nothing which can be used of the name which is needed.
   *
   * @param {string} name The whole name.
   * @param {string} why Why, as the end of a sentence, with its period.
   * @throws {FlanRuntimeError} Thrown always: the error of what needs it.
   */
  fail(name, why) {
    this.#adding(() => { this.#loader.fail(name, why); });
  }

  /**
   * Makes the program's init function, evaluating the modules which it needs.
   * This can be done once, and is done in a call into the vat.
   *
   * @returns {FabricFunction} The function.
   * @throws {*} Thrown if a module fails, as an error of the vat's.
   */
  makeInit() {
    const env = this.#vat.environmentFor(
      /** @type {Program} */ (this.#program), this.#grant);

    this.#program = null;

    return /** @type {FabricFunction} */ (this.#loader.evaluateElseNull(env));
  }

  /**
   * Sets the program, which imports from no modules, to one which is ready to
   * evaluate.
   *
   * @param {Program} program It, as given.
   * @param {PreparedExpression} prepared What gives its init function.
   */
  setProgram(program, prepared) {
    this.#program = program;
    this.#loader.setProgram(prepared);
  }

  /**
   * Adds something, and tells what is needed after it. If the addition of the
   * program ends by failing, there is none again.
   *
   * @param {() => void} add Function which adds it.
   * @returns {?ModuleNeed} What is needed next, or `null` for nothing.
   */
  #adding(add) {
    try {
      add();
    } catch (e) {
      throw VatLoader.locatedByFact(e);
    } finally {
      if (!(this.#loader.hasProgram || this.#loader.isAddingProgram)) {
        this.#program = null;
      }
    }

    return this.#loader.need;
  }

  /**
   * Reads what is to be added by a name, if that can be added now. If what it
   * is is wrong, that ends the addition under way.
   *
   * @template T
   * @param {string} name The whole name.
   * @param {ModuleNeed['what']} what What it is.
   * @param {() => T} read Function which reads it.
   * @returns {T} What it gives.
   */
  #checked(name, what, read) {
    this.#loader.checkAddable(name, what);

    try {
      return read();
    } catch (e) {
      this.#loader.abandon();

      if (!this.#loader.hasProgram) {
        this.#program = null;
      }

      throw e;
    }
  }

  //
  // Static members
  //

  /**
   * Checks that a program's free names are all granted.
   *
   * @param {Program} program The program.
   * @param {FabricRecord} grant Its grant.
   * @throws {FlanRuntimeError} Thrown if one is not, located by a fact.
   */
  static checkBound(program, grant) {
    const unbound = FreeVariables.occurrencesOf(program)
      .find(({ id }) => (typeof id !== 'string')
        || (grant.getElseNull(id) === null));

    if (unbound !== undefined) {
      // Located in the given program's text by a fact, which the calling vat
      // may not have, rather than by the error's own span.
      throw FlanRuntimeError.unboundVariable(
        VarRef.variableTextOf(unbound.id),
        FlanAst.nearestSpanOf(program, unbound));
    }
  }

  /**
   * Gets the error to throw for one of a vat's code, from a call which gives
   * that code. One located in the code, whose text the calling vat may not
   * have, is made an error of the call, with its span a fact of its problem.
   *
   * @param {*} e The error.
   * @returns {*} The error to throw.
   */
  static locatedByFact(e) {
    return ((e instanceof FlanRuntimeError) && (e.value === null)
        && (e.problem !== null) && (e.span !== null))
      ? FlanRuntimeError.ofProblem(e.problem.name,
        { ...e.problem.facts, span: e.span })
      : e;
  }

  /**
   * Calls a function which reads an argument that is to be a program, making an
   * AST error which it throws the error of that argument.
   *
   * @template T
   * @param {string} name The name of the method which has the argument.
   * @param {number} index Which argument it is, from `1`.
   * @param {() => T} func The function.
   * @returns {T} What it gives.
   */
  static programArg(name, index, func) {
    try {
      return func();
    } catch (e) {
      throw (e instanceof FlanAstError)
        ? FlanRuntimeError.methodArgProblem(
          name, index, 'a `Program`', e.message)
        : e;
    }
  }

  /**
   * Makes the error of something which needs code that is not there yet.
   *
   * @param {?ModuleNeed} need What is needed, or `null` for the program.
   * @returns {FlanRuntimeError} The error.
   */
  static #codeNeeded(need) {
    return FlanRuntimeError.ofProblem('CodeNeeded',
      { name: need?.name ?? null, what: need?.what ?? null });
  }

  static {
    Object.freeze(this);
  }
}
