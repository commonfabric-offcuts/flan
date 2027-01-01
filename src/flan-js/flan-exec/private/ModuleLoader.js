import { FabricRecord } from '@this/data-model';
import { FlanError, FlanRuntimeError } from '@this/error';
import {
  ClassChecks, FlanAst, Import, Program, Project, UnboundNames, VarRef
} from '@this/flan-ast';
import { MessageText } from '@this/text-syntax';

import { ErrorValues } from '#p/ErrorValues';
import { Frames } from '#p/Frames';
import { IotaPlan } from '#p/IotaPlan';
import { ModulePrograms } from '#p/ModulePrograms';
import { Translator } from '#p/Translator';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/Environment').Environment} Environment */
/**
 * @typedef {import('#x/PreparedExpression').PreparedExpression}
 *   PreparedExpression
 */
/** @typedef {import('@this/flan-ast').Program['span']} FlanSpan */
/** @typedef {import('#x/Vat').Vat} Vat */
/**
 * @typedef {{ name: string, what: 'kind'|'module' }} ModuleNeed
 * What the loading of a program needs next: of a module or a directory, by its
 * whole name, either the `kind` of thing which it is, or the AST of the module.
 */
/**
 * @typedef {{ program: Program, why?: undefined }
 *   |{ why: string|FlanError }} ModuleAnswer
 * The answer to a need for a module's AST: that, or why there is none, which is
 * the end of a sentence, or an error in its text.
 */
/**
 * @typedef {{ isDirectory: boolean, isModule: boolean, path: ?string,
 *   whyNot: ?string, why?: undefined }|{ why: string, isUnknown: boolean }}
 *   NameKind
 * What there is of a name: whether it is a directory, which may have other
 * modules in it, and whether it is a module; for a module, the path of its
 * file, if that is known, and otherwise why there is none, if that was given;
 * or why there is nothing which can be used. A path and a reason are only for
 * messages.
 */
/**
 * @template T
 * @typedef {Generator<ModuleNeed, T, void>} Steps
 * A part of the loading, which stops wherever it needs something.
 */
/**
 * @typedef {{ name: string, module: string, key: string }} ModuleBinding
 * A binding of an import from a module: the name which it binds, the module's
 * whole name, and the name of the module's export.
 */
/**
 * @typedef {{ exports: ReadonlySet<string>,
 *   moduleExports: ReadonlySet<string>, program: ?Program }} ReadModule
 * What is kept of a module which is read, or of the program: the names which it
 * exports, and those of the modules which it exports; and its AST, until its
 * loading begins. Only a module which is on the way to another, and which
 * nothing imports, still has that at the end.
 */
/**
 * @typedef {{ node: Import, span: ?FlanSpan, isModule: boolean,
 *   useSpans: ?ReadonlyMap<string, ?FlanSpan>,
 *   problems: ReadonlyArray<FlanRuntimeError> }} KeptImport
 * What is kept of an import: its node, and the span which locates it; whether
 * it is from a module; for a namespace import from one, where each name it
 * binds is first used; and for one which is not from a module, what is wrong
 * with it.
 */
/**
 * @typedef {{ prepared: ?PreparedExpression,
 *   uses: ReadonlyArray<string>,
 *   bindings: ReadonlyArray<ModuleBinding> }} LoadedModule
 * A module which is loaded, or the program: what gives the record of what the
 * module exports, with the values, or `null` if there is a problem which keeps
 * it from being prepared, or once it is evaluated; the whole names of the
 * modules which it imports from, in order; and the bindings of those imports.
 */
/**
 * @typedef {{ name: ?string, directory: string,
 *   imports: ReadonlyArray<KeptImport>, at: number,
 *   prepared: ?PreparedExpression, guards: ReadonlyArray<FlanRuntimeError>,
 *   failure: ?Error, unusable: Set<KeptImport> }} Loading
 * A program or a module whose loading is under way, with nothing of its AST: a
 * module's whole name, or `null` for the program; the name of the directory
 * which it is in, `''` for the project's own; its imports; how many of those
 * have been taken so far; what evaluates it, or `null` if there is a problem
 * which keeps it from being prepared; what is wrong with its guards; what made
 * the preparing fail, if that is anything else, such as a failure of the
 * engine; and those of its imports which are of modules whose exports are not
 * known, because of a problem which is reported.
 */
/**
 * @typedef {{ why?: undefined, isDirectoryOnly?: undefined }|{ why: string,
 *   isPrivate?: boolean, isDirectoryOnly?: boolean,
 *   onReport?: () => void }} NameFound
 * Why a name does not lead to a module, if it does not, as the end of a
 * sentence: with its period, unless it is that the module is private; and
 * whether that is because it is a directory which is not a module. If there is
 * an `onReport`, it is to be called once that is reported, so that what follows
 * from it is not.
 */

/**
 * What loads the code of a vat, a piece at a time: a program and modules, per
 * the manual's page on imports, each given as its AST. It knows the names of
 * modules, and nothing of where they come from.
 *
 * It does not look for anything itself. An **addition** begins with a program,
 * or with a name which nothing asked for. It stops wherever it needs something
 * ({@link #need}), and goes on once it is given that, by {@link #addName},
 * {@link #addModule}, or {@link #fail}, until everything which the program or
 * the module imports from is loaded. The order is that of the text, depth
 * first: the modules which something imports from are loaded whole, and then
 * the names which it imports are checked, and the rest of it. A module which is
 * only on the way to one which is imported by its public name is read, for
 * which modules it exports, and is not loaded.
 *
 * The first problem is thrown, or if the maker of this asks for them, each one
 * is given to it. One which is thrown ends the addition: what is not finished
 * is dropped, and can be given again, and what is finished stays. What is
 * refused because of when it is given is an error too, which changes nothing.
 *
 * Nothing is evaluated as it is loaded. Then {@link #evaluateElseNull}
 * evaluates each module which the program needs, once, after those which it
 * imports from, and then the program.
 *
 * The AST of a module is let go of as its loading begins, before the modules
 * which it imports from are read. What is found wrong then, which is not to be
 * reported before they are loaded, is kept until it is.
 *
 * To give its maker every problem, the loading goes on past each, by the same
 * code. What can only be told of a module which has been read is then not
 * reported of one which could not be, whose own problem is.
 *
 * An error found as code is loaded is located by the path which the AST has.
 * Once it runs, its locations have a module's whole name in place of that,
 * `project:<name>`, and for the program of a project, `project:project`.
 *
 * A module is evaluated in the vat, as the program's own code is, but it is
 * granted nothing: it may name nothing from outside itself but what it imports.
 */
export class ModuleLoader {
  /** @type {Vat} The vat. */
  #vat;

