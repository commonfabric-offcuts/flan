import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { CaseFile } from '../conformance/CaseFile.js';
import { ValuesDecoder } from '../conformance/ValuesDecoder.js';
import { loadFiles } from '../conformance/loadFiles.js';
import { Corpus } from './Corpus.js';
import { CorpusItem } from './CorpusItem.js';
import { DiffOptions } from './DiffOptions.js';
import { DiffReport } from './DiffReport.js';
import { Differ } from './Differ.js';
import { DifferenceFiles } from './DifferenceFiles.js';
import { ExecutableBuild } from './ExecutableBuild.js';
import { Expectations } from './Expectations.js';
import { FlanMode } from './FlanMode.js';
import { Generators } from './Generators.js';
import { InProcessBuild } from './InProcessBuild.js';
import { Minimizer } from './Minimizer.js';
import { Mode } from './Mode.js';
import { RewriteRule } from './RewriteRule.js';
import { SuiteCorpus } from './SuiteCorpus.js';

/** @typedef {import('./BaseBuild.js').BaseBuild} BaseBuild */
/** @typedef {import('./BaseMode.js').BaseMode} BaseMode */

/**
 * The diff tool as a program: from its arguments (see {@link DiffOptions}),
 * loads the two builds and the corpus from disk, compares the builds
 * ({@link Differ}), prints the report, writes the differences to files if
 * asked, and returns the exit status: 0 when no difference is unexplained, 1
 * when one is, 2 for a usage error. Node-only; `run-diff.js` runs it.
 */
export class DiffTool {
  /** @type {DiffOptions} The options. */
  #options;

  /** @type {object} The library of the tree directory (`@this/flan`). */
  #library;

  /** @type {string} The scratch directory of executable runs. */
  #workDir;

