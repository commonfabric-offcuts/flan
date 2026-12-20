/**
 * @typedef {'heading' | 'paragraph' | 'list' | 'item' | 'table' | 'row'
 *   | 'cell' | 'codeBlock' | 'synopsis' | 'styledText' | 'text' | 'code'
 *   | 'variable' | 'emphasis' | 'strong' | 'link' | 'image'} TypeNodeType A
 *   type of node.
 */

/**
 * A node of a document tree: what a page holds, as the site's tools work with
 * it, whatever syntax its source is in. Runtime-neutral.
 *
 * These are the types of node, with the attributes of each. The blocks:
 *
 * * `heading`: `level`, from 1, and `anchor`, unique on the page. It holds
 *   inline nodes.
 * * `paragraph`: It holds inline nodes.
 * * `list`: `start`, the number of its first item, or `null` if its items are
 *   not numbered, and `isTight`, whether its items stand close together, with
 *   no space between paragraphs. It holds `item`s, each of which holds
 *   blocks.
 * * `table`: `alignments`, an array with `left`, `right`, `center`, or `null`
 *   for each column. It holds `row`s, the first of which is the header. A row
 *   holds `cell`s, and a cell holds inline nodes.
 * * `codeBlock`: `kind`, what the code is, and `parts`, an array of
 *   `CodePart`s (see `CodePart.js` for both).
 * * `synopsis`: The form of a construct, its line breaks and spaces as they
 *   are. It holds inline nodes.
 * * `styledText`: Text as a terminal shows it: `text`, with the SGR sequences
 *   which color it (see `AnsiText`); `background` and `foreground`, the
 *   terminal's own colors, as CSS colors; and `caption`, a line of text which
 *   says what it is.
 *
 * And the inline nodes:
 *
 * * `text`: `text`, in which any whitespace is as good as a space, but in a
 *   `synopsis`.
 * * `code`, `emphasis`, `strong`: Each holds inline nodes.
 * * `variable`: A metavariable, in code. It holds inline nodes.
 * * `link`: What it is to, which is one of these. It holds inline nodes.
 *   * `url`: A URL.
 *   * `page` and `anchor`: A page of the site, by its path there (see
 *     `SiteDoc`), and an anchor on it, or `null`.
 *   * `path` and `anchor`: A file or a directory of the project, as such, by
 *     its path relative to the project directory, and an anchor there, or
 *     `null`.
 * * `image`: `path`, the path of its file, relative to the project directory;
 *   `alt`, the text which stands for it; and `width`, as an HTML attribute has
 *   it, or `null`.
 */
export class DocNode {
  /** @type {TypeNodeType} The type. */
  #type;

  /** @type {Readonly<Record<string, *>>} The attributes. */
  #attributes;

  /** @type {ReadonlyArray<DocNode>} The nodes it holds, in order. */
  #children;

  /**
   * Constructs an instance.
   *
   * @param {TypeNodeType} type The type.
   * @param {Record<string, *>} [attributes] The attributes.
   * @param {Array<DocNode>} [children] The nodes it holds.
   */
  constructor(type, attributes = {}, children = []) {
    this.#type       = type;
    this.#attributes = Object.freeze({ ...attributes });
    this.#children   = Object.freeze([...children]);
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {ReadonlyArray<DocNode>} The nodes it holds, in order. */
  get children() {
    return this.#children;
  }

  /** @returns {string} The text in it, with nothing of how it is marked. */
  get plainText() {
    return (this.#type === 'text')
      ? this.get('text')
      : this.#children.map((child) => child.plainText).join('');
  }

  /** @returns {TypeNodeType} The type. */
  get type() {
    return this.#type;
  }

  /**
   * Gets this node and every one under it, each before those it holds.
   *
   * @returns {Array<DocNode>} The nodes.
   */
  flatten() {
    return [this, ...this.#children.flatMap((child) => child.flatten())];
  }

  /**
   * Gets an attribute.
   *
   * @param {string} name The name.
   * @returns {*} The value.
   * @throws {Error} Thrown if there is none of the name.
   */
  get(name) {
    if (!Object.hasOwn(this.#attributes, name)) {
      throw new Error(`No attribute \`${name}\` on a \`${this.#type}\`.`);
    }

    return this.#attributes[name];
  }

  /**
   * Indicates whether this node has an attribute.
   *
   * @param {string} name The name.
   * @returns {boolean} `true` iff it does.
   */
  has(name) {
    return Object.hasOwn(this.#attributes, name);
  }

  /**
   * Makes a node like this one, but for what it holds.
   *
   * @param {Array<DocNode>} children The nodes for it to hold.
   * @returns {DocNode} The node.
   */
  withChildren(children) {
    return new DocNode(this.#type, this.#attributes, children);
  }

  //
  // Static members
  //

  /**
   * Makes a `text`.
   *
   * @param {string} text The text.
   * @returns {DocNode} The node.
   */
  static text(text) {
    return new DocNode('text', { text });
  }

  static {
    Object.freeze(this);
  }
}
