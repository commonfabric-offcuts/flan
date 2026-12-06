import { FlanSyntaxError } from '@this/error';
import { Block, Function as FunctionNode, Import } from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';
import { chunkySource } from 'flan-tester/unit/chunkySource.js';

/**
 * Gets the imports of a parsed block's top.
 *
 * @param {string} text The text, a block without braces.
 * @returns {ReadonlyArray<Import>} The imports.
 */
const importsOf = (text) =>
  /** @type {Block} */ (FlanParser.parseBlock(text)).imports;

describe('imports in a block without braces', () => {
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
    const block = /** @type {Block} */ (
      FlanParser.parseBlock('import { a } from cap:\nb\n=> a'));

    expect(block.imports[0].source).toBe('cap:');
    expect(block.statements.length).toBe(1);
  });

  test('puts the imports on the outermost block, not a nested one', () => {
    const block = /** @type {Block} */ (FlanParser.parseBlock(
      'import { a } from cap:\nb\nconst c = 1\n=> c'));

    expect(block.imports.length).toBe(1);

    const inner = /** @type {Block} */ (block.result);

    expect(inner.vars.length).toBe(1);
    expect(inner.imports.length).toBe(0);
  });

  test('works from a chunked source', () => {
    const block = /** @type {Block} */ (FlanParser.parseBlock(
      chunkySource('import { aaa } from core:base\n=> aaa')));

    expect(block.imports[0].source).toBe('core:base');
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
    expect(() => FlanParser.parseBlock(text)).toThrow(FlanSyntaxError);
    expect(() => FlanParser.parseBlock(text)).toThrow(message);
  });

  test('takes `import` as a name, not followed by `{`', () => {
    const block = /** @type {Block} */ (
      FlanParser.parseBlock('const import = 1\n=> import'));

    expect(block.imports.length).toBe(0);
    expect(block.vars[0].name).toBe('import');
  });
});

describe('imports in a top-level program', () => {
  test('parses them onto the program\'s block', () => {
    const program = /** @type {FunctionNode} */ (FlanParser
      .parseTopLevelProgram('import { a } from cap:; import { b } from core:\na',
        null, 'it'));
    const block   = /** @type {Block} */ (program.expr);

    expect(block.imports.map((i) => i.source)).toStrictEqual(['cap:', 'core:']);
    expect(block.statements.length).toBe(1);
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
  test('makes a program of an import and an expression a block', () => {
    const root = FlanParser.parseExpressionOrBlock('import { a } from cap:\na');

    expect(root).toBeInstanceOf(Block);
    expect(/** @type {Block} */ (root).imports.length).toBe(1);
  });

  test('rejects one in a lone expression', () => {
    expect(() => FlanParser.parseExpression('{ import { a } from cap:; a }'))
      .toThrow('1:3: Cannot use `import` except at the top of a program, '
        + 'before its other statements.');
  });
});
