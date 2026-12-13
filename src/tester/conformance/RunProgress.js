/**
 * The progress of a conformance run, by case files: a line, `Working... <n>
 * of <m> files done.`, every {@link RunProgress.EVERY} files whose commands
 * have all finished, so that a long run shows how far along it is. The
 * lines go to stdout, before the failures and the summary, which are
 * written once every command has finished.
 */
export class RunProgress {
  /** @type {number} The number of files in the run. */
  #total;

  /** @type {number} The number of files done. */
  #done = 0;

  /** @type {(line: string) => void} Writes a line. */
  #write;

  /**
   * Constructs an instance.
   *
   * @param {number} total The number of files in the run.
   * @param {(line: string) => void} [write] Writes a line (by default, to
   *   stdout).
   */
  constructor(total, write = (line) => console.log(line)) {
    this.#total = total;
    this.#write = write;
  }

  //
  // Instance members
  //

  /**
   * Notes that a file's commands have all finished, and writes a line if
   * that makes a multiple of {@link RunProgress.EVERY} files (but not all
   * of them: the summary follows).
   */
  fileDone() {
    this.#done++;

    if (((this.#done % RunProgress.EVERY) === 0)
        && (this.#done < this.#total)) {
      this.#write(`Working... ${this.#done} of ${this.#total} files done.`);
    }
  }

  //
  // Static members
  //

  /** @type {number} How many files apart the progress lines are. */
  static EVERY = 10;

  static {
    Object.freeze(this);
  }
}
