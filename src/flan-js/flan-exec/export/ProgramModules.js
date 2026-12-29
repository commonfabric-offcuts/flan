import { Fval1Parser } from '@this/codec-fval1';
import { FabricRecord } from '@this/data-model';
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
/** @typedef {import('@this/flan-ast').Program['span']} FlanSpan */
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
 * @typedef {{ name: string, what: 'kind'|'module' }} ModuleNeed
 * What the loading of a program needs next: of a module or a directory, by its
 * whole name, either the `kind` of thing which it is, or the text of the
 * module.
 */
/**
 * @typedef {{ text: string, form: ModuleForm, why?: undefined }
 *   |{ why: string|FlanError }} ModuleAnswer
 * The answer to a need for a module's text: that, or why there is none, which
 * is the end of a sentence, or an error in the text.
 */
/**
 * @typedef {{ isDirectory: boolean, path: ?string, whyNot: ?string,
 *   why?: undefined }|{ why: string, isUnknown: boolean }} NameKind
 * What there is of a name: as for a {@link ModuleFound}, with why there is no
 * module, if there is none; or why there is nothing which can be used.
 */
/**
 * @template T
 * @typedef {Generator<ModuleNeed, T, ?ModuleAnswer>} Steps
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
 *   bindings: ReadonlyArray<ModuleBinding> }} LoadedModule
 * A module which is loaded: what gives the record of what it exports, with the
 * values, or `null` if there is a problem which keeps the module from being
 * prepared; and the bindings of its imports from other modules.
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
 * @typedef {{ why?: undefined }|{ why: string,
 *   isPrivate?: boolean, onReport?: () => void }} NameFound
 * Why a name does not lead to a module, if it does not, as the end of a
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
 * Everything is found, parsed, and checked before anything is evaluated. An
 * instance does not look for anything itself. It stops where it needs something
 * ({@link #need}), and goes on once it is given that, by {@link #addName},
 * {@link #addModule}, or {@link #fail}, or for all of it, by {@link #loadFrom}.
 * The order is that of the text, depth first: the modules which a program or a
 * module imports from are loaded whole, and then the names which it imports are
 * checked, and the rest of it. The first problem is thrown, or if the host asks
 * for them, each one is given to the host. A module which is only on the way to
 * one which is imported by its public name is read, for which modules it
 * exports, and is not loaded. Then {@link #evaluateElseNull} evaluates each
 * module once, each one after those which it imports from, and then the
 * program.
 *
 * The AST of a module is let go of as its loading begins, before the modules
 * which it imports from are read. What is found wrong then, which is not to be
 * reported before they are loaded, is kept until it is.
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

  /** @type {boolean} Whether the program is a project file. */
  #isProject;

  /** @type {Program} The program. */
  #program;

  /**
   * @type {Map<string, LoadedModule>} The modules loaded, by whole name, in the
   * order in which they are evaluated.
   */
  #modules = new Map();

  /** @type {Map<string, NameKind>} What each name asked for so far is. */
  #found = new Map();

  /**
   * @type {Map<string, ?ReadModule>} The modules read so far, by whole name,
   * whether or not they are loaded, and the program, by `''`. It is `null` for
   * a module which cannot be read or parsed, once that is reported.
   */
  #read = new Map();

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

  /** @type {Steps<LoadedModule>} The loading. */
  #steps;

  /**
   * @type {?ModuleNeed} What the loading needs next, or `null` once it is done
   * or has failed.
   */
  #need = null;

  /**
   * @type {?LoadedModule} The program itself, ready to evaluate, or `null`
   * until all is loaded.
   */
  #main = null;

  /**
   * Constructs an instance, and begins the loading, up to the first thing which
   * it needs.
   *
   * @param {Vat} vat The vat to run the program in.
   * @param {Program} program The program, each of whose free names is one which
   *   the vat's grant has.
   * @param {boolean} isProject Whether the program is a project file. If not,
   *   an import from a module is an error, and nothing is ever needed.
   * @param {Map<string, string>} [texts] Where to put the text of each module,
   *   for the host to locate an error in. For an error of the loading, that is
   *   by the path of the module's file. Once all is loaded, it is by the whole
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
  constructor(vat, program, isProject, texts = new Map(), onProblem = null) {
    if (!(vat instanceof Vat)) {
      throw FlanArgError.mustBe('vat', 'Vat');
    } else if (!(program instanceof Program)) {
      throw FlanArgError.mustBe('program', 'Program');
    } else if (typeof isProject !== 'boolean') {
      throw FlanArgError.mustBe('isProject', 'boolean');
    }

    this.#vat       = vat;
    this.#program   = program;
    this.#isProject = isProject;
    this.#texts     = texts;
    this.#onProblem = onProblem;
    this.#steps     = this.#load();
    Object.freeze(this);
    this.#goOn(null);
  }

  //
  // Instance members
  //

  /**
   * @returns {?ModuleNeed} What the loading needs next, or `null` if it needs
   * nothing more.
   */
  get need() {
    return this.#need;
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
    this.#goOn({ text, form });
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
    this.#found.set(name, { isDirectory, path, whyNot });
    this.#goOn(null);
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
    const what = this.#need?.what ?? 'kind';

    this.#checkNeed(name, what);

    if (what === 'kind') {
      this.#found.set(name, { why: /** @type {string} */ (why), isUnknown });
    }

    this.#goOn({ why });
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

    for (let need = this.#need; need !== null; need = this.#need) {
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

    const main = /** @type {LoadedModule} */ (this.#main);

    return /** @type {PreparedExpression} */ (main.prepared).evaluateElseNull(
      bound(main, this.#vat.environmentFor(this.#program)));
  }

  /**
   * Checks that something which is given is what is needed.
   *
   * @param {string} name The whole name which it is of.
   * @param {ModuleNeed['what']} what What it is.
   */
  #checkNeed(name, what) {
    if ((this.#need?.name !== name) || (this.#need.what !== what)) {
      throw FlanArgError.mustBe('name', `that of a ${what} which is needed`);
    }
  }

  /**
   * Goes on with the loading, up to the next thing which it needs.
   *
   * @param {?ModuleAnswer} answer The module's text, or why there is none, if
   *   that is what was needed.
   */
  #goOn(answer) {
    // It has failed, if this throws.
    this.#need = null;

    const { done, value } = this.#steps.next(answer);

    if (done) {
      this.#main = value;
      this.#nameTexts();
      // What is left was only on the way to another module.
      this.#read.clear();
    } else {
      this.#need = value;
    }
  }

  /**
   * Loads the program, and every module.
   *
   * @yields {ModuleNeed} What it needs.
   * @returns {Steps<LoadedModule>} The steps, which give the program.
   */
  *#load() {
    if (this.#isProject) {
      this.#read.set('', ProgramModules.#readModuleOf(this.#program));
      yield* this.#checkModuleExports('', this.#program);
    }

    /** @type {Array<Loading>} */
    const underWay = [this.#loadingOf(null, '', this.#program)];

    /** @type {Map<string, number>} Where each module is in `underWay`. */
    const places = new Map();

    // This is not recursion, so that a long chain of modules needs no more of
    // the engine's stack than a short one.
    for (;;) {
      const loading = /** @type {Loading} */ (underWay.at(-1));
      const kept    = loading.imports[loading.at];

      if (kept === undefined) {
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

      if (!kept.isModule) {
        continue;
      }

      const name = this.#wholeNameElseNull(loading, kept);

      if ((name === null)
          || !(yield* this.#checkImport(loading, kept, name, places))) {
        loading.unusable.add(kept);
      } else if (!this.#modules.has(name)
          && this.#checkNoCycle(underWay, places, kept, name)) {
        const opened = yield* this.#openElseNull(kept, name);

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

      for (const { key, name } of node.bindings) {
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

    if (this.#isBadExport(name) || ((scheme === ProgramModules.#MODULE_SCHEME)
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

    this.#note(ProgramModules.#cannotImport(kept,
      result.isPrivate ? `${result.why}${hint}.` : result.why,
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
   * @yields {ModuleNeed} What it needs.
   * @returns {Steps<void>} The steps.
   * @throws {FlanRuntimeError} Thrown if there is no such module, or if the
   *   exporting one is a single file, and nothing is to be called with that.
   */
  *#checkModuleExports(name, program) {
    const isFile = (name !== '') && !this.#isDirectory(name);

    for (const node of program.moduleExports) {
      const whole = ProgramModules.#joined(name, node.name);
      /** @type {?NameFound} */
      const result = isFile
        ? { why: `\`${ProgramModules.pathOf(name)}\` ${this.#isFile(name)}` }
        : yield* this.#findElseNull(whole, name);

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
   * @param {KeptImport} kept The import.
   * @param {string} name The module's whole name.
   * @returns {boolean} Whether it is not. If it is, that is reported.
   */
  #checkNoCycle(underWay, places, kept, name) {
    const at = places.get(name);

    if (at !== undefined) {
      const names  = [...underWay.slice(at).map((l) => l.name), name];
      const quoted = names.map((n) =>
        `\`${ProgramModules.pathOf(/** @type {string} */ (n))}\``);

      this.#note(ProgramModules.#cannotImport(kept,
        `that makes a cycle of imports, in which ${quoted[0]} imports ${
          quoted.slice(1).join(', which imports ')}.`,
        ProgramModules.pathOf(name)));
    }

    return (at === undefined);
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
   * @param {boolean} [isForHint] Whether this is only for a better message, in
   *   which case no module is read for it; `false` by default.
   * @yields {ModuleNeed} What it needs.
   * @returns {Steps<?NameFound>} The steps, which give what there is, or `null`
   *   if that can't be told: because of a problem which is reported, or because
   *   a module on the way would have to be read just for a message.
   */
  *#findElseNull(name, base, isForHint = false) {
    const parts     = name.split('.');
    let   at        = base ?? '';
    let   canSeeAll = (base !== null);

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
          why:      /** @type {string} */ (found.whyNot),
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

        const module = isForHint
          ? (this.#read.get(outer) ?? null)
          : yield* this.#readElseNull(outer);

        if (module === null) {
          return null;
        } else if ('why' in module) {
          return {
            why: module.why, onReport: () => this.#read.set(outer, null)
          };
        } else if (!module.moduleExports.has(part)) {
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
    const base  = this.#baseOf(importer, ProgramModules.#MODULE_SCHEME);
    const start = (base === '') ? '' : `${base}.`;
    const found = name.startsWith(start)
      ? yield* this.#findElseNull(name, base, true)
      : null;

    return ((found !== null) && (found.why === undefined))
      ? `; from here, use \`${ProgramModules.#MODULE_SCHEME}:${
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
    const path = /** @type {string} */ (this.#pathElseNull(name));

    return `is the file \`${
      MessageText.visibleOf(path)}\`, with no modules in it.`;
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
    return this.#pathElseNull(name) !== null;
  }

  /**
   * Gets the path of the file of the module of a name which was asked for.
   *
   * @param {string} name The name.
   * @returns {?string} The path, or `null` if there is no module.
   */
  #pathElseNull(name) {
    const found = this.#found.get(name);

    return (found?.why === undefined) ? (found?.path ?? null) : null;
  }

  /**
   * Reads a module, and begins the loading of it.
   *
   * @param {KeptImport} kept What imports from it.
   * @param {string} name The module's whole name.
   * @yields {ModuleNeed} What it needs.
   * @returns {Steps<?Loading>} The steps, which give the module, or `null` if
   *   it cannot be read or parsed, which is then reported.
   */
  *#openElseNull(kept, name) {
    const module = yield* this.#readElseNull(name);

    if (module === null) {
      return null;
    } else if ('why' in module) {
      this.#note(ProgramModules.#cannotImport(
        kept, module.why, ProgramModules.pathOf(name)));
      this.#read.set(name, null);
      return null;
    }

    const { program } = module;

    // Nothing from here on needs the AST.
    this.#read.set(name, Object.freeze({ ...module, program: null }));

    // The file of a directory module is in the directory.
    return this.#loadingOf(name,
      this.#isDirectory(name) ? name : ProgramModules.#outerOf(name),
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
   * @returns {Loading} Its loading.
   */
  #loadingOf(name, directory, program) {
    const isModule = (/** @type {Import} */ { source }) =>
      Import.isModuleScheme(source.split(':')[0]);
    const { prepared, problems, guards, failure } = this.#preparedOf(
      name, program, program.imports.filter((node) => !isModule(node)));

    return {
      name,
      directory,
      imports: Object.freeze(program.imports.map((node) => Object.freeze({
        node,
        span:     ProgramModules.#spanIn(program, node),
        isModule: isModule(node),
        useSpans: (isModule(node) && (node.namespace !== null))
          ? ProgramModules.#useSpansOf(program, node)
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
   * Puts the text of each module which is loaded under its whole name, and
   * leaves none under the path of a file. What runs may have a text of its own
   * whose path is the same as that, and which is not to be taken for the file.
   */
  #nameTexts() {
    for (const name of this.#found.keys()) {
      const path = this.#pathElseNull(name);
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
   * @param {Program} program It, whose locations have the path of its file.
   * @param {Array<Import>} imports Its imports other than those from modules.
   * @returns {{ prepared: ?PreparedExpression,
   *   problems: ReadonlyMap<Import, Array<FlanRuntimeError>>,
   *   guards: Array<FlanRuntimeError>, failure: ?Error }} It, prepared; or
   *   `null` if something is wrong which keeps it from that: with those
   *   imports, by each, or with its guards; or if it failed in some other way,
   *   what was thrown.
   */
  #preparedOf(name, program, imports) {
    const toRun = (/** @type {Array<Import>} */ kept) => ((name !== null)
      ? ModulePrograms.withExportsRecord(program, kept)
      : Program.of(kept, program.body, program.span, program.doc));
    /** @type {Map<Import, Array<FlanRuntimeError>>} */
    const problems = new Map();

    try {
      const prepared = this.#vat.prepareProgram(this.#isProject
        ? FlanAst.withPath(toRun(imports),
          ProgramModules.pathOf(name ?? Project.FILE_MODULE_NAME))
        : toRun(imports));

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
        translator.translateProgram(toRun(areThere ? imports : []));
      });

      if (areThere && (guards.length === 0)) {
        return failure;
      }

      return {
        prepared: null,
        problems,
        guards:   ProgramModules.#reportedOf(program, guards),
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
   * Reads and parses a module which has been found, if it has not been, and
   * checks what can be checked of it by itself: that it names nothing from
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

    const got = /** @type {ModuleAnswer} */ (yield { name, what: 'module' });

    if (typeof got.why === 'string') {
      return { why: got.why };
    }

    const path = /** @type {string} */ (this.#pathElseNull(name));
    let   program;

    try {
      if (got.why !== undefined) {
        throw got.why;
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
      this.#read.set(name, null);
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

    yield* this.#checkModuleExports(name, program);

    const result = ProgramModules.#readModuleOf(program);

    this.#read.set(name, result);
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
   * @param {KeptImport} kept The import.
   * @returns {?string} The name, without the scheme, or `null` if the program
   *   is not a project file, which is then reported.
   */
  #wholeNameElseNull(importer, kept) {
    const [scheme, path] = kept.node.source.split(':');

    if (!this.#isProject) {
      this.#note(ProgramModules.#cannotImport(kept,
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
   * Reads a module's text.
   *
   * @param {ModuleFound['read']} read What reads it.
   * @returns {ModuleAnswer} What there is.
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
   * Makes the error of an import from a module which cannot be loaded.
   *
   * @param {KeptImport} kept The import.
   * @param {string} why Why it cannot, the end of the message, with its period.
   * @param {?string} [path] The module's whole name, with the scheme, or `null`
   *   (the default) if that is not settled.
   * @returns {FlanRuntimeError} The error, located at the import.
   */
  static #cannotImport({ node: { source }, span }, why, path = null) {
    return /** @type {FlanRuntimeError} */ (FlanRuntimeError.withSpan(
      FlanRuntimeError.importNotLoaded(source, path ?? source, why), span));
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

    return new Map(node.bindings.map(({ name }) => [name, spanOf(name)]));
  }

  static {
    Object.freeze(this);
  }
}
