import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { env } from 'node:process';

import { ParserResult } from './ParserResult.js';
import { ParserTask } from './ParserTask.js';

/** @typedef {import('../diff/CorpusItem.js').CorpusItem} CorpusItem */
/**
 * @typedef {{ status: ?number, stdout: string, stderr: string,
 *   isTimedOut: boolean }} TypeRun What a run of the program came to: its exit
 *   status (`null` if a signal ended it), what it wrote, and whether it was
 *   killed at the time limit.
 */

/**
 * A comparison of the parser in Flan with the built-in one of a `flan`, over
 * many texts, by the program of `src/examples/flan-parser/`. Each run of that
 * has a batch of the texts, since it takes a while just to load the parser, and
 * as many runs go at once as there are jobs. Node-only.
 */
export class ParserComparison {
  /** @type {ReadonlyArray<string>} The command which runs the `flan`. */
  #flan;

  /** @type {string} The directory of the program's project. */
  #projectDir;

  /** @type {string} The directory to put the texts in. */
  #workDir;

  /** @type {number} How many runs go at once. */
  #jobs;

  /**
   * @type {Map<CorpusItem, number>} The number of each text, by which its file
   * is named.
   */
  #numbers = new Map();

  /** @type {number} How many texts have stopped the parser in Flan so far. */
  #stoppedCount = 0;

  /**
   * Constructs an instance.
   *
   * @param {object} setup What to compare, and how.
   * @param {ReadonlyArray<string>} setup.flan The command which runs the
   *   `flan`.
   * @param {string} setup.projectDir The directory of the program's project.
   * @param {string} setup.workDir The directory to put the texts in.
   * @param {number} setup.jobs How many runs go at once.
   */
  constructor({ flan, projectDir, workDir, jobs }) {
    this.#flan       = flan;
    this.#projectDir = projectDir;
    this.#workDir    = workDir;
    this.#jobs       = jobs;
  }

  //
  // Instance members
  //