  /** @type {FabricRecord} What the program is granted; its modules are not. */
  #grant;

  /**
   * @type {boolean} Whether there can be modules. If not, an import from one is
   * an error, and nothing is ever needed.
   */
  #hasModules = true;

  /**
   * @type {Map<string, LoadedModule>} The modules which are loaded, by whole
   * name.
   */
  #modules = new Map();

  /**
   * @type {Map<string, FabricRecord>} What each module which is evaluated
   * exports, by whole name.
   */
  #records = new Map();

  /** @type {Set<string>} The whole names of the modules being evaluated. */
  #evaluating = new Set();

  /**
   * @type {Set<string>} The whole names of the modules whose evaluation failed.
   * There is never anything to be had of those.
   */
  #failed = new Set();

  /** @type {Map<string, NameKind>} What each name asked for so far is. */
  #found = new Map();

  /**
   * @type {Map<string, ?ReadModule>} The modules read so far, by whole name,
   * whether or not they are loaded, and the program, by `''`. It is `null` for
   * a module which cannot be read or parsed, once that is reported.
   */
  #read = new Map();

  /**
   * @type {Map<string, Program>} The modules which are given and not read yet,
   * by whole name.
   */
  #given = new Map();

  /**
   * @type {Array<string>} The whole names of the modules which were given
   * before anything needed them, in this addition, all of which it loads.
   */
  #toLoad = [];

  /**
   * @type {Set<string>} The whole names in {@link #found} which are new in this
   * addition.
   */
  #freshFound = new Set();

  /**
   * @type {Set<string>} The whole names of the modules in {@link #read} which
   * were read, or whose AST was taken, in this addition.
   */
  #freshRead = new Set();

  /**
   * @type {Map<string, ReadonlySet<string>>} The names of the modules which
   * each module exports that was only on the way to another, in an addition
   * which is done, by its whole name. If it is given again, those stay.
   */
  #settledExports = new Map();

  /**
   * @type {Set<string>} The whole names of the modules which were given as
   * public: each is as if what it is directly in had exported it.
   */
  #publicNames = new Set();

  /**
   * @type {Set<string>} The whole names in {@link #publicNames} which are new
   * in this addition.
   */
  #freshPublic = new Set();

  /**
   * @type {Set<string>} The whole names whose path in {@link #found} came with
   * a module, in this addition.
   */
  #freshPaths = new Set();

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

  /** @type {?Steps<void>} The addition under way, or `null` for none. */
  #steps = null;

  /**
   * @type {?ModuleNeed} What the addition under way needs next, or `null` if
   * there is none.
   */
  #need = null;

  /**
   * @type {?ModuleAnswer} The answer to a need for a module's AST, until the
   * step which needs it takes it, or `null` for none. (A generator would keep
   * the last value which it is sent, and so the AST.)
   */
  #answer = null;

  /** @type {boolean} Whether the addition under way is that of the program. */
  #isAddingProgram = false;

  /**
   * @type {?LoadedModule} The program, ready to evaluate, or `null` until it
   * and what it needs is loaded.
   */
  #main = null;

