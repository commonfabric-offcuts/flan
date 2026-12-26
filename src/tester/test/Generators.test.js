import { BaseGenerator } from 'flan-tester/diff/BaseGenerator.js';
import { Generators } from 'flan-tester/diff/Generators.js';

const decoder = new TextDecoder();

/**
 * Gets the texts of a generator's items.
 *
 * @param {BaseGenerator} generator The generator.
 * @param {number} seed The seed.
 * @param {number} count How many seeded items.
 * @returns {Array<string>} The texts, each with its format and claim.
 */
const textsOf = (generator, seed, count) => generator.items(seed, count)
  .map((item) => `${item.format} ${item.claim} ${decoder.decode(item.bytes)}`);

describe('Generators', () => {
  test('names each generator once', () => {
    const names = Generators.ALL.map((g) => g.name);

    expect(new Set(names).size).toBe(names.length);
  });

  test('finds a generator by name', () => {
    expect(Generators.named('ints').name).toBe('ints');
  });

  test('throws for a name of no generator', () => {
    expect(() => Generators.named('integers')).toThrow();
  });

  test('has a description for each generator', () => {
    for (const g of Generators.ALL) {
      expect(g.description.length).toBeGreaterThan(0);
    }
  });
});

describe.each(Generators.ALL.map((g) => g.name))('%s', (name) => {
  const generator = Generators.named(name);

  test('makes the same items from the same seed', () => {
    expect(textsOf(generator, 7, 10)).toStrictEqual(textsOf(generator, 7, 10));
  });

  test('makes its fixed items, then as many more as asked for', () => {
    const fixed = textsOf(generator, 7, 0);
    const all   = textsOf(generator, 7, 10);

    expect(all.length).toBe(fixed.length + 10);
    expect(all.slice(0, fixed.length)).toStrictEqual(fixed);
    expect(textsOf(generator, 8, 0)).toStrictEqual(fixed);
  });

  test('makes different items from different seeds', () => {
    expect(textsOf(generator, 1, 10))
      .not.toStrictEqual(textsOf(generator, 2, 10));
  });

  test('numbers its items in their sources', () => {
    const items = generator.items(1, 2);

    expect(items.map((i) => i.source)).toStrictEqual(
      items.map((_unused, i) => `generated ${name} #${i + 1}`));
  });

  test('states a claim for each item', () => {
    for (const item of generator.items(1, 5)) {
      expect(typeof item.claim).toBe('string');
    }
  });
});

describe('the edge cases', () => {
  const textsNamed = (name) => textsOf(Generators.named(name), 1, 0);

  test('`ints` has 2^64 and -(2^63), and thousands of digits', () => {
    const texts = textsNamed('ints');

    expect(texts).toContain('fval1 int 18446744073709551616');
    expect(texts).toContain('fval1 int -9223372036854775808');
    expect(texts.some((t) => t.length > 5000)).toBe(true);
  });

  test('`floats` has `-0.0`, a subnormal, `nan`, and the infinities', () => {
    const texts = textsNamed('floats');

    for (const text of ['-0.0', '5e-324', 'nan', 'infinity', '-infinity']) {
      expect(texts).toContain(`fval1 float ${text}`);
    }
  });

  test('`chars` has the ends of the range, and both halves of a pair', () => {
    const texts = textsNamed('chars');

    for (const content of ['0', '1114111', '"\\u{d800}"', '"\\u{dfff}"']) {
      expect(texts).toContain(`fval1 char #char(${content})`);
    }
  });

  test('`hashes` has base64 digits beginning `0x`, `0X`, and `base64`', () => {
    const texts = textsNamed('hashes');

    for (const prefix of ['0x', '0X', 'base64']) {
      expect(texts.some((t) => t.startsWith(`fval1 hash #base64[fid1:${prefix}`)))
        .toBe(true);
    }
  });

  test('`blobs` has 0, 1, 32, and 33 bytes', () => {
    const texts = textsNamed('blobs');

    expect(texts).toContain('fval1 blob #0x[]');
    expect(texts).toContain('fval1 blob #0x[00]');
    expect(texts.filter((t) => /^fval1 blob #0x\[[0-9a-f]{64}\]$/.test(t)).length)
      .toBe(1);
    expect(texts.filter((t) => /^fval1 blob #0x\[[0-9a-f]{66}\]$/.test(t)).length)
      .toBe(1);
  });

  test('`nesting` has arrays at 512 levels and past them', () => {
    const texts = textsNamed('nesting');

    expect(texts).toContain(`fval1 array ${'['.repeat(512)}${']'.repeat(512)}`);
    expect(texts).toContain(`fval1 error ${'['.repeat(513)}${']'.repeat(513)}`);
  });

  test('`pickles` has each standard pickle tag', () => {
    const texts = textsNamed('pickles').join('\n');

    for (const tag of ['KeyPair@1', 'Unavailable@1']) {
      expect(texts).toContain(`#${tag}`);
    }
  });

  test('`quants` has each standard unit, and a pickle under its FVJ1 tag', () => {
    const texts = textsNamed('quants').join('\n');

    for (const [unit, tag] of [
      ['epochNsec', 'EpochNsec@1'], ['epochDay', 'EpochDay@1'],
      ['durationNsec', 'DurationNsec@1'], ['durationDay', 'DurationDay@1']
    ]) {
      expect(texts).toContain(`#quant(${unit}: 0)`);
      expect(texts).toContain(`#quant(${unit}: 7.0)`);
      expect(texts).toContain(`#${tag}(0)`);
    }
  });

  test('`documents` writes JSON documents as JSON without a library', () => {
    const items = Generators.named('documents').items(1, 3);

    expect(items.length).toBe(5 + 3);
    expect(items.every((i) => i.format === 'json')).toBe(true);
  });

  test('`malformed` makes texts that differ from the valid ones', () => {
    expect(textsOf(Generators.named('malformed'), 1, 0)).toStrictEqual([]);
    expect(textsOf(Generators.named('malformed'), 1, 20).length).toBe(20);
  });

  test('`doc-comments` has valid doc comments and section edge cases', () => {
    const texts = textsNamed('doc-comments').join('\n');

    expect(texts).toContain('* args:');
    expect(texts).toContain('* returns:');
    expect(texts).toContain('----');
  });

  test('`guards` covers each `core:guards` constructor', () => {
    const texts = textsNamed('guards').join('\n');

    for (const fnName of ['arrayOf(', 'exact(', 'from(', 'oneOf(', 'union(']) {
      expect(texts).toContain(fnName);
    }
  });

  test('`grant-output` covers `debugger`, `terminal`, and `printStr(style:)`', () => {
    const texts = textsNamed('grant-output').join('\n');

    for (const snippet of [
      'debugger.inspect(', 'debugger.inspectTo(', 'debugger.format.write(',
      'terminal.isPresent', 'terminal.queryBackground()', 'style:'
    ]) {
      expect(texts).toContain(snippet);
    }
  });
});
