import { CaseFile } from './CaseFile.js';
import { LabsFixtures } from './LabsFixtures.js';
import { TidyPlan } from './TidyPlan.js';

/** @typedef {import('./CaseFile.js').SourceFile} SourceFile */
/** @typedef {import('./NamedFile.js').NamedFile} NamedFile */
/** @typedef {{ start: number, end: number }} Span */

/**
 * Planner of moves of files between sections of the conformance cases' case
 * files and files beside them, by the placement rule that
 * `conformance/README.md` states. Where the rule leaves a choice (a case whose
 * files are each a single line _may_ keep them inline), a tidy case keeps them
 * inline. A tidy case with no file of its own is a single file. An instance
 * plans for one case. Runtime-neutral (no file access): it takes the files'
 * texts, and `tidy-cases.js` carries out the plans.
 */
export class CaseTidier {
  /** @type {CaseFile} The case, as it stands. */
  #caseFile;

  /** @type {string} The case file's text, as it stands. */
  #text;

  /** @type {Function} The `values` decoder; see `CaseFile.parse()`. */
  #decodeValues;

  /**
   * @type {ReadonlyArray<string>} Names of the file sections of which the case
   * directory already has an identical copy.
   */
  #copied;

  /**
   * Constructs an instance.
   *
   * @param {CaseFile} caseFile The case, as it stands.
   * @param {string} text The case file's text.
   * @param {Function} decodeValues The `values` decoder.
   * @param {Array<string>} [copied] Names of the file sections of which the
   *   case directory already has an identical copy, as it does when a run was
   *   cut short. `caseFile` is parsed without those copies.
   */
  constructor(caseFile, text, decodeValues, copied = []) {
    this.#caseFile     = caseFile;
    this.#text         = text;
    this.#decodeValues = decodeValues;
    this.#copied       = copied;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Makes the plan. A plan which changes anything has been checked: the case
   * it makes parses, and has the same files and commands.
   *
   * @returns {TidyPlan} The plan.
   */
  plan() {
    const { path } = this.#caseFile;
    const external = this.#caseFile.files.filter((f) => f.span === null);
    const movable  = this.#caseFile.files.filter(
      (f) => (f.span !== null) && CaseTidier.#isMovable(this.#caseFile, f));
    const goOut    = [...external, ...movable]
      .some((f) => !CaseTidier.#mayStayInline(CaseTidier.#textOf(f)));
    const movedOut = goOut ? movable : [];
    const movedIn  = goOut ? [] : external;

    const problem = this.#nameProblemOf(movedOut);

    if (problem !== null) {
      return new TidyPlan(path, { problem });
    }

    const kept   = goOut ? external : [];
    const copied = goOut ? [] : this.#copied;
    const plan   = new TidyPlan(path, {
      movedOut:       movedOut.map((f) => f.name),
      movedIn:        [...movedIn.map((f) => f.name), ...copied],
      text:           goOut
        ? this.#textWithout(movedOut)
        : this.#textWith(movedIn),
      directoryFiles: [...kept, ...movedOut].map((f) => ({
        path: `${this.#caseFile.name}/${f.name}`,
        text: CaseTidier.#textOf(f)
      }))
    });

    const difference = plan.changes ? this.#differenceFrom(plan) : null;

    return (difference === null)
      ? plan
      : new TidyPlan(path, {
        problem: `${path}: Cannot tidy this case: ${difference}`
      });
  }

  /**
   * Finds how the case that a plan makes differs from the case as it stands,
   * as {@link CaseTidier.differenceBetween} does.
   *
   * @param {TidyPlan} plan The plan.
   * @returns {?string} The difference, or `null` if there is none.
   */
  #differenceFrom(plan) {
    const results = CaseFile.parseEach(
      [{ path: plan.tidyPath, text: plan.text }, ...plan.directoryFiles],
      this.#decodeValues);

    for (const { error, caseFile } of results) {
      if (caseFile === null) {
        return `the result does not parse: ${error?.message}`;
      }
    }

    return CaseTidier.differenceBetween(
      this.#caseFile, /** @type {CaseFile} */ (results[0].caseFile),
      plan.movedOut, plan.movedIn);
  }

  /**
   * Finds a problem with the names of the sections which are to move out.
   *
   * @param {Array<NamedFile>} movedOut The sections.
   * @returns {?string} The problem's message, or `null` if there is none.
   */
  #nameProblemOf(movedOut) {
    const { name: caseName, path } = this.#caseFile;

    for (const { line, name } of movedOut) {
      if (!CaseFile.isCaseDirectoryFile(`${caseName}/${name}`)) {
        return `${path}:${line}: Cannot move \`${name}\` to the case directory: the name is not one a file there may have.`;
      }
    }

    return null;
  }

  /**
   * Makes the case file's text with the given lines in place of its own,
   * ending as it does.
   *
   * @param {Array<string>} lines The lines.
   * @returns {string} The text.
   */
  #textOfLines(lines) {
    return `${lines.join('\n')}${this.#text.endsWith('\n') ? '\n' : ''}`;
  }

