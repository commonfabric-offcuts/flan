import { FabrivalSyntaxError } from '@this/error';
import {
  Apply, Call, FreeVariables, Function as FunctionNode, VarDef
} from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';
import { chunkySource } from 'fabrival-tester/unit/chunkySource.js';

describe('FlanParser', () => {
  test('is frozen, with only static members', () => {
    expect(Object.isFrozen(FlanParser)).toBe(true);
    expect(Object.getOwnPropertyNames(FlanParser.prototype))
      .toStrictEqual(['constructor']);
  });

  describe('parseExpression()', () => {
    test('parses one expression', () => {
      const expression = FlanParser.parseExpression('x.length');

      expect(expression).toBeInstanceOf(Call);
      expect(/** @type {Call} */ (expression).name).toBe('get length');
      expect(FreeVariables.of(expression)).toStrictEqual(['x']);
    });

    test('reads a line break as whitespace', () => {
      const expression = FlanParser.parseExpression('x\n.length');

      expect(/** @type {Call} */ (expression).name).toBe('get length');
    });

    test('rejects a `const` declaration', () => {
      expect(() => FlanParser.parseExpression('const a = 1'))
        .toThrow(FabrivalSyntaxError);
      expect(() => FlanParser.parseExpression('const a = 1'))
        .toThrow('1:1: Cannot use `const` except to begin a statement.');
    });

    test('rejects a list of statements', () => {
      expect(() => FlanParser.parseExpression('1; 2'))
        .toThrow(FabrivalSyntaxError);
    });

    test('locates an error in the given path', () => {
      expect(() => FlanParser.parseExpression('[1,', 'some/file'))
        .toThrow(/^some\/file:1:4: /);
      expect(() => FlanParser.parseExpression('[1,'))
        .toThrow(/^1:4: /);
    });

    test('parses the same in small chunks as in one', () => {
      const text   = 'x[1].foo(2, "three")';
      const whole  = FlanParser.parseExpression(text);
      const chunky = FlanParser.parseExpression(chunkySource(text));

      expect(chunky.equals(whole)).toBe(true);
      expect(FreeVariables.of(chunky)).toStrictEqual(FreeVariables.of(whole));
    });
  });

  describe('parseTopLevelProgram()', () => {
    test('parses a program, declarations included, to a function', () => {
      const program = FlanParser.parseTopLevelProgram('const a = 1; a\nx');
      const body    = /** @type {*} */ (program.expr);

      expect(program).toBeInstanceOf(FunctionNode);
      expect(program.params.map((p) => p.name))
        .toStrictEqual([FunctionNode.EMIT_NAME]);
      expect(body.vars).toHaveLength(1);
      expect(body.vars[0]).toBeInstanceOf(VarDef);
      expect(body.statements).toHaveLength(2);
      expect(body.statements[0]).toBeInstanceOf(Apply);
      expect(FreeVariables.of(program)).toStrictEqual(['x']);
    });

    test('binds the item, if it is given a name for it', () => {
      const program = FlanParser.parseTopLevelProgram('it.length', null, 'it');

      expect(program.params.map((p) => p.name))
        .toStrictEqual([FunctionNode.EMIT_NAME, 'it']);
      expect(FreeVariables.of(program)).toStrictEqual([]);
      expect(FreeVariables.of(FlanParser.parseTopLevelProgram('it.length')))
        .toStrictEqual(['it']);
    });

    test('locates an error in the given path', () => {
      expect(() => FlanParser.parseTopLevelProgram('1;;', 'some/file'))
        .toThrow(/^some\/file:1:3: /);
      expect(() => FlanParser.parseTopLevelProgram('1;;'))
        .toThrow(/^1:3: /);
    });

    test('parses the same in small chunks as in one', () => {
      const text   = 'const a = [1, 2]\na.length; x';
      const whole  = FlanParser.parseTopLevelProgram(text);
      const chunky = FlanParser.parseTopLevelProgram(chunkySource(text));

      expect(chunky.equals(whole)).toBe(true);
      expect(FreeVariables.of(chunky)).toStrictEqual(FreeVariables.of(whole));
    });
  });
});
