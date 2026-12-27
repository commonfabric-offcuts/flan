import { FabricNull, FabricRecord } from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import {
  FlanAst, FreeVariables, Import, Program, VarRef
} from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';

import { ModulePrograms } from '#p/ModulePrograms';
import { Translator } from '#p/Translator';
import { Vat } from '#x/Vat';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Environment').Environment} Environment */
/**
 * @typedef {import('#x/PreparedExpression').PreparedExpression}
 *   PreparedExpression
 */
/**
 * @typedef {{ textElseNull: (name: string, path: string) => ?string,
 *   placeOf: (name: string) => string }} ModuleTexts
 * Where the texts of a project's modules come from, which is all that anything
 * here knows of it: files, say, or a bundle. A module is named by its whole
 * name without the scheme, such as `parser.tokenizer`. `textElseNull()` gives a
 * module's text, or `null` if there is no such module. If there is one, and its
 * text cannot be read, it throws a `FlanRuntimeError`, or for text which is not
 * well-formed UTF-8, a `FlanSyntaxError`, located in the `path` which it is
 * given, by which every location in the module names it. `placeOf()` gives what
 * an error's message calls the place of a module's text, whether or not there
 * is one there: the path of a file, say.
 */
/**
 * @typedef {{ texts: ModuleTexts, name: ?string, directory: ?string,
 *   whyNoDirectory: ?string }} ProgramProject
 * The project of a program: where the texts of its modules come from; the
 * program's own name in the project, without the scheme, or `null` for none,
 * which nothing may import; and the name of its directory, which begins that of
 * each module which it imports by `this:`, `''` for the root of the project, or
 * if it has none, `null` and why, as the end of a sentence.
 */
/**
 * @typedef {{ name: string, module: string, key: string }} ModuleBinding
 * A binding of an import from a module: the name which it binds, the module's
 * whole name, and the name of the module's export.
 */
/**
 * @typedef {{ record: FabricRecord, prepared: PreparedExpression,
 *   bindings: ReadonlyArray<ModuleBinding> }} LoadedModule
 * A module which is loaded: a record whose keys are the names which it exports,
 * for the check of what is imported; what gives the record of them, with their
 * values; and the bindings of its imports from other modules.
 */
/**
 * @typedef {{ name: ?string, program: Program, isModule: boolean,
 *   imports: ReadonlyArray<Import>, at: number }} Loading
 * A program or a module whose loading is under way: its name in the project, or
 * `null` for a program with none; its AST; whether it is a module; its imports
 * from modules; and how many of those have been taken so far.
 */

/**
 * A program which a host runs in a vat, with the modules of its project, per
 * the manual's page on imports: those which the program imports from, by the
 * schemes `project:` and `this:`, and those which they do, and so on. A host
 * which runs no program with modules has no need of this, and then the program
 * has no such sources.
 *
 * Everything is found, parsed, and checked when an instance is made, before
 * anything is evaluated. The order is that of the text, depth first: the
 * modules which a program or a module imports from are loaded whole, and then
 * the names which it imports are checked, and the rest of it. The first problem
 * is thrown. Then {@link #evaluateElseNull} evaluates each module once, each
 * one after those which it imports from, and then the program.
 *
 * A module is evaluated in the program's vat, as the program's own code is, but
 * it is granted nothing: it may name nothing from outside itself but what it
 * imports.
 */
export class ProgramModules {
  /** @type {Vat} The vat. */
  #vat;

  /** @type {?ProgramProject} The project, or `null` if none is declared. */
  #project;

  /** @type {Program} The program. */
  #program;

  /**
   * @type {Map<string, LoadedModule>} The modules loaded, by whole name, in the
   * order in which they are evaluated.
   */
  #modules = new Map();

  /**
   * @type {Map<string, string>} The texts of the modules found so far, by the
   * path which their spans have.
   */
  #texts;

  /** @type {LoadedModule} The program itself, ready to evaluate. */
  #main;

