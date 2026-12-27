import { FabricRecord, FabricSymbol, IotaFactory } from '@this/data-model';
import {
  FlanArgError, FlanInternalError, FlanRuntimeError
} from '@this/error';
import {
  Call, FreeVariables, Import, Intrinsics, Literal, Program, TopLevelBlocks,
  VarRef
} from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';
import { CoreSources } from '@this/std-builtins';
import { FabricIntrinsics } from '@this/std-core';

import { CORE_FLAN_SOURCES } from '#generated/core-sources';
import { SYS_FLAN_SOURCES } from '#generated/sys-sources';
import { Environment } from '#p/Environment';
import { FlanRuntime } from '#p/FlanRuntime';
import { IotaPlan } from '#p/IotaPlan';
import { ImportSources } from '#x/ImportSources';

/** @typedef {import('#x/ImportSources').ModuleSet} ModuleSet */
/** @typedef {import('#x/ImportSources').SourceRecord} SourceRecord */
/**
 * @typedef {import('#x/PreparedExpression').PreparedExpression}
 *   PreparedExpression
 */
/**
 * @typedef {{ readonly [scheme: string]: { readonly [name: string]: string } }}
 *   ModuleTexts
 * The modules' texts, by scheme, and by name.
 */
/**
 * @typedef {{ texts: ModuleTexts, prepared: Map<string, PreparedModule> }}
 *   ModuleLibrary
 * The modules a set of vats loads from: their texts, and those prepared so
 * far, by source (`<scheme>:<name>`).
 */
/**
 * @typedef {{ name: string, scheme: string, path: string, key: ?string }}
 *   ModuleImport
 * A binding of a module's import of what another module makes: the name it
 * binds, and the source (`<scheme>:<path>`) and the key it binds it from, or
 * `null` for the source's record itself (an import of the source's name from
 * the naked `core:`).
 */
/**
 * @typedef {{
 *   prepared: PreparedExpression,
 *   exports: ReadonlyArray<string>,
 *   imports: ReadonlyArray<ModuleImport>
 * }} PreparedModule
 * A module, prepared: what evaluates it, which gives the record of its
 * exports; the names it exports; and the bindings of its imports of what
 * other modules make, which its evaluation is given.
 */

/**
 * The sources written in Flan, as one vat has them: the system Flan modules
 * (whose text the build embeds in this package), each of which gives the
 * source <code><i>scheme</i>:<i>name</i></code> the members it exports: the
 * `const`s, functions, and classes its text writes with `export`, by name.
 * There are two schemes, of which {@link #setOf} gives each a vat's set:
 *
 * * `core:`, the modules of `src/flan-system/core/`, which every vat has:
 *   public APIs. A source may be a module alone (`core:options`), or both a
 *   module and a built-in record (`@this/std-builtins`' `CoreSources`),
 *   whose members are then the built-in record's and the module's
 *   together; and the naked `core:` holds each such source by name, as it
 *   holds the built-in ones, evaluating a module only when its source is
 *   looked up there (see {@link #nakedRecord}).
 * * `sys:`, the internal modules of `src/flan-system/`: the implementation's
 *   own code, which no user program imports. Only a vat of system Flan
 *   serves them to its programs (see `ImportSources.SYSTEM`); every vat has
 *   them for its modules, which may import them. There is no naked `sys:`.
 *
 * A module's text is parsed, checked, and prepared once per process, the
 * first time any vat asks for it: checked to name nothing but what it
 * imports, and prepared with the built-in `core:` sources alone (and the
 * standard intrinsics). What it imports of another module's exports (or the
 * record of another module's source, from the naked `core:`) is no built-in
 * member: it is left out of what is prepared, to be bound around the
 * module's evaluation, and that module is prepared first, so that a cycle of
 * imports is found then (see {@link #prepare}). A module importing its own
 * source imports only the source's built-in members. What is prepared holds
 * nothing of any vat's: its imports of built-in members have the same values
 * in every vat, and what it makes as it runs (its functions) takes its
 * identity from the environment it runs in. It is evaluated once per vat,
 * the first time the vat asks for it (each module whose exports it imports
 * first, likewise), so that what it makes is the vat's own, though it takes no
 * number of the vat's sequence: what it exports has numbers of its own (see
 * `IotaPlan`), and what else its code makes, as it loads or later, has
 * internal ones, from the environment's maker of `iota`s, since no program can
 * reach it. An `Error` which leaves the module's code is the exception, and is
 * numbered then (see `ErrorValues.carrierOf()`). A module is
 * the implementation's own code, so one which fails to load (or which
 * exports a name its source has built in, or whose imports form a cycle) is
 * a bug: a `FlanInternalError`.
 */
