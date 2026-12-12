import { FabricRecord } from '@this/data-model';
import { FlanArgError } from '@this/error';
import { Import } from '@this/flan-ast';
import { CoreSources } from '@this/std-builtins';
import { FabricIntrinsics } from '@this/std-core';

/** @typedef {import('@this/std-core').FileOpener} FileOpener */
/**
 * @typedef {{ recordElseNull: (name: string) => ?FabricRecord }} SysModuleSet
 * The `sys:` modules as one vat has them: the record of each, by its name,
 * made the first time it is asked for (see `SysModules`).
 */
/** @typedef {import('@this/std-core').VatFacility} VatFacility */

/**
 * An import resolution: the sources a program prepared for evaluation may
 * import from (per the manual's Flan page on `import`), and what each binds,
 * a `record` per source, by the source as an import writes it
 * (`<scheme>:<path>`). Every resolution has the `core:` sources
 * (`@this/std-builtins`' `CoreSources`), which hold only values that are
 * the same in every vat, `core:intrinsics` (and the naked `core:`'s
 * `intrinsics`) holding the standard set of intrinsics,
 * `FabricIntrinsics.STANDARD`, whatever the resolution's intrinsics are
 * (`FabricIntrinsics.STANDARD` unless {@link #withIntrinsics} says
 * otherwise; a vat's own copy, in a vat), which are what a program's
 * `Intrinsics` nodes, and its universal prelude's `intrinsics`, are bound
 * to. The other sources are what whatever makes the resolution gives, but
 * for the `sys:` sources, the
 * system Flan modules which programs import, which a vat adds (see
 * {@link #withSysModules}): each module is evaluated in the vat which
 * imports it, so a resolution which depends on no vat has none.
 *
 * A resolution depends on no vat: it is what a host hands a vat (see
 * `Vat`), with the host's grant ({@link #grant}), which is no source: the
 * vat adds to it what only the vat can make, the members which mint
 * identities from its own sequence. For those whose identities come from a
 * capability of the host's, a resolution also carries the host's facility,
 * which the vat wraps: the
 * file opener ({@link #fileOpener}) the vat's `fileSystem` opens files
 * with, and the vat maker ({@link #vatMaker}) its `vats` makes vats with.
 *
 * {@link ImportSources.CORE} is the resolution of the `core:` sources alone,
 * with the standard intrinsics, which a program prepared outside a vat (and
 * a system Flan module) gets. Instances are immutable; the `with...()`
 * methods make new ones from existing ones.
 */
export class ImportSources {
  /**
   * @type {ReadonlyMap<string, FabricRecord>} The sources other than the
   * `core:` ones, by source.
   */
  #records;

  /** @type {FabricIntrinsics} The intrinsics. */
  #intrinsics;

  /** @type {?FileOpener} The host's file opener, or `null` for none. */
  #fileOpener;

  /** @type {?VatFacility} The host's vat maker, or `null` for none. */
  #vatMaker;

  /**
   * @type {?SysModuleSet} The `sys:` modules, as the vat this resolution is
   * of has them, or `null` for none.
   */
  #sysModules;

  /**
   * @type {FabricRecord} The host's grant: what a vat made from this
   * resolution is granted, by name (see {@link #grant}).
   */
  #grant;

