/**
 * @typedef {'flan' | 'fval1' | 'types' | 'signature' | 'console'
 *   | 'other'} TypeCodeKind What a block of code is: a program in Flan, a value
 *   in FVAL1, a declaration of a type, the signature of a function or of a
 *   value, a session at a shell, or something else, such as a grammar.
 */
/**
 * @typedef {'flan' | 'fval1' | 'types'} TypeLanguage A language which code can
 *   be highlighted as: Flan, FVAL1, or the notation of `TypeNotation`.
 */
/**
 * @typedef {{ text: string, languages: ReadonlyArray<TypeLanguage> }}
 *   TypeSegment A piece of code, and the languages it may be in. It is
 *   highlighted as the first of them which it can be parsed as.
 */

/**
 * A part of a code block, of one or more whole lines: what a person types at
 * one prompt, what a command writes, or a whole block with neither.
 */
export class CodePart {
  /** @type {ReadonlyArray<TypeSegment>} The code, in order. */
  #segments;

  /** @type {string} The prompt of the first line. */
  #prompt;

  /** @type {string} The prompt of each other line. */
  #nextPrompt;

  /** @type {boolean} Whether this is what a command writes. */
  #isOutput;

  /**
   * Constructs an instance.
   *
   * @param {Array<TypeSegment>} segments The code.
   * @param {{ prompt?: string, nextPrompt?: string, isOutput?: boolean }}
   *   [options] The prompts, by default empty, and whether this is what a
   *   command writes, by default `false`.
   */
  constructor(segments, options = {}) {
    const { prompt = '', nextPrompt = '', isOutput = false } = options;

    this.#segments   = Object.freeze([...segments]);
    this.#prompt     = prompt;
    this.#nextPrompt = nextPrompt;
    this.#isOutput   = isOutput;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {boolean} Whether this is what a command writes. */
  get isOutput() {
    return this.#isOutput;
  }

  /** @returns {string} The prompt of each line but the first. */
  get nextPrompt() {
    return this.#nextPrompt;
  }

  /** @returns {string} The prompt of the first line. */
  get prompt() {
    return this.#prompt;
  }

  /** @returns {ReadonlyArray<TypeSegment>} The code, in order. */
  get segments() {
    return this.#segments;
  }

  //
  // Static members
  //

  /**
   * @type {RegExp} Matcher for a command as far as the end of the program it
   * gives to `--eval`, where that is the whole of an argument in single quotes.
   */
  static #EVAL_REGEX = /^(.*?\s--eval[ =]')([^']+)(?='(?:[\s;)|]|$))/s;

  /**
   * Makes the parts of a session at a shell. An entry of an interactive
   * session of `flan` is Flan, and so is the program in single quotes after a
   * command's `--eval`. The rest of a command is not in any language, and
   * neither is what a command writes.
   *
   * @param {ReadonlyArray<string>} lines The session's lines.
   * @param {ReadonlyArray<{ at: number, text: string,
   *   output: ReadonlyArray<string>, entries: ?ReadonlyArray<string> }>}
   *   commands The commands: the index of the line each begins at, its text,
   *   the lines it writes, and, for an interactive session, its entries.
   *   Between one and the next are only blank lines.
   * @returns {Array<CodePart>} The parts, which have all of the lines.
   */
  static allOfSession(lines, commands) {
    const parts = [];
    let   next  = 0;

    const addOutput = (output) => {
      if (output.length !== 0) {
        parts.push(new CodePart(
          [{ text: output.join('\n'), languages: [] }], { isOutput: true }));
      }
    };

    for (const { at, text, output, entries } of commands) {
      let outputAt = 0;

      addOutput(lines.slice(next, at));
      parts.push(
        new CodePart(CodePart.#segmentsOfCommand(text), { prompt: '$ ' }));

      for (const entry of entries ?? []) {
        const from = output.findIndex(
          (line, i) => (i >= outputAt) && line.startsWith('> '));

        addOutput(output.slice(outputAt, from));
        parts.push(new CodePart([{ text: entry, languages: ['flan'] }],
          { prompt: '> ', nextPrompt: '| ' }));
        outputAt = from + entry.split('\n').length;
      }

      addOutput(output.slice(outputAt));
      next = at + text.split('\n').length + output.length;
    }

    addOutput(lines.slice(next));

    return parts;
  }

  /**
   * Takes a command apart.
   *
   * @param {string} command The command.
   * @returns {Array<TypeSegment>} The segments.
   */
  static #segmentsOfCommand(command) {
    const match = CodePart.#EVAL_REGEX.exec(command);

    return (match === null)
      ? [{ text: command, languages: [] }]
      : [
        { text: match[1], languages: [] },
        { text: match[2], languages: ['flan'] },
        { text: command.slice(match[0].length), languages: [] }
      ];
  }

  static {
    Object.freeze(this);
  }
}
