import { FabricRecord } from '@this/data-model';
import { FlanArgError } from '@this/error';
import { Import } from '@this/flan-ast';
import { CoreSources } from '@this/std-builtins';

/** @typedef {import('@this/std-core').FabricIntrinsics} FabricIntrinsics */

/**
 * The sources a program prepared for evaluation may import from (per the
 * manual's Flan page on `import`), and what each binds: a `record` per
 * source, by the source as an import writes it (`<scheme>:<path>`). Every
 * set has the `core:` sources (`@this/std-builtins`' `CoreSources`), which
 * hold only values that are the same in every vat; the others are what
 * whatever prepares the program gives, such as a vat's capabilities as
 * `cap:`. {@link ImportSources.CORE} is the set of the `core:` sources
 * alone, which a program prepared outside a vat (and a system Flan module)
 * gets. Instances are immutable; {@link #with} makes a new one from an
 * existing one.
 */
export class ImportSources {
  /**
   * @type {ReadonlyMap<string, FabricRecord>} The sources other than the
   * `core:` ones, by source.
   */
  #records;

  /**
   * Constructs an instance. Use {@link ImportSources.CORE} and
   * {@link #with} rather than calling this directly.
   *
   * @param {ReadonlyMap<string, FabricRecord>} records The sources other than
   *   the `core:` ones, by source, which this instance takes ownership of.
   */
  constructor(records) {
    this.#records = records;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Gets the record of a source: what an import from it binds names from.
   *
   * @param {string} source The source, `<scheme>:<path>`.
   * @param {FabricIntrinsics} intrinsics The intrinsics the program is
   *   prepared with, which `core:intrinsics` holds.
   * @returns {?FabricRecord} The record, or `null` if this set has no such
   *   source.
   */
  recordElseNull(source, intrinsics) {
    const colonAt = source.indexOf(':');
    const scheme  = source.slice(0, colonAt);

    return (scheme === CoreSources.SCHEME)
      ? CoreSources.recordElseNull(source.slice(colonAt + 1), intrinsics)
      : (this.#records.get(source) ?? null);
  }

  /**
   * Makes a set like this one, with the given source added (or replacing
   * one of the same name). A `core:` source cannot be given: those are the
   * system's.
   *
   * @param {string} source The source, `<scheme>:<path>`.
   * @param {FabricRecord} record What it binds, by name.
   * @returns {ImportSources} The new set.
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
    return new ImportSources(records);
  }

  //
  // Static members
  //

  /** @type {ImportSources} The `core:` sources alone. */
  static CORE = new ImportSources(new Map());

  static {
    Object.freeze(this);
  }
}
