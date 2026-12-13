import { FabricFunction, FabricRecord } from '@this/data-model';
import { FlanInternalError } from '@this/error';
import { FreeVariables } from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';
import { CoreSources } from '@this/std-builtins';
import { FabricIntrinsics } from '@this/std-core';

import { CORE_FLAN_SOURCES } from '#generated/core-sources';
import { FlanRuntime } from '#x/FlanRuntime';
import { ImportSources } from '#x/ImportSources';

/** @typedef {import('#x/Environment').Environment} Environment */
/**
 * @typedef {import('#x/PreparedExpression').PreparedExpression}
 *   PreparedExpression
 */

/**
 * The `core:` sources written in Flan, as one vat has them: the system
 * Flan modules of `src/flan-system/core/` (whose text the build embeds in
 * this package), each of which gives the source <code>core:<i>name</i></code>
 * the members it exports, its result being the record of them. A source
 * may be a module alone (`core:options`), or both a module and a built-in
 * record (`@this/std-builtins`' `CoreSources`), whose members are then the
 * built-in record's and the module's together; and the naked `core:` holds
 * each such source by name, as it holds the built-in ones.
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
 * global environment, so that what it makes is the vat's own. A module is
 * the implementation's own code, so one which fails to load (or which
 * exports a name its source has built in) is a bug: a `FlanInternalError`.
 */
export class CoreModules {
  /** @type {Environment} The environment the modules are evaluated in. */
  #environment;

  /**
   * @type {Map<string, FabricRecord>} The records of the sources with a
   * module made so far, by path, the naked scheme's (`''`) included.
   */
  #records = new Map();

  /**
   * Constructs an instance.
   *
   * @param {Environment} environment The environment the modules are
   *   evaluated in: the vat's global environment.
   */
  constructor(environment) {
    this.#environment = environment;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Gets the record of a `core:` source which has a module, or the naked
   * scheme's, making it if this is the first time: the module's members,
   * with those of the source's built-in record, if it has one; or, for the
   * naked scheme, the built-in one's, with each source which has a module
   * as this gives it. Evaluates the modules it needs, the first time.
   *
   * @param {string} path The source's path, or `''` for the naked scheme.
   * @param {FabricRecord|null} builtIn The source's built-in record, or
   *   `null` if it has none.
   * @returns {?FabricRecord} The record, or `null` if the source has no
   *   module (and so is the built-in record alone, if any), and is not the
   *   naked scheme.
   * @throws {FlanInternalError} Thrown if a module fails to load.
   */
  recordElseNull(path, builtIn) {
    if ((path !== '') && !Object.hasOwn(CORE_FLAN_SOURCES, path)) {
      return null;
    }

    let result = this.#records.get(path);

    if (result === undefined) {
      result = (path === '')
        ? this.#nakedRecord(/** @type {FabricRecord} */ (builtIn))
        : CoreModules.#merged(path, builtIn,
          CoreModules.#evaluate(path, this.#environment));
      this.#records.set(path, result);
    }

    return result;
  }

  /**
   * Makes the naked scheme's record: the built-in one's, with each source
   * which has a module as {@link #recordElseNull} gives it.
   *
   * @param {FabricRecord} builtIn The built-in naked record.
   * @returns {FabricRecord} The record.
   */
  #nakedRecord(builtIn) {
    const sources = CoreModules.NAMES.map((name) => [name,
      /** @type {FabricRecord} */ (this.recordElseNull(name,
        CoreSources.recordElseNull(name, FabricIntrinsics.STANDARD)))]);

    // The later of two entries of a key wins.
    return new FabricRecord([...builtIn.entries(), ...sources]);
  }

  //
  // Static members
  //

  /**
   * @type {Map<string, PreparedExpression>} The modules prepared so far,
   * by name.
   */
  static #prepared = new Map();

  /**
   * @returns {ReadonlyArray<string>} The names of the modules, in order.
   */
  static get NAMES() {
    return Object.freeze(Object.keys(CORE_FLAN_SOURCES).sort());
  }

  /**
   * Gets the path a module's spans have: its source, `core:<name>`.
   *
   * @param {string} name The module's name.
   * @returns {string} The path.
   */
  static pathOf(name) {
    return `${CoreSources.SCHEME}:${name}`;
  }

