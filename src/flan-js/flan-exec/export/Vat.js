import { FabricObject, FabricRecord, IotaFactory } from '@this/data-model';
import { FlanArgError } from '@this/error';
import { BuiltIns } from '@this/std-builtins';
import { FabricBreaker } from '@this/std-core';

import { SysModules } from '#p/SysModules';
import { VatSides } from '#p/VatSides';
import { Environment } from '#x/Environment';
import { FlanRuntime } from '#x/FlanRuntime';
import { ImportSources } from '#x/ImportSources';
import { StandardImports } from '#x/StandardImports';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('@this/std-core').FabricIntrinsics} FabricIntrinsics */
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
 * `iota`s made in it by evaluation (an {@link IotaFactory}). Expressions
 * that are to share identities are evaluated in environments made from one
 * vat's {@link Vat#globalEnvironment}, which binds no names (a program
 * imports what it uses); an object of one vat means nothing in another.
 *
 * A vat is handed one thing: its host's import resolution (an {@link
 * ImportSources}, as `StandardImports.of()` makes one), which depends on no
 * vat: the `core:` sources, the intrinsics, and the host's capabilities as
 * `cap:`. From it the vat makes its own resolution, which its programs are
 * prepared with ({@link #prepareExpression} and the like), by adding to `cap:`
 * what only it can make, the members which mint identities from its own
 * sequence: if the host's resolution has a file opener, `fileSystem`, which
 * wraps it (giving the streams it opens their identities);
 * and, if it has a vat maker, `vats`, which wraps that (giving the vats it
 * makes their identities). An identity-minting capability is in general a host
 * facility (here, the file opener) plus a vat-made wrapper. It adds the
 * `sys:` sources too, the system Flan modules which programs import, each
 * evaluated in the vat the first time one of its programs imports it, so
 * that what a module makes is the vat's own.
 * If the host's `cap:` has an exit breaker, `exit`, the vat's
 * {@link #exitStatusOf} and {@link #finish} are about it.
 */
export class Vat {
  /** @type {IotaFactory} The maker of this vat's `iota`s. */
  #iotaFactory;

  /**
   * @type {Environment} The global environment, which binds no names: the
   * root of the environments evaluation in this vat makes.
   */
  #globalEnvironment;

  /** @type {FabricRecord} What this vat's `cap:` holds. */
  #cap;

  /** @type {?FabricBreaker} The exit breaker, if the vat has one. */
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
   *   intrinsics and no capabilities of the host's, so that the vat's
   *   `cap:` holds nothing. The host's `cap:` cannot hold `fileSystem` or
   *   `vats`, which the vat makes.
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

    const hostCap = imports.recordElseNull(Vat.CAP_SOURCE);
    /** @type {Array<[string, BaseFabricValue]>} */
    const entries = (hostCap === null) ? [] : [...hostCap.entries()];

    for (const [name] of entries) {
      if (BuiltIns.VAT_NAMES.includes(name)) {
        throw FlanArgError.mustBe('imports',
          `ImportSources whose \`cap:\` lacks \`${name}\` (which a vat makes)`);
      }
    }

    entries.push(...BuiltIns.makeVatObjects(
      this.#iotaFactory, imports.fileOpener, imports.vatMaker));

    const cap  = new FabricRecord(entries);
    // Its exit breaker, under whatever name: one a host or a making vat
    // grants it is always a new one, its own.
    const exit = [...cap.values()].find((v) =>
      (v instanceof FabricBreaker) && v.isExit) ?? null;

    this.#cap               = cap;
    this.#exit              = (exit instanceof FabricBreaker) ? exit : null;
    this.#globalEnvironment =
      Environment.fromBindings(new Map(), this.#iotaFactory);
    // Its own copy of the host's intrinsics, whose `iota()` makes this
    // vat's `iota`s.
    this.#importSources     = imports.with(Vat.CAP_SOURCE, cap)
      .withIntrinsics(imports.intrinsics.forVat(this.#iotaFactory))
      .withSysModules(new SysModules(this.#globalEnvironment));

    // This vat as crossing between vats knows it, with the fixed numbers of
    // its own built-in objects its own.
    const side = VatSides.of(this.#iotaFactory);

    side.vat = this;

    for (const value of [...cap.values(), this.#importSources.intrinsics]) {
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
   * programs are prepared with: its host's, with `cap:` holding what the
   * vat adds, and the `sys:` sources.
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
   * Gets one of this vat's capabilities, what its `cap:` holds, by name.
   *
   * @param {string} name The name (`stdout`, `fileSystem`, and so on).
   * @returns {?BaseFabricValue} The value, or `null` if the vat's `cap:`
   *   has none of that name.
   */
  capabilityElseNull(name) {
    return this.#cap.getElseNull(name);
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

  /** @type {string} The import source of a vat's capabilities. */
  static CAP_SOURCE = StandardImports.CAP_SOURCE;

  /**
   * Gets the names a vat's `cap:` binds, for a host's import resolution,
   * without making the vat: those of the host's `cap:`, and those the vat
   * adds (`fileSystem` if the resolution has a file opener, and `vats` if it
   * has a vat maker), in
   * the order the vat's `cap:` (a record) has them.
   *
   * @param {ImportSources} imports The host's import resolution, as the
   *   constructor takes it.
   * @returns {Array<string>} The names.
   */
  static capNamesOf(imports) {
    if (!(imports instanceof ImportSources)) {
      throw FlanArgError.mustBe('imports', 'ImportSources');
    }

    const hostCap = imports.recordElseNull(Vat.CAP_SOURCE);
    const names   = (hostCap === null) ? [] : [...hostCap.keys()];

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

  static {
    Object.freeze(this);
  }
}
