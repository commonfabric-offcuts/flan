import { BaseFabricValue, FabricRecord, IotaFactory } from '@this/data-model';
import { FlanArgError } from '@this/error';
import { BuiltIns } from '@this/std-builtins';
import {
  FabricBreaker, FabricGlobals, FabricIntrinsics
} from '@this/std-core';

import { Environment } from '#x/Environment';
import { FlanRuntime } from '#x/FlanRuntime';
import { ImportSources } from '#x/ImportSources';

/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('@this/std-core').FabricOutputStream} FabricOutputStream */
/**
 * @typedef {import('#x/PreparedExpression').PreparedExpression}
 *   PreparedExpression
 */
/**
 * @typedef {import('#x/PreparedTopLevelProgram').PreparedTopLevelProgram}
 *   PreparedTopLevelProgram
 */
/** @typedef {import('#x/FlanRuntime').PrepareOptions} PrepareOptions */

/**
 * A vat, per the manual's runtime chapter: the place where identity-bearing
 * objects are made, with one thread of control. It has the maker of the
 * `iota`s made in it by evaluation (an {@link IotaFactory}), and its own
 * built-in objects (`@this/std-builtins`' `BuiltIns`). Expressions that are
 * to share identities are evaluated in environments made from one vat's
 * {@link Vat#globalEnvironment}, which binds no names (a program imports
 * what it uses); an object of one vat means nothing in another.
 *
 * A vat also holds the parameters of evaluation its programs are prepared
 * with ({@link #prepareExpression}, {@link #prepareTopLevelProgram}): its
 * intrinsics; and its import sources, the `core:` sources and `cap:`, the
 * vat's capabilities, by name. Its `cap:` is made from its built-in objects
 * (those of `stdin`, `stdout`, `stderr`, `fileSystem`, `exit`, `iota`, and
 * `terminal` it has) and, if it is given the run's `globals`, their `args`,
 * `argv`, and `env`; or it is the record the vat's maker gives, in place of
 * all of that (a mock of the capabilities, say).
 */
export class Vat {
  /** @type {IotaFactory} The maker of this vat's `iota`s. */
  #iotaFactory = new IotaFactory();

  /**
   * @type {Environment} The global environment, which binds no names: the
   * root of the environments evaluation in this vat makes.
   */
  #globalEnvironment;

  /** @type {Map<string, BaseFabricValue>} The built-in objects, by name. */
  #builtIns;

  /** @type {?FabricBreaker} The exit breaker, if the vat has one. */
  #exit;

  /** @type {FabricIntrinsics} The intrinsics. */
  #intrinsics;

  /** @type {ImportSources} The import sources. */
  #importSources;

