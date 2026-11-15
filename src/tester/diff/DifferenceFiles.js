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
 * the arguments, and the input files); the corpus item, always as
 * `input.<extension>`; for each build that read something other than the
 * item (after `--via` or `--map`), what it read, as
 * `<build>-input.<extension>`; and each build's `<build>.stdout`,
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

      index.push(`${name}\t${d.className}\t${d.item.source}`);
      await mkdir(dir);

      const sameArgs  =
        d.baselineArgs.join('\u0000') === d.treeArgs.join('\u0000');
      const inputName = `input.${d.item.extension}`;
      const inputs    = [`${inputName}: the corpus item`];

      await writeFile(join(dir, inputName), d.item.bytes);

      const sides = [
        { build: 'baseline', input: d.baselineInput },
        { build: 'tree', input: d.treeInput }
      ];

      for (const { build, input } of sides) {
        if (input.key !== d.item.key) {
          const file = `${build}-input.${input.extension}`;
          await writeFile(join(dir, file), input.bytes);
          inputs.push(`${file}: what the ${build} read, made from it`);
        }
      }

      const about = [
        `source: ${d.item.source}`,
        `mode: ${d.mode.name}`,
        `class: ${d.className}`,
        ...(sameArgs
          ? [`args: ${d.treeArgs.join(' ')}`]
          : [`baseline args: ${d.baselineArgs.join(' ')}`,
            `tree args: ${d.treeArgs.join(' ')}`]),
        ...inputs.map((line) => `input: ${line}`)
      ];
      await writeFile(join(dir, 'about.txt'), `${about.join('\n')}\n`);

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
