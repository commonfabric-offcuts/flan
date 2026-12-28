import { Fval1Parser } from '@this/codec-fval1';
import { FabricNull, FabricRecord } from '@this/data-model';
import { FlanArgError, FlanAstError, FlanRuntimeError } from '@this/error';
import {
  FlanAst, FreeVariables, Import, Program, Project, VarRef
} from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';
import { MessageText } from '@this/text-syntax';

import { ModulePrograms } from '#p/ModulePrograms';
import { Translator } from '#p/Translator';
import { Vat } from '#x/Vat';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Environment').Environment} Environment */
/**
 * @typedef {import('#x/PreparedExpression').PreparedExpression}
 *   PreparedExpression
 */
/** @typedef {import('@this/flan-ast').ModuleForm} ModuleForm */
/**
 * @typedef {{ text: string, form: ModuleForm, why?: undefined }} ModuleText
 * The text of a module, and how it is read: as the module's own text, or as its
 * AST, in FVAL1.
 */
/**
 * @typedef {{ isDirectory: boolean, path: ?string, why?: undefined,
 *   read: (source: string) => (ModuleText|{ why: string }) }} ModuleFound
 * What a project has of a name: whether that is a directory, which may have
 * other modules in it; the path of the file which has the text of the module of
 * the name, for a message, or `null` if there is no such module, as for a
 * directory which only holds others; and what gives the text. That gives why
 * instead, as {@link ModuleTexts} does, if there is no module, or if its text
 * cannot be read. For text which is not well-formed UTF-8, it throws a
 * `FlanSyntaxError`, located in the `source` which it is given, by which every
 * location in the module names it.
 */
