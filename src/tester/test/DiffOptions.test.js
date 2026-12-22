import { DiffOptions } from 'flan-tester/diff/DiffOptions.js';
import { Mode } from 'flan-tester/diff/Mode.js';

const parse = (...args) => new DiffOptions(['out/flan-js', ...args]);

describe('DiffOptions', () => {
  test('has the defaults', () => {
    const options = parse('--baseline=base');

    expect(options.treeDir).toBe('out/flan-js');
    expect(options.baseline).toBe('base');
    expect(options.tree).toBe('out/flan-js');
    expect(options.corpusFrom).toBeNull();
    expect(options.corpus).toBeNull();
    expect(options.generate).toStrictEqual([]);
    expect(options.seed).toBe(1);
    expect(options.count).toBe(20);
    expect(options.only).toBeNull();
    expect(options.via).toBeNull();
    expect(options.show).toBe(3);
    expect(options.out).toBeNull();
    expect(options.jobs).toBeNull();
  });

  test('takes every option', () => {
    const options = parse('--baseline=b', '--tree=t', '--corpus-from=c',
      '--corpus=d', '--read-format=json', '--generate=ints,floats',
      '--generate=ints', '--seed=5', '--count=0', '--only=fvj1,hash',
      '--program=it.size', '--program=it', '--programs=p.flan',
      '--expect=e.txt', '--show=all', '--out=o', '--jobs=3',
      '--map=baseline:mb.txt', '--map=tree:mt.txt');

    expect(options.tree).toBe('t');
    expect(options.corpusFrom).toBe('c');
    expect(options.corpus).toBe('d');
    expect(options.readFormat).toBe('json');
    expect(options.generate).toStrictEqual(['ints', 'floats']);
    expect(options.seed).toBe(5);
    expect(options.count).toBe(0);
    expect(options.only).toStrictEqual(['fvj1', 'hash']);
    expect(options.programs).toStrictEqual(['it.size', 'it']);
    expect(options.programsFile).toBe('p.flan');
    expect(options.expect).toBe('e.txt');
    expect(options.show).toBe(Infinity);
    expect(options.out).toBe('o');
    expect(options.jobs).toBe(3);
    expect(options.mapBaseline).toBe('mb.txt');
    expect(options.mapTree).toBe('mt.txt');
  });

  test('takes `--generate=all` as every generator', () => {
    expect(parse('--baseline=b', '--generate=all').generate.length)
      .toBeGreaterThan(10);
  });

  test('takes `--tool=flan`, with the generators of programs too', () => {
    const options =
      parse('--generate=all', '--tool=flan', '--baseline=b', '--minimize=4');

    expect(parse('--baseline=b').tool).toBe('fvi');
    expect(options.tool).toBe('flan');
    expect(options.minimize).toBe(4);
    expect(options.generate).toContain('ints');
    expect(options.generate).toContain('calls');
    expect(parse('--baseline=b', '--generate=all').generate)
      .not.toContain('calls');
  });

  test('takes `--corpus-from=none` as no suite', () => {
    expect(parse('--baseline=b', '--corpus-from=none').corpusFrom).toBeNull();
  });

  test.each`
    args
    ${[]}
    ${['--baseline=b', 'extra']}
    ${['--baseline=b', '--bogus=1']}
    ${['--baseline=b', '--baseline=c']}
    ${['--baseline=']}
    ${['--baseline=b', '--generate=nothing']}
    ${['--baseline=b', '--generate=calls']}
    ${['--baseline=b', '--tool=sh']}
    ${['--baseline=b', '--tool=flan', '--via=fvj1']}
    ${['--baseline=b', '--minimize=-1']}
    ${['--baseline=b', '--via=json']}
    ${['--baseline=b', '--via=fvj1', '--map=tree:m']}
    ${['--baseline=b', '--map=both:m']}
    ${['--baseline=b', '--read-format=json']}
    ${['--baseline=b', '--corpus=c', '--read-format=string']}
    ${['--baseline=b', '--seed=-1']}
    ${['--baseline=b', '--jobs=0']}
    ${['--baseline=b', '--show=some']}
    ${['--baseline=b', '--only=a,,b']}
    ${['--baseline=b', '-x']}
  `('throws for $args', ({ args }) => {
    expect(() => parse(...args)).toThrow();
  });

  test('throws without the tree directory', () => {
    expect(() => new DiffOptions(['--baseline=b'])).toThrow();
  });
});

describe('modesFrom()', () => {
  test('gets every mode without `--only`', () => {
    expect(parse('--baseline=b').modesFrom(Mode.ALL)).toStrictEqual([...Mode.ALL]);
  });

  test('gets the modes `--only` names, in its order', () => {
    const modes = [...Mode.ALL, Mode.program(1, 'it')];

    expect(parse('--baseline=b', '--only=program-1,fvj1').modesFrom(modes)
      .map((m) => m.name)).toStrictEqual(['program-1', 'fvj1']);
  });

  test('throws for a mode there is not', () => {
    expect(() => parse('--baseline=b', '--only=nope').modesFrom(Mode.ALL))
      .toThrow();
  });
});

describe('programsOf()', () => {
  test('gets blocks separated by blank lines, leaving out comments', () => {
    expect(DiffOptions.programsOf(
      '# Sizes.\nit.size\n\n\n# Two expressions.\nit.class\n'
      + '  # Inside.\nit.hash\n')).toStrictEqual([
      'it.size', 'it.class\nit.hash'
    ]);
  });

  test('gets nothing from comments and blank lines alone', () => {
    expect(DiffOptions.programsOf('\n# x\n\n')).toStrictEqual([]);
  });
});
