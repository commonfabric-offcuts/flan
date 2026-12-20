import { MarkdownDoc } from 'flan-tester/lint/MarkdownDoc.js';
import { MethodName } from 'flan-tester/reference/MethodName.js';
import { ReferenceArg } from 'flan-tester/reference/ReferenceArg.js';
import { ReferenceFunction } from 'flan-tester/reference/ReferenceFunction.js';

describe('a heading', () => {
  test.each([
    ['get length',         null,   '`.length`'],
    ['locate',             null,   '`.locate()`'],
    ['a b',                null,   '`."a b"()`'],
    ['op []',              null,   'Index operator `x[i]`'],
    ['op [..]',            null,   'Inclusive slice operator `x[i..j]`'],
    ['op [..!]',           null,   'Exclusive slice operator `x[i..!j]`'],
    ['op ()',              null,   'Call operator `f(x)`'],
    ['op as',              null,   'Coercion operator `x as C`'],
    ['op as from',         null,   'Class-side coercion operator `x as C`'],
    ['op instanceof from', null,   'Instance-test operator `x instanceof C`'],
    ['op new',             null,   'Construction operator `new C(x)`'],
    ['op ~',               null,   'Bitwise not operator `~x`'],
    ['op /',               null,   'Division operator `x / y`'],
    ['op +',               [0, 1], 'Plus operators `+x` and `x + y`'],
    ['op +',               [1, 0], 'Plus operator `x + y`'],
    ['op -',               [0, 0], 'Minus operator `-x`'],
    ['op ==',              null,   'Intra-type equality operators `x == y` and `x != y`'],
    ['op <=>',             null,   'Quaternary compare operators `x <=> y`, `x < y`, and the like'],
    ['infix +',            [2, 0], 'Plus operator `x + y`'],
    ['infix :<:',          [2, 0], 'Data-model less-than operator `x :<: y`'],
    ['infix <',            [2, 0], 'Intra-type less-than operator `x < y`'],
    ['infix !=',           [2, 0], 'Intra-type inequality operator `x != y`'],
    ['infix instanceof',   [2, 0], 'Instance-test operator `x instanceof C`']
  ])('of `%s`, with the arguments %j, is right', (name, args, heading) => {
    const shape = args && { arity: args[0], optCount: args[1] };

    expect(new MethodName(name, shape).heading).toBe(heading);
  });
});

test('the index operator has the first letter of its argument', () => {
  expect(new MethodName('op []', null, 'key').heading)
    .toBe('Index operator `x[k]`');
  expect(new MethodName('op []', null, 'index').uses).toStrictEqual(['x[i]']);
});

test('the intrinsics object\'s operators each have an anchor of their own', () => {
  const operators = [
    ':==:', ':!=:', ':<=>:', ':<:', ':<=:', ':>:', ':>=:', '==', '!=', '<=>',
    '<', '<=', '>', '>=', '+', '-', '*', '/', '%', '**', '<<', '>>', '&', '^',
    '|', 'as', 'instanceof'
  ];
  const anchors   = operators.map((operator) => MarkdownDoc.slugOf(
    new MethodName(`infix ${operator}`).heading));

  expect(new Set(anchors).size).toBe(operators.length);
});

test('a name is called as a program calls it', () => {
  expect(new MethodName('get length').called).toBe('.length');
  expect(new MethodName('op []').called).toBe('."op []"');
  expect(new MethodName('op []').uses).toStrictEqual(['x[i]']);
  expect(new MethodName('keys').uses).toStrictEqual(['.keys()']);
});

test('a heading\'s parts are its prose and its code', () => {
  const partsOf = (name) => new MethodName(name).headingParts
    .map(({ text, isCode }) => isCode ? [text] : text);

  expect(partsOf('op <=>')).toStrictEqual([
    'Quaternary compare operators ', ['x <=> y'], ', ', ['x < y'],
    ', and the like'
  ]);
  expect(partsOf('op ==')).toStrictEqual(
    ['Intra-type equality operators ', ['x == y'], ' and ', ['x != y']]);
  expect(partsOf('op /')).toStrictEqual(['Division operator ', ['x / y']]);
  expect(partsOf('keys')).toStrictEqual([['.keys()']]);
  expect(partsOf('get length')).toStrictEqual([['.length']]);
});

describe('of()', () => {
  const usesOf = (name, ...kinds) => MethodName.of(new ReferenceFunction({
    name,
    args:             kinds.map((kind) => new ReferenceArg(
      { name: 'key', kind, key: null, type: null, doc: 'A key.' })),
    resultType:       null,
    resultIsOptional: false,
    doc:              'Does it.',
    resultDoc:        null
  })).uses;

  test('goes by the method\'s arguments', () => {
    expect(usesOf('op []', 'required')).toStrictEqual(['x[k]']);
    expect(usesOf('op +', 'required')).toStrictEqual(['x + y']);
    expect(usesOf('op +', 'opt')).toStrictEqual(['+x', 'x + y']);
    expect(usesOf('op +')).toStrictEqual(['+x']);
  });
});

test('compare() has the operators first, each part in order', () => {
  const names = ['keys', 'op /', 'get Alpha', 'op as']
    .map((name) => new MethodName(name));

  expect(names.sort(MethodName.compare).map((name) => name.called))
    .toStrictEqual(['."op as"', '."op /"', '.Alpha', '.keys']);
});
