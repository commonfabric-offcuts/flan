import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { HighlightedCode } from './HighlightedCode.js';
import { TypeNotation } from './TypeNotation.js';

/** @typedef {import('./CodePart.js').TypeLanguage} TypeLanguage */
/** @typedef {import('./CodePart.js').TypeSegment} TypeSegment */

/**
 * Highlights code with the Tree-sitter CLI and the project's own grammars, the
 * ones the editor tooling has. Node-only.
 *
 * The CLI takes any number of files in one run, so each grammar has two runs in
 * all: one which tells which files parse with no error, and one which
 * highlights those. What does not parse is not highlighted, since the CLI would
 * guess at it.
 */
export class Highlighter {
  /** @type {string} The path of the CLI. */
  #cliPath;

  /** @type {string} The directory which has each built grammar's directory. */
  #grammarsDir;

  /** @type {string} The directory for the files which the CLI reads. */
  #workDir;

  /**
   * @type {Map<string, ?HighlightedCode>} What each text in each language is
   * as highlighted, or `null` if it does not parse, by `#keyOf()`.
   */
  #results = new Map();

  /**
   * Constructs an instance.
   *
   * @param {string} cliPath The path of the CLI.
   * @param {string} grammarsDir The directory which has each built grammar's
   *   directory, <code>tree-sitter-<i>name</i></code>.
   * @param {string} workDir The directory for the files which the CLI reads,
   *   which is made anew.
   */
  constructor(cliPath, grammarsDir, workDir) {
    this.#cliPath     = cliPath;
    this.#grammarsDir = grammarsDir;
    this.#workDir     = workDir;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Gets a segment as highlighted.
   *
   * @param {TypeSegment} segment The segment, one of those which
   *   {@link highlightAll} was given.
   * @returns {?HighlightedCode} It as highlighted in the first of its languages
   *   which it parses as, or `null` if it parses as none.
   */
  get({ text, languages }) {
    for (const language of languages) {
      const result = this.#results.get(Highlighter.#keyOf(language, text));

      if (result) {
        return result;
      }
    }

    return null;
  }

  /**
   * Highlights segments, for {@link get} to find.
   *
   * @param {Array<TypeSegment>} segments The segments.
   */
  highlightAll(segments) {
    const flan  = new Map();
    const fval1 = new Map();

    for (const { text, languages } of segments) {
      for (const language of languages) {
        const key = Highlighter.#keyOf(language, text);

        if (language === 'types') {
          const notation = new TypeNotation(text);

          flan.set(key, {
            text:    notation.standIn,
            restore: (highlighted) => notation.restore(highlighted)
          });
        } else {
          const texts = (language === 'flan') ? flan : fval1;
          texts.set(key, { text, restore: (highlighted) => highlighted });
        }
      }
    }

    rmSync(this.#workDir, { recursive: true, force: true });
    this.#highlightWith('flan', 'flan', flan);
    this.#highlightWith('fval1', 'fval', fval1);
  }

  /**
   * Highlights texts with one grammar.
   *
   * @param {string} grammar The name of the grammar.
   * @param {string} suffix The suffix of a file's name in its syntax.
   * @param {Map<string, { text: string,
   *   restore: (highlighted: HighlightedCode) => HighlightedCode }>} texts Each
   *   text, by its key in the results, with a function which makes the result
   *   of the text as highlighted.
   */
  #highlightWith(grammar, suffix, texts) {
    const dir   = join(this.#workDir, grammar);
    const items = [...texts].map(([key, item], i) =>
      ({ key, ...item, path: join(dir, `${i}.${suffix}`) }));

    if (items.length === 0) {
      return;
    }

    mkdirSync(dir, { recursive: true });

    for (const { path, text } of items) {
      writeFileSync(path, `${text}\n`);
    }

    const summary = this.#run(grammar, items, ['parse', '--quiet', '--json-summary']);

    // Before the summary is a line for each file which does not parse.
    const parses = JSON.parse(summary.slice(summary.search(/^\{$/m)))
      .parse_summaries;
    const parsed = items.filter(({ path }, i) => {
      if (parses[i]?.file !== path) {
        throw new Error(`The Tree-sitter CLI gave no summary for ${path}.`);
      }

      return parses[i].successful;
    });

    for (const { key } of items) {
      this.#results.set(key, null);
    }

    if (parsed.length === 0) {
      return;
    }

    const highlighted = HighlightedCode.allFromHtml(this.#run(grammar, parsed,
      ['highlight', '--html', '--layout', 'fragment', '--style', 'minimal']));

    for (const [i, { key, path, text, restore }] of parsed.entries()) {
      if (highlighted[i]?.text !== text) {
        throw new Error(`The Tree-sitter CLI changed the text of ${path}.`);
      }

      this.#results.set(key, restore(highlighted[i]));
    }
  }

  /**
   * Runs the CLI over files.
   *
   * @param {string} grammar The name of the grammar.
   * @param {Array<{ path: string }>} items The files.
   * @param {Array<string>} args The arguments, but for the files.
   * @returns {string} What it writes to stdout.
   */
  #run(grammar, items, args) {
    const listPath   = join(this.#workDir, `${grammar}.list`);
    const configPath = join(this.#workDir, 'config.json');

    writeFileSync(listPath, `${items.map(({ path }) => path).join('\n')}\n`);
    writeFileSync(configPath, JSON.stringify(HighlightedCode.CLI_CONFIG));

    const { error, signal, status, stdout, stderr } = spawnSync(
      this.#cliPath,
      [...args, '--config-path', configPath, '--paths', listPath], {
        cwd:       join(this.#grammarsDir, `tree-sitter-${grammar}`),
        encoding:  'utf-8',
        maxBuffer: Infinity
      });

    // `parse` exits with status 1 if any file does not parse, and still writes
    // its summary.
    const isFine = (status === 0)
      || ((status === 1) && (args[0] === 'parse') && /^\{$/m.test(stdout));

    if (!isFine) {
      throw new Error(`The Tree-sitter CLI failed (${error?.message ?? signal ?? status}):\n${stderr}`);
    }

    return stdout;
  }

  //
  // Static members
  //

  /**
   * Makes the key of a text in the results.
   *
   * @param {TypeLanguage} language The language.
   * @param {string} text The text.
   * @returns {string} The key.
   */
  static #keyOf(language, text) {
    return `${language}:${text}`;
  }

  static {
    Object.freeze(this);
  }
}
