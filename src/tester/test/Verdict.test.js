import { RunOutcome } from 'flan-tester/diff/RunOutcome.js';
import { Verdict } from 'flan-tester/diff/Verdict.js';

const out = (status, stdout, stderr = '') =>
  new RunOutcome(status, stdout, stderr);

describe('classOf()', () => {
  test.each`
    a                                           | b                                           | expected
    ${out(0, '1')}                              | ${out(1, '', 'e')}                          | ${'status 0 against 1'}
    ${out(-1, '')}                              | ${out(0, '')}                               | ${'status -1 against 0'}
    ${out(0, '1')}                              | ${out(0, '2')}                              | ${'stdout differs'}
    ${out(0, '1', 'w')}                         | ${out(0, '2', 'v')}                         | ${'stdout and stderr differ'}
    ${out(1, '1', 'e')}                         | ${out(1, '2', 'e')}                         | ${'both fail; stdout differs'}
    ${out(1, '1', 'e')}                         | ${out(1, '2', 'f')}                         | ${'both fail; stdout and stderr differ'}
    ${out(0, '1', 'w')}                         | ${out(0, '1', 'v')}                         | ${'stderr differs'}
    ${out(1, '', 'fvi: (stdin):1:2: Bad.\n')}     | ${out(1, '', 'fvi: (stdin):1:2: Worse.\n')}   | ${'both fail with different messages'}
    ${out(1, '', 'fvi: (stdin):1:2: Bad.\n')}     | ${out(1, '', 'fvi: (stdin):1:6: Bad.\n')}     | ${'stderr differs only in column number (shifted by +4)'}
    ${out(1, '', 'fvi: (stdin):3:9: Bad.\n')}     | ${out(1, '', 'fvi: (stdin):3:8: Bad.\n')}     | ${'stderr differs only in column number (shifted by -1)'}
    ${out(1, '', 'a:1:2: x\nb:1:2: y\n')}       | ${out(1, '', 'a:1:3: x\nb:1:2: y\n')}       | ${'stderr differs only in column numbers'}
    ${out(1, '', 'fvi: (stdin):1:2: Bad.\n')}     | ${out(1, '', 'fvi: (stdin):2:2: Bad.\n')}     | ${'stderr differs only in line and column numbers'}
  `('classes a difference as `$expected`', ({ a, b, expected }) => {
    expect(Verdict.classOf(a, b)).toBe(expected);
  });
});
