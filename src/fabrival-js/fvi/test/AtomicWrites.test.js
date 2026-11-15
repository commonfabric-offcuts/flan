import { FabrivalArgumentError } from '@this/fabrival';

import { AtomicWrites } from '#p/AtomicWrites';

describe('AtomicWrites', () => {
  test('parses the option forms', () => {
    expect(AtomicWrites.parse('off')?.mode).toBe('off');
    expect(AtomicWrites.parse('on')?.mode).toBe('on');
    expect(AtomicWrites.parse('auto')?.mode).toBe('auto');
    expect(AtomicWrites.DEFAULT.mode).toBe('auto');
    expect(AtomicWrites.MODES).toStrictEqual(['off', 'on', 'auto']);
  });

  test.each(['', 'ON', 'yes', 'on:', 'auto:on'])('returns `null` for the malformed form %j', (text) => {
    expect(AtomicWrites.parse(text)).toBeNull();
  });

  test('checks its constructor argument', () => {
    expect(() => new AtomicWrites('always')).toThrow(FabrivalArgumentError);
  });

  test.each`
    mode      | isTTY    | atomic
    ${'on'}   | ${true}  | ${true}
    ${'on'}   | ${false} | ${true}
    ${'off'}  | ${true}  | ${false}
    ${'off'}  | ${false} | ${false}
    ${'auto'} | ${true}  | ${false}
    ${'auto'} | ${false} | ${true}
  `('decides `$mode` with stdout a terminal $isTTY: atomic $atomic', ({ mode, isTTY, atomic }) => {
    expect(new AtomicWrites(mode).resolve({ isTTY })).toBe(atomic);
  });
});
