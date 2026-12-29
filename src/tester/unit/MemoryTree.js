/**
 * @typedef {{ kind: 'directory'|'file'|'other'|'link',
 * entries: Map<string, Node>, target: string, identity: string }} Node What
 * there is of one name in a tree. Only a directory has any `entries`, and only
 * a link has a `target`.
 */

/**
 * A tree of files in memory, which finds things by path as a host does. It has
 * the functions by which `LimitedFiles` of `@this/cli-common` looks at a host's
 * files, but not those which open files, which its user adds. It holds no
 * contents.
 */
export class MemoryTree {
  /** @type {Node} The root. */
  #root = MemoryTree.#nodeOf('directory');

  /** @type {string} The path of the current directory. */
  #currentDirectory;

  /**
   * Constructs an instance, which has the current directory and no more.
   *
   * @param {string} currentDirectory The path of the current directory, from
   *   the root.
   */
  constructor(currentDirectory) {
    this.add(currentDirectory, 'directory');
    this.#currentDirectory = currentDirectory;
  }

  //
  // Instance members
  //

  /**
   * Adds something, with each directory on the way to it which isn't there yet.
   *
   * @param {string} path Its path, from the root, or else from the current
   *   directory, with no `.`, `..`, or link in it.
   * @param {'directory'|'file'|'other'|{ link: string }} what What it is: for a
   *   link, what the link leads to.
   * @returns {MemoryTree} `this`.
   */
  add(path, what) {
    const names = MemoryTree.#namesOf(
      path.startsWith('/') ? path : `${this.#currentDirectory}/${path}`);
    const last  = names.pop() ?? '';
    let   at    = this.#root;

    for (const name of names) {
      if (!at.entries.has(name)) {
        at.entries.set(name, MemoryTree.#nodeOf('directory'));
      }

      at = /** @type {Node} */ (at.entries.get(name));
    }

    if (typeof what === 'object') {
      at.entries.set(last, MemoryTree.#nodeOf('link', what.link));
    } else if ((what !== 'directory') || !at.entries.has(last)) {
      at.entries.set(last, MemoryTree.#nodeOf(what));
    }

    return this;
  }

  /**
   * Changes the current directory.
   *
   * @param {string} path Its path, from the root.
   */
  changeDirectory(path) {
    this.#currentDirectory = path;
  }

  /**
   * Gets the current directory's path.
   *
   * @returns {string} The path.
   */
  currentDirectory() {
    return this.#currentDirectory;
  }

  /**
   * Gets what there is at a path, with a link not followed.
   *
   * @param {string} path The path, from the root, with no link in it but for
   *   its last name.
   * @returns {object} The entry, as `LimitedFiles` takes one.
   * @throws {Error} Thrown if there is nothing.
   */
  entryAt(path) {
    const { node, names } = this.#find(path, false);

    return (node.kind === 'link')
      ? { kind: 'link', target: node.target }
      : {
        kind:     node.kind,
        path:     `/${names.join('/')}`,
        identity: node.identity
      };
  }

  /**
   * Gets the identity of what is at a path, with links followed. Whatever is
   * added has another, even at the same path.
   *
   * @param {string} path The path.
   * @returns {string} The identity.
   * @throws {Error} Thrown if there is nothing.
   */
  identityOf(path) {
    return this.#find(path, true).node.identity;
  }

  /**
   * Tells what is at a path, with links followed.
   *
   * @param {string} path The path.
   * @returns {?('directory'|'file'|'other')} What it is, or `null` for nothing.
   * @throws {Error} Thrown if it can't be told.
   */
  kindOf(path) {
    try {
      return /** @type {*} */ (this.#find(path, true).node.kind);
    } catch (e) {
      if (['ENOENT', 'ENOTDIR'].includes(e.code)) {
        return null;
      }

      throw e;
    }
  }

  /**
   * Gets the real path of what is at a path, with links followed.
   *
   * @param {string} path The path.
   * @returns {string} The real path.
   * @throws {Error} Thrown if there is nothing.
   */
  realPathOf(path) {
    return `/${this.#find(path, true).names.join('/')}`;
  }

  /**
   * Removes something.
   *
   * @param {string} path Its path, from the root.
   */
  remove(path) {
    const at = path.lastIndexOf('/');

    this.#find(path.slice(0, at + 1), true).node.entries
      .delete(path.slice(at + 1));
  }

  /**
   * Finds what is at a path.
   *
   * @param {string} path The path.
   * @param {boolean} isLinkFollowed Whether a link of the last name is
   *   followed.
   * @returns {{ node: Node, names: Array<string> }} It, and the names in its
   *   real path.
   * @throws {Error} Thrown if there is nothing.
   */
  #find(path, isLinkFollowed) {
    if (path === '') {
      throw MemoryTree.failure('ENOENT');
    }

    // What the walk has come to, and each directory above it.
    let   at    = [{ name: '', node: this.#root }];
    const todo  = MemoryTree.#namesOf(
      path.startsWith('/') ? path : `${this.#currentDirectory}/${path}`);
    let   links = 0;

    for (;;) {
      const { node } = at[at.length - 1];
      const name     = todo.shift();

      if (name === undefined) {
        if (path.endsWith('/') && (node.kind !== 'directory')) {
          throw MemoryTree.failure('ENOTDIR');
        }

        return { node, names: at.slice(1).map((step) => step.name) };
      } else if (node.kind !== 'directory') {
        throw MemoryTree.failure('ENOTDIR');
      } else if (name === '..') {
        at = at.slice(0, Math.max(1, at.length - 1));
      } else if (name !== '.') {
        const next = node.entries.get(name);

        if (next === undefined) {
          throw MemoryTree.failure('ENOENT');
        } else if ((next.kind === 'link')
            && (isLinkFollowed || (todo.length !== 0))) {
          if (++links > MemoryTree.MAX_LINKS) {
            throw MemoryTree.failure('ELOOP');
          }

          at = next.target.startsWith('/') ? at.slice(0, 1) : at;
          todo.unshift(...MemoryTree.#namesOf(next.target));
        } else {
          at = [...at, { name, node: next }];
        }
      }
    }
  }

  //
  // Static members
  //

  /** @type {number} The most links which are followed for one path. */
  static MAX_LINKS = 32;

  /** @type {number} How many nodes have been made. */
  static #nodeCount = 0;

  /**
   * Makes the error of a failure, as a host does.
   *
   * @param {string} code The error code.
   * @returns {Error} The error.
   */
  static failure(code) {
    return Object.assign(new Error(`Cannot open file: ${code}.`), { code });
  }

  /**
   * Gets the names in a path.
   *
   * @param {string} path The path.
   * @returns {Array<string>} The names.
   */
  static #namesOf(path) {
    return path.split('/').filter((name) => name !== '');
  }

  /**
   * Makes a node.
   *
   * @param {Node['kind']} kind Its kind.
   * @param {string} [target] What it leads to, if it is a link.
   * @returns {Node} The node.
   */
  static #nodeOf(kind, target = '') {
    return {
      kind, entries: new Map(), target,
      identity: `${++MemoryTree.#nodeCount}`
    };
  }
}
