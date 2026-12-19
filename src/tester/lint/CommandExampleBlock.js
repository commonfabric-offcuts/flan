import { CommandExample } from './CommandExample.js';

/**
 * One example block of a Markdown page, as `docs/development/building.md`
 * ("Command examples") specifies them. Runtime-neutral: callers hand in a
 * `MarkdownDoc`.
 *
 * An example block is a fenced block with the info string `console` (which
 * GitHub highlights as a shell session) whose first non-blank line begins
 * with `$ `. It holds `CommandExample`s, separated by blank lines; anything
 * but a `$ ` line after a blank line is malformed. So is an interactive
 * session whose transcript does not begin with an entry. So is a block with no
 * info string whose first non-blank line begins with `$ `, which would
 * otherwise go unchecked, and a `console` block whose first non-blank line
 * does not.
 *
 * An example block is skipped when the line before it (blank lines aside) is
 * the HTML comment `<!-- examples: skip: <reason> -->`; any other comment
 * starting `examples:`, or that one before a block which is not an example
 * block, is malformed.
 */
export class CommandExampleBlock {
  /** @type {string} The path of the page. */
  #path;

  /** @type {number} The 1-based line of the opening fence. */
  #line;

  /** @type {ReadonlyArray<CommandExample>} The examples, in order. */
  #examples;

  /** @type {?string} Why the block is skipped, or `null` if it is run. */
  #skipReason;

  /**
   * Constructs an instance.
   *
   * @param {string} path The path of the page.
   * @param {number} line The line of the opening fence.
   * @param {Array<CommandExample>} examples The examples.
   * @param {?string} skipReason Why the block is skipped, or `null`.
   */
  constructor(path, line, examples, skipReason) {
    this.#path       = path;
    this.#line       = line;
    this.#examples   = Object.freeze([...examples]);
    this.#skipReason = skipReason;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {ReadonlyArray<CommandExample>} The examples, in order. */
  get examples() {
    return this.#examples;
  }

  /** @returns {number} The line of the opening fence. */
  get line() {
    return this.#line;
  }

  /** @returns {string} The path of the page. */
  get path() {
    return this.#path;
  }

  /** @returns {?string} Why the block is skipped, or `null` if it is run. */
  get skipReason() {
    return this.#skipReason;
  }

  //
  // Static members
  //

  /** @type {string} The info string of an example block. */
  static #INFO = 'console';

  /** @type {RegExp} Matcher for a comment addressed to this check. */
  static #MARKER_REGEX = /^examples:/;

  /** @type {RegExp} Matcher for the skip marker. */
  static #SKIP_REGEX = /^examples: skip: (\S.*)$/;

  /**
   * Finds the example blocks of a page.
   *
   * @param {object} doc The page, a `MarkdownDoc`.
   * @returns {Array<CommandExampleBlock>} The blocks, in order.
   * @throws {Error} Thrown if a block or a marker is malformed, with the path
   *   and line.
   */
  static allIn(doc) {
    const result = [];

    for (const block of doc.blocks) {
      const comment   = block.comment ?? '';
      const isMarker  = CommandExampleBlock.#MARKER_REGEX.test(comment);
      const skipMatch = CommandExampleBlock.#SKIP_REGEX.exec(comment);
      const first     = block.lines.find((line) => line.trim() !== '');
      const isSession = first?.startsWith('$ ') ?? false;
      const isExample = (block.info === CommandExampleBlock.#INFO) && isSession;

      if ((block.info === '') && isSession) {
        throw new Error(`${doc.path}:${block.line}: Expected the info string \`${CommandExampleBlock.#INFO}\` on a command example's block.`);
      } else if ((block.info === CommandExampleBlock.#INFO) && !isSession) {
        throw new Error(`${doc.path}:${block.line}: Expected a \`${CommandExampleBlock.#INFO}\` block to begin with a \`$ \` command.`);
      }

      if (isMarker && !(skipMatch && isExample)) {
        throw new Error(`${doc.path}:${block.line}: Expected \`<!-- examples: skip: <reason> -->\` before an example block, found \`<!-- ${comment} -->\`.`);
      }

      if (isExample) {
        result.push(new CommandExampleBlock(
          doc.path, block.line,
          CommandExampleBlock.#examplesOf(doc.path, block),
          skipMatch?.[1] ?? null));
      }
    }

    return result;
  }

  /**
   * Reads the examples of one example block.
   *
   * @param {string} path The path, for errors.
   * @param {object} block The `FencedBlock`.
   * @returns {Array<CommandExample>} The examples.
   */
  static #examplesOf(path, block) {
    const lines    = block.lines;
    const examples = [];
    let   at       = 0;

    // The 1-based line of the block's content line at the given index.
    const lineOf = (i) => block.line + 1 + i;

    while (at < lines.length) {
      if (lines[at].trim() === '') {
        at++;
        continue;
      }

      if (!lines[at].startsWith('$ ')) {
        throw new Error(`${path}:${lineOf(at)}: Expected \`$ \` to start an example after a blank line.`);
      }

      const commandAt = at;
      let   text      = lines[at].slice(2);

      for (at++; CommandExample.continues(text); at++) {
        if (at >= lines.length) {
          throw new Error(`${path}:${lineOf(commandAt)}: The command continues past the end of the block.`);
        }
        text += `\n${lines[at]}`;
      }

      const output = [];

      for (; at < lines.length; at++) {
        const line = lines[at];

        if ((line.trim() === '') || line.startsWith('$ ')) {
          break;
        }

        output.push(line);
      }

      const example = new CommandExample(lineOf(commandAt), text, output);

      if ((example.entries !== null) && !output[0]?.startsWith('> ')) {
        throw new Error(`${path}:${lineOf(commandAt)}: Expected \`> \` and an entry after the command of an interactive session.`);
      }

      examples.push(example);
    }

    return examples;
  }

  static {
    Object.freeze(this);
  }
}
