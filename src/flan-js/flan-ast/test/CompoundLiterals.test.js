import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import {
  BaseFabricValue, FabricArray, FabricInt, FabricRecord, FabricString
} from '@this/data-model';
import {
  FlanArgError, FlanRuntimeError, FlanSyntaxError
} from '@this/error';
import { FreeVariables } from '@this/flan-ast';
import { Environment, FlanRuntime, ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { withSpanText } from 'flan-tester/unit/spanText.js';

import { Call } from '#x/Call';
import { Intrinsics } from '#x/Intrinsics';
import { Literal } from '#x/Literal';

/**
 * Parses the text of an expression, from a source named `test`, and prepares
 * it for evaluation; a runtime error from it says, in its message, what text
 * its span covers (see `withSpanText()`).
 *
 * @param {string} text The text.
 * @returns {ReturnType<typeof FlanRuntime.prepareExpression>} The prepared
 *   expression, as `withSpanText()` wraps it.
 */
const prepare = (text) => withSpanText(text,
  FlanRuntime.prepareExpression(FlanParser.parseExpression(text, 'test')));

/**
 * Evaluates a computed value, as an expression.
 *
 * @param {*} computedValue The literal's node.
 * @param {Environment} env The environment.
 * @returns {BaseFabricValue} The value.
 */
const evaluateComputedValue = (computedValue, env) =>
  FlanRuntime.prepareExpression(computedValue).evaluate(env);

/**
 * Makes an environment binding the given names to the values the given FVAL1
 * texts denote, over a vat's standard global environment.
 *
 * @param {object} bindings Map from name to FVAL1 text.
 * @returns {Environment} The environment.
 */
const envOf = (bindings = {}) => {
  let env = new Vat(ImportSources.CORE).globalEnvironment;

  for (const [name, text] of Object.entries(bindings)) {
    env = env.with(name, Fval1Parser.parseOne(text));
  }

  return env;
};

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

/**
 * Evaluates an expression and writes the result as compact FVAL1.
 *
 * @param {string} text The expression.
 * @param {object} [bindings] Map from name to FVAL1 text.
 * @returns {string} The result.
 */
const run = (text, bindings = {}) =>
  Fval1Stringifier.stringify(
    prepare(text).evaluate(envOf(bindings)),
    Fval1Stringifier.COMPACT);

describe('parsing', () => {
  test('a literal with no parts is a value, as it always was', () => {
    for (const text of ['[1, [2], { a: 3 }]', '#Abc@1 [1]', '#Abc@1(1)',
      '#Abc@1(@s)', '#Abc@1([1, { a: 2 }])', '#Abc@1(#Def@1(1))',
      '#base64 [fid1: AQ]', '[hole * 2, 1]', '{ a: 1, b: 2 }',
      // Parentheses are syntax only, so a payload which is a literal in
      // parentheses is that literal.
      '#Abc@1((1))']) {
      const primary = FlanParser.parseExpression(text);

      expect(primary.kind).toBe('literal');
      expect(/** @type {Literal} */ (primary).value)
        .toBeInstanceOf(BaseFabricValue);
    }
  });

  test.each`
    text               | kind         | name
    ${'{ a: (1) }'}    | ${'literal'} | ${null}
    ${'{ (k): 1 }'}    | ${'call'}    | ${'record'}
    ${'{ a: [(1)] }'}  | ${'literal'} | ${null}
    ${'{ a: delete }'} | ${'call'}    | ${'without'}
  `('a record literal with an expression or a `delete` entry inside is the calls it desugars to, and one whose expressions are all literals a literal: $text', ({ text, kind, name }) => {
    const primary = FlanParser.parseExpression(text);

    expect(primary.kind).toBe(kind);

    if (name !== null) {
      expect(/** @type {Call} */ (primary).name).toBe(name);
    }
  });

  test.each`
    text                  | kind         | name
    ${'[(1)]'}            | ${'literal'} | ${null}
    ${'[[[(1)]]]'}        | ${'literal'} | ${null}
    ${'[hole * (2)]'}     | ${'call'}    | ${'emptyArray'}
    ${'[{ a: delete }]'}  | ${'call'}    | ${'array'}
    ${'[(x)]'}            | ${'call'}    | ${'array'}
    ${'[1, (x)]'}         | ${'call'}    | ${'append'}
    ${'[1, ...x]'}        | ${'call'}    | ${'concat'}
    ${'[...x, (x)]'}      | ${'call'}    | ${'append'}
    ${'[...x]'}           | ${'call'}    | ${'concat'}
  `('an array literal with a part inside is the calls it desugars to: $text', ({ text, kind, name }) => {
    const primary = FlanParser.parseExpression(text);

    expect(primary.kind).toBe(kind);

    if (name !== null) {
      expect(/** @type {Call} */ (primary).name).toBe(name);
    }
  });

  test.each`
    text
    ${'#(t)(1)'}
    ${'#Abc@1(x)'}
    ${'#Abc@1(x.length)'}
    ${'#Abc@1(1 .type)'}
    ${'#Abc@1([(1)])'}
    ${'#EpochDay@1(x)'}
    ${'#Unavailable@1 { reason: (r) }'}
    ${'#Abc@1 { a: (1) }'}
    ${'#Abc@1 { a: delete }'}
    ${'#Abc@1({ a: delete })'}
  `('a pickle with an expression or `delete` entry inside is a call of the intrinsic `pickle`: $text', ({ text }) => {
    const primary = /** @type {Call} */ (FlanParser.parseExpression(text));

    expect(primary).toBeInstanceOf(Call);
    expect(primary.target).toBeInstanceOf(Intrinsics);
    expect(primary.target).toBe(Intrinsics.of());
    expect(primary.name).toBe('pickle');
    expect(/** @type {*} */ (primary.args).length).toBe(2);
  });

  test('a nested literal with no parts stays a value inside a computed value', () => {
    const primary = /** @type {*} */ (FlanParser.parseExpression('[(1), [2]]'));
    const result =
      /** @type {FabricArray} */
      (evaluateComputedValue(primary, Environment.EMPTY));

    expect(result.getElseNull(1)).toBeInstanceOf(FabricArray);
  });

  test.each`
    text                         | message
    ${'[()]'}                    | ${'1:3: Unexpected token `)`; expected an expression.'}
    ${'[(1; 2)]'}                | ${'1:4: Unexpected token `;`; expected `)`.'}
    ${'[(1]'}                    | ${'1:4: Unexpected token `]`; expected `)`.'}
    ${'[(x) y]'}                 | ${'1:6: Unexpected token `y`; expected `,` or `]`.'}
    ${'(1)'}                     | ${null}
    ${'[hole * ()]'}             | ${'1:10: Unexpected token `)`; expected an expression.'}
    ${'#base64 [fid1: (e)]'}     | ${'1:16: Unexpected token `(`; expected base64 digits or `]`.'}
    ${'#0x [fid1: 01 (e)]'}      | ${'1:15: Unexpected token `(`; expected hex digits or `]`.'}
    ${'#0x [(t): 01]'}           | ${'1:6: Unexpected token `(`; expected hex digits, a tag, or `]`.'}
    ${'#base64[(t):]'}           | ${'1:9: Unexpected token `(`; expected base64 digits, a tag, or `]`.'}
    ${'#T@1()'}                  | ${'1:6: Unexpected token `)`; expected an expression.'}
    ${'#T@1(1; 2)'}              | ${'1:7: Unexpected token `;`; expected `)`.'}
    ${'#T@1 [x]'}                | ${null}
    ${'#KeyPair@1(#T@1(x))'}     | ${null}
    ${'#EpochDay@1((1))'}        | ${null}
    ${'#Unavailable@1 { reason: ("pending") }'} | ${null}
    ${'#"/x"(("y"))'}            | ${null}
    ${'value.f((1))'}            | ${null}
    ${'value[(1)]'}              | ${null}
    ${'{ a: delete }'}           | ${null}
    ${'{ (k): delete }'}         | ${null}
    ${'{ a: (void) }'}           | ${null}
    ${'{ a: delete * 2 }'}       | ${'1:13: Unexpected token `*`; expected `,` or `}`.'}
    ${'{ a: delete.size }'}      | ${'1:12: Unexpected token `.`; expected `,` or `}`.'}
    ${'{ a: void * 2 }'}         | ${null}
    ${'{ a: void.size }'}        | ${null}
    ${'{ a: void ?? 1 }'}        | ${null}
    ${'delete'}                  | ${'1:1: Unexpected word: `delete`.'}
    ${'[delete]'}                | ${'1:2: Unexpected word: `delete`.'}
    ${'void'}                    | ${null}
    ${'{ void }'}                | ${null}
  `('parses $text, or throws a syntax error for it', ({ text, message }) => {
    if (message === null) {
      expect(() => FlanParser.parseExpression(text)).not.toThrow();
    } else {
      expect(() => FlanParser.parseExpression(text)).toThrow(message);
      expect(() => FlanParser.parseExpression(text))
        .toThrow(FlanSyntaxError);
    }
  });

  test('an error in an expression is at the expression, its inner comments included', () => {
    expect(() => run('[( x /* c */ [@x] )]', { x: '[1]' }))
      .toThrow('`x /* c */ [@x]`: Index must be an `int`; got a value of type `symbol`.');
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
    ${'{ (@key): 1 }'}                      | ${'{key:1}'}
    ${'{ (@"x y"): 1 }'}                    | ${'{"x y":1}'}
    ${'{ (t): 1 }'}                         | ${'{Abc@1:1}'}
    ${'#(t)((x))'}                          | ${'#Abc@1[7,8]'}
    ${'#(t)(x)'}                            | ${'#Abc@1[7,8]'}
    ${'#Abc@1(x.length)'}                   | ${'#Abc@1(2)'}
    ${'#Abc@1(x[1])'}                       | ${'#Abc@1(8)'}
    ${'#Abc@1([(x[0]), 9])'}                | ${'#Abc@1[7,9]'}
    ${'#Abc@1 { a: (x[0]) }'}               | ${'#Abc@1{a:7}'}
    ${'#(@T@1) [(1)]'}                      | ${'#T@1[1]'}
    ${'#EpochDay@1(x[0])'}                  | ${'#EpochDay@1(7)'}
    ${'#EpochDay@1((x[1]))'}                | ${'#EpochDay@1(8)'}
    ${'#Unavailable@1 { reason: ("pending") }'} | ${'#Unavailable@1{reason:"pending"}'}
    ${'[#EpochDay@1(x[0]), (x[1])]'}        | ${'[#EpochDay@1(7),8]'}
    ${'[hole * (2), 1]'}                    | ${'[hole*2,1]'}
    ${'[hole * (x.length), (x[0])]'}        | ${'[hole*2,7]'}
    ${'[hole * (1)]'}                       | ${'[hole]'}
    ${'[hole, hole * (1), hole * 2]'}       | ${'[hole*4]'}
    ${'[(x)].length'}                       | ${'1'}
    ${'[(x)][0][1]'}                        | ${'8'}
  `('$text evaluates to $expected', ({ text, expected }) => {
    expect(run(text, { x: '[7, 8]', k: '"key"', t: '@Abc@1' }))
      .toBe(expected);
  });

  test('a computed value is evaluated anew in each environment', () => {
    const expression = FlanParser.parseExpression('{ n: (value.length) }');

    for (const [text, expected] of [['[1, 2]', '{n:2}'], ['"abc"', '{n:3}']]) {
      const env = envOf({ value: text });

      expect(Fval1Stringifier.stringify(
        FlanRuntime.prepareExpression(expression).evaluate(env),
        Fval1Stringifier.COMPACT)).toBe(expected);
    }
  });

  test('a tag is not checked against the FVAL1 tag syntax', () => {
    expect(run('#(@"Odd Tag")(1).tag')).toBe('@"Odd Tag"');
    expect(run('#base64 [a.b: AQ].tag')).toBe('@a.b');
  });

  describe('duplicate record keys', () => {
    test.each`
      text                             | expected
      ${'{ (k): 1, (k): 2 }'}          | ${'{a:2}'}
      ${'{ (("a")): 1, a: 2 }'}        | ${'{a:2}'}
      ${'{ a: 1, (k): 2 }'}            | ${'{a:2}'}
      ${'{ a: (1), a: 2 }'}            | ${'{a:2}'}
      ${'{ a: 1, a: 2, b: [(1)] }'}    | ${'{a:2,b:[1]}'}
    `('in a computed value, the later wins: $text', ({ text, expected }) => {
      expect(run(text, { k: '"a"' })).toBe(expected);
    });

    test.each`
      text                                 | message
      ${'{ a: 1, a: 2 }'}                  | ${'1:9: Duplicate key: `a`.'}
      ${'[{ a: delete }, { a: 1, a: 2 }]'} | ${'1:25: Duplicate key: `a`.'}
      ${'[(1), { a: 1, a: 2 }]'}           | ${'1:15: Duplicate key: `a`.'}
    `('in a literal, even inside a computed value, a syntax error: $text', ({ text, message }) => {
      expect(() => FlanParser.parseExpression(text)).toThrow(message);
      expect(() => FlanParser.parseExpression(text))
        .toThrow(FlanSyntaxError);
    });
  });

  describe('`delete` record entries', () => {
    test.each`
      text                                  | expected
      ${'{ a: delete }'}                    | ${'{}'}
      ${'{ a: 1, a: delete }'}              | ${'{}'}
      ${'{ a: delete, a: 1 }'}              | ${'{a:1}'}
      ${'{ a: 1, b: 2, a: delete }'}        | ${'{b:2}'}
      ${'{ a: 1, a: delete, a: 3 }'}        | ${'{a:3}'}
      ${'{ b: 2, a: delete }'}              | ${'{b:2}'}
      ${'{ a: 1, b: 2, (k): delete }'}      | ${'{b:2}'}
      ${'{ (k): 1, a: delete }'}            | ${'{}'}
      ${'{ a: 1, (@a): delete }'}           | ${'{}'}
      ${'{ (@a): 1, ("a"): 2 }'}            | ${'{a:2}'}
      ${'{ a: (x), (k): delete, c: 3 }'}    | ${'{c:3}'}
      ${'{ void: 1, true: delete }'}        | ${'{void:1}'}
      ${'{ a: 1, a: 2, b: { c: delete } }'} | ${'{a:2,b:{}}'}
      ${'[{ a: delete }, { b: 1 }]'}        | ${'[{},{b:1}]'}
      ${'#Abc@1 { a: 1, a: delete }'}       | ${'#Abc@1{}'}
      ${'#Abc@1({ a: delete, b: (x[0]) })'} | ${'#Abc@1{b:7}'}
      ${'[({ a: 1, a: delete })]'}          | ${'[{}]'}
      ${'{ a: [hole], b: delete }'}         | ${'{a:[hole]}'}
      ${'{ a: delete }.size'}               | ${'0'}
    `('$text evaluates to $expected', ({ text, expected }) => {
      expect(run(text, { x: '[7, 8]', k: '"a"' })).toBe(expected);
    });

    test('the result equals the record written without the entry', () => {
      const env = envOf({ k: '"a"' });

      for (const [text, plain] of [
        ['{ a: 1, b: 2, a: delete }', '{ b: 2 }'],
        ['{ a: delete }', '{}'],
        ['{ x: 1, (k): delete }', '{ x: 1 }']
      ]) {
        expect(prepare(text).evaluate(env)
          .equals(Fval1Parser.parseOne(plain))).toBe(true);
      }
    });

    test('a key is evaluated even when its entry is `delete`, in order', () => {
      expect(() => run('{ (q): delete, a: (r) }'))
        .toThrow('`q`: Unbound variable: `q`.');
      expect(() => run('{ (1): delete }'))
        .toThrow('`1`: Argument 1 of `.without()` must be a value of type `symbol` or `string`; got `int`.');
    });
  });

  test('evaluates parts left to right, each once', () => {
    const looked = [];

    /** An environment which notes each name looked up. */
    class TracingEnvironment extends Environment {
      /** @override */
      lookupElseNull(name) {
        looked.push(name);
        return super.lookupElseNull(name);
      }
    }

    /** @type {Map<string, BaseFabricValue>} */
    const bindings = new Map();

    bindings.set('k', new FabricString('a'));
    bindings.set('x', new FabricInt(1n));
    bindings.set('y', new FabricInt(2n));
    bindings.set('z', new FabricInt(3n));

    const env = new TracingEnvironment(bindings);

    prepare('{ (k): (y), b: [(x), hole * (z)], c: #(@T)((x)) }')
      .evaluate(env);

    // A pickle is a call of the intrinsics object's method, which looks
    // up no variable; its tag and payload are evaluated in order.
    expect(looked).toStrictEqual(['k', 'y', 'x', 'z', 'x']);
  });
});

describe('runtime errors', () => {
  test.each`
    text                               | message
    ${'{ (1): 1 }'}                    | ${'`1`: Argument 1 of `.record()` must be a value of type `symbol` or `string`; got `int`.'}
    ${'{ (k): 1 }'}                    | ${'`k`: Argument 1 of `.record()` must be a value of type `symbol` or `string`; got `int`.'}
    ${'#(1)(1)'}                       | ${'`#(1)(1)`: Pickle tag must be a value of type `symbol`; got `int`.'}
    ${'#("Abc@1")(1)'}                 | ${'`#("Abc@1")(1)`: Pickle tag must be a value of type `symbol`; got `string`.'}
    ${'[hole * ("2")]'}                | ${'`"2"`: Argument 1 of `.emptyArray()` must be a value of type `int`; got `string`.'}
    ${'[hole * (2.0)]'}                | ${'`2.0`: Argument 1 of `.emptyArray()` must be a value of type `int`; got `float`.'}
    ${'[hole * (-1)]'}                 | ${'`-1`: Argument 1 of `.emptyArray()` must not be negative; got `-1`.'}
    ${'[hole * (4294967296)]'}         | ${'`[hole * (4294967296)]`: Array too long: more than 4294967295 elements.'}
    ${'[(k), hole * (4294967295)]'}    | ${'`[(k), hole * (4294967295)]`: Array too long: more than 4294967295 elements.'}
    ${'[(k[5])]'}                      | ${'`k[5]`: Cannot index a value of type `int`.'}
    ${'{ a: (k.length) }'}             | ${'`k.length`: Cannot get `.length` of a value of type `int`.'}
    ${'#T@1(k.x)'}                     | ${'`k.x`: Cannot get `.x` of a value of type `int`.'}
    ${'[[[(k[0])]]]'}                  | ${'`k[0]`: Cannot index a value of type `int`.'}
    ${'[([(k[0])][0])]'}               | ${'`k[0]`: Cannot index a value of type `int`.'}
    ${'[(k[0]), (q)]'}                 | ${'`k[0]`: Cannot index a value of type `int`.'}
    ${'[(q), (k[0])]'}                 | ${'`q`: Unbound variable: `q`.'}
    ${'[(1)].length.x'}                | ${'`[(1)].length.x`: Cannot get `.x` of a value of type `int`.'}
  `('$text fails with: $message', ({ text, message }) => {
    const caught = thrownBy(() => run(text, { k: '1' }));

    expect(caught).toBeInstanceOf(FlanRuntimeError);
    expect(caught.message).toBe(message);
  });

  test('a run of holes counted by an expression may have none', () => {
    expect(run('[hole * (0)]')).toBe('[]');
    expect(run('[1, hole * ([].length), 2]')).toBe('[1,2]');
    expect(run('[hole * (k), 2]', { k: '0' })).toBe('[2]');
  });

  test('an error carries the span of where it arose, deep inside', () => {
    const caught = thrownBy(() => run('[((1).x)]'));

    expect(caught.cause).toBeInstanceOf(FlanRuntimeError);
    expect(caught.message)
      .toBe('`(1).x`: Cannot get `.x` of a value of type `int`.');
  });
});

describe('free variables', () => {
  test.each`
    text                                         | names
    ${'[1, 2]'}                                  | ${[]}
    ${'[(1), (2)]'}                              | ${[]}
    ${'[(x), (y), (x)]'}                         | ${['x', 'y']}
    ${'{ (k): (v), b: [(w)] }'}                  | ${['k', 'v', 'w']}
    ${'{ (k): delete, a: delete, b: (v) }'}      | ${['k', 'v']}
    ${'#(t)((p))'}                               | ${['t', 'p']}
    ${'#(t)(p.length)'}                          | ${['t', 'p']}
    ${'[hole * (n)]'}                            | ${['n']}
    ${'[[(a)], ((b))]'}                          | ${['a', 'b']}
    ${'[(a)].f([(b)], { x: (a), y: (c) })'}      | ${['a', 'b', 'c']}
    ${'x."op []"([(y)])'}                        | ${['x', 'y']}
  `('$text has $names', ({ text, names }) => {
    expect(FreeVariables.of(FlanParser.parseExpression(text)))
      .toStrictEqual(names);
  });
});

describe('expressions written as they stand at value positions', () => {
  const bindings = { x: '[7, 8]', s: '"abc"', n: '2', r: '{ a: 1 }', k: '"a"' };

  test.each`
    text                           | isValue
    ${'[1, "a", @s, null, true]'}  | ${true}
    ${'[infinity, nan, undefined]'} | ${true}
    ${'[[1], { a: [2] }]'}         | ${true}
    ${'{ a: 1, b: [2] }'}          | ${true}
    ${'#T@1 [1]'}                  | ${true}
    ${'#T@1 { a: 1 }'}             | ${true}
    ${'#T@1(1)'}                   | ${true}
    ${'#T@1([1])'}                 | ${true}
    ${'[hole * 3, 1]'}             | ${true}
    ${'[x]'}                       | ${false}
    ${'[1, x.length]'}             | ${false}
    ${'[[1, 2][0]]'}               | ${false}
    ${'["abc".length]'}            | ${false}
    ${'[(1)]'}                     | ${true}
    ${'[[x]]'}                     | ${false}
    ${'{ a: x }'}                  | ${false}
    ${'{ a: [1][0] }'}             | ${false}
    ${'{ (k): 1 }'}                | ${false}
    ${'#T@1 [x]'}                  | ${false}
    ${'#T@1 { a: x }'}             | ${false}
    ${'#T@1(x)'}                   | ${false}
    ${'[hole * n]'}                | ${false}
    ${'[hole * (n)]'}              | ${false}
    ${'[...x]'}                    | ${false}
    ${'{ a: delete }'}             | ${false}
  `('$text is a value: $isValue', ({ text, isValue }) => {
    const primary = FlanParser.parseExpression(text);

    if (isValue) {
      expect(primary.kind).toBe('literal');
      expect(/** @type {Literal} */ (primary).value)
        .toBeInstanceOf(BaseFabricValue);
    } else {
      // A record computed value, or for an array or a pickle the calls it
      // desugars to.
      expect(primary.kind).not.toBe('literal');
    }
  });

  test.each`
    text                    | message
    ${'[a@b]'}              | ${'1:2: Not an identifier: `a@b`.'}
    ${'{ a: Tag@1 }'}       | ${'1:6: Not an identifier: `Tag@1`.'}
    ${'[x y]'}              | ${'1:4: Unexpected token `y`; expected `,` or `]`.'}
    ${'[1 2]'}              | ${'1:4: Unexpected token `2`; expected `,` or `]`.'}
    ${'{ a: 1 b: 2 }'}      | ${'1:8: Unexpected token `b`; expected `,` or `}`.'}
    ${'{ a: x ]'}           | ${'1:8: Unexpected token `]`; expected `,` or `}`.'}
    ${'[x.]'}               | ${'1:4: Unexpected token `]`; expected an identifier or a string.'}
    ${'[x'}                 | ${'1:3: Expected `,` or `]`.'}
    ${'[1'}                 | ${'1:3: Expected `,` or `]`.'}
    ${'[x,]'}               | ${'1:3: Trailing comma not allowed.'}
    ${'[x[a]]'}             | ${null}
    ${'[x; 1]'}             | ${'1:3: Unexpected token `;`; expected `,` or `]`.'}
    ${'[hole * ]'}          | ${'1:9: Unexpected token `]`; expected a number.'}
    ${'[hole * 3 .x]'}      | ${'1:11: Unexpected token `.`; expected `,` or `]`.'}
    ${'[hole .x]'}          | ${'1:7: Unexpected token `.`; expected `,` or `]`.'}
    ${'{ a: delete.x }'}    | ${'1:12: Unexpected token `.`; expected `,` or `}`.'}
    ${'[hole * 0]'}         | ${'1:9: Hole count must be a positive integer.'}
    ${'[hole * x y]'}       | ${'1:11: Unexpected token `y`; expected `,` or `]`.'}
    ${'{ x }'}              | ${'1:3: A record entry needs a `:`; write `:x` for `x: x`.'}
    ${'{ :x }'}             | ${null}
    ${'{ "x" : 1, y }'}     | ${'1:12: A record entry needs a `:`; write `:y` for `y: y`.'}
    ${'{ x.y: 1 }'}         | ${'1:3: Invalid record key: `x.y`.'}
    ${'#x [1]'}             | ${'1:2: The pickle tag `x` must be quoted: write `#"x"`.'}
    ${'[x.f(y)]'}           | ${null}
    ${'[x.f(y z)]'}         | ${'1:8: Unexpected token `z`; expected `,` or `)`.'}
    ${'[x[y,]]'}            | ${'1:5: Unexpected token `,`; expected `]`.'}
    ${'[x]'}                | ${null}
    ${'[x\n,\nx\n]'}        | ${null}
    ${'[x /* c */ .length]'} | ${null}
    ${'{ x: x, (x): x }'}   | ${null}
  `('parses $text, or throws a syntax error for it', ({ text, message }) => {
    if (message === null) {
      expect(() => FlanParser.parseExpression(text)).not.toThrow();
    } else {
      expect(() => FlanParser.parseExpression(text)).toThrow(message);
      expect(() => FlanParser.parseExpression(text))
        .toThrow(FlanSyntaxError);
    }
  });

  test.each`
    text                                     | expected
    ${'[x, 1]'}                              | ${'[[7,8],1]'}
    ${'[x[0], x.length, s.length]'}          | ${'[7,2,3]'}
    ${'[x [1], s .length]'}                  | ${'[8,3]'}
    ${'[[1, 2][0], "abc".length]'}           | ${'[1,3]'}
    ${'[#T@1 [1, 2].payload[1]]'}            | ${'[2]'}
    ${'[{ a: 1 }["a"], [(x)][0][1]]'}        | ${'[1,8]'}
    ${'[(x), (x).length, ((x))[0]]'}         | ${'[[7,8],2,7]'}
    ${'{ a: x, b: x[1], c: r["a"] }'}        | ${'{a:[7,8],b:8,c:1}'}
    ${'{ a: x, a: 1 }'}                      | ${'{a:1}'}
    ${'{ n: "abc".length, (k): s }'}         | ${'{a:"abc",n:3}'}
    ${'{ a: [x, [x[0]]] }'}                  | ${'{a:[[7,8],[7]]}'}
    ${'#T@1 [x[0], n]'}                      | ${'#T@1[7,2]'}
    ${'#T@1 { r: r, n: n }'}                 | ${'#T@1{n:2,r:{a:1}}'}
    ${'[hole * n, 1]'}                       | ${'[hole*2,1]'}
    ${'[hole * x.length]'}                   | ${'[hole*2]'}
    ${'[hole * x[1], hole * (n)]'}           | ${'[hole*10]'}
    ${'[hole * (x).length, hole * ((n))]'}   | ${'[hole*4]'}
    ${'[hole * "ab".length]'}                | ${'[hole*2]'}
    ${'[hole * [3][0]]'}                     | ${'[hole*3]'}
    ${'[hole * 3]'}                          | ${'[hole*3]'}
    ${'[x, ...x, (x)]'}                      | ${'[[7,8],7,8,[7,8]]'}
    ${'[true, null, infinity, x[0]]'}        | ${'[true,null,infinity,7]'}
  `('$text evaluates to $expected', ({ text, expected }) => {
    expect(run(text, bindings)).toBe(expected);
  });

  test('a parenthesized expression means what the same expression written bare means', () => {
    const env = envOf(bindings);

    for (const [bare, parenthesized] of [
      ['[x]', '[(x)]'], ['[x.length, s]', '[(x.length), (s)]'],
      ['{ a: x[0] }', '{ a: (x[0]) }'], ['[hole * n]', '[hole * (n)]'],
      ['#T@1 [x]', '#T@1 [(x)]']
    ]) {
      expect(prepare(bare).evaluate(env)
        .equals(prepare(parenthesized).evaluate(env)))
        .toBe(true);
    }
  });

  test.each`
    text                    | message
    ${'[q]'}                | ${'`q`: Unbound variable: `q`.'}
    ${'[x[@x]]'}             | ${'`x[@x]`: Index must be an `int`; got a value of type `symbol`.'}
    ${'[x /* c */ [@x]]'}    | ${'`x /* c */ [@x]`: Index must be an `int`; got a value of type `symbol`.'}
    ${'[[1, 2][@x]]'}        | ${'`[1, 2][@x]`: Index must be an `int`; got a value of type `symbol`.'}
    ${'{ a: s.payload }'}   | ${'`s.payload`: Cannot get `.payload` of a value of type `string`.'}
    ${'{ a: 1 .x }'}        | ${'`1 .x`: Cannot get `.x` of a value of type `int`.'}
    ${'[hole * s]'}         | ${'`s`: Argument 1 of `.emptyArray()` must be a value of type `int`; got `string`.'}
    ${'[hole * "x"]'}       | ${'`"x"`: Argument 1 of `.emptyArray()` must be a value of type `int`; got `string`.'}
    ${'[hole * x[0].type]'} | ${'`x[0].type`: Argument 1 of `.emptyArray()` must be a value of type `int`; got `symbol`.'}
    ${'[hole * (n *)]'}    | ${null}
    ${'[[x[@x]]]'}           | ${'`x[@x]`: Index must be an `int`; got a value of type `symbol`.'}
  `('$text fails with: $message', ({ text, message }) => {
    if (message === null) {
      expect(() => run(text, bindings)).toThrow(FlanSyntaxError);
      return;
    }

    const caught = thrownBy(() => run(text, bindings));

    expect(caught).toBeInstanceOf(FlanRuntimeError);
    expect(caught.message).toBe(message);
  });

  test.each`
    text                                | names
    ${'[x, y.z, [w]]'}                  | ${['x', 'y', 'w']}
    ${'{ a: x, (k): v, b: [1][0] }'}    | ${['x', 'k', 'v']}
    ${'[hole * n, #T@1 [p]]'}           | ${['n', 'p']}
  `('free variables of $text are $names', ({ text, names }) => {
    expect(FreeVariables.of(FlanParser.parseExpression(text)))
      .toStrictEqual(names);
  });
});

describe('spread entries', () => {
  const bindings = {
    a: '[1, hole, 2]',
    h: '[hole * 3]',
    e: '[]',
    r: '{ a: 1, b: 2 }',
    s: '{ b: 3, c: 4 }',
    o: '{}',
    v: '{ items: [5, hole], name: "n" }',
    n: '2'
  };

  test.each`
    text                          | type
    ${'[...a]'}                   | ${'array'}
    ${'[1, ...a, 2]'}             | ${'array'}
    ${'[[...a]]'}                 | ${'array'}
    ${'{ ...r }'}                 | ${'record'}
    ${'{ a: 1, ...r, b: 2 }'}     | ${'record'}
    ${'{ a: { ...r } }'}          | ${'record'}
    ${'#Abc@1 [...a]'}            | ${'array'}
    ${'#Abc@1 { ...r, x: 1 }'}    | ${'record'}
    ${'#Abc@1([...a])'}           | ${'array'}
    ${'[...[1, 2]]'}              | ${'array'}
    ${'{ ...{ a: 1 } }'}          | ${'record'}
  `('a record or array literal with a spread entry inside is the calls it desugars to (a pickle\'s payload, for a pickle): $text', ({ text, type }) => {
    const primary = FlanParser.parseExpression(text);
    // A pickle is a call of the intrinsic `pickle`, whose second
    // argument is the payload.
    const node = ((primary.kind === 'call')
        && (/** @type {Call} */ (primary).name === 'pickle'))
      ? /** @type {*} */ (/** @type {Call} */ (primary).args)[1]
      : primary;

    expect(node).toBeInstanceOf(Call);
    expect((type === 'record')
      ? ['overlay', 'record']
      : ['array', 'concat']).toContain(/** @type {Call} */ (node).name);
  });

  test.each`
    text                    | message
    ${'[...]'}              | ${'1:5: Unexpected token `]`; expected an expression.'}
    ${'[..., 1]'}           | ${'1:5: Unexpected token `,`; expected an expression.'}
    ${'{ ... }'}            | ${'1:7: Unexpected token `}`; expected an expression.'}
    ${'{ ..., a: 1 }'}      | ${'1:6: Unexpected token `,`; expected an expression.'}
    ${'[...'}               | ${'1:5: Expected an expression.'}
    ${'[...a'}              | ${'1:6: Expected `,` or `]`.'}
    ${'{ ...r'}             | ${'1:7: Expected `,` or `}`.'}
    ${'[...a b]'}           | ${'1:7: Unexpected token `b`; expected `,` or `]`.'}
    ${'[...a }'}            | ${'1:7: Unexpected token `}`; expected `,` or `]`.'}
    ${'{ ...r ]'}           | ${'1:8: Unexpected token `]`; expected `,` or `}`.'}
    ${'[...a; 1]'}          | ${'1:6: Unexpected token `;`; expected `,` or `]`.'}
    ${'[...a,]'}            | ${'1:6: Trailing comma not allowed.'}
    ${'{ ...r, }'}          | ${'1:7: Trailing comma not allowed.'}
    ${'[..a]'}              | ${'1:2: Unexpected token `..`; expected a value.'}
    ${'{ z: 0, ..r }'}            | ${'1:9: Unexpected token `..`; expected a record key.'}
    ${'[....a]'}            | ${'1:5: Unexpected token `.`; expected an expression.'}
    ${'[... ...a]'}         | ${'1:6: Unexpected token `...`; expected an expression.'}
    ${'[1 ...a]'}           | ${'1:4: Unexpected token `...`; expected `,` or `]`.'}
    ${'{ a: ...r }'}        | ${'1:6: Unexpected token `...`; expected a value.'}
    ${'{ ...r : 1 }'}       | ${'1:8: Unexpected token `:`; expected `,` or `}`.'}
    ${'{ ...r: 1 }'}        | ${'1:6: Cannot use the format prefix `r:` in an expression.'}
    ${'{ (...r): 1 }'}      | ${'1:4: Unexpected token `...`; expected an expression.'}
    ${'[hole * ...a]'}      | ${'1:9: Unexpected token `...`; expected a number.'}
    ${'#Abc@1(...a)'}       | ${'1:8: Unexpected token `...`; expected an expression.'}
    ${'#...a [1]'}          | ${'1:2: Unexpected token `...`; expected a tag.'}
    ${'#0x[...]'}           | ${'1:5: Unexpected token `.`; expected hex digits, a tag, or `]`.'}
    ${'#base64[...]'}       | ${'1:9: Unexpected token `.`; expected base64 digits, a tag, or `]`.'}
    ${'#quant[...: 1]'}     | ${'1:8: Unexpected token `...`; expected a unit.'}
    ${'...a'}               | ${'1:1: Unexpected token `...`; expected an expression.'}
    ${'(...a)'}             | ${'1:2: Unexpected token `...`; expected an expression.'}
    ${'[(...a)]'}           | ${'1:3: Unexpected token `...`; expected an expression.'}
    ${'a.f(...b)'}          | ${null}
    ${'a.f(1, ...b)'}       | ${null}
    ${'a[...b]'}            | ${'1:3: Cannot use a spread in a bracket form; write it in a method call, `."op []"(...)`.'}
    ${'a...b'}              | ${'1:2: Unexpected token `...` after the expression.'}
    ${'[...value]'}         | ${null}
    ${'[... value, ]'}      | ${'1:11: Trailing comma not allowed.'}
    ${'[...a, ...a]'}       | ${null}
    ${'{ ...r, ...r }'}     | ${null}
    ${'[... /* c */ a]'}    | ${null}
    ${'[...\na,\n...\na]'}  | ${null}
    ${'[...0.5]'}           | ${null}
    ${'[....5]'}            | ${'1:5: Unexpected token `.`; expected an expression.'}
    ${'[...(a)]'}           | ${null}
    ${'[...a[0].type]'}     | ${null}
    ${'[...#Abc@1(1)]'}     | ${null}
  `('parses $text, or throws a syntax error for it', ({ text, message }) => {
    if (message === null) {
      expect(() => FlanParser.parseExpression(text)).not.toThrow();
    } else {
      expect(() => FlanParser.parseExpression(text)).toThrow(message);
      expect(() => FlanParser.parseExpression(text))
        .toThrow(FlanSyntaxError);
    }
  });

  test('an error about a spread\'s operand is located at the operand', () => {
    expect(() => run('[... /* c */ x [@x] /* d */ ]', { x: '[1]' }))
      .toThrow('`x [@x]`: Index must be an `int`; got a value of type `symbol`.');
    expect(() => run('{ ...x }', { x: '1' }))
      .toThrow('`x`: Cannot convert a value of type `int` to class `Record`.');
  });

  describe('in records', () => {
    test.each`
      text                              | expected
      ${'{ ...r }'}                     | ${'{a:1,b:2}'}
      ${'{ ...o }'}                     | ${'{}'}
      ${'{ ...{} }'}                    | ${'{}'}
      ${'{ ...r, b: 3 }'}               | ${'{a:1,b:3}'}
      ${'{ b: 3, ...r }'}               | ${'{a:1,b:2}'}
      ${'{ a: 9, ...r }'}               | ${'{a:1,b:2}'}
      ${'{ ...r, a: delete }'}          | ${'{b:2}'}
      ${'{ a: delete, ...r }'}          | ${'{a:1,b:2}'}
      ${'{ ...r, ...s }'}               | ${'{a:1,b:3,c:4}'}
      ${'{ ...s, ...r }'}               | ${'{a:1,b:2,c:4}'}
      ${'{ ...r, ...r }'}               | ${'{a:1,b:2}'}
      ${'{ ...r, (k): 7 }'}             | ${'{a:7,b:2}'}
      ${'{ ...r, (k): delete, ...s }'}  | ${'{b:3,c:4}'}
      ${'{ ...{ a: 1, a: delete } }'}   | ${'{}'}
      ${'{ ...v, items: delete }'}      | ${'{name:"n"}'}
      ${'{ x: { ...r }, ...s }'}        | ${'{b:3,c:4,x:{a:1,b:2}}'}
      ${'[{ ...r }, { ...s }]'}         | ${'[{a:1,b:2},{b:3,c:4}]'}
      ${'#Abc@1 { ...r, x: 1 }'}        | ${'#Abc@1{a:1,b:2,x:1}'}
      ${'#Abc@1({ ...s })'}             | ${'#Abc@1{b:3,c:4}'}
      ${'{ ...(r) }'}                   | ${'{a:1,b:2}'}
      ${'{ ...r }.size'}                | ${'2'}
      ${'{ ...[{ key: @x, value: 1 }] }'} | ${'{x:1}'}
      ${'{ ...r, ...[{ key: @a, value: 9 }] }'} | ${'{a:9,b:2}'}
      ${'{ ...e }'}                     | ${'{}'}
    `('$text evaluates to $expected', ({ text, expected }) => {
      expect(run(text, { ...bindings, k: '"a"' })).toBe(expected);
    });

    test('`{ ...r }` equals `r`', () => {
      const env = envOf(bindings);

      for (const name of ['r', 's', 'o', 'v']) {
        expect(prepare(`{ ...${name} }`).evaluate(env)
          .equals(env.lookup(name))).toBe(true);
      }
    });
  });

  describe('in arrays', () => {
    test.each`
      text                                  | expected
      ${'[...a]'}                           | ${'[1,hole,2]'}
      ${'[...e]'}                           | ${'[]'}
      ${'[...[]]'}                          | ${'[]'}
      ${'[...h]'}                           | ${'[hole*3]'}
      ${'[...[hole * 3]]'}                  | ${'[hole*3]'}
      ${'[0, ...a, 3]'}                     | ${'[0,1,hole,2,3]'}
      ${'[...a, ...a]'}                     | ${'[1,hole,2,1,hole,2]'}
      ${'[...[1, hole, 2], ...[hole, hole], 3]'} | ${'[1,hole,2,hole*2,3]'}
      ${'[hole, ...[hole], hole]'}          | ${'[hole*3]'}
      ${'[...h, hole]'}                     | ${'[hole*4]'}
      ${'[hole * 2, ...h]'}                 | ${'[hole*5]'}
      ${'[...h, ...h]'}                     | ${'[hole*6]'}
      ${'[...[hole, 1], ...[2, hole]]'}     | ${'[hole,1,2,hole]'}
      ${'[hole * (n), ...a, hole * (n)]'}   | ${'[hole*2,1,hole,2,hole*2]'}
      ${'[...e, ...h, ...e]'}               | ${'[hole*3]'}
      ${'[[...a], ...[[...h]]]'}            | ${'[[1,hole,2],[hole*3]]'}
      ${'[...v["items"]]'}                  | ${'[5,hole]'}
      ${'#Abc@1 [...a]'}                    | ${'#Abc@1[1,hole,2]'}
      ${'#Abc@1([...h, 1])'}                | ${'#Abc@1[hole*3,1]'}
      ${'[...(a)]'}                         | ${'[1,hole,2]'}
      ${'[...a].length'}                    | ${'3'}
      ${'[..."a😀b"]'}                       | ${'["a","😀","b"]'}
      ${'[...#0x[01ff]]'}                   | ${'[1,255]'}
      ${'[...r]'}                           | ${'[{key:@a,value:1},{key:@b,value:2}]'}
      ${'[0, ..."ab", ...o]'}               | ${'[0,"a","b"]'}
      ${'[...a].size'}                      | ${'2'}
      ${'[1, ...a][3]'}                     | ${'2'}
    `('$text evaluates to $expected', ({ text, expected }) => {
      expect(run(text, bindings)).toBe(expected);
    });

    test('a hole stays a hole: reading it produces `void`', () => {
      expect(run('[0, ...a][2] ?? @hole', bindings)).toBe('@hole');
    });

    test('`[...x]` equals `x`', () => {
      const env = envOf(bindings);

      for (const name of ['a', 'h', 'e']) {
        expect(prepare(`[...${name}]`).evaluate(env)
          .equals(env.lookup(name))).toBe(true);
      }
    });

    test('a long run of holes is copied as a run', () => {
      const result = /** @type {FabricArray} */ (prepare(
        '[...x, 1, ...x]').evaluate(envOf({ x: '[hole * 2000000000]' })));

      expect(result.length).toBe(4000000001);
      expect(result.size).toBe(1);
      expect(result.getElseNull(2000000000)).not.toBeNull();
    });
  });

  test.each`
    text                                     | message
    ${'[...n]'}                              | ${'`n`: Cannot convert a value of type `int` to class `Array`.'}
    ${'[...#Abc@1 [1]]'}                     | ${'`#Abc@1 [1]`: Cannot convert a value of type `pickle` to class `Array`.'}
    ${'[...null]'}                           | ${'`null`: Cannot convert a value of type `null` to class `Array`.'}
    ${'[...undefined]'}                      | ${'`undefined`: Cannot convert a value of type `undefined` to class `Array`.'}
    ${'[...0.5]'}                            | ${'`0.5`: Cannot convert a value of type `float` to class `Array`.'}
    ${'{ ...a }'}                            | ${'`a`: Cannot convert an `array` to `record`: element 0 is not a `{ key, value }` record.'}
    ${'{ ...#Abc@1 { x: 1 } }'}              | ${'`#Abc@1 { x: 1 }`: Cannot convert a value of type `pickle` to class `Record`.'}
    ${'{ ...null }'}                         | ${'`null`: Cannot convert a value of type `null` to class `Record`.'}
    ${'{ ...undefined }'}                    | ${'`undefined`: Cannot convert a value of type `undefined` to class `Record`.'}
    ${'{ ..."x" }'}                          | ${'`"x"`: Cannot convert a value of type `string` to class `Record`.'}
    ${'[...q]'}                              | ${'`q`: Unbound variable: `q`.'}
    ${'[...a[1]]'}                           | ${'`a[1]`: Cannot use an expression which produces `void` as a method argument.'}
    ${'{ ...r["x"] }'}                       | ${'`r["x"]`: Cannot use an expression which produces `void` as a method argument.'}
    ${'{ ...v["items"][0].type }'}           | ${'`v["items"][0].type`: Cannot convert a value of type `symbol` to class `Record`.'}
    ${'[...[(a[1])]]'}                       | ${'`a[1]`: Cannot use an expression which produces `void` as a method argument.'}
    ${'[[...n]]'}                            | ${'`n`: Cannot convert a value of type `int` to class `Array`.'}
    ${'[1, ...n]'}                           | ${'`n`: Cannot convert a value of type `int` to class `Array`.'}
    ${'[1, ...a, ...n]'}                     | ${'`n`: Cannot convert a value of type `int` to class `Array`.'}
    ${'{ x: (1 .x), ...a }'}                 | ${'`1 .x`: Cannot get `.x` of a value of type `int`.'}
    ${'{ ...a, x: (1 .x) }'}                 | ${'`a`: Cannot convert an `array` to `record`: element 0 is not a `{ key, value }` record.'}
    ${'[...b, ...b]'}                        | ${'`[...b, ...b]`: Array too long: more than 4294967295 elements.'}
    ${'[1, ...c]'}                           | ${'`[1, ...c]`: Array too long: more than 4294967295 elements.'}
    ${'[...c, hole]'}                        | ${'`[...c, hole]`: Array too long: more than 4294967295 elements.'}
    ${'[...c, hole * (n)]'}                  | ${'`[...c, hole * (n)]`: Array too long: more than 4294967295 elements.'}
    ${'[1, [...b, ...b]]'}                   | ${'`[...b, ...b]`: Array too long: more than 4294967295 elements.'}
  `('$text fails with: $message', ({ text, message }) => {
    const caught = thrownBy(() => run(text, {
      ...bindings, b: '[hole * 2147483648]', c: '[hole * 4294967295]'
    }));

    expect(caught).toBeInstanceOf(FlanRuntimeError);
    expect(caught.message).toBe(message);
  });

  test('an error at a node with no span has the nearest enclosing one', () => {
    // `[1, [...b, ...b]]` is `[1].append(<inner>)`, with `<inner>` the
    // inner literal's `concat` call. Without the span of `<inner>`, its error
    // has the outer call's.
    const text  = '[1, [...b, ...b]]';
    const outer = /** @type {Call} */ (
      FlanParser.parseExpression(text, 'test'));
    const inner = /** @type {Call} */ (/** @type {*} */ (outer.args)[0]);
    const ast   = Call.of(outer.target, /** @type {string} */ (outer.name), [
      Call.of(inner.target, /** @type {string} */ (inner.name),
        [...(/** @type {*} */ (inner.args))])
    ], outer.span);
    const caught = thrownBy(() =>
      withSpanText(text, FlanRuntime.prepareExpression(ast))
        .evaluate(envOf({ b: '[hole * 2147483648]' })));

    expect(caught).toBeInstanceOf(FlanRuntimeError);
    expect(caught.message).toBe(
      '`[1, [...b, ...b]]`: Array too long: more than 4294967295 elements.');
  });

  test('a spread at the bound is not an error', () => {
    const result = prepare('[...c]')
      .evaluate(envOf({ c: '[hole * 4294967294, 1]' }));

    expect(result.equals(Fval1Parser.parseOne('[hole * 4294967294, 1]')))
      .toBe(true);
  });

  test('evaluates spreads in order with parts, each once', () => {
    const looked = [];

    /** An environment which notes each name looked up. */
    class TracingEnvironment extends Environment {
      /** @override */
      lookupElseNull(name) {
        looked.push(name);
        return super.lookupElseNull(name);
      }
    }

    /** @type {Map<string, BaseFabricValue>} */
    const values = new Map();

    for (const [name, text] of [['x', '[1]'], ['y', '{}'], ['z', '"a"']]) {
      values.set(name, Fval1Parser.parseOne(text));
    }

    prepare('{ (z): [...x, (z), ...x], ...y, b: { ...y } }')
      .evaluate(new TracingEnvironment(values));

    expect(looked).toStrictEqual(['z', 'x', 'z', 'x', 'y', 'y']);
  });

  test.each`
    text                                   | names
    ${'[...x]'}                            | ${['x']}
    ${'[...x, (y), ...x.f([(z)]), ...[(w)]]'} | ${['x', 'y', 'z', 'w']}
    ${'{ ...r, a: (s), ...{ ...t } }'}     | ${['r', 's', 't']}
    ${'#Abc@1 [...p]'}                     | ${['p']}
  `('free variables of $text are $names', ({ text, names }) => {
    expect(FreeVariables.of(FlanParser.parseExpression(text)))
      .toStrictEqual(names);
  });
});

describe('method arguments', () => {
  test('may be computed values, evaluated before the call', () => {
    expect(() => run('[1]."op []"([(q)])'))
      .toThrow('`q`: Unbound variable: `q`.');
    expect(() => run('[1]."op []"([(k)])', { k: '1' }))
      .toThrow('`[1]."op []"([(k)])`: Index must be an `int`; got a value of type `array`.');
  });
});

describe('a record literal\'s desugaring', () => {
  test('is made only of calls of the intrinsics and record methods', () => {
    const node = /** @type {Call} */ (
      FlanParser.parseExpression('{ a: 1, (k): v, ...r, b: delete }'));

    expect(node.name).toBe('without');
    expect(/** @type {Call} */ (node.target).name).toBe('overlay');
    expect(/** @type {Call} */ (node.target).target).toBeInstanceOf(Call);
    expect(() => Call.of(Intrinsics.of(), 'record', [Literal.of(
      new FabricInt(1n))], null)).not.toThrow(FlanArgError);
  });

  test('is a value, and is frozen', () => {
    const node = FlanParser.parseExpression('{ a: delete }');

    expect(node).toBeInstanceOf(BaseFabricValue);
    expect(Object.isFrozen(node)).toBe(true);
    const env = new Vat(ImportSources.CORE).globalEnvironment;
    expect(evaluateComputedValue(node, env)
      .equals(new FabricRecord([]))).toBe(true);
  });
});