  /**
   * Makes the case file's text with files added to it as sections: after its
   * header comment, or at the top if it has none. A comment with no blank
   * line after it belongs to what follows it, and so is not a header.
   *
   * @param {Array<NamedFile>} files The files.
   * @returns {string} The text.
   */
  #textWith(files) {
    if (files.length === 0) {
      return this.#text;
    }

    const { lines }  = this.#caseFile;
    const commentEnd = lines.findIndex((line) => !line.startsWith('#'));
    const headerEnd  = (lines[commentEnd] === '') ? commentEnd : 0;
    const restStart  = lines.findIndex(
      (line, at) => (at >= headerEnd) && (line !== ''));
    const result     = lines.slice(0, headerEnd);

    if (headerEnd !== 0) {
      result.push('');
    }

    for (const file of files) {
      result.push(
        `${file.name}:`, CaseTidier.#textOf(file).slice(0, -1), '--', '');
    }

    return this.#textOfLines([...result, ...lines.slice(restStart)]);
  }

  /**
   * Makes the case file's text with sections removed. The blank lines on the
   * two sides of a cut become one run of them, as long as the longer of the
   * two, or none at the start or the end of the file. Neighboring sections
   * which are both removed make one cut.
   *
   * @param {Array<NamedFile>} files The sections, in order.
   * @returns {string} The text.
   */
  #textWithout(files) {
    const { lines } = this.#caseFile;
    const spans     = files.map((f) => CaseTidier.#spanOf(f));
    const result    = [];
    let   at        = 0;

    const skipBlanks = () => {
      const start = at;

      while (lines[at] === '') {
        at++;
      }

      return at - start;
    };

    for (let i = 0; i < spans.length; /*empty*/) {
      const { start } = spans[i];

      result.push(...lines.slice(at, start));

      let before = 0;

      while (result.at(-1) === '') {
        result.pop();
        before++;
      }

      // Pass over this section, and those after it which nothing but blank
      // lines separate from it.
      let after = 0;

      at = start;

      while ((i < spans.length) && (spans[i].start === at)) {
        at    = spans[i].end;
        after = skipBlanks();
        i++;
      }

      if ((result.length !== 0) && (at < lines.length)) {
        result.push(...new Array(Math.max(before, after)).fill(''));
      }
    }

    return this.#textOfLines([...result, ...lines.slice(at)]);
  }

  //
  // Static members
  //

  /**
   * @type {RegExp} Matcher for a line which would end a section, as the
   * parser's.
   */
  static #TERMINATOR_REGEX = /^--(?: no-newline| < \S+)?$/;

