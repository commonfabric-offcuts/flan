import { Fval1Parser } from '@this/codec-fval1';
import { FabricNull, FabricRecord } from '@this/data-model';
import {
  FlanArgError, FlanAstError, FlanError, FlanRuntimeError
} from '@this/error';
import {
  ClassChecks, FlanAst, Import, Program, Project, UnboundNames, VarRef
} from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';
import { MessageText } from '@this/text-syntax';

import { IotaPlan } from '#p/IotaPlan';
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
 * @typedef {{ name: string, module: string, key: string }} ModuleBinding
 * A binding of an import from a module: the name which it binds, the module's
 * whole name, and the name of the module's export.
 */
/**
 * @typedef {{ record: FabricRecord, prepared: ?PreparedExpression,
 *   bindings: ReadonlyArray<ModuleBinding> }} LoadedModule
 * A module which is loaded: a record whose keys are the names which it exports,
 * for the check of what is imported; what gives the record of them, with their
 * values, or `null` if there is a problem which keeps the module from being
 * prepared; and the bindings of its imports from other modules.
 */
/**
 * @typedef {{ name: ?string, directory: string, program: Program,
 *   imports: ReadonlyArray<Import>, at: number,
 *   unusable: Set<Import> }} Loading
 * A program or a module whose loading is under way: a module's whole name, or
 * `null` for the program; the name of the directory which it is in, `''` for
 * the project's own; its AST; its imports from modules; how many of those have
 * been taken so far; and those among them of modules whose exports are not
 * known, because of a problem which is reported.
 */
/**
 * @typedef {{ found: ModuleFound, why?: undefined }|{ why: string,
 *   isPrivate?: boolean, onReport?: () => void }} NameFound
 * The module of a name, or why a name does not lead to one, as the end of a
 * sentence: with its period, unless it is that the module is private. If there
 * is an `onReport`, it is to be called once that is reported, so that what
 * follows from it is not.
 */

