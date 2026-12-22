/** @typedef {import('./SiteDoc.js').SiteDoc} SiteDoc */

/**
 * A place in the site's navigation: a page, or a group of pages which has no
 * page of its own, and the places under it. A page may also be listed in a
 * place which is not its own, as a link to it.
 */
export class NavNode {
  /** @type {?SiteDoc} The document of the page, or `null` for a group. */
  #doc;

  /** @type {string} The label, as HTML. */
  #label;

  /** @type {ReadonlyArray<NavNode>} The places under it, in order. */
  #children;

  /**
   * @type {boolean} Whether its page's own place is elsewhere in the
   * navigation, so that this one is a link to it.
   */
  #isElsewhere;

  /**
   * Constructs an instance.
   *
   * @param {?SiteDoc} doc The document of the page, or `null` for a group.
   * @param {string} label The label, as HTML.
   * @param {Array<NavNode>} children The places under it, in order.
   * @param {boolean} [isElsewhere] Whether its page's own place is elsewhere
   *   in the navigation, so that this one is a link to it, with nothing under
   *   it.
   */
  constructor(doc, label, children, isElsewhere = false) {
    this.#doc         = doc;
    this.#label       = label;
    this.#children    = Object.freeze([...children]);
    this.#isElsewhere = isElsewhere;
    Object.freeze(this);
  }

  /** @returns {ReadonlyArray<NavNode>} The places under it, in order. */
  get children() {
    return this.#children;
  }

  /** @returns {?SiteDoc} The document of the page, or `null` for a group. */
  get doc() {
    return this.#doc;
  }

  /**
   * @returns {Array<SiteDoc>} The documents of the pages whose own places are
   * this one and those under it, in the order to read them in: each before
   * those under it.
   */
  get docsInOrder() {
    return this.#isElsewhere
      ? []
      : [
        ...(this.#doc ? [this.#doc] : []),
        ...this.#children.flatMap((child) => child.docsInOrder)
      ];
  }

  /**
   * @returns {boolean} Whether its page's own place is elsewhere in the
   * navigation, so that this one is a link to it.
   */
  get isElsewhere() {
    return this.#isElsewhere;
  }

  /** @returns {string} The label, as HTML. */
  get label() {
    return this.#label;
  }

  /**
   * Finds the way to a page, to its own place.
   *
   * @param {string} page The path of the page.
   * @returns {Array<NavNode>} The places from this one to the page's, both
   *   included; empty if the page is not here.
   */
  trailTo(page) {
    if (this.#isElsewhere) {
      return [];
    } else if (this.#doc?.page === page) {
      return [this];
    }

    for (const child of this.#children) {
      const trail = child.trailTo(page);

      if (trail.length !== 0) {
        return [this, ...trail];
      }
    }

    return [];
  }

  static {
    Object.freeze(this);
  }
}
