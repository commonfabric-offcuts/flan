import { CorpusItem } from 'flan-tester/diff/CorpusItem.js';
import { Expectations } from 'flan-tester/diff/Expectations.js';
import { ItemInputs } from 'flan-tester/diff/ItemInputs.js';
import { Mode } from 'flan-tester/diff/Mode.js';
import { RunOutcome } from 'flan-tester/diff/RunOutcome.js';
import { Verdict } from 'flan-tester/diff/Verdict.js';

const encoder = new TextEncoder();

const out = (status, stdout, stderr = '') =>
  new RunOutcome(status, stdout, stderr);

/**
 * Makes an item's inputs: the item itself for both builds, or, given a
 * second text, that for the tree.
 *
 * @param {string} text The item's text.
 * @param {object} [options] The options.
 * @param {string} [options.source] The item's source.
 * @param {?string} [options.treeText] The tree's input, if not the item.
 * @returns {ItemInputs} The inputs.
 */
function inputs(text, { source = 'generated x #1', treeText = null } = {}) {
  const item = new CorpusItem(source, 'fval1', encoder.encode(text));
  const tree = (treeText === null)
    ? item
    : item.withText('fval1', encoder.encode(treeText));

  return new ItemInputs(item, item, tree);
}

/**
 * Compares two outcomes under expectations.
 *
 * @param {string} file The expectations file's text.
 * @param {RunOutcome} baseline The baseline's outcome.
 * @param {RunOutcome} tree The tree's outcome.
 * @param {object} [where] The run.
 * @param {ItemInputs} [where.pair] Its inputs.
 * @param {string} [where.mode] Its mode.
 * @returns {Verdict} The verdict.
 */
function compare(file, baseline, tree, where = {}) {
  const { pair = inputs('#KeyPair@1 {}'), mode = 'fval1' } = where;

  return Expectations.parse(file, 'e.txt')
    .compare(pair, Mode.named(mode), baseline, tree);
}

/**
 * Gets the label of a verdict that must be an explained one, or `null` for
 * any other.
 *
 * @param {Verdict} verdict The verdict.
 * @returns {?string} The label.
 */
const explainedBy = (verdict) =>
  (verdict.kind === 'explained') ? verdict.label : null;

const HASH = (digit) => `#base64[fid1:${digit.repeat(43)}]\n`;

describe('compare(), with rewrite rules', () => {
  test('finds identical outcomes identical', () => {
    expect(compare('', out(0, '1\n'), out(0, '1\n'))).toBe(Verdict.IDENTICAL);
  });

  test('takes a lone surrogate as written to a process, as U+FFFD', () => {
    expect(compare('', out(0, 'a\uD800'), out(0, 'a�')).kind)
      .toBe('identical');
  });

  test('explains a difference that the rules remove, by the rules that changed something', () => {
    const verdict = compare(
      'type-name: s/@integer/@int/g\nunused: s/zzz/y/\ncase: s/Bad/bad/\n',
      out(1, '@integer\n', 'fvi: Bad.\n'), out(1, '@int\n', 'fvi: bad.\n'));

    expect(verdict).toStrictEqual(new Verdict('explained', 'type-name + case'));
  });

  test('does not explain a change of status by rewriting', () => {
    const verdict = compare('x: s/a/b/\n', out(0, 'a\n'), out(1, 'b\n'));

    expect(verdict).toStrictEqual(
      new Verdict('unexplained', 'status 0 against 1'));
  });

  test('classes what the rules leave, after rewriting', () => {
    const verdict = compare('type-name: s/@integer/@int/g\n',
      out(0, '@integer\n', 'x'), out(0, '@int\n', 'y'));

    expect(verdict).toStrictEqual(new Verdict('unexplained', 'stderr differs'));
  });
});

