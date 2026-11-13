import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import {
  BaseFabricValue, FabricArray, FabricInteger, FabricString
} from '@this/data-model';
import {
  FabrivalArgumentError, FabrivalRuntimeError, FabrivalSyntaxError
} from '@this/error';
import { Environment, Expression } from '@this/expression';

import { Construction } from '#p/Construction';
import { Part } from '#p/Part';

/**
 * Makes an environment binding the given names to the values the given FVAL1
 * texts denote.
 *
 * @param {object} bindings Map from name to FVAL1 text.
 * @returns {Environment} The environment.
 */
const envOf = (bindings = {}) => {
  let env = Environment.EMPTY;

  for (const [name, text] of Object.entries(bindings)) {
    env = env.with(name, Fval1Parser.parseOne(text));
  }

  return env;
};

/**
 * Evaluates an expression and writes the result as compact FVAL1.
 *
 * @param {string} text The expression.
 * @param {object} [bindings] Map from name to FVAL1 text.
 * @returns {string} The result.
 */
/**
 * Gets what a function throws.
 *
 * @param {() => *} fn The function.
 * @returns {*} What it throws, or `null` if it returns.
 */
const thrownBy = (fn) => {
  try {
    fn();
  } catch (e) {
    return e;
  }

  return null;
};

const run = (text, bindings = {}) =>
  Fval1Stringifier.stringify(
    Expression.parse(text).evaluate(envOf(bindings)),
    Fval1Stringifier.COMPACT);