  /**
   * Constructs an instance.
   *
   * @param {DiffOptions} options The options.
   * @param {object} library The library of the tree directory.
   * @param {string} workDir The scratch directory of executable runs.
   */
  constructor(options, library, workDir) {
    this.#options = options;
    this.#library = library;
    this.#workDir = workDir;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Runs the tool.
   *
   * @returns {Promise<number>} The exit status.
   * @throws {DiffTool.UsageError} Thrown for a usage error found in a file
   *   the options name.
   */
  async run() {
    const options  = this.#options;
    const baseline = await this.#buildAt(options.baseline);
    const tree     = await this.#buildAt(options.tree);
    const expect   = await DiffTool.#expectationsIn(options.expect);
    const modes    = await this.#modes();
    const corpus   = await this.#corpus();

    if (options.out !== null) {
      await DiffTool.#checkOutDir(options.out);
    }

    const print = (line = '') => console.log(line);

    print(`baseline: ${baseline.description}`);
    print(`tree:     ${tree.description}`);
    print(`corpus:   ${corpus.size} items`
      + `${(options.generate.length === 0) ? '' : ` (seed ${options.seed}, count ${options.count})`}`);

    for (const line of corpus.summaryLines()) {
      print(`  ${line}`);
    }

    print(`modes:    ${modes.map((m) => m.name).join(' ')}`);

    for (const mode of modes) {
      if ((mode instanceof Mode) && mode.name.startsWith('program-')) {
        print(`  ${mode.name}: ${(mode.program ?? '').replaceAll('\n', '; ')}`);
      }
    }

    const setup  = {
      baseline,
      confirm:     this.#confirmingBuild(DiffTool.#FLAN_TIMEOUT_MSEC),
      tree,
      modes,
      expect,
      via:         options.via,
      baselineMap: await DiffTool.#rulesIn(options.mapBaseline),
      treeMap:     await DiffTool.#rulesIn(options.mapTree),
      jobs:        options.jobs ?? DiffTool.#defaultJobs(),
      ...((options.tool === 'flan') ? { seriesSize: 1 } : {}),
      onProgress:  (text) => console.error(text)
    };
    const differ = new Differ(setup);
    const start  = Date.now();
    const report = await differ.run(corpus.items);
    const time   = ((Date.now() - start) / 1000).toFixed(1);

    if (differ.viaSummary !== null) {
      print(`via:      ${differ.viaSummary}`);
    }

    print(`time:     ${time} s (${differ.buildRuns} build runs)`);
    print();

    for (const line of report.lines(options.show)) {
      print(line);
    }

    // Many a program with a part left out never ends, so these runs have a
    // short time limit.
    const small = new Differ({
      ...setup,
      confirm: this.#confirmingBuild(DiffTool.#SMALL_TIMEOUT_MSEC),
      tree:    await this.#buildAt(options.tree, DiffTool.#SMALL_TIMEOUT_MSEC)
    });

    for (const line of await this.#minimalLines(small, report)) {
      print(line);
    }

    if (options.out !== null) {
      await new DifferenceFiles(options.out).write(report.differences);
      print();
      print(`Wrote ${report.unexplainedCount} difference(s) to ${options.out}.`);
    } else if (report.unexplainedCount > report.shownCount(options.show)) {
      print();
      print('(`--out=<dir>` writes every unexplained difference to files.)');
    }

    return (report.unexplainedCount === 0) ? 0 : 1;
  }

  /**
   * Loads a build: a built JS tree, run in process, or an executable.
   *
   * @param {string} path Where it is.
   * @param {number} [timeoutMsec] The time limit of a run of an executable of
   *   `flan`, in msec.
   * @returns {Promise<BaseBuild>} The build.
   * @throws {DiffTool.UsageError} Thrown if it is neither.
   */
  async #buildAt(path, timeoutMsec = DiffTool.#FLAN_TIMEOUT_MSEC) {
    const full = resolve(path);
    const info = await stat(full).catch(() => null);

    if (info?.isDirectory()) {
      const library = await DiffTool.#libraryAt(full);
      const tool    = this.#options.tool;
      return new InProcessBuild(path,
        (tool === 'flan') ? library.FlanCmd : library.Fvi, tool);
    } else if (info?.isFile() && ((info.mode & 0o111) !== 0)) {
      return this.#executableAt(full, timeoutMsec);
    }

    throw new DiffTool.UsageError(`Not a built tree or an executable: ${path}`);
  }

  /**
   * Makes the build with which to confirm the baseline's outcomes: for `flan`,
   * the runner of the baseline's tree, if it is a tree.
   *
   * @param {number} timeoutMsec The time limit of a run, in msec.
   * @returns {?BaseBuild} The build, or `null` for none.
   */
  #confirmingBuild(timeoutMsec) {
    const { baseline, tool } = this.#options;
    const runner             = join(resolve(baseline), 'bin', 'flan.js');