describe('compare(), with a rewrite block', () => {
  const FILE = [
    'expect key-bytes',
    '  modes: fvj1',
    '  input: /KeyPair@1/',
    '  rewrite: s/"Key":"(\\w*)"/"Key":{"\\/Bytes@1":"$1"}/g',
    ''
  ].join('\n');

  test('explains a difference its rewrites remove, in its scope', () => {
    expect(explainedBy(compare(FILE, out(0, '"Key":"AQ"\n'),
      out(0, '"Key":{"/Bytes@1":"AQ"}\n'), { mode: 'fvj1' })))
      .toBe('key-bytes');
  });

  test('does not apply outside its modes', () => {
    expect(compare(FILE, out(0, '"Key":"AQ"\n'),
      out(0, '"Key":{"/Bytes@1":"AQ"}\n'), { mode: 'fval1' }).kind)
      .toBe('unexplained');
  });

  test('does not apply to an input its pattern does not match', () => {
    expect(compare(FILE, out(0, '"Key":"AQ"\n'),
      out(0, '"Key":{"/Bytes@1":"AQ"}\n'),
      { mode: 'fvj1', pair: inputs('#Other@1 {}') }).kind)
      .toBe('unexplained');
  });

  test('rewrites together with the rules and the other rewrite blocks, each counted', () => {
    const file = `${FILE}\nexpect renamed\n  rewrite: s/old/new/g\nunused: s/q/r/\n`
      + 'case: s/BAD/bad/\n';

    expect(compare(file, out(1, '"Key":"AQ" old\n', 'BAD'),
      out(1, '"Key":{"/Bytes@1":"AQ"} new\n', 'bad'), { mode: 'fvj1' }))
      .toStrictEqual(new Verdict('explained', 'key-bytes + renamed + case'));
  });

  test('tests its patterns on the outputs as written', () => {
    const file = 'expect x\n  baseline stderr: /^old$/\n  rewrite: s/old/new/\n';

    expect(explainedBy(compare(file, out(1, '', 'old'), out(1, '', 'new'))))
      .toBe('x');
    expect(explainedBy(compare(`a: s/old/older/\n${file.replace('s/old/', 's/older/')}`,
      out(1, '', 'old'), out(1, '', 'new')))).toBe('a + x');
  });
});

describe('compare(), with `rewrite both`', () => {
  const FILE = 'expect number\n  rewrite both: s/(#Iota\\()\\d+/$1_/g\n';

  test('explains a difference which rewriting both outputs removes', () => {
    expect(explainedBy(
      compare(FILE, out(0, '#Iota(10)\n'), out(0, '#Iota(4)\n'))))
      .toBe('number');
  });

  test('does not explain a run which differs in something else too', () => {
    const verdict =
      compare(FILE, out(0, '[#Iota(10),1]\n'), out(0, '[#Iota(4),2]\n'));

    expect(verdict.kind).toBe('unexplained');
    expect(verdict.label).toBe('stdout differs');
  });
});

describe('compare(), with a condition block', () => {
  test.each`
    status                  | from | to   | explained
    ${'same'}               | ${1} | ${1} | ${true}
    ${'same'}               | ${0} | ${1} | ${false}
    ${'both fail'}          | ${1} | ${2} | ${true}
    ${'both fail'}          | ${0} | ${1} | ${false}
    ${'failure to success'} | ${1} | ${0} | ${true}
    ${'failure to success'} | ${0} | ${1} | ${false}
    ${'success to failure'} | ${0} | ${1} | ${true}
    ${'success to failure'} | ${1} | ${0} | ${false}
    ${'changed'}            | ${0} | ${1} | ${true}
    ${'changed'}            | ${1} | ${0} | ${true}
    ${'changed'}            | ${1} | ${2} | ${false}
    ${'any'}                | ${2} | ${0} | ${true}
  `('with `status: $status`, explains $from to $to: $explained', ({ status, from, to, explained }) => {
    const verdict = compare(`expect s\n  status: ${status}\n`,
      out(from, 'a\n', 'e'), out(to, 'b\n', 'f'));

    expect(verdict.kind).toBe(explained ? 'explained' : 'unexplained');
  });

  test('states a change of status and the message it came from', () => {
    const file = [
      'expect now-reads',
      '  status: failure to success',
      '  baseline stderr: /Bad state for `KeyPair@1`/',
      ''
    ].join('\n');

    expect(explainedBy(compare(file, out(1, '', 'Bad state for `KeyPair@1`: x.'),
      out(0, 'ok\n')))).toBe('now-reads');
    expect(compare(file, out(1, '', 'Some other error.'), out(0, 'ok\n')).kind)
      .toBe('unexplained');
  });

  test('states that an output may differ, as long as it still matches a pattern', () => {
    const file = [
      'expect fid1-hash',
      '  modes: hash',
      '  input: /KeyPair@1|Unavailable@1/',
      '  stdout: /^(#base64\\[fid1:[-_A-Za-z0-9]{43}\\]\\n)+$/',
      '  stderr: /^$/',
      ''
    ].join('\n');

    expect(explainedBy(compare(file, out(0, HASH('A')), out(0, HASH('B')),
      { mode: 'hash' }))).toBe('fid1-hash');
    expect(compare(file, out(0, HASH('A')), out(0, 'not a hash\n'),
      { mode: 'hash' }).kind).toBe('unexplained');
    expect(compare(file, out(0, HASH('A')), out(0, HASH('B')),
      { mode: 'hash', pair: inputs('[1]') }).kind).toBe('unexplained');
  });

  test('states that both fail, with the tree\'s message matching a pattern', () => {
    const file = 'expect c\n  status: both fail\n  tree stderr: /Bad state/\n';

    expect(explainedBy(compare(file, out(1, '', 'One.'), out(1, '', 'Bad state.'))))
      .toBe('c');
    expect(compare(file, out(1, '', 'Bad state.'), out(1, '', 'One.')).kind)
      .toBe('unexplained');
  });

  test('is scoped by the source of the item', () => {
    const file = 'expect gen\n  source: /^generated ints /\n  status: any\n';

    expect(compare(file, out(0, 'a'), out(0, 'b'),
      { pair: inputs('1', { source: 'generated ints #3' }) }).kind)
      .toBe('explained');
    expect(compare(file, out(0, 'a'), out(0, 'b'),
      { pair: inputs('1', { source: 'conformance a/a-b: x.fval' }) }).kind)
      .toBe('unexplained');
  });

  test('matches `input` against either build\'s input, and each side\'s on its own', () => {
    const pair = inputs('old form', { treeText: 'new form' });
    const run  = (scope) => compare(`expect x\n  ${scope}\n  status: any\n`,
      out(0, 'a'), out(0, 'b'), { pair }).kind;

    expect(run('input: /new/')).toBe('explained');
    expect(run('input: /old/')).toBe('explained');
    expect(run('baseline input: /new/')).toBe('unexplained');
    expect(run('tree input: /new/')).toBe('explained');
  });

  test('is counted under the first block, in file order, that applies', () => {
    const file = 'expect first\n  status: any\n\nexpect second\n  status: any\n';

    expect(explainedBy(compare(file, out(0, 'a'), out(1, 'b')))).toBe('first');
  });

  test('comes after the rewrites', () => {
    const file = 'expect broad\n  status: any\nrename: s/a/b/\n';

    expect(explainedBy(compare(file, out(0, 'a'), out(0, 'b')))).toBe('rename');
  });
});

