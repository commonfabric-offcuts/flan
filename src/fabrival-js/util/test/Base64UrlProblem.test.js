import { FabrivalArgumentError } from '@this/error';
import { Base64UrlProblem } from '@this/util';

describe('Base64UrlProblem', () => {
  test('holds its kind and, for a bad character, the character', () => {
    const bad = new Base64UrlProblem('badCharacter', '+');

    expect(bad.kind).toBe('badCharacter');
    expect(bad.char).toBe('+');
    expect(new Base64UrlProblem('badLength').kind).toBe('badLength');
    expect(() => new Base64UrlProblem('badLength').char)
      .toThrow(FabrivalArgumentError);
    expect(Object.isFrozen(bad)).toBe(true);
  });

  test('throws an argument error for an unknown kind or a mismatched character', () => {
    expect(() => new Base64UrlProblem('bogus'))
      .toThrow(FabrivalArgumentError);
    expect(() => new Base64UrlProblem('badCharacter'))
      .toThrow(FabrivalArgumentError);
    expect(() => new Base64UrlProblem('badLength', '+'))
      .toThrow(FabrivalArgumentError);
  });

  test('turns into the matching argument error', () => {
    for (const kind of Base64UrlProblem.KINDS) {
      const char    = (kind === 'badCharacter') ? '+' : null;
      const problem = new Base64UrlProblem(kind, char);
      expect(problem.toArgumentError()).toBeInstanceOf(FabrivalArgumentError);
    }
  });
});
