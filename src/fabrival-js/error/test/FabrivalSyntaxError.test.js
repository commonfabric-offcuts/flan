import { Fval1Parser } from '@this/codec-fval1';
import { FabrivalSyntaxError } from '@this/error';

describe('FabrivalSyntaxError', () => {
  test('a location may carry the source path, which prefixes the message', () => {
    const error = FabrivalSyntaxError.expected('a value', { path: 'some/file.txt', line: 2, column: 5 });
    expect(error.message).toBe('some/file.txt:2:5: Expected a value.');
    expect(error.path).toBe('some/file.txt');
    expect(error.line).toBe(2);
    expect(error.column).toBe(5);

    const pathless = FabrivalSyntaxError.expected('a value', { line: 2, column: 5 });
    expect(pathless.message).toBe('2:5: Expected a value.');
    expect(pathless.path).toBeNull();

    expect(() => Fval1Parser.parseOne('[1', 'in.txt')).toThrow('in.txt:1:3: Expected `,` or `]`.');
    expect(() => Fval1Parser.parseOne('[1')).toThrow('1:3: Expected `,` or `]`.');
  });

  test('factories carry the location and prefix the message with it', () => {
    const error = FabrivalSyntaxError.expected('`]`', { line: 3, column: 7 });

    expect(error).toBeInstanceOf(FabrivalSyntaxError);
    expect(error.line).toBe(3);
    expect(error.column).toBe(7);
    expect(error.message).toBe('3:7: Expected `]`.');
  });

  test('`unexpectedToken()` names the token and what was expected', () => {
    const error = FabrivalSyntaxError.unexpectedToken(']', '`:`', { line: 1, column: 8 });

    expect(error.message).toBe('1:8: Unexpected token `]`; expected `:`.');
    expect(() => Fval1Parser.parseOne('#Abc@1(1]')).toThrow('1:9: Unexpected token `]`; expected `)`.');
    expect(() => Fval1Parser.parseOne('[1,]')).toThrow('1:4: Unexpected token `]`; expected a value.');
    expect(() => Fval1Parser.parseOne('{a}')).toThrow('1:3: Unexpected token `}`; expected `:`.');
    expect(() => Fval1Parser.parseOne('{a')).toThrow('1:3: Expected `:`.');
    expect(() => Fval1Parser.parseOne('1 2')).toThrow('1:3: Unexpected token `2`; expected end of input after the value.');
  });

  test('the parser reports where the problem is', () => {
    let caught = null;

    try {
      Fval1Parser.parseOne('[1,\n  2,\n  3');
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(FabrivalSyntaxError);
    expect(caught.line).toBe(3);
    expect(caught.column).toBe(4);
    expect(caught.message).toBe('3:4: Expected `,` or `]`.');
  });

  test('a primitive payload error names the type and the problem', () => {
    expect(() => Fval1Parser.parseOne('##keyPair { algorithm: "a", publicKey: #0x[] }'))
      .toThrow('Bad payload for `keyPair`: missing property `privateKey`.');
    expect(() => Fval1Parser.parseOne('##epochNsec(1.5)'))
      .toThrow('Bad payload for `epochNsec`: expected a value of type `int`; got `float`.');
  });
});
