import { AnsiText } from './AnsiText.js';
import { HighlightedCode } from './HighlightedCode.js';
import { HtmlUtil } from './HtmlUtil.js';

/** @typedef {import('./CodePart.js').CodePart} CodePart */
/** @typedef {import('./CodePart.js').TypeSegment} TypeSegment */
/** @typedef {import('./DocNode.js').DocNode} DocNode */

/**
 * Renders the nodes of a document tree as HTML. Runtime-neutral.
 */
export class HtmlRenderer {
  /**
   * @type {(node: DocNode) => ?string} Function which gets the `href` of a link
   * or the `src` of an image, or `null` for a link which is to be just its
   * text.
   */
  #hrefOf;

  /**
   * @type {(segment: TypeSegment) => ?HighlightedCode} Function which gets a
   * segment of code as highlighted, or `null` if it has no highlighting.
   */
  #highlight;

  /**
   * Constructs an instance.
   *
   * @param {(node: DocNode) => ?string} hrefOf Function which gets the `href`
   *   of a link or the `src` of an image, or `null` for a link which is to be
   *   just its text.
   * @param {(segment: TypeSegment) => ?HighlightedCode} highlight Function
   *   which gets a segment of code as highlighted, or `null` if it has no
   *   highlighting.
   */
  constructor(hrefOf, highlight) {
    this.#hrefOf    = hrefOf;
    this.#highlight = highlight;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Renders nodes, one after another.
   *
   * @param {ReadonlyArray<DocNode>} nodes The nodes.
   * @returns {string} The HTML.
   */
  render(nodes) {
    return nodes.map((node) => this.#render(node)).join('');
  }

  /**
   * Renders one node.
   *
   * @param {DocNode} node The node.
   * @returns {string} The HTML.
   */
  #render(node) {
    switch (node.type) {
      case 'code':       return this.#element('code', node);
      case 'codeBlock':  return this.#codeBlock(node);
      case 'emphasis':   return this.#element('em', node);
      case 'heading':    return this.#heading(node);
      case 'image':      return this.#image(node);
      case 'link':       return this.#link(node);
      case 'list':       return this.#list(node);
      case 'paragraph':  return `${this.#element('p', node)}\n`;
      case 'strong':     return this.#element('strong', node);
      case 'styledText': return HtmlRenderer.#styledText(node);
      case 'synopsis':   return `${this.#element('pre', node)}\n`;
      case 'table':      return this.#table(node);
      case 'text':       return HtmlUtil.escape(node.get('text'));
      case 'variable':   return this.#element('var', node);
    }

    throw new Error(`Unexpected \`${node.type}\`.`);
  }

  /**
   * Renders a `codeBlock`.
   *
   * @param {DocNode} node The node.
   * @returns {string} The HTML.
   */
  #codeBlock(node) {
    const parts = node.get('parts')
      .map((part) => this.#codePart(part));

    return `<pre><code>${parts.join('\n')}\n</code></pre>\n`;
  }

  /**
   * Renders a part of a block of code, with no line break at its end.
   *
   * @param {CodePart} part The part.
   * @returns {string} The HTML.
   */
  #codePart(part) {
    const code = HighlightedCode.join(part.segments.map((segment) =>
      this.#highlight(segment) ?? HighlightedCode.plain(segment.text)));

    const lines = code.lines.map((runs, i) => {
      const prompt = (i === 0) ? part.prompt : part.nextPrompt;
      const html   = runs.map(({ text, kind }) => (kind === null)
        ? HtmlUtil.escape(text)
        : HtmlRenderer.#span(`t-${kind}`, text));

      // A line which is just a prompt has no space after it.
      return (prompt === '')
        ? html.join('')
        : HtmlRenderer.#span('prompt', (runs.length === 0) ? prompt.trim() : prompt)
          + html.join('');
    });

    const html = lines.join('\n');

    return part.isOutput ? `<span class="output">${html}</span>` : html;
  }

  /**
   * Renders a node as an element which holds what it does.
   *
   * @param {string} name The name of the element.
   * @param {DocNode} node The node.
   * @returns {string} The HTML.
   */
  #element(name, node) {
    return `<${name}>${this.render(node.children)}</${name}>`;
  }

  /**
   * Renders a `heading`, as a link to itself, unless it has a link in it.
   *
   * @param {DocNode} node The node.
   * @returns {string} The HTML.
   */
  #heading(node) {
    const name    = `h${node.get('level')}`;
    const anchor  = node.get('anchor');
    const inner   = this.render(node.children);
    const hasLink = node.flatten().some((each) => each.type === 'link');
    const linked  = hasLink
      ? inner
      : `<a href="#${encodeURIComponent(anchor)}">${inner}</a>`;

    return `<${name} id="${HtmlUtil.escape(anchor)}">${linked}</${name}>\n`;
  }

  /**
   * Renders an `image`.
   *
   * @param {DocNode} node The node.
   * @returns {string} The HTML.
   */
  #image(node) {
    const src   = HtmlUtil.escape(this.#hrefOf(node) ?? '');
    const alt   = HtmlUtil.escape(node.get('alt'));
    const width = node.get('width');
    const attr  = (width === null) ? '' : ` width="${HtmlUtil.escape(width)}"`;

    return `<img src="${src}" alt="${alt}"${attr}>`;
  }

  /**
   * Renders a `link`.
   *
   * @param {DocNode} node The node.
   * @returns {string} The HTML.
   */
  #link(node) {
    const href  = this.#hrefOf(node);
    const inner = this.render(node.children);

    return (href === null)
      ? inner
      : `<a href="${HtmlUtil.escape(href)}">${inner}</a>`;
  }

