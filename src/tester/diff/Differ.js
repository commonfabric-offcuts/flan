import { DiffReport } from './DiffReport.js';
import { Difference } from './Difference.js';
import { Expectations } from './Expectations.js';
import { ItemInputs } from './ItemInputs.js';
import { RewriteRule } from './RewriteRule.js';
import { RunOutcome } from './RunOutcome.js';
import { Verdict } from './Verdict.js';

/** @typedef {import('./BaseBuild.js').BaseBuild} BaseBuild */
/** @typedef {import('./BaseMode.js').BaseMode} BaseMode */
/** @typedef {import('./CorpusItem.js').CorpusItem} CorpusItem */
/** @typedef {import('./Mode.js').Mode} Mode */

/**
 * The comparison of two builds of `fvi`, or of `flan`, over a corpus: runs each
 * corpus item through both builds in each mode which takes it, compares the
 * outcomes ({@link Verdict}), and tallies them in a {@link DiffReport}.
 * Runtime-neutral: the builds do whatever running takes.
 *
 * Before the runs, each item becomes the input each build reads. Without
 * `via` or `maps`, that is the item itself. With `via` (`fvj1` or `fval1`),
 * the item is first written in that format by the baseline (with
 * `--write-format=fvj1` or `compact`) or, if the baseline cannot read it, by
 * the tree, and both builds read what it wrote; an item that neither can
 * read is read as it is by both. With `maps`, each build's rules rewrite the
 * item's text (decoded as UTF-8; text that is not UTF-8 is left as it is)
 * for that build.
 *
 * Where either build prefers it (an executable, whose every run starts a
 * process), the items of one input format are read many at a time, as a
 * series of `--read-from` files, by both builds. Identical outcomes with
 * status 0 count every item of the series as identical. Identical outcomes
 * with a nonzero status, whose stderr names one of the files, count the
 * items before it, and it, as identical, and the series goes on after it,
 * since `fvi` stops at the first failure. Otherwise each item of what
 * remains of the series runs alone, on stdin. That takes the outcomes of a
 * series as the concatenation of its items' outcomes, which holds since each
 * value's result is written whole, on lines of its own. (Only a mode of `fvi`
 * reads a series: with others, `seriesSize` is 1.)
 *
 * A baseline which runs in process may differ from the same tool as a process
 * in what it can reach (files, say). With `confirm`, the baseline as an
 * executable, an item is run again through that when its outcomes are not
 * identical or explained, and it is that run which counts. The executable also
 * takes the baseline's place where the tree ran out of time, since a program
 * which does not end would hold up a run in process for good.
 */
export class Differ {
  /** @type {BaseBuild} The baseline. */
  #baseline;

  /** @type {?BaseBuild} The baseline as an executable, or `null`. */
  #confirm;

  /** @type {BaseBuild} The build under test. */
  #tree;

  /** @type {ReadonlyArray<BaseMode>} The modes. */
  #modes;

  /** @type {Expectations} The expected differences. */
  #expect;

  /** @type {?string} The format items reach both builds in, or `null`. */
  #via;

  /** @type {ReadonlyArray<RewriteRule>} The rules for the baseline's input. */
  #baselineMap;

  /** @type {ReadonlyArray<RewriteRule>} The rules for the tree's input. */
  #treeMap;

  /** @type {number} How many runs of each build may be under way at once. */
  #jobs;

  /** @type {number} The most items a series holds. */
  #seriesSize;

  /** @type {(text: string) => void} Function that reports progress. */
  #onProgress;

  /** @type {number} How many times a build has been run. */
  #buildRuns = 0;

  /**
   * @type {{ baseline: number, tree: number, neither: number }} How many
   * items each build wrote for `via`, and how many neither could read.
   */
  #viaCounts = { baseline: 0, tree: 0, neither: 0 };

