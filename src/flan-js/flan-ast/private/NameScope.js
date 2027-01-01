/**
 * @typedef {{ has: (name: string) => boolean }} NamesInScope
 * What tells which names are declared around a node: a `NameScope`, or a `Set`.
 */

/**
 * @typedef {'declaration'|'breaker'|'outerBreaker'} NameBinding
 * What binds a name which is in scope: a declaration, of whatever kind; the
 * breaker of a block in the innermost function around; or that of a block
 * outside of that function.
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

  /** @type {?string} The name of the block's breaker, if it is one with one. */
  #breakerName;

  /** @type {boolean} Whether it is the scope of a function's expression. */
  #isOfFunction;

  /**
   * Constructs an instance.
   *
   * @param {?NamesInScope} around The names declared around it, or `null` for
   *   none.
   * @param {Iterable<string>} [names] The names declared here; none by default.
   * @param {?string} [breakerName] The name of the breaker of the block which
   *   this is the scope of, or `null` (the default) for none. A declaration of
   *   the name here hides the breaker.
   * @param {boolean} [isOfFunction] Whether this is the scope of a function's
   *   expression. It is not by default.
   */
  constructor(around, names = [], breakerName = null, isOfFunction = false) {
    this.#around       = around;
    this.#names        = new Set(names);
    this.#breakerName  = breakerName;
    this.#isOfFunction = isOfFunction;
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
   * Finds what binds a name here: that is, its nearest binding.
   *
   * @param {string} name The name.
   * @returns {?NameBinding} What does, or `null` if it is not in scope.
   */
  bindingOf(name) {
    let isOutside = false;
    /** @type {?NamesInScope} */
    let at        = this;

    while (at instanceof NameScope) {
      if (at.#names.has(name)) {
        return 'declaration';
      } else if (at.#breakerName === name) {
        return isOutside ? 'outerBreaker' : 'breaker';
      }

      isOutside ||= at.#isOfFunction;
      at          = at.#around;
    }

    return at?.has(name) ? 'declaration' : null;
  }

  /**
   * Indicates whether a name is in scope here.
   *
   * @param {string} name The name.
   * @returns {boolean} `true` if so.
   */
  has(name) {
    return this.bindingOf(name) !== null;
  }

  static {
    Object.freeze(this);
  }
}
