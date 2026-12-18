import { CaseFile } from './CaseFile.js';
import { LabsFixtures } from './LabsFixtures.js';
import { TidyPlan } from './TidyPlan.js';

/** @typedef {import('./CaseFile.js').SourceFile} SourceFile */

/**
 * Planner of moves of files between the conformance cases' case files and
 * their case directories, by the placement rule that `conformance/README.md`
 * states. Where the rule leaves a choice (a case whose files are each a single
 * line _may_ keep them inline), a tidy case keeps them inline. An instance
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
   * Constructs an instance.
   *
   * @param {CaseFile} caseFile The case, as it stands.
   * @param {string} text The case file's text.
   * @param {Function} decodeValues The `values` decoder.
   */
  constructor(caseFile, text, decodeValues) {
    this.#caseFile     = caseFile;
    this.#text         = text;
    this.#decodeValues = decodeValues;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Makes the plan. A plan which moves anything has been checked: the case it
   * makes parses, and has the same files and commands.
   *
   * @returns {TidyPlan} The plan.
   */
  plan() {
    const { path } = this.#caseFile;
    const external = this.#caseFile.files.filter((f) => f.sourcePath !== null);
    const movable  = this.#caseFile.files.filter(
      (f) => (f.sourcePath === null) && this.#isMovable(f));
    const goOut    = [...external, ...movable]
      .some((f) => !CaseTidier.#mayStayInline(CaseTidier.#textOf(f)));
    const movedOut = goOut ? movable : [];
    const movedIn  = goOut ? [] : external;

    const problem = this.#nameProblemOf(movedOut, external);

    if (problem !== null) {
      return new TidyPlan(path, { problem });
    }

    const kept = goOut ? external : [];
    const plan = new TidyPlan(path, {
      movedOut:       movedOut.map((f) => f.name),
      movedIn:        movedIn.map((f) => f.name),
      text:           goOut
        ? this.#textWithout(movedOut)
        : this.#textWith(movedIn),
      directoryFiles: [...kept, ...movedOut].map((f) => ({
        path: `${TidyPlan.directoryOf(path)}/${f.name}`,
        text: CaseTidier.#textOf(f)
      }))
    });

    const difference = plan.moves ? this.#differenceFrom(plan) : null;

    return (difference === null)
      ? plan
      : new TidyPlan(path, {
        problem: `${path}: Cannot tidy this case: ${difference}`
      });
  }

  /**
   * Finds how the case that a plan makes differs from the case as it stands,
   * in what the harness sees of it: its files, and its commands with their
   * expectations.
   *
   * @param {TidyPlan} plan The plan.
   * @returns {?string} The difference, or `null` if there is none.
   */
  #differenceFrom(plan) {
    const results = CaseFile.parseEach(
      [{ path: plan.path, text: plan.text }, ...plan.directoryFiles],
      this.#decodeValues);

    for (const { error, caseFile } of results) {
      if (caseFile === null) {
        return `the result does not parse: ${error?.message}`;
      }
    }

    return CaseTidier.differenceBetween(
      this.#caseFile, /** @type {CaseFile} */ (results[0].caseFile));
  }

  /**
   * Finds the header of a section.
   *
   * @param {import('./FileSection.js').FileSection} file The section.
   * @returns {number} The index of the header's line.
   */
  #headerOf(file) {
    return /** @type {number} */ (file.line) - 1;
  }

  /**
   * Indicates whether an inline section may move to the case directory: it is
   * not a `values` section, and its text is not fragile.
   *
   * @param {import('./FileSection.js').FileSection} file The section.
   * @returns {boolean} `true` iff it may.
   */
  #isMovable(file) {
    return !this.#caseFile.lines[this.#headerOf(file)].endsWith(': values')
      && (CaseFile.fragilityOf(CaseTidier.#textOf(file)) === null);
  }

  /**
   * Finds a problem with the names of the sections which are to move out.
   *
   * @param {Array<import('./FileSection.js').FileSection>} movedOut The
   *   sections.
   * @param {Array<import('./FileSection.js').FileSection>} external The files
   *   already in the case directory.
   * @returns {?string} The problem's message, or `null` if there is none.
   */
  #nameProblemOf(movedOut, external) {
    const { path }  = this.#caseFile;
    const directory = TidyPlan.directoryOf(path);

    // By the name as a file system which ignores case has it.
    const taken = new Map(external.map((f) => [f.name.toLowerCase(), f.name]));

    for (const { line, name } of movedOut) {
      const where = `${path}:${line}`;
      const other = taken.get(name.toLowerCase()) ?? null;

      if (!CaseFile.isCaseDirectoryFile(`${directory}/${name}`)) {
        return `${where}: Cannot move \`${name}\` to the case directory: the name is not one a file there may have.`;
      } else if (other !== null) {
        return `${where}: Cannot move \`${name}\` to the case directory: its name differs from that of \`${other}\` only in case.`;
      }

      taken.set(name.toLowerCase(), name);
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
   * Makes the case file's text with files added to it as sections, after its
   * header comment.
   *
   * @param {Array<import('./FileSection.js').FileSection>} files The files.
   * @returns {string} The text.
   */
  #textWith(files) {
    if (files.length === 0) {
      return this.#text;
    }

    const { lines } = this.#caseFile;
    const headerEnd = lines.findIndex((line) => !line.startsWith('#'));
    const restStart = lines.findIndex(
      (line, at) => (at >= headerEnd) && (line !== ''));
    const result    = lines.slice(0, headerEnd);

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
   * @param {Array<import('./FileSection.js').FileSection>} files The
   *   sections, in order.
   * @returns {string} The text.
   */
  #textWithout(files) {
    const { lines } = this.#caseFile;
    const result    = [];
    let   at        = 0;

    const skipBlanks = () => {
      const start = at;

      while (lines[at] === '') {
        at++;
      }

      return at - start;
    };

    for (let i = 0; i < files.length; /*empty*/) {
      const headerAt = this.#headerOf(files[i]);

      result.push(...lines.slice(at, headerAt));

      let before = 0;

      while (result.at(-1) === '') {
        result.pop();
        before++;
      }

      // Pass over this section, and those after it which nothing but blank
      // lines separate from it.
      let after = 0;

      at = headerAt;

      while ((i < files.length) && (this.#headerOf(files[i]) === at)) {
        at    = this.#terminatorOf(files[i]) + 1;
        after = skipBlanks();
        i++;
      }

      if ((result.length !== 0) && (at < lines.length)) {
        result.push(...new Array(Math.max(before, after)).fill(''));
      }
    }

    return this.#textOfLines([...result, ...lines.slice(at)]);
  }

  /**
   * Finds the terminator of a section.
   *
   * @param {import('./FileSection.js').FileSection} file The section.
   * @returns {number} The index of the terminator's line.
   */
  #terminatorOf(file) {
    return this.#caseFile.lines.indexOf('--', this.#headerOf(file) + 1);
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
   * Finds how two parsed forms of a case differ, in what the harness sees of
   * them: the files' names and bytes, and the commands, in order, each with
   * its text and its expectations.
   *
   * @param {CaseFile} before One form.
   * @param {CaseFile} after The other.
   * @returns {?string} The first difference found, or `null` if there is
   *   none.
   */
  static differenceBetween(before, after) {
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
        && CaseTidier.#bytesEqual(command.stdout, other.stdout)
        && CaseTidier.#bytesEqual(command.stderr, other.stderr);

      if (!same) {
        return `the command at line ${command.line} would change.`;
      }
    }

    return null;
  }

  /**
   * Plans the tidying of each case. The cases under `labs/` are left out:
   * they are generated, with their files inline.
   *
   * @param {ReadonlyArray<SourceFile>} files Every file under the conformance
   *   directory, with paths relative to it.
   * @param {Function} decodeValues The `values` decoder; see
   *   `CaseFile.parse()`.
   * @param {string} [only] Text which a case file's path must contain for the
   *   case to be planned for.
   * @returns {Array<TidyPlan>} A plan per case, including those for which
   *   nothing moves.
   */
  static planAll(files, decodeValues, only = '') {
    const texts = new Map(files.map(({ path, text }) => [path, text]));

    return CaseFile.parseEach(files, decodeValues)
      .filter(({ path }) => path.includes(only))
      .filter(({ path }) => !path.startsWith(`${LabsFixtures.DIR}/`))
      .map(({ path, caseFile, error }) => {
        return (caseFile === null)
          ? new TidyPlan(path, { problem: error?.message ?? '' })
          : new CaseTidier(caseFile, texts.get(path) ?? '', decodeValues).plan();
      });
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
   * Gets the text of a file. A byte-order mark is part of it.
   *
   * @param {import('./FileSection.js').FileSection} file The file.
   * @returns {string} The text.
   */
  static #textOf(file) {
    return new TextDecoder('utf-8', { ignoreBOM: true }).decode(file.bytes);
  }

  static {
    Object.freeze(this);
  }
}