  /**
   * Finds how two parsed forms of a case differ, other than by the sections
   * which move: in what the harness sees of them, which is the files' names
   * and bytes, and the commands, in order, each with its text and its
   * expectations; and in the other lines of the case file, comments included.
   * Blank lines count, except next to a section which moves.
   *
   * @param {CaseFile} before The case before the move.
   * @param {CaseFile} after The case after it.
   * @param {ReadonlyArray<string>} [movedOut] Names of the files which move
   *   out of the case file.
   * @param {ReadonlyArray<string>} [movedIn] Names of the files which move
   *   into it.
   * @returns {?string} The first difference found, or `null` if there is
   *   none.
   */
  static differenceBetween(before, after, movedOut = [], movedIn = []) {
    const names = (caseFile) => caseFile.files.map((f) => f.name).sort();

    if (names(before).join('\n') !== names(after).join('\n')) {
      return 'the names of its files would change.';
    }

    for (const file of before.files) {
      const other = after.fileNamed(file.name);

      if (!(other && CaseTidier.#bytesEqual(file.bytes, other.bytes))) {
        return `the bytes of \`${file.name}\` would change.`;
      }
    }

    if (before.commands.length !== after.commands.length) {
      return 'the number of its commands would change.';
    }

    for (const [i, command] of before.commands.entries()) {
      const other = after.commands[i];
      const same  = (command.text === other.text)
        && (command.status === other.status)
        && (command.stdoutReference === other.stdoutReference)
        && (command.stderrReference === other.stderrReference)
        && (command.needs.join(' ') === other.needs.join(' '))
        && CaseTidier.#bytesEqual(command.stdout, other.stdout)
        && CaseTidier.#bytesEqual(command.stderr, other.stderr);

      if (!same) {
        return `the command at line ${command.line} would change.`;
      }
    }

    const moved    = [...movedOut, ...movedIn];
    const oldLines = CaseTidier.#linesWithout(before, moved);
    const newLines = CaseTidier.#linesWithout(after, moved);

    for (const [i, { at, line, blanks }] of oldLines.entries()) {
      const other = newLines[i] ?? null;
      const same  = (line === other?.line)
        && ((blanks === null) || (other.blanks === null)
          || (blanks === other.blanks));

      if (!same) {
        return `what is at line ${at + 1} of the case file, or just before it, would change.`;
      }
    }

    // The end of the file counts as a line, so there are no more new ones.
    return null;
  }

  /**
   * Plans the tidying of each case. The cases under `labs/` are generated, each
   * a single file, so there is no plan for one, unless it or a file there has a
   * problem.
   *
   * @param {ReadonlyArray<SourceFile>} files Every file under the conformance
   *   directory, with paths relative to it.
   * @param {Function} decodeValues The `values` decoder; see
   *   `CaseFile.parse()`.
   * @param {string} [only] Text which the path of a case file must contain for
   *   the case to be planned for.
   * @returns {Array<TidyPlan>} A plan per case, including those for which
   *   nothing changes, and one with a problem per file whose path is wrong.
   */
  static planAll(files, decodeValues, only = '') {
    const texts       = new Map(files.map(({ path, text }) => [path, text]));
    const isGenerated = (path) => path.startsWith(`${LabsFixtures.DIR}/`);
    const result      = [];

    // A run which was killed may leave one of these. The case file beside it
    // is whole.
    for (const { path } of files) {
      if (TidyPlan.isTemporaryPath(path) && path.includes(only)) {
        result.push(new TidyPlan(path, {
          problem: `${path}: This is left from a run of the tidying tool which was cut short. Delete it: the case has lost nothing.`
        }));
      }
    }

    const rest = files.filter(({ path }) => !TidyPlan.isTemporaryPath(path));

    for (const parsed of CaseFile.parseEach(rest, decodeValues)) {
      const { path, error } = parsed;
      let   { caseFile }    = parsed;
      let   copied          = [];

      if (!path.includes(only)) {
        continue;
      } else if (caseFile === null) {
        ({ caseFile, copied } =
          CaseTidier.#parseWithoutCopies(path, rest, decodeValues));
      }

      if (caseFile === null) {
        result.push(new TidyPlan(path, { problem: error?.message ?? '' }));
      } else if (!isGenerated(path)) {
        const text = texts.get(path) ?? '';
        result.push(
          new CaseTidier(caseFile, text, decodeValues, copied).plan());
      } else if (CaseFile.isDirectoryForm(path)) {
        result.push(new TidyPlan(path, {
          problem: `${path}: A generated case must be a single file, with its files inline.`
        }));
      }
    }

    return result;
  }

  /**
   * Indicates whether two byte sequences are equal.
   *
   * @param {Uint8Array} a One.
   * @param {Uint8Array} b The other.
   * @returns {boolean} `true` iff they are equal.
   */
  static #bytesEqual(a, b) {
    return (a.length === b.length) && a.every((x, i) => x === b[i]);
  }

  /**
   * Indicates whether a file section may move to the case directory: it is
   * not a `values` section, and its text is not fragile.
   *
   * @param {CaseFile} caseFile The case.
   * @param {NamedFile} file The section.
   * @returns {boolean} `true` iff it may.
   */
  static #isMovable(caseFile, file) {
    const header = caseFile.lines[CaseTidier.#spanOf(file).start];

    return !header.endsWith(': values')
      && (CaseFile.fragilityOf(CaseTidier.#textOf(file)) === null);
  }

  /**
   * Gets the lines of a case file which are neither blank nor in one of the
   * given file sections, each with the number of blank lines just before it.
   * The end of the file counts as a line.
   *
   * @param {CaseFile} caseFile The case.
   * @param {ReadonlyArray<string>} names Names of the sections to leave out.
   * @returns {Array<{ at: number, line: ?string, blanks: ?number }>} Each
   *   line's index, its text (`null` for the end), and the number of blank
   *   lines, or `null` if there is a section left out among them.
   */
  static #linesWithout(caseFile, names) {
    const { files, lines } = caseFile;
    const leftOut          = new Set();

    for (const file of files) {
      if (names.includes(file.name) && (file.span !== null)) {
        for (let at = file.span.start; at < file.span.end; at++) {
          leftOut.add(at);
        }
      }
    }

    const result = [];

    /** @type {?number} */
    let blanks = 0;

    for (const [at, line] of [...lines, null].entries()) {
      if (leftOut.has(at)) {
        blanks = null;
      } else if (line === '') {
        blanks = (blanks === null) ? null : (blanks + 1);
      } else {
        result.push({ at, line, blanks });
        blanks = 0;
      }
    }

    return result;
  }

  /**
   * Indicates whether a text which is not fragile may be inline in a tidy
   * case: it is a single line, and not one which would end its section.
   *
   * @param {string} text The text.
   * @returns {boolean} `true` iff it may.
   */
  static #mayStayInline(text) {
    return (text.indexOf('\n') === text.length - 1)
      && !CaseTidier.#TERMINATOR_REGEX.test(text.slice(0, -1));
  }

  /**
   * Parses a case which does not parse as it stands, without the files in its
   * case directory which are identical copies of its file sections, if it has
   * any: a run which was cut short leaves those, and the case means the same
   * without them.
   *
   * @param {string} path The case file's path.
   * @param {ReadonlyArray<SourceFile>} files Every file.
   * @param {Function} decodeValues The `values` decoder.
   * @returns {{ caseFile: ?CaseFile, copied: Array<string> }} The case, and
   *   the names of the copies; or `null` and no names, if leaving out such
   *   copies does not make it parse.
   */
  static #parseWithoutCopies(path, files, decodeValues) {
    const failed    = { caseFile: null, copied: [] };
    const prefix    = `${CaseFile.nameOf(path)}/`;
    const inside    = files.filter(
      (f) => f.path.startsWith(prefix) && (f.path !== path));
    const caseText  = files.find((f) => f.path === path)?.text ?? null;
    const headers   = new Set(caseText?.split('\n') ?? []);
    const nameOf    = (file) => file.path.slice(prefix.length);
    const maybeCopy = (file) => headers.has(`${nameOf(file)}:`);
    const maybes    = inside.filter(maybeCopy);
    let   caseFile;

    if (!CaseFile.isDirectoryForm(path) || (maybes.length === 0)) {
      return failed;
    }

    try {
      caseFile = CaseFile.parse(path, caseText, decodeValues,
        inside.filter((f) => !maybeCopy(f)));
    } catch {
      return failed;
    }

    const areCopies = maybes.every((file) => {
      const section = caseFile.fileNamed(nameOf(file));

      return (section !== null)
        && CaseTidier.#isMovable(caseFile, section)
        && (CaseTidier.#textOf(section) === file.text);
    });

    return areCopies ? { caseFile, copied: maybes.map(nameOf) } : failed;
  }

  /**
   * Gets the place of a file section in its case file.
   *
   * @param {NamedFile} file The section.
   * @returns {Span} The place.
   */
  static #spanOf(file) {
    return /** @type {Span} */ (file.span);
  }

  /**
   * Gets the text of a file. A byte-order mark is part of it.
   *
   * @param {NamedFile} file The file.
   * @returns {string} The text.
   */
  static #textOf(file) {
    return new TextDecoder('utf-8', { ignoreBOM: true }).decode(file.bytes);
  }

  static {
    Object.freeze(this);
  }
}
