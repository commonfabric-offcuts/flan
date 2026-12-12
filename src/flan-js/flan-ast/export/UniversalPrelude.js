import { Import } from '#x/Import';

/**
 * The universal prelude: the imports every program has without writing
 * them, whatever runs it (see the manual's imports page): the bases of the
 * class tree (`Any`, `Value`, `Object`), the classes of the data types,
 * and `Error` and `Function`, from `core:base`, by their names. A parse
 * of a program gives the program these imports first, before any other
 * prelude's and its own, as `FlanParser` does; and reading a program from
 * data supplies those its body uses free (see `AstReader`). Like every
 * prelude's, they are the program's imports, immutable: the program may
 * not declare one of their names again at its top (that is the usual
 * error, with nothing renamed), and its AST has the ones it uses.
 */
export class UniversalPrelude {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {string} The source the names are imported from. */
  static SOURCE = 'core:base';

  /**
   * @type {ReadonlyArray<string>} The names, in order: the bases of the
   * class tree, the classes of the data types, and `Error` and `Function`.
   */
  static NAMES = Object.freeze([
    'Any', 'Value', 'Object',
    'Array', 'Blob', 'Boolean', 'Float', 'Hash', 'Int', 'Message', 'Null',
    'Pickle', 'Quant', 'Record', 'String', 'Symbol', 'Undefined',
    'Error', 'Function'
  ]);

  /** @type {Set<string>} The names, as a set. */
  static #NAME_SET = new Set(UniversalPrelude.NAMES);

  /**
   * @type {ReadonlyArray<Import>} The imports, as a parse takes them as a
   * prelude: one import of every name, without a span, since no program
   * writes it.
   */
  static IMPORTS = Object.freeze([
    Import.of(UniversalPrelude.SOURCE,
      UniversalPrelude.NAMES.map((name) => ({ key: name, name })))
  ]);

  /**
   * Indicates whether a name is one of the universal prelude's.
   *
   * @param {string} name The name.
   * @returns {boolean} `true` if it is one.
   */
  static has(name) {
    return UniversalPrelude.#NAME_SET.has(name);
  }

  /**
   * Gets the import of those of the universal prelude's names which a
   * program uses, for a program from data: of the names given (the ones
   * its body refers to free), those which are the prelude's and which no
   * name already declared (by the program's own imports) takes, in the
   * prelude's order.
   *
   * @param {Iterable<string>} used The names the program's body uses free.
   * @param {Set<string>} declared The names the program's own
   *   imports declare.
   * @returns {?Import} The import, or `null` if it would bind no name.
   */
  static importOfUsed(used, declared) {
    const usedSet = new Set(used);
    const names   = UniversalPrelude.NAMES.filter(
      (name) => usedSet.has(name) && !declared.has(name));

    return (names.length === 0)
      ? null
      : Import.of(UniversalPrelude.SOURCE,
        names.map((name) => ({ key: name, name })));
  }

  static {
    Object.freeze(this);
  }
}
