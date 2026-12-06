/**
 * @typedef {{ name: string, facts: Readonly<Record<string, *>> }} Problem
 * A problem the system raises, as the errors catalog names it: its `name`,
 * the last part of its tag (`core.problem.<name>@1`), and its `facts`, the
 * fields of its payload, as plain values (each converted to text by
 * `String()` for its message).
 */

/**
 * The catalog of the system's problems (see the manual's errors as values):
 * for each problem name, the template which renders a problem of that name,
 * from its facts, as the message the errors catalog gives. It is the one
 * place each converted message's wording lives: the factory which raises a
 * problem composes its message here, and `core:errors`' `messageOf()`
 * renders a problem value here too, so the two cannot differ.
 *
 * Stage 1 of errors as values converts one error, `IndexOutOfRange`; the
 * others are still composed by their factories.
 */
export class ProblemCatalog {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {string} The namespace of the system's problem tags. */
  static NAMESPACE = 'core.problem';

  /** @type {string} The version of the system's problem tags. */
  static VERSION = '1';

  /**
   * @type {ReadonlyMap<string, {
   *   fields: ReadonlyArray<string>,
   *   render: (facts: Readonly<Record<string, *>>) => string
   * }>} The templates, by problem name: the payload's fields, in order, and
   * the message.
   */
  static #TEMPLATES = new Map([
    ['IndexOutOfRange', Object.freeze({
      fields: Object.freeze(['index', 'length']),
      render: (facts) =>
        `Index ${facts.index} out of range (length ${facts.length}).`
    })]
  ]);

  /**
   * Gets the fields of a problem's payload, in order, by its name.
   *
   * @param {string} name The problem's name.
   * @returns {?ReadonlyArray<string>} The fields, or `null` if the catalog
   *   has no problem of the name.
   */
  static fieldsOf(name) {
    return ProblemCatalog.#TEMPLATES.get(name)?.fields ?? null;
  }

  /**
   * Renders a problem's message, by its name and facts.
   *
   * @param {string} name The problem's name.
   * @param {Readonly<Record<string, *>>} facts The facts, which must have
   *   every field the problem's payload has.
   * @returns {?string} The message, or `null` if the catalog has no problem
   *   of the name.
   */
  static messageOf(name, facts) {
    const template = ProblemCatalog.#TEMPLATES.get(name);

    return (template === undefined) ? null : template.render(facts);
  }

  /**
   * Gets the name of a system problem from its tag: the part between the
   * namespace and the version, if the tag is the system's and the catalog
   * has it.
   *
   * @param {string} tag The tag, as its text (`core.problem.<name>@1`).
   * @returns {?string} The name, or `null` if it is no catalogued problem's
   *   tag.
   */
  static nameOfTag(tag) {
    const prefix = `${ProblemCatalog.NAMESPACE}.`;
    const suffix = `@${ProblemCatalog.VERSION}`;

    if (!tag.startsWith(prefix) || !tag.endsWith(suffix)) {
      return null;
    }

    const name = tag.slice(prefix.length, -suffix.length);

    return ProblemCatalog.#TEMPLATES.has(name) ? name : null;
  }

  /**
   * Gets the tag of a system problem, as its text, by its name.
   *
   * @param {string} name The problem's name.
   * @returns {string} The tag.
   */
  static tagOf(name) {
    return `${ProblemCatalog.NAMESPACE}.${name}@${ProblemCatalog.VERSION}`;
  }

  static {
    Object.freeze(this);
  }
}
