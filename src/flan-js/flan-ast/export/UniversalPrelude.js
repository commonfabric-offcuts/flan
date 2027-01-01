import { Import } from '#x/Import';

/**
 * The universal prelude: the names every program has without writing
 * them, whatever runs it (see the manual's imports page). Most are
 * imports: the bases of the class tree (`Any`, `Value`, `Object`), the
 * classes of the data types, and `Error` and `Function`, from `core:base`,
 * by their names. A parse of a program gives the program these imports
 * first, before any other prelude's and its own, as `FlanParser` does; and
 * reading a program from data supplies those its body uses free (see
 * `AstReader`). The other is `intrinsics`, which is not an import: it is bound
 * directly to the intrinsics the program is prepared with, a vat's own in a vat
 * (whose `iota()` makes that vat's `iota`s), around the program's body (see
 * `Translator`), so that no `core:` source holds anything of a vat's. Like
 * every prelude's, the names are immutable: the program may not declare one
 * again at its top (that is the usual error, with nothing renamed), and its AST
 * has the imports it uses.
 */
export class UniversalPrelude {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {string} The source the classes are imported from. */
  static SOURCE = 'core:base';

  /**
   * @type {string} The name of the intrinsics, which the prelude binds
   * without an import.
   */
  static INTRINSICS_NAME = 'intrinsics';

  /**
   * @type {ReadonlyArray<string>} The names from {@link #SOURCE}, in order:
   * the bases of the class tree, the classes of the data types, and `Error`
   * and `Function`.
   */
  static CLASS_NAMES = Object.freeze([
    'Any', 'Value', 'Object',
    'Array', 'Blob', 'Boolean', 'Char', 'Float', 'Hash', 'Int', 'Message',
    'Null', 'Pickle', 'Quant', 'Record', 'String', 'Symbol', 'Undefined',
    'Error', 'Function'
  ]);

  /**
   * @type {ReadonlyArray<string>} Every name, in order: the classes, then
   * `intrinsics`.
   */
  static NAMES = Object.freeze(
    [...UniversalPrelude.CLASS_NAMES, UniversalPrelude.INTRINSICS_NAME]);

  /** @type {Set<string>} The names, as a set. */
  static #NAME_SET = new Set(UniversalPrelude.NAMES);

  /**
   * @type {ReadonlyArray<Import>} The imports, as a parse takes them as a
   * prelude: one import of every class, without a span, since no program
   * writes it.
   */
  static IMPORTS = Object.freeze([
    Import.of(UniversalPrelude.SOURCE,
      UniversalPrelude.CLASS_NAMES.map((name) => ({ key: name, id: name })))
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
   * Gets the imports of those of the universal prelude's imported names
   * which a program uses, for a program from data: of the names given (the
   * ones its body refers to free), those which are the prelude's classes
   * and which no name already declared (by the program's own imports)
   * takes, in the prelude's order.
   *
   * @param {Iterable<string>} used The names the program's body uses free.
   * @param {Set<string>} declared The names the program's own
   *   imports declare.
   * @returns {Array<Import>} The imports (none, or one), each binding at
   *   least one name.
   */
  static importsOfUsed(used, declared) {
    const usedSet  = new Set(used);
    const wanted   = (/** @type {string} */ name) =>
      usedSet.has(name) && !declared.has(name);
    const classes  = UniversalPrelude.CLASS_NAMES.filter(wanted);
    /** @type {Array<Import>} */
    const result   = [];

    if (classes.length !== 0) {
      result.push(Import.of(UniversalPrelude.SOURCE,
        classes.map((name) => ({ key: name, id: name }))));
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
