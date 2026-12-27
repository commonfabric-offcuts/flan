/**
 * Tests of the declaration of a program's project, by each of the parser's ways
 * to parse a program.
 */

import { FlanSyntaxError } from '@this/error';
import { FlanAst } from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';

/** @type {string} A program which declares a project. */
const TEXT = 'project { root: ".." }\nimport { a } from project:b.c\n=> a';

describe('the declaration of a project', () => {
  test('is the program\'s `project`, which its span covers', () => {
    const program = FlanParser.parseProgram(TEXT, 'p');

    expect(program.project?.root).toBe('..');
    expect(program.imports[0].source).toBe('project:b.c');
    expect(program.span)
      .toStrictEqual({ path: 'p', start: 0, length: TEXT.length });
  });

  test('may be all that a program has', () => {
    const program = FlanParser.parseProgram(' project {root:"."} // c');

    expect(program.project?.root).toBe('.');
    expect(program.span).toStrictEqual({ start: 1, length: 18 });
  });

  test('is read back from the AST\'s value', () => {
    const program = FlanParser.parseProgram(TEXT, 'p');
    const read    = FlanAst.programFromValue(program);

    expect(read.project?.root).toBe('..');
    expect(read.equals(program)).toBe(true);
  });

  test('may follow the file\'s doc comment', () => {
    const program = FlanParser.parseProgram(
      '---\nDoc.\n---\n\nproject { root: "." }', null, { docs: true });

    expect(program.doc).toBe('Doc.\n');
    expect(program.project?.root).toBe('.');
  });

  test.each`
    what                         | parse
    ${'a program from stdin'}    | ${() => FlanParser.parseProgram(TEXT, null, { isStdin: true })}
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
    ${'project\n{ root: "." }'}
    ${'project "abc'}
    ${'project \u{e9}'}
  `('is not begun by $text', ({ text }) => {
    expect(() => FlanParser.parseProgram(text)).toThrow(
      '1:1: Cannot use `project` as a name: it is a reserved word.');
  });

  test.each`
    record                                | problem
    ${'{ root: x, version: 1 }'}          | ${'Unknown key in a project\'s record: `version`.'}
    ${'{ b: x, a: delete, (@c): ?1 }'}    | ${'Unknown keys in a project\'s record: `a`, `b`, and `c`.'}
    ${'{ a: 1, a: { d: x } }'}            | ${'Unknown key in a project\'s record: `a`.'}
    ${'{ root: { a: x } }'}               | ${'A project\'s record must be a literal, with nothing in it to evaluate.'}
    ${'{ a: 1, ...{ b: 1 } }'}            | ${'A project\'s record must be a literal, with nothing in it to evaluate.'}
    ${'{ a: 1, ("b"): 1 }'}               | ${'A project\'s record must be a literal, with nothing in it to evaluate.'}
  `('has a problem with the record $record', ({ record, problem }) => {
    expect(() => FlanParser.parseProgram(`project ${record}`))
      .toThrow(`1:9: ${problem}`);
  });

  test('is no import, in a prelude', () => {
    expect(() => FlanParser.parseImports(TEXT))
      .toThrow('1:1: A prelude has import statements only.');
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
