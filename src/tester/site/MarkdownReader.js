import { CommandExampleBlock } from '../lint/CommandExampleBlock.js';
import { MarkdownDoc } from '../lint/MarkdownDoc.js';
import { CodePart } from './CodePart.js';
import { DocNode } from './DocNode.js';
import { HtmlUtil } from './HtmlUtil.js';
import { RelativeLink } from './RelativeLink.js';
import { marked } from 'marked';

/** @typedef {import('./CodePart.js').TypeCodeKind} TypeCodeKind */
/** @typedef {import('./CodePart.js').TypeLanguage} TypeLanguage */
/** @typedef {import('./DocNode.js').TypeNodeType} TypeNodeType */
/** @typedef {import('./SitePaths.js').TypePageOf} TypePageOf */

/**
 * Reads Markdown, that of a whole file or of a part of one, into a document
 * tree. This is the one part of the site's tools which has to do with Markdown:
 * it alone uses the Markdown library (`marked`), and only for its lexer, and
 * what it makes has nothing of Markdown in it. Runtime-neutral.
 *
 * It reads what the docs use, and throws an error for a construct which they do
 * not. Text which is valid Markdown, but is surely not what its author meant,
 * is a problem. It notes each, and goes on, so that one reading finds them all:
 * a line which begins with a `>`, which makes a quotation; a tag in a paragraph
 * which is not any of those below, such as a `<name>` meant as text; an HTML
 * element which is not closed where it was opened; a backtick which is not a
 * code span's; and a second title.
 *
 * The HTML which the docs use where Markdown has no form (see "Form" in
 * `docs/development/documentation-guidelines.md`) becomes nodes as the rest
 * does: `<code>` and `<i>`, for code with metavariables; `<pre>`, for a
 * synopsis; and `<img>`. An HTML comment is left out.
 */
export class MarkdownReader {
  /** @type {MarkdownDoc} The file, for its headings' anchors and its code. */
  #doc;

  /** @type {TypePageOf} Function which gets the page a link's path means. */
  #pageOf;

  /**
   * @type {(line: number) => string} Function which gets the place of a line,
   * for a report.
   */
  #placeOfLine;

  /** @type {number} How many headings have been read. */
  #headingCount = 0;

  /** @type {number} How many fenced blocks have been read. */
  #blockCount = 0;

  /** @type {Map<number, CommandExampleBlock>} The example blocks, by line. */
  #examples;

  /** @type {string} The file's text. */
  #text;

  /** @type {number} Where in the text the block being read ends. */
  #blockEnd = 0;

  /** @type {number} How far in the text the reading has come. */
  #at = 0;

  /**
   * @type {Array<string>} The problems found, each with the file's path and a
   * line.
   */
  #problems = [];