describe('parsing', () => {
  test('a literal with no parts is a value, as it always was', () => {
    for (const text of ['[1, [2], { a: 3 }]', '#Abc@1 [1]', '#Abc@1(1)',
      '#Abc@1(@s)', '#Abc@1([1, { a: 2 }])', '#Abc@1(#Def@1(1))',
      '#0b64 [fid1: AQ]', '[void * 2, 1]', '{ a: 1, b: 2 }']) {
      expect(Expression.parse(text).base).toBeInstanceOf(BaseFabricValue);
    }
  });

  test.each`
    text                                 | type
    ${'[(1)]'}                           | ${'array'}
    ${'[[[(1)]]]'}                       | ${'array'}
    ${'{ a: (1) }'}                      | ${'record'}
    ${'{ (k): 1 }'}                      | ${'record'}
    ${'{ a: [(1)] }'}                    | ${'record'}
    ${'#(t)(1)'}                         | ${'instance'}
    ${'#Abc@1((1))'}                     | ${'instance'}
    ${'#Abc@1(x)'}                       | ${'instance'}
    ${'#Abc@1(x.length)'}                | ${'instance'}
    ${'#Abc@1(1 .type)'}                 | ${'instance'}
    ${'#Abc@1([(1)])'}                   | ${'instance'}
    ${'##epochDay(x)'}                   | ${'primitive'}
    ${'##epochDay((1))'}                 | ${'primitive'}
    ${'##unavailable { reason: (r) }'}   | ${'primitive'}
    ${'#Abc@1 { a: (1) }'}               | ${'instance'}
    ${'[void * (2)]'}                    | ${'array'}
    ${'{ a: void }'}                     | ${'record'}
    ${'[{ a: void }]'}                   | ${'array'}
    ${'#Abc@1 { a: void }'}              | ${'instance'}
    ${'#Abc@1({ a: void })'}             | ${'instance'}
  `('a literal with a part or a `void` entry inside is a construction: $text', ({ text, type }) => {
    const base = Expression.parse(text).base;

    expect(base).toBeInstanceOf(Construction);
    expect(/** @type {Construction} */ (base).type).toBe(type);
  });

  test('a nested literal with no parts stays a value inside a construction', () => {
    const base = /** @type {Construction} */ (Expression.parse('[(1), [2]]').base);
    const result =
      /** @type {FabricArray} */ (base.evaluate(Environment.EMPTY));

    expect(result.getOrNull(1)).toBeInstanceOf(FabricArray);
  });

  test.each`
    text                         | message
    ${'[()]'}                    | ${'1:3: Unexpected token `)`; expected a variable or a literal.'}
    ${'[(1; 2)]'}                | ${'1:4: Unexpected token `;`; expected `[`, `.`, or `)`.'}
    ${'[(1]'}                    | ${'1:4: Unexpected token `]`; expected `[`, `.`, or `)`.'}
    ${'[(x) (y)]'}               | ${'1:6: Unexpected token `(`; expected `,` or `]`.'}
    ${'(1)'}                     | ${null}
    ${'[void * ()]'}             | ${'1:10: Unexpected token `)`; expected a variable or a literal.'}
    ${'#0b64 [fid1: (e)]'}       | ${'1:14: Unexpected token `(`; expected base64 digits or `]`.'}
    ${'#0x [fid1: 01 (e)]'}      | ${'1:15: Unexpected token `(`; expected hex digits or `]`.'}
    ${'#0x [(t): 01]'}           | ${'1:6: Unexpected token `(`; expected hex digits, a tag, or `]`.'}
    ${'#0b64[(t):]'}             | ${'1:7: Unexpected token `(`; expected base64 digits, a tag, or `]`.'}
    ${'#T@1()'}                  | ${'1:6: Unexpected token `)`; expected a variable or a literal.'}
    ${'#T@1(1; 2)'}              | ${'1:7: Unexpected token `;`; expected `[`, `.`, or `)`.'}
    ${'#T@1 [x]'}                | ${'1:7: Unexpected word: `x`.'}
    ${'##keyPair(#T@1(x))'}      | ${null}
    ${'##epochDay((1))'}         | ${null}
    ${'##epochDay(x)'}           | ${null}
    ${'##array [(1)]'}           | ${'1:3: Not a primitive type name: `array`.'}
    ${'##(x)(1)'}                | ${'1:3: Unexpected token `(`; expected a primitive type name.'}
    ${'##epochDay()'}            | ${'1:12: Unexpected token `)`; expected a variable or a literal.'}
    ${'##string(("x"))'}         | ${null}
    ${'##regExp { source: ("a"), flags: "", flavor: "es" }'} | ${null}
    ${'#"/x"(("y"))'}            | ${null}
    ${'value.f((1))'}            | ${'1:9: Unexpected token `(`; expected a value.'}
    ${'value[(1)]'}              | ${'1:7: Unexpected token `(`; expected a string or integer key.'}
    ${'{ a: void }'}             | ${null}
    ${'{ (k): void }'}           | ${null}
    ${'{ a: (void) }'}           | ${'1:7: Unexpected word: `void`.'}
    ${'{ a: void * 2 }'}         | ${'1:11: Unexpected token `*`; expected `,` or `}`.'}
    ${'{ a: void.size }'}        | ${'1:10: Unexpected token `.`; expected `,` or `}`.'}
    ${'void'}                    | ${'1:1: Unexpected word: `void`.'}
    ${'{ void }'}                 | ${'1:8: Unexpected token `}`; expected `:`.'}
  `('parses $text, or throws a syntax error for it', ({ text, message }) => {
    if (message === null) {
      expect(() => Expression.parse(text)).not.toThrow();
    } else {
      expect(() => Expression.parse(text)).toThrow(message);
      expect(() => Expression.parse(text)).toThrow(FabrivalSyntaxError);
    }
  });

  test('a part keeps its source text, comments and whitespace included', () => {
    expect(() => run('[( x /* c */ [5] )]', { x: '[1]' }))
      .toThrow('In array element `( x /* c */ [5] )`: In step `/* c */ [5]`: Index 5 out of range (length 1).');
  });
});

