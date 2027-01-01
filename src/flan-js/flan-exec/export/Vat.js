import { FabricRecord, IotaFactory } from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { FreeVariables } from '@this/flan-ast';
import { BuiltIns } from '@this/std-builtins';

import { Environment } from '#p/Environment';
import { ErrorValues } from '#p/ErrorValues';
import { FlanModules } from '#p/FlanModules';
import { FlanRuntime } from '#p/FlanRuntime';
import { Frames } from '#p/Frames';
import { IotaPlan } from '#p/IotaPlan';
import { MethodCaller } from '#p/MethodCaller';
import { VatSides } from '#p/VatSides';
import { ImportSources } from '#x/ImportSources';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('@this/data-model').FabricPickle} FabricPickle */
/** @typedef {import('@this/error').FlanError} FlanError */
/** @typedef {import('@this/std-core').FabricBreaker} FabricBreaker */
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
 * A vat, per the manual's page on vats: the place where identity-bearing
 * objects are made, with one thread of control. It has the maker of the `iota`s
 * made in it by evaluation (an {@link IotaFactory}). Expressions that are to
 * share identities are evaluated in environments made from one vat's
 * {@link Vat#globalEnvironment}, which binds no names (a program imports what
 * it uses); an object of one vat means nothing in another.
 *
 * A vat is handed one thing: its host's import resolution (an {@link
 * ImportSources}, as `StandardImports.of()` makes one), which depends on no
 * vat: the `core:` sources, the intrinsics, the host's facilities, and any data
 * or mock entries in `imports.grant` (which is not an import source). From it
 * the vat constructs its own copy of the host's intrinsics, its own exit
 * breaker, and its own built-in objects (`BuiltIns.makeObjects()`), minting
 * every `iota` from its own `IotaFactory` in that order, before any program
 * runs. It adds the `core:` sources written in Flan too, each source's system
 * Flan module evaluated in the vat the first time one of its programs imports
 * the source (or a module imports what the module makes), so that what a module
 * makes is the vat's own, though numbered outside its sequence (see
 * `SystemIotas`); and, in a vat of system Flan (`ImportSources.SYSTEM`), the
 * `sys:` sources, the implementation's internal modules, likewise (which any
 * vat's modules may import).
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

  /** @type {FlanModules} This vat's own of the sources written in Flan. */
  #modules;

  /**
   * Constructs an instance, with nothing yet made in it but what it adds to
   * its host's import resolution.
   *
   * @param {ImportSources} imports The host's import resolution, which
   *   depends on no vat (as `StandardImports.of()` makes one). There is no
   *   default: a vat can resolve only what it is handed. For the least,
   *   `ImportSources.CORE` is the `core:` sources alone, with the standard
   *   intrinsics and no capabilities of the host's, so that the vat's grant
   *   holds nothing. The host's grant cannot collide with any built-in object
   *   made from the resolution's facilities.
   * @param {?IotaFactory} [iotaFactory] The maker of the vat's `iota`s, if
   *   its maker has one for it already (as `VatMaker` does); `null` (the
   *   default) for a new one.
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
    const entries       = [...imports.grant.entries()];
    const facilityNames = BuiltIns.namesOf(imports.facilities);

    for (const name of facilityNames) {
      if (imports.grant.getElseNull(name) !== null) {
        throw FlanArgError.mustBe('imports',
          `ImportSources whose grant lacks \`${name}\` (made from facilities)`);
      }
    }

    // The order in which these are made is that of their numbers: the vat's
    // own copy of the host's intrinsics, whose `iota()` makes this vat's
    // `iota`s, its exit breaker, and the grant's objects.
    const intrinsics = imports.intrinsics.forVat(this.#iotaFactory);

    entries.push(...BuiltIns.makeObjects(
      this.#iotaFactory, imports.facilities));

    const grant = new FabricRecord(entries);

    this.#grant             = grant;
    this.#exit              = /** @type {FabricBreaker} */ (
      intrinsics.vatExit);
    this.#globalEnvironment =
      Environment.fromBindings(new Map(), this.#iotaFactory);
    // Its own of the sources written in Flan, which its programs import
    // from, `sys:` only in a vat of system Flan (the modules import from
    // both, in any vat).
    const modules     = new FlanModules();
    const withModules = imports.withGrant(grant)
      .withIntrinsics(intrinsics)
      .withCoreModules(modules.setOf('core'));

    this.#importSources = imports.isSystem
      ? withModules.withSysModules(modules.setOf('sys'))
      : withModules;
    this.#modules       = modules;

    // Register this vat with cross-vat crossing.
    VatSides.of(this.#iotaFactory).vat = this;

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
   * from its host's facilities (`fileSystem` and `vats`), by name. It is not an
   * import source: a host hands it to the program the vat runs (see the
   * manual's page on `vats`).
   */
  get grant() {
    return this.#grant;
  }

  /**
   * Gets the environment a program is evaluated in: the global environment,
   * with each name the program uses free bound to the member of the vat's
   * grant of that name, if it has one. That is how a program takes its grant.
   * A free name the grant lacks stays unbound.
   *
   * @param {Parameters<typeof FreeVariables.of>[0]} program The program.
   * @param {FabricRecord} [grant] The grant, of this vat's values: by
   *   default, {@link #grant}, what this vat's host grants a program it runs
   *   directly (as `flan` runs its program); or what the maker of a vat with
   *   `vats.make()` grants it (see `VatMaker`).
   * @returns {Environment} The environment.
   */
  environmentFor(program, grant = this.#grant) {
    let env = this.#globalEnvironment;

    for (const name of FreeVariables.of(program)) {
      const value = grant.getElseNull(name);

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
   * Gets the exit status a thrown value gives, if it is what a call of this
   * vat's exit breaker threw (`intrinsics.exit.break(...)`): what a
   * host which runs a program in this vat catches at the program's top, to
   * end the run with that status.
   *
   * @param {*} thrown A value which was thrown.
   * @returns {?number} The status, 0 through 255, or `null` if `thrown` is
   *   not of the exit breaker.
   */
  exitStatusOf(thrown) {
    return this.#exit.exitStatusOf(thrown);
  }

  /**
   * Delivers the messages which wait for supervisors, in this vat and in all
   * those beneath it, now that the program which a host ran in this vat is
   * done. A host calls this if the program ran to its end, before {@link
   * #finish}.
   *
   * @throws {*} What a method of a supervisor of this vat's threw, if that ends
   *   the run: the program is then to be taken as having thrown it.
   */
  deliverMessages() {
    Frames.state.messages?.deliverAfterRun(VatSides.of(this.#iotaFactory));
  }

  /**
   * Marks the program run in this vat as finished: after this, a call of
   * `intrinsics.exit.break(...)` is an error, and no message is delivered to a
   * supervisor of this vat's. A host calls this when the program ends, however
   * it ends.
   */
  finish() {
    this.#exit.finish();
    Frames.state.messages?.endRun(VatSides.of(this.#iotaFactory));
  }

  /**
   * Takes the errors which no call raised and no supervisor handled, for the
   * host to report. They are failures to close files (those of a vat beneath
   * this one which ended by itself, those after the first which a call of
   * `.end()` found, and those of what an entry of a session opened, where the
   * entry was undone), and errors which a method of a supervisor threw. This is
   * for a vat which a host made itself. What it gives is not given again.
   *
   * @returns {Array<FlanError>} The errors, in order.
   */
  takeUnhandledErrors() {
    return VatSides.of(this.#iotaFactory).unhandledErrors.splice(0);
  }

  /**
   * Indicates whether an error which reached this vat's host is of this vat's
   * own code, so that the path in its span is that of one of this vat's
   * sources. An error which a program did not catch may be of another vat's
   * code, whose sources can have the same paths. So a host which has the texts
   * of what it runs in this vat uses them only for an error of this vat's.
   *
   * @param {*} error The error.
   * @returns {boolean} Whether it is.
   */
  hasStackOf(error) {
    const value = (error instanceof FlanRuntimeError) ? error.value : null;

    return (value?.stackVat ?? this.#iotaFactory) === this.#iotaFactory;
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
   * options of evaluation: `FlanRuntime.prepareExpression()`, with this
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
   * this vat, with its options of evaluation:
   * `FlanRuntime.prepareProgram()`, with this vat's import resolution.
   *
   * @param {Parameters<typeof FlanRuntime.prepareProgram>[0]} program The
   *   program.
   * @param {IotaPlan} [iotaPlan] Which `iota`s the objects its code makes get
   *   (`IotaPlan.PROGRAM`, a program's, by default).
   * @returns {PreparedExpression} The program, ready to evaluate.
   */
  prepareProgram(program, iotaPlan = IotaPlan.PROGRAM) {
    return FlanRuntime.prepareProgram(program,
      { ...this.#prepareOptions(), iotaPlan });
  }

  /**
   * Prepares a parsed top-level program for running in this vat, with its
   * options of evaluation: `FlanRuntime.prepareTopLevelProgram()`, with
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
   * Gets the record of what one of the implementation's internal modules
   * exports, evaluated in this vat, for a built-in which is partly written in
   * Flan. No program of this vat can import it, but for one of system Flan.
   *
   * @param {string} name The module's name, of a `sys:` source.
   * @returns {FabricRecord} The record.
   */
  systemModule(name) {
    return /** @type {FabricRecord} */ (
      this.#modules.setOf('sys').recordElseNull(name, null));
  }

  /**
   * @returns {PrepareOptions} The options of evaluation this vat's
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
   * Gets the innermost call into a vat which is being evaluated.
   * Internal: for a tool's `OutputBuffer` only, which has to know in which call
   * each text it holds was printed.
   *
   * @returns {?import('#p/Frames').VatCall} The call, or `null` for none.
   */
  static currentCall() {
    return Frames.state.vatCall;
  }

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
   * and those made from the resolution's facilities, in the order the vat's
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

    const names = new Set(imports.grant.keys());

    for (const name of BuiltIns.namesOf(imports.facilities)) {
      names.add(name);
    }

    // A record's keys are in order (see `FabricRecord`); these are all
    // ASCII, for which that is the code-unit order `sort()` uses.
    return [...names].sort();
  }

  /**
   * Gets the problem of an error which a host encountered outside any program's
   * evaluation (one of its own reading, say): the one which an `Error` made for
   * it for a program would have. That is the system problem's pickle,
   * `core.problem.<name>@1`, its payload a record of the problem's facts; for a
   * syntax error, `NotWellFormed`, of the syntax error's facts. So a host can
   * render it as it renders one which reached it as an `Error`.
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
