import { FabricPickle, FabricRecord } from '@this/data-model';
import { FlanArgError } from '@this/error';
import { IdentifierUtil } from '@this/text-syntax';

import { AstPayload } from '#p/AstPayload';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/**
 * @typedef {{ key: string, name: string }} ImportBinding One name an import
 * binds: `key`, the name of the source's binding, and `name`, the name the
 * import binds it to (the same, unless the import renames it).
 */

/**
 * An import, per the manual's page on imports:
 * `import { <name>, <key>: <name>, ... } from <source>`, which binds each name
 * to the source's binding of its key, as a `const` would,
 * `const <name> = <source>[@<key>]`; or a namespace import,
 * `import <namespace> from <source>`, each of whose references
 * `<namespace>.<key>` is a binding of the import, of the key, under a name of
 * its own (the parser's is `<namespace>.<key>`), so that a namespace import
 * binds only the keys a program uses, and nothing binds the namespace's name:
 * it is not a value. An import stands only in a `Program`'s `imports` (the
 * syntax puts imports before any other statement of a program, and nowhere
 * else). Which sources there are, and what each binds, is up to whatever
 * prepares the program for evaluation; a source or a key it does not have is an
 * error then, before anything is evaluated. Make one with {@link Import.of} or
 * {@link Import.namespaceOf}.
 *
 * A source is written `<scheme>:<path>`, the path being identifiers joined by
 * `.`, or possibly empty (a scheme alone, such as `core:`, names the root of
 * its namespace): `core:base`, `project:parser.tokenizer`, `core:`, and so on.
 * With the schemes of a program's own modules, `project:`, `module:`, and
 * `this:`, the path is never empty.
 *
 * As a value, it is the pickle
 * `core.flan.ast.Import@1 { source, namespace?, bindings? }` (see the
 * manual's page on Flan AST types), whose `source` is a `string`, whose
 * `namespace` (a namespace import's alone) is a `symbol`, and whose
 * `bindings` is an `array` of records `{ key, name }`, each a `symbol`, no
 * `name` twice: at least one, except for a namespace import, which has the
 * field only if it has some.
 */
export class Import extends FabricPickle {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {string} The source. */
  #source;

  /** @type {ReadonlyArray<ImportBinding>} The bindings, in order. */
  #bindings;

  /**
   * @type {?string} The namespace's name, or `null` if this is not a namespace
   * import.
   */
  #namespace;

  /**
   * Constructs an instance. Use {@link Import.of} rather than calling this
   * directly.
   *
   * @param {string} source The source, `<scheme>:<path>` (see
   *   {@link Import.isSource}).
   * @param {Array<ImportBinding>} bindings The bindings, in order, no name
   *   twice: at least one, unless this is a namespace import.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {?string} [namespace] The namespace's name, for a namespace
   *   import, or `null` (the default) for an import of names.
   */
  constructor(source, bindings, span = null, namespace = null) {
    if (!Import.isSource(source)) {
      throw FlanArgError.mustBe('source',
        'a source, `<scheme>:<path>` (see `Import.isSource()`)');
    } else if ((namespace !== null) && (typeof namespace !== 'string')) {
      throw FlanArgError.mustBe('namespace', 'a string, or `null`');
    } else if (!Array.isArray(bindings)
        || ((bindings.length === 0) && (namespace === null))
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

    /** @type {Array<[string, *]>} */
    const fields = [];

    if (theBindings.length !== 0) {
      fields.push(['bindings', AstPayload.array(theBindings.map(
        ({ key, name }) => new FabricRecord([
          ['key',  AstPayload.symbol(key)],
          ['name', AstPayload.symbol(name)]
        ])))]);
    }

    if (namespace !== null) {
      fields.push(['namespace', AstPayload.symbol(namespace)]);
    }

    fields.push(['source', AstPayload.string(source)]);

    super(Import.TAG, AstPayload.payload(fields, theSpan));

    this.#source    = source;
    this.#bindings  = theBindings;
    this.#namespace = namespace;
    this.#span      = theSpan;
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

  /**
   * @returns {?string} The namespace's name, for a namespace import, or
   * `null` for an import of names.
   */
  get namespace() {
    return this.#namespace;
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
   * @type {ReadonlyArray<string>} The schemes of a program's own modules, a
   * source of which always has a path: `project:`, for a module by its whole
   * name; `module:`, for one by its name in the module which the importing file
   * is in; and `this:`, for one by its name in the directory which that is in.
   */
  static #MODULE_SCHEMES = Object.freeze(['project', 'module', 'this']);

  /**
   * @type {RegExp} A source: a scheme, an identifier, then `:`, then a
   * path, identifiers joined by `.`, or nothing.
   */
  static #SOURCE_REGEX = new RegExp(
    '^<id>:(?:<id>(?:[.]<id>)*)?$'.replaceAll('<id>', IdentifierUtil.PATTERN));

  /**
   * Indicates whether a scheme is one of a program's own modules, a source of
   * which always has a path: `project`, `module`, or `this`.
   *
   * @param {string} scheme The scheme.
   * @returns {boolean} `true` iff it is.
   */
  static isModuleScheme(scheme) {
    return Import.#MODULE_SCHEMES.includes(scheme);
  }

  /**
   * Indicates whether a value is a source as an import writes one:
   * `<scheme>:<path>`, the scheme an identifier and the path identifiers joined
   * by `.`, or empty, but for the schemes which need one (see {@link
   * #isModuleScheme}).
   *
   * @param {*} value The value.
   * @returns {boolean} `true` iff it is one.
   */
  static isSource(value) {
    return (typeof value === 'string') && Import.#SOURCE_REGEX.test(value)
      && !(value.endsWith(':') && Import.isModuleScheme(value.slice(0, -1)));
  }

  /**
   * Makes a pickle.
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

  /**
   * Makes a namespace import.
   *
   * @param {string} source The source, `<scheme>:<path>`.
   * @param {string} namespace The namespace's name.
   * @param {Array<ImportBinding>} [bindings] The bindings its references
   *   make, in order, possibly none (the default), no name twice.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @returns {Import} The instance.
   */
  static namespaceOf(source, namespace, bindings = [], span = null) {
    return new Import(source, bindings, span, namespace);
  }

  static {
    Object.freeze(this);
  }
}
