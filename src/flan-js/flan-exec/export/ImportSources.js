import { FabricRecord } from '@this/data-model';
import { FlanArgError } from '@this/error';
import { Import } from '@this/flan-ast';
import { BuiltIns, CoreSources } from '@this/std-builtins';
import { FabricIntrinsics } from '@this/std-core';

import { SYS_FLAN_SOURCES } from '#generated/sys-sources';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/std-builtins').TypeFacilities} TypeFacilities */
/** @typedef {import('@this/std-core').FileOpener} FileOpener */
/**
 * @typedef {{ getElseNull: (key: string) => ?BaseFabricValue }} SourceRecord
 * What a source binds, by name: its `record`, or, for the naked `core:` of
 * a vat, a stand-in for its record, which makes each member written in Flan
 * only when it is looked up (see `FlanModules`).
 */
/**
 * @typedef {{ recordElseNull: (path: string, builtIn: ?FabricRecord) =>
 *   ?SourceRecord }} ModuleSet
 * The sources of a scheme written in Flan as one vat has them: the record
 * of each source which has a module, by its path, given its built-in record
 * if it has one, made the first time it is asked for (and of the naked
 * `core:`, `''`, given the built-in one, whose members are made as they
 * are looked up); `null` for a source with no module (see `FlanModules`).
 */
/**
 * @typedef {{
 *   records: ReadonlyMap<string, FabricRecord>,
 *   intrinsics: FabricIntrinsics,
 *   facilities: TypeFacilities,
 *   coreModules: ?ModuleSet,
 *   sysModules: ?ModuleSet,
 *   system: boolean,
 *   grant: FabricRecord
 * }} ImportSourcesFields
 * What a resolution is made of (see the instance fields).
 */
/** @typedef {import('@this/std-core').VatFacility} VatFacility */

/**
 * An import resolution: the sources a program prepared for evaluation may
 * import from (per the manual's page on imports), and what each binds, a
 * `record` per source, by the source as an import writes it
 * (`<scheme>:<path>`). Every resolution has the built-in `core:` sources
 * (`@this/std-builtins`' `CoreSources`), which hold only values that are the
 * same in every vat, `core:intrinsics` (and the naked `core:`'s `intrinsics`)
 * holding the standard set of intrinsics, `FabricIntrinsics.STANDARD`, whatever
 * the resolution's intrinsics are (`FabricIntrinsics.STANDARD` unless
 * {@link #withIntrinsics} gives others; a vat's own copy, in a vat), which are
 * what a program's `Intrinsics` nodes, and its universal prelude's
 * `intrinsics`, are bound to. The `core:` sources written in Flan, a source's
 * members which its system Flan module exports, are a vat's (see
 * {@link #withCoreModules}): each module is evaluated in the vat which imports
 * its source, so a resolution which depends on no vat has none of them.
 * Whatever makes the resolution gives the other sources, except for the `sys:`
 * sources, the implementation's internal modules. Only a vat of system Flan has
 * those ({@link ImportSources.SYSTEM}, and see {@link #withSysModules}), so
 * that no user program imports them.
 *
 * A resolution depends on no vat: it is what a host hands a vat (see
 * `Vat`), carrying the host's facilities ({@link #facilities}, such as the
 * print sinks of `stdout` and `stderr`, the byte source of `stdin`, the file
 * opener of `fileSystem`, the terminal facility, the vat maker of `vats`, and
 * whether `debugger` is granted) and any data or mock entries in
 * {@link #grant} (`args`, `argv`, `env`, or custom entries). Each vat makes
 * its own built-in capability objects from those facilities, taking ordinary
 * `iota`s from its own `IotaFactory`.
 *
 * {@link ImportSources.CORE} is the resolution of the built-in `core:`
 * sources alone, with the standard intrinsics, which a host hands a vat it
 * makes (and which a system Flan module is prepared with, to be evaluated
 * in any vat); {@link ImportSources.SYSTEM} is the same, of system Flan.
 * Flan is evaluated only in vats: a resolution which no vat has added to
 * has none of the members written in Flan. Instances are immutable; the
 * `with...()` methods make new ones from existing ones.
 */