    return ((tool === 'flan') && existsSync(runner))
      ? this.#executableAt(runner, timeoutMsec)
      : null;
  }

  /**
   * Gathers the corpus: the conformance suite's values, the files of a
   * directory, and generated items, as the options ask.
   *
   * @returns {Promise<Corpus>} The corpus.
   */
  async #corpus() {
    const options = this.#options;
    const corpus  = new Corpus();

    if (options.corpusFrom !== null) {
      const origin = `conformance ${options.corpusFrom}`;

      for (const item of await this.#suiteItems(options.corpusFrom)) {
        corpus.add(origin, item);
      }
    }

    if (options.corpus !== null) {
      await DiffTool.#addFiles(corpus, options.corpus, options.readFormat,
        options.tool === 'flan');
    }

    if (options.tool === 'flan') {
      for (const [i, text] of (await this.#programs()).entries()) {
        corpus.add('programs given', new CorpusItem(`program ${i + 1}`,
          CorpusItem.PROGRAM_FORMAT, new TextEncoder().encode(text)));
      }
    }

    for (const generator of Generators.ALL) {
      if (!options.generate.includes(generator.name)) {
        continue;
      }

      const items =
        generator.items(options.seed, options.count, this.#library);

      for (const item of items) {
        corpus.add(`generated ${generator.name}`, item);
      }
    }

    if (corpus.size === 0) {
      throw new DiffTool.UsageError('The corpus is empty.');
    }

    return corpus;
  }

  /**
   * Makes the lines which show a small input for each of the first few kinds
   * of unexplained difference, as many as the options ask for.
   *
   * @param {Differ} differ The comparison.
   * @param {DiffReport} report Its report.
   * @returns {Promise<Array<string>>} The lines.
   */
  async #minimalLines(differ, report) {
    // The smallest of each kind, which is the quickest to make smaller.
    const byKind = new Map();

    for (const d of report.differences) {
      const other = byKind.get(d.kind);

      if ((other === undefined)
          || (d.item.bytes.length < other.item.bytes.length)) {
        byKind.set(d.kind, d);
      }
    }

    const chosen = [...byKind.values()].slice(0, this.#options.minimize);
    const result = [];

    for (const [i, d] of chosen.entries()) {
      const found = await new Minimizer(d,
        (item, mode) => differ.compareOne(item, mode)).run();

      result.push('',
        ...DiffReport.linesOfDifference(found, i + 1, chosen.length));
    }

    return (chosen.length === 0)
      ? []
      : ['', `== Small inputs, for ${chosen.length} of ${byKind.size} kind(s) of difference`,
        ...result];
  }

  /**
   * Gets the modes to run: for `flan`, its own, and for `fvi`, the standard
   * ones and one per program given; as `--only` narrows them.
   *
   * @returns {Promise<Array<BaseMode>>} The modes.
   */
  async #modes() {
    const options = this.#options;
    const all     = (options.tool === 'flan')
      ? FlanMode.ALL
      : [
        ...Mode.ALL,
        ...(await this.#programs()).map((p, i) => Mode.program(i + 1, p))
      ];

    try {
      return options.modesFrom(all);
    } catch (e) {
      throw new DiffTool.UsageError(DiffTool.#messageOf(e));
    }
  }

  /**
   * Makes the build of an executable. One of `flan` runs programs which may
   * not end, so its runs have a time limit.
   *
   * @param {string} path The executable.
   * @param {number} timeoutMsec The time limit, in msec.
   * @returns {BaseBuild} The build.
   */
  #executableAt(path, timeoutMsec) {
    return new ExecutableBuild(path, this.#workDir,
      (this.#options.tool === 'flan') ? timeoutMsec : null);
  }

  /**
   * Gets the programs which the options give.
   *
   * @returns {Promise<Array<string>>} The programs.
   */
  async #programs() {
    const { programs, programsFile } = this.#options;

    return (programsFile === null)
      ? [...programs]
      : [...programs, ...DiffOptions.programsOf(
        await DiffTool.#readText(programsFile))];
  }

  /**
   * Gets the corpus items of a conformance suite. A case that does not
   * parse, and a `values` section the tree's library does not decode (as in
   * a suite whose syntax differs from the tree's), are left out, with a note
   * on stderr. A file which by its path belongs to no case is passed over,
   * since the suite may be another tree's, with other files kept in it. A
   * directory with no case at all is a usage error, rather than a suite with
   * nothing in it to compare.
   *
   * @param {string} dir The suite's directory.
   * @returns {Promise<Array<CorpusItem>>} The items.
   */
  async #suiteItems(dir) {
    if (!existsSync(dir)) {
      throw new DiffTool.UsageError(`No such directory: ${dir}`);
    }

    const decode     = ValuesDecoder.forLibrary(this.#library);
    const undecoded  = new WeakSet();
    const caseFiles  = [];
    let   unparsed   = 0;
    const decodeOrMark = (text) => {
      try {
        return decode(text);
      } catch {
        const marker = new Uint8Array(0);
        undecoded.add(marker);
        return marker;
      }
    };

    const files = (await loadFiles(dir)).filter(({ path }) =>
      CaseFile.isCaseFile(path) || CaseFile.isCaseDirectoryFile(path));

    if (!files.some(({ path }) => CaseFile.isCaseFile(path))) {
      throw new DiffTool.UsageError(`No conformance cases (${CaseFile.PATH_FORMS}) under: ${dir}`);
    }

    for (const result of CaseFile.parseEach(files, decodeOrMark)) {
      if (result.caseFile !== null) {
        caseFiles.push(result.caseFile);
      } else {
        unparsed++;
        console.error(
          `Left out of the corpus: ${DiffTool.#messageOf(result.error)}`);
      }
    }

    const items = SuiteCorpus.itemsOf(caseFiles,
      (section) => undecoded.has(section.bytes));

    if (this.#options.tool === 'flan') {
      items.push(...SuiteCorpus.programsOf(caseFiles));
    }

    const notes = [];

    if (unparsed !== 0) {
      notes.push(`${unparsed} case(s) that did not parse`);
    }

    let skipped = 0;

    for (const file of caseFiles) {
      skipped += file.files.filter((s) => undecoded.has(s.bytes)).length;
    }

    if (skipped !== 0) {
      notes.push(`${skipped} \`values\` section(s) the tree's library `
        + 'did not decode');
    }

    if (notes.length !== 0) {
      console.error(`Left out of the corpus: ${notes.join('; ')}.`);
    }

    return items;
  }

  //
  // Static members
  //

  /**
   * @type {number} The most a run of a `flan` executable may take, in msec:
   * about a thousand times what one takes, so that only a program which does
   * not end reaches it.
   */
  static #FLAN_TIMEOUT_MSEC = 10000;

  /**
   * @type {number} The most a run of a `flan` executable may take in the search
   * for a small input, in msec. A run which reaches it by being slow costs that
   * search one candidate, and nothing else.
   */
  static #SMALL_TIMEOUT_MSEC = 1000;

  /**
   * Runs the tool from its arguments.
   *
   * @param {ReadonlyArray<string>} args The arguments.
   * @returns {Promise<number>} The exit status.
   */
  static async main(args) {
    let options;

    try {
      options = new DiffOptions(args);
    } catch (e) {
      console.error(DiffTool.#messageOf(e));
      return 2;
    }

    const treeDir = resolve(options.treeDir);

    if (!existsSync(join(treeDir, 'node_modules', '@this', 'flan'))) {
      console.error(`Not a built tree: ${options.treeDir}`);
      return 2;
    }

    const library = await DiffTool.#libraryAt(treeDir);
    const workDir = await mkdtemp(join(dirname(treeDir), 'diff-'));

    try {
      return await new DiffTool(options, library, workDir).run();
    } catch (e) {
      if (e instanceof DiffTool.UsageError) {
        console.error(DiffTool.#messageOf(e));
        return 2;
      }

      throw e;
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  }

  /**
   * Adds the files of a directory, and of its subdirectories, to the corpus,
   * each read in the format its extension names, or in the one given.
   *
   * @param {Corpus} corpus The corpus.
   * @param {string} dir The directory.
   * @param {?string} readFormat The format to read every file in, or `null`
   *   to go by extension (leaving out a file of any other extension).
   * @param {boolean} withPrograms Whether to add the `.flan` files too, as
   *   programs.
   */
  static async #addFiles(corpus, dir, readFormat, withPrograms) {
    let entries;

    try {
      entries = await readdir(dir, { withFileTypes: true, recursive: true });
    } catch {
      throw new DiffTool.UsageError(`No such directory: ${dir}`);
    }

    const paths = entries.filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name)).sort();
    let   others = 0;

    for (const path of paths) {
      const dot    = path.lastIndexOf('.');
      const ext    = (dot < 0) ? '' : path.slice(dot + 1);
      const format = (withPrograms && (ext === 'flan'))
        ? CorpusItem.PROGRAM_FORMAT
        : (readFormat ?? CorpusItem.formatOfExtension(ext));

      if (format === null) {
        others++;
        continue;
      }

      corpus.add(`files ${dir}`, new CorpusItem(
        `file ${relative(dir, path)}`, format, await readFile(path)));
    }

    if (others !== 0) {
      console.error(`Left out of the corpus: ${others} file(s) under ${dir} `
        + 'of no value format\'s extension (`--read-format` reads them).');
    }
  }

  /**
   * Checks that a directory for the differences is empty or absent.
   *
   * @param {string} dir The directory.
   * @throws {DiffTool.UsageError} Thrown if it has anything in it.
   */
  static async #checkOutDir(dir) {
    const entries = await readdir(dir).catch(() => []);

    if (entries.length !== 0) {
      throw new DiffTool.UsageError(`Not empty: ${dir}`);
    }
  }

  /**
   * Loads and initializes the library of a built tree.
   *
   * @param {string} treeDir The tree.
   * @returns {Promise<object>} The `@this/flan` exports, with `Fvi` and
   *   `FlanCmd`.
   * @throws {DiffTool.UsageError} Thrown if it is not a built tree.
   */
  static async #libraryAt(treeDir) {
    const modules = join(treeDir, 'node_modules', '@this');

    if (!existsSync(join(modules, 'fvi', 'index.js'))) {
      throw new DiffTool.UsageError(`Not a built tree: ${treeDir}`);
    }

    const load    = (pkg) =>
      import(pathToFileURL(join(modules, pkg, 'index.js')).href);
    const library = {
      ...await load('flan'),
      Fvi:     (await load('fvi')).Fvi,
      FlanCmd: (await load('flan-cmd')).FlanCmd
    };

    await library.Flan.init();
    return library;
  }

  /**
   * Gets the default number of runs of each executable to have under way at
   * once: a quarter of the CPUs, so that the two builds together use about
   * half of them and leave room for other work.
   *
   * @returns {number} The number, at least 1.
   */
  static #defaultJobs() {
    return Math.max(1, Math.floor(availableParallelism() / 4));
  }

  /**
   * Reads a file of expectations.
   *
   * @param {?string} path The file, or `null` for none.
   * @returns {Promise<Expectations>} The expectations.
   * @throws {DiffTool.UsageError} Thrown if it cannot be read or parsed.
   */
  static async #expectationsIn(path) {
    if (path === null) {
      return Expectations.NONE;
    }

    const text = await DiffTool.#readText(path);

    try {
      return Expectations.parse(text, path);
    } catch (e) {
      throw new DiffTool.UsageError(DiffTool.#messageOf(e));
    }
  }

  /**
   * Gets the message of a thrown value.
   *
   * @param {*} thrown The thrown value.
   * @returns {string} Its message, or the value as a string if it is not an
   *   `Error`.
   */
  static #messageOf(thrown) {
    return (thrown instanceof Error) ? thrown.message : String(thrown);
  }

  /**
   * Reads a file of text.
   *
   * @param {string} path The file.
   * @returns {Promise<string>} The text.
   * @throws {DiffTool.UsageError} Thrown if it cannot be read.
   */
  static async #readText(path) {
    try {
      return await readFile(path, 'utf-8');
    } catch {
      throw new DiffTool.UsageError(`Cannot read: ${path}`);
    }
  }

  /**
   * Reads a file of rewrite rules.
   *
   * @param {?string} path The file, or `null` for none.
   * @returns {Promise<Array<RewriteRule>>} The rules.
   * @throws {DiffTool.UsageError} Thrown if it cannot be read or parsed.
   */
  static async #rulesIn(path) {
    if (path === null) {
      return [];
    }

    const text = await DiffTool.#readText(path);

    try {
      return RewriteRule.parseFile(text, path);
    } catch (e) {
      throw new DiffTool.UsageError(DiffTool.#messageOf(e));
    }
  }

  /** A usage error found after parsing the options. */
  static UsageError = class UsageError extends Error {
    // @defaultConstructor
  };

  static {
    Object.freeze(this);
  }
}
