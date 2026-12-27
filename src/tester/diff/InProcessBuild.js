import { PlainPath } from '../conformance/PlainPath.js';
import { BaseBuild } from './BaseBuild.js';
import { RunOutcome } from './RunOutcome.js';

/**
 * A built JS tree, run in process: each run is a call of the tree's own
 * `Fvi.run()` or `FlanCmd.run()`, with stdin and the files served from memory,
 * no terminal, and an empty environment. Built over the library the caller has
 * (the tree's class, loaded by path, or the package imports in a test), so
 * that this tooling does not import the library itself; runtime-neutral.
 */
export class InProcessBuild extends BaseBuild {
  /** @type {{ run: Function }} The tree's `Fvi` or `FlanCmd` class. */
  #tool;

  /** @type {string} The tool's name: `fvi` or `flan`. */
  #toolName;

  /**
   * Constructs an instance.
   *
   * @param {string} path Where the tree is, for the report.
   * @param {{ run: Function }} tool The tree's `Fvi` or `FlanCmd` class, or
   *   anything with its `run()`.
   * @param {string} [toolName] The tool's name: `fvi` or `flan`.
   */
  constructor(path, tool, toolName = 'fvi') {
    super(path);
    this.#tool     = tool;
    this.#toolName = toolName;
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
   * A call of `run()` that throws (as one past the engine's stack can)
   * has no exit status: its outcome has the status `-1`, with the error
   * (its name and message) after what was written to stderr.
   *
   * @override
   */
  async _impl_run(args, stdin, files) {
    const out = [];
    const err = [];

    try {
      const status = this.#runTool(args, stdin, files, out, err);
      return new RunOutcome(status, InProcessBuild.#textOf(out),
        InProcessBuild.#textOf(err));
    } catch (e) {
      err.push(`(threw ${e})\n`);
      return new RunOutcome(-1, InProcessBuild.#textOf(out),
        InProcessBuild.#textOf(err));
    }
  }

  /**
   * Calls the tool's `run()`.
   *
   * @param {ReadonlyArray<string>} args The arguments.
   * @param {Uint8Array} stdin The bytes of stdin.
   * @param {ReadonlyMap<string, Uint8Array>} files The files, by name.
   * @param {Array<string|Uint8Array>} out Where to put what is written to
   *   stdout.
   * @param {Array<string|Uint8Array>} err Where to put what is written to
   *   stderr.
   * @returns {number} The exit status.
   */
  #runTool(args, stdin, files, out, err) {
    const put = (fd, data) => ((fd === 1) ? out : err).push(data);

    return this.#tool.run([...args], {
      version:         'diff',
      argv:            [this.#toolName, ...args],
      isTTY:           false,
      columns:         null,
      env:             {},
      queryBackground: () => null,
      write:           put,
      writeBytes:      (fd, bytes) => put(fd, bytes.slice()),
      openSource:      (path) => {
        const bytes = (path === '-') ? stdin : files.get(PlainPath.of(path));

        if (bytes === undefined) {
          throw Object.assign(
            new Error('Cannot open file: ENOENT.'), { code: 'ENOENT' });
        }

        return InProcessBuild.#inputOver(bytes);
      },
      checkSource: (path) => {
        if (!files.has(PlainPath.of(path))) {
          throw Object.assign(
            new Error('Cannot open file: ENOENT.'), { code: 'ENOENT' });
        }
      },
      openOutput: () => {
        throw new Error('Cannot open file: ENOENT.');
      },
      currentDirectory: () => `/${BaseBuild.DIRECTORY_NAME}`
    });
  }

  //
  // Static members
  //

  /**
   * Makes an input over bytes, as the tool's `run()` opens one.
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

  /**
   * Gets the text of what a run wrote: as text, or where the run wrote bytes,
   * as the bytes of all of it decoded.
   *
   * @param {ReadonlyArray<string|Uint8Array>} parts What it wrote.
   * @returns {string} The text.
   */
  static #textOf(parts) {
    if (parts.every((p) => typeof p === 'string')) {
      return parts.join('');
    }

    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    const decoded = parts.map((p) => decoder.decode(
      (typeof p === 'string') ? encoder.encode(p) : p, { stream: true }));

    return `${decoded.join('')}${decoder.decode()}`;
  }

  static {
    Object.freeze(this);
  }
}