describe('parse()', () => {
  test('reads a file of rewrite rules only, as before', () => {
    const expectations = Expectations.parse(
      '# x\nfirst: s/a/b/\n\nfirst: s/c/d/\n  indented: s/e/f/\n', 'e.txt');

    expect(expectations.names).toStrictEqual(['first', 'indented']);
    expect(expectations.blocks).toStrictEqual([]);
  });

  test('reads blocks and rules in file order, with comments inside blocks', () => {
    const expectations = Expectations.parse([
      'a: s/x/y/',
      'expect b',
      '  # A comment.',
      '',
      '  modes: hash, fvj1, program-2',
      '  status: any',
      'c: s/x/y/',
      'expect d',
      '  rewrite: s/1/2/',
      ''
    ].join('\n'), 'e.txt');

    expect(expectations.names).toStrictEqual(['a', 'b', 'c', 'd']);
    expect(expectations.blocks.map((b) => [b.name, b.line]))
      .toStrictEqual([['b', 2], ['d', 8]]);
  });

  test.each`
    text                                                  | line | message
    ${'bad line'}                                         | ${1} | ${/Expected `<name>: s/}
    ${'expect a\n  nokey'}                                | ${2} | ${/Expected `<key>: <value>`/}
    ${'expect a\n  colour: red'}                          | ${2} | ${/Unknown key: colour/}
    ${'expect a\n  status: sideways'}                     | ${2} | ${/`status` takes one of/}
    ${'expect a\n  status: any\n  status: any'}           | ${3} | ${/`status` given twice/}
    ${'expect a\n  modes: hash, nope'}                    | ${2} | ${/Not a mode: `nope`/}
    ${'expect a\n  modes: all\n  modes: hash'}            | ${3} | ${/`modes` given twice/}
    ${'expect a\n  input: KeyPair'}                       | ${2} | ${/Expected `\/<pattern>\/<flags>`/}
    ${'expect a\n  input: /(/'}                           | ${2} | ${/Bad pattern/}
    ${'expect a\n  input: /x/g'}                          | ${2} | ${/no `g` or `y` flag/}
    ${'expect a\n  input: /x/\n  input: /y/'}             | ${3} | ${/`input` given twice/}
    ${'expect a\n  rewrite: t/a/b/'}                      | ${2} | ${/Expected `s\/<pattern>/}
    ${'expect a\n  rewrite: s/a/b/\n  status: any'}       | ${1} | ${/has `status: same`/}
    ${'expect a\n  rewrite both: s/a/b/\n  status: any'}  | ${1} | ${/has `status: same`/}
    ${'expect a\n  status: any\nexpect a\n  status: any'} | ${3} | ${/given to two entries/}
    ${'a: s/x/y/\nexpect a\n  status: any'}               | ${2} | ${/given to two entries/}
    ${'expect a\n  status: any\na: s/x/y/'}               | ${3} | ${/given to two entries/}
  `('throws for line $line of `$text`', ({ text, line, message }) => {
    expect(() => Expectations.parse(text, 'e.txt')).toThrow(message);
    expect(() => Expectations.parse(text, 'e.txt'))
      .toThrow(new RegExp(`^e\\.txt:${line}: `));
  });
});
