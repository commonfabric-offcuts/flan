import { FabricRecord } from '@this/data-model';
import { FlanArgError } from '@this/error';
import { Import } from '@this/flan-ast';
import { CoreSources } from '@this/std-builtins';
import { FabricIntrinsics } from '@this/std-core';

/** @typedef {import('@this/std-core').FileOpener} FileOpener */
/** @typedef {import('@this/std-core').VatFacility} VatFacility */

/**
 * An import resolution: the sources a program prepared for evaluation may
 * import from (per the manual's Flan page on `import`), and what each binds,
 * a `record` per source, by the source as an import writes it
 * (`<scheme>:<path>`). Every resolution has the `core:` sources
 * (`@this/std-builtins`' `CoreSources`), which hold only values that are
 * the same in every vat, `core:intrinsics` (and the naked `core:`'s
 * `intrinsics`) holding the resolution's intrinsics
 * (`FabricIntrinsics.STANDARD` unless {@link #withIntrinsics} says
 * otherwise), which are also what a program's `Intrinsics` nodes are bound
 * to. The other sources are what whatever makes the resolution gives, such
 * as a host's capabilities as `cap:`.
 *
 * A resolution depends on no vat: it is what a host hands a vat (see
 * `Vat`), which makes its own resolution from it by adding to `cap:` what
 * only the vat can make, the members which mint identities from its own
 * sequence. For those whose identities come from a capability of the host's,
 * a resolution also carries the host's facility, which the vat wraps: the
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
   */
  constructor(records, intrinsics, fileOpener, vatMaker = null) {
    this.#records    = records;
    this.#intrinsics = intrinsics;
    this.#fileOpener = fileOpener;
    this.#vatMaker   = vatMaker;
    Object.freeze(this);
  }

  //
  // Instance members
  //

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
   * @returns {FabricIntrinsics} The intrinsics: what `core:intrinsics`
   * holds, and what a program's `Intrinsics` nodes are bound to.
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

    return (scheme === CoreSources.SCHEME)
      ? CoreSources.recordElseNull(source.slice(colonAt + 1), this.#intrinsics)
      : (this.#records.get(source) ?? null);
  }

  /**
   * Makes a resolution like this one, with the given source added (or
   * replacing one of the same name). A `core:` source cannot be given:
   * those are the system's (but see {@link #withIntrinsics}).
   *
   * @param {string} source The source, `<scheme>:<path>`.
   * @param {FabricRecord} record What it binds, by name.
   * @returns {ImportSources} The new resolution.
   */
  with(source, record) {
    if (!Import.isSource(source)
        || source.startsWith(`${CoreSources.SCHEME}:`)) {
      throw FlanArgError.mustBe('source',
        'a source, `<scheme>:<path>`, not of the `core:` scheme');
    } else if (!(record instanceof FabricRecord)) {
      throw FlanArgError.mustBe('record', 'FabricRecord');
    }

    const records = new Map(this.#records);

    records.set(source, record);
    return new ImportSources(records, this.#intrinsics, this.#fileOpener,
      this.#vatMaker);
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
      this.#vatMaker);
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
      this.#fileOpener, vatMaker);
  }

  /**
   * Makes a resolution like this one, with the given intrinsics: what
   * `core:intrinsics` holds, and what a program's `Intrinsics` nodes are
   * bound to.
   *
   * @param {FabricIntrinsics} intrinsics The intrinsics.
   * @returns {ImportSources} The new resolution.
   */
  withIntrinsics(intrinsics) {
    if (!(intrinsics instanceof FabricIntrinsics)) {
      throw FlanArgError.mustBe('intrinsics', 'FabricIntrinsics');
    }

    return new ImportSources(this.#records, intrinsics, this.#fileOpener,
      this.#vatMaker);
  }

  //
  // Static members
  //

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