  /**
   * Renders a `list`. An item of a tight list has its paragraphs' text with no
   * *p* around it.
   *
   * @param {DocNode} node The node.
   * @returns {string} The HTML.
   */
  #list(node) {
    const start = node.get('start');
    const name  = (start === null) ? 'ul' : 'ol';
    const attr  = ((start === null) || (start === 1)) ? '' : ` start="${start}"`;

    const items = node.children.map((item) => {
      const blocks = item.children.map((block) =>
        (node.get('isTight') && (block.type === 'paragraph'))
          ? `${this.render(block.children)}\n`
          : this.#render(block));

      return `<li>${blocks.join('').trimEnd()}</li>\n`;
    });

    return `<${name}${attr}>\n${items.join('')}</${name}>\n`;
  }

  /**
   * Renders a `table`, in an element which can scroll it sideways.
   *
   * @param {DocNode} node The node.
   * @returns {string} The HTML.
   */
  #table(node) {
    const alignments = node.get('alignments');

    const rowOf = (row, name) => {
      const cells = row.children.map((cell, i) => {
        const attr = alignments[i] ? ` class="${alignments[i]}"` : '';
        return `<${name}${attr}>${this.render(cell.children)}</${name}>`;
      });

      return `<tr>${cells.join('')}</tr>\n`;
    };

    const [header, ...rows] = node.children;
    const head = `<thead>\n${rowOf(header, 'th')}</thead>\n`;
    const body = `<tbody>\n${rows.map((row) => rowOf(row, 'td')).join('')}</tbody>\n`;

    return `<div class="table"><table>\n${head}${body}</table></div>\n`;
  }

  //
  // Static members
  //

  /**
   * Renders inline nodes as a label, which can itself be the text of a link:
   * any link in them is just its text.
   *
   * @param {ReadonlyArray<DocNode>} nodes The nodes.
   * @returns {string} The HTML.
   */
  static labelOf(nodes) {
    return new HtmlRenderer(() => null, () => null).render(nodes);
  }

  /**
   * Makes a *span*.
   *
   * @param {string} className The class.
   * @param {string} text The text in it.
   * @returns {string} The HTML.
   */
  static #span(className, text) {
    return `<span class="${className}">${HtmlUtil.escape(text)}</span>`;
  }

  /**
   * Renders a `styledText`: a figure of its text, in the colors of the
   * terminal it is for, whatever the page's are, and its caption.
   *
   * @param {DocNode} node The node.
   * @returns {string} The HTML.
   */
  static #styledText(node) {
    const colors = `background-color: ${node.get('background')}; `
      + `color: ${node.get('foreground')}`;

    return `<figure class="styled-text">\n<pre style="${HtmlUtil.escape(colors)}">`
      + `${AnsiText.htmlOf(node.get('text'))}</pre>\n`
      + `<figcaption>${HtmlUtil.escape(node.get('caption'))}</figcaption>\n`
      + '</figure>\n';
  }

  static {
    Object.freeze(this);
  }
}
