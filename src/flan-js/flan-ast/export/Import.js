import { FabricInstance, FabricRecord } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/**
 * @typedef {{ key: string, name: string }} ImportBinding One name an import
 * binds: `key`, the name of the source's binding, and `name`, the name the
 * import binds it to (the same, unless the import renames it).
 */

/**
 * An import, per the manual's Flan page: `import { <name>, <key>: <name>,
 * ... } from <source>`, which binds each name to the source's binding of its
 * key, as a `const` would, `const <name> = <source>[@<key>]`. It stands only
 * in a block's `imports`, and only in the block of a program's top (the
 * syntax puts imports before any other statement of a program, and nowhere
 * else). Which sources there are, and what each binds, is up to whatever
 * prepares the program for evaluation; a source or a key it does not have is
 * an error then, before anything is evaluated. Make one with {@link
 * Import.of}.
 *
 * A source is written `<scheme>:<path>`, the path possibly empty (a scheme
 * alone, such as `cap:`, names the root of its namespace): `core:base`,
 * `core:dataFormats`, `cap:`, and so on.
 *
 * As a value, it is the instance
 * `core.flan.ast.Import@1 { source, bindings }` (see the manual's page on
 * Flan AST types), whose `source` is a `string` and whose `bindings` is an
 * `array` of records `{ key, name }`, each a `symbol`, at least one, no
 * `name` twice.
 */
export class Import extends FabricInstance {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {string} The source. */
  #source;

  /** @type {ReadonlyArray<ImportBinding>} The bindings, in order. */
  #bindings;

  /**
   * Constructs an instance. Use {@link Import.of} rather than calling this
   * directly.
   *
   * @param {string} source The source, `<scheme>:<path>` (see
   *   {@link Import.isSource}).
   * @param {Array<ImportBinding>} bindings The bindings, in order, at least
   *   one, no name twice.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   */
  constructor(source, bindings, span = null) {
    if (!Import.isSource(source)) {
      throw FlanArgError.mustBe('source',
        'a source, `<scheme>:<path>`, each an identifier or the path empty');
    } else if (!Array.isArray(bindings) || (bindings.length === 0)
        || !bindings.every((b) => (typeof b?.key === 'string')
          && (typeof b?.name === 'string'))) {
      throw FlanArgError.mustBe('bindings',
        'a non-empty Array<{ key: string, name: string }>');
    }

    const names = new Set();

    for (const { name } of bindings) {
      if (names.has(name)) {
        throw FlanArgError.mustBe('bindings', 'without one name twice');
      }
      names.add(name);
    }

    const theBindings = Object.freeze(bindings.map(({ key, name }) =>
      Object.freeze({ key, name })));
    const theSpan     = AstPayload.spanOf(span);

    super(Import.TAG, AstPayload.payload([
      ['bindings', AstPayload.array(theBindings.map(({ key, name }) =>
        new FabricRecord([
          ['key',  AstPayload.symbol(key)],
          ['name', AstPayload.symbol(name)]
        ])))],
      ['source', AstPayload.string(source)]
    ], theSpan));

    this.#source   = source;
    this.#bindings = theBindings;
    this.#span     = theSpan;
  }

  //
  // Instance members
  //

  /**
   * @returns {ReadonlyArray<ImportBinding>} The bindings, in order: each the
   * key of the source's binding and the name it is bound to.
   */
  get bindings() {
    return this.#bindings;
  }

  /** @returns {'import'} The kind of node this is. */
  get kind() {
    return 'import';
  }

  /** @returns {string} The source, `<scheme>:<path>`. */
  get source() {
    return this.#source;
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  //
  // Static members
  //

  /** @type {string} The word which begins an import. */
  static KEYWORD = 'import';

  /** @type {string} The word which comes before an import's source. */
  static FROM_KEYWORD = 'from';

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Import');

  /**
   * @type {RegExp} A source: a scheme, an identifier, then `:`, then a
   * path, an identifier or nothing.
   */
  static #SOURCE_REGEX =
    /^[A-Za-z_$][A-Za-z0-9_$]*:(?:[A-Za-z_$][A-Za-z0-9_$]*)?$/;

  /**
   * Indicates whether a value is a source as an import writes one:
   * `<scheme>:<path>`, the scheme an identifier and the path an identifier or
   * empty.
   *
   * @param {*} value The value.
   * @returns {boolean} `true` iff it is one.
   */
  static isSource(value) {
    return (typeof value === 'string') && Import.#SOURCE_REGEX.test(value);
  }

  /**
   * Makes an instance.
   *
   * @param {string} source The source, `<scheme>:<path>`.
   * @param {Array<ImportBinding>} bindings The bindings, in order, at least
   *   one, no name twice.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {Import} The instance.
   */
  static of(source, bindings, span = null) {
    return new Import(source, bindings, span);
  }

  static {
    Object.freeze(this);
  }
}