describe('evaluation', () => {
  test.each`
    text                                    | expected
    ${'[1, (2)]'}                           | ${'[1,2]'}
    ${'[1, (x), (x.length)]'}               | ${'[1,[7,8],2]'}
    ${'[((x)), ((x[0]))]'}                  | ${'[[7,8],7]'}
    ${'[(x[0]), ([1, (x[1])])]'}            | ${'[7,[1,8]]'}
    ${'[[[(x[1])]]]'}                       | ${'[[[8]]]'}
    ${'{ a: (x), b: 2 }'}                   | ${'{a:[7,8],b:2}'}
    ${'{ (k): 1 }'}                         | ${'{key:1}'}
    ${'{ ((k)): (k) }'}                     | ${'{key:"key"}'}
    ${'{ ("x y"): 1 }'}                     | ${'{"x y":1}'}
    ${'#(t)((x))'}                          | ${'#Abc@1[7,8]'}
    ${'#(t)(x)'}                            | ${'#Abc@1[7,8]'}
    ${'#Abc@1(x.length)'}                   | ${'#Abc@1(2)'}
    ${'#Abc@1(x[1])'}                       | ${'#Abc@1(8)'}
    ${'#Abc@1([(x[0]), 9])'}                | ${'#Abc@1[7,9]'}
    ${'#Abc@1 { a: (x[0]) }'}               | ${'#Abc@1{a:7}'}
    ${'#(@T@1) [(1)]'}                      | ${'#T@1[1]'}
    ${'##epochDay(x[0])'}                   | ${'##epochDay(7)'}
    ${'##epochDay((x[1]))'}                 | ${'##epochDay(8)'}
    ${'##integer(x.length)'}                | ${'2'}
    ${'##string(k)'}                        | ${'"key"'}
    ${'##unavailable { reason: ("pending") }'} | ${'##unavailable{reason:"pending"}'}
    ${'[##epochDay(x[0]), (x[1])]'}         | ${'[##epochDay(7),8]'}
    ${'[void * (2), 1]'}                    | ${'[void*2,1]'}
    ${'[void * (x.length), (x[0])]'}        | ${'[void*2,7]'}
    ${'[void * (1)]'}                       | ${'[void]'}
    ${'[void, void * (1), void * 2]'}       | ${'[void*4]'}
    ${'[(x)].length'}                       | ${'1'}
    ${'[(x)][0][1]'}                        | ${'8'}
  `('$text evaluates to $expected', ({ text, expected }) => {
    expect(run(text, { x: '[7, 8]', k: '"key"', t: '@Abc@1' }))
      .toBe(expected);
  });

  test('a construction is evaluated anew in each environment', () => {
    const expression = Expression.parse('{ n: (value.length) }');

    for (const [text, expected] of [['[1, 2]', '{n:2}'], ['"abc"', '{n:3}']]) {
      const env = envOf({ value: text });

      expect(Fval1Stringifier.stringify(
        expression.evaluate(env), Fval1Stringifier.COMPACT)).toBe(expected);
    }
  });

  test('a tag is not checked against the FVAL1 tag syntax', () => {
    expect(run('#(@"Odd Tag")(1).tag')).toBe('@"Odd Tag"');
    expect(run('#0b64 [a.b: AQ].tag')).toBe('@a.b');
  });

  describe('duplicate record keys', () => {
    test.each`
      text                             | expected
      ${'{ (k): 1, (k): 2 }'}          | ${'{a:2}'}
      ${'{ (("a")): 1, a: 2 }'}        | ${'{a:2}'}
      ${'{ a: 1, (k): 2 }'}            | ${'{a:2}'}
      ${'{ a: (1), a: 2 }'}            | ${'{a:2}'}
      ${'{ a: 1, a: 2, b: [(1)] }'}    | ${'{a:2,b:[1]}'}
    `('in a construction, the later wins: $text', ({ text, expected }) => {
      expect(run(text, { k: '"a"' })).toBe(expected);
    });

    test.each`
      text                             | message
      ${'{ a: 1, a: 2 }'}              | ${'1:9: Duplicate key: `a`.'}
      ${'[{ a: void }, { a: 1, a: 2 }]'} | ${'1:23: Duplicate key: `a`.'}
      ${'[(1), { a: 1, a: 2 }]'}       | ${'1:15: Duplicate key: `a`.'}
    `('in a literal, even inside a construction, a syntax error: $text', ({ text, message }) => {
      expect(() => Expression.parse(text)).toThrow(message);
      expect(() => Expression.parse(text)).toThrow(FabrivalSyntaxError);
    });
  });

  describe('`void` record entries', () => {
    test.each`
      text                                  | expected
      ${'{ a: void }'}                      | ${'{}'}
      ${'{ a: 1, a: void }'}                | ${'{}'}
      ${'{ a: void, a: 1 }'}                | ${'{a:1}'}
      ${'{ a: 1, b: 2, a: void }'}          | ${'{b:2}'}
      ${'{ a: 1, a: void, a: 3 }'}          | ${'{a:3}'}
      ${'{ b: 2, a: void }'}                | ${'{b:2}'}
      ${'{ a: 1, b: 2, (k): void }'}        | ${'{b:2}'}
      ${'{ (k): 1, a: void }'}              | ${'{}'}
      ${'{ a: (x), (k): void, c: 3 }'}      | ${'{c:3}'}
      ${'{ void: 1, true: void }'}          | ${'{void:1}'}
      ${'{ a: 1, a: 2, b: { c: void } }'}   | ${'{a:2,b:{}}'}
      ${'[{ a: void }, { b: 1 }]'}          | ${'[{},{b:1}]'}
      ${'#Abc@1 { a: 1, a: void }'}         | ${'#Abc@1{}'}
      ${'#Abc@1({ a: void, b: (x[0]) })'}   | ${'#Abc@1{b:7}'}
      ${'[({ a: 1, a: void })]'}            | ${'[{}]'}
      ${'{ a: [void], b: void }'}           | ${'{a:[void]}'}
      ${'{ a: void }.size'}                 | ${'0'}
    `('$text evaluates to $expected', ({ text, expected }) => {
      expect(run(text, { x: '[7, 8]', k: '"a"' })).toBe(expected);
    });

    test('the result equals the record written without the entry', () => {
      const env = envOf({ k: '"a"' });

      for (const [text, plain] of [
        ['{ a: 1, b: 2, a: void }', '{ b: 2 }'],
        ['{ a: void }', '{}'],
        ['{ x: 1, (k): void }', '{ x: 1 }']
      ]) {
        expect(Expression.parse(text).evaluate(env)
          .equals(Fval1Parser.parseOne(plain))).toBe(true);
      }
    });

    test('a key is evaluated even when its entry is `void`, in order', () => {
      expect(() => run('{ (q): void, a: (r) }'))
        .toThrow('In record key `(q)`: Unbound variable: `q`.');
      expect(() => run('{ (1): void }'))
        .toThrow('In record key `(1)`: Record key must be a value of type `string`; got `integer`.');
    });
  });

  test('evaluates parts left to right, each once', () => {
    const looked = [];

    /** An environment which notes each name looked up. */
    class TracingEnvironment extends Environment {
      /** @override */
      lookup(name) {
        looked.push(name);
        return super.lookup(name);
      }
    }

    /** @type {Map<string, BaseFabricValue>} */
    const bindings = new Map();

    bindings.set('k', new FabricString('a'));
    bindings.set('x', new FabricInteger(1n));
    bindings.set('y', new FabricInteger(2n));
    bindings.set('z', new FabricInteger(3n));

    const env = new TracingEnvironment(bindings);

    Expression.parse('{ (k): (y), b: [(x), void * (z)], c: #(@T)((x)) }')
      .evaluate(env);

    expect(looked).toStrictEqual(['k', 'y', 'x', 'z', 'x']);
  });
});

