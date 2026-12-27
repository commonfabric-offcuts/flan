import { Fval1Parser } from '@this/codec-fval1';
import { FabricInt, FabricRecord, FabricString } from '@this/data-model';
import { FlanArgError, FlanAstError } from '@this/error';

import { Block } from '#x/Block';
import { FlanAst } from '#x/FlanAst';
import { Literal } from '#x/Literal';
import { Program } from '#x/Program';
import { Project } from '#x/Project';
import { VarDef } from '#x/VarDef';

/** @type {FabricRecord} The record of a declaration. */
const RECORD = new FabricRecord([['root', new FabricString('a/b')]]);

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
    const project = Project.fromRecord(RECORD);

    expect(project.root).toBe('a/b');
    expect(project.toRecord().equals(RECORD)).toBe(true);
  });

  test('throws for a root which is no string', () => {
    // @ts-expect-error: The argument is wrong on purpose.
    expect(() => new Project(1)).toThrow(FlanArgError);
  });

  test.each`
    entries                                   | message
    ${[]}                                     | ${'A project\'s record must have a `root`.'}
    ${[['root', new FabricInt(1n)]]}          | ${'A project\'s `root` must be a `String`; got a value of class `Int`.'}
    ${[['a b', new FabricInt(1n)]]}           | ${'Unknown key in a project\'s record: `a b`.'}
    ${[['c', RECORD], ['b', RECORD], ['root', RECORD], ['a', RECORD]]} | ${'Unknown keys in a project\'s record: `a`, `b`, and `c`.'}
  `('finds the problem: $message', ({ entries, message }) => {
    expect(Project.problemOf(new FabricRecord(entries))).toBe(message);
  });

  test.each`
    suffixes                                  | message
    ${'1'}                                    | ${'A project\'s `suffixes` must be a `Record`; got a value of class `Int`.'}
    ${'{}'}                                   | ${'A project\'s `suffixes` must not be empty; without it, the one suffix is `.flan`.'}
    ${'{ ".a": 1, ".": @flanCode }'}          | ${'Each suffix of a project must be a `.` with something after it, and no `/`; got `"."`.'}
    ${'{ ".a/b": @flanCode }'}                | ${'Each suffix of a project must be a `.` with something after it, and no `/`; got `".a/b"`.'}
    ${'{ ".a": 1 }'}                          | ${'The suffix `".a"` of a project must be `@flanCode` or `@flanAst`; got a value of class `Int`.'}
    ${'{ ".a": @flanAst, ".b": @"x y" }'}     | ${'The suffix `".b"` of a project must be `@flanCode` or `@flanAst`; got `@"x y"`.'}
    ${'{ ".a": @fval1 }'}                     | ${'The suffix `".a"` of a project must be `@flanCode` or `@flanAst`; `@fval1` is not supported yet.'}
  `('finds the problem of the suffixes $suffixes', ({ suffixes, message }) => {
    const record = new FabricRecord(
      [...RECORD.entries(), ['suffixes', Fval1Parser.parseOne(suffixes)]]);

    expect(Project.problemOf(record)).toBe(message);
  });

  test('has the suffixes as they are written, or else the one', () => {
    const record  = new FabricRecord([
      ...RECORD.entries(),
      ['suffixes', Fval1Parser.parseOne('{ ".x": @flanCode, ".b": @flanAst }')]
    ]);
    const project = Project.fromRecord(record);

    expect([...project.suffixes])
      .toStrictEqual([['.b', 'flanAst'], ['.x', 'flanCode']]);
    expect(project.toRecord().equals(record)).toBe(true);
    expect([...Project.fromRecord(RECORD).suffixes])
      .toStrictEqual([['.flan', 'flanCode']]);
  });

  test('finds no problem with a record of a `root`', () => {
    expect(Project.problemOf(RECORD)).toBeNull();
  });
});

describe('a `Program` with a project', () => {
  test('has it as a value', () => {
    const program = programOf(new Project('a/b'));
    const payload = /** @type {FabricRecord} */ (program.payload);

    expect(program.project?.root).toBe('a/b');
    expect(payload.getElseNull('project')?.equals(RECORD)).toBe(true);
    expect(programOf(null).project).toBeNull();
  });

  test('keeps it when it is given another path', () => {
    const program = FlanAst.withPath(programOf(new Project('a/b')), 'p');

    expect(program.project?.root).toBe('a/b');
  });

  test('is an error if it has exports', () => {
    expect(() => programOf(new Project('.'), ['x'])).toThrow(FlanArgError);
  });

  test('is an error of `checkNoProject()`', () => {
    expect(() => FlanAst.checkNoProject(programOf(null), 'vat')).not.toThrow();

    const check = () =>
      FlanAst.checkNoProject(programOf(new Project('.')), 'stdin');

    expect(check).toThrow(FlanAstError);
    expect(check).toThrow('At `project`: Cannot declare a project in a program read from stdin: ');
  });
});
