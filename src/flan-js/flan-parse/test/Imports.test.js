import { FlanSyntaxError } from '@this/error';
import {
  Block, Function as FunctionNode, Import, Program, VarRef
} from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';
import { chunkySource } from 'flan-tester/unit/chunkySource.js';

/**
 * Gets the imports of a parsed program, as `flan` runs one.
 *
 * @param {string} text The text, a block without braces.
 * @returns {ReadonlyArray<Import>} The imports.
 */
const importsOf = (text) => FlanParser.parseProgram(text).imports;

describe('imports in a program as `flan` runs one', () => {
  test('parses one, its source and names', () => {
    const [imp] = importsOf('import { a, b: c } from core:base\n=> a');

    expect(imp).toBeInstanceOf(Import);
    expect(imp.source).toBe('core:base');
    expect(imp.bindings).toStrictEqual(
      [{ key: 'a', name: 'a' }, { key: 'b', name: 'c' }]);
    expect(imp.span).toStrictEqual({ start: 0, length: 33 });
  });

  test('parses several, each ended as a statement is', () => {
    const imports =
      importsOf('import { a } from cap:; import { b } from core:\n=> a');

    expect(imports.map((i) => i.source)).toStrictEqual(['cap:', 'core:']);
  });

  test('allows line breaks and a trailing comma inside the braces', () => {
    const [imp] = importsOf('import {\n  a,\n  b: c,\n} from cap:\n=> a');

    expect(imp.bindings.map((b) => b.name)).toStrictEqual(['a', 'c']);
  });

  test('takes a source with no path at the end of a line as whole', () => {
    const program = FlanParser.parseProgram('import { a } from cap:\nb\n=> a');

    expect(program.imports[0].source).toBe('cap:');
    expect(/** @type {Block} */ (program.body).statements.length).toBe(1);
  });

  test('gives a `Program`, its imports around its body, a block', () => {
    const program = FlanParser.parseProgram(
      'import { a } from cap:\nb\nconst c = 1\n=> c');

    expect(program).toBeInstanceOf(Program);
    expect(program.imports.length).toBe(1);
    expect(program.span).toStrictEqual({ start: 0, length: 41 });

    const body = /** @type {Block} */ (program.body);

    expect(body).toBeInstanceOf(Block);
    expect(body.span).toStrictEqual({ start: 23, length: 18 });
    expect(/** @type {Block} */ (body.result).vars.length).toBe(1);
  });

  test('gives a `Program` with no imports for a program with none', () => {
    const program = FlanParser.parseProgram('=> 1');

    expect(program.imports).toStrictEqual([]);
    expect(program.body).toBeInstanceOf(Block);
  });

  test('works from a chunked source', () => {
    const program = FlanParser.parseProgram(
      chunkySource('import { aaa } from core:base\n=> aaa'));

    expect(program.imports[0].source).toBe('core:base');
  });

  test.each`
    text                                         | message
    ${'1; import { a } from cap:'}               | ${'1:4: Cannot use `import` except at the top of a program, before its other statements.'}
    ${'{ import { a } from cap:; => a }'}        | ${'1:3: Cannot use `import` except at the top of a program, before its other statements.'}
    ${'import { a } from cap:\nimport { a } from core:\n=> a'} | ${'2:10: Cannot declare `a` twice.'}
    ${'import { a, a } from cap:\n=> a'}         | ${'1:13: Cannot declare `a` twice.'}
    ${'import { a } from cap:\nconst a = 1\n=> a'} | ${'2:7: Cannot declare `a` twice.'}
    ${'import { a } from cap:\na = 1'}           | ${'2:1: Cannot assign to import `a`.'}
    ${'import { if } from cap:\n=> 1'}           | ${'1:10: Cannot declare `if`: it is a reserved word.'}
    ${'import { a: if } from cap:\n=> 1'}        | ${'1:13: Cannot declare `if`: it is a reserved word.'}
    ${'import { } from cap:\n=> 1'}              | ${'1:10: Unexpected token `}`; expected an identifier.'}
    ${'import { a b } from cap:\n=> 1'}          | ${'1:12: Unexpected token `b`; expected `,` or `}`.'}
    ${'import { a } of cap:\n=> 1'}              | ${'1:14: Unexpected token `of`; expected `from`.'}
    ${'import { a } from "cap:"\n=> 1'}          | ${'1:19: Unexpected token `"cap:"`; expected an import source, `<scheme>:<path>`.'}
    ${'import { a } from cap :x\n=> 1'}          | ${'1:23: Unexpected token `:`; expected `:` right after the scheme.'}
    ${'import { a } from cap: x\n=> 1'}          | ${'1:24: Unexpected token `x`; expected end of statement.'}
    ${'import { a } from cap:x y\n=> 1'}         | ${'1:25: Unexpected token `y`; expected end of statement.'}
  `('rejects $text', ({ text, message }) => {
    expect(() => FlanParser.parseProgram(text)).toThrow(FlanSyntaxError);
    expect(() => FlanParser.parseProgram(text)).toThrow(message);
  });

  test('takes `import` as a name, not followed by `{`', () => {
    const program = FlanParser.parseProgram('const import = 1\n=> import');

    expect(program.imports.length).toBe(0);
    expect(/** @type {Block} */ (program.body).vars[0].name).toBe('import');
  });

  test('gives the root\'s path to the program, which its body inherits', () => {
    const program = FlanParser.parseProgram('import { a } from cap:\n=> a',
      'some/file.flan');

    expect(program.span?.path).toBe('some/file.flan');
    expect(program.body.span?.path).toBeUndefined();
  });
});

