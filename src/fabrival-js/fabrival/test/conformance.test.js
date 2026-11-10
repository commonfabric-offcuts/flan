/**
 * Runs the conformance cases through the library, in-process: the same case
 * files the CLI runner (`run-cli.js`) hands to a real shell, for the
 * commands of the one shape `CommandLine` recognizes (see
 * `conformance/README.md`, "The in-process run"). Each recognized command is
 * run through `Fvi.run()` with the case's file sections as its inputs, and
 * `| quote` as a second run; anything else is counted as skipped. Every
 * command the migration tool writes is of that shape, so this run covers the
 * whole migrated suite, in Node and in the browser.
 */

import { Fval1Parser } from '@this/codec-fval1';
import { Fabrival } from '@this/fabrival';
import { Fvi } from '@this/fvi';
import { Utf8 } from '@this/util';
import { CaseFile } from 'fabrival-tester/conformance/CaseFile.js';
import { CommandLine } from 'fabrival-tester/conformance/CommandLine.js';
import { QuotedOutput } from 'fabrival-tester/conformance/QuotedOutput.js';
import { ValuesDecoder } from 'fabrival-tester/conformance/ValuesDecoder.js';
import { CONFORMANCE_FILES } from 'fabrival-tester/conformance/generated/files.js';

const files = CaseFile.parseAll(
  CONFORMANCE_FILES, ValuesDecoder.forLibrary({ Fval1Parser, Utf8 }));

const quotedOutput = QuotedOutput.forLibrary({ Fval1Parser, Utf8 });

/** Collects what a run writes, as the CLI would send it on. */
class Output {
  /** @type {Array<string>} The stdout pieces. */
  #stdout = [];

  /** @type {Array<string>} The stderr pieces. */
  #stderr = [];

  /** @returns {string} All of stdout. */
  get stdout() {
    return this.#stdout.join('');
  }

  /** @returns {string} All of stderr. */
  get stderr() {
    return this.#stderr.join('');
  }

  /**
   * Writes a piece.
   *
   * @param {number} fd `1` or `2`.
   * @param {string} text The text.
   */
  write(fd, text) {
    ((fd === 1) ? this.#stdout : this.#stderr).push(text);
  }
}

/**
 * Makes an input over bytes, as `Fvi.run()` opens one.
 *
 * @param {Uint8Array} bytes The bytes.
 * @returns {{ read: Function, close: Function }} The input.
 */
function inputOver(bytes) {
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
 * Runs `fvi` in-process with the given arguments, stdin, and environment,
 * reading file sections of the given case file as files.
 *
 * @param {object} file The `CaseFile`.
 * @param {Array<string>} args The arguments.
 * @param {Uint8Array} stdin What stdin holds.
 * @param {Map<string, string>} env The environment.
 * @returns {{ status: number, stdout: string, stderr: string }} The result.
 */
function runFvi(file, args, stdin, env) {
  const output = new Output();
  const status = Fvi.run(args, {
    version:         'test',
    argv:            ['fvi', ...args],
    isTTY:           false,
    columns:         null,
    env:             Object.fromEntries(env),
    queryBackground: () => null,
    write:           (fd, text) => output.write(fd, text),
    openSource:      (path) => {
      if (path === '-') {
        return inputOver(stdin);
      }
      const section = file.fileNamed(path);
      if (section === null) {
        throw new Error('Cannot open file.');
      }
      return inputOver(section.bytes);
    }
  });

  return { status, stdout: output.stdout, stderr: output.stderr };
}

/**
 * Runs a recognized command: `fvi` with its arguments, then `quote` if the
 * command pipes into it, as the shell would under `set -o pipefail`.
 *
 * @param {object} file The `CaseFile`.
 * @param {object} command The `CommandLine`.
 * @returns {{ status: number, stdout: string, stderr: string }} The result.
 */
function runCommand(file, command) {
  const stdin  = (command.stdinFile === null)
    ? new Uint8Array(0)
    : file.fileNamed(command.stdinFile)?.bytes ?? new Uint8Array(0);
  const first  = runFvi(file, command.args, stdin, command.env);

  if (!command.quoted) {
    return first;
  }

  const second = runFvi(file, ['--read-format=string:whole-file', 'value'],
    Utf8.encode(first.stdout), command.env);

  return {
    status: (first.status !== 0) ? first.status : second.status,
    stdout: second.stdout,
    stderr: first.stderr + second.stderr
  };
}

const text = (bytes) => Utf8.decode(bytes);

beforeAll(async () => {
  await Fabrival.init();
});

describe('conformance suite', () => {
  const skipped = [];
  let   total   = 0;

  for (const file of files) {
    describe(file.path, () => {
      for (const command of file.commands) {
        const recognized = CommandLine.recognize(command.text);

        total++;

        if (recognized === null) {
          skipped.push(`${file.path}:${command.line}: ${command.text}`);
          continue;
        }

        test(`line ${command.line}: ${command.text}`, () => {
          const result = runCommand(file, recognized);

          if (recognized.quoted && command.stdoutIsLiteral) {
            // A `| quote` expectation is compared as a string value.
            expect(quotedOutput.contentOf(Utf8.encode(result.stdout)))
              .toBe(quotedOutput.contentOf(command.stdout));
          } else {
            expect(result.stdout).toBe(text(command.stdout));
          }
          expect(result.stderr).toBe(text(command.stderr));
          expect(result.status).toBe(command.status);
        });
      }
    });
  }

  test('runs most of the suite in-process', () => {
    // Commands outside the recognized shape are CLI-only; there should be
    // few of them, and the migrated suite has none.
    expect(files.length).toBeGreaterThan(0);
    expect(skipped.length).toBeLessThan(total / 10);
  });
});