  /**
   * Constructs an instance, which has no code yet.
   *
   * @param {Vat} vat The vat to load code for.
   * @param {FabricRecord} grant What the vat's program is granted.
   * @param {?((problem: FlanError) => void)} [onProblem] Function to call with
   *   each problem found, in order, or `null` (the default) to throw the first.
   *   If it is called at all, the program can't be evaluated.
   */
  constructor(vat, grant, onProblem = null) {
    this.#vat       = vat;
    this.#grant     = grant;
    this.#onProblem = onProblem;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {?ModuleNeed} What the addition under way needs next, or `null` if
   * there is none.
   */
  get need() {
    return this.#need;
  }

  /** @returns {boolean} Whether there is a program, with all that it needs. */
  get hasProgram() {
    return this.#main !== null;
  }

  /** @returns {boolean} Whether the program is what is being added. */
  get isAddingProgram() {
    return this.#isAddingProgram;
  }

  /**
   * Adds a module. If nothing asked for it, this begins an addition.
   *
   * @param {string} name The module's whole name.
   * @param {Program} program It, every location in which has the one path.
   * @param {?string} [path] The path of its file, for a message, if that is not
   *   known already.
   * @param {boolean} [isPublic] Whether it is public as if what it is directly
   *   in had exported it. If not, it is so only if that does, or if it was
   *   given as public before.
   * @throws {FlanError} Thrown for the first problem from here on, up to the
   *   next thing which is needed, if nothing is to be called with it.
   */
  addModule(name, program, path = null, isPublic = false) {
    this.checkAddable(name, 'module');

    if (isPublic && !this.#publicNames.has(name)) {
      this.#publicNames.add(name);
      this.#freshPublic.add(name);
    }

    const need  = this.#need;
    const found = /** @type {Exclude<NameKind, { why: string }>|undefined} */ (
      this.#found.get(name));

    if (found === undefined) {
      this.#setFound(name,
        { isDirectory: false, isModule: true, path, whyNot: null });
    } else if (found.path === null) {
      // This is the first to say where it is.
      this.#found.set(name, Object.freeze({ ...found, path }));
    }

    if ((found?.path ?? null) === null) {
      this.#freshPaths.add(name);
    }

    if ((need !== null) && (need.what === 'module')) {
      this.#goOn({ program });
      return;
    }

    this.#given.set(name, program);
    this.#toLoad.push(name);

    if (need === null) {
      this.#steps = this.#loadGiven();
    }

    this.#goOn(null);
  }

  /**
   * Says what there is of a name. If nothing asked for it, this begins an
   * addition, of the module if it is one.
   *
   * @param {string} name The whole name.
   * @param {Exclude<NameKind, { why: string }>} kind What there is.
   * @throws {FlanError} Thrown as {@link #addModule} does.
   */
  addName(name, kind) {
    this.checkAddable(name, 'kind');
    this.#setFound(name, kind);

    if (this.#need === null) {
      this.#steps = this.#loadFrom(name, !kind.isModule);
    }

    this.#goOn(null);
  }

  /**
   * Adds the program, which begins an addition.
   *
   * @param {Program} program The program, each of whose free names is one which
   *   its grant has.
   * @param {boolean} isProject Whether it is the program of a project. If not,
   *   an import from a module is an error, and nothing is ever needed.
   * @param {Program} [toRun] What to run, if that is not the program itself:
   *   one made from it, with the same imports, and perhaps more, each of whose
   *   locations already has the path which it is to have.
   * @param {IotaPlan} [iotaPlan] Which `iota`s the objects which its code makes
   *   get.
   * @throws {FlanError} Thrown as {@link #addModule} does.
   */
  addProgram(program, isProject, toRun = program, iotaPlan = IotaPlan.PROGRAM) {
    this.#hasModules      = isProject;
    this.#isAddingProgram = true;
    this.#steps           = this.#loadProgram(program, toRun, iotaPlan);
    this.#goOn(null);
  }

  /**
   * Checks that something can be given now: that it is what is needed, or if
   * nothing is, that it begins an addition. For a module, that can also be
   * where what there is of its name is what is needed.
   *
   * @param {string} name The whole name which it is of.
   * @param {ModuleNeed['what']} what What it is.
   * @throws {FlanRuntimeError} Thrown if it can't be given.
   */
  checkAddable(name, what) {
    const need     = this.#need;
    const isNeeded = (need !== null) && (need.name === name)
      && ((need.what === what) || (what === 'module'));

    if (isNeeded) {
      return;
    }

    // One which was only on the way to another, in an earlier addition, can be
    // added now.
    const isThere = (what === 'kind')
      ? this.#found.has(name)
      : (this.#given.has(name) || this.#modules.has(name)
        || (this.#read.has(name) && this.#freshRead.has(name)));
    let   why     = null;

    // The program is what has an empty name here.
    if (isThere && (name !== '')) {
      why = 'there is one already.';
    } else if (need !== null) {
      why = `\`${need.name}\` is needed first.`;
    } else if (!Import.isSource(ModuleLoader.pathOf(name))) {
      why = 'that is not the name of a module.';
    }

    if (why !== null) {
      throw FlanRuntimeError.moduleNotAddable(name, why);
    }
  }

  /**
   * Evaluates the modules which the program needs, and then the program, once
   * all of that is loaded. This can be done once.
   *
   * @param {Environment} env The environment to evaluate the program in, but
   *   for what it imports.
   * @returns {?BaseFabricValue} The program's result, or `null` if it produces
   *   `void`.
   * @throws {FlanRuntimeError} Thrown if a module or the program fails.
   */
  evaluateElseNull(env) {
    const main = /** @type {LoadedModule} */ (this.#main);

    // Nothing needs its code again.
    this.#main = ModuleLoader.#EVALUATED;
    this.#evaluateModules(main.uses);

    return /** @type {PreparedExpression} */ (main.prepared).evaluateElseNull(
      this.#environmentOf(main, env));
  }

  /**
   * Checks that a module exports the same modules as before, if it was given
   * before, only on the way to another. What is loaded relies on those.
   *
   * @param {string} name The module's whole name.
   * @param {Program} program The module, as it is given now.
   * @throws {FlanRuntimeError} Thrown if it does not.
   */
  checkSameExports(name, program) {
    const before = this.#settledExports.get(name) ?? null;

    if (before === null) {
      return;
    }

    const { moduleExports } = ModuleLoader.#readModuleOf(program);

    if ((moduleExports.size !== before.size)
        || [...moduleExports].some((part) => !before.has(part))) {
      throw FlanRuntimeError.moduleNotAddable(name,
        'it does not export the same modules as before.');
    }
  }

  /**
   * Checks that there is a module which is loaded, by a name which can be used
   * from outside the program: a public one, or if that does not matter, any.
   * This begins no addition.
   *
   * @param {string} name The module's whole name.
   * @param {boolean} allowPrivate Whether it may be private.
   * @returns {?ModuleNeed} What there would have to be first, or `null` for
   *   nothing.
   * @throws {FlanRuntimeError} Thrown if there can be no such module, or it is
   *   private: the error of an import from `project:` and the name, which is
   *   not located.
   */
  needForExports(name, allowPrivate) {
    const path   = ModuleLoader.pathOf(name);
    const result = Import.isSource(path)
      ? this.#findElseNull(name, allowPrivate ? '' : null,
        allowPrivate ? 'add' : 'look').next()
      : { done: true, value: { why: 'that is not the name of a module.' } };

    if (!result.done) {
      return /** @type {ModuleNeed} */ (result.value);
    }

    const { why, isPrivate } = /** @type {*} */ (result.value);

    if (why !== undefined) {
      throw FlanRuntimeError.importNoModule(
        path, name, isPrivate ? `${why}.` : why);
    }

    return this.#modules.has(name) ? null : { name, what: 'module' };
  }

  /**
   * Checks that a module which is loaded can be evaluated, if it is not yet:
   * that neither it nor any which it needs has failed, or is being evaluated.
   *
   * @param {string} name Its whole name.
   * @throws {FlanRuntimeError} Thrown if it can't.
   */
  checkCanEvaluate(name) {
    const names = new Set([name]);

    // More are added meanwhile.
    for (const at of names) {
      if (!this.#records.has(at)) {
        this.#checkReady(at);

        const { uses } = /** @type {LoadedModule} */ (this.#modules.get(at));

        for (const used of uses) {
          names.add(used);
        }
      }
    }
  }

  /**
   * Gets what a module exports, evaluating it first if it is not yet, and
   * whatever that needs. It must be loaded.
   *
   * @param {string} name Its whole name.
   * @returns {FabricRecord} The record of its exports, the same one each time.
   * @throws {FlanRuntimeError} Thrown if the evaluation of a module fails, or
   *   failed before, or is under way.
   */
  exportsOf(name) {
    this.#evaluateModules([name]);

    return /** @type {FabricRecord} */ (this.#records.get(name));
  }

  /**
   * Says that there is nothing which can be used of the name which is needed,
   * or that there is no module to be had.
   *
   * @param {string} name The whole name.
   * @param {string|FlanError} why Why, as the end of a sentence, with its
   *   period; or for a module, an error in its text.
   * @param {boolean} [isUnknown] Whether it can't be told what there is of the
   *   name, as when the host fails to look; `false` by default.
   * @throws {FlanError} Thrown as {@link #addModule} does, which it always is
   *   if nothing is to be called with it.
   */
  fail(name, why, isUnknown = false) {
    const need = this.#need;

    if (need?.name !== name) {
      throw FlanRuntimeError.moduleNotAddable(name, (need === null)
        ? 'nothing needs it.'
        : `\`${need.name}\` is needed first.`);
    }

    if (need.what === 'kind') {
      this.#setFound(name, { why: /** @type {string} */ (why), isUnknown });
    }

    this.#goOn({ why });
  }

  /**
   * Sets the program, which imports from no modules, to one which is ready to
   * evaluate.
   *
   * @param {PreparedExpression} prepared What evaluates it.
   */
  setProgram(prepared) {
    this.#main = Object.freeze({ ...ModuleLoader.#EVALUATED, prepared });
    this.#setPlainProgram();
  }

  /**
   * Lets go of what only the adding of more code would need, once no more is to
   * be added: the AST of each module which was only on the way to another.
   */
  finish() {
    this.#read.clear();
  }

  /**
   * Indicates whether a module is loaded.
   *
   * @param {string} name Its whole name.
   * @returns {boolean} Whether it is.
   */
  hasModule(name) {
    return this.#modules.has(name);
  }

  /**
   * Ends the addition under way, dropping whatever of it is not finished. A
   * module which is finished stays, and with it, what there is of each name on
   * the way to it or which it exports. What there is of a name which an earlier
   * addition had stays too.
   */
  abandon() {
    const kept = new Set();

    if (this.#main === null) {
      this.#read.delete('');
    }

    for (const name of this.#modules.keys()) {
      for (let at = name; at !== ''; at = ModuleLoader.#outerOf(at)) {
        kept.add(at);
      }
    }

    for (const name of this.#freshRead) {
      if (!this.#modules.has(name)) {
        this.#read.delete(name);
      }
    }

    for (const name of [...kept]) {
      for (const part of this.#read.get(name)?.moduleExports ?? []) {
        kept.add(ModuleLoader.#joined(name, part));
      }
    }

    for (const name of this.#freshFound) {
      if (!kept.has(name)) {
        this.#found.delete(name);
      }
    }

    for (const name of this.#freshPaths) {
      const found = this.#found.get(name);

      if ((found !== undefined) && !this.#modules.has(name)) {
        // Another can be given in its place, from elsewhere.
        this.#found.set(name, Object.freeze({ ...found, path: null }));
      }
    }

    for (const name of this.#freshPublic) {
      if (!this.#modules.has(name)) {
        this.#publicNames.delete(name);
      }
    }

    this.#endAddition();
  }

  /** Notes that there is a program, which exports no modules. */
  #setPlainProgram() {
    this.#read.set('', Object.freeze({
      exports: new Set(), moduleExports: new Set(), program: null
    }));
  }

  /**
   * Checks that a module's evaluation has not failed, and is not under way.
   *
   * @param {string} name The module's whole name.
   * @throws {FlanRuntimeError} Thrown if it has, or is.
   */
  #checkReady(name) {
    if (this.#failed.has(name) || this.#evaluating.has(name)) {
      throw FlanRuntimeError.ofProblem('ModuleNotReady', { name });
    }
  }

  /** Ends the addition under way, all of which is finished or dropped. */
  #endAddition() {
    if (!this.#hasModules) {
      // That was only of the program. What is added after it can import from
      // modules.
      this.#hasModules = true;

      if (this.#main !== null) {
        this.#setPlainProgram();
      }
    }

    // An AST takes much memory, and may never be needed. If the module is to be
    // loaded after all, it is asked for again.
    for (const name of this.#freshRead) {
      const module = this.#read.get(name) ?? null;

      if ((module !== null) && (module.program !== null)) {
        this.#settledExports.set(name, module.moduleExports);
        this.#read.set(name, Object.freeze({ ...module, program: null }));
      }
    }

    this.#steps           = null;
    this.#need            = null;
    this.#isAddingProgram = false;
    this.#toLoad.length   = 0;
    this.#given.clear();
    this.#freshFound.clear();
    this.#freshPaths.clear();
    this.#freshPublic.clear();
    this.#freshRead.clear();
  }

  /**
   * Gets the environment which a program or a module is evaluated in, once each
   * module which it imports from is evaluated.
   *
   * @param {LoadedModule} module The program or module.
   * @param {Environment} outer The environment without what that imports.
   * @returns {Environment} The environment.
   */
  #environmentOf({ bindings }, outer) {
    return outer.withAll(bindings.map(({ name, module, key }) => {
      const record = /** @type {FabricRecord} */ (this.#records.get(module));

      return [name, /** @type {*} */ (record.getElseNull(key))];
    }));
  }

  /**
   * Evaluates modules which are loaded, and those which they import from, each
   * after what it imports from, and none twice.
   *
   * @param {ReadonlyArray<string>} names The whole names.
   */
  #evaluateModules(names) {
    /** @typedef {{ names: ReadonlyArray<string>, at: number }} Level */
    /** @type {Array<Level>} */
    const underWay = [{ names, at: 0 }];

    // This is not recursion, for the same reason as the loading is not.
    while (underWay.length !== 0) {
      const level = /** @type {Level} */ (underWay.at(-1));

      if (level.at === level.names.length) {
        underWay.pop();
        // The one which imports from these is next, if one does. Nothing has
        // had it evaluated meanwhile, as it was not to be had without these.
        const outer = underWay.at(-1);

        if (outer !== undefined) {
          this.#evaluateModule(outer.names[outer.at]);
          outer.at++;
        }
      } else if (this.#records.has(level.names[level.at])) {
        // What was evaluated since may have had this evaluated, too.
        level.at++;
      } else {
        this.#checkReady(level.names[level.at]);

        const { uses } = /** @type {LoadedModule} */ (
          this.#modules.get(level.names[level.at]));

        underWay.push({ names: uses, at: 0 });
      }
    }
  }

  /**
   * Evaluates a module, those which it imports from being evaluated.
   *
   * @param {string} name Its whole name.
   * @throws {*} Thrown if it fails, as an error of the vat's, whose stack has
   *   nothing of what had the module evaluated.
   */
  #evaluateModule(name) {
    const module   = /** @type {LoadedModule} */ (this.#modules.get(name));
    const env      = this.#vat.globalEnvironment;
    const state    = Frames.state;
    const top      = state.top;
    const callSite = state.callSite;

    // Nothing needs its code again.
    this.#modules.set(name, ModuleLoader.#EVALUATED);
    this.#evaluating.add(name);
    state.top      = null;
    state.callSite = null;

    try {
      this.#records.set(name, /** @type {FabricRecord} */ (
        /** @type {PreparedExpression} */ (module.prepared).evaluate(
          this.#environmentOf(module, env))));
    } catch (e) {
      this.#failed.add(name);
      // It may have left no function, which would have taken its stack.
      throw ErrorValues.carrierOf(e, env.iotaFactory);
    } finally {
      this.#evaluating.delete(name);
      state.top      = top;
      state.callSite = callSite;
    }
  }

  /**
   * Goes on with the addition under way, up to the next thing which it needs.
   *
   * @param {?ModuleAnswer} answer The module's AST, or why there is none, if
   *   that is what was needed.
   */
  #goOn(answer) {
    const steps = /** @type {Steps<void>} */ (this.#steps);
    let   isOk  = false;

    try {
      this.#answer = answer;

      const { done, value } = steps.next();

      if (done) {
        this.#endAddition();
      } else {
        this.#need = value;
      }

      isOk = true;
    } finally {
      if (!isOk) {
        this.abandon();
      }
    }
  }

  /**
   * Sets what there is of a name, in the addition under way.
   *
   * @param {string} name The whole name.
   * @param {NameKind} kind What there is.
   */
  #setFound(name, kind) {
    this.#found.set(name, Object.freeze({ ...kind }));
    this.#freshFound.add(name);
  }

  /**
   * Sets what is kept of a module which is read, in the addition under way.
   *
   * @param {string} name The whole name, or `''` for the program.
   * @param {?ReadModule} module What is kept, or `null` for one which cannot be
   *   read or parsed.
   */
  #setRead(name, module) {
    this.#read.set(name, module);
    this.#freshRead.add(name);
  }

