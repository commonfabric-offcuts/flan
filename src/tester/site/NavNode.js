/** @typedef {import('./SiteDoc.js').SiteDoc} SiteDoc */

/**
 * A place in the site's navigation: a page, or a group of pages which has no
 * page of its own, and the places under it.
 */
export class NavNode {
  /** @type {?SiteDoc} The document of the page, or `null` for a group. */
  #doc;

  /** @type {string} The label, as HTML. */
  #label;

  /** @type {ReadonlyArray<NavNode>} The places under it, in order. */
  #children;

  /**
   * Constructs an instance.
   *
   * @param {?SiteDoc} doc The document of the page, or `null` for a group.
   * @param {string} label The label, as HTML.
   * @param {Array<NavNode>} children The places under it, in order.
   */
  constructor(doc, label, children) {
    this.#doc      = doc;
    this.#label    = label;
    this.#children = Object.freeze([...children]);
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

  /** @returns {string} The label, as HTML. */
  get label() {
    return this.#label;
  }

  /**
   * Finds the way to a page.
   *
   * @param {string} path The path of the page's source.
   * @returns {Array<NavNode>} The places from this one to the page's, both
   *   included; empty if the page is not here.
   */
  trailTo(path) {
    if (this.#doc?.path === path) {
      return [this];
    }

    for (const child of this.#children) {
      const trail = child.trailTo(path);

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
