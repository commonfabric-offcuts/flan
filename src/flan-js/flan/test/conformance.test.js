/**
 * Runs the conformance cases through the library, in-process: the same case
 * files the CLI runner (`run-cli.js`) hands to a real shell, for the
 * commands of the one shape `CommandLine` recognizes (see
 * `conformance/README.md`, "The in-process run"). We run each recognized
 * command through `Fvi.run()` (or `FlanCmd.run()`) with the case's files
 * as its inputs, and `| quote` as a second run, and count anything
 * else as skipped. Nearly every command in the suite is of that shape, so
 * this run covers nearly the whole suite, in Node and in the browser.
 */

import { LimitedFiles } from '@this/cli-common';
import { Fval1Parser } from '@this/codec-fval1';
import { Flan } from '@this/flan';
import { FlanCmd } from '@this/flan-cmd';
import { Fvi } from '@this/fvi';
import { Utf8 } from '@this/util';
import { CaseFile } from 'flan-tester/conformance/CaseFile.js';
import { CommandLine } from 'flan-tester/conformance/CommandLine.js';
import { InProcessRun } from 'flan-tester/conformance/InProcessRun.js';
import { QuotedOutput } from 'flan-tester/conformance/QuotedOutput.js';
import { ValuesDecoder } from 'flan-tester/conformance/ValuesDecoder.js';
import { CONFORMANCE_FILES } from 'flan-tester/conformance/generated/files.js';

const files = CaseFile.parseAll(
  CONFORMANCE_FILES, ValuesDecoder.forLibrary({ Fval1Parser, Utf8 }));

const quotedOutput = QuotedOutput.forLibrary({ Fval1Parser, Utf8 });

const { runCommand } =
  InProcessRun.forLibrary({ FlanCmd, Fvi, LimitedFiles, Utf8 });

const text = (bytes) => Utf8.decode(bytes);

beforeAll(async () => {
  await Flan.init();
});

describe('conformance suite', () => {
  const skipped = [];
  let   total   = 0;

  for (const file of files) {
    describe(file.name, () => {
      for (const command of file.commands) {
        const recognized = CommandLine.recognize(command.text, file);

        total++;

        if (recognized === null) {
          skipped.push(`${file.path}:${command.line}: ${command.text}`);
          continue;
        }

        test(`line ${command.line}: ${command.text}`, () => {
          const result = runCommand(file, recognized);

          if (recognized.quoted && command.stdoutIsLiteral) {
            // We compare a `| quote` expectation as a string value.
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
    // few of them.
    expect(files.length).toBeGreaterThan(0);
    expect(skipped.length).toBeLessThan(total / 10);
  });
});
