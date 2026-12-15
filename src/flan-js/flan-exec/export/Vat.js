import { FabricObject, FabricRecord, IotaFactory } from '@this/data-model';
import { FlanArgError } from '@this/error';
import { FreeVariables } from '@this/flan-ast';
import { BuiltIns } from '@this/std-builtins';
import { FabricBreaker } from '@this/std-core';

import { Environment } from '#p/Environment';
import { ErrorValues } from '#p/ErrorValues';
import { FlanModules } from '#p/FlanModules';
import { FlanRuntime } from '#p/FlanRuntime';
import { MethodCaller } from '#p/MethodCaller';
import { VatSides } from '#p/VatSides';
import { ImportSources } from '#x/ImportSources';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('@this/data-model').FabricPickle} FabricPickle */
/** @typedef {import('@this/std-core').FabricIntrinsics} FabricIntrinsics */
/**
 * @typedef {import('#x/PreparedExpression').PreparedExpression}
 *   PreparedExpression
 */
/**
 * @typedef {import('#x/PreparedTopLevelProgram').PreparedTopLevelProgram}
 *   PreparedTopLevelProgram
 */
/** @typedef {import('#p/FlanRuntime').PrepareOptions} PrepareOptions */

/**
 * A vat, per the manual's runtime chapter: the place where identity-bearing
 * objects are made, with one thread of control. It has the maker of the
 * `iota`s made in it by evaluation (an {@link IotaFactory}). Expressions
 * that are to share identities are evaluated in environments made from one
 * vat's {@link Vat#globalEnvironment}, which binds no names (a program
 * imports what it uses); an object of one vat means nothing in another.
 *
 * A vat is handed one thing: its host's import resolution (an {@link
 * ImportSources}, as `StandardImports.of()` makes one), which depends on no
 * vat: the `core:` sources, the intrinsics, and the host's grant, its
 * capabilities (no import source). From it the vat makes its own
 * resolution, which its programs are prepared with ({@link
 * #prepareExpression} and the like), adding to the grant ({@link #grant})
 * what only it can make, the members which mint identities from its own
 * sequence: if the host's resolution has a file opener, `fileSystem`, which
 * wraps it (giving the streams it opens their identities);
 * and, if it has a vat maker, `vats`, which wraps that (giving the vats it
 * makes their identities). An identity-minting capability is in general a host
 * facility (here, the file opener) plus a vat-made wrapper. It adds the
 * `core:` sources written in Flan too, each source's system Flan module
 * evaluated in the vat the first time one of its programs imports the
 * source (or a module imports what the module makes), so that what a module
 * makes is the vat's own; and, in a vat of system Flan
 * (`ImportSources.SYSTEM`), the `sys:` sources, the implementation's
 * internal modules, likewise (which any vat's modules may import). And it
 * makes its own
 * copy of the host's intrinsics, whose `iota()` makes the vat's `iota`s and
 * whose `exit` is the vat's own exit breaker, which {@link #exitStatusOf} and
 * {@link #finish} are about.
 */
export class Vat {
  /** @type {IotaFactory} The maker of this vat's `iota`s. */
  #iotaFactory;

  /**
   * @type {Environment} The global environment, which binds no names: the
   * root of the environments evaluation in this vat makes.
   */
  #globalEnvironment;

  /**
   * @type {FabricRecord} This vat's grant: its host's, with what it makes
   * itself.
   */
  #grant;

  /** @type {FabricBreaker} The exit breaker, the vat's own. */
  #exit;

  /** @type {ImportSources} This vat's own import resolution. */
  #importSources;