export class FlanModules {
  /**
   * @type {Environment} The environment the modules are evaluated in: one which
   * binds no names, whose maker of `iota`s makes internal ones.
   */
  #environment = Environment.fromBindings(new Map(), new IotaFactory(true));

  /** @type {ModuleLibrary} The modules' texts, and those prepared. */
  #library;

  /**
   * @type {Map<string, FabricRecord>} The records of the sources with a
   * module made so far, by source (`<scheme>:<name>`).
   */
  #records = new Map();

  /**
   * @type {?SourceRecord} The naked `core:`'s record, once made (see
   * {@link #nakedRecord}).
   */
  #naked = null;

  /** @type {{ [scheme: string]: ModuleSet }} The sets, by scheme. */
  #sets;

  /**
   * Constructs an instance.
   *
   * @param {?ModuleTexts} [texts] For testing only: modules' texts, by
   *   scheme and by name, to load beside the embedded ones (in place of one
   *   of the same name), prepared for this instance alone; or `null` (the
   *   default) for the embedded ones alone, prepared once per process.
   */
  constructor(texts = null) {
    this.#library = (texts === null)
      ? FlanModules.#EMBEDDED
      : FlanModules.#libraryWith(texts);
    this.#sets    = Object.freeze(Object.fromEntries(
      Object.keys(FlanModules.#SOURCES).map((scheme) =>
        [scheme, this.#makeSet(scheme)])));
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Gets the set of one scheme's modules, which serves the record of a
   * source which has a module, making it if this is the first time: the
   * module's members, with those of the source's built-in record, if it
   * has one, evaluating the module, the first time. The `core:` set also
   * serves the naked `core:`'s record: the built-in one's members, with each
   * source which has a module, under its name, each made only when it is
   * looked up (see {@link #nakedRecord}).
   *
   * @param {string} scheme The scheme: `core` or `sys`.
   * @returns {ModuleSet} The set.
   */
  setOf(scheme) {
    if (!Object.hasOwn(this.#sets, scheme)) {
      throw FlanArgError.mustBeOneOf('scheme', Object.keys(this.#sets));
    }

    return this.#sets[scheme];
  }

  /**
   * Evaluates a module in this instance's environment, giving it what it
   * imports of other modules' exports, each module made first if it is not
   * yet (see {@link #recordElseNull}).
   *
   * @param {string} scheme The scheme.
   * @param {string} name The module's name.
   * @returns {FabricRecord} The module's record.
   * @throws {FlanInternalError} Thrown if a module fails to load.
   */
  #evaluate(scheme, name) {
    const { prepared, imports } =
      FlanModules.#preparedOf(this.#library, scheme, name, []);
    let environment = this.#environment;

    for (const { name: bound, scheme: from, path, key } of imports) {
      const record = /** @type {FabricRecord} */ (this.#recordElseNull(from,
        path, FlanModules.#builtInOf(from, path)));

      environment = environment.with(bound, (key === null)
        ? record
        : /** @type {*} */ (record.getElseNull(key)));
    }

    return FlanModules.#evaluateIn(scheme, name, prepared, environment);
  }

  /**
   * Tells whether a scheme has a module of a name.
   *
   * @param {string} scheme The scheme.
   * @param {string} name The name.
   * @returns {boolean} `true` iff it does.
   */
  #has(scheme, name) {
    return FlanModules.#hasIn(this.#library, scheme, name);
  }

  /**
   * Makes the set of one scheme's modules (see {@link #setOf}).
   *
   * @param {string} scheme The scheme.
   * @returns {ModuleSet} The set.
   */
  #makeSet(scheme) {
    /**
     * Gets a source's record (see {@link #recordElseNull}).
     *
     * @param {string} path The source's path.
     * @param {?FabricRecord} builtIn Its built-in record, if any.
     * @returns {?SourceRecord} The record, or `null` if it has no module.
     */
    const recordElseNull = (path, builtIn) =>
      this.#recordElseNull(scheme, path, builtIn);

    return Object.freeze({ recordElseNull });
  }

  /**
   * Makes the naked `core:`'s record: one whose member of a name is the
   * record {@link #recordElseNull} gives the source of that name, if the
   * source has a module, and the built-in record's member of that name
   * otherwise. A module is evaluated only when its source's name is looked
   * up, so that an import from the naked `core:` evaluates only the modules
   * of the names it imports.
   *
   * @param {FabricRecord} builtIn The built-in naked record.
   * @returns {SourceRecord} The record.
   */
  #nakedRecord(builtIn) {
    const scheme = CoreSources.SCHEME;

    // A source with a module, which is not the naked one, has a `record`.
    return Object.freeze({
      getElseNull: (/** @type {string} */ key) =>
        this.#has(scheme, key)
          ? /** @type {FabricRecord} */ (this.#recordElseNull(scheme, key,
            FlanModules.#builtInOf(scheme, key)))
          : builtIn.getElseNull(key)
    });
  }

  /**
   * Gets the record of a source which has a module, or of the naked
   * `core:` (see {@link #setOf}).
   *
   * @param {string} scheme The scheme.
   * @param {string} path The source's path, or `''` for the naked scheme.
   * @param {?FabricRecord} builtIn The source's built-in record, or `null`
   *   if it has none.
   * @returns {?SourceRecord} The record, or `null` if the source has no module
   *   (and so has only the built-in record, if any), and is not the naked
   *   `core:`.
   * @throws {FlanInternalError} Thrown if a module fails to load.
   */
  #recordElseNull(scheme, path, builtIn) {
    if ((path === '') && (builtIn !== null)
        && (scheme === CoreSources.SCHEME)) {
      return this.#naked ??= this.#nakedRecord(builtIn);
    } else if (!this.#has(scheme, path)) {
      return null;
    }

    const source = FlanModules.pathOf(scheme, path);
    let   result = this.#records.get(source);

    if (result === undefined) {
      result = FlanModules.#merged(scheme, path, builtIn,
        this.#evaluate(scheme, path));
      this.#records.set(source, result);
    }

    return result;
  }

  //
  // Static members
  //

  /** @type {ModuleTexts} The embedded modules' texts. */
  static #SOURCES = Object.freeze({
    core: CORE_FLAN_SOURCES,
    sys:  SYS_FLAN_SOURCES
  });

  /**
   * @type {string} The intrinsics object's method which makes a record of
   * keys and values.
   */
  static #RECORD_METHOD = 'record';

  /**
   * @type {ModuleLibrary} The embedded modules, and those prepared so far,
   * once per process.
   */
  static #EMBEDDED = Object.freeze({
    texts:    FlanModules.#SOURCES,
    prepared: new Map()
  });

  /**
   * Gets the names of a scheme's modules.
   *
   * @param {string} scheme The scheme: `core` or `sys`.
   * @returns {ReadonlyArray<string>} The names, in order.
   */
  static namesOf(scheme) {
    return Object.freeze(Object.keys(FlanModules.#SOURCES[scheme]).sort());
  }

  /**
   * Gets the path a module's spans have: its source,
   * `<scheme>:<name>`.
   *
   * @param {string} scheme The scheme.
   * @param {string} name The module's name.
   * @returns {string} The path.
   */
  static pathOf(scheme, name) {
    return `${scheme}:${name}`;
  }

  /**
   * Loads a module from the given text, as a module is loaded, and without
   * keeping it: for a unit test of the loading, which cannot change the
   * embedded modules.
   *
   * @param {string} scheme The scheme.
   * @param {string} name The module's name, for its spans and messages, and
   *   the source whose built-in record it joins, if there is one.
   * @param {string} text The module's text.
   * @param {ModuleTexts} [others] Other modules' texts, by scheme and by
   *   name, which it may import from, beside the embedded ones (in place of
   *   one of the same name); none by default.
   * @returns {FabricRecord} The source's record: the module's members, with
   *   its built-in record's, if any.
   * @throws {FlanInternalError} Thrown if the module fails to load.
   */
  static _testing_loadText(scheme, name, text, others = {}) {
    const texts = {
      ...others,
      [scheme]: { ...others[scheme], [name]: text }
    };

    return /** @type {FabricRecord} */ (new FlanModules(texts)
      .setOf(scheme)
      .recordElseNull(name, FlanModules.#builtInOf(scheme, name)));
  }

  /**
   * Gets a source's built-in record, if it has one.
   *
   * @param {string} scheme The scheme.
   * @param {string} name The source's path.
   * @returns {?FabricRecord} The record, or `null` if there is none.
   */
  static #builtInOf(scheme, name) {
    return (scheme === CoreSources.SCHEME)
      ? CoreSources.recordElseNull(name, FabricIntrinsics.STANDARD)
      : null;
  }

  /**
   * Evaluates a prepared module, which gives the record of its exports (see
   * {@link #prepare}).
   *
   * @param {string} scheme The scheme.
   * @param {string} name The module's name.
   * @param {PreparedExpression} prepared The module, prepared.
   * @param {Environment} environment The environment to evaluate it in,
   *   which binds what it imports of other modules.
   * @returns {FabricRecord} The module's record.
   * @throws {FlanInternalError} Thrown if the module fails to load.
   */
  static #evaluateIn(scheme, name, prepared, environment) {
    let result;

    try {
      result = prepared.evaluate(environment);
    } catch (e) {
      throw FlanModules.#failure(scheme, name, e);
    }

    return /** @type {FabricRecord} */ (result);
  }

  /**
   * Makes the error of a module which fails to load.
   *
   * @param {string} scheme The scheme.
   * @param {string} name The module's name.
   * @param {*} thrown What its loading threw.
   * @returns {FlanInternalError} The error.
   */
  static #failure(scheme, name, thrown) {
    const message = (thrown instanceof Error) ? thrown.message : String(thrown);

    return FlanInternalError.systemFlan(FlanModules.pathOf(scheme, name),
      message, thrown);
  }

  /**
   * Tells whether a library has a module of a scheme and a name.
   *
   * @param {ModuleLibrary} library The library.
   * @param {string} scheme The scheme.
   * @param {string} name The name.
   * @returns {boolean} `true` iff it does.
   */
  static #hasIn(library, scheme, name) {
    return Object.hasOwn(library.texts, scheme)
      && Object.hasOwn(library.texts[scheme], name);
  }

  /**
   * Makes a library of the embedded modules and the given ones, which
   * prepares its modules for itself.
   *
   * @param {ModuleTexts} texts The given modules' texts, by scheme and by
   *   name, each in place of an embedded one of the same name.
   * @returns {ModuleLibrary} The library.
   */
  static #libraryWith(texts) {
    const sources = FlanModules.#SOURCES;

    for (const scheme of Object.keys(texts)) {
      if (!Object.hasOwn(sources, scheme)) {
        throw FlanArgError.mustBeOneOf('texts\' scheme', Object.keys(sources));
      }
    }

    return Object.freeze({
      texts: Object.freeze(Object.fromEntries(
        Object.entries(sources).map(([scheme, embedded]) => [scheme,
          Object.freeze({ ...embedded, ...texts[scheme] })]))),
      prepared: new Map()
    });
  }

