import { FabricFunction, FabricRecord } from '@this/data-model';
import { FlanInternalError } from '@this/error';
import { FreeVariables } from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';

import { SYS_FLAN_SOURCES } from '#generated/sys-sources';
import { FlanRuntime } from '#x/FlanRuntime';
import { ImportSources } from '#x/ImportSources';

/** @typedef {import('#x/Environment').Environment} Environment */
/**
 * @typedef {import('#x/PreparedExpression').PreparedExpression}
 *   PreparedExpression
 */

/**
 * The `sys:` modules as one vat has them: the system Flan modules which
 * programs import (`src/flan-system/sys/`, whose text the build embeds in
 * this package), each served as the source <code>sys:<i>name</i></code>,
 * whose record is the module's result, the record of its exports.
 *
 * A module's text is parsed, checked, and prepared once per process, the
 * first time any vat asks for it: checked to name nothing but what it
 * imports, and prepared with the `core:` sources alone, so that it imports
 * from no other source. It is evaluated once per vat, the first time the
 * vat asks for it, in the vat's global environment, so that what it makes
 * (its functions) is the vat's own. A module is the implementation's own
 * code, so one which fails to load is a bug: a `FlanInternalError`.
 */
export class SysModules {
  /** @type {Environment} The environment the modules are evaluated in. */
  #environment;

  /**
   * @type {Map<string, FabricRecord>} The records of the modules evaluated
   * so far, by name.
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
   * Gets the record of a module, evaluating it if this is the first time.
   *
   * @param {string} name The module's name, the source's path.
   * @returns {?FabricRecord} The record, or `null` if there is no such
   *   module.
   * @throws {FlanInternalError} Thrown if the module fails to load.
   */
  recordElseNull(name) {
    if (!Object.hasOwn(SYS_FLAN_SOURCES, name)) {
      return null;
    }

    let result = this.#records.get(name);

    if (result === undefined) {
      result = SysModules.#evaluate(name, this.#environment);
      this.#records.set(name, result);
    }

    return result;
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
    return Object.freeze(Object.keys(SYS_FLAN_SOURCES).sort());
  }

  /**
   * Gets the path a module's spans have: its source, `sys:<name>`.
   *
   * @param {string} name The module's name.
   * @returns {string} The path.
   */
  static pathOf(name) {
    return `${ImportSources.SYS_SCHEME}:${name}`;
  }

  /**
   * Loads a module from the given text, as a module is loaded, and without
   * keeping it: for a unit test of the loading, which cannot change the
   * embedded modules.
   *
   * @param {string} name The module's name, for its spans and messages.
   * @param {string} text The module's text.
   * @param {Environment} environment The environment to evaluate it in.
   * @returns {FabricRecord} The module's record.
   * @throws {FlanInternalError} Thrown if the module fails to load.
   */
  static _testing_loadText(name, text, environment) {
    return SysModules.#evaluateIn(name,
      SysModules.#prepare(name, text), environment);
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
    let prepared = SysModules.#prepared.get(name);

    if (prepared === undefined) {
      prepared = SysModules.#prepare(name, SYS_FLAN_SOURCES[name]);
      SysModules.#prepared.set(name, prepared);
    }

    return SysModules.#evaluateIn(name, prepared, environment);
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
      throw SysModules.#failure(name, e);
    }

    if (!((result instanceof FabricRecord)
        && [...result.values()].every((v) => (v instanceof FabricFunction)))) {
      throw FlanInternalError.systemFlan(SysModules.pathOf(name),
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

    return FlanInternalError.systemFlan(SysModules.pathOf(name), message,
      thrown);
  }

  /**
   * Prepares a module from its text: parses it, as a program, checks that
   * it names nothing but what it imports, and prepares it with the `core:`
   * import sources alone, so that an import from any other is an error.
   *
   * @param {string} name The module's name.
   * @param {string} text The module's text.
   * @returns {PreparedExpression} The module, prepared.
   * @throws {FlanInternalError} Thrown if the module fails to load.
   */
  static #prepare(name, text) {
    let program;

    try {
      program = FlanParser.parseProgram(text, SysModules.pathOf(name));
    } catch (e) {
      throw SysModules.#failure(name, e);
    }

    const others = FreeVariables.of(program);

    if (others.length !== 0) {
      throw FlanInternalError.systemFlan(SysModules.pathOf(name),
        `It names \`${others[0]}\`; a module may name nothing from outside`
        + ' itself but what it imports.');
    }

    try {
      return FlanRuntime.prepareProgram(program,
        { sources: ImportSources.CORE });
    } catch (e) {
      throw SysModules.#failure(name, e);
    }
  }

  static {
    Object.freeze(this);
  }
}