  /**
   * Constructs an instance.
   *
   * @param {MarkdownDoc} doc The file. Its links are relative to its path, and
   *   a problem is reported at its path and its lines.
   * @param {TypePageOf} pageOf Function which gets the page which a link to a
   *   path means, or `null` if it means what is at the path.
   * @param {?(line: number) => string} [placeOfLine] Function which gets the
   *   place of one of the file's lines, for a report, where that is other
   *   than the file's path and the line; or `null` (the default) for none.
   */
  constructor(doc, pageOf, placeOfLine = null) {
    this.#doc         = doc;
    this.#pageOf      = pageOf;
    this.#placeOfLine = placeOfLine ?? ((line) => `${doc.path}:${line}`);
    this.#text        = doc.textWithLinks((destination) => destination);
    this.#examples    = new Map(
      CommandExampleBlock.allIn(doc).map((block) => [block.line, block]));
  }

  //
  // Instance members
  //

  /**
   * @returns {Array<string>} The problems found, each with the file's path and
   * a line.
   */
  get problems() {
    return [...this.#problems];
  }

  /**
   * Reads all of it.
   *
   * @returns {Array<DocNode>} The blocks, in order.
   */
  read() {
    const blocks = [];

    // The text of these tokens, one after another, is the file's.
    for (const token of marked.lexer(this.#text)) {
      this.#at       = this.#blockEnd;
      this.#blockEnd = this.#at + token.raw.length;
      blocks.push(...this.#blockFrom(token));
    }

    // Each is numbered as it is read, so a miscount here means that some block
    // has the anchor, or the code, of another.
    if ((this.#headingCount !== this.#doc.headings.length)
        || (this.#blockCount !== this.#doc.blocks.length)) {
      throw this.#error('The headings or the fenced blocks are not those which `MarkdownDoc` finds', '');
    }

    return blocks;
  }

  /**
   * Takes the reading past a piece of text, so that what is like it later on is
   * not taken for it.
   *
   * @param {string} raw The text, as the library has it.
   */
  #advancePast(raw) {
    for (const line of raw.split('\n')) {
      const found = this.#find(line);

      if (found !== null) {
        this.#at = found + line.trim().length;
      }
    }
  }

  /**
   * Reads one block.
   *
   * @param {*} token The library's token.
   * @returns {Array<DocNode>} The nodes it makes.
   */
  #blockFrom(token) {
    switch (token.type) {
      case 'space': {
        return [];
      }

      case 'heading': {
        return [this.#headingFrom(token)];
      }

      case 'paragraph':
      case 'text': {
        return [new DocNode('paragraph', {}, this.#inlinesFrom(token.tokens))];
      }

      // The docs quote nothing, so this is text whose line begins with a `>`.
      case 'blockquote': {
        this.#noteProblem('A line which begins with `>` is a quotation', token.raw);

        return this.#blocksFrom(token.tokens);
      }

      case 'list': {
        const start = token.ordered ? token.start : null;

        return [new DocNode('list', { start, isTight: !token.loose },
          token.items.map((item) =>
            new DocNode('item', {}, this.#blocksFrom(item.tokens))))];
      }

      case 'table': {
        const rowFrom = (cells) => new DocNode('row', {}, cells.map((cell) =>
          new DocNode('cell', {}, this.#inlinesFrom(cell.tokens))));

        return [new DocNode('table', { alignments: token.align },
          [token.header, ...token.rows].map(rowFrom))];
      }

      case 'code': {
        return [this.#codeBlockFrom(token)];
      }

      case 'html': {
        return this.#htmlBlockFrom(token);
      }

      default: {
        throw this.#error(`Block of type \`${token.type}\``, token.raw);
      }
    }
  }

  /**
   * Reads a run of blocks.
   *
   * @param {Array<*>} tokens The library's tokens.
   * @returns {Array<DocNode>} The nodes.
   */
  #blocksFrom(tokens) {
    return tokens.flatMap((token) => this.#blockFrom(token));
  }

  /**
   * Reads a block of code.
   *
   * @param {*} token The library's token.
   * @returns {DocNode} The node.
   */
  #codeBlockFrom(token) {
    const block = this.#doc.blocks[this.#blockCount];
    const text  = block?.lines.join('\n');

    if (token.text !== text) {
      throw this.#error('Code which `MarkdownDoc` does not find', token.raw);
    }

    this.#blockCount++;
    this.#advancePast(token.raw);

    const kind     = MarkdownReader.#CODE_KINDS.get(block.info);
    const examples = this.#examples.get(block.line)?.examples;

    if (kind === undefined) {
      throw this.#error(`Info string \`${block.info}\``, token.raw);
    }

    const parts = examples
      ? CodePart.allOfSession(block.lines, examples.map((example) => ({
        at:      example.line - block.line - 1,
        text:    example.text,
        output:  example.output,
        entries: example.entries
      })))
      : [new CodePart([{
        text, languages: MarkdownReader.#LANGUAGES.get(kind) ?? []
      }])];

    return new DocNode('codeBlock', { kind, parts });
  }

  /**
   * Makes an error for something this does not read.
   *
   * @param {string} what What it is.
   * @param {string} raw The text of it.
   * @returns {Error} The error.
   */
  #error(what, raw) {
    const start = (raw === '') ? '' : `: ${raw.trim().slice(0, 60)}`;

    return new Error(`${this.#placeOf(raw)}: ${what}, which the site's reader of Markdown does not take${start}`);
  }

  /**
   * Finds a piece of text in the rest of the block being read. The library does
   * not tell where a token is, and takes the indentation of a list's item off
   * the lines of what is in it, so this looks for a line at a time.
   *
   * @param {string} line The text, of one line.
   * @returns {?number} Where it begins, or `null` if it is not there.
   */
  #find(line) {
    const found = this.#text.indexOf(line.trim(), this.#at);

    return ((found < 0) || (found >= this.#blockEnd)) ? null : found;
  }

  /**
   * Reads a heading.
   *
   * @param {*} token The library's token.
   * @returns {DocNode} The node.
   */
  #headingFrom(token) {
    const heading = this.#doc.headings[this.#headingCount];

    if ((token.depth !== heading?.level)
        || (token.text.trim() !== heading.text.trim())) {
      throw this.#error('Heading which `MarkdownDoc` does not find', token.raw);
    }

    if ((heading.level === 1) && (this.#headingCount !== 0)) {
      this.#noteProblem('A page has one title', token.raw);
    }

    this.#headingCount++;

    return new DocNode('heading',
      { level: heading.level, anchor: heading.anchor },
      this.#inlinesFrom(token.tokens));
  }

  /**
   * Reads a block of HTML.
   *
   * @param {*} token The library's token.
   * @returns {Array<DocNode>} The nodes it makes.
   */
  #htmlBlockFrom(token) {
    const html = token.raw.replace(/<!--.*?-->/gs, '').trim();

    if (html === '') {
      return [];
    }

    const match = /^<pre>\n?(.*?)\n?<\/pre>$/s.exec(html);

    if (match === null) {
      throw this.#error('HTML', token.raw);
    }

    // Markdown is not interpreted in it, so it is only tags and text.
    const tokens = match[1].split(/(<[^>]*>)/).map((raw) =>
      ({ type: raw.startsWith('<') ? 'html' : 'literal', raw }));

    return [new DocNode('synopsis', {}, this.#inlinesFrom(tokens))];
  }

  /**
   * Reads an `<img>`.
   *
   * @param {string} tag The tag.
   * @returns {DocNode} The node.
   */
  #imageFrom(tag) {
    const attributes = new Map([...tag.matchAll(/\s([a-z]+)="([^"]*)"/g)]
      .map(([, name, value]) => [name, HtmlUtil.unescape(value)]));

    return new DocNode('image', {
      path:  this.#pathOf(attributes.get('src') ?? ''),
      alt:   attributes.get('alt') ?? '',
      width: attributes.get('width') ?? null
    });
  }

  /**
   * Reads a run of inline tokens, in which each HTML element becomes a node
   * which holds what is between its tags.
   *
   * @param {Array<*>} tokens The library's tokens.
   * @returns {Array<DocNode>} The nodes.
   */
  #inlinesFrom(tokens) {
    const open = [{ tag: '', nodes: /** @type {Array<DocNode>} */ ([]) }];

    const close = () => {
      const { tag, nodes } = open[open.length - 1];
      const type =
        /** @type {TypeNodeType} */ (MarkdownReader.#ELEMENTS.get(tag));

      open.pop();
      open[open.length - 1].nodes.push(new DocNode(type, {}, nodes));
    };

    for (const token of tokens) {
      const top = open[open.length - 1];
      const tag = (token.type === 'html') ? token.raw : '';

      if (tag.startsWith('<!--')) {
        continue;
      } else if (tag.startsWith('<img ')) {
        top.nodes.push(this.#imageFrom(tag));
      } else if (tag === '') {
        top.nodes.push(this.#inlineFrom(token));
      } else if (!MarkdownReader.#ELEMENTS.has(tag.replace(/^<\/?|>$/g, ''))) {
        this.#noteProblem('The docs do not use this HTML tag', tag);
      } else if (!tag.startsWith('</')) {
        open.push({ tag: tag.slice(1, -1), nodes: [] });
      } else if (tag === `</${top.tag}>`) {
        close();
      } else {
        this.#noteProblem('No such element is open', tag);
      }

      // What a token with others in it has is advanced past as each is read.
      if (!token.tokens) {
        this.#advancePast(token.raw);
      }
    }

    while (open.length !== 1) {
      const { tag } = open[open.length - 1];

      this.#noteProblem(`\`<${tag}>\` is not closed before the end of its paragraph`, '');
      close();
    }

    return open[0].nodes;
  }

  /**
   * Reads one inline token other than HTML.
   *
   * @param {*} token The library's token.
   * @returns {DocNode} The node.
   */
  #inlineFrom(token) {
    switch (token.type) {
      case 'codespan': {
        return new DocNode('code', {}, [DocNode.text(token.text)]);
      }

      case 'em': {
        return this.#markedFrom('emphasis', token);
      }

      case 'escape': {
        return DocNode.text(token.text);
      }

      case 'link': {
        return new DocNode(
          'link', this.#targetOf(token.href), this.#inlinesFrom(token.tokens));
      }

      // Text in which Markdown is not interpreted (see `#htmlBlockFrom()`).
      case 'literal': {
        return this.#textFrom(token);
      }

      case 'strong': {
        return this.#markedFrom('strong', token);
      }

      case 'text': {
        if (token.raw.includes('`')) {
          this.#noteProblem('A backtick here is not a code span\'s', token.raw);
        }

        return this.#textFrom(token);
      }

      default: {
        throw this.#error(`Text of type \`${token.type}\``, token.raw);
      }
    }
  }

  /**
   * Reads marked text.
   *
   * @param {TypeNodeType} type The type of node to make.
   * @param {*} token The library's token.
   * @returns {DocNode} The node.
   */
  #markedFrom(type, token) {
    return new DocNode(type, {}, this.#inlinesFrom(token.tokens));
  }

  /**
   * Notes a problem.
   *
   * @param {string} what What it is.
   * @param {string} raw The text of it, or the empty string if it is none in
   *   particular.
   */
  #noteProblem(what, raw) {
    const [line] = raw.trim().split('\n');
    const shown  = (line === '') ? '.' : `: ${line.slice(0, 60)}`;

    this.#problems.push(`${this.#placeOf(raw)}: ${what}${shown}`);
  }

  /**
   * Gets the path which a relative destination names.
   *
   * @param {string} destination The destination, without any anchor.
   * @returns {string} The path, relative to the project directory.
   */
  #pathOf(destination) {
    return RelativeLink.resolve(
      this.#doc.path, decodeURIComponent(destination)).replace(/\/$/, '');
  }

  /**
   * Gets the place of a piece of text, for a report.
   *
   * @param {string} raw The text, which has not been advanced past.
   * @returns {string} The place of the line (by default the file's path, and
   *   the line), which is that of where the reading has come to if the text is
   *   not found as it is.
   */
  #placeOf(raw) {
    const at   = this.#find(raw.trim().split('\n')[0]) ?? this.#at;
    const line = this.#text.slice(0, at).split('\n').length;

    return this.#placeOfLine(line);
  }

  /**
   * Gets what a link's destination names.
   *
   * @param {string} destination The destination.
   * @returns {Record<string, ?string>} The attributes of a `link` to it.
   */
  #targetOf(destination) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(destination)) {
      return { url: destination };
    } else if ((destination === '') || destination.startsWith('/')) {
      throw this.#error('Link which is not relative', `(${destination})`);
    }

    const [written, hash] = destination.split('#');
    const path   = (written === '') ? this.#doc.path : this.#pathOf(written);
    const anchor = (hash === undefined) ? null : decodeURIComponent(hash);
    const page   = this.#pageOf(path);

    return (page === null) ? { path, anchor } : { page, anchor };
  }

  /**
   * Reads text.
   *
   * @param {*} token The library's token.
   * @returns {DocNode} The node.
   */
  #textFrom(token) {
    try {
      return DocNode.text(HtmlUtil.unescape(token.raw));
    } catch {
      throw this.#error('Unknown character reference', token.raw);
    }
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyMap<string, TypeCodeKind>} What a block with each info
   * string is. GitHub has no highlighter for Flan, FVAL1, or the notation for
   * types, so each has the name of another language.
   */
  static #CODE_KINDS = new Map([
    ['',        'other'],
    ['console', 'console'],
    ['json5',   'fval1'],
    ['scala',   'flan'],
    ['ts',      'types']
  ]);

  /** @type {ReadonlyMap<string, TypeNodeType>} The node of each element. */
  static #ELEMENTS = new Map([['code', 'code'], ['i', 'variable']]);

  /**
   * @type {ReadonlyMap<TypeCodeKind, ReadonlyArray<TypeLanguage>>} The
   * languages which each kind of block may be in. One of type `other` may be a
   * signature, which Markdown does not tell from anything else, and one of
   * FVAL1 the shape of a value, with types in it.
   */
  static #LANGUAGES = new Map([
    ['flan',  ['flan']],
    ['fval1', ['fval1', 'types']],
    ['other', ['types']],
    ['types', ['types']]
  ]);

  static {
    Object.freeze(this);
  }
}
