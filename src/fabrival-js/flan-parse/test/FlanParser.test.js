import { FabrivalSyntaxError } from '@this/error';
import {
  Call, FreeVariables, StatementSequence, VarDef, VarRef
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

    test('rejects a statement sequence', () => {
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

  describe('parseStatementSequence()', () => {
    test('parses a statement sequence, declarations included', () => {
      const program = FlanParser.parseStatementSequence('const a = 1; a\nx');

      expect(program).toBeInstanceOf(StatementSequence);
      expect(program.statements).toHaveLength(3);
      expect(program.statements[0]).toBeInstanceOf(VarDef);
      expect(program.statements[1]).toBeInstanceOf(VarRef);
      expect(program.statements[2]).toBeInstanceOf(VarRef);
      expect(FreeVariables.of(program)).toStrictEqual(['x']);
    });

    test('parses a single expression as a list of one', () => {
      const program = FlanParser.parseStatementSequence('x.length');

      expect(program.statements).toHaveLength(1);
      expect(program.statements[0]).toBeInstanceOf(Call);
    });

    test('locates an error in the given path', () => {
      expect(() => FlanParser.parseStatementSequence('1;;', 'some/file'))
        .toThrow(/^some\/file:1:3: /);
      expect(() => FlanParser.parseStatementSequence('1;;'))
        .toThrow(/^1:3: /);
    });

    test('parses the same in small chunks as in one', () => {
      const text   = 'const a = [1, 2]\na.length; x';
      const whole  = FlanParser.parseStatementSequence(text);
      const chunky = FlanParser.parseStatementSequence(chunkySource(text));

      expect(chunky.statements).toHaveLength(whole.statements.length);
      expect(FreeVariables.of(chunky)).toStrictEqual(FreeVariables.of(whole));
    });
  });
});