  /**
   * Gets the function and class statements which a module exports.
   *
   * @param {Program} program The module's program.
   * @returns {Array<*>} The statements' nodes.
   */
  static #exportedDefinitionsOf(program) {
    return TopLevelBlocks.definitionsOf(/** @type {*} */ (program.body))
      .filter((node) => (node.kind !== 'varDef')
        && program.exports.includes(/** @type {string} */ (node.name)));
  }

  /**
   * Gets a source's record from its module's, and its built-in record, if
   * it has one: the two together, which must name no member twice.
   *
   * @param {string} scheme The scheme.
   * @param {string} name The module's name.
   * @param {?FabricRecord} builtIn The source's built-in record, or `null`
   *   for none.
   * @param {FabricRecord} module The module's record.
   * @returns {FabricRecord} The source's record.
   * @throws {FlanInternalError} Thrown if the module exports a name the
   *   built-in record has.
   */
  static #merged(scheme, name, builtIn, module) {
    if (builtIn === null) {
      return module;
    }

    for (const key of module.keys()) {
      if (builtIn.getElseNull(key) !== null) {
        throw FlanInternalError.systemFlan(FlanModules.pathOf(scheme, name),
          `It exports \`${key}\`, which its source has built in.`);
      }
    }

    return new FabricRecord([...builtIn.entries(), ...module.entries()]);
  }

  /**
   * Prepares a module from its text: parses it, as a module, checks that it
   * names nothing but what it imports, and prepares it with the built-in
   * `core:` sources alone. What it imports of another module (see
   * {@link #splitImports}) is left out, to be bound around its evaluation,
   * after that module is prepared (and checked to have it): a module which
   * imports from one being prepared, whose preparation is under way, closes
   * a cycle of imports, which is an error. Any other import is of the
   * built-in `core:` members, so that an import from any other source is an
   * error. What is prepared is the module's program, without the imports
   * left out, with a result added, the record of its exports, by name (see
   * {@link #withExportsRecord}), so that evaluating it gives the source's
   * members.
   *
   * @param {ModuleLibrary} library The library the module is from.
   * @param {string} scheme The scheme.
   * @param {string} name The module's name.
   * @param {ReadonlyArray<string>} chain The sources of the modules whose
   *   preparation is under way, each importing from the next, the last
   *   importing from this one.
   * @returns {PreparedModule} The module, prepared.
   * @throws {FlanInternalError} Thrown if the module fails to load.
   */
  static #prepare(library, scheme, name, chain) {
    const path = FlanModules.pathOf(scheme, name);
    let   program;

    try {
      program = FlanParser.parseModule(library.texts[scheme][name], path);
    } catch (e) {
      throw FlanModules.#failure(scheme, name, e);
    }

    const others = FreeVariables.of(program);

    if (others.length !== 0) {
      throw FlanInternalError.systemFlan(path,
        `It names \`${others[0]}\`; a module may name nothing from outside`
        + ' itself but what it imports.');
    }

    const { kept, imports } =
      FlanModules.#splitImports(library, scheme, name, program.imports);
    const within = [...chain, path];

    for (const { scheme: from, path: fromPath, key } of imports) {
      const source = FlanModules.pathOf(from, fromPath);
      const at     = within.indexOf(source);

      if (at >= 0) {
        const cycle = [...within.slice(at), source].map((s) => `\`${s}\``);

        throw FlanInternalError.systemFlan(source,
          'It imports itself, through a cycle of imports: '
          + `${cycle[0]} imports ${cycle.slice(1).join(', which imports ')}.`);
      }

      const { exports } =
        FlanModules.#preparedOf(library, from, fromPath, within);

      if ((key !== null) && !exports.includes(key)) {
        throw FlanModules.#failure(scheme, name,
          FlanRuntimeError.importNoName(key, source));
      }
    }

    try {
      return Object.freeze({
        prepared: FlanRuntime.prepareProgram(
          FlanModules.#withExportsRecord(program, kept),
          {
            sources:  ImportSources.CORE,
            iotaPlan: IotaPlan.forModule(path,
              FlanModules.#exportedDefinitionsOf(program))
          }),
        exports:  program.exports,
        imports
      });
    } catch (e) {
      throw FlanModules.#failure(scheme, name, e);
    }
  }

  /**
   * Gets a module, prepared, preparing it if it is not yet (see
   * {@link #prepare}).
   *
   * @param {ModuleLibrary} library The library the module is from.
   * @param {string} scheme The scheme.
   * @param {string} name The module's name.
   * @param {ReadonlyArray<string>} chain The sources of the modules whose
   *   preparation is under way (see {@link #prepare}).
   * @returns {PreparedModule} The module, prepared.
   * @throws {FlanInternalError} Thrown if a module fails to load.
   */
  static #preparedOf(library, scheme, name, chain) {
    const source = FlanModules.pathOf(scheme, name);
    let   result = library.prepared.get(source);

    if (result === undefined) {
      result = FlanModules.#prepare(library, scheme, name, chain);
      library.prepared.set(source, result);
    }

    return result;
  }

  /**
   * Splits a module's imports into those of built-in members, which are
   * kept, to be bound as the module is prepared, and the bindings of those
   * of what another module makes, to be bound around its evaluation: each
   * binding of a member which the source's built-in record (if any) does
   * not have, from a source of either scheme which has a module; and each
   * binding of the name of a source which has a module, from the naked
   * `core:`, which binds the source's record. A module's imports from its own
   * source are kept, and so import only its built-in members. Any other import
   * is kept, too, so that one from a source which does not exist causes the
   * same error as it does anywhere else.
   *
   * @param {ModuleLibrary} library The library the module is from.
   * @param {string} scheme The module's scheme.
   * @param {string} name The module's name.
   * @param {ReadonlyArray<Import>} all The module's imports.
   * @returns {{ kept: Array<Import>, imports: Array<ModuleImport> }} The
   *   imports kept, and the bindings of those left out, in order.
   */
  static #splitImports(library, scheme, name, all) {
    /** @type {Array<Import>} */
    const kept = [];
    /** @type {Array<ModuleImport>} */
    const imports = [];

    for (const node of all) {
      const colonAt = node.source.indexOf(':');
      const from    = node.source.slice(0, colonAt);
      const path    = node.source.slice(colonAt + 1);
      const isOwn   = (from === scheme) && (path === name);
      const builtIn = FlanModules.#builtInOf(from, path);
      const keep    = [];

      for (const binding of node.bindings) {
        const { key } = binding;

        if ((path === '') && (from === CoreSources.SCHEME)
            && !((scheme === from) && (key === name))
            && FlanModules.#hasIn(library, from, key)) {
          imports.push({ name: binding.name, scheme: from, path: key,
            key: null });
        } else if (!isOwn && (path !== '')
            && FlanModules.#hasIn(library, from, path)
            && (builtIn?.getElseNull(key) ?? null) === null) {
          imports.push({ name: binding.name, scheme: from, path, key });
        } else {
          keep.push(binding);
        }
      }

      if (node.namespace !== null) {
        kept.push(
          Import.namespaceOf(node.source, node.namespace, keep, node.span));
      } else if (keep.length !== 0) {
        kept.push(Import.of(node.source, keep, node.span));
      }
    }

    return { kept, imports };
  }

  /**
   * Makes a module's program into one which gives the record of its
   * exports: its body, with the record as the result of its innermost
   * top-level block (see `TopLevelBlocks`), where each exported name is in
   * scope; `intrinsics.record(@<name>, <name>, ...)`, or the empty record
   * for a module which exports nothing.
   *
   * @param {Program} program The module's program.
   * @param {Array<Import>} imports The imports to keep.
   * @returns {Program} The program giving its exports' record.
   */
  static #withExportsRecord(program, imports) {
    const { exports } = program;
    const record = (exports.length === 0)
      ? Literal.of(new FabricRecord([]))
      : Call.of(Intrinsics.of(), FlanModules.#RECORD_METHOD,
        exports.flatMap((e) =>
          [Literal.of(new FabricSymbol(e)), VarRef.of(e)]));

    return Program.of(imports,
      TopLevelBlocks.withResult(/** @type {*} */ (program.body), record),
      program.span, program.doc);
  }

  static {
    Object.freeze(this);
  }
}