/**
 * @typedef {{ find: (name: string) => (ModuleFound|{ why: string }) }}
 *   ModuleTexts
 * Where the modules of a project come from, which is all that anything here
 * knows of it: files, say, or a bundle. `find()` gives what there is of a whole
 * name without the scheme, such as `parser.tokenizer`, or if there is nothing
 * which can be used, why, as the end of a sentence, with its period: that there
 * is nothing of the name, or more than one thing, or that it is no part of this
 * project. It is asked for each part of a name on the way first, `parser` here,
 * and for no name which is not below a directory; and it is asked just once for
 * any name.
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
 * @typedef {{ name: ?string, directory: string, program: Program,
 *   imports: ReadonlyArray<Import>, at: number }} Loading
 * A program or a module whose loading is under way: a module's whole name, or
 * `null` for the program; the name of the directory which it is in, `''` for
 * the project's own; its AST; its imports from modules; and how many of those
 * have been taken so far.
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

  /**
   * @type {?ModuleTexts} Where the modules come from, or `null` if the program
   * is no project's.
   */
  #sources;

  /** @type {Program} The program. */
  #program;

  /**
   * @type {Map<string, LoadedModule>} The modules loaded, by whole name, in the
   * order in which they are evaluated.
   */
  #modules = new Map();

  /** @type {Map<string, ModuleFound>} What each name asked for so far is. */
  #found = new Map();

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
   * @param {?ModuleTexts} sources Where the modules of the program's project
   *   come from, or `null` if it is no project's, in which case an import from
   *   a module is an error.
   * @param {Map<string, string>} [texts] Where to put the text of each module
   *   which is found, by the path which its spans have, for the host to locate
   *   an error in, one of the loading included.
   * @throws {FlanRuntimeError} Thrown if something is not there which the
   *   program or a module imports, or a module names a variable which nothing
   *   binds.
   * @throws {import('@this/error').FlanSyntaxError} Thrown if the text of a
   *   module is not well-formed.
   */
  constructor(vat, program, sources, texts = new Map()) {
    if (!(vat instanceof Vat)) {
      throw FlanArgError.mustBe('vat', 'Vat');
    } else if (!(program instanceof Program)) {
      throw FlanArgError.mustBe('program', 'Program');
    }

    this.#vat     = vat;
    this.#program = program;
    this.#sources = sources;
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
      ProgramModules.#loadingOf(null, '', this.#program)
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

      if (!this.#modules.has(name)) {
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
    const { program, imports } = loading;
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
      prepared: this.#vat.prepareProgram((loading.name !== null)
        ? ModulePrograms.withExportsRecord(program, others)
        : Program.of(others, program.body, program.span, program.doc)),
      bindings: Object.freeze(bindings)
    });
  }

  /**
   * Finds the module of a name, by way of each part of it before the last.
   *
   * @param {Loading} importer What imports from it.
   * @param {Import} node The import.
   * @param {string} name The module's whole name.
   * @returns {ModuleFound} What there is, which may be a directory which is no
   *   module.
   * @throws {FlanRuntimeError} Thrown if there is nothing of the name, or it is
   *   not one by which a module can be imported.
   */
  #find(importer, node, name) {
    const parts  = name.split('.');
    let   within = /** @type {?ModuleFound} */ (null);
    let   found  = /** @type {?ModuleFound} */ (null);
    let   at     = '';

    /**
     * Makes the error of what is wrong with the name so far.
     *
     * @param {string} why What is wrong, with no subject.
     * @returns {FlanRuntimeError} The error.
     */
    const problem = (why) => ProgramModules.#cannotImport(importer, node,
      `${(at === name) ? 'that' : `\`${ProgramModules.pathOf(at)}\``} ${why}`,
      ProgramModules.pathOf(name));

    for (const [i, part] of parts.entries()) {
      const outer = at;

      at = (i === 0) ? part : `${outer}.${part}`;

      if (at === Project.FILE_MODULE_NAME) {
        throw problem('is the project file, and not a module.');
      } else if ((within?.path ?? null) !== null && (part === parts[i - 1])) {
        // The file of a directory's own name is the module of the directory.
        throw problem('would be a second name for the module '
          + `\`${ProgramModules.pathOf(outer)}\`.`);
      }

      found  = this.#lookUp(importer, node, name, at);
      within = found;

      if ((at !== name) && !found.isDirectory) {
        throw problem(`is the file \`${
          MessageText.visibleOf(/** @type {string} */ (found.path))
        }\`, with no modules in it.`);
      }
    }

    return /** @type {ModuleFound} */ (found);
  }

  /**
   * Gets what there is of a name.
   *
   * @param {Loading} importer What imports from the module.
   * @param {Import} node The import.
   * @param {string} name The module's whole name.
   * @param {string} at The name to look up: that one, or what it begins with.
   * @returns {ModuleFound} What there is.
   * @throws {FlanRuntimeError} Thrown if there is nothing which can be used.
   */
  #lookUp(importer, node, name, at) {
    const already = this.#found.get(at);

    if (already !== undefined) {
      return already;
    }

    const found = /** @type {ModuleTexts} */ (this.#sources).find(at);

    if (found.why !== undefined) {
      throw ProgramModules.#cannotImport(
        importer, node, found.why, ProgramModules.pathOf(name));
    }

    this.#found.set(at, found);
    return found;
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
    const path  = ProgramModules.pathOf(name);
    const found = this.#find(importer, node, name);
    const got   = found.read(path);

    if (got.why !== undefined) {
      throw ProgramModules.#cannotImport(importer, node, got.why, path);
    }

    const { text, form } = got;
    let   program;

    if (form === 'flanAst') {
      // Its locations are by position, as there is no text for them.
      program = ProgramModules.#moduleOfAst(text, path);
    } else {
      this.#texts.set(path, text);
      program = FlanParser.parseModule(text, path);
    }

    const unbound = FreeVariables.occurrencesOf(program)[0];

    if (unbound !== undefined) {
      const reference = VarRef.referenceTextOf(unbound.name);

      throw FlanRuntimeError.withSpan(
        (this.#vat.grant.getElseNull(unbound.name) === null)
          ? FlanRuntimeError.unboundVariable(reference)
          : FlanRuntimeError.notGrantedToModule(reference),
        FlanAst.nearestSpanOf(program, unbound));
    }

    // The file of a directory module is in the directory.
    return ProgramModules.#loadingOf(name,
      found.isDirectory ? name : name.slice(0, Math.max(name.lastIndexOf('.'), 0)),
      program);
  }

  /**
   * Gets the whole name of the module which an import is from.
   *
   * @param {Loading} importer What has the import.
   * @param {Import} node The import.
   * @returns {string} The name, without the scheme.
   * @throws {FlanRuntimeError} Thrown if the program is no project's.
   */
  #wholeNameOf(importer, node) {
    const [scheme, path] = node.source.split(':');

    if (this.#sources === null) {
      throw ProgramModules.#cannotImport(importer, node,
        `${Project.WHICH_PROGRAMS} has modules.`);
    }

    // A module is imported by `this:` from the importer's directory.
    return ((scheme === ProgramModules.#PROJECT_SCHEME)
        || (importer.directory === ''))
      ? path
      : `${importer.directory}.${path}`;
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
        ? new FlanAstError(`${path}: ${e.message}`)
        : e;
    }
  }

  /**
   * Begins the loading of a program or a module which is parsed.
   *
   * @param {?string} name A module's whole name, or `null` for the program.
   * @param {string} directory The name of the directory which it is in, `''`
   *   for the project's own.
   * @param {Program} program It.
   * @returns {Loading} Its loading.
   */
  static #loadingOf(name, directory, program) {
    const imports = program.imports.filter(
      ({ source }) => Import.isModuleScheme(source.split(':')[0]));

    return { name, directory, program, imports: Object.freeze(imports), at: 0 };
  }

  static {
    Object.freeze(this);
  }
}