describe('runtime errors', () => {
  test.each`
    text                               | message
    ${'{ (1): 1 }'}                    | ${'In record key `(1)`: Record key must be a value of type `string`; got `integer`.'}
    ${'{ (k): 1 }'}                    | ${'In record key `(k)`: Record key must be a value of type `string`; got `integer`.'}
    ${'#(1)(1)'}                       | ${'In instance tag `(1)`: Instance tag must be a value of type `symbol`; got `integer`.'}
    ${'#("Abc@1")(1)'}                 | ${'In instance tag `("Abc@1")`: Instance tag must be a value of type `symbol`; got `string`.'}
    ${'[void * ("2")]'}                | ${'In hole count `("2")`: Hole count must be a value of type `integer`; got `string`.'}
    ${'[void * (2.0)]'}                | ${'In hole count `(2.0)`: Hole count must be a value of type `integer`; got `float`.'}
    ${'[void * (0)]'}                  | ${'In hole count `(0)`: Hole count must be a positive integer.'}
    ${'[void * (-1)]'}                 | ${'In hole count `(-1)`: Hole count must be a positive integer.'}
    ${'[void * (4294967296)]'}         | ${'Array too long: more than 4294967295 elements.'}
    ${'[(k), void * (4294967295)]'}    | ${'Array too long: more than 4294967295 elements.'}
    ${'[(k[5])]'}                      | ${'In array element `(k[5])`: In step `[5]`: Cannot index a value of type `integer`.'}
    ${'{ a: (k.length) }'}             | ${'In record value `(k.length)`: In step `.length`: Cannot get `.length` of a value of type `integer`.'}
    ${'#T@1(k.x)'}                     | ${'In instance payload `(k.x)`: In step `.x`: Cannot get `.x` of a value of type `integer`.'}
    ${'##epochDay(k.x)'}               | ${'In primitive form payload `(k.x)`: In step `.x`: Cannot get `.x` of a value of type `integer`.'}
    ${'##epochDay(k.type)'}            | ${'Bad payload for `epochDay`: expected a value of type `integer`; got `symbol`.'}
    ${'##epochDay [(k)]'}              | ${'Bad payload for `epochDay`: expected a value of type `integer`; got `array`.'}
    ${'##unavailable { reason: (k) }'} | ${'Bad payload for `unavailable`: `reason` must be a value of type `string`; got `integer`.'}
    ${'##keyPair { algorithm: (""), publicKey: #0x[], privateKey: #0x[] }'} | ${'Bad payload for `keyPair`: `algorithm` must be non-empty.'}
    ${'[[[(k[0])]]]'}                  | ${'In array element `(k[0])`: In step `[0]`: Cannot index a value of type `integer`.'}
    ${'[([(k[0])][0])]'}               | ${'In array element `([(k[0])][0])`: In array element `(k[0])`: In step `[0]`: Cannot index a value of type `integer`.'}
    ${'[(k[0]), (q)]'}                 | ${'In array element `(k[0])`: In step `[0]`: Cannot index a value of type `integer`.'}
    ${'[(q), (k[0])]'}                 | ${'In array element `(q)`: Unbound variable: `q`.'}
    ${'[(1)].length.x'}                | ${'In step `.x`: Cannot get `.x` of a value of type `integer`.'}
  `('$text fails with: $message', ({ text, message }) => {
    const caught = thrownBy(() => run(text, { k: '1' }));

    expect(caught).toBeInstanceOf(FabrivalRuntimeError);
    expect(caught.message).toBe(message);
  });

  test('a wrapped error keeps its cause', () => {
    const caught = thrownBy(() => run('[((1).x)]'));

    expect(caught.cause).toBeInstanceOf(FabrivalRuntimeError);
    expect(caught.cause.message)
      .toBe('In step `.x`: Cannot get `.x` of a value of type `integer`.');
  });
});