  /**
   * Constructs an instance, loading every module.
   *
   * @param {Vat} vat The vat to run the program in.
   * @param {Program} program The program, each of whose free names is one which
   *   the vat's grant has.
   * @param {?ProgramProject} project The program's project, or `null` if it
   *   declares none, in which case an import from a module is an error.
   * @param {Map<string, string>} [texts] Where to put the text of each module
   *   which is found, by the path which its spans have, for the host to locate
   *   an error in, one of the loading included.
   * @throws {FlanRuntimeError} Thrown if something is not there which the
   *   program or a module imports, or a module names a variable which nothing
   *   binds.
   * @throws {import('@this/error').FlanSyntaxError} Thrown if the text of a
   *   module is not well-formed.
   */
  constructor(vat, program, project, texts = new Map()) {
    if (!(vat instanceof Vat)) {
      throw FlanArgError.mustBe('vat', 'Vat');
    } else if (!(program instanceof Program)) {
      throw FlanArgError.mustBe('program', 'Program');
    }

    this.#vat     = vat;
    this.#program = program;
    this.#project = project;
    this.#texts   = texts;
    this.#main    = this.#load();
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Evaluates the modules, and then the program.
   *
   * @returns {?BaseFabricValue} The program's result, or `null` if it produces
   *   `void`.
   * @throws {FlanRuntimeError} Thrown if a module or the program fails.
   */
  evaluateElseNull() {
    /** @type {Map<string, FabricRecord>} */
    const records = new Map();
    const bound   = (/** @type {LoadedModule} */ { bindings },
        /** @type {Environment} */ outer) =>
      outer.withAll(bindings.map(({ name, module, key }) => {
        const record = /** @type {FabricRecord} */ (records.get(module));

        return [name, /** @type {*} */ (record.getElseNull(key))];
      }));

    for (const [name, module] of this.#modules) {
      records.set(name, /** @type {FabricRecord} */ (module.prepared.evaluate(
        bound(module, this.#vat.globalEnvironment))));
    }

    return this.#main.prepared.evaluateElseNull(
      bound(this.#main, this.#vat.environmentFor(this.#program)));
  }

  /**
   * Loads the program, and every module.
   *
   * @returns {LoadedModule} The program.
   */
  #load() {
    /** @type {Array<Loading>} */
    const underWay = [
      ProgramModules.#loadingOf(
        this.#project?.name ?? null, this.#program, false)
    ];

    /** @type {Map<string, number>} Where each module is in `underWay`. */
    const places = new Map();

    // This is not recursion, so that a long chain of modules needs no more of
    // the engine's stack than a short one.
    for (;;) {
      const loading = /** @type {Loading} */ (underWay.at(-1));
      const node    = loading.imports[loading.at];

      if (node === undefined) {
        const loaded = this.#finish(loading);

        underWay.pop();

        if (underWay.length === 0) {
          return loaded;
        }

        const finished = /** @type {string} */ (loading.name);

        this.#modules.set(finished, loaded);
        places.delete(finished);
        continue;
      }

      loading.at++;

      const name = this.#wholeNameOf(loading, node);

      if (name === this.#project?.name) {
        throw ProgramModules.#cannotImport(loading, node,
          'that is the program itself, and not a module.',
          ProgramModules.pathOf(name));
      } else if (!this.#modules.has(name)) {
        ProgramModules.#checkNoCycle(underWay, places, node, name);
        places.set(name, underWay.length);
        underWay.push(this.#open(loading, node, name));
      }
    }
  }

  /**
   * Checks the names which a program or a module imports, once each module that
   * it imports from is loaded, and prepares it to evaluate.
   *
   * @param {Loading} loading The program or module.
   * @returns {LoadedModule} It, loaded.
   */
  #finish(loading) {
    const { program, isModule, imports } = loading;
    /** @type {Array<ModuleBinding>} */
    const bindings = [];
    /** @type {Array<[string, FabricRecord]>} */
    const added    = [];

    for (const node of imports) {
      const module     = this.#wholeNameOf(loading, node);
      const { record } = /** @type {LoadedModule} */ (
        this.#modules.get(module));

      added.push([node.source, record]);
      bindings.push(
        ...node.bindings.map(({ key, name }) => ({ name, module, key })));
    }

    // Every import is checked here, in order, the others among them.
    new Translator(this.#vat.importSources.withAll(added))
      .importBindingsOf(program);

    const taken  = new Set(imports);
    const others = program.imports.filter((node) => !taken.has(node));

    return Object.freeze({
      record:   new FabricRecord(
        program.exports.map((name) => [name, FabricNull.INSTANCE])),
      prepared: this.#vat.prepareProgram(isModule
        ? ModulePrograms.withExportsRecord(program, others)
        : Program.of(others, program.body, program.span, program.doc)),
      bindings: Object.freeze(bindings)
    });
  }

  /**
   * Finds and parses a module, and checks that it names nothing from outside
   * itself.
   *
   * @param {Loading} importer What imports from it.
   * @param {Import} node The import.
   * @param {string} name The module's whole name.
   * @returns {Loading} The module.
   */
  #open(importer, node, name) {
    const { texts } = /** @type {ProgramProject} */ (this.#project);
    const path      = ProgramModules.pathOf(name);
    const fail      = (/** @type {string} */ why) =>
      ProgramModules.#cannotImport(importer, node, why, path);
    let   text;

    try {
      text = texts.textElseNull(name, path);
    } catch (e) {
      if (e instanceof FlanRuntimeError) {
        throw fail(`\`${texts.placeOf(name)}\`: ${e.catalogMessage}`);
      }

      throw e;
    }

    if (text === null) {
      throw fail(`there is no \`${texts.placeOf(name)}\`.`);
    }

    this.#texts.set(path, text);

    const program = FlanParser.parseModule(text, path);
    const unbound = FreeVariables.occurrencesOf(program)[0];

    if (unbound !== undefined) {
      const reference = VarRef.referenceTextOf(unbound.name);

      throw FlanRuntimeError.withSpan(
        (this.#vat.grant.getElseNull(unbound.name) === null)
          ? FlanRuntimeError.unboundVariable(reference)
          : FlanRuntimeError.notGrantedToModule(reference),
        FlanAst.nearestSpanOf(program, unbound));
    }

    return ProgramModules.#loadingOf(name, program, true);
  }

  /**
   * Gets the whole name of the module which an import is from.
   *
   * @param {Loading} importer What has the import.
   * @param {Import} node The import.
   * @returns {string} The name, without the scheme.
   * @throws {FlanRuntimeError} Thrown if there is no project, or the importing
   *   program's directory has no name in it for the module's to begin with.
   */
  #wholeNameOf(importer, node) {
    const [scheme, path] = node.source.split(':');

    if (this.#project === null) {
      throw ProgramModules.#cannotImport(importer, node,
        'the program declares no project; declare one before its imports, as '
          + 'in `project { root: "." }`.');
    } else if (scheme === ProgramModules.#PROJECT_SCHEME) {
      return path;
    }

    // A module is imported by `this:` from beside the importer.
    const directory = importer.isModule
      ? /** @type {string} */ (importer.name).split('.').slice(0, -1).join('.')
      : this.#project.directory;

    if (directory === null) {
      throw ProgramModules.#cannotImport(importer, node,
        `the program's directory has no name in its project, as ${
          this.#project.whyNoDirectory}.`);
    }

    return (directory === '') ? path : `${directory}.${path}`;
  }

  //
  // Static members
  //

  /** @type {string} The scheme of a module by its whole name. */
  static #PROJECT_SCHEME = 'project';

  /**
   * Gets the path which a module's spans have: its whole name, with the scheme.
   *
   * @param {string} name The name, without the scheme.
   * @returns {string} The path.
   */
  static pathOf(name) {
    return `${ProgramModules.#PROJECT_SCHEME}:${name}`;
  }

  /**
   * Makes the error of an import from a module which cannot be loaded.
   *
   * @param {Loading} importer What has the import.
   * @param {Import} node The import.
   * @param {string} why Why it cannot, the end of the message, with its period.
   * @param {?string} [path] The module's whole name, with the scheme, or `null`
   *   (the default) if that is not settled.
   * @returns {FlanRuntimeError} The error, located at the import.
   */
  static #cannotImport(importer, node, why, path = null) {
    const { program } = importer;

    return /** @type {FlanRuntimeError} */ (FlanRuntimeError.withSpan(
      FlanRuntimeError.importNotLoaded(node.source, path ?? node.source, why),
      FlanAst.nearestSpanOf(program, node)));
  }

  /**
   * Checks that a module to be loaded is not one whose loading is under way.
   *
   * @param {ReadonlyArray<Loading>} underWay What is being loaded, each of
   *   which imports from the next, and the last from the module.
   * @param {ReadonlyMap<string, number>} places Where each module is among
   *   those, by its whole name.
   * @param {Import} node The import.
   * @param {string} name The module's whole name.
   * @throws {FlanRuntimeError} Thrown if it is.
   */
  static #checkNoCycle(underWay, places, node, name) {
    const at = places.get(name);

    if (at !== undefined) {
      const names  = [...underWay.slice(at).map((l) => l.name), name];
      const quoted = names.map((n) =>
        `\`${ProgramModules.pathOf(/** @type {string} */ (n))}\``);

      throw ProgramModules.#cannotImport(
        /** @type {Loading} */ (underWay.at(-1)), node,
        `that makes a cycle of imports, in which ${quoted[0]} imports ${
          quoted.slice(1).join(', which imports ')}.`,
        ProgramModules.pathOf(name));
    }
  }

  /**
   * Begins the loading of a program or a module which is parsed.
   *
   * @param {?string} name Its name in the project, or `null` for none.
   * @param {Program} program It.
   * @param {boolean} isModule Whether it is a module.
   * @returns {Loading} Its loading.
   */
  static #loadingOf(name, program, isModule) {
    const imports = program.imports.filter(
      ({ source }) => Import.isModuleScheme(source.split(':')[0]));

    return { name, program, isModule, imports: Object.freeze(imports), at: 0 };
  }

  static {
    Object.freeze(this);
  }
}