  /**
   * Constructs an instance. Use {@link ImportSources.CORE} and the
   * `with...()` methods rather than calling this directly.
   *
   * @param {ReadonlyMap<string, FabricRecord>} records The sources other than
   *   the `core:` ones, by source, which this instance takes ownership of.
   * @param {FabricIntrinsics} intrinsics The intrinsics.
   * @param {?FileOpener} fileOpener The host's file opener, or `null` for
   *   none.
   * @param {?VatFacility} [vatMaker] The host's vat maker, or `null` (the
   *   default) for none.
   * @param {?SysModuleSet} [sysModules] The `sys:` modules, or `null` (the
   *   default) for none.
   * @param {FabricRecord} [grant] The host's grant (an empty record by
   *   default).
   */
  constructor(records, intrinsics, fileOpener, vatMaker = null,
      sysModules = null, grant = ImportSources.#EMPTY_GRANT) {
    this.#records    = records;
    this.#intrinsics = intrinsics;
    this.#fileOpener = fileOpener;
    this.#vatMaker   = vatMaker;
    this.#sysModules = sysModules;
    this.#grant      = grant;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {FabricRecord} The host's grant: what a vat made from this
   * resolution is granted (its standard streams, its terminal, and the
   * run's inputs, say), by name, which the vat adds what it makes itself
   * to (see `Vat#grant`). It is no import source: a program gets it only as
   * its vat hands it over (see the manual's page on `vats`).
   */
  get grant() {
    return this.#grant;
  }

  /**
   * @returns {?FileOpener} The host's file opener, which the `fileSystem` a
   * vat makes from this resolution opens files with, or `null` if the host
   * gives none (and so a vat has no `fileSystem`).
   */
  get fileOpener() {
    return this.#fileOpener;
  }

  /**
   * @returns {?VatFacility} The host's vat maker, which the `vats` a vat makes
   * from this resolution makes vats with, or `null` if the host gives none
   * (and so a vat has no `vats`).
   */
  get vatMaker() {
    return this.#vatMaker;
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
   *
   * @param {string} source The source, `<scheme>:<path>`.
   * @returns {?FabricRecord} The record, or `null` if this resolution has no
   *   such source.
   */
  recordElseNull(source) {
    const colonAt = source.indexOf(':');
    const scheme  = source.slice(0, colonAt);
    const path    = source.slice(colonAt + 1);

    switch (scheme) {
      case CoreSources.SCHEME: {
        return CoreSources.recordElseNull(path, FabricIntrinsics.STANDARD);
      }

      case ImportSources.SYS_SCHEME: {
        // There is no naked `sys:`: each module is a source of its own.
        return (path === '')
          ? null
          : (this.#sysModules?.recordElseNull(path) ?? null);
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
   * {@link #withSysModules}).
   *
   * @param {string} source The source, `<scheme>:<path>`.
   * @param {FabricRecord} record What it binds, by name.
   * @returns {ImportSources} The new resolution.
   */
  with(source, record) {
    if (!Import.isSource(source)
        || source.startsWith(`${CoreSources.SCHEME}:`)
        || source.startsWith(`${ImportSources.SYS_SCHEME}:`)) {
      throw FlanArgError.mustBe('source',
        'a source, `<scheme>:<path>`, not of the `core:` or `sys:` scheme');
    } else if (!(record instanceof FabricRecord)) {
      throw FlanArgError.mustBe('record', 'FabricRecord');
    }

    const records = new Map(this.#records);

    records.set(source, record);
    return new ImportSources(records, this.#intrinsics, this.#fileOpener,
      this.#vatMaker, this.#sysModules, this.#grant);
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
          || (typeof fileOpener.openOutput !== 'function'))) {
      throw FlanArgError.mustBe('fileOpener', 'FileOpener|null');
    }

    return new ImportSources(this.#records, this.#intrinsics, fileOpener,
      this.#vatMaker, this.#sysModules, this.#grant);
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

    return new ImportSources(this.#records, this.#intrinsics,
      this.#fileOpener, vatMaker, this.#sysModules, this.#grant);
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

    return new ImportSources(this.#records, intrinsics, this.#fileOpener,
      this.#vatMaker, this.#sysModules, this.#grant);
  }

  /**
   * Makes a resolution like this one, with the given `sys:` modules: a vat
   * gives its own, which evaluates each module in the vat the first time
   * one of its programs imports it.
   *
   * @param {?SysModuleSet} sysModules The modules, or `null` for none.
   * @returns {ImportSources} The new resolution.
   */
  withSysModules(sysModules) {
    if ((sysModules !== null)
        && (typeof sysModules?.recordElseNull !== 'function')) {
      throw FlanArgError.mustBe('sysModules', 'SysModuleSet|null');
    }

    return new ImportSources(this.#records, this.#intrinsics,
      this.#fileOpener, this.#vatMaker, sysModules, this.#grant);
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

    return new ImportSources(this.#records, this.#intrinsics,
      this.#fileOpener, this.#vatMaker, this.#sysModules, grant);
  }

  //
  // Static members
  //

  /** @type {string} The scheme of the system Flan modules' sources. */
  static SYS_SCHEME = 'sys';

  /** @type {FabricRecord} An empty grant. */
  static #EMPTY_GRANT = new FabricRecord([]);

  /**
   * @type {ImportSources} The `core:` sources alone, with the standard
   * intrinsics and no file opener.
   */
  static CORE =
    new ImportSources(new Map(), FabricIntrinsics.STANDARD, null);

  static {
    Object.freeze(this);
  }
}
