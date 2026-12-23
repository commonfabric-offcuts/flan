/**
 * Runs programs which make text of text, each beside its twin (see
 * `TextGenerator`, which makes them): the same program with another lead
 * surrogate in place of the trail one, which can make no pair. The two must
 * write the same, but for that. So this finds any place in the library which
 * joins a program's texts with `+` (or `join('')`, or a JS template literal)
 * and not with `FlanText`, which would make a pair of the two halves, and any
 * which takes the form that `FlanText` gives a split pair for text.
 */

import { Flan, Utf8 } from '@this/flan';
import { FlanCmd } from '@this/flan-cmd';
import { InProcessBuild } from 'flan-tester/diff/InProcessBuild.js';
import { TextGenerator } from 'flan-tester/diff/TextGenerator.js';

/** How many programs are made from the seed, besides the fixed ones. */
const COUNT = 500;

/** @type {InProcessBuild} The library's `flan`. */
const BUILD = new InProcessBuild('.', FlanCmd, 'flan');

/**
 * Runs a program.
 *
 * @param {string} program The program.
 * @returns {Promise<{ status: number, stdout: string, stderr: string }>} What
 *   it did.
 */
async function run(program) {
  const { status, stdout, stderr } =
    await BUILD.run(['--eval', program], new Uint8Array(0));

  return { status, stdout, stderr };
}

beforeAll(async () => {
  await Flan.init();
});

test('a program with split surrogate pairs does as its twin with none does', async () => {
  const items    = new TextGenerator().items(1, COUNT);
  const statuses = [];

  for (const { bytes } of items) {
    const text    = Utf8.decode(bytes);
    const outcome = await run(text);
    const twin    = await run(TextGenerator.twinOf(text));

    expect({
      program: text,
      status:  outcome.status,
      stdout:  TextGenerator.twinOf(outcome.stdout),
      stderr:  TextGenerator.twinOf(outcome.stderr)
    }).toStrictEqual({ program: text, ...twin });

    statuses.push(outcome.status);
  }

  // The programs are ones which run: a program with an error early on would
  // show nothing.
  expect(statuses.filter((status) => status === 0).length)
    .toBeGreaterThan(items.length * 0.8);
});