  /**
   * Constructs an instance, with nothing yet made in it but what it adds to
   * its host's import resolution.
   *
   * @param {ImportSources} imports The host's import resolution, which
   *   depends on no vat (as `StandardImports.of()` makes one). There is no
   *   default: a vat can resolve only what it is handed. For the least,
   *   `ImportSources.CORE` is the `core:` sources alone, with the standard
   *   intrinsics and no capabilities of the host's, so that the vat's grant
   *   holds nothing. The host's grant cannot hold `fileSystem` or `vats`,
   *   which the vat makes.
   * @param {?IotaFactory} [iotaFactory] The maker of the vat's `iota`s, if
   *   its maker has one for it already (as `VatMaker` does, to cross the
   *   vat's grant into it before it is made); `null` (the default) for a new
   *   one.
   */
  constructor(imports, iotaFactory = null) {
    if (imports === undefined) {
      throw FlanArgError.missing('imports',
        'a vat needs an import resolution');
    } else if (!(imports instanceof ImportSources)) {
      throw FlanArgError.mustBe('imports', 'ImportSources');
    } else if ((iotaFactory !== null)
        && !(iotaFactory instanceof IotaFactory)) {
      throw FlanArgError.mustBe('iotaFactory', 'IotaFactory');
    }

    this.#iotaFactory = iotaFactory ?? new IotaFactory();

    /** @type {Array<[string, BaseFabricValue]>} */
    const entries = [...imports.grant.entries()];

    for (const [name] of entries) {
      if (BuiltIns.VAT_NAMES.includes(name)) {
        throw FlanArgError.mustBe('imports',
          `ImportSources whose grant lacks \`${name}\` (which a vat makes)`);
      }
    }

    entries.push(...BuiltIns.makeVatObjects(
      this.#iotaFactory, imports.fileOpener, imports.vatMaker));

    const grant = new FabricRecord(entries);

    this.#grant             = grant;
    this.#exit              = FabricBreaker.makeVatExit();
    this.#globalEnvironment =
      Environment.fromBindings(new Map(), this.#iotaFactory);
    // Its own copy of the host's intrinsics, whose `iota()` makes this
    // vat's `iota`s and whose `exit` is its exit breaker.
    // Its own of the sources written in Flan, which its programs import
    // from, `sys:` only in a vat of system Flan (the modules import from
    // both, in any vat).
    const modules     = new FlanModules(this.#globalEnvironment);
    const withModules = imports.withGrant(grant)
      .withIntrinsics(
        imports.intrinsics.forVat(this.#iotaFactory, this.#exit))
      .withCoreModules(modules.setOf('core'));

    this.#importSources = imports.isSystem
      ? withModules.withSysModules(modules.setOf('sys'))
      : withModules;

    // This vat as crossing between vats knows it, with the fixed numbers of
    // its own built-in objects its own.
    const side = VatSides.of(this.#iotaFactory);

    side.vat = this;

    for (const value of
      [...grant.values(), this.#importSources.intrinsics, this.#exit]) {
      if (value instanceof FabricObject) {
        side.claim(value.iota);
      }
    }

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
   * @returns {ImportSources} This vat's own import resolution, which its
   * programs are prepared with: its host's, with its grant holding what the
   * vat adds, its own intrinsics, and the `core:` sources written in Flan
   * (and the `sys:` sources, in a vat of system Flan).
   */
  get importSources() {
    return this.#importSources;
  }

  /**
   * @returns {FabricIntrinsics} The intrinsics this vat's programs are
   * prepared with: its import resolution's.
   */
  get intrinsics() {
    return this.#importSources.intrinsics;
  }

  /**
   * @returns {FabricRecord} This vat's grant: what its host grants it (its
   * streams, its terminal, the run's inputs), with what it makes itself
   * from its host's facilities (`fileSystem` and `vats`), by name. It is
   * no import source: a host hands it to the program the vat runs (see the
   * manual's page on `vats`).
   */
  get grant() {
    return this.#grant;
  }

  /**
   * Gets the environment a program this vat's host runs directly (as `flan`
   * runs its program) is evaluated in: the global environment, with each
   * name the program uses free bound to the member of this vat's grant of
   * that name, if it has one. That is how such a program takes its grant,
   * as a program a vat is made of takes it through its init function's
   * keyword parameters (see `VatMains`). A free name the grant lacks stays
   * unbound.
   *
   * @param {Parameters<typeof FreeVariables.of>[0]} program The program.
   * @returns {Environment} The environment.
   */
  environmentFor(program) {
    let env = this.#globalEnvironment;

    for (const name of FreeVariables.of(program)) {
      const value = this.#grant.getElseNull(name);

      if (value !== null) {
        env = env.with(name, value);
      }
    }

    return env;
  }

  /**
   * Gets one of the members of this vat's grant (see {@link #grant}), by
   * name.
   *
   * @param {string} name The name (`stdout`, `fileSystem`, and so on).
   * @returns {?BaseFabricValue} The value, or `null` if the vat's grant has
   *   none of that name.
   */
  capabilityElseNull(name) {
    return this.#grant.getElseNull(name);
  }

  /**
   * Gets the exit status a thrown value gives, if it is an escape by this
   * vat's exit breaker (a call of `intrinsics.exit.break(...)`): what a
   * host which runs a program in this vat catches at the program's top, to
   * end the run with that status.
   *
   * @param {*} thrown A value which was thrown.
   * @returns {?number} The status, 0 through 255, or `null` if `thrown` is
   *   not an escape by the exit breaker.
   */
  exitStatusOf(thrown) {
    return this.#exit.exitStatusOf(thrown);
  }

  /**
   * Marks the program run in this vat as finished: after this, a call of
   * `intrinsics.exit.break(...)` is an error. A host calls this when the
   * program ends, however it ends.
   */
  finish() {
    this.#exit.finish();
  }

  /**
   * Makes an `iota`, with the next sequence number of this vat and no name.
   * This is what `intrinsics.iota()` does, with this vat's intrinsics.
   *
   * @returns {FabricIota} The `iota`.
   */
  makeIota() {
    return this.#iotaFactory.makeIota();
  }

  /**
   * Prepares a parsed expression for evaluation in this vat, with its
   * parameters of evaluation: `FlanRuntime.prepareExpression()`, with this
   * vat's import resolution.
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
   * `FlanRuntime.prepareProgram()`, with this vat's import resolution.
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
   * this vat's import resolution.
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
    return { sources: this.#importSources };
  }

  //
  // Static members
  //

  /** @type {ReadonlyMap<string, BaseFabricValue>} No keyword arguments. */
  static #NO_KEYWORDS = new Map();

  /**
   * Calls a method of a value, as a program's call of it does (`x.m(...)`):
   * for a host which uses the language's objects as a program would, such
   * as `fvi` reading its input with a data format's `read`. The arguments
   * and the result are as the call's in a program; an error is the
   * program's would be, before any of the program's handling (a runtime or
   * syntax error, not an `Error`).
   *
   * @param {BaseFabricValue} receiver The receiver.
   * @param {string} name The method's name.
   * @param {ReadonlyArray<BaseFabricValue>} [args] The positional
   *   arguments; none by default.
   * @param {?ReadonlyMap<string, BaseFabricValue>} [keywords] The keyword
   *   arguments, or `null` (the default) for none.
   * @returns {?BaseFabricValue} The result, or `null` for `void`.
   */
  static callMethod(receiver, name, args = [], keywords = null) {
    return new MethodCaller(name).invoke(
      receiver, args, keywords ?? Vat.#NO_KEYWORDS);
  }

  /**
   * Gets the names a vat's grant has (see {@link #grant}), for a host's
   * import resolution, without making the vat: those of the host's grant,
   * and those the vat adds (`fileSystem` if the resolution has a file
   * opener, and `vats` if it has a vat maker), in the order the vat's
   * grant (a record) has them.
   *
   * @param {ImportSources} imports The host's import resolution, as the
   *   constructor takes it.
   * @returns {Array<string>} The names.
   */
  static grantNamesOf(imports) {
    if (!(imports instanceof ImportSources)) {
      throw FlanArgError.mustBe('imports', 'ImportSources');
    }

    const names = [...imports.grant.keys()];

    for (const name of BuiltIns.VAT_NAMES) {
      if (((name !== 'fileSystem') || (imports.fileOpener !== null))
          && ((name !== 'vats') || (imports.vatMaker !== null))) {
        names.push(name);
      }
    }

    // A record's keys are in order (see `FabricRecord`); these are all
    // ASCII, for which that is the code-unit order `sort()` uses.
    return names.sort();
  }

  /**
   * Gets the problem of an error a host met outside any program's
   * evaluation (one of its own reading, say), as the `Error` a program
   * would have been given for it has it: the system problem's pickle,
   * `core.problem.<name>@1`, its payload a record of the problem's facts;
   * for a syntax error, `NotWellFormed`, of the syntax error's facts. So a
   * host can render it as it renders one which reached it as an `Error`.
   *
   * @param {*} error The error.
   * @returns {?FabricPickle} The problem, or `null` if the error is neither
   *   a syntax error nor a runtime error which is a catalogued problem.
   */
  static problemOf(error) {
    return ErrorValues.problemOfElseNull(error);
  }

  static {
    Object.freeze(this);
  }
}
