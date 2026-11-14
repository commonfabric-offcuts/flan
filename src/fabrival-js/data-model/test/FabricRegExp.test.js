import { FabricRegExp } from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

describe('FabricRegExp', () => {
  test('holds its parts and requires all three', () => {
    const re = new FabricRegExp('a+b', 'i', 'es2025');
    expect(re.source).toBe('a+b');
    expect(re.flags).toBe('i');
    expect(re.flavor).toBe('es2025');
    expect(re._model_source.value).toBe('a+b');
    expect(re._model_flags.value).toBe('i');
    expect(re._model_flavor.value).toBe('es2025');
    expect(re.equals(new FabricRegExp('a+b', 'i', 'es2025'))).toBe(true);
    expect(re.equals(new FabricRegExp('a+b', 'i', 'pcre2'))).toBe(false);
    expect(() => new FabricRegExp('a+b', 'i')).toThrow(FabrivalArgumentError);
    expect(() => new FabricRegExp('a+b', null, 'es2025')).toThrow(FabrivalArgumentError);
  });
});
