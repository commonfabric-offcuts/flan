import { Fval1Parser } from '@this/codec-fval1';
import {
  FlanArgError, FlanAstError, FlanError, FlanSyntaxError, LineLocator
} from '@this/error';
import { FlanAst, Program } from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';
import { MessageText } from '@this/text-syntax';

import { ModuleLoader } from '#p/ModuleLoader';
import { SyntaxRecovery } from '#x/SyntaxRecovery';
import { Vat } from '#x/Vat';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/flan-ast').ModuleForm} ModuleForm */
/** @typedef {import('@this/error').FlanRuntimeError} FlanRuntimeError */
/** @typedef {import('#p/ModuleLoader').ModuleNeed} ModuleNeed */
/**
 * @typedef {{ text: string, form: ModuleForm, why?: undefined }} ModuleText
 * The text of a module, and how it is read: as the module's own text, or as its
 * AST, in FVAL1.
 */
/**
 * @typedef {{ isDirectory: boolean, path: ?string, why?: undefined,
 *   read: () => (ModuleText|{ why: string }) }} ModuleFound
 * What a project has of a name: whether that is a directory, which may have
 * other modules in it; the path of the file which has the text of the module of
 * the name, or `null` if there is no such module, as for a directory which only
 * holds others; and what gives the text. That gives why instead, as {@link
 * ModuleTexts} does, if there is no module, or if its text cannot be read. For
 * text which is not well-formed UTF-8, it throws a `FlanSyntaxError`, located
 * in the path. The path is only for a person to read, in an error found as
 * modules are loaded: nothing which the program could see has it.
 */
/**
 * @typedef {{ find: (name: string) =>
 *   (ModuleFound|{ why: string, isUnknown?: boolean }) }} ModuleTexts
 * Where the modules of a project come from, which is all that anything here
 * knows of it: files, say, or a bundle. `find()` gives what there is of a whole
 * name without the scheme, such as `parser.tokenizer`, or if there is nothing
 * which can be used, why, as the end of a sentence, with its period: that there
 * is nothing of the name, or more than one thing, or that it is not part of
 * this project. It is asked for each part of a name on the way first, `parser`
 * here, and for a longer name only if that part is a directory; and it is asked
 * just once for any name. If what is there can't be told, as when the host
 * fails to look, `isUnknown` is `true`.
 */

/**
 * A program which a host runs in a vat, with the modules of its project, per
 * the manual's page on imports: those which the program imports from, by the
 * schemes `project:`, `module:`, and `this:`, and those which they do, and so
 * on. A host which does not run programs with modules does not need this. The
 * program then has no such sources.
 *
 * Everything is found, parsed, and checked before anything is evaluated, by a
 * `ModuleLoader`, which this gives the texts of the modules, parsed. An
 * instance does not look for anything itself. It stops where it needs something
 * ({@link #need}), and goes on once it is given that, by {@link #addName},
 * {@link #addModule}, or {@link #fail}, or for all of it, by {@link #loadFrom}.
 * The first problem is thrown, or if the host asks for them, each one is given
 * to the host. Then {@link #evaluateElseNull} evaluates the modules and the
 * program.
 *
 * An error found as modules are loaded is located by the path of the file which
 * it is in. Once a program runs, its locations have a module's whole name in
 * place of that, `project:<name>`, and for the project file, `project:project`,
 * whether each is a text or an AST. They are the same wherever the files are.
 */
export class ProgramModules {
  /** @type {Vat} The vat. */
  #vat;

  /** @type {Program} The program. */
  #program;

  /** @type {ModuleLoader} What loads the program and the modules. */
  #loader;

  /** @type {Map<string, string>} The path of each module's file, by name. */
  #paths = new Map();

  /**
   * @type {Map<string, LineLocator>} The locators of the texts of the modules,
   * by the path which their spans have: that of the file of each as they are
   * loaded, and then the whole name.
   */
  #locators;

  /**
   * @type {?((problem: FlanError) => void)} Function which is called with each
   * problem, or `null` to throw the first.
   */
  #onProblem;

  /**
   * @type {?{ error: FlanSyntaxError, path: string, text: string }} The syntax
   * error which the text of the module just given stopped with, during a check.
   */
  #syntaxError = null;