  /**
   * Loads a module from the given text, as a module is loaded, and without
   * keeping it: for a unit test of the loading, which cannot change the
   * embedded modules.
   *
   * @param {string} name The module's name, for its spans and messages, and
   *   the source whose built-in record it joins, if there is one.
   * @param {string} text The module's text.
   * @param {Environment} environment The environment to evaluate it in.
   * @returns {FabricRecord} The source's record: the module's members, with
   *   its built-in record's, if any.
   * @throws {FlanInternalError} Thrown if the module fails to load.
   */
  static _testing_loadText(name, text, environment) {
    return CoreModules.#merged(name,
      CoreSources.recordElseNull(name, FabricIntrinsics.STANDARD),
      CoreModules.#evaluateIn(name, CoreModules.#prepare(name, text),
        environment));
  }

  /**
   * Evaluates a module, preparing it if no vat has yet.
   *
   * @param {string} name The module's name.
   * @param {Environment} environment The environment to evaluate it in.
   * @returns {FabricRecord} The module's record.
   * @throws {FlanInternalError} Thrown if the module fails to load.
   */
  static #evaluate(name, environment) {
    let prepared = CoreModules.#prepared.get(name);

    if (prepared === undefined) {
      prepared = CoreModules.#prepare(name, CORE_FLAN_SOURCES[name]);
      CoreModules.#prepared.set(name, prepared);
    }

    return CoreModules.#evaluateIn(name, prepared, environment);
  }

  /**
   * Evaluates a prepared module, and checks that its result is a record of
   * functions.
   *
   * @param {string} name The module's name.
   * @param {PreparedExpression} prepared The module, prepared.
   * @param {Environment} environment The environment to evaluate it in.
   * @returns {FabricRecord} The module's record.
   * @throws {FlanInternalError} Thrown if the module fails to load.
   */
  static #evaluateIn(name, prepared, environment) {
    let result;

    try {
      result = prepared.evaluate(environment);
    } catch (e) {
      throw CoreModules.#failure(name, e);
    }

    if (!((result instanceof FabricRecord)
        && [...result.values()].every((v) => (v instanceof FabricFunction)))) {
      throw FlanInternalError.systemFlan(CoreModules.pathOf(name),
        'Its result is not a record of functions.');
    }

    return result;
  }

  /**
   * Makes the error of a module which fails to load.
   *
   * @param {string} name The module's name.
   * @param {*} thrown What its loading threw.
   * @returns {FlanInternalError} The error.
   */
  static #failure(name, thrown) {
    const message = (thrown instanceof Error) ? thrown.message : String(thrown);

    return FlanInternalError.systemFlan(CoreModules.pathOf(name), message,
      thrown);
  }

  /**
   * Gets a source's record from its module's, and its built-in record, if
   * it has one: the two together, which must name no member twice.
   *
   * @param {string} name The module's name.
   * @param {FabricRecord|null} builtIn The source's built-in record, or
   *   `null` for none.
   * @param {FabricRecord} module The module's record.
   * @returns {FabricRecord} The source's record.
   * @throws {FlanInternalError} Thrown if the module exports a name the
   *   built-in record has.
   */
  static #merged(name, builtIn, module) {
    if (builtIn === null) {
      return module;
    }

    for (const key of module.keys()) {
      if (builtIn.getElseNull(key) !== null) {
        throw FlanInternalError.systemFlan(CoreModules.pathOf(name),
          `It exports \`${key}\`, which its source has built in.`);
      }
    }

    return new FabricRecord([...builtIn.entries(), ...module.entries()]);
  }

  /**
   * Prepares a module from its text: parses it, as a program, checks that
   * it names nothing but what it imports, and prepares it with the built-in
   * `core:` sources alone, so that an import from any other is an error.
   *
   * @param {string} name The module's name.
   * @param {string} text The module's text.
   * @returns {PreparedExpression} The module, prepared.
   * @throws {FlanInternalError} Thrown if the module fails to load.
   */
  static #prepare(name, text) {
    let program;

    try {
      program = FlanParser.parseProgram(text, CoreModules.pathOf(name));
    } catch (e) {
      throw CoreModules.#failure(name, e);
    }

    const others = FreeVariables.of(program);

    if (others.length !== 0) {
      throw FlanInternalError.systemFlan(CoreModules.pathOf(name),
        `It names \`${others[0]}\`; a module may name nothing from outside`
        + ' itself but what it imports.');
    }

    try {
      return FlanRuntime.prepareProgram(program,
        { sources: ImportSources.CORE });
    } catch (e) {
      throw CoreModules.#failure(name, e);
    }
  }

  static {
    Object.freeze(this);
  }
}
