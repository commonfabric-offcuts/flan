import { FabrivalArgumentError } from '@this/fabrival';

import { IncrementalWrites } from '#p/IncrementalWrites';

describe('IncrementalWrites', () => {
  test('parses the option forms', () => {
    expect(IncrementalWrites.parse('off')?.mode).toBe('off');
    expect(IncrementalWrites.parse('on')?.mode).toBe('on');
    expect(IncrementalWrites.parse('auto')?.mode).toBe('auto');
    expect(IncrementalWrites.DEFAULT.mode).toBe('auto');
    expect(IncrementalWrites.MODES).toStrictEqual(['off', 'on', 'auto']);
  });

  test.each(['', 'ON', 'yes', 'on:', 'auto:on'])('returns `null` for the malformed form %j', (text) => {
    expect(IncrementalWrites.parse(text)).toBeNull();
  });

  test('checks its constructor argument', () => {
    expect(() => new IncrementalWrites('always')).toThrow(FabrivalArgumentError);
  });

  test.each`
    mode      | isTerminal | incremental
    ${'on'}   | ${true}    | ${true}
    ${'on'}   | ${false}   | ${true}
    ${'off'}  | ${true}    | ${false}
    ${'off'}  | ${false}   | ${false}
    ${'auto'} | ${true}    | ${true}
    ${'auto'} | ${false}   | ${false}
  `('decides `$mode` with the output treated as a terminal $isTerminal: incremental $incremental', ({ mode, isTerminal, incremental }) => {
    expect(new IncrementalWrites(mode).resolve({ isTerminal }))
      .toBe(incremental);
  });
});
