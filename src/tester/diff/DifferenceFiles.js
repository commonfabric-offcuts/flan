import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** @typedef {import('./Difference.js').Difference} Difference */
/** @typedef {import('./RunOutcome.js').RunOutcome} RunOutcome */

/**
 * Writer of the diff tool's unexplained differences as files, one directory
 * per difference, so that a person can look at any one. Node-only.
 *
 * The directory given gets `index.txt`, a line per difference (its number,
 * class, mode, and source), and a directory per difference, named
 * `<number>-<mode>`, holding `about.txt` (the source, the mode, the class,
 * and the arguments); the input, `input.<extension>`, or, where the builds
 * read different inputs, `baseline-input.<extension>` and
 * `tree-input.<extension>`; and each build's `<build>.stdout`,
 * `<build>.stderr`, and `<build>.status`.
 */
export class DifferenceFiles {
  /** @type {string} The directory. */
  #dir;

  /**
   * Constructs an instance.
   *
   * @param {string} dir The directory, which must be empty or absent.
   */
  constructor(dir) {
    this.#dir = dir;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Writes the differences.
   *
   * @param {ReadonlyArray<Difference>} differences The differences.
   */
  async write(differences) {
    const index = [];

    await mkdir(this.#dir, { recursive: true });

    for (let i = 0; i < differences.length; i++) {
      const d    = differences[i];
      const name = `${String(i + 1).padStart(5, '0')}-${d.mode.name}`;
      const dir  = join(this.#dir, name);

      index.push(`${name}\t${d.className}\t${d.baselineInput.source}`);
      await mkdir(dir);

      const sameArgs = d.baselineArgs.join('\u0000') === d.treeArgs.join('\u0000');
      const about    = [
        `source: ${d.baselineInput.source}`,
        `mode: ${d.mode.name}`,
        `class: ${d.className}`,
        ...(sameArgs
          ? [`args: ${d.treeArgs.join(' ')}`]
          : [`baseline args: ${d.baselineArgs.join(' ')}`,
            `tree args: ${d.treeArgs.join(' ')}`])
      ];
      await writeFile(join(dir, 'about.txt'), `${about.join('\n')}\n`);

      if (d.baselineInput.key === d.treeInput.key) {
        await writeFile(join(dir, `input.${d.treeInput.extension}`),
          d.treeInput.bytes);
      } else {
        await writeFile(join(dir, `baseline-input.${d.baselineInput.extension}`),
          d.baselineInput.bytes);
        await writeFile(join(dir, `tree-input.${d.treeInput.extension}`),
          d.treeInput.bytes);
      }

      await DifferenceFiles.#writeOutcome(dir, 'baseline', d.baseline);
      await DifferenceFiles.#writeOutcome(dir, 'tree', d.tree);
    }

    await writeFile(join(this.#dir, 'index.txt'),
      (index.length === 0) ? '' : `${index.join('\n')}\n`);
  }

  //
  // Static members
  //

  /**
   * Writes one build's outcome.
   *
   * @param {string} dir The difference's directory.
   * @param {string} build Which build: `baseline` or `tree`.
   * @param {RunOutcome} outcome The outcome.
   */
  static async #writeOutcome(dir, build, outcome) {
    await writeFile(join(dir, `${build}.stdout`), outcome.stdout);
    await writeFile(join(dir, `${build}.stderr`), outcome.stderr);
    await writeFile(join(dir, `${build}.status`), `${outcome.status}\n`);
  }

  static {
    Object.freeze(this);
  }
}