describe('free variables', () => {
  test.each`
    text                                         | names
    ${'[1, 2]'}                                  | ${[]}
    ${'[(1), (2)]'}                              | ${[]}
    ${'[(x), (y), (x)]'}                         | ${['x', 'y']}
    ${'{ (k): (v), b: [(w)] }'}                  | ${['k', 'v', 'w']}
    ${'{ (k): void, a: void, b: (v) }'}          | ${['k', 'v']}
    ${'#(t)((p))'}                               | ${['t', 'p']}
    ${'#(t)(p.length)'}                          | ${['t', 'p']}
    ${'[void * (n)]'}                            | ${['n']}
    ${'[[(a)], ((b))]'}                          | ${['a', 'b']}
    ${'[(a)].f([(b)], { x: (a), y: (c) })'}      | ${['a', 'b', 'c']}
    ${'x."[]"([(y)])'}                           | ${['x', 'y']}
  `('$text has $names', ({ text, names }) => {
    expect(Expression.parse(text).freeVariables).toStrictEqual(names);
  });
});

describe('method arguments', () => {
  test('may be constructions, evaluated before the call', () => {
    expect(() => run('[1]."[]"([(q)])'))
      .toThrow('In step `."[]"([(q)])`: In array element `(q)`: Unbound variable: `q`.');
    expect(() => run('[1]."[]"([(k)])', { k: '1' }))
      .toThrow('In step `."[]"([(k)])`: Index must be an integer; got a value of type `array`.');
  });
});

describe('Part', () => {
  test('checks its arguments', () => {
    const expression = Expression.parse('1');

    expect(() => new Part('bogus', '(1)', expression))
      .toThrow(FabrivalArgumentError);
    expect(() => new Part('element', 1, expression))
      .toThrow(FabrivalArgumentError);
    expect(() => new Part('element', '(1)', new FabricInteger(1n)))
      .toThrow(FabrivalArgumentError);

    const part = new Part('element', '(1)', expression);

    expect(part.position).toBe('element');
    expect(part.text).toBe('(1)');
    expect(part.expression).toBe(expression);
  });
});

describe('Construction', () => {
  test('checks its arguments', () => {
    expect(() => new Construction('bogus', []))
      .toThrow(FabrivalArgumentError);
    expect(() => new Construction('array', 'x'))
      .toThrow(FabrivalArgumentError);
  });

  test('is not a value, and is frozen', () => {
    const construction = new Construction('array', []);

    expect(construction).not.toBeInstanceOf(BaseFabricValue);
    expect(Object.isFrozen(construction)).toBe(true);
    expect(construction.evaluate(Environment.EMPTY)
      .equals(new FabricArray([]))).toBe(true);
  });
});
