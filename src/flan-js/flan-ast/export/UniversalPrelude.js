import { Import } from '#x/Import';

/**
 * The universal prelude: the imports every program has without writing
 * them, whatever runs it (see the manual's imports page): the bases of the
 * class tree (`Any`, `Value`, `Object`), the classes of the data types,
 * and `Error` and `Function`, from `core:base`, by their names; and
 * `intrinsics`, from `core:intrinsics`, the intrinsics of the vat the
 * program runs in (whose `iota()` makes that vat's `iota`s). A parse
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

  /** @type {string} The source the classes are imported from. */
  static SOURCE = 'core:base';

  /** @type {string} The source `intrinsics` is imported from. */
  static INTRINSICS_SOURCE = 'core:intrinsics';

  /** @type {string} The name of the intrinsics. */
  static INTRINSICS_NAME = 'intrinsics';

  /**
   * @type {ReadonlyArray<string>} The names from {@link #SOURCE}, in order:
   * the bases of the class tree, the classes of the data types, and `Error`
   * and `Function`.
   */
  static CLASS_NAMES = Object.freeze([
    'Any', 'Value', 'Object',
    'Array', 'Blob', 'Boolean', 'Float', 'Hash', 'Int', 'Message', 'Null',
    'Pickle', 'Quant', 'Record', 'String', 'Symbol', 'Undefined',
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
   * prelude: one import of every class, and one of `intrinsics`, without a
   * span, since no program writes them.
   */
  static IMPORTS = Object.freeze([
    Import.of(UniversalPrelude.SOURCE,
      UniversalPrelude.CLASS_NAMES.map((name) => ({ key: name, name }))),
    Import.of(UniversalPrelude.INTRINSICS_SOURCE, [{
      key:  UniversalPrelude.INTRINSICS_NAME,
      name: UniversalPrelude.INTRINSICS_NAME
    }])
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
   * Gets the imports of those of the universal prelude's names which a
   * program uses, for a program from data: of the names given (the ones
   * its body refers to free), those which are the prelude's and which no
   * name already declared (by the program's own imports) takes, in the
   * prelude's order, by source.
   *
   * @param {Iterable<string>} used The names the program's body uses free.
   * @param {Set<string>} declared The names the program's own
   *   imports declare.
   * @returns {Array<Import>} The imports, each binding at least one name.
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
        classes.map((name) => ({ key: name, name }))));
    }

    if (wanted(UniversalPrelude.INTRINSICS_NAME)) {
      result.push(UniversalPrelude.IMPORTS[1]);
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