export class ImportSources {
  /**
   * @type {ReadonlyMap<string, FabricRecord>} The sources other than the
   * `core:` ones, by source.
   */
  #records;

  /** @type {FabricIntrinsics} The intrinsics. */
  #intrinsics;

  /**
   * @type {TypeFacilities} The host's facilities, which each vat makes its
   * built-in grant objects from.
   */
  #facilities;

  /**
   * @type {?ModuleSet} The `core:` modules, as the vat this resolution is
   * of has them, or `null` for none.
   */
  #coreModules;

  /**
   * @type {?ModuleSet} The `sys:` modules, as the vat of system Flan this
   * resolution is of has them, or `null` for none.
   */
  #sysModules;

  /**
   * @type {boolean} Whether this is a resolution of system Flan, of whose
   * vats the `sys:` sources are (see {@link #isSystem}).
   */
  #system;

  /**
   * @type {FabricRecord} The host's grant: what a vat made from this
   * resolution is granted, by name (see {@link #grant}).
   */
  #grant;

  /**
   * Constructs an instance. Use {@link ImportSources.CORE} and the
   * `with...()` methods rather than calling this directly.
   *
   * @param {ImportSourcesFields} fields What it is made of, the `records`
   *   of which this instance takes ownership of.
   */
  constructor(fields) {
    this.#records     = fields.records;
    this.#intrinsics  = fields.intrinsics;
    this.#facilities  = fields.facilities;
    this.#coreModules = fields.coreModules;
    this.#sysModules  = fields.sysModules;
    this.#system      = fields.system;
    this.#grant       = fields.grant;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {FabricRecord} The host's grant: what a vat made from this
   * resolution is granted (its standard streams, its terminal, and the
   * run's inputs, say), by name, which the vat adds what it makes itself
   * to (see `Vat#grant`). It is not an import source: a program gets it only as
   * its vat hands it over (see the manual's page on `vats`).
   */
  get grant() {
    return this.#grant;
  }

  /**
   * @returns {boolean} Internal: for `Vat` only. Whether this is a
   * resolution of system Flan (see {@link ImportSources.SYSTEM}): a vat
   * made of it serves the `sys:` sources, the implementation's internal
   * modules, which a vat of any other resolution never does, so that no
   * user program imports them.
   */
  get isSystem() {
    return this.#system;
  }

  /**
   * @returns {TypeFacilities} Internal: for `Vat` only. The host's
   * facilities, which each vat makes its built-in grant objects from.
   */
  get facilities() {
    return this.#facilities;
  }

  /**
   * @returns {?FileOpener} The host's file opener, which the `fileSystem` a
   * vat makes from this resolution opens files with, or `null` if the host
   * gives none (and so a vat has no `fileSystem`).
   */
  get fileOpener() {
    return this.#facilities.fileSystem;
  }

  /**
   * @returns {?VatFacility} The host's vat maker, which the `vats` a vat makes
   * from this resolution makes vats with, or `null` if the host gives none
   * (and so a vat has no `vats`).
   */
  get vatMaker() {
    return this.#facilities.vats;
  }

  /**
   * @returns {FabricIntrinsics} The intrinsics: what a program's
   * `Intrinsics` nodes, and its universal prelude's `intrinsics`, are bound
   * to (`core:intrinsics` holding the standard set, whatever these are).
   */
  get intrinsics() {
    return this.#intrinsics;
  }

  /**
   * Gets the record of a source: what an import from it binds names from.
   * For every source but the naked `core:` of a vat, it is a `record`
   * (`FabricRecord`); the naked `core:`'s makes each of its members written
   * in Flan only when it is looked up, so that an import from it evaluates
   * only the modules of the names it imports.
   *
   * @param {string} source The source, `<scheme>:<path>`.
   * @returns {?SourceRecord} The record, or `null` if this resolution has
   *   no such source.
   */
  recordElseNull(source) {
    const colonAt = source.indexOf(':');
    const scheme  = source.slice(0, colonAt);
    const path    = source.slice(colonAt + 1);

    switch (scheme) {
      case CoreSources.SCHEME: {
        const builtIn =
          CoreSources.recordElseNull(path, FabricIntrinsics.STANDARD);

        return this.#coreModules?.recordElseNull(path, builtIn) ?? builtIn;
      }

      case ImportSources.SYS_SCHEME: {
        // There is no naked `sys:`: each module is a source of its own.
        return (path === '')
          ? null
          : (this.#sysModules?.recordElseNull(path, null) ?? null);
      }

      default: {
        return this.#records.get(source) ?? null;
      }
    }
  }

  /**
   * Makes a resolution like this one, with the given source added (or
   * replacing one of the same name). A `core:` or `sys:` source cannot be
   * given: those are the system's (but see {@link #withIntrinsics} and
   * {@link #withCoreModules}).
   *
   * @param {string} source The source, `<scheme>:<path>`.
   * @param {FabricRecord} record What it binds, by name.
   * @returns {ImportSources} The new resolution.
   */
  with(source, record) {
    return this.withAll([[source, record]]);
  }

  /**
   * Makes a resolution like this one, with each of the given sources added, as
   * {@link #with} adds one.
   *
   * @param {Iterable<[string, FabricRecord]>} added Each source, and what it
   *   binds, by name; a later one of a source replaces an earlier one.
   * @returns {ImportSources} The new resolution.
   */
  withAll(added) {
    const records = new Map(this.#records);

    for (const [source, record] of added) {
      if (!Import.isSource(source)
          || source.startsWith(`${CoreSources.SCHEME}:`)
          || source.startsWith(`${ImportSources.SYS_SCHEME}:`)) {
        throw FlanArgError.mustBe('source',
          'a source, `<scheme>:<path>`, not of the `core:` or `sys:` scheme');
      } else if (!(record instanceof FabricRecord)) {
        throw FlanArgError.mustBe('record', 'FabricRecord');
      }

      records.set(source, record);
    }

    return this.#with({ records });
  }

  /**
   * Internal: for `StandardImports` only. Makes a resolution like this one,
   * with the given validated host facilities.
   *
   * @param {TypeFacilities} facilities The validated host facilities (see
   *   `BuiltIns.facilitiesOf()`).
   * @returns {ImportSources} The new resolution.
   */
  withFacilities(facilities) {
    return this.#with({ facilities });
  }

  /**
   * Makes a resolution like this one, with the given file opener: the
   * host's capability to open files, which the `fileSystem` of a vat made
   * from the resolution wraps (the vat giving the streams it opens their
   * identities).
   *
   * @param {?FileOpener} fileOpener The file opener, or `null` for none.
   * @returns {ImportSources} The new resolution.
   */
  withFileOpener(fileOpener) {
    if ((fileOpener !== null)
        && ((typeof fileOpener !== 'object')
          || (typeof fileOpener.openSource !== 'function')
          || (typeof fileOpener.openOutput !== 'function')
          || (typeof fileOpener.kindOf !== 'function'))) {
      throw FlanArgError.mustBe('fileOpener', 'FileOpener|null');
    }

    return this.#with({
      facilities: Object.freeze({ ...this.#facilities, fileSystem: fileOpener })
    });
  }

  /**
   * Makes a resolution like this one, with the given vat maker, which a
   * vat's `vats` makes vats with: the capability to make vats, a vat's own
   * `vats`, is granted by giving one.
   *
   * @param {?VatFacility} vatMaker The vat maker, or `null` for none.
   * @returns {ImportSources} The resolution.
   */
  withVatMaker(vatMaker) {
    if ((vatMaker !== null) && (typeof vatMaker?.make !== 'function')) {
      throw FlanArgError.mustBe('vatMaker', 'VatFacility|null');
    }

    return this.#with({
      facilities: Object.freeze({ ...this.#facilities, vats: vatMaker })
    });
  }

  /**
   * Makes a resolution like this one, with the given intrinsics: what a
   * program's `Intrinsics` nodes, and its universal prelude's `intrinsics`,
   * are bound to.
   *
   * @param {FabricIntrinsics} intrinsics The intrinsics.
   * @returns {ImportSources} The new resolution.
   */
  withIntrinsics(intrinsics) {
    if (!(intrinsics instanceof FabricIntrinsics)) {
      throw FlanArgError.mustBe('intrinsics', 'FabricIntrinsics');
    }

    return this.#with({ intrinsics });
  }

  /**
   * Internal: for `Vat` only. Makes a resolution like this one, with the
   * given `core:` modules: a vat gives its own, which evaluates each module
   * in the vat the first time one of its programs imports its source.
   *
   * @param {?ModuleSet} coreModules The modules, or `null` for none.
   * @returns {ImportSources} The new resolution.
   */
  withCoreModules(coreModules) {
    if ((coreModules !== null)
        && (typeof coreModules?.recordElseNull !== 'function')) {
      throw FlanArgError.mustBe('coreModules', 'ModuleSet|null');
    }

    return this.#with({ coreModules });
  }

  /**
   * Internal: for `Vat` only. Makes a resolution like this one, with the
   * given `sys:` modules: a vat of system Flan gives its own, which
   * evaluates each module in the vat the first time one of its programs
   * imports it. Only a resolution of system Flan (see {@link #isSystem})
   * may have them.
   *
   * @param {?ModuleSet} sysModules The modules, or `null` for none.
   * @returns {ImportSources} The new resolution.
   */
  withSysModules(sysModules) {
    if ((sysModules !== null)
        && (typeof sysModules?.recordElseNull !== 'function')) {
      throw FlanArgError.mustBe('sysModules', 'ModuleSet|null');
    } else if ((sysModules !== null) && !this.#system) {
      throw FlanArgError.mustBe('this', 'a resolution of system Flan');
    }

    return this.#with({ sysModules });
  }


  /**
   * Makes a resolution like this one, with the given grant: what a vat made
   * from it is granted, by name (see {@link #grant}).
   *
   * @param {FabricRecord} grant The grant.
   * @returns {ImportSources} The new resolution.
   */
  withGrant(grant) {
    if (!(grant instanceof FabricRecord)) {
      throw FlanArgError.mustBe('grant', 'FabricRecord');
    }

    return this.#with({ grant });
  }

  /**
   * Makes a resolution like this one, with the given fields changed.
   *
   * @param {Partial<ImportSourcesFields>} changes The changes.
   * @returns {ImportSources} The new resolution.
   */
  #with(changes) {
    return new ImportSources({
      records:     this.#records,
      intrinsics:  this.#intrinsics,
      facilities:  this.#facilities,
      coreModules: this.#coreModules,
      sysModules:  this.#sysModules,
      system:      this.#system,
      grant:       this.#grant,
      ...changes
    });
  }

  //
  // Static members
  //

  /**
   * @type {string} Internal: for `@this/flan-system` only. The scheme of
   * the implementation's internal modules, which only system Flan imports
   * from.
   */
  static SYS_SCHEME = 'sys';

  /** @type {FabricRecord} An empty grant. */
  static #EMPTY_GRANT = new FabricRecord([]);

  /**
   * @type {ImportSources} The `core:` sources alone, with the standard
   * intrinsics and no file opener.
   */
  static CORE = new ImportSources({
    records:     new Map(),
    intrinsics:  FabricIntrinsics.STANDARD,
    facilities:  BuiltIns.NO_FACILITIES,
    coreModules: null,
    sysModules:  null,
    system:      false,
    grant:       ImportSources.#EMPTY_GRANT
  });

  /**
   * @type {ImportSources} Internal: for `@this/flan-system` only, never for
   * a host. The resolution of system Flan: the `core:` sources alone, as
   * {@link ImportSources.CORE}, and, in a vat made of it, the `sys:` sources
   * too, the implementation's internal modules. Only the implementation's
   * own code makes vats of it (see `VatMaker.SYSTEM`).
   */
  static SYSTEM = ImportSources.CORE.#with({ system: true });

  /**
   * @returns {ReadonlyArray<string>} Internal: for `@this/flan-system`
   * only. The names of the `sys:` sources, the implementation's internal
   * modules, in order.
   */
  static get SYS_NAMES() {
    return Object.freeze(Object.keys(SYS_FLAN_SOURCES).sort());
  }

  static {
    Object.freeze(this);
  }
}
