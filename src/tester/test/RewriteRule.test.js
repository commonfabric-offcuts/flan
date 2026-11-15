import { RewriteRule } from 'fabrival-tester/diff/RewriteRule.js';

describe('parseLine()', () => {
  test('parses a rule with `/` delimiters', () => {
    const rule = RewriteRule.parseLine('type-name: s/@integer/@int/g');

    expect(rule.name).toBe('type-name');
    expect(rule.apply('@integer and @integer')).toBe('@int and @int');
  });

  test('replaces only the first match without `g`', () => {
    const rule = RewriteRule.parseLine('x: s/a/b/');

    expect(rule.apply('aaa')).toBe('baa');
  });

  test('takes any delimiter, and the delimiter escaped as itself', () => {
    const rule = RewriteRule.parseLine('paths: s|a\\|b|c\\|d|g');

    expect(rule.apply('a|b a|b')).toBe('c|d c|d');
  });

  test('takes `/` escaped in a `/`-delimited rule', () => {
    const rule = RewriteRule.parseLine('slash: s/a\\/b/c\\/d/');

    expect(rule.apply('a/b')).toBe('c/d');
  });

  test('takes groups in the replacement', () => {
    const rule =
      RewriteRule.parseLine('shift: s/stdin:(\\d+):(\\d+):/at $1, $2:/g');

    expect(rule.apply('fvi: stdin:1:3: Bad.')).toBe('fvi: at 1, 3: Bad.');
  });

  test('takes the flags of a regular expression', () => {
    const rule = RewriteRule.parseLine('case: s/abc/x/gi');

    expect(rule.apply('ABC abc')).toBe('x x');
  });

  test('takes a name with spaces in it', () => {
    expect(RewriteRule.parseLine('a type name: s/a/b/').name)
      .toBe('a type name');
  });

  test.each`
    line
    ${'no colon s/a/b/'}
    ${'name: t/a/b/'}
    ${'name: s/a/b'}
    ${'name: s/a/b/c/d'}
    ${'name: s/(/b/'}
    ${'name: s/a/b/q'}
    ${'name: s'}
  `('throws for `$line`', ({ line }) => {
    expect(() => RewriteRule.parseLine(line)).toThrow();
  });
});

describe('parseFile()', () => {
  test('parses every rule, skipping comments and blank lines', () => {
    const rules = RewriteRule.parseFile(
      '# Renames.\n\nfirst: s/a/b/\n  # Indented comment.\nsecond: s/b/c/\n',
      'rules.txt');

    expect(rules.map((r) => r.name)).toStrictEqual(['first', 'second']);
  });

  test('names the file and the line of a bad rule', () => {
    expect(() => RewriteRule.parseFile('# x\nok: s/a/b/\nbad\n', 'r.txt'))
      .toThrow(/^r\.txt:3: /);
  });
});

describe('applyAll()', () => {
  test('applies the rules in turn, noting the ones that changed something', () => {
    const rules     = RewriteRule.parseFile(
      'one: s/a/b/g\ntwo: s/b/c/g\nthree: s/z/y/g\n', 'r');
    const changedBy = new Set();

    expect(RewriteRule.applyAll(rules, 'ab', changedBy)).toBe('cc');
    expect([...changedBy]).toStrictEqual(['one', 'two']);
  });

  test('gives the same result each time a global rule is applied', () => {
    const [rule] = RewriteRule.parseFile('g: s/a/b/g\n', 'r');

    expect(rule.apply('aa')).toBe('bb');
    expect(rule.apply('aa')).toBe('bb');
  });
});
