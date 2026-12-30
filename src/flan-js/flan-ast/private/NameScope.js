/**
 * @typedef {{ has: (name: string) => boolean }} NamesInScope
 * What tells which names are declared around a node: a `NameScope`, or a `Set`.
 */

/**
 * The names declared by one construct of a tree of AST nodes, and by what is
 * around it. It refers to the names around it, and does not copy them, so that
 * a scope in one with very many names costs no more than one in any other.
 */
export class NameScope {
  /** @type {?NamesInScope} The names declared around it, or `null` for none. */
  #around;

  /** @type {Set<string>} The names declared here. */
  #names;

  /** @type {?ReadonlySet<string>} The names around it which it hides. */
  #hidden;

  /**
   * Constructs an instance.
   *
   * @param {?NamesInScope} around The names declared around it, or `null` for
   *   none.
   * @param {Iterable<string>} [names] The names declared here; none by default.
   * @param {?ReadonlySet<string>} [hidden] The names which are not in scope
   *   here even if they are declared around it, or `null` (the default) for
   *   none.
   */
  constructor(around, names = [], hidden = null) {
    this.#around = around;
    this.#names  = new Set(names);
    this.#hidden = hidden;
  }

  /**
   * Declares a name here.
   *
   * @param {string} name The name.
   */
  add(name) {
    this.#names.add(name);
  }

  /**
   * Indicates whether a name is in scope here.
   *
   * @param {string} name The name.
   * @returns {boolean} `true` if so.
   */
  has(name) {
    /** @type {NamesInScope} */
    let at = this;

    while (at instanceof NameScope) {
      if (at.#names.has(name)) {
        return true;
      } else if ((at.#around === null) || at.#hidden?.has(name)) {
        return false;
      }

      at = at.#around;
    }

    return at.has(name);
  }

  static {
    Object.freeze(this);
  }
}