  /**
   * Constructs an instance, and begins the loading, up to the first thing which
   * it needs.
   *
   * @param {Vat} vat The vat to run the program in.
   * @param {Program} program The program, each of whose free names is one which
   *   the vat's grant has.
   * @param {boolean} isProject Whether the program is a project file. If not,
   *   an import from a module is an error, and nothing is ever needed.
   * @param {Map<string, LineLocator>} [locators] Where to put a locator of the
   *   text of each module, for the host to locate errors with (see
   *   `SpanText.locationOf()`). For an error of the loading, that is by the
   *   path of the module's file. Once all is loaded, it is by the whole
   *   name of each module which is to run, with its scheme, and by no other
   *   path.
   * @param {?((problem: FlanError) => void)} [onProblem] Function to call with
   *   each problem found, in order, or `null` (the default) to throw the first.
   *   If it is called at all, the program can't be evaluated.
   * @throws {FlanRuntimeError} Thrown if something is not there which the
   *   program or a module imports, or a module names a variable which nothing
   *   binds.
   * @throws {import('@this/error').FlanSyntaxError} Thrown if the text of a
   *   module is not well-formed.
   */
  constructor(
      vat, program, isProject, locators = new Map(), onProblem = null) {
    if (!(vat instanceof Vat)) {
      throw FlanArgError.mustBe('vat', 'Vat');
    } else if (!(program instanceof Program)) {
      throw FlanArgError.mustBe('program', 'Program');
    } else if (typeof isProject !== 'boolean') {
      throw FlanArgError.mustBe('isProject', 'boolean');
    }

    this.#vat       = vat;
    this.#program   = program;
    this.#locators  = locators;
    this.#onProblem = onProblem;
    this.#loader    = new ModuleLoader(vat, vat.grant,
      (onProblem === null) ? null : (problem) => this.#noteProblem(problem));
    Object.freeze(this);
    this.#loader.addProgram(program, isProject);
    this.#finishIfDone();
  }

  //
  // Instance members
  //

  /**
   * @returns {?ModuleNeed} What the loading needs next, or `null` if it needs
   * nothing more. For a module, that is its text.
   */
  get need() {
    return this.#loader.need;
  }

  /**
   * Gives the text of the module which is needed.
   *
   * @param {string} name The module's whole name.
   * @param {string} text The text.
   * @param {ModuleForm} form How it is read.
   * @throws {FlanError} Thrown for the first problem from here on, up to the
   *   next thing which is needed, if nothing is to be called with it.
   */
  addModule(name, text, form) {
    this.#checkNeed(name, 'module');

    const path = /** @type {string} */ (this.#paths.get(name));
    let   program;

    try {
      if (form === 'flanAst') {
        // Its locations are by position, as there is no text for them.
        program = ProgramModules.#moduleOfAst(text, path);
      } else {
        this.#locators.set(path, new LineLocator(text));
        program = FlanParser.parseModule(text, path,
          { onProblem: this.#onProblem ?? ((e) => { throw e; }) });
      }
    } catch (e) {
      if (!(e instanceof FlanError)) {
        throw e;
      } else if ((e instanceof FlanSyntaxError) && (form === 'flanCode')) {
        this.#syntaxError = { error: e, path, text };
      }

      this.fail(name, e);
      return;
    }

    this.#loader.addModule(name, program);
    this.#finishIfDone();
  }

  /**
   * Says what there is of the name which is needed.
   *
   * @param {string} name The whole name.
   * @param {boolean} isDirectory Whether it is a directory, which may have
   *   other modules in it.
   * @param {?string} path The path of the file which has the text of the module
   *   of the name, or `null` if there is none, as for a directory which only
   *   holds others.
   * @param {?string} [whyNot] Why there is no module, if there is none, as the
   *   end of a sentence, with its period.
   * @throws {FlanError} Thrown as {@link #addModule} does.
   */
  addName(name, isDirectory, path, whyNot = null) {
    this.#checkNeed(name, 'kind');

    if (path !== null) {
      this.#paths.set(name, path);
    }

    this.#loader.addName(name,
      { isDirectory, isModule: (path !== null), path, whyNot });
    this.#finishIfDone();
  }

  /**
   * Says that there is nothing which can be used of the name which is needed,
   * or that there is no text to be had of the module.
   *
   * @param {string} name The whole name.
   * @param {string|FlanError} why Why, as the end of a sentence, with its
   *   period; or for a module, an error in its text.
   * @param {boolean} [isUnknown] Whether it can't be told what there is of the
   *   name, as when the host fails to look; `false` by default.
   * @throws {FlanError} Thrown as {@link #addModule} does.
   */
  fail(name, why, isUnknown = false) {
    this.#checkNeed(name, this.need?.what ?? 'kind');
    this.#loader.fail(name, why, isUnknown);
    this.#finishIfDone();
  }

  /**
   * Gives everything which is needed.
   *
   * @param {ModuleTexts} sources Where the modules of the program's project
   *   come from.
   * @throws {FlanError} Thrown as {@link #addModule} does.
   */
  loadFrom(sources) {
    /** @type {Map<string, ModuleFound['read']>} */
    const readers = new Map();

    for (let need = this.need; need !== null; need = this.need) {
      const { name, what } = need;

      if (what === 'kind') {
        const found = sources.find(name);

        if (found.why !== undefined) {
          this.fail(name, found.why, found.isUnknown);
        } else {
          const { isDirectory, path, read } = found;

          readers.set(name, read);
          this.addName(name, isDirectory, path,
            (path === null) ? /** @type {string} */ (read().why) : null);
        }
      } else {
        const got = ProgramModules.#answerOf(
          /** @type {ModuleFound['read']} */ (readers.get(name)));

        if (got.why !== undefined) {
          this.fail(name, got.why);
        } else {
          this.addModule(name, got.text, got.form);
        }
      }
    }
  }

  /**
   * Evaluates the modules, and then the program, once all is loaded.
   *
   * @returns {?BaseFabricValue} The program's result, or `null` if it produces
   *   `void`.
   * @throws {FlanRuntimeError} Thrown if a module or the program fails.
   */
  evaluateElseNull() {
    return this.#loader.evaluateElseNull(
      this.#vat.environmentFor(this.#program));
  }

  /**
   * Notes a problem during a check. After the first syntax error of a module's
   * text come the others which are found in it.
   *
   * @param {FlanError} problem The problem.
   */
  #noteProblem(problem) {
    const onProblem = /** @type {(problem: FlanError) => void} */ (
      this.#onProblem);

    onProblem(problem);

    if (problem === this.#syntaxError?.error) {
      const { error, path, text } = this.#syntaxError;

      SyntaxRecovery
        .laterErrorsOf(this.#vat, text, error, (left) =>
          FlanParser.parseModule(left, path, { onProblem: () => null }))
        .forEach(onProblem);
    }
  }

  /**
   * Checks that something which is given is what is needed.
   *
   * @param {string} name The whole name which it is of.
   * @param {ModuleNeed['what']} what What it is.
   */
  #checkNeed(name, what) {
    if ((this.need?.name !== name) || (this.need.what !== what)) {
      throw FlanArgError.mustBe('name', `that of a ${what} which is needed`);
    }
  }

