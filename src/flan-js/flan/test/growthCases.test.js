/**
 * Checks that the cases of the growth checks (`flan-tester/growth/`, which
 * `scripts/dev-check-rust` runs) are what they are meant to be: programs which
 * `flan` runs, and which grow with their size, and entries which a session
 * takes one at a time.
 */

import { Flan } from '@this/flan';
import { FlanCmd } from '@this/flan-cmd';
import { Utf8 } from '@this/util';
import { InProcessBuild } from 'flan-tester/diff/InProcessBuild.js';
import { SessionCase } from 'flan-tester/growth/SessionCase.js';
import { TimeCase } from 'flan-tester/growth/TimeCase.js';

beforeAll(async () => {
  await Flan.init();
});

describe.each(TimeCase.ALL)('the time case `$name`', (timeCase) => {
  test('is a program which runs', async () => {
    const outcome = await new InProcessBuild('flan', FlanCmd, 'flan')
      .run(['-'], Utf8.encode(timeCase.textOf(10)));

    expect(outcome.stderr).toBe('');
    expect(outcome.status).toBe(0);
  });

  test('is a longer text, or a longer loop, for a larger size', () => {
    expect(timeCase.textOf(40)).not.toBe(timeCase.textOf(10));
  });
});

describe.each(SessionCase.ALL)('the session case `$name`', (sessionCase) => {
  test('has entries which are each one line of printable ASCII', () => {
    for (const entry of sessionCase.entries) {
      expect(entry).toMatch(/^[ -~]+$/);
    }
  });
});
