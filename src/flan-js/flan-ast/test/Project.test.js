import { Fval1Parser } from '@this/codec-fval1';
import { FabricInt, FabricRecord } from '@this/data-model';
import { FlanArgError, FlanAstError } from '@this/error';

import { Block } from '#x/Block';
import { FlanAst } from '#x/FlanAst';
import { Literal } from '#x/Literal';
import { Program } from '#x/Program';
import { Project } from '#x/Project';
import { VarDef } from '#x/VarDef';

/** @type {FabricRecord} The record of a declaration. */
const RECORD = /** @type {FabricRecord} */ (Fval1Parser.parseOne(
  '{ suffixes: { ".x": @flanCode, ".b": @flanAst } }'));

/** @type {Project} The project which it declares. */
const PROJECT = Project.fromRecord(RECORD);

/**
 * Makes a program which defines `x`.
 *
 * @param {?Project} project The project it declares, or `null` for none.
 * @param {Array<string>} [exports] The names which it exports.
 * @returns {Program} The program.
 */
function programOf(project, exports = []) {
  const definition = VarDef.of('x', Literal.of(new FabricInt(1n)));

  return Program.of([], Block.of([], null, null, null, [definition]), null,
    null, exports, project);
}

describe('Project', () => {
  test('is made from a record, and gives an equal one', () => {
    expect([...PROJECT.suffixes])
      .toStrictEqual([['.b', 'flanAst'], ['.x', 'flanCode']]);
    expect(PROJECT.toRecord().equals(RECORD)).toBe(true);
  });

  test('throws for suffixes which are not a `Map`', () => {
    // @ts-expect-error: The argument is wrong on purpose.
    expect(() => new Project(1)).toThrow(FlanArgError);
  });

  test.each`
    entries                                   | message
    ${[]}                                     | ${'A project\'s record must have `suffixes`; without the declaration, the one suffix is `.flan`.'}
    ${[['a b', new FabricInt(1n)]]}           | ${'Unknown key in a project\'s record: `a b`.'}
    ${[['c', RECORD], ['b', RECORD], ['suffixes', RECORD], ['a', RECORD]]} | ${'Unknown keys in a project\'s record: `a`, `b`, and `c`.'}
  `('finds the problem: $message', ({ entries, message }) => {
    expect(Project.problemOf(new FabricRecord(entries))).toBe(message);
  });

  test.each`
    suffixes                                  | message
    ${'1'}                                    | ${'A project\'s `suffixes` must be a `Record`; got a value of class `Int`.'}
    ${'{}'}                                   | ${'A project\'s `suffixes` must not be empty; without the declaration, the one suffix is `.flan`.'}
    ${'{ ".a": 1, ".": @flanCode }'}          | ${'Each suffix of a project must be a `.` with something after it, and no `/`; got `"."`.'}
    ${'{ ".a/b": @flanCode }'}                | ${'Each suffix of a project must be a `.` with something after it, and no `/`; got `".a/b"`.'}
    ${'{ ".a": 1 }'}                          | ${'The suffix `".a"` of a project must be `@flanCode` or `@flanAst`; got a value of class `Int`.'}
    ${'{ ".a": @flanAst, ".b": @"x y" }'}     | ${'The suffix `".b"` of a project must be `@flanCode` or `@flanAst`; got `@"x y"`.'}
    ${'{ ".a": @fval1 }'}                     | ${'The suffix `".a"` of a project must be `@flanCode` or `@flanAst`; `@fval1` is not supported yet.'}
  `('finds the problem of the suffixes $suffixes', ({ suffixes, message }) => {
    const record =
      new FabricRecord([['suffixes', Fval1Parser.parseOne(suffixes)]]);

    expect(Project.problemOf(record)).toBe(message);
  });

  test('finds no problem with a record of `suffixes`', () => {
    expect(Project.problemOf(RECORD)).toBeNull();
  });
});

describe('a `Program` with a project', () => {
  test('has it as a value', () => {
    const program = programOf(PROJECT);
    const payload = /** @type {FabricRecord} */ (program.payload);

    expect(program.project).toBe(PROJECT);
    expect(payload.getElseNull('project')?.equals(RECORD)).toBe(true);
    expect(programOf(null).project).toBeNull();
  });

  test('keeps it when it is given another path', () => {
    const program = FlanAst.withPath(programOf(PROJECT), 'p');

    expect(program.project).toBe(PROJECT);
  });

  test('is an error if it has exports', () => {
    expect(() => programOf(PROJECT, ['x'])).toThrow(FlanArgError);
  });

  test('is an error of `checkNoProject()`', () => {
    expect(() => FlanAst.checkNoProject(programOf(null), 'vat')).not.toThrow();

    const check = () =>
      FlanAst.checkNoProject(programOf(PROJECT), 'stdin');

    expect(check).toThrow(FlanAstError);
    expect(check).toThrow('At `project`: Cannot declare a project in a program read from stdin: ');
  });
});

describe('isProjectFile()', () => {
  test.each`
    path                   | expected
    ${'project.flan'}      | ${true}
    ${'./project.flan'}    | ${true}
    ${'/a/project.fval1'}  | ${true}
    ${'project'}           | ${false}
    ${'project.txt'}       | ${false}
    ${'a-project.flan'}    | ${false}
    ${'project.flan/a'}    | ${false}
    ${'Project.flan'}      | ${false}
  `('is `$expected` for `$path`', ({ path, expected }) => {
    expect(Project.isProjectFile(path)).toBe(expected);
  });
});