  /**
   * Constructs an instance.
   *
   * @param {object} options The options.
   * @param {BaseBuild} options.baseline The baseline.
   * @param {BaseBuild} options.tree The build under test.
   * @param {?BaseBuild} [options.confirm] The baseline as an executable, to
   *   confirm its outcomes with, or `null`.
   * @param {ReadonlyArray<BaseMode>} options.modes The modes.
   * @param {Expectations} [options.expect] The expected differences.
   * @param {?string} [options.via] The format items reach both builds in,
   *   `fvj1` or `fval1`, or `null` to give them the item itself.
   * @param {ReadonlyArray<RewriteRule>} [options.baselineMap] The rules for
   *   the baseline's input.
   * @param {ReadonlyArray<RewriteRule>} [options.treeMap] The rules for the
   *   tree's input.
   * @param {number} [options.jobs] How many runs of each build may be under
   *   way at once.
   * @param {number} [options.seriesSize] The most items a series holds.
   * @param {(text: string) => void} [options.onProgress] Function that
   *   reports progress, a line at a time.
   */
  constructor({
    baseline, tree, confirm = null, modes, expect = Expectations.NONE,
    via = null, baselineMap = [], treeMap = [], jobs = 1, seriesSize = 64,
    onProgress = () => null
  }) {
    if ((via !== null) && !['fvj1', 'fval1'].includes(via)) {
      throw new Error(`Not a format to go via: ${via}`);
    } else if ((via !== null)
        && ((baselineMap.length !== 0) || (treeMap.length !== 0))) {
      throw new Error('Either `via` or maps, not both.');
    }

    this.#baseline    = baseline;
    this.#confirm     = confirm;
    this.#tree        = tree;
    this.#modes       = Object.freeze([...modes]);
    this.#expect      = expect;
    this.#via         = via;
    this.#baselineMap = Object.freeze([...baselineMap]);
    this.#treeMap     = Object.freeze([...treeMap]);
    this.#jobs        = jobs;
    this.#seriesSize  = seriesSize;
    this.#onProgress  = onProgress;
  }

  //
  // Instance members
  //

  /** @returns {number} How many times a build has been run. */
  get buildRuns() {
    return this.#buildRuns;
  }

  /**
   * @returns {?string} What `via` did, for the report: how many items each
   * build wrote, and how many neither could read; or `null` without `via`.
   */
  get viaSummary() {
    if (this.#via === null) {
      return null;
    }

    const { baseline, tree, neither } = this.#viaCounts;
    return `${this.#via}: ${baseline} written by the baseline, ${tree} by `
      + `the tree, ${neither} read by neither (given to both as they are)`;
  }

  /**
   * Compares the builds on one item, in one mode.
   *
   * @param {CorpusItem} item The item, which the mode takes.
   * @param {BaseMode} mode The mode.
   * @returns {Promise<?Difference>} The difference, or `null` if there is none
   *   or it is explained.
   */
  async compareOne(item, mode) {
    const [pair]         = await this.#inputsOf([item]);
    const { difference } = await this.#compare(mode, pair);

    return difference;
  }

