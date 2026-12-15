import { FabricRecord, FabricSymbol } from '@this/data-model';
import { FlanArgError, FlanInternalError } from '@this/error';
import {
  Call, FreeVariables, Intrinsics, Literal, Program, TopLevelBlocks, VarRef
} from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';
import { CoreSources } from '@this/std-builtins';
import { FabricIntrinsics } from '@this/std-core';

import { CORE_FLAN_SOURCES } from '#generated/core-sources';
import { SYS_FLAN_SOURCES } from '#generated/sys-sources';
import { FlanRuntime } from '#p/FlanRuntime';
import { ImportSources } from '#x/ImportSources';

/** @typedef {import('#p/Environment').Environment} Environment */
/** @typedef {import('#x/ImportSources').SourceRecord} SourceRecord */
/**
 * @typedef {import('#x/PreparedExpression').PreparedExpression}
 *   PreparedExpression
 */

/**
 * The sources of one scheme which are written in Flan, as one vat has
 * them: the system Flan modules (whose text the build embeds in this
 * package), each of which gives the source
 * <code><i>scheme</i>:<i>name</i></code> the members it exports: the
 * `const`s, functions, and classes its text writes with `export`, by name.
 * There are two schemes:
 *
 * * `core:`, the modules of `src/flan-system/core/`, which every vat has:
 *   public APIs. A source may be a module alone (`core:options`), or both a
 *   module and a built-in record (`@this/std-builtins`' `CoreSources`),
 *   whose members are then the built-in record's and the module's
 *   together; and the naked `core:` holds each such source by name, as it
 *   holds the built-in ones, evaluating a module only when its source is
 *   looked up there (see {@link #recordElseNull}).
 * * `sys:`, the internal modules of `src/flan-system/`, which only a vat of
 *   system Flan has (see `ImportSources.SYSTEM`): the implementation's own
 *   code, which no user program imports. There is no naked `sys:`.
 *
 * A module's text is parsed, checked, and prepared once per process, the
 * first time any vat asks for it: checked to name nothing but what it
 * imports, and prepared with the built-in `core:` sources alone (and the
 * standard intrinsics), so that it imports from no other source, a module
 * of a source with a built-in part reaching that part by importing its own
 * source. What it is prepared into holds nothing of any vat's: its imports'
 * values are the same in every vat, and what it makes as it runs (its
 * functions) takes its identity from the environment it runs in. It is
 * evaluated once per vat, the first time the vat asks for it, in the vat's
 * global environment, so that what it makes is the vat's own, taking the
 * vat's next `iota` numbers then. A module is the implementation's own
 * code, so one which fails to load (or which exports a name its source has
 * built in) is a bug: a `FlanInternalError`.
 */
export class FlanModules {
  /** @type {string} The scheme: `core` or `sys`. */
  #scheme;

  /** @type {Environment} The environment the modules are evaluated in. */
  #environment;

  /**
   * @type {Map<string, FabricRecord>} The records of the sources with a
   * module made so far, by path.
   */
  #records = new Map();

  /**
   * @type {?SourceRecord} The naked `core:`'s record, once made (see
   * {@link #nakedRecord}).
   */
  #naked = null;

