import { FencedBlock } from './FencedBlock.js';
import { MarkdownHeading } from './MarkdownHeading.js';
import { MarkdownLink } from './MarkdownLink.js';

/**
 * A Markdown file, read as far as the documentation tools need: its fenced
 * code blocks, the links in its prose, and its headings, with their anchors.
 * Runtime-neutral (no file access): callers hand in the path and text.
 *
 * This is not a full CommonMark parser. A fence is a line of three or more
 * backticks or tildes, at any indentation (so that a fence inside a list item
 * counts), closed by a line of at least as many of the same character. Prose
 * is everything outside the fences, less code spans and HTML comments. A link
 * is a `](<destination>)` in prose (an inline link or image, whose text may
 * span lines), or an HTML `src="..."` or `href="..."`. Headings are ATX
 * (`# ...`) and setext (a line underlined with `=` or `-`), and their anchors
 * follow GitHub's rules: the heading's text, lowercased, with everything but
 * letters, marks, numbers, connector punctuation, spaces, and hyphens
 * removed, and spaces made hyphens; a repeat gets `-1`, `-2`, and so on.
 */
export class MarkdownDoc {
  /** @type {string} The path, as given. */
  #path;

  /** @type {string} The text, as given. */
  #text;

  /** @type {ReadonlyArray<FencedBlock>} The fenced blocks, in order. */
  #blocks;

  /** @type {ReadonlyArray<MarkdownLink>} The links, in order. */
  #links;

  /** @type {ReadonlyArray<MarkdownHeading>} The headings, in order. */
  #headings;