  /**
   * Compares the builds over the items.
   *
   * @param {ReadonlyArray<CorpusItem>} items The items.
   * @returns {Promise<DiffReport>} The report.
   */
  async run(items) {
    const report = new DiffReport(this.#expect);
    const pairs  = await this.#inputsOf(items);
    const series = (this.#seriesSize > 1)
      && (this.#baseline.prefersSeries || this.#tree.prefersSeries);

    for (const mode of this.#modes) {
      const start = Date.now();
      const taken = pairs.filter((p) => mode.takes(p.item));
      const tasks = series
        ? this.#seriesOf(taken)
          .map((s) => () => this.#runSeries(report, mode, s))
        : taken.map((p) => () => this.#runOne(report, mode, p));

      await Differ.#runAll(tasks, this.#jobs);
      this.#onProgress(`${mode.name}: ${taken.length} items, `
        + `${((Date.now() - start) / 1000).toFixed(1)} s`);
    }

    return report;
  }

  /**
   * Runs both builds on one item.
   *
   * @param {BaseMode} mode The mode.
   * @param {ItemInputs} pair The item's inputs.
   * @returns {Promise<Array<RunOutcome>>} The outcomes, the baseline's
   *   first.
   */
  async #bothRun(mode, pair) {
    if (this.#confirm === null) {
      return Promise.all([
        this.#runBuild(this.#baseline, mode, pair.baseline),
        this.#runBuild(this.#tree, mode, pair.tree)
      ]);
    }

    const tree     = await this.#runBuild(this.#tree, mode, pair.tree);
    const build    =
      (tree === RunOutcome.TIMED_OUT) ? this.#confirm : this.#baseline;
    const baseline = await this.#runBuild(build, mode, pair.baseline);

    return [baseline, tree];
  }

  /**
   * Runs both builds on a series of items, as `--read-from` files.
   *
   * @param {Mode} mode The mode.
   * @param {ReadonlyArray<ItemInputs>} pairs The items of the series.
   * @returns {Promise<Array<RunOutcome>>} The outcomes, the baseline's
   *   first.
   */
  #bothRunSeries(mode, pairs) {
    return Promise.all([
      this.#runBuildOnSeries(
        this.#baseline, mode, pairs.map((p) => p.baseline)),
      this.#runBuildOnSeries(this.#tree, mode, pairs.map((p) => p.tree))
    ]);
  }

  /**
   * Runs one item in one mode, and compares the outcomes.
   *
   * @param {BaseMode} mode The mode.
   * @param {ItemInputs} pair The inputs.
   * @returns {Promise<{ verdict: Verdict, difference: ?Difference }>} The
   *   verdict, and the difference if it is unexplained.
   */
  async #compare(mode, pair) {
    const outcomes = await this.#bothRun(mode, pair);
    const tree     = outcomes[1];
    let   baseline = outcomes[0];
    let   verdict  = this.#expect.compare(pair, mode, baseline, tree);

    if ((verdict.kind === 'unexplained') && (this.#confirm !== null)
        && (tree !== RunOutcome.TIMED_OUT)) {
      baseline = await this.#runBuild(this.#confirm, mode, pair.baseline);
      verdict  = this.#expect.compare(pair, mode, baseline, tree);
    }

    if (verdict.kind !== 'unexplained') {
      return { verdict, difference: null };
    }

    const difference = new Difference({
      item:          pair.item,
      baselineInput: pair.baseline,
      treeInput:     pair.tree,
      mode,
      baselineArgs:  mode.invocationOf(pair.baseline).args,
      treeArgs:      mode.invocationOf(pair.tree).args,
      baseline,
      tree,
      className:     verdict.label
    });

    return { verdict, difference };
  }

  /**
   * Converts one item for `via`.
   *
   * @param {CorpusItem} item The item.
   * @returns {Promise<ItemInputs>} The inputs.
   */
  async #convert(item) {
    const format = (this.#via === 'fvj1') ? 'fvj1' : 'fval1';
    const write  = (format === 'fvj1') ? 'fvj1' : 'compact';
    const args   = [`--read-format=${item.format}`, `--write-format=${write}`];
    let   input  = null;

    this.#buildRuns++;
    const byBaseline = await this.#baseline.run(args, item.bytes);

    if (byBaseline.status === 0) {
      this.#viaCounts.baseline++;
      input = byBaseline.stdout;
    } else {
      this.#buildRuns++;
      const byTree = await this.#tree.run(args, item.bytes);

      if (byTree.status === 0) {
        this.#viaCounts.tree++;
        input = byTree.stdout;
      }
    }

    if (input === null) {
      this.#viaCounts.neither++;
      return new ItemInputs(item, item, item);
    }

    const converted = item.withText(format, Differ.#ENCODER.encode(input));
    return new ItemInputs(item, converted, converted);
  }

  /**
   * Makes each item's inputs.
   *
   * @param {ReadonlyArray<CorpusItem>} items The items.
   * @returns {Promise<Array<ItemInputs>>} The inputs.
   */
  async #inputsOf(items) {
    if (this.#via !== null) {
      const result = new Array(items.length);
      await Differ.#runAll(items.map((item, i) => async () => {
        result[i] = await this.#convert(item);
      }), this.#jobs);
      return result;
    }

    return items.map((item) => new ItemInputs(item,
      Differ.#mapped(item, this.#baselineMap),
      Differ.#mapped(item, this.#treeMap)));
  }

  /**
   * Runs one build on one item.
   *
   * @param {BaseBuild} build The build.
   * @param {BaseMode} mode The mode.
   * @param {CorpusItem} input The input.
   * @returns {Promise<RunOutcome>} The outcome.
   */
  #runBuild(build, mode, input) {
    const { args, stdin, files } = mode.invocationOf(input);

    this.#buildRuns++;
    return build.run(args, stdin, files);
  }

  /**
   * Runs one build on a series of items, as `--read-from` files named
   * `in-<n>.<extension>`, `<n>` counting from 0.
   *
   * @param {BaseBuild} build The build.
   * @param {Mode} mode The mode.
   * @param {ReadonlyArray<CorpusItem>} inputs The inputs of the series.
   * @returns {Promise<RunOutcome>} The outcome.
   */
  #runBuildOnSeries(build, mode, inputs) {
    this.#buildRuns++;

    const names = inputs.map((input, i) => `in-${i}.${input.extension}`);
    const files = new Map(names.map((name, i) => [name, inputs[i].bytes]));

    return build.run(
      mode.argsFor(inputs[0].format, names.map((n) => `--read-from=${n}`)),
      new Uint8Array(0), files);
  }