  /**
   * Makes the comparisons. This ends early once too many texts have stopped the
   * parser in Flan, since each one takes a run of its own.
   *
   * @param {ReadonlyArray<ParserTask>} tasks The comparisons to make.
   * @returns {Promise<Array<ParserResult>>} Their results, in no order; fewer
   *   than there are comparisons if this ended early.
   * @throws {Error} Thrown if the program does not run at all, as where a
   *   module of the parser in Flan is not well-formed, or the `flan` is not
   *   there.
   */
  async run(tasks) {
    await this.#writeTexts(tasks);
    await this.#checkProgram();

    const waiting = ParserTask.batchesOf(tasks, this.#jobs);
    const result  = [];
    const worker  = async () => {
      for (let batch = waiting.shift();
        (batch !== undefined) && !this.#isTooManyStopped;
        batch = waiting.shift()) {
        result.push(...await this.#runBatch(batch));
      }
    };

    await Promise.all(Array.from({ length: this.#jobs }, worker));
    return result;
  }

  /**
   * @returns {boolean} Whether so many texts have stopped the parser in Flan
   *   that no more are worth trying.
   */
  get #isTooManyStopped() {
    return this.#stoppedCount >= ParserComparison.#MAX_STOPPED;
  }

  /**
   * Checks that the program runs, given no texts.
   *
   * @throws {Error} Thrown if it does not.
   */
  async #checkProgram() {
    const { status, stderr } = await this.#runProgram([]);

    if (status !== 0) {
      throw new Error(`Cannot compare the parsers: ${stderr.trimEnd()}`);
    }
  }

  /**
   * Gets the name of the file of a task's text.
   *
   * @param {ParserTask} task The task.
   * @returns {string} The name.
   */
  #nameOf(task) {
    return `${this.#numberOf(task)}.flan`;
  }

  /**
   * Gets the number of a task's text.
   *
   * @param {ParserTask} task The task.
   * @returns {number} The number.
   */
  #numberOf(task) {
    return /** @type {number} */ (this.#numbers.get(task.item));
  }

  /**
   * Makes the comparisons of a batch. A text can end the run of the program,
   * if it takes one of the parsers past a limit which no program can catch.
   * Then the texts after it have a run of their own.
   *
   * @param {ReadonlyArray<ParserTask>} batch The comparisons, all of one form.
   * @returns {Promise<Array<ParserResult>>} Their results.
   * @throws {Error} Thrown if the program no longer runs at all.
   */
  async #runBatch(batch) {
    const result = [];
    let   rest   = batch;

    while ((rest.length !== 0) && !this.#isTooManyStopped) {
      const run   = await this.#runProgram(rest);
      const found = ParserResult.resultsIn(run.stdout,
        new Map(rest.map((t) => [this.#numberOf(t), t])));
      const at    = rest.findIndex((t) => !found.has(t));

      result.push(...found.values());

      if (at === -1) {
        break;
      }

      const ending = this.#resultOfEnding(rest[at], run);

      if (ending.isProblem) {
        // It may not be the text which is at fault, if the `flan` has gone.
        await this.#checkProgram();
        this.#stoppedCount++;
      }

      result.push(ending);
      rest = rest.slice(at + 1);
    }

    return result;
  }

  /**
   * Makes the result of the comparison at which a run of the program ended.
   *
   * @param {ParserTask} task The comparison.
   * @param {TypeRun} run The run.
   * @returns {ParserResult} The result.
   */
  #resultOfEnding(task, { stderr, isTimedOut }) {
    if (isTimedOut) {
      return new ParserResult(task, ParserResult.STOPPED,
        `took more than ${ParserComparison.#TIMEOUT_MSEC / 1000} s`);
    }

    // The built-in parser is the first to have a text, and its error is located
    // in the text. One of the parser in Flan is located in its source.
    const end = stderr.startsWith(`${this.#nameOf(task)}:`)
      ? ParserResult.NOT_COMPARED
      : ParserResult.STOPPED;

    return new ParserResult(task, end, stderr.trimEnd());
  }

  /**
   * Runs the program.
   *
   * @param {ReadonlyArray<ParserTask>} tasks What to give it, all of one form,
   *   or nothing.
   * @returns {Promise<TypeRun>} What it did.
   */
  #runProgram(tasks) {
    const [command, ...args] = this.#flan;

    return new Promise((resolve, reject) => {
      const child = spawn(command, [
        ...args, this.#projectDir, '--all',
        ...((tasks.length === 0) ? [] : [`--form=${tasks[0].form}`]),
        ...tasks.map((t) => this.#nameOf(t))
      ], {
        cwd:   this.#workDir,
        env:   { PATH: env.PATH ?? '', HOME: this.#workDir },
        stdio: ['ignore', 'pipe', 'pipe']
      });
      const out        = [];
      const err        = [];
      let   isTimedOut = false;
      const timer      = setTimeout(() => {
        isTimedOut = true;
        child.kill('SIGKILL');
      }, ParserComparison.#TIMEOUT_MSEC);

      child.stdout.on('data', (chunk) => out.push(chunk));
      child.stderr.on('data', (chunk) => err.push(chunk));
      child.on('error', reject);
      child.on('close', (status, signal) => {
        clearTimeout(timer);
        resolve({
          status,
          stdout: Buffer.concat(out).toString(),
          stderr: `${Buffer.concat(err)}${
            (signal === null) ? '' : `(ended by ${signal})\n`}`,
          isTimedOut
        });
      });
    });
  }

  /**
   * Writes the files of the texts, each one once.
   *
   * @param {ReadonlyArray<ParserTask>} tasks The tasks which have them.
   */
  async #writeTexts(tasks) {
    await mkdir(this.#workDir, { recursive: true });

    for (const task of tasks) {
      if (!this.#numbers.has(task.item)) {
        this.#numbers.set(task.item, this.#numbers.size + 1);
        await writeFile(join(this.#workDir, this.#nameOf(task)),
          task.item.bytes);
      }
    }
  }

  //
  // Static members
  //

  /** @type {number} How many texts may stop the parser in Flan. */
  static #MAX_STOPPED = 20;

  /**
   * @type {number} The most a run may take, in msec: many times what one does,
   * so that only a parser which does not end reaches it.
   */
  static #TIMEOUT_MSEC = 15 * 60 * 1000;

  static {
    Object.freeze(this);
  }
}
