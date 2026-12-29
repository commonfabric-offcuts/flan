import { CorpusItem } from 'flan-tester/diff/CorpusItem.js';
import { FlanMode } from 'flan-tester/diff/FlanMode.js';

const decoder = new TextDecoder();
const encoder = new TextEncoder();

const program = (text) => new CorpusItem('test', 'flan', encoder.encode(text));
const value   = (text, format = 'fval1') =>
  new CorpusItem('test', format, encoder.encode(text));

describe('takes()', () => {
  test.each`
    mode              | ofProgram | ofValue
    ${'eval'}         | ${true}   | ${false}
    ${'stdin'}        | ${true}   | ${false}
    ${'file'}         | ${true}   | ${false}
    ${'check'}        | ${true}   | ${false}
    ${'data-formats'} | ${false}  | ${true}
  `('is right for `$mode`', ({ mode, ofProgram, ofValue }) => {
    expect(FlanMode.named(mode).takes(program('1'))).toBe(ofProgram);
    expect(FlanMode.named(mode).takes(value('1'))).toBe(ofValue);
  });

  test.each`
    what                  | bytes
    ${'holds a NUL'}      | ${encoder.encode('"\0"')}
    ${'is not UTF-8'}     | ${new Uint8Array([0x22, 0xff, 0x22])}
    ${'is very long'}     | ${new Uint8Array(200000).fill(0x20)}
  `('is `false` for `eval` of a program which $what', ({ bytes }) => {
    const item = new CorpusItem('test', 'flan', bytes);

    expect(FlanMode.named('eval').takes(item)).toBe(false);
    expect(FlanMode.named('stdin').takes(item)).toBe(true);
  });
});

describe('invocationOf()', () => {
  test('gives a program as an argument, on stdin, and as a file', () => {
    const item = program('=> 1');

    expect(FlanMode.named('eval').invocationOf(item).args)
      .toStrictEqual(['--eval', '--', '=> 1']);

    const onStdin = FlanMode.named('stdin').invocationOf(item);
    expect(onStdin.args).toStrictEqual(['-']);
    expect(decoder.decode(onStdin.stdin)).toBe('=> 1');

    const asFile = FlanMode.named('file').invocationOf(item);
    expect([...asFile.files.keys()]).toStrictEqual(asFile.args);
    expect(decoder.decode(asFile.files.get(asFile.args[0]))).toBe('=> 1');
  });

  test('gives a program, or a project, as files with `--check`', () => {
    const ofProgram = FlanMode.named('check').invocationOf(program('=> 1'));

    expect(ofProgram.args).toStrictEqual(['--check', 'program.flan']);
    expect([...ofProgram.files.keys()]).toStrictEqual(['program.flan']);

    const project = new CorpusItem('test', CorpusItem.PROJECT_FORMAT,
      encoder.encode('=== p/\n\n=== p/project.flan\n1\n=== p/a.flan\n2\n'));

    expect(FlanMode.named('check-project').takes(project)).toBe(true);
    expect(FlanMode.named('check').takes(project)).toBe(false);

    const ofProject = FlanMode.named('check-project').invocationOf(project);

    expect(ofProject.args).toStrictEqual(['--check', 'p/']);
    expect([...ofProject.files.keys()])
      .toStrictEqual(['p/', 'p/project.flan', 'p/a.flan']);
    expect(FlanMode.named('project').invocationOf(project).args)
      .toStrictEqual(['p/']);
  });

  test.each([
    ['load-project', 'vat.loader'],
    ['make-project', 'vats.make(args[0], fileSystem: fileSystem']
  ])('gives a project to the program which runs one in a vat: %s', (name, code) => {
    const project = new CorpusItem('test', CorpusItem.PROJECT_FORMAT,
      encoder.encode('=== p/\n\n=== p/project.flan\n1\n=== p/a.flan\n2\n'));
    const { args, files } =
      FlanMode.named(name).invocationOf(project);

    expect(args).toStrictEqual([`${name}.flan`, 'p/project.flan']);
    expect([...files.keys()]).toStrictEqual(
      ['p/', 'p/project.flan', 'p/a.flan', `${name}.flan`]);
    expect(decoder.decode(files.get(`${name}.flan`))).toContain(code);
  });

  test('makes a program which holds a value\'s text, escaped', () => {
    const { stdin } =
      FlanMode.named('data-formats').invocationOf(value('"\\é\n', 'jsonc'));

    expect(decoder.decode(stdin))
      .toContain('jsonc.parse("\\u{22}\\u{5c}\\u{e9}\\u{a}")');
  });

  test('makes a program which holds bytes which are not UTF-8 as a `blob`', () => {
    const { stdin } = FlanMode.named('data-formats').invocationOf(
      new CorpusItem('test', 'fval1', new Uint8Array([0x5b, 0xff])));

    expect(decoder.decode(stdin)).toContain('fval1.parse(#0x[5bff])');
  });
});

describe('named()', () => {
  test('throws for a name of no mode', () => {
    expect(() => FlanMode.named('hash')).toThrow();
  });
});