/**
 * A program which a host runs in a vat, with the modules of its project, per
 * the manual's page on imports: those which the program imports from, by the
 * schemes `project:`, `module:`, and `this:`, and those which they do, and so
 * on. A host which does not run programs with modules does not need this. The
 * program then has no such sources.
 *
 * Everything is found, parsed, and checked when an instance is made, before
 * anything is evaluated. The order is that of the text, depth first: the
 * modules which a program or a module imports from are loaded whole, and then
 * the names which it imports are checked, and the rest of it. The first problem
 * is thrown, or if the host asks for them, each one is given to the host. A
 * module which is only on the way to one which is imported by its public name
 * is read, for which modules it exports, and is not loaded. Then {@link
 * #evaluateElseNull} evaluates each module once, each one after those which it
 * imports from, and then the program.
 *
 * To give the host every problem, the loading goes on past each, by the same
 * code. What can only be told of a module which has been read is then not
 * reported of one which could not be, whose own problem is.
 *
 * An error found as modules are loaded is located by the path of the file which
 * it is in. Once a program runs, its locations have a module's whole name in
 * place of that, `project:<name>`, and for the project file, `project:project`,
 * whether each is a text or an AST. They are the same wherever the files are.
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
   * is not a project file.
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
   * @type {Map<string, ?Program>} The modules read so far, by whole name,
   * whether or not they are loaded, and the program, by `''`. It is `null` for
   * a module which cannot be read or parsed, once that is reported.
   */
  #programs = new Map();

  /**
   * @type {Map<string, Set<string>>} The names of the modules which each of
   * those exports, for each which has been asked about.
   */
  #exported = new Map();

  /**
   * @type {Map<string, string>} The texts of the modules, by the path which
   * their spans have: that of the file of each as they are loaded, and then the
   * whole name.
   */
  #texts;

  /**
   * @type {Set<string>} The whole names of the modules which are exported and
   * cannot be, once that is reported.
   */
  #badExports = new Set();

  /**
   * @type {Set<string>} The whole names for which it can't be told what there
   * is, once that is reported.
   */
  #unknown = new Set();

  /**
   * @type {Set<string>} The whole names of the directories which have no file
   * of their own name and are used as modules, once that is reported.
   */
  #fileless = new Set();

  /**
   * @type {?((problem: FlanError) => void)} Function which is called with each
   * problem, or `null` to throw the first.
   */
  #onProblem;

  /** @type {LoadedModule} The program itself, ready to evaluate. */
  #main;

  /**
   * Constructs an instance, loading every module.
   *
   * @param {Vat} vat The vat to run the program in.
   * @param {Program} program The program, each of whose free names is one which
   *   the vat's grant has.
   * @param {?ModuleTexts} sources Where the modules of the program's project
   *   come from, or `null` if it is not a project file, in which case an import
   *   from a module is an error.
   * @param {Map<string, string>} [texts] Where to put the text of each module,
   *   for the host to locate an error in. For an error of the loading, that is
   *   by the path of the module's file. Once this is constructed, it is by the
   *   whole name of each module which is to run, with its scheme, and by no
   *   other path.
   * @param {?((problem: FlanError) => void)} [onProblem] Function to call with
   *   each problem found, in order, or `null` (the default) to throw the first.
   *   If it is called at all, the program can't be evaluated.
   * @throws {FlanRuntimeError} Thrown if something is not there which the
   *   program or a module imports, or a module names a variable which nothing
   *   binds.
   * @throws {import('@this/error').FlanSyntaxError} Thrown if the text of a
   *   module is not well-formed.
   */
  constructor(vat, program, sources, texts = new Map(), onProblem = null) {
    if (!(vat instanceof Vat)) {
      throw FlanArgError.mustBe('vat', 'Vat');
    } else if (!(program instanceof Program)) {
      throw FlanArgError.mustBe('program', 'Program');
    }

    this.#vat       = vat;
    this.#program   = program;
    this.#sources   = sources;
    this.#texts     = texts;
    this.#onProblem = onProblem;
    this.#main      = this.#load();
    this.#nameTexts();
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
      records.set(name, /** @type {FabricRecord} */ (
        /** @type {PreparedExpression} */ (module.prepared).evaluate(
          bound(module, this.#vat.globalEnvironment))));
    }

    const { prepared } = this.#main;

    return /** @type {PreparedExpression} */ (prepared).evaluateElseNull(
      bound(this.#main, this.#vat.environmentFor(this.#program)));
  }

  /**
   * Loads the program, and every module.
   *
   * @returns {LoadedModule} The program.
   */
  #load() {
    if (this.#sources !== null) {
      this.#programs.set('', this.#program);
      this.#checkModuleExports('', this.#program);
    }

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

      const name = this.#wholeNameElseNull(loading, node);

      if ((name === null) || !this.#checkImport(loading, node, name, places)) {
        loading.unusable.add(node);
      } else if (!this.#modules.has(name)
          && this.#checkNoCycle(underWay, places, node, name)) {
        const opened = this.#openElseNull(loading, node, name);

        if (opened === null) {
          loading.unusable.add(node);
        } else {
          places.set(name, underWay.length);
          underWay.push(opened);
        }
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
    const { program, unusable } = loading;
    const imports = loading.imports.filter((node) => !unusable.has(node));
    /** @type {Array<ModuleBinding>} */
    const bindings = [];
    /** @type {Array<[string, FabricRecord]>} */
    const added    = [];

    for (const node of imports) {
      const module = /** @type {string} */ (
        this.#wholeNameElseNull(loading, node));

      added.push([node.source, this.#exportsRecordOf(module)]);
      bindings.push(
        ...node.bindings.map(({ key, name }) => ({ name, module, key })));
    }

    // Every import is checked here, in order, the others among them.
    const checked  = (unusable.size === 0)
      ? program
      : Program.of(program.imports.filter((node) => !unusable.has(node)),
        program.body, program.span, program.doc);
    let   areThere = true;

    new Translator(this.#vat.importSources.withAll(added), null,
      IotaPlan.PROGRAM, (problem) => {
        areThere = false;
        this.#note(problem);
      }).importBindingsOf(checked);

    // What is not there has been reported, so where anything is not, the names
    // of all the imports are left free in what is prepared.
    const taken  = new Set(loading.imports);
    const others = areThere
      ? program.imports.filter((node) => !taken.has(node))
      : [];

    return Object.freeze({
      record:   this.#exportsRecordOf(loading.name ?? ''),
      prepared: this.#preparedElseNull(loading.name, (loading.name !== null)
        ? ModulePrograms.withExportsRecord(program, others)
        : Program.of(others, program.body, program.span, program.doc)),
      bindings: Object.freeze(bindings)
    });
  }

  /**
   * Checks that an import leads to a module, by a name which its importer may
   * use.
   *
   * @param {Loading} importer What has the import.
   * @param {Import} node The import.
   * @param {string} name The module's whole name.
   * @param {ReadonlyMap<string, number>} underWay The modules which are being
   *   loaded, the importer among them, by whole name.
   * @returns {boolean} Whether it does. If not, that is reported, by this or
   *   before.
   * @throws {FlanRuntimeError} Thrown if it does not, and nothing is to be
   *   called with that.
   */
  #checkImport(importer, node, name, underWay) {
    const [scheme] = node.source.split(':');

    if (this.#isBadExport(name) || ((scheme === ProgramModules.#MODULE_SCHEME)
        && this.#isInFileless(importer))) {
      return false;
    }

    const result   = this.#findElseNull(name, this.#baseOf(importer, scheme));

    if (result === null) {
      return false;
    } else if (result.why === undefined) {
      return true;
    }

    this.#note(ProgramModules.#cannotImport(importer, node,
      result.isPrivate
        ? `${result.why}${
          // One which is being loaded could only make a cycle.
          underWay.has(name) ? '' : this.#hintOf(importer, name)}.`
        : result.why,
      ProgramModules.pathOf(name)));

    result.onReport?.();

    return false;
  }

  /**
   * Checks the modules which a module exports, or the program does: each must
   * be directly in it. This reads none of them.
   *
   * @param {string} name The module's whole name, or `''` for the program.
   * @param {Program} program It.
   * @throws {FlanRuntimeError} Thrown if there is no such module, or if the
   *   exporting one is a single file, and nothing is to be called with that.
   */
  #checkModuleExports(name, program) {
    const isFile =
      (name !== '') && !this.#found.get(name)?.isDirectory;

    for (const node of program.moduleExports) {
      const whole = ProgramModules.#joined(name, node.name);
      /** @type {?NameFound} */
      const result = isFile
        ? { why: `\`${ProgramModules.pathOf(name)}\` ${this.#isFile(name)}` }
        : this.#findElseNull(whole, name);

      if (result === null) {
        // Why is reported already.
        this.#badExports.add(whole);
      } else if (result.why !== undefined) {
        this.#note(FlanRuntimeError.withSpan(
          FlanRuntimeError.moduleNotExported(
            ProgramModules.pathOf(whole), result.why),
          FlanAst.nearestSpanOf(program, node)));
        this.#badExports.add(whole);
      }
    }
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
   * @returns {boolean} Whether it is not. If it is, that is reported.
   */
  #checkNoCycle(underWay, places, node, name) {
    const at = places.get(name);

    if (at !== undefined) {
      const names  = [...underWay.slice(at).map((l) => l.name), name];
      const quoted = names.map((n) =>
        `\`${ProgramModules.pathOf(/** @type {string} */ (n))}\``);

      this.#note(ProgramModules.#cannotImport(
        /** @type {Loading} */ (underWay.at(-1)), node,
        `that makes a cycle of imports, in which ${quoted[0]} imports ${
          quoted.slice(1).join(', which imports ')}.`,
        ProgramModules.pathOf(name)));
    }

    return (at === undefined);
  }

  /**
   * Makes a record whose keys are the names which a module exports.
   *
   * @param {string} name The whole name of the module, which has been read, or
   *   `''` for the program.
   * @returns {FabricRecord} The record.
   */
  #exportsRecordOf(name) {
    const program = (name === '') ? this.#program : this.#programs.get(name);

    return this.#modules.get(name)?.record ?? new FabricRecord(
      /** @type {Program} */ (program).exports.map((key) =>
        [key, FabricNull.INSTANCE]));
  }

  /**
   * Gets the names of the modules which a module exports, or the program does.
   *
   * @param {string} name The module's whole name, or `''` for the program.
   * @returns {?(Set<string>|{ why: string })} The names; or why the module
   *   cannot be read; or `null` for a module which cannot be read or parsed, if
   *   that is reported.
   */
  #moduleExportsElseNull(name) {
    const already = this.#exported.get(name);

    if (already !== undefined) {
      return already;
    }

    const program = this.#readElseNull(name);

    if (!(program instanceof Program)) {
      return program;
    }

    const result = new Set(program.moduleExports.map((e) => e.name));

    this.#exported.set(name, result);
    return result;
  }

  /**
   * Finds the module of a name, by way of each part of it before the last. In a
   * directory from which the name begins, or which only holds others and is
   * reached from there, everything can be named. Past those, only what each
   * module on the way exports can be.
   *
   * @param {string} name The module's whole name.
   * @param {?string} base The name of the directory which it begins from, `''`
   *   for the project's own, or `null` for a public name, which begins from
   *   what the project exports.
   * @returns {?NameFound} What there is, or `null` if that can't be told
   *   because of a problem which is reported.
   */
  #findElseNull(name, base) {
    const parts     = name.split('.');
    let   at        = base ?? '';
    let   canSeeAll = (base !== null);
    let   found     = /** @type {?ModuleFound} */ (null);

    for (const part of parts.slice((at === '') ? 0 : at.split('.').length)) {
      const outer = at;

      at = ProgramModules.#joined(outer, part);

      const isLast  = (at === name);
      const subject = isLast ? 'that' : `\`${ProgramModules.pathOf(at)}\``;

      if (at === Project.FILE_MODULE_NAME) {
        return { why: `${subject} is the project file, and not a module.` };
      } else if (this.#isModule(outer)
          && (part === outer.slice(outer.lastIndexOf('.') + 1))) {
        // The file of a directory's own name is the module of the directory.
        return {
          why: `${subject} would be a second name for the module `
            + `\`${ProgramModules.pathOf(outer)}\`.`
        };
      }

      if (this.#unknown.has(at)) {
        return null;
      }

      const got    = this.#lookUp(at);
      const atHere = at;

      if (got.why !== undefined) {
        return got.isUnknown
          ? { why: got.why, onReport: () => this.#unknown.add(atHere) }
          : { why: got.why };
      }

      found = got;

      const isModule = this.#isModule(at);

      if (!isModule && isLast) {
        // This gives why.
        return {
          why:      /** @type {string} */ (found.read().why),
          onReport: () => this.#fileless.add(atHere)
        };
      } else if (!canSeeAll) {
        const owner = (outer === '')
          ? null
          : `\`${ProgramModules.pathOf(outer)}\``;

        if (!isModule) {
          return {
            why: `${subject} is not a module, so what is in it is private to `
              + `${owner ?? 'the project'}`,
            isPrivate: true
          };
        }

        const exported = this.#moduleExportsElseNull(outer);

        if (exported === null) {
          return null;
        } else if (!(exported instanceof Set)) {
          return {
            ...exported, onReport: () => this.#programs.set(outer, null)
          };
        } else if (!exported.has(part)) {
          return {
            why: `${owner ?? 'the project file'} does not export the module `
              + `\`${part}\``,
            isPrivate: true
          };
        }
      }

      if (!isLast && !found.isDirectory) {
        return { why: `${subject} ${this.#isFile(at)}` };
      }

      canSeeAll &&= !isModule;
    }

    return { found: /** @type {ModuleFound} */ (found) };
  }

  /**
   * Says how a module which is private can be imported, if it can be.
   *
   * @param {Loading} importer What would import it.
   * @param {string} name The module's whole name.
   * @returns {string} The end of a sentence, without its period, or `''`.
   */
  #hintOf(importer, name) {
    const base      = this.#baseOf(importer, ProgramModules.#MODULE_SCHEME);
    const start     = (base === '') ? '' : `${base}.`;
    const onProblem = this.#onProblem;

    // Nothing imports what is read only for this.
    this.#onProblem = null;

    try {
      const found =
        name.startsWith(start) ? this.#findElseNull(name, base) : null;

      return ((found !== null) && (found.why === undefined))
        ? `; from here, use \`${ProgramModules.#MODULE_SCHEME}:${
          name.slice(start.length)}\``
        : '';
    } catch (e) {
      // Something else on the way is not well-formed, which is not to be
      // reported in place of this.
      if (e instanceof FlanError) {
        return '';
      }

      throw e;
    } finally {
      this.#onProblem = onProblem;
    }
  }

  /**
   * Indicates whether a name is that of a module which is reported as one that
   * can't be exported, or of one in such a module. Then there is none, wherever
   * it is imported.
   *
   * @param {string} name The module's whole name.
   * @returns {boolean} Whether it is.
   */
  #isBadExport(name) {
    if (this.#badExports.size === 0) {
      return false;
    }

    return name.split('.').some((part_unused, i, parts) =>
      this.#badExports.has(parts.slice(0, i + 1).join('.')));
  }

  /**
   * Indicates whether what an importer's `module:` begins from is not known, as
   * it is in a directory which has no file of its own name, where that is
   * reported as a mistake.
   *
   * @param {Loading} importer What has the import.
   * @returns {boolean} Whether it is.
   */
  #isInFileless({ directory }) {
    if (this.#fileless.size === 0) {
      return false;
    }

    let at = directory;

    while ((at !== '') && !this.#isModule(at)) {
      if (this.#fileless.has(at)) {
        return true;
      }

      at = ProgramModules.#outerOf(at);
    }

    return false;
  }

  /**
   * Says that a module is a single file, and so has no modules in it.
   *
   * @param {string} name The module's whole name, which was looked up.
   * @returns {string} The end of a sentence, with its period.
   */
  #isFile(name) {
    const path = /** @type {string} */ (this.#found.get(name)?.path);

    return `is the file \`${
      MessageText.visibleOf(path)}\`, with no modules in it.`;
  }

  /**
   * Tells whether there is a module of a name which was looked up.
   *
   * @param {string} name The name.
   * @returns {boolean} Whether there is.
   */
  #isModule(name) {
    return (this.#found.get(name)?.path ?? null) !== null;
  }

  /**
   * Gets what there is of a name.
   *
   * @param {string} name The name, of a module or of a directory.
   * @returns {ModuleFound|{ why: string, isUnknown?: boolean }} What there is,
   *   or why there is nothing which can be used.
   */
  #lookUp(name) {
    const already = this.#found.get(name);

    if (already !== undefined) {
      return already;
    }

    const found = /** @type {ModuleTexts} */ (this.#sources).find(name);

    if (found.why === undefined) {
      this.#found.set(name, found);
    }

    return found;
  }

  /**
   * Reads a module, and begins the loading of it.
   *
   * @param {Loading} importer What imports from it.
   * @param {Import} node The import.
   * @param {string} name The module's whole name.
   * @returns {?Loading} The module, or `null` if it cannot be read or parsed,
   *   which is then reported.
   */
  #openElseNull(importer, node, name) {
    const program = this.#readElseNull(name);

    if (program === null) {
      return null;
    } else if (!(program instanceof Program)) {
      this.#note(ProgramModules.#cannotImport(
        importer, node, program.why, ProgramModules.pathOf(name)));
      this.#programs.set(name, null);
      return null;
    }

    // The file of a directory module is in the directory.
    return ProgramModules.#loadingOf(name,
      this.#found.get(name)?.isDirectory
        ? name
        : ProgramModules.#outerOf(name),
      program);
  }

  /**
   * Reports a problem.
   *
   * @param {*} problem The problem, a `FlanError`.
   * @throws {FlanError} Thrown if nothing is to be called with it.
   */
  #note(problem) {
    if (this.#onProblem === null) {
      throw problem;
    }

    this.#onProblem(problem);
  }

  /**
   * Puts the text of each module which is loaded under its whole name, and
   * leaves none under the path of a file. What runs may have a text of its own
   * whose path is the same as that, and which is not to be taken for the file.
   */
  #nameTexts() {
    for (const [name, { path }] of this.#found) {
      const text = (path === null) ? undefined : this.#texts.get(path);

      if (text !== undefined) {
        this.#texts.delete(/** @type {string} */ (path));

        // One which was only on the way to another does not run.
        if (this.#modules.has(name)) {
          this.#texts.set(ProgramModules.pathOf(name), text);
        }
      }
    }
  }

  /**
   * Prepares a program or a module to evaluate, by the name which its locations
   * then have.
   *
   * @param {?string} name A module's whole name, or `null` for the program.
   * @param {Program} program What to evaluate, whose locations have the path of
   *   its file.
   * @returns {?PreparedExpression} It, prepared, or `null` if there is a
   *   problem which keeps it from that, which is then reported.
   */
  #preparedElseNull(name, program) {
    try {
      return this.#vat.prepareProgram((this.#sources === null)
        ? program
        : FlanAst.withPath(program,
          ProgramModules.pathOf(name ?? Project.FILE_MODULE_NAME)));
    } catch (e) {
      if (!(e instanceof FlanRuntimeError)) {
        throw e;
      }

      // What is wrong is found as it is loaded, so the errors are those which
      // have the path of the file.
      /** @type {Array<FlanRuntimeError>} */
      const problems = [];

      new Translator(this.#vat.importSources, null, IotaPlan.PROGRAM,
        (problem) => { problems.push(problem); }).translateProgram(program);

      if (problems.length === 0) {
        throw e;
      }

      // A guard in a class which breaks a rule may be meant for one of its
      // members.
      const broken = ClassChecks.allOf(program).map(({ ofClass }) =>
        /** @type {*} */ (ofClass?.span ?? null));

      for (const problem of problems) {
        const start = problem.span?.start ?? null;

        if ((start === null) || !broken.some((span) => (span !== null)
            && (start >= span.start) && (start < (span.start + span.length)))) {
          this.#note(problem);
        }
      }

      return null;
    }
  }

  /**
   * Reads and parses a module which has been found, if it has not been, and
   * checks what can be checked of it by itself: that it names nothing from
   * outside itself, and that there is each module which it exports.
   *
   * @param {string} name The module's whole name, or `''` for the program.
   * @returns {?(Program|{ why: string })} The module; or why its file cannot be
   *   read; or `null` for a module which cannot be read or parsed, if that is
   *   reported.
   */
  #readElseNull(name) {
    const already = this.#programs.get(name);

    if (already !== undefined) {
      return already;
    }

    const found = /** @type {ModuleFound} */ (this.#found.get(name));
    const path  = /** @type {string} */ (found.path);
    let   program;

    try {
      const got = found.read();

      if (got.why !== undefined) {
        return got;
      }

      const { text, form } = got;

      if (form === 'flanAst') {
        // Its locations are by position, as there is no text for them.
        program = ProgramModules.#moduleOfAst(text, path);
      } else {
        this.#texts.set(path, text);
        program = FlanParser.parseModule(text, path,
          { onProblem: (problem) => this.#note(problem) });
      }
    } catch (e) {
      if (!(e instanceof FlanError)) {
        throw e;
      }

      this.#note(e);
      this.#programs.set(name, null);
      return null;
    }

    const spanOf = FlanAst.nearestSpanGetterOf(program);

    for (const unbound of UnboundNames.allOf(program, () => false)) {
      const reference = VarRef.referenceTextOf(unbound.name);

      this.#note(FlanRuntimeError.withSpan(
        (this.#vat.grant.getElseNull(unbound.name) === null)
          ? FlanRuntimeError.unboundVariable(reference)
          : FlanRuntimeError.notGrantedToModule(reference),
        spanOf(unbound)));
    }

    this.#checkModuleExports(name, program);
    this.#programs.set(name, program);
    return program;
  }

  /**
   * Gets the directory which the name in an import of a scheme begins from.
   *
   * @param {Loading} importer What has the import.
   * @param {string} scheme The scheme.
   * @returns {?string} The directory's whole name, `''` for the project's own,
   *   or `null` for a public name.
   */
  #baseOf(importer, scheme) {
    if (scheme === ProgramModules.#PROJECT_SCHEME) {
      return null;
    }

    let { directory } = importer;

    if (scheme === ProgramModules.#MODULE_SCHEME) {
      // The innermost directory which is a module, or else the project.
      while ((directory !== '')
          && !this.#isModule(directory)) {
        directory = ProgramModules.#outerOf(directory);
      }
    }

    return directory;
  }

  /**
   * Gets the whole name of the module which an import is from.
   *
   * @param {Loading} importer What has the import.
   * @param {Import} node The import.
   * @returns {?string} The name, without the scheme, or `null` if the program
   *   is not a project file, which is then reported.
   */
  #wholeNameElseNull(importer, node) {
    const [scheme, path] = node.source.split(':');

    if (this.#sources === null) {
      this.#note(ProgramModules.#cannotImport(importer, node,
        `${Project.WHICH_PROGRAMS} has modules.`));
      return null;
    }

    return ProgramModules.#joined(this.#baseOf(importer, scheme) ?? '', path);
  }

  //
  // Static members
  //

  /** @type {string} The scheme of a module by its name in the importer's. */
  static #MODULE_SCHEME = 'module';

  /** @type {string} The scheme of a module by its whole name. */
  static #PROJECT_SCHEME = 'project';

  /**
   * Gets the path which a module's locations have as the program runs: its
   * whole name, with the scheme.
   *
   * @param {string} name The name, without the scheme, or for the project file,
   *   `Project.FILE_MODULE_NAME`.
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

  /**
   * Joins the name of a directory and a name in it.
   *
   * @param {string} directory The directory's, `''` for the project's own.
   * @param {string} name The name.
   * @returns {string} The whole name.
   */
  static #joined(directory, name) {
    return (directory === '') ? name : `${directory}.${name}`;
  }

  /**
   * Gets the name of the directory which a name is directly in.
   *
   * @param {string} name The name.
   * @returns {string} The directory's, `''` for the project's own.
   */
  static #outerOf(name) {
    return name.slice(0, Math.max(name.lastIndexOf('.'), 0));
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

    return {
      name, directory, program, imports: Object.freeze(imports), at: 0,
      unusable: new Set()
    };
  }

  static {
    Object.freeze(this);
  }
}
