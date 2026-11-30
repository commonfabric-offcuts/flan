import { BaseBuild } from './BaseBuild.js';
import { RunOutcome } from './RunOutcome.js';

/**
 * A built JS tree, run in process: each run is a call of the tree's own
 * `Fvi.run()`, with stdin and the `--read-from` files served from memory, no
 * terminal, and an empty environment. Built over the library the caller has
 * (the tree's `Fvi`, loaded by path, or the package imports in a test), so
 * that this tooling does not import the library itself; runtime-neutral.
 */
export class InProcessBuild extends BaseBuild {
  /** @type {{ run: Function }} The tree's `Fvi` class. */
  #fvi;

  /**
   * Constructs an instance.
   *
   * @param {string} path Where the tree is, for the report.
   * @param {{ run: Function }} fvi The tree's `Fvi` class, or anything with
   *   its `run()`.
   */
  constructor(path, fvi) {
    super(path);
    this.#fvi = fvi;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @override */
  _impl_kind() {
    return 'JS tree, in process';
  }

  /**
   * A call of `Fvi.run()` that throws (as one past the engine's stack can)
   * has no exit status: its outcome has the status `-1`, with the error
   * (its name and message) after what was written to stderr.
   *
   * @override
   */
  async _impl_run(args, stdin, files) {
    const out = [];
    const err = [];

    try {
      const status = this.#runFvi(args, stdin, files, out, err);
      return new RunOutcome(status, out.join(''), err.join(''));
    } catch (e) {
      err.push(`(threw ${e})\n`);
      return new RunOutcome(-1, out.join(''), err.join(''));
    }
  }

  /**
   * Calls `Fvi.run()`.
   *
   * @param {ReadonlyArray<string>} args The arguments.
   * @param {Uint8Array} stdin The bytes of stdin.
   * @param {ReadonlyMap<string, Uint8Array>} files The files, by name.
   * @param {Array<string>} out Where to put what is written to stdout.
   * @param {Array<string>} err Where to put what is written to stderr.
   * @returns {number} The exit status.
   */
  #runFvi(args, stdin, files, out, err) {
    return this.#fvi.run([...args], {
      version:         'diff',
      argv:            ['fvi', ...args],
      isTTY:           false,
      columns:         null,
      env:             {},
      queryBackground: () => null,
      write:           (fd, text) => ((fd === 1) ? out : err).push(text),
      openSource:      (path) => {
        const bytes = (path === '-') ? stdin : files.get(path);

        if (bytes === undefined) {
          throw new Error('Cannot open file: ENOENT.');
        }

        return InProcessBuild.#inputOver(bytes);
      },
      openOutput: () => {
        throw new Error('Cannot open file: ENOENT.');
      }
    });
  }

  //
  // Static members
  //

  /**
   * Makes an input over bytes, as `Fvi.run()` opens one.
   *
   * @param {Uint8Array} bytes The bytes.
   * @returns {{ read: Function, close: Function }} The input.
   */
  static #inputOver(bytes) {
    let at = 0;

    return {
      read: (buffer) => {
        const count = Math.min(buffer.length, bytes.length - at);
        buffer.set(bytes.subarray(at, at + count));
        at += count;
        return count;
      },
      close: () => null
    };
  }

  static {
    Object.freeze(this);
  }
}