describe('imports in a top-level program', () => {
  test('parses them onto the program, around its function', () => {
    const program = FlanParser.parseTopLevelProgram(
      'import { a } from cap:; import { b } from core:\na', null, 'it');
    const func    = /** @type {FunctionNode} */ (program.body);

    expect(program).toBeInstanceOf(Program);
    expect(program.imports.map((i) => i.source))
      .toStrictEqual(['cap:', 'core:']);
    expect(func).toBeInstanceOf(FunctionNode);
    expect(/** @type {Block} */ (func.expr).statements.length).toBe(1);
  });

  test('gives a `Program` with no imports for a program with none', () => {
    const program = FlanParser.parseTopLevelProgram('1', null, 'it');

    expect(program.imports).toStrictEqual([]);
    expect(program.body).toBeInstanceOf(FunctionNode);
  });

  test('rejects an import of the name of the value it runs against', () => {
    expect(() => FlanParser.parseTopLevelProgram(
      'import { stdout: it } from cap:\nit', null, 'it'))
      .toThrow('1:18: Cannot declare `it` twice.');
  });

  test('allows an import of that name when it runs against none', () => {
    const program = FlanParser.parseTopLevelProgram(
      'import { stdout: it } from cap:\nit', null, null);

    expect(program.importedNames).toStrictEqual(['it']);
  });

  test('rejects one after a statement', () => {
    expect(() => FlanParser.parseTopLevelProgram('1; import { a } from cap:'))
      .toThrow('1:4: Cannot use `import` except at the top of a program, '
        + 'before its other statements.');
  });

  test('rejects one inside a function', () => {
    expect(() => FlanParser.parseTopLevelProgram(
      'fn f() { import { a } from cap: }; 1'))
      .toThrow('1:10: Cannot use `import` except at the top of a program, '
        + 'before its other statements.');
  });

  test('rejects a program of imports alone, as an empty one', () => {
    expect(() => FlanParser.parseTopLevelProgram('import { a } from cap:'))
      .toThrow(FlanSyntaxError);
  });
});

describe('imports elsewhere', () => {
  test('gives `--eval`\'s imports-and-expression program that body', () => {
    const program = FlanParser.parseEvalProgram('import { a } from cap:\na');

    expect(program.imports.length).toBe(1);
    expect(program.body).toBeInstanceOf(VarRef);
  });

  test('does not count an import\'s `;` as separating statements', () => {
    const program = FlanParser.parseEvalProgram('import { a } from cap:; a');

    expect(program.body).toBeInstanceOf(VarRef);
  });

  test('gives `--eval`\'s program of statements a block body', () => {
    const program = FlanParser.parseEvalProgram('import { a } from cap:\na; a');

    expect(program.body).toBeInstanceOf(Block);
  });

  test('rejects one in a block without braces alone', () => {
    expect(() => FlanParser.parseBlock('import { a } from cap:\n=> a'))
      .toThrow('1:1: Cannot use `import` except at the top of a program, '
        + 'before its other statements.');
  });

  test('rejects one in a lone expression', () => {
    expect(() => FlanParser.parseExpression('{ import { a } from cap:; a }'))
      .toThrow('1:3: Cannot use `import` except at the top of a program, '
        + 'before its other statements.');
  });
});