  /**
   * Constructs an instance.
   *
   * @param {string} path The path, for reports.
   * @param {string} text The text.
   */
  constructor(path, text) {
    const lines = text.split('\n');
    const prose = [...lines];

    this.#path   = path;
    this.#text   = text;
    this.#blocks = Object.freeze(MarkdownDoc.#findBlocks(lines, prose));

    const proseText = MarkdownDoc.#blankOut(prose.join('\n'));

    this.#links    = Object.freeze(MarkdownDoc.#findLinks(proseText));
    this.#headings = Object.freeze(
      MarkdownDoc.#findHeadings(proseText.split('\n'), prose));

    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {Set<string>} The anchors the headings make, as a new set on
   * each call.
   */
  get anchors() {
    return new Set(this.#headings.map((heading) => heading.anchor));
  }

  /** @returns {ReadonlyArray<FencedBlock>} The fenced blocks, in order. */
  get blocks() {
    return this.#blocks;
  }

  /** @returns {ReadonlyArray<MarkdownHeading>} The headings, in order. */
  get headings() {
    return this.#headings;
  }

  /** @returns {ReadonlyArray<MarkdownLink>} The links, in order. */
  get links() {
    return this.#links;
  }

  /** @returns {string} The path. */
  get path() {
    return this.#path;
  }

  /**
   * Gets the text with each link's destination replaced by what a function
   * makes of it, and everything else as it was.
   *
   * @param {(destination: string) => string} replace The function.
   * @returns {string} The text.
   */
  textWithLinks(replace) {
    let result = '';
    let at     = 0;

    for (const { offset, destination } of this.#links) {
      result += this.#text.slice(at, offset) + replace(destination);
      at = offset + destination.length;
    }

    return result + this.#text.slice(at);
  }

  //
  // Static members
  //

  /** @type {RegExp} Matcher for a fence line. */
  static #FENCE_REGEX = /^(\s*)(`{3,}|~{3,})(.*)$/;

  /** @type {RegExp} Matcher for a line holding just an HTML comment. */
  static #COMMENT_LINE_REGEX = /^\s*<!--(.*)-->\s*$/;

  /**
   * @type {RegExp} Matcher for a link destination in prose: a `](...)`,
   * with an optional title, or an HTML `src` or `href` attribute.
   */
  static #LINK_REGEX =
    /\]\(\s*(<[^<>\n]*>|[^\s()<]*(?:\([^\s()]*\)[^\s()]*)*)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)|\b(?:src|href)="([^"]*)"/g;

  /** @type {RegExp} Matcher for an ATX heading. */
  static #ATX_REGEX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;

  /** @type {RegExp} Matcher for a setext heading's underline. */
  static #SETEXT_REGEX = /^ {0,3}(=+|-+)[ \t]*$/;

  /**
   * Makes the anchor (GitHub's "slug") for a heading's text, before any
   * de-duplicating suffix. Based on `github-slugger`'s `slug()` (see this
   * tooling's `README.md`), and removing what its `script/generate-regex.js`
   * removes: everything but letters, marks, decimal and letter numbers,
   * connector punctuation, surrogates, the space, `-`, and anything
   * alphabetic (such as a circled letter, a symbol). Its tables are Unicode
   * 13's, and the regular expression here uses the engine's, so the two can
   * differ only for characters assigned since.
   *
   * @param {string} heading The heading's text, as written in Markdown.
   * @returns {string} The anchor.
   */
  static slugOf(heading) {
    const codes = [];
    let   text  = heading.replace(/(`+)(.+?)\1/g, (...match) => {
      codes.push(match[2]);
      return `\uE000${codes.length - 1}\uE000`;
    });

    text = text
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<[^>]*>/g, '')
      .replace(/\*+/g, '')
      .replace(/(^|[^\p{L}\p{N}])_+|_+(?=[^\p{L}\p{N}]|$)/gu, '$1')
      .replace(/\uE000(\d+)\uE000/g, (...match) => codes[Number(match[1])]);

    return text
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{Nd}\p{Nl}\p{Pc}\p{Cs}\p{Alphabetic} -]/gu, '')
      .replace(/ /g, '-');
  }

  /**
   * Finds the fenced blocks, and blanks their lines (fences included, each
   * character made a space, so that offsets stay as they were) in the given
   * copy of the lines, leaving the prose.
   *
   * @param {Array<string>} lines The lines.
   * @param {Array<string>} prose The copy to blank the blocks out of.
   * @returns {Array<FencedBlock>} The blocks.
   */
  static #findBlocks(lines, prose) {
    const blocks = [];

    for (let at = 0; at < lines.length; at++) {
      const open = MarkdownDoc.#FENCE_REGEX.exec(lines[at]);

      if (!open || (open[2][0] === '`' && open[3].includes('`'))) {
        continue;
      }

      const [, indent, fence, info] = open;
      const content = [];
      const start   = at;

      for (at++; at < lines.length; at++) {
        const close = MarkdownDoc.#FENCE_REGEX.exec(lines[at]);

        if (close && (close[2][0] === fence[0])
            && (close[2].length >= fence.length) && (close[3].trim() === '')) {
          break;
        }

        content.push(MarkdownDoc.#unindent(lines[at], indent.length));
      }

      for (let i = start; (i <= at) && (i < lines.length); i++) {
        prose[i] = ' '.repeat(lines[i].length);
      }

      blocks.push(new FencedBlock(
        start + 1, info.trim(), content,
        MarkdownDoc.#commentBefore(lines, start)));
    }

    return blocks;
  }

  /**
   * Finds the HTML comment on the nearest non-blank line before the given
   * one.
   *
   * @param {Array<string>} lines The lines.
   * @param {number} at The index of the line.
   * @returns {?string} The comment's text, trimmed, or `null`.
   */
  static #commentBefore(lines, at) {
    let i = at - 1;

    while ((i >= 0) && (lines[i].trim() === '')) {
      i--;
    }

    const match =
      (i >= 0) ? MarkdownDoc.#COMMENT_LINE_REGEX.exec(lines[i]) : null;

    return match ? match[1].trim() : null;
  }

  /**
   * Removes up to the given number of leading spaces from a line.
   *
   * @param {string} line The line.
   * @param {number} count The most to remove.
   * @returns {string} The line, unindented.
   */
  static #unindent(line, count) {
    let i = 0;

    while ((i < count) && (line[i] === ' ')) {
      i++;
    }

    return line.slice(i);
  }

  /**
   * Replaces code spans and HTML comments in prose with spaces, keeping line
   * breaks, so that offsets and line numbers stay as they were. A run of
   * backticks opens a code span only if a run of the same length closes it
   * before the paragraph ends.
   *
   * @param {string} text The prose.
   * @returns {string} The prose, blanked out.
   */
  static #blankOut(text) {
    const blank = (s) => s.replace(/[^\n]/g, ' ');
    let   result = '';
    let   at     = 0;

    while (at < text.length) {
      if (text.startsWith('<!--', at)) {
        const end  = text.indexOf('-->', at + 4);
        const stop = (end < 0) ? text.length : end + 3;
        result += blank(text.slice(at, stop));
        at = stop;
      } else if (text[at] === '`') {
        let run = 1;
        while (text[at + run] === '`') {
          run++;
        }

        const close = MarkdownDoc.#closingRun(text, at + run, run);

        if (close < 0) {
          result += text.slice(at, at + run);
          at += run;
        } else {
          result += blank(text.slice(at, close + run));
          at = close + run;
        }
      } else {
        result += text[at];
        at++;
      }
    }

    return result;
  }

  /**
   * Finds the backtick run of exactly the given length which closes a code
   * span, before the paragraph ends (a blank line).
   *
   * @param {string} text The text.
   * @param {number} from Where to start looking.
   * @param {number} run The length of the opening run.
   * @returns {number} The index of the closing run, or `-1` if there is none.
   */
  static #closingRun(text, from, run) {
    const paragraphEnd = text.slice(from).search(/\n[ \t]*\n/);
    const limit        = (paragraphEnd < 0) ? text.length : from + paragraphEnd;
    let   at           = from;

    while (at < limit) {
      if (text[at] !== '`') {
        at++;
        continue;
      }

      let length = 1;
      while (text[at + length] === '`') {
        length++;
      }

      if (length === run) {
        return at;
      }

      at += length;
    }

    return -1;
  }

  /**
   * Finds the links in prose.
   *
   * @param {string} text The prose, blanked out.
   * @returns {Array<MarkdownLink>} The links.
   */
  static #findLinks(text) {
    const links = [];

    for (const match of text.matchAll(MarkdownDoc.#LINK_REGEX)) {
      let destination = match[1] ?? match[2];

      if (destination.startsWith('<')) {
        destination = destination.slice(1, -1);
      }

      const offset = match.index + match[0].indexOf(destination);
      const line   = text.slice(0, offset).split('\n').length;

      links.push(new MarkdownLink(line, offset, destination));
    }

    return links;
  }

  /**
   * Finds the headings.
   *
   * @param {Array<string>} lines The prose lines, blanked out (so that a
   *   heading's code spans are gone), for finding headings.
   * @param {Array<string>} prose The prose lines as written, for their text.
   * @returns {Array<MarkdownHeading>} The headings.
   */
  static #findHeadings(lines, prose) {
    const headings = [];
    const counts   = new Map();

    // The numbering of a repeat is based on `github-slugger`'s
    // `BananaSlug.slug()`.
    const add = (level, text) => {
      const slug  = MarkdownDoc.slugOf(text);
      const count = counts.get(slug) ?? 0;

      counts.set(slug, count + 1);
      headings.push(new MarkdownHeading(
        level, text, (count === 0) ? slug : `${slug}-${count}`));
    };

    for (let i = 0; i < lines.length; i++) {
      const atx = MarkdownDoc.#ATX_REGEX.exec(lines[i]);

      if (atx) {
        const match = MarkdownDoc.#ATX_REGEX.exec(prose[i]);
        add(atx[1].length, match?.[2] ?? '');
      } else if ((i + 1 < lines.length)
          // As written, since a title may be nothing but a code span.
          && (prose[i].trim() !== '')
          && !/^\s*([*+-]|\d+\.)\s/.test(lines[i])
          && ((i === 0) || (lines[i - 1].trim() === ''))
          && MarkdownDoc.#SETEXT_REGEX.test(lines[i + 1])) {
        add(lines[i + 1].trim().startsWith('=') ? 1 : 2, prose[i].trim());
        i++;
      }
    }

    return headings;
  }

  static {
    Object.freeze(this);
  }
}
