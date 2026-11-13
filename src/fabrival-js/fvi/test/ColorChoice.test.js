import { FabrivalArgumentError } from '@this/fabrival';

import { ColorChoice } from '#p/ColorChoice';

const facts = (isTTY, env = {}) => ({ isTTY, env });

describe('ColorChoice', () => {
  test('parses the option forms', () => {
    expect(ColorChoice.parse('off')?.mode).toBe('off');
    expect(ColorChoice.parse('off')?.depth).toBeNull();
    expect(ColorChoice.parse('on')?.mode).toBe('on');
    expect(ColorChoice.parse('auto')?.depth).toBeNull();
    expect(ColorChoice.parse('on:rgb')?.depth).toBe('rgb');
    expect(ColorChoice.parse('auto:xterm256')?.mode).toBe('auto');
    expect(ColorChoice.parse('auto:xterm256')?.depth).toBe('xterm256');
    expect(ColorChoice.parse('on:ansi16')?.depth).toBe('ansi16');
    expect(ColorChoice.DEFAULT.mode).toBe('auto');
    expect(ColorChoice.DEFAULT.depth).toBeNull();
  });

  test.each([
    'off:16', 'never', 'on:24', 'on:', ':rgb', 'ON', 'auto:truecolor', ''
  ])('returns `null` for the malformed form %j', (text) => {
    expect(ColorChoice.parse(text)).toBeNull();
  });

  test('checks constructor arguments', () => {
    expect(() => new ColorChoice('never')).toThrow(FabrivalArgumentError);
    expect(() => new ColorChoice('on', '24')).toThrow(FabrivalArgumentError);
    expect(() => new ColorChoice('off', 'ansi16')).toThrow(FabrivalArgumentError);
  });

  test('`off` is never color', () => {
    const choice = new ColorChoice('off');

    expect(choice.resolve(facts(true, { COLORTERM: 'truecolor' }))).toBeNull();
    expect(choice.resolve(facts(false))).toBeNull();
  });

  test('`on` is always color, at the given or detected depth', () => {
    expect(new ColorChoice('on').resolve(facts(false))).toBe('ansi16');
    expect(new ColorChoice('on').resolve(facts(false, { NO_COLOR: '1' })))
      .toBe('ansi16');
    expect(new ColorChoice('on').resolve(facts(false, { TERM: 'dumb' })))
      .toBe('ansi16');
    expect(new ColorChoice('on', 'rgb').resolve(facts(false))).toBe('rgb');
    expect(new ColorChoice('on').resolve(facts(true, { COLORTERM: 'truecolor' })))
      .toBe('rgb');
    expect(new ColorChoice('on', 'ansi16').resolve(facts(true, { COLORTERM: 'truecolor' })))
      .toBe('ansi16');
  });

  test('`auto` is color only for a color terminal', () => {
    const auto = new ColorChoice('auto');

    expect(auto.resolve(facts(false))).toBeNull();
    expect(auto.resolve(facts(true))).toBe('ansi16');
    expect(auto.resolve(facts(true, { TERM: 'dumb' }))).toBeNull();
    expect(auto.resolve(facts(true, { NO_COLOR: '1' }))).toBeNull();
    expect(auto.resolve(facts(true, { NO_COLOR: '' }))).toBe('ansi16');
    expect(auto.resolve(facts(true, { TERM: 'xterm-256color' }))).toBe('xterm256');
    expect(new ColorChoice('auto', 'ansi16').resolve(facts(true, { TERM: 'xterm-256color' })))
      .toBe('ansi16');
    expect(new ColorChoice('auto', 'rgb').resolve(facts(false))).toBeNull();
  });

  test('detects the depth from `COLORTERM` first, then `TERM`', () => {
    const on = new ColorChoice('on');

    expect(on.resolve(facts(true, { COLORTERM: '24bit', TERM: 'xterm' })))
      .toBe('rgb');
    expect(on.resolve(facts(true, { COLORTERM: 'yes', TERM: 'xterm-256color' })))
      .toBe('xterm256');
    expect(on.resolve(facts(true, { COLORTERM: 'yes', TERM: 'xterm' })))
      .toBe('ansi16');
    expect(on.resolve(facts(true, { TERM: 'screen-256color' }))).toBe('xterm256');
  });
});