  /**
   * Loads each module which was given before anything needed it, if nothing has
   * needed it since.
   *
   * @yields {ModuleNeed} What it needs.
   * @returns {Steps<void>} The steps.
   */
  *#loadGiven() {
    // More may be given meanwhile.
    for (let i = 0; i < this.#toLoad.length; i++) {
      yield* this.#loadNamed(this.#toLoad[i], false);
    }
  }

  /**
   * Loads a module by its name alone, and then each which was given ahead.
   *
   * @param {string} name The whole name.
   * @param {boolean} isDirectoryOnly As for {@link #loadNamed}.
   * @yields {ModuleNeed} What it needs.
   * @returns {Steps<void>} The steps.
   */
  *#loadFrom(name, isDirectoryOnly) {
    yield* this.#loadNamed(name, isDirectoryOnly);
    yield* this.#loadGiven();
  }

  /**
   * Loads a module by its name alone, whether or not it is private, or finds
   * that there is a directory of the name.
   *
   * @param {string} name The whole name.
   * @param {boolean} isDirectoryOnly Whether what there is of the name is known
   *   to be a directory which is not a module.
   * @yields {ModuleNeed} What it needs.
   * @returns {Steps<void>} The steps.
   */
  *#loadNamed(name, isDirectoryOnly) {
    if (this.#modules.has(name)) {
      return;
    }

    const errorOf = (/** @type {string} */ why) =>
      FlanRuntimeError.moduleNotAddable(name, why);
    const found   = yield* this.#findElseNull(name, '', 'add');

    if ((found === null)
        || (isDirectoryOnly && (found.isDirectoryOnly ?? false))) {
      return;
    } else if (found.why !== undefined) {
      this.#note(errorOf(found.why));
      return;
    }

    const opened = yield* this.#openElseNull(name, errorOf);

    if (opened !== null) {
      yield* this.#loadAll(opened);
    }
  }

  /**
   * Loads the program, and every module which it needs or which is given ahead.
   *
   * @param {Program} program The program.
   * @param {Program} toRun What to run.
   * @param {IotaPlan} iotaPlan Which `iota`s its objects get.
   * @yields {ModuleNeed} What it needs.
   * @returns {Steps<void>} The steps.
   */
  *#loadProgram(program, toRun, iotaPlan) {
    if (this.#hasModules) {
      // Only what it exports is ever looked up.
      this.#setRead('', Object.freeze(
        { ...ModuleLoader.#readModuleOf(program), program: null }));
      yield* this.#checkModuleExports('', program);
    }

    const main = yield* this.#loadAll(
      this.#loadingOf(null, '', program, toRun, iotaPlan));

    yield* this.#loadGiven();
    this.#main = main;
  }

  /**
   * Loads a program or a module, and every module which it needs.
   *
   * @param {Loading} root Its loading, which has just begun.
   * @yields {ModuleNeed} What it needs.
   * @returns {Steps<LoadedModule>} The steps, which give it.
   */
  *#loadAll(root) {
    /** @type {Array<Loading>} */
    const underWay = [root];

    /** @type {Map<string, number>} Where each module is in `underWay`. */
    const places = new Map((root.name === null) ? [] : [[root.name, 0]]);

    // This is not recursion, so that a long chain of modules needs no more of
    // the engine's stack than a short one.
    for (;;) {
      const loading = /** @type {Loading} */ (underWay.at(-1));
      const kept    = loading.imports[loading.at];

      if (kept === undefined) {
        const loaded = this.#finish(loading);

        underWay.pop();

        if (loading.name !== null) {
          this.#modules.set(loading.name, loaded);
          places.delete(loading.name);
        }

        if (underWay.length === 0) {
          return loaded;
        }

        continue;
      }

      loading.at++;

      if (!kept.isModule) {
        continue;
      }

      const name = this.#wholeNameElseNull(loading, kept);

      if ((name === null)
          || !(yield* this.#checkImport(loading, kept, name, places))) {
        loading.unusable.add(kept);
      } else if (!this.#modules.has(name)
          && this.#checkNoCycle(underWay, places, kept, name)) {
        const opened = yield* this.#openElseNull(name, (why) =>
          ModuleLoader.#cannotImport(kept, why, name));

        if (opened === null) {
          loading.unusable.add(kept);
        } else {
          places.set(name, underWay.length);
          underWay.push(opened);
        }
      }
    }
  }

  /**
   * Checks the names which a program or a module imports, once each module that
   * it imports from is loaded, and reports what else is wrong with it.
   *
   * @param {Loading} loading The program or module.
   * @returns {LoadedModule} It, loaded.
   */
  #finish(loading) {
    /** @type {Array<ModuleBinding>} */
    const bindings = [];
    /** @type {Set<string>} */
    const uses     = new Set();

    // Every import is checked here, in order.
    for (const kept of loading.imports) {
      const { isModule, node, problems, span, useSpans } = kept;

      for (const problem of problems) {
        this.#note(problem);
      }

      if (!isModule || loading.unusable.has(kept)) {
        continue;
      }

      const module = /** @type {string} */ (
        this.#wholeNameElseNull(loading, kept));
      const { exports } = /** @type {ReadModule} */ (this.#read.get(module));

      uses.add(module);

      for (const { key, id: name } of node.bindings) {
        if (exports.has(key)) {
          bindings.push({ name, module, key });
        } else {
          this.#note(Translator.noNameError(
            node, key, useSpans?.get(name) ?? span));
        }
      }
    }

    for (const problem of loading.guards) {
      this.#note(problem);
    }

    if (loading.failure !== null) {
      throw loading.failure;
    }

    return Object.freeze({
      prepared: loading.prepared,
      uses:     Object.freeze([...uses]),
      bindings: Object.freeze(bindings)
    });
  }

  /**
   * Checks that an import leads to a module, by a name which its importer may
   * use.
   *
   * @param {Loading} importer What has the import.
   * @param {KeptImport} kept The import.
   * @param {string} name The module's whole name.
   * @param {ReadonlyMap<string, number>} underWay The modules which are being
   *   loaded, the importer among them, by whole name.
   * @yields {ModuleNeed} What it needs.
   * @returns {Steps<boolean>} The steps, which give whether it does. If not,
   *   that is reported, by this or before.
   * @throws {FlanRuntimeError} Thrown if it does not, and nothing is to be
   *   called with that.
   */
  *#checkImport(importer, kept, name, underWay) {
    const [scheme] = kept.node.source.split(':');

    if (this.#isBadExport(name) || ((scheme === ModuleLoader.#MODULE_SCHEME)
        && this.#isInFileless(importer))) {
      return false;
    }

    const result =
      yield* this.#findElseNull(name, this.#baseOf(importer, scheme));

    if (result === null) {
      return false;
    } else if (result.why === undefined) {
      return true;
    }

    // One which is being loaded could only make a cycle.
    const hint = (result.isPrivate && !underWay.has(name))
      ? yield* this.#hintOf(importer, name)
      : '';

    this.#note(ModuleLoader.#cannotImport(kept,
      result.isPrivate ? `${result.why}${hint}.` : result.why, name));

    result.onReport?.();

    return false;
  }

  /**
   * Checks the modules which a module exports, or the program does: each must
   * be directly in it. This reads none of them.
   *
   * @param {string} name The module's whole name, or `''` for the program.
   * @param {Program} program It.
   * @yields {ModuleNeed} What it needs.
   * @returns {Steps<void>} The steps.
   * @throws {FlanRuntimeError} Thrown if there is no such module, or if the
   *   exporting one is a single file, and nothing is to be called with that.
   */
  *#checkModuleExports(name, program) {
    const isFile = (name !== '') && !this.#isDirectory(name);

    for (const node of program.moduleExports) {
      const whole = ModuleLoader.#joined(name, node.name);
      /** @type {?NameFound} */
      const result = isFile
        ? { why: `\`${ModuleLoader.pathOf(name)}\` ${this.#isFile(name)}` }
        : yield* this.#findElseNull(whole, name);

      if (result === null) {
        // Why is reported already.
        this.#badExports.add(whole);
      } else if (result.why !== undefined) {
        this.#note(FlanRuntimeError.withSpan(
          FlanRuntimeError.exportNoModule(whole, result.why),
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
   * @param {KeptImport} kept The import.
   * @param {string} name The module's whole name.
   * @returns {boolean} Whether it is not. If it is, that is reported.
   */
  #checkNoCycle(underWay, places, kept, name) {
    const at = places.get(name);

    if (at !== undefined) {
      const names  = [...underWay.slice(at).map((l) => l.name), name];
      const quoted = names.map((n) =>
        `\`${ModuleLoader.pathOf(/** @type {string} */ (n))}\``);

      this.#note(ModuleLoader.#cannotImport(kept,
        `that makes a cycle of imports, in which ${quoted[0]} imports ${
          quoted.slice(1).join(', which imports ')}.`, name));
    }

    return (at === undefined);
  }

  /**
   * Finds the module of a name, by way of each part of it before the last. In a
   * directory from which the name begins, or which only holds others and is
   * reached from there, everything can be named. Past those, only what each
   * module on the way exports can be, unless this is to add a module.
   *
   * @param {string} name The module's whole name.
   * @param {?string} base The name of the directory which it begins from, `''`
   *   for the project's own, or `null` for a public name, which begins from
   *   what the project exports.
   * @param {'import'|'hint'|'look'|'add'} [findFor] What this is for: to import
   *   from the module or to export it (the default); only for a better message,
   *   in which case no module is read for it; only to look, in which case one
   *   which would have to be read is needed, whether or not it was given; or to
   *   add the module, in which case everything can be named.
   * @yields {ModuleNeed} What it needs.
   * @returns {Steps<?NameFound>} The steps, which give what there is, or `null`
   *   if that can't be told: because of a problem which is reported, or because
   *   a module on the way would have to be read just for a message.
   */
  *#findElseNull(name, base, findFor = 'import') {
    const parts = name.split('.');

    if ((base === null) && !this.#read.has('')
        && !this.#publicNames.has(parts[0])) {
      return { why: 'there is no program yet, to export it.' };
    }

    let   at        = base ?? '';
    let   canSeeAll = (base !== null);

    for (const part of parts.slice((at === '') ? 0 : at.split('.').length)) {
      const outer = at;

      at = ModuleLoader.#joined(outer, part);

      const isLast  = (at === name);
      const subject = isLast ? 'that' : `\`${ModuleLoader.pathOf(at)}\``;

      if (at === Project.FILE_MODULE_NAME) {
        return { why: `${subject} is the project file, and not a module.` };
      } else if (this.#isModule(outer)
          && (part === outer.slice(outer.lastIndexOf('.') + 1))) {
        // The file of a directory's own name is the module of the directory.
        return {
          why: `${subject} would be a second name for the module `
            + `\`${ModuleLoader.pathOf(outer)}\`.`
        };
      }

      if (this.#unknown.has(at)) {
        return null;
      }

      if (!this.#found.has(at)) {
        yield { name: at, what: 'kind' };
      }

      const found  = /** @type {NameKind} */ (this.#found.get(at));
      const atHere = at;

      if (found.why !== undefined) {
        return found.isUnknown
          ? { why: found.why, onReport: () => this.#unknown.add(atHere) }
          : { why: found.why };
      }

      const isModule = this.#isModule(at);

      if (!isModule && isLast) {
        return {
          why:             found.whyNot ?? 'that is a directory, and not a module.',
          onReport:        () => this.#fileless.add(atHere),
          isDirectoryOnly: true
        };
      } else if (!(canSeeAll || this.#publicNames.has(at))) {
        const owner = (outer === '')
          ? null
          : `\`${ModuleLoader.pathOf(outer)}\``;

        if (!isModule) {
          return {
            why: `${subject} is not a module, so what is in it is private to `
              + `${owner ?? 'the project'}`,
            isPrivate: true
          };
        }

        let exports = this.#settledExports.get(outer) ?? null;

        if (exports === null) {
          if ((findFor === 'look') && !this.#read.has(outer)) {
            yield { name: outer, what: 'module' };
          }

          const module = ((findFor === 'hint') || (findFor === 'look'))
            ? (this.#read.get(outer) ?? null)
            : yield* this.#readElseNull(outer);

          if (module === null) {
            return null;
          } else if ('why' in module) {
            return {
              why: module.why, onReport: () => this.#setRead(outer, null)
            };
          }

          exports = module.moduleExports;
        }

        if (!exports.has(part)) {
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

      canSeeAll &&= !isModule || (findFor === 'add');
    }

    return {};
  }

  /**
   * Says how a module which is private can be imported, if it can be. If that
   * depends on what a module exports which has not been read, this does not
   * say.
   *
   * @param {Loading} importer What would import it.
   * @param {string} name The module's whole name.
   * @yields {ModuleNeed} What it needs.
   * @returns {Steps<string>} The steps, which give the end of a sentence,
   *   without its period, or `''`.
   */
  *#hintOf(importer, name) {
    const base  = this.#baseOf(importer, ModuleLoader.#MODULE_SCHEME);
    const start = (base === '') ? '' : `${base}.`;
    const found = name.startsWith(start)
      ? yield* this.#findElseNull(name, base, 'hint')
      : null;

    return ((found !== null) && (found.why === undefined))
      ? `; from here, use \`${ModuleLoader.#MODULE_SCHEME}:${
        name.slice(start.length)}\``
      : '';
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

      at = ModuleLoader.#outerOf(at);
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
    const { path } = /** @type {Exclude<NameKind, { why: string }>} */ (
      this.#found.get(name));

    return (path === null)
      ? 'is a file, with no modules in it.'
      : `is the file \`${MessageText.visibleOf(path)}\`, with no modules in it.`;
  }

  /**
   * Tells whether a name which was asked for is that of a directory.
   *
   * @param {string} name The name.
   * @returns {boolean} Whether it is.
   */
  #isDirectory(name) {
    const found = this.#found.get(name);

    return (found?.why === undefined) && (found?.isDirectory ?? false);
  }

  /**
   * Tells whether there is a module of a name which was asked for.
   *
   * @param {string} name The name.
   * @returns {boolean} Whether there is.
   */
  #isModule(name) {
    const found = this.#found.get(name);

    return (found?.why === undefined) && (found?.isModule ?? false);
  }

  /**
   * Reads a module, and begins the loading of it.
   *
   * @param {string} name The module's whole name.
   * @param {(why: string) => FlanError} errorOf Function which makes the error
   *   for why there is no module to be had.
   * @yields {ModuleNeed} What it needs.
   * @returns {Steps<?Loading>} The steps, which give the module, or `null` if
   *   it cannot be read or parsed, which is then reported.
   */
  *#openElseNull(name, errorOf) {
    if (this.#read.get(name)?.program === null) {
      // It was only on the way to another, in an earlier addition.
      this.#read.delete(name);
    }

    const module = yield* this.#readElseNull(name);

    if (module === null) {
      return null;
    } else if ('why' in module) {
      this.#note(errorOf(module.why));
      this.#setRead(name, null);
      return null;
    }

    const { program } = module;

    // Nothing from here on needs the AST.
    this.#setRead(name, Object.freeze({ ...module, program: null }));

    // The file of a directory module is in the directory.
    return this.#loadingOf(name,
      this.#isDirectory(name) ? name : ModuleLoader.#outerOf(name),
      /** @type {Program} */ (program));
  }

  /**
   * Begins the loading of a program or a module which is read, taking from its
   * AST all that is needed of it. A problem found here is kept, to be reported
   * once each module which it imports from is loaded.
   *
   * @param {?string} name A module's whole name, or `null` for the program.
   * @param {string} directory The name of the directory which it is in, `''`
   *   for the project's own.
   * @param {Program} program It.
   * @param {Program} [toRun] What to run (see {@link #addProgram}).
   * @param {IotaPlan} [iotaPlan] Which `iota`s its objects get.
   * @returns {Loading} Its loading.
   */
  #loadingOf(name, directory, program, toRun = program,
      iotaPlan = IotaPlan.PROGRAM) {
    const isModule = ModuleLoader.#isFromModule;
    const { prepared, problems, guards, failure } =
      this.#preparedOf(name, program, toRun, iotaPlan);

    return {
      name,
      directory,
      imports: Object.freeze(program.imports.map((node) => Object.freeze({
        node,
        span:     ModuleLoader.#spanIn(program, node),
        isModule: isModule(node),
        useSpans: (isModule(node) && (node.namespace !== null))
          ? ModuleLoader.#useSpansOf(program, node)
          : null,
        problems: problems.get(node) ?? []
      }))),
      at:       0,
      prepared,
      guards,
      failure,
      unusable: new Set()
    };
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
   * Prepares a program or a module to evaluate, by the name which its locations
   * then have.
   *
   * @param {?string} name A module's whole name, or `null` for the program.
   * @param {Program} program It, whose locations have the path of its file.
   * @param {Program} toRun What to run (see {@link #addProgram}).
   * @param {IotaPlan} iotaPlan Which `iota`s its objects get.
   * @returns {{ prepared: ?PreparedExpression,
   *   problems: ReadonlyMap<Import, Array<FlanRuntimeError>>,
   *   guards: Array<FlanRuntimeError>, failure: ?Error }} It, prepared; or
   *   `null` if something is wrong which keeps it from that: with those
   *   imports, by each, or with its guards; or if it failed in some other way,
   *   what was thrown.
   */
  #preparedOf(name, program, toRun, iotaPlan) {
    const importsOf = (/** @type {Program} */ { imports: all }) =>
      all.filter((node) => !ModuleLoader.#isFromModule(node));
    const only      = (/** @type {Program} */ from,
        /** @type {Array<Import>} */ kept) => ((name !== null)
      ? ModulePrograms.withExportsRecord(from, kept)
      : Program.of(kept, from.body, from.span, from.doc));
    const imports   = importsOf(program);
    /** @type {Map<Import, Array<FlanRuntimeError>>} */
    const problems = new Map();

    try {
      const whole    = only(toRun, importsOf(toRun));
      const prepared = this.#vat.prepareProgram(this.#hasModules
        ? FlanAst.withPath(
          whole, ModuleLoader.pathOf(name ?? Project.FILE_MODULE_NAME))
        : whole, iotaPlan);

      return { prepared, problems, guards: [], failure: null };
    } catch (e) {
      const failure = {
        prepared: null, problems, guards: [], failure: /** @type {Error} */ (e)
      };

      if (!(e instanceof FlanRuntimeError)) {
        return failure;
      }

      // What is wrong is found again, to have all of it, and with the path of
      // the file.
      for (const node of imports) {
        const found = this.#problemsOf((translator) => {
          translator.importBindingsOf(
            Program.of([node], program.body, program.span, program.doc));
        });

        if (found.length !== 0) {
          problems.set(node, found);
        }
      }

      // Where something which is imported is not there, the names of all the
      // imports are left free.
      const areThere = (problems.size === 0);
      const guards   = this.#problemsOf((translator) => {
        translator.translateProgram(only(program, areThere ? imports : []));
      });

      if (areThere && (guards.length === 0)) {
        return failure;
      }

      return {
        prepared: null,
        problems,
        guards:   ModuleLoader.#reportedOf(program, guards),
        failure:  null
      };
    }
  }

  /**
   * Gets the problems which translating something reports.
   *
   * @param {(translator: Translator) => void} translate Function which does it.
   * @returns {Array<FlanRuntimeError>} The problems.
   */
  #problemsOf(translate) {
    /** @type {Array<FlanRuntimeError>} */
    const result = [];

    translate(new Translator(this.#vat.importSources, null, IotaPlan.PROGRAM,
      (problem) => { result.push(problem); }));

    return result;
  }

  /**
   * Gets a module which has been found, if it has not been read, and checks
   * what can be checked of it by itself: that it names nothing from
   * outside itself, and that there is each module which it exports.
   *
   * @param {string} name The module's whole name, or `''` for the program.
   * @yields {ModuleNeed} What it needs.
   * @returns {Steps<?(ReadModule|{ why: string })>} The steps, which give the
   *   module; or why its file cannot be read; or `null` for a module which
   *   cannot be read or parsed, if that is reported.
   */
  *#readElseNull(name) {
    const already = this.#read.get(name);

    if (already !== undefined) {
      return already;
    }

    const given = this.#given.get(name);

    if (given === undefined) {
      yield { name, what: 'module' };
    }

    const got = (given === undefined)
      ? /** @type {ModuleAnswer} */ (this.#answer)
      : { program: given };

    this.#answer = null;
    this.#given.delete(name);

    if (typeof got.why === 'string') {
      return { why: got.why };
    } else if (got.why !== undefined) {
      this.#note(got.why);
      this.#setRead(name, null);
      return null;
    }

    const { program } = got;
    const spanOf = FlanAst.nearestSpanGetterOf(program);

    for (const unbound of UnboundNames.allOf(program, () => false)) {
      const reference = VarRef.variableTextOf(unbound.id);

      this.#note(FlanRuntimeError.withSpan(
        ((typeof unbound.id !== 'string')
            || (this.#grant.getElseNull(unbound.id) === null))
          ? FlanRuntimeError.unboundVariable(reference)
          : FlanRuntimeError.notGrantedToModule(reference),
        spanOf(unbound)));
    }

    yield* this.#checkModuleExports(name, program);

    const result = ModuleLoader.#readModuleOf(program);

    this.#setRead(name, result);
    return result;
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
    if (scheme === ModuleLoader.#PROJECT_SCHEME) {
      return null;
    }

    let { directory } = importer;

    if (scheme === ModuleLoader.#MODULE_SCHEME) {
      // The innermost directory which is a module, or else the project.
      while ((directory !== '')
          && !this.#isModule(directory)) {
        directory = ModuleLoader.#outerOf(directory);
      }
    }

    return directory;
  }

  /**
   * Gets the whole name of the module which an import is from.
   *
   * @param {Loading} importer What has the import.
   * @param {KeptImport} kept The import.
   * @returns {?string} The name, without the scheme, or `null` if the program
   *   is not a project file, which is then reported.
   */
  #wholeNameElseNull(importer, kept) {
    const [scheme, path] = kept.node.source.split(':');

    if (!this.#hasModules) {
      this.#note(ModuleLoader.#cannotImport(kept,
        `${Project.WHICH_PROGRAMS} has modules.`));
      return null;
    }

    return ModuleLoader.#joined(this.#baseOf(importer, scheme) ?? '', path);
  }

  //
  // Static members
  //

  /**
   * @type {LoadedModule} What is kept of a module once it is evaluated: only
   * that it is loaded.
   */
  static #EVALUATED = Object.freeze({
    prepared: null, uses: Object.freeze([]), bindings: Object.freeze([])
  });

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
    return `${ModuleLoader.#PROJECT_SCHEME}:${name}`;
  }

  /**
   * Makes the error of an import from a module which cannot be loaded.
   *
   * @param {KeptImport} kept The import.
   * @param {string} why Why it cannot, the end of the message, with its period.
   * @param {?string} [name] The module's whole name, or `null` (the default) if
   *   that is not settled.
   * @returns {FlanRuntimeError} The error, located at the import.
   */
  static #cannotImport({ node: { source }, span }, why, name = null) {
    return /** @type {FlanRuntimeError} */ (FlanRuntimeError.withSpan(
      FlanRuntimeError.importNoModule(source, name, why), span));
  }

  /**
   * Indicates whether an import is from a module of the program's own.
   *
   * @param {Import} node The import.
   * @returns {boolean} Whether it is.
   */
  static #isFromModule({ source }) {
    return Import.isModuleScheme(source.split(':')[0]);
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
   * Makes what is kept of a module which is read, or of the program.
   *
   * @param {Program} program It.
   * @returns {ReadModule} What is kept.
   */
  static #readModuleOf(program) {
    return Object.freeze({
      exports:       new Set(program.exports),
      moduleExports: new Set(program.moduleExports.map(({ name }) => name)),
      program
    });
  }

  /**
   * Gets those of the problems with the guards of a program or a module which
   * are to be reported. A guard in a class which breaks a rule may be meant for
   * one of its members, so what is wrong with that is not.
   *
   * @param {Program} program The program or module.
   * @param {Array<FlanRuntimeError>} problems The problems.
   * @returns {Array<FlanRuntimeError>} Those which are to be reported.
   */
  static #reportedOf(program, problems) {
    if (problems.length === 0) {
      return problems;
    }

    const broken = ClassChecks.allOf(program).map(({ ofClass }) =>
      /** @type {*} */ (ofClass?.span ?? null));

    return problems.filter((problem) => {
      const start = problem.span?.start ?? null;

      return (start === null) || !broken.some((span) => (span !== null)
        && (start >= span.start) && (start < (span.start + span.length)));
    });
  }

  /**
   * Gets the span which locates an import, or the program which has it.
   *
   * @param {Program} program The program.
   * @param {Import} node The import.
   * @returns {?FlanSpan} The span, with its path filled in, or `null` for none.
   */
  static #spanIn({ span: around }, { span }) {
    if (span === null) {
      return around;
    }

    return ((span.path !== undefined) || (around?.path === undefined))
      ? span
      : Object.freeze({ ...span, path: around.path });
  }

  /**
   * Finds where each name which a namespace import binds is first used. An
   * error of the import is located there, and by then, the AST may be gone.
   *
   * @param {Program} program The program which has it.
   * @param {Import} node The import.
   * @returns {ReadonlyMap<string, ?FlanSpan>} The span of each use, by name.
   */
  static #useSpansOf(program, node) {
    const spanOf = Translator.useSpanGetterOf(program);

    return new Map(node.bindings.map(({ id: name }) => [name, spanOf(name)]));
  }

  static {
    Object.freeze(this);
  }
}
