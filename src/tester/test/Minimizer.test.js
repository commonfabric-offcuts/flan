import { CorpusItem } from 'flan-tester/diff/CorpusItem.js';
import { Difference } from 'flan-tester/diff/Difference.js';
import { FlanMode } from 'flan-tester/diff/FlanMode.js';
import { Minimizer } from 'flan-tester/diff/Minimizer.js';
import { RunOutcome } from 'flan-tester/diff/RunOutcome.js';

const encoder = new TextEncoder();
const mode    = FlanMode.named('stdin');

const itemOf = (text) => new CorpusItem('test', 'flan', encoder.encode(text));
const textOf = (item) => new TextDecoder().decode(item.bytes);

/**
 * Makes the difference of an item.
 *
 * @param {CorpusItem} item The item.
 * @param {string} [message] What the tree wrote to stderr.
 * @returns {Difference} The difference.
 */
function differenceOf(item, message = 'Bad.\n') {
  return new Difference({
    item,
    baselineInput: item,
    treeInput:     item,
    mode,
    baselineArgs:  [],
    treeArgs:      [],
    baseline:      new RunOutcome(1, '', 'Good.\n'),
    tree:          new RunOutcome(1, '', message),
    className:     'both fail with different messages'
  });
}

/**
 * Finds a small input for a difference which a text has when it passes a test.
 *
 * @param {string} text The text.
 * @param {(text: string) => ?string} messageOf Function that gives the message
 *   of a text, or `null` if it shows no difference.
 * @param {object} [limits] The limits.
 * @returns {Promise<{ text: string, runs: number }>} The text found, and how
 *   many comparisons it took.
 */
async function minimize(text, messageOf, limits = {}) {
  const compare = async (item) => {
    runs++;
    const message = messageOf(textOf(item));
    return (message === null) ? null : differenceOf(item, message);
  };
  let   runs    = 0;
  const found   =
    await new Minimizer(differenceOf(itemOf(text)), compare, limits).run();

  return { text: textOf(found.item), runs };
}

describe('run()', () => {
  test('leaves out all that the difference does not need', async () => {
    const { text } = await minimize('const a = 1; const bad = 2; => [a, bad]',
      (t) => (/\bbad\b.*\bbad\b/.test(t) ? 'Bad.\n' : null));

    expect(text).toMatch(/^bad\W+bad$/);
  });

  test('takes a group out of its brackets, or replaces it', async () => {
    const { text } = await minimize('f((((x + 1))), [1, 2, 3])',
      (t) => (/^f\(.+,.+\)$/.test(t) ? 'Bad.\n' : null));

    expect(text).toMatch(/^f\(.,.\)$/);
  });

  test('leaves out a declaration together with the uses of its name', async () => {
    // A text shows the difference if it declares just what its call uses.
    const { text } = await minimize('const a = 5\nconst b = 6\n=> bad(a, b)\n',
      (t) => {
        const call     = /\bbad\((\w),\s*(\w)\)/.exec(t);
        const declared = [...t.matchAll(/^const (\w) = \d$/gm)].map((m) => m[1]);
        const used     = (call ?? []).slice(1).filter((x) => x !== '0');
        return ((call !== null) && (`${declared}` === `${used}`))
          ? 'Bad.\n'
          : null;
      });

    expect(text).toMatch(/^\W*bad\(0,0\)$/);
  });

  test('takes an element of a group for its whole line', async () => {
    const { text } = await minimize('f([1, bad(2)], 3)',
      (t) => (/^bad\(2\)|^f\(\[1,\s*bad\(2\)\],\s*3\)$/.test(t.trim()) ? 'Bad.\n' : null));

    expect(text.trim()).toBe('bad(2)');
  });

  test('cuts a string', async () => {
    const { text } = await minimize('"aaaaaaaaaaaaaaaaXbbbbbbbbbb"',
      (t) => (/^".*X.*"$/.test(t) ? 'Bad.\n' : null));

    expect(text).toBe('"X"');
  });

  test('keeps to the kind of the difference', async () => {
    const { text } = await minimize('keep drop',
      (t) => (t.includes('keep') ? 'Bad.\n' : 'Worse.\n'));

    expect(text).toBe('keep');
  });

  test('gives the original where nothing smaller shows the difference', async () => {
    const { text } = await minimize('a b c', () => null);

    expect(text).toBe('a b c');
  });

  test('stops at the limit on comparisons', async () => {
    const { runs } =
      await minimize('a '.repeat(500), () => null, { maxRuns: 25 });

    expect(runs).toBe(25);
  });
});
