import { VarId } from '#x/VarId';

/** @typedef {import('#x/VarId').Id} Id */

/**
 * @typedef {{ has: (id: Id) => boolean }} NamesInScope
 * What tells which variables are bound around a node: a `NameScope`, or a
 * `Set`.
 */

/**
 * @typedef {'declaration'|'breaker'|'outerBreaker'} NameBinding
 * What binds an id which is in scope: a declaration, of whatever kind; the
 * breaker of a block in the innermost function around; or that of a block
 * outside of that function.
 */

/**
 * The variables bound by one construct of a tree of AST nodes, and by what is
 * around it: the names which are declared, and the breakers of blocks. It
 * refers to those around it, and does not copy them, so that a scope in one
 * with very many costs no more than one in any other.
 */
export class NameScope {
  /** @type {?NamesInScope} The names declared around it, or `null` for none. */
  #around;

  /** @type {Set<string>} The names declared here. */
  #names;

  /** @type {?VarId} The id of the block's breaker, if it is one with one. */
  #breakerId;

  /** @type {boolean} Whether it is the scope of a function's expression. */
  #isOfFunction;

  /**
   * Constructs an instance.
   *
   * @param {?NamesInScope} around The names declared around it, or `null` for
   *   none.
   * @param {Iterable<string>} [names] The names declared here; none by default.
   * @param {?VarId} [breakerId] The id of the breaker of the block which this
   *   is the scope of, or `null` (the default) for none.
   * @param {boolean} [isOfFunction] Whether this is the scope of a function's
   *   expression. It is not by default.
   */
  constructor(around, names = [], breakerId = null, isOfFunction = false) {
    this.#around       = around;
    this.#names        = new Set(names);
    this.#breakerId    = breakerId;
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
   * Finds what binds an id here: that is, its nearest binding.
   *
   * @param {Id} id The id.
   * @returns {?NameBinding} What does, or `null` if it is not in scope.
   */
  bindingOf(id) {
    const isName  = !(VarId.check(id) instanceof VarId);
    let isOutside = false;
    /** @type {?NamesInScope} */
    let at        = this;

    while (at instanceof NameScope) {
      if (isName && at.#names.has(/** @type {string} */ (id))) {
        return 'declaration';
      } else if (at.#breakerId === id) {
        return isOutside ? 'outerBreaker' : 'breaker';
      }

      isOutside ||= at.#isOfFunction;
      at          = at.#around;
    }

    return at?.has(id) ? 'declaration' : null;
  }

  /**
   * Indicates whether an id is in scope here.
   *
   * @param {Id} id The id.
   * @returns {boolean} `true` if so.
   */
  has(id) {
    return this.bindingOf(id) !== null;
  }

  static {
    Object.freeze(this);
  }
}
