import { FlanAstError } from '@this/error';
import { Block, Function as FunctionNode } from '@this/flan-ast';
import { FlanParser, VatMains } from '@this/flan-parse';

describe('VatMains.programOf()', () => {
  test('a program without `main` becomes one giving a function of its body', () => {
    const program = FlanParser.parseProgram('=> 1');
    const result  = VatMains.programOf(program);
    const body    = /** @type {Block} */ (result.body);

    expect(body).toBeInstanceOf(Block);
    expect(body.result).toBeInstanceOf(FunctionNode);
    expect(/** @type {*} */ (body.result).params).toStrictEqual([]);
    expect(/** @type {*} */ (body.result).expr).toBe(program.body);
  });

  test('a program with `main` becomes one giving a function with rest parameters', () => {
    const result = VatMains.programOf(
      FlanParser.parseProgram('const x = 1\nfn main(y) => x + y'));
    const holder = /** @type {*} */ (result.body).result;

    expect(holder).toBeInstanceOf(Block);
    expect(holder.vars.map((v) => v.name))
      .toStrictEqual(['vat started', 'vat main']);
    expect(holder.result).toBeInstanceOf(FunctionNode);
    expect(holder.result.params.map((p) => p.kind))
      .toStrictEqual(['rest', 'keywordRest']);
  });

  test('the names it adds avoid the program\'s', () => {
    const result = VatMains.programOf(FlanParser.parseProgram(
      'const #ident("vat main") = 1\nfn main() => #ident("vat main")'));
    const block  = /** @type {*} */ (result.body).result;

    expect(block.vars.map((v) => v.name))
      .toStrictEqual(['vat started', 'vat main 2']);
  });

  test('a program with `main` and a result of its own is an error', () => {
    expect(() => VatMains.programOf(
      FlanParser.parseProgram('fn main() => 1\n=> 2')))
      .toThrow(FlanAstError);
  });
});

describe('FlanParser.parseImports()', () => {
  test('parses import statements alone', () => {
    const imports = FlanParser.parseImports(
      'import { stdout } from cap:\nimport dataFormats from core:dataFormats');

    expect(imports.map((i) => i.source))
      .toStrictEqual(['cap:', 'core:dataFormats']);
  });

  test('refuses anything else', () => {
    expect(() => FlanParser.parseImports('import { stdout } from cap:\n1'))
      .toThrow();
  });
});