  /**
   * Constructs an instance, with nothing yet made in it but its built-in
   * objects.
   *
   * @param {object} [options] Options: `stdout` and `stderr`, each the print
   *   sink of the stream of that name, which is where what a program prints
   *   to the stream goes (see {@link FabricOutputStream}); `stdin`, the byte
   *   source the stream of that name reads from (see `@this/std-core`'s
   *   `FabricInputStream`); and `fileSystem`, the file opener the file
   *   system of that name opens files with (see `FabricFileSystem`). Each
   *   is `null` (the default) if the vat has no such object, in which case
   *   its `cap:` lacks the name. And `exit`: whether the vat has an exit
   *   breaker, `exit` (`false` by default); a host which asks for one must
   *   catch its escape at a program's top, with {@link #exitStatusOf}. And
   *   `terminal`: the facility the terminal object reaches the controlling
   *   terminal through (see `FabricTerminal`), `null` (the default) for
   *   none; the vat has a terminal object either way, which without one
   *   answers as "no terminal." And `intrinsics`: the intrinsics its
   *   programs are prepared with, which `core:intrinsics` serves
   *   (`FabricIntrinsics.STANDARD` by default). And `globals`: the run's
   *   `args`, `argv`, and `env`, as `@this/std-core`'s `FabricGlobals`,
   *   which its `cap:` holds, or `null` (the
   *   default) for none. And `cap`: what its `cap:` import source binds, a
   *   `record`, or a `Map` or plain object of values by name, in place of
   *   what the vat makes it from; `null` (the default) for that.
   */
  constructor(options = {}) {
    if ((options === null) || (typeof options !== 'object')) {
      throw FlanArgError.mustBe('options', 'object');
    }

    const {
      cap = null, globals = null, intrinsics = FabricIntrinsics.STANDARD,
      ...streams
    } = options;

    if ((globals !== null) && !(globals instanceof FabricGlobals)) {
      throw FlanArgError.mustBe('options.globals', 'FabricGlobals|null');
    } else if (!(intrinsics instanceof FabricIntrinsics)) {
      throw FlanArgError.mustBe('options.intrinsics', 'FabricIntrinsics');
    }

    const builtIns = BuiltIns.make(this.#iotaFactory, streams);

    this.#builtIns          = builtIns;
    this.#globalEnvironment =
      Environment.fromBindings(new Map(), this.#iotaFactory);
    this.#intrinsics        = intrinsics;
    this.#importSources     = ImportSources.CORE.with(Vat.CAP_SOURCE,
      (cap === null) ? Vat.#capOf(builtIns, globals) : Vat.#recordOf(cap));

    const exit = builtIns.get(FabricBreaker.EXIT_NAME) ?? null;

    this.#exit = (exit instanceof FabricBreaker) ? exit : null;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {Environment} The global environment, which binds no names:
   * the root of the environments evaluation in this vat makes.
   */
  get globalEnvironment() {
    return this.#globalEnvironment;
  }

  /**
   * @returns {ImportSources} The import sources this vat's programs are
   * prepared with: the `core:` sources, and `cap:`.
   */
  get importSources() {
    return this.#importSources;
  }

  /**
   * @returns {FabricIntrinsics} The intrinsics this vat's programs are
   * prepared with.
   */
  get intrinsics() {
    return this.#intrinsics;
  }

  /**
   * Gets one of this vat's built-in objects, by name.
   *
   * @param {string} name The name (`stdout`, `fileSystem`, and so on).
   * @returns {?BaseFabricValue} The object, or `null` if the vat has none of
   *   that name.
   */
  builtInElseNull(name) {
    return this.#builtIns.get(name) ?? null;
  }

  /**
   * Gets the exit status a thrown value gives, if it is an escape by this
   * vat's exit breaker (a call of `exit.break(...)`): what a host which runs
   * a program in this vat catches at the program's top, to end the run with
   * that status.
   *
   * @param {*} thrown A value which was thrown.
   * @returns {?number} The status, 0 through 255, or `null` if `thrown` is
   *   not an escape by the exit breaker (or the vat has none).
   */
  exitStatusOf(thrown) {
    return (this.#exit === null) ? null : this.#exit.exitStatusOf(thrown);
  }

  /**
   * Marks the program run in this vat as finished: after this, a call of
   * `exit.break(...)` is an error. A host calls this when the program ends,
   * however it ends.
   */
  finish() {
    this.#exit?.finish();
  }

  /**
   * Makes an `iota`, with the next sequence number of this vat and no name.
   * This is what a call of the built-in function `iota` does.
   *
   * @returns {FabricIota} The `iota`.
   */
  makeIota() {
    return this.#iotaFactory.makeIota();
  }

  /**
   * Prepares a parsed expression for evaluation in this vat, with its
   * parameters of evaluation: `FlanRuntime.prepareExpression()`, with this
   * vat's intrinsics and import sources.
   *
   * @param {Parameters<typeof FlanRuntime.prepareExpression>[0]} expression
   *   The expression.
   * @returns {PreparedExpression} The expression, ready to evaluate.
   */
  prepareExpression(expression) {
    return FlanRuntime.prepareExpression(expression, this.#prepareOptions());
  }

  /**
   * Prepares a parsed program whose body is an expression for evaluation in
   * this vat, with its parameters of evaluation:
   * `FlanRuntime.prepareProgram()`, with this vat's intrinsics and import
   * sources.
   *
   * @param {Parameters<typeof FlanRuntime.prepareProgram>[0]} program The
   *   program.
   * @returns {PreparedExpression} The program, ready to evaluate.
   */
  prepareProgram(program) {
    return FlanRuntime.prepareProgram(program, this.#prepareOptions());
  }

  /**
   * Prepares a parsed top-level program for running in this vat, with its
   * parameters of evaluation: `FlanRuntime.prepareTopLevelProgram()`, with
   * this vat's intrinsics and import sources.
   *
   * @param {Parameters<typeof FlanRuntime.prepareTopLevelProgram>[0]}
   *   program The program.
   * @returns {PreparedTopLevelProgram} The program, ready to run.
   */
  prepareTopLevelProgram(program) {
    return FlanRuntime.prepareTopLevelProgram(
      program, this.#prepareOptions());
  }

  /**
   * @returns {PrepareOptions} The parameters of evaluation this vat's
   * programs are prepared with.
   */
  #prepareOptions() {
    return { intrinsics: this.#intrinsics, sources: this.#importSources };
  }

  //
  // Static members
  //

  /** @type {string} The import source of a vat's capabilities. */
  static CAP_SOURCE = 'cap:';

  /**
   * @type {ReadonlyArray<string>} The names of the built-in objects which a
   * vat's `cap:` holds, those of them it has.
   */
  static #CAP_NAMES = Object.freeze([
    'exit', 'fileSystem', 'iota', 'stderr', 'stdin', 'stdout', 'terminal'
  ]);

  /**
   * @type {ReadonlyArray<string>} The names of the fields of `globals` which
   * a vat's `cap:` holds, when it is given `globals`.
   */
  static #GLOBALS_NAMES = Object.freeze(['args', 'argv', 'env']);

  /**
   * Makes a vat's `cap:` from its built-in objects and its `globals`.
   *
   * @param {Map<string, BaseFabricValue>} bindings The built-in objects.
   * @param {?FabricGlobals} globals The `globals`, or `null` for none.
   * @returns {FabricRecord} The record.
   */
  static #capOf(bindings, globals) {
    /** @type {Array<[string, BaseFabricValue]>} */
    const entries = [];

    for (const name of Vat.#CAP_NAMES) {
      const value = bindings.get(name);

      if (value !== undefined) {
        entries.push([name, value]);
      }
    }

    if (globals !== null) {
      const payload = /** @type {FabricRecord} */ (globals.payload);

      for (const name of Vat.#GLOBALS_NAMES) {
        entries.push(
          [name, /** @type {BaseFabricValue} */ (payload.getElseNull(name))]);
      }
    }

    return new FabricRecord(entries);
  }

  /**
   * Gets the record a vat's maker gives as its `cap:`.
   *
   * @param {*} cap What the maker gives: a `record`, or a `Map` or plain
   *   object of values by name.
   * @returns {FabricRecord} The record.
   */
  static #recordOf(cap) {
    if (cap instanceof FabricRecord) {
      return cap;
    }

    /** @type {?Array<[*, *]>} */
    let entries = null;

    if (cap instanceof Map) {
      entries = [...cap];
    } else if (typeof cap === 'object') {
      entries = Object.entries(cap);
    }

    if ((entries === null)
        || !entries.every(([k, v]) => (typeof k === 'string')
          && (v instanceof BaseFabricValue))) {
      throw FlanArgError.mustBe('options.cap',
        'FabricRecord|Map|object, of values by name');
    }

    return new FabricRecord(entries);
  }

  static {
    Object.freeze(this);
  }
}
