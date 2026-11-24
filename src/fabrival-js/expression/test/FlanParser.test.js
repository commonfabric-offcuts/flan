import { FabrivalSyntaxError } from '@this/error';
import {
  Expression, FlanParser, FreeVariables, Program
} from '@this/expression';
import { chunkySource } from 'fabrival-tester/unit/chunkySource.js';

import { Declaration } from '#p/Declaration';

describe('FlanParser', () => {
  test('is frozen, with only static members', () => {
    expect(Object.isFrozen(FlanParser)).toBe(true);
    expect(Object.getOwnPropertyNames(FlanParser.prototype))
      .toStrictEqual(['constructor']);
  });

  describe('parseExpression()', () => {
    test('parses one expression', () => {
      const expression = FlanParser.parseExpression('x.length');

      expect(expression).toBeInstanceOf(Expression);
      expect(expression.accessCount).toBe(1);
      expect(FreeVariables.of(expression)).toStrictEqual(['x']);
    });

    test('reads a line break as whitespace', () => {
      const expression = FlanParser.parseExpression('x\n.length');

      expect(expression.accessCount).toBe(1);
    });

    test('rejects a `const` declaration', () => {
      expect(() => FlanParser.parseExpression('const a = 1'))
        .toThrow(FabrivalSyntaxError);
      expect(() => FlanParser.parseExpression('const a = 1'))
        .toThrow('1:1: Cannot use `const` except to begin a statement.');
    });

    test('rejects a statement list', () => {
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

      expect(chunky.accessCount).toBe(whole.accessCount);
      expect(FreeVariables.of(chunky)).toStrictEqual(FreeVariables.of(whole));
    });
  });

  describe('parseProgram()', () => {
    test('parses a statement list, declarations included', () => {
      const program = FlanParser.parseProgram('const a = 1; a\nx');

      expect(program).toBeInstanceOf(Program);
      expect(program.statements).toHaveLength(3);
      expect(program.statements[0]).toBeInstanceOf(Declaration);
      expect(program.statements[1]).toBeInstanceOf(Expression);
      expect(program.statements[2]).toBeInstanceOf(Expression);
      expect(FreeVariables.of(program)).toStrictEqual(['x']);
    });

    test('parses a single expression as a list of one', () => {
      const program = FlanParser.parseProgram('x.length');

      expect(program.statements).toHaveLength(1);
      expect(program.statements[0]).toBeInstanceOf(Expression);
    });

    test('locates an error in the given path', () => {
      expect(() => FlanParser.parseProgram('1;;', 'some/file'))
        .toThrow(/^some\/file:1:3: /);
      expect(() => FlanParser.parseProgram('1;;'))
        .toThrow(/^1:3: /);
    });

    test('parses the same in small chunks as in one', () => {
      const text   = 'const a = [1, 2]\na.length; x';
      const whole  = FlanParser.parseProgram(text);
      const chunky = FlanParser.parseProgram(chunkySource(text));

      expect(chunky.statements).toHaveLength(whole.statements.length);
      expect(FreeVariables.of(chunky)).toStrictEqual(FreeVariables.of(whole));
    });
  });
});