  /**
   * Constructs an instance.
   *
   * @param {string} scheme The scheme: `core` or `sys`.
   * @param {Environment} environment The environment the modules are
   *   evaluated in: the vat's global environment.
   */
  constructor(scheme, environment) {
    if (!Object.hasOwn(FlanModules.#SOURCES, scheme)) {
      throw FlanArgError.mustBeOneOf('scheme',
        Object.keys(FlanModules.#SOURCES));
    }

    this.#scheme      = scheme;
    this.#environment = environment;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Gets the record of a source which has a module, making it if this is
   * the first time: the module's members, with those of the source's
   * built-in record, if it has one. Evaluates the module, the first time.
   * Or gets the naked `core:`'s record: the built-in one's members, with
   * each source which has a module, as this gives it, under its name, each
   * made only when it is looked up (see {@link #nakedRecord}).
   *
   * @param {string} path The source's path, or `''` for the naked scheme.
   * @param {?FabricRecord} builtIn The source's built-in record, or `null`
   *   if it has none.
   * @returns {?SourceRecord} The record, or `null` if the source has no
   *   module (and so is the built-in record alone, if any), and is not the
   *   naked `core:`.
   * @throws {FlanInternalError} Thrown if a module fails to load.
   */
  recordElseNull(path, builtIn) {
    const scheme = this.#scheme;

    if ((path === '') && (builtIn !== null)) {
      return this.#naked ??= this.#nakedRecord(builtIn);
    } else if (!FlanModules.#has(scheme, path)) {
      return null;
    }

    let result = this.#records.get(path);

    if (result === undefined) {
      result = FlanModules.#merged(scheme, path, builtIn,
        FlanModules.#evaluate(scheme, path, this.#environment));
      this.#records.set(path, result);
    }

    return result;
  }

  /**
   * Makes the naked scheme's record: one whose member of a name is the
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
    const scheme = this.#scheme;

    // A source with a module, which is not the naked one, has a `record`.
    return Object.freeze({
      getElseNull: (/** @type {string} */ key) =>
        FlanModules.#has(scheme, key)
          ? /** @type {FabricRecord} */ (this.recordElseNull(key,
            FlanModules.#builtInOf(scheme, key)))
          : builtIn.getElseNull(key)
    });
  }

  //
  // Static members
  //

  /**
   * @type {{ [scheme: string]: { readonly [name: string]: string } }} The
   * modules' texts, by scheme, and by name.
   */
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
   * @type {Map<string, PreparedExpression>} The modules prepared so far,
   * by source (`<scheme>:<name>`).
   */
  static #prepared = new Map();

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
   * @param {Environment} environment The environment to evaluate it in.
   * @returns {FabricRecord} The source's record: the module's members, with
   *   its built-in record's, if any.
   * @throws {FlanInternalError} Thrown if the module fails to load.
   */
  static _testing_loadText(scheme, name, text, environment) {
    return FlanModules.#merged(scheme, name,
      FlanModules.#builtInOf(scheme, name),
      FlanModules.#evaluateIn(scheme, name,
        FlanModules.#prepare(scheme, name, text), environment));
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
   * Evaluates a module, preparing it if no vat has yet.
   *
   * @param {string} scheme The scheme.
   * @param {string} name The module's name.
   * @param {Environment} environment The environment to evaluate it in.
   * @returns {FabricRecord} The module's record.
   * @throws {FlanInternalError} Thrown if the module fails to load.
   */
  static #evaluate(scheme, name, environment) {
    const source   = FlanModules.pathOf(scheme, name);
    let   prepared = FlanModules.#prepared.get(source);

    if (prepared === undefined) {
      prepared = FlanModules.#prepare(scheme, name,
        FlanModules.#SOURCES[scheme][name]);
      FlanModules.#prepared.set(source, prepared);
    }

    return FlanModules.#evaluateIn(scheme, name, prepared, environment);
  }

  /**
   * Evaluates a prepared module, which gives the record of its exports (see
   * {@link #prepare}).
   *
   * @param {string} scheme The scheme.
   * @param {string} name The module's name.
   * @param {PreparedExpression} prepared The module, prepared.
   * @param {Environment} environment The environment to evaluate it in.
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
   * Tells whether a scheme has a module of a name.
   *
   * @param {string} scheme The scheme.
   * @param {string} name The name.
   * @returns {boolean} `true` iff it does.
   */
  static #has(scheme, name) {
    return Object.hasOwn(FlanModules.#SOURCES[scheme], name);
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
   * `core:` sources alone, so that an import from any other is an error.
   * What is prepared is the module's program with a result added, the
   * record of its exports, by name (see {@link #withExportsRecord}), so
   * that evaluating it gives the source's members.
   *
   * @param {string} scheme The scheme.
   * @param {string} name The module's name.
   * @param {string} text The module's text.
   * @returns {PreparedExpression} The module, prepared.
   * @throws {FlanInternalError} Thrown if the module fails to load.
   */
  static #prepare(scheme, name, text) {
    const path = FlanModules.pathOf(scheme, name);
    let   program;

    try {
      program = FlanParser.parseModule(text, path);
    } catch (e) {
      throw FlanModules.#failure(scheme, name, e);
    }

    const others = FreeVariables.of(program);

    if (others.length !== 0) {
      throw FlanInternalError.systemFlan(path,
        `It names \`${others[0]}\`; a module may name nothing from outside`
        + ' itself but what it imports.');
    }

    try {
      return FlanRuntime.prepareProgram(
        FlanModules.#withExportsRecord(program),
        { sources: ImportSources.CORE });
    } catch (e) {
      throw FlanModules.#failure(scheme, name, e);
    }
  }

  /**
   * Makes a module's program into one which gives the record of its
   * exports: its body, with the record as the result of its innermost
   * top-level block (see `TopLevelBlocks`), where each exported name is in
   * scope; `intrinsics.record(@<name>, <name>, ...)`, or the empty record
   * for a module which exports nothing.
   *
   * @param {Program} program The module's program.
   * @returns {Program} The program giving its exports' record.
   */
  static #withExportsRecord(program) {
    const { exports } = program;
    const record = (exports.length === 0)
      ? Literal.of(new FabricRecord([]))
      : Call.of(Intrinsics.of(), FlanModules.#RECORD_METHOD,
        exports.flatMap((e) =>
          [Literal.of(new FabricSymbol(e)), VarRef.of(e)]));

    return Program.of([...program.imports],
      TopLevelBlocks.withResult(/** @type {*} */ (program.body), record),
      program.span, program.doc);
  }

  static {
    Object.freeze(this);
  }
}