  /**
   * Once all is loaded, lets go of what only the loading needs. That puts the
   * locator of each module which is to run under its whole name, and leaves
   * none under the path of a file. What runs may have a text of its own whose
   * path is the same as that, and which is not to be taken for the file.
   */
  #finishIfDone() {
    if (!this.#loader.hasProgram) {
      return;
    }

    this.#loader.finish();

    for (const [name, path] of this.#paths) {
      const locator = this.#locators.get(path);

      if (locator !== undefined) {
        this.#locators.delete(path);

        // One which was only on the way to another does not run.
        if (this.#loader.hasModule(name)) {
          this.#locators.set(ProgramModules.pathOf(name), locator);
        }
      }
    }
  }

  //
  // Static members
  //

  /**
   * Gets the path which a module's locations have as the program runs: its
   * whole name, with the scheme.
   *
   * @param {string} name The name, without the scheme, or for the project file,
   *   `Project.FILE_MODULE_NAME`.
   * @returns {string} The path.
   */
  static pathOf(name) {
    return ModuleLoader.pathOf(name);
  }

  /**
   * Reads a module's text.
   *
   * @param {ModuleFound['read']} read What reads it.
   * @returns {ModuleText|{ why: string|FlanError }} What there is.
   */
  static #answerOf(read) {
    try {
      return read();
    } catch (e) {
      if (!(e instanceof FlanError)) {
        throw e;
      }

      return { why: e };
    }
  }

  /**
   * Reads a module from its AST.
   *
   * @param {string} text The AST, in FVAL1.
   * @param {string} path The path which every location in the module has.
   * @returns {Program} The module's program.
   * @throws {import('@this/error').FlanSyntaxError} Thrown if the text is not
   *   FVAL1.
   * @throws {FlanAstError} Thrown if it is not a module's AST.
   */
  static #moduleOfAst(text, path) {
    const value = Fval1Parser.parseOne(text, path);

    try {
      return FlanAst.moduleFromValue(value, path);
    } catch (e) {
      throw (e instanceof FlanAstError)
        ? new FlanAstError(`${MessageText.visibleOf(path)}: ${e.message}`)
        : e;
    }
  }

  static {
    Object.freeze(this);
  }
}
