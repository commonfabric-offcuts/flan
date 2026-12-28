/**
 * Tests of the declaration of a program's project, by each of the parser's ways
 * to parse a program.
 */

import { FlanSyntaxError } from '@this/error';
import { FlanAst } from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';

/** @type {string} A program which declares a project. */
const TEXT = 'project { suffixes: { ".x": @flanAst } }\n'
  + 'import { a } from project:b.c\n=> a';

describe('the declaration of a project', () => {
  test('is the program\'s `project`, which its span covers', () => {
    const program = FlanParser.parseProgram(TEXT, 'p');

    expect([...program.project?.suffixes ?? []])
      .toStrictEqual([['.x', 'flanAst']]);
    expect(program.imports[0].source).toBe('project:b.c');
    expect(program.span)
      .toStrictEqual({ path: 'p', start: 0, length: TEXT.length });
  });

  test('may be all that a program has', () => {
    const program = FlanParser.parseProgram(
      ' project {suffixes:{".x":@flanAst}} // c');

    expect(program.project).not.toBeNull();
    expect(program.span).toStrictEqual({ start: 1, length: 34 });
  });

  test('is read back from the AST\'s value', () => {
    const program = FlanParser.parseProgram(TEXT, 'p');
    const read    = FlanAst.programFromValue(program);

    expect([...read.project?.suffixes ?? []])
      .toStrictEqual([['.x', 'flanAst']]);
    expect(read.equals(program)).toBe(true);
  });

  test('may follow the file\'s doc comment', () => {
    const program = FlanParser.parseProgram(
      '---\nDoc.\n---\n\nproject { suffixes: { ".x": @flanAst } }', null,
      { docs: true });

    expect(program.doc).toBe('Doc.\n');
    expect(program.project).not.toBeNull();
  });

  test.each`
    what                         | parse
    ${'a program from stdin'}    | ${() => FlanParser.parseProgram(TEXT, null, { notInProject: 'stdin' })}
    ${'one in another file'}     | ${() => FlanParser.parseProgram(TEXT, null, { notInProject: 'otherFile' })}
    ${'a module'}                | ${() => FlanParser.parseModule(TEXT)}
    ${'a top-level program'}     | ${() => FlanParser.parseTopLevelProgram(TEXT)}
    ${'a program for `--eval`'}  | ${() => FlanParser.parseEvalProgram(TEXT)}
    ${'a program of an expression'} | ${() => FlanParser.parseExpressionProgram(TEXT)}
    ${'an entry of a session'}   | ${() => FlanParser.parseReplEntry(TEXT)}
  `('is an error in $what', ({ parse }) => {
    expect(parse).toThrow(FlanSyntaxError);
    expect(parse).toThrow(/^1:1: Cannot declare a project in /);
  });

  test.each`
    what               | parse
    ${'a lone block'}  | ${() => FlanParser.parseBlock(TEXT)}
    ${'an expression'} | ${() => FlanParser.parseExpression('project {}')}
  `('is out of place in $what', ({ parse }) => {
    expect(parse).toThrow('1:1: Cannot use `project` except at the top');
  });

  test.each`
    text
    ${'project'}
    ${'project = 1'}
    ${'project\n{ suffixes: 1 }'}
    ${'project "abc'}
    ${'project \u{e9}'}
  `('is not begun by $text', ({ text }) => {
    expect(() => FlanParser.parseProgram(text)).toThrow(
      '1:1: Cannot use `project` as a name: it is a reserved word.');
  });

  test.each`
    record                                | problem
    ${'{ suffixes: x, version: 1 }'}      | ${'Unknown key in a project\'s record: `version`.'}
    ${'{ b: x, a: delete, (@c): ?1 }'}    | ${'Unknown keys in a project\'s record: `a`, `b`, and `c`.'}
    ${'{ a: 1, a: { d: x } }'}            | ${'Unknown key in a project\'s record: `a`.'}
    ${'{ suffixes: { a: x } }'}           | ${'A project\'s record must be a literal, with nothing in it to evaluate.'}
    ${'{ a: 1, ...{ b: 1 } }'}            | ${'A project\'s record must be a literal, with nothing in it to evaluate.'}
    ${'{ a: 1, ("b"): 1 }'}               | ${'A project\'s record must be a literal, with nothing in it to evaluate.'}
  `('has a problem with the record $record', ({ record, problem }) => {
    expect(() => FlanParser.parseProgram(`project ${record}`))
      .toThrow(`1:9: ${problem}`);
  });

  test('is not an import, in a prelude', () => {
    expect(() => FlanParser.parseImports(TEXT))
      .toThrow('1:1: A prelude has import statements only.');
  });
});

describe('the export of a module', () => {
  test('is among the imports, in any order with them', () => {
    const text = 'export module if\nimport { a } from module:b.c\n'
      + 'export module b; a';

    for (const program of [
      FlanParser.parseProgram(text, 'p'), FlanParser.parseModule(text, 'p')
    ]) {
      expect(program.moduleExports.map(({ name, span }) => ({ name, span })))
        .toStrictEqual([
          { name: 'if', span: { start: 0, length: 16 } },
          { name: 'b', span: { start: 46, length: 15 } }
        ]);
      expect(program.imports[0].source).toBe('module:b.c');
      expect(program.span)
        .toStrictEqual({ path: 'p', start: 0, length: text.length });
      expect(FlanAst.programFromValue(program).equals(program)).toBe(true);
    }
  });

  test('may be all that a program has', () => {
    const program = FlanParser.parseProgram(' export module a // c');

    expect(program.moduleExports.length).toBe(1);
    expect(program.span).toStrictEqual({ start: 1, length: 15 });
  });

  test.each`
    what                         | parse
    ${'a program from stdin'}    | ${(t) => FlanParser.parseProgram(t, null, { notInProject: 'stdin' })}
    ${'one in another file'}     | ${(t) => FlanParser.parseProgram(t, null, { notInProject: 'otherFile' })}
    ${'a top-level program'}     | ${(t) => FlanParser.parseTopLevelProgram(t)}
    ${'a program for `--eval`'}  | ${(t) => FlanParser.parseEvalProgram(t)}
    ${'a program of an expression'} | ${(t) => FlanParser.parseExpressionProgram(t)}
    ${'an entry of a session'}   | ${(t) => FlanParser.parseReplEntry(t)}
  `('is an error in $what', ({ parse }) => {
    expect(() => parse('export module a')).toThrow(FlanSyntaxError);
    expect(() => parse('export module a'))
      .toThrow(/^1:1: Cannot export a module in /);
    expect(() => parse('{ export module a }')).toThrow(
      '1:3: Cannot use `export module` except at the top of a program, among its imports.');
  });

  test.each`
    what               | parse
    ${'a lone block'}  | ${() => FlanParser.parseBlock('export module a')}
    ${'a prelude'}     | ${() => FlanParser.parseImports('export module a')}
  `('is an error in $what', ({ parse }) => {
    expect(parse).toThrow(
      /^1:1: (Cannot use `export module` except |A prelude has import )/);
  });
});

describe('`parseModule()` with a prelude', () => {
  test('gives the module the imports which it uses', () => {
    const prelude = FlanParser.parseImports(
      'import { a, b } from core:x\nimport n from core:y', '(prelude)');
    const module  = FlanParser.parseModule(
      'export const c = [b, n.d]', 'm', {}, prelude);

    expect(module.exports).toStrictEqual(['c']);
    expect(module.imports.map((i) => i.bindings.map((b) => b.name)))
      .toStrictEqual([['b'], ['n.d']]);
  });
});