  /**
   * Runs one item in one mode, and records the verdict.
   *
   * @param {DiffReport} report The report.
   * @param {BaseMode} mode The mode.
   * @param {ItemInputs} pair The inputs.
   */
  async #runOne(report, mode, pair) {
    const { verdict, difference } = await this.#compare(mode, pair);

    report.record(verdict, difference, pair, mode);
  }

  /**
   * Runs the items of a series in one mode; see the class comment.
   *
   * @param {DiffReport} report The report.
   * @param {BaseMode} mode The mode, a {@link Mode}.
   * @param {ReadonlyArray<ItemInputs>} pairs The inputs.
   */
  async #runSeries(report, mode, pairs) {
    let rest = pairs;

    while (rest.length > 1) {
      const [baseline, tree] = await this.#bothRunSeries(
        /** @type {Mode} */ (mode), rest);

      if (!baseline.equals(tree)) {
        break;
      }

      if (baseline.status === 0) {
        for (const pair of rest) {
          report.record(Verdict.IDENTICAL, null, pair, mode);
        }

        return;
      }

      const failed = Differ.#SERIES_NAME_REGEX.exec(baseline.stderr);
      const at     = (failed === null) ? -1 : Number(failed[1]);

      if ((at < 0) || (at >= rest.length)) {
        break;
      }

      for (const pair of rest.slice(0, at + 1)) {
        report.record(Verdict.IDENTICAL, null, pair, mode);
      }

      rest = rest.slice(at + 1);
    }

    for (const pair of rest) {
      await this.#runOne(report, mode, pair);
    }
  }

  /**
   * Splits the inputs into series: runs of consecutive items with the same
   * formats, each of at most {@link #seriesSize} items and about 4 MiB.
   *
   * @param {ReadonlyArray<ItemInputs>} pairs The inputs.
   * @returns {Array<Array<ItemInputs>>} The series.
   */
  #seriesOf(pairs) {
    const byFormats = new Map();

    for (const pair of pairs) {
      const key = `${pair.baseline.format} ${pair.tree.format}`;

      if (!byFormats.has(key)) {
        byFormats.set(key, []);
      }

      byFormats.get(key).push(pair);
    }

    const result = [];

    for (const group of byFormats.values()) {
      let current = [];
      let bytes   = 0;

      for (const pair of group) {
        const size =
          Math.max(pair.baseline.bytes.length, pair.tree.bytes.length);

        if ((current.length !== 0)
            && ((current.length >= this.#seriesSize)
              || ((bytes + size) > Differ.#SERIES_BYTES))) {
          result.push(current);
          current = [];
          bytes   = 0;
        }

        current.push(pair);
        bytes += size;
      }

      if (current.length !== 0) {
        result.push(current);
      }
    }

    return result;
  }

  //
  // Static members
  //

  /** @type {number} About the most bytes of input a series holds. */
  static #SERIES_BYTES = 4 * 1024 * 1024;

  /**
   * @type {RegExp} Matcher for the first name of a series file in stderr,
   * with its index.
   */
  static #SERIES_NAME_REGEX = /\bin-(\d+)\.[a-z0-9]+\b/;

  /** @type {TextEncoder} Encoder of rewritten and converted text. */
  static #ENCODER = new TextEncoder();

  /** @type {TextDecoder} Decoder of text to rewrite, failing on non-UTF-8. */
  static #DECODER = new TextDecoder('utf-8', { fatal: true });

  /**
   * Rewrites an item's text by rules.
   *
   * @param {CorpusItem} item The item.
   * @param {ReadonlyArray<RewriteRule>} rules The rules.
   * @returns {CorpusItem} The item, rewritten (the item itself if the rules
   *   change nothing, or its text is not UTF-8).
   */
  static #mapped(item, rules) {
    if (rules.length === 0) {
      return item;
    }

    let text;

    try {
      text = Differ.#DECODER.decode(item.bytes);
    } catch {
      return item;
    }

    const rewritten = RewriteRule.applyAll(rules, text);

    return (rewritten === text)
      ? item
      : item.withText(item.format, Differ.#ENCODER.encode(rewritten));
  }

  /**
   * Runs tasks with a limit on how many are under way at once.
   *
   * @param {ReadonlyArray<() => Promise<*>>} tasks The tasks.
   * @param {number} jobs The limit.
   */
  static async #runAll(tasks, jobs) {
    let next = 0;

    const worker = async () => {
      while (next < tasks.length) {
        await tasks[next++]();
      }
    };

    await Promise.all(Array.from({ length: Math.max(1, jobs) }, worker));
  }

  static {
    Object.freeze(this);
  }
}
