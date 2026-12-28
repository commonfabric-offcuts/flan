import { Fval1Parser } from '@this/codec-fval1';
import { FlanArgError, FlanAstError } from '@this/error';

import { Block } from '#x/Block';
import { FlanAst } from '#x/FlanAst';
import { ModuleExport } from '#x/ModuleExport';
import { Program } from '#x/Program';

/** @type {string} The text of a body, as FVAL1. */
const BODY = 'body: #core.flan.ast.Block@1 { statements: [] }';

/**
 * Makes a program which exports some modules.
 *
 * @param {Array<ModuleExport>} moduleExports The exports.
 * @returns {Program} The program.
 */
const programOf = (moduleExports) =>
  Program.of([], Block.of([]), null, null, [], null, moduleExports);

describe('ModuleExport', () => {
  test('is the pickle of its name', () => {
    const node = ModuleExport.of('a', { start: 1, length: 2 });

    expect(node.kind).toBe('moduleExport');
    expect(node.name).toBe('a');
    expect(node.span).toStrictEqual({ start: 1, length: 2 });
    expect(node.equals(Fval1Parser.parseOne(
      '#core.flan.ast.ModuleExport@1 { name: @a, span: { start: 1, length: 2 } }')))
      .toBe(true);
  });

  test.each(['', 'a.b', '1', '\u00e9'])('throws for the name `%s`', (name) => {
    expect(() => ModuleExport.of(name)).toThrow(FlanArgError);
  });
});

describe('a `Program` with `moduleExports`', () => {
  test('has them, in order, as a value too', () => {
    const nodes   = [ModuleExport.of('b'), ModuleExport.of('a')];
    const program = programOf(nodes);
    const read    = FlanAst.programFromValue(program);

    expect(program.moduleExports).toStrictEqual(nodes);
    expect(read.moduleExports.map(({ name }) => name)).toStrictEqual(['b', 'a']);
    expect(read.equals(program)).toBe(true);
    expect(programOf([]).equals(Program.of([], Block.of([])))).toBe(true);
  });

  test('keeps them when it is given another path', () => {
    const program = FlanAst.withPath(programOf([ModuleExport.of('a')]), 'p');

    expect(program.moduleExports.length).toBe(1);
  });

  test('throws for one name twice', () => {
    expect(() => programOf([ModuleExport.of('a'), ModuleExport.of('a')]))
      .toThrow(FlanArgError);
  });

  test('is an error of `checkNoProject()`, but for a module', () => {
    const program = programOf([ModuleExport.of('a')]);

    expect(() => FlanAst.checkNoProject(program, 'module')).not.toThrow();
    expect(() => FlanAst.checkNoProject(program, 'vat')).toThrow(FlanAstError);
    expect(() => FlanAst.checkNoProject(program, 'vat')).toThrow(
      'At `moduleExports`: Cannot export a module in a program which a vat is made of: ');
  });

  test.each`
    field                                             | message
    ${'[]'}                                           | ${'At `moduleExports`: Expected a non-empty `array` of `ModuleExport`s (or no such field); got an empty `array`.'}
    ${'[1]'}                                          | ${'At `moduleExports[0]`: Expected a Flan AST node; got a value of class `Int`.'}
    ${'[#core.flan.ast.ModuleExport@1 {}]'}           | ${'At `moduleExports[0]`: Missing field `name` of a `ModuleExport`.'}
    ${'[#core.flan.ast.ModuleExport@1 { name: @"a b" }]'} | ${'At `moduleExports[0].name`: Expected a module\'s name, an identifier; got `@"a b"`.'}
  `('is an error as data, with $field', ({ field, message }) => {
    const value = Fval1Parser.parseOne(
      `#core.flan.ast.Program@1 { ${BODY}, moduleExports: ${field} }`);

    expect(() => FlanAst.programFromValue(value)).toThrow(message);
  });
});
