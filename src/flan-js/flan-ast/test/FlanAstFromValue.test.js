import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import {
  BaseFabricValue, FabricArray, FabricBoolean, FabricInt, FabricMessage,
  FabricNull, FabricPickle, FabricRecord, FabricString, FabricSymbol,
  IotaFactory
} from '@this/data-model';
import { FlanAstError } from '@this/error';
import { FlanAst, VarId } from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';

/**
 * Makes an AST node as a plain value: a pickle of a tag in the Flan AST
 * namespace, whose payload is a record of the given fields.
 *
 * @param {string} type The type's name.
 * @param {object} fields The fields, plain JS values converted as
 *   {@link v} converts them.
 * @returns {FabricPickle} The node.
 */
function node(type, fields) {
  return new FabricPickle(new FabricSymbol(`core.flan.ast.${type}@1`),
    v(fields));
}

/**
 * Converts plain JS to a value: a string starting `@` to a symbol, another
 * string to a string, a number to an `int`, a boolean to a `boolean`, an
 * array to an array, a plain object to a record; a value as itself.
 *
 * @param {*} x The thing.
 * @returns {*} The value.
 */
function v(x) {
  if (x instanceof BaseFabricValue) {
    return x;
  } else if (typeof x === 'string') {
    return x.startsWith('@') ? new FabricSymbol(x.slice(1)) : new FabricString(x);
  } else if (typeof x === 'number') {
    return new FabricInt(BigInt(x));
  } else if (typeof x === 'boolean') {
    return x ? FabricBoolean.TRUE : FabricBoolean.FALSE;
  } else if (Array.isArray(x)) {
    return new FabricArray(x.map(v));
  } else if (x === null) {
    return FabricNull.INSTANCE;
  }

  return new FabricRecord(Object.entries(x).map(([k, e]) => [k, v(e)]));
}

const msg   = (args, keywords) => new FabricMessage(
  new FabricSymbol('m'), v(args), v(keywords));
const lit   = (value) => node('Literal', { value: v(value) });
const ref   = (name) => node('VarRef', { id: `@${name}` });
const varId = (role, name = /** @type {?string} */ (null)) => node('VarId',
  (name === null) ? { role } : { role, name });
const refTo = (id) => node('VarRef', { id });
const emitArg = () => node('Arg', { id: varId('@emit'), kind: '@required' });
const intr  = () => new FabricPickle(
  new FabricSymbol('core.flan.ast.Intrinsics@1'), FabricNull.INSTANCE);

/**
 * Makes a `Call` of a target and a `Message` node of the given parts.
 *
 * @param {*} target The target.
 * @param {string} name The name, as `node()` takes a symbol.
 * @param {Array<*>} args The arguments.
 * @param {?Array<*>} [keywords] The keyword pairs, or `null` for none.
 * @returns {FabricPickle} The node.
 */
const call = (target, name, args, keywords = null) => node('Call', {
  target,
  message: node('Message',
    (keywords === null) ? { name, args } : { name, args, keywords })
});

// A class's constructor which calls `super()` and does nothing else, and a
// static constructor which does nothing.
const ctorNode   = () => node('Function', {
  args: [],
  expr: node('Block', {
    statements: [
      node('SuperConstruct', { args: lit([]) })
    ]
  })
});
const staticNode = () => node('Function', {
  args: [], expr: node('Block', { statements: [] })
});

/**
 * Makes an array of two literals with a hole between them.
 *
 * @returns {FabricArray} The array.
 */
function withHole() {
  const elements = [lit(1)];

  elements[2] = lit(2);

  return new FabricArray(elements);
}

/**
 * Reads a value with {@link FlanAst.fromValue}, expecting an AST error, and
 * gives its message.
 *
 * @param {*} value The value.
 * @param {Function} [read] The reader, {@link FlanAst.fromValue} by default.
 * @returns {string} The message.
 */
function errorOf(value, read = (x) => FlanAst.fromValue(x)) {
  try {
    read(value);
  } catch (e) {
    expect(e).toBeInstanceOf(FlanAstError);
    expect(/** @type {Error} */ (e).name).toBe('FlanAstError');
    return /** @type {Error} */ (e).message;
  }

  throw new Error('Expected an AST error.');
}

describe('FlanAst.fromValue()', () => {
  describe('reads a parsed program back as an equal tree of typed nodes', () => {
    test.each([
      ['literals and references', '1; "x"; @a; [1, 2]; { a: 1 }; x'],
      ['calls and keywords', 'f(1, k: 2, :x); a.b[c]; t.m(1); !x; -y; a + b'],
      ['applies', 'f(...xs, k: 1); g(?x, k: ?y); h(...: r, a: 1)'],
      ['blocks with definitions', 'const a = 1; unused let ?b; fn f(x) => g(x); fn g(y) => f(y); b = ?a; => a'],
      ['nested blocks', 'fn f() => 1; const x = f(); x; const y = 2; => y'],
      ['named blocks and loops', '=> block k { while (true) { break k 1 } }'],
      ['functions of every argument kind', 'fn (a, unused ?b, ...c, k: d, unused j: ?e, unused :f, unused ...: g) => [a, c, d]'],
      ['ifs, wranglers, and tests', 'if (x) { 1 } else if (y) { 2 } else { 3 }; a ?? b ?? c; x?; c ? 1 : 2'],
      ['guard checks', 'x :: Int; [x :: ?Int, (x + 1) :: G]'],
      ['compound literals', '[1, ...xs, 2: ?y]; { ...r, a: 1, b: ?c }; #Tag@1(x)'],
      ['returns', 'unused fn f(x) { if (x) { return ?x[0] }; return 1 }'],
      ['class-side references', 'class P { static const k = 1; public m() => class.k }; => P'],
      ['static blocks', 'unused class P { static const a = 1; static const b; static { b = a + 1 }; static public m() => b }'],
      ['class expressions', 'const P = class { public m() => 1 }; const Q = (class N extends P {}); => Q'],
      ['final methods', 'class P { final public m() => 1; static final public s() => 2 }; => P'],
      ['member classes', 'class P { const n = 1; class I { public g() => n }; unused static class S {}; unused final class F {}; unused static final class G {}; public m() => new I().g() }; => P']
    ])('%s', (label_unused, text) => {
      const ast    = FlanParser.parseBlock(text, 'prog.flan');
      const asText = Fval1Stringifier.stringify(ast);
      const read   = FlanAst.fromValue(Fval1Parser.parseOne(asText));

      expect(read.equals(ast)).toBe(true);
      expect(read.kind).toBe('block');
      expect(read.constructor).toBe(ast.constructor);
      expect(Fval1Stringifier.stringify(read)).toBe(asText);
    });

    test('a top-level program, a `Program` of a `Function`', () => {
      const ast  = FlanParser.parseTopLevelProgram(
        'import { Breaker } from core:base\nconst a = 1; a; Breaker', 'p', 'it');
      const read = FlanAst.fromValue(Fval1Parser.parseOne(
        Fval1Stringifier.stringify(ast)));

      expect(read.kind).toBe('program');
      expect(/** @type {*} */ (read).body.kind).toBe('function');
      expect(read.equals(ast)).toBe(true);
    });

    test('a program as `flan` runs one, a `Program` of a `Block`', () => {
      const ast  = FlanParser.parseProgram(
        'import { Breaker } from core:base\n=> Breaker', 'p');
      const read = FlanAst.programFromValue(Fval1Parser.parseOne(
        Fval1Stringifier.stringify(ast)));

      expect(read.equals(ast)).toBe(true);
    });

    test('a typed tree, as itself or an equal one', () => {
      const ast = FlanParser.parseExpression('a + b');

      expect(FlanAst.fromValue(ast).equals(ast)).toBe(true);
    });
  });

  test('reads each type of node, its spans included', () => {
    const span = { path: 'p', start: 3, length: 2 };
    const tree = node('Block', {
      vars:       [node('VarDef', { id: '@a', expr: lit(1), mutable: true, opt: true, span })],
      funcs:      [node('Function', { id: '@f', args: [node('Arg', { id: '@x', kind: '@required' })], expr: ref('x') })],
      statements: [
        node('VarSet', { id: '@a', expr: lit(2), opt: true }),
        node('Loop', { expr: node('IsVoid', { expr: ref('a') }) }),
        node('If', { test: ref('a'), then: lit(1), else: lit(2) }),
        node('VoidWrangler', { operands: [ref('a'), lit(0)] }),
        node('Call', { target: ref('f'), message: ref('m') }),
        call(intr(), '@infix +', [lit(1), lit(2)], ['@k', lit(3)]),
        node('GuardCheck', { expr: ref('a'), guard: node('OptionalGuard', { guard: ref('Int') }) })
      ],
      result:  ref('a'),
      breakerId: varId('@breaker', '@out'),
      span
    });
    const read = /** @type {*} */ (FlanAst.fromValue(tree));

    expect(read.equals(tree)).toBe(true);
    expect(read.vars[0].span).toStrictEqual(span);
    expect(read.vars[0].opt).toBe(true);
    expect(read.vars[0].mutable).toBe(true);
    expect(read.funcs[0].args.map((a) => [a.id, a.argKind]))
      .toStrictEqual([['x', 'required']]);
    expect(read.statements[5].keywords).toStrictEqual(['k', read.statements[5].keywords[1]]);
    expect(read.statements[4].staticMessage).toBeNull();
    expect(read.breakerId).toBe(VarId.ofBreaker('out'));
  });

  test.each([
    ['not a pickle', lit(1), (x) => x.payload, 'At the root: Expected a Flan AST node; got a value of class `Record`.'],
    ['a pickle of another namespace', node('Literal', { value: 1 }), () => new FabricPickle(new FabricSymbol('foo.Bar@1'), FabricNull.INSTANCE), 'At the root: Expected a Flan AST node; got a pickle tagged `foo.Bar@1`.'],
    ['an unknown type', null, () => node('Nope', {}), 'At the root: Unknown Flan AST type `core.flan.ast.Nope@1`.'],
    ['an unknown version', null, () => new FabricPickle(new FabricSymbol('core.flan.ast.Literal@2'), v({ value: 1 })), 'At the root: Unknown Flan AST type `core.flan.ast.Literal@2`.'],
    ['a payload that is not a record', null, () => new FabricPickle(new FabricSymbol('core.flan.ast.VarRef@1'), v([1])), 'At the root: Expected the payload of a `VarRef` to be a `record`; got a value of class `Array`.'],
    ['an `Intrinsics` payload that is not `null`', null, () => node('Intrinsics', {}), 'At the root: Expected the payload of an `Intrinsics` to be `null`; got a value of class `Record`.'],
    ['a missing field', null, () => node('VarRef', {}), 'At the root: Missing field `id` of a `VarRef`.'],
    ['an unexpected field', null, () => node('VarRef', { id: '@x', nope: 1 }), 'At the root: Unexpected field `nope` in a `VarRef`.'],
    ['a field of the wrong form', null, () => node('VarRef', { id: 'x' }), 'At `id`: Expected a `symbol` or a `VarId`; got a value of class `String`.'],
    ['a flag that is not `true`', null, () => node('VarDef', { id: '@x', expr: lit(1), opt: false }), 'At `opt`: Expected `true` (or no such field); got `false`.'],
    ['a statement where an expression must be', null, () => node('If', { test: node('VarSet', { id: '@x', expr: lit(1) }), then: lit(1) }), 'At `test`: Expected an expression; got a `VarSet`.'],
    ['an id which is another pickle', null, () => refTo(lit(1)), 'At `id`: Expected a `symbol` or a `VarId`; got a value of class `Pickle`.'],
    ['a `VarId` with no role', null, () => refTo(node('VarId', { name: '@k' })), 'At `id`: Missing field `role` of a `VarId`.'],
    ['a `VarId` of no such role', null, () => refTo(varId('@nope')), 'At `id.role`: Expected one of `@breaker`, `@break`, `@continue`, `@return`, `@this`, `@class`, `@emit`; got a value of class `Symbol`.'],
    ['a `block`\'s breaker with no name', null, () => refTo(varId('@breaker')), 'At `id`: Missing field `name` of a `VarId`.'],
    ['another breaker with a name', null, () => refTo(varId('@return', '@k')), 'At `id.name`: Expected no `name` (only a `@breaker` has one); got a value of class `Symbol`.'],
    ['a `VarId` with a span', null, () => refTo(node('VarId', { role: '@break', span: {} })), 'At `id`: Unexpected field `span` in a `VarId`.'],
    ['a `VarId` where a node must be', null, () => varId('@break'), 'At the root: Expected a Flan AST node; got a `VarId`.'],
    ['the id of what `this` is as a breaker\'s', null, () => node('Block', { breakerId: varId('@this'), statements: [] }), 'At `breakerId.role`: Expected one of `@breaker`, `@break`, `@continue`, `@return`; got a value of class `Symbol`.'],
    ['an argument with the id of another variable', null, () => node('Function', { args: [node('Arg', { id: varId('@this'), kind: '@required' })], expr: lit(1) }), 'At `args[0].id.role`: Expected one of `@emit`; got a value of class `Symbol`.'],
    ['an emit function of a function which is not a program\'s', null, () => node('Program', { body: node('Block', { statements: [node('Function', { args: [emitArg()], expr: node('Block', { statements: [] }), resultOpt: true })] }) }), 'At `body.statements[0].args[0]`: Cannot declare an emit function except as the first argument of a top-level program\'s function.'],
    ['an emit function after another argument', null, () => node('Program', { body: node('Function', { args: [node('Arg', { id: '@it', kind: '@required', unused: true }), emitArg()], expr: node('Block', { statements: [] }), resultOpt: true }) }), 'At `body.args[1]`: Cannot declare an emit function except as the first argument of a top-level program\'s function.'],
    ['a top-level program\'s function of another form', null, () => node('Program', { body: node('Function', { args: [emitArg()], expr: lit(1) }) }), 'At `body`: A top-level program\'s function has one or two arguments, each `@required` with no `guard`, no `resultGuard`, and a `Block` as its `expr`.'],
    ['a top-level program\'s function with a result guard', null, () => node('Program', { body: node('Function', { args: [emitArg()], resultGuard: ref('Int'), expr: node('Block', { statements: [] }) }) }), 'At `body`: A top-level program\'s function has one or two arguments, each `@required` with no `guard`, no `resultGuard`, and a `Block` as its `expr`.'],
    ['a symbol as a breaker\'s id', null, () => node('Block', { breakerId: '@k', statements: [] }), 'At `breakerId`: Expected a `VarId`; got a value of class `Symbol`.'],
    ['a deep path', null, () => node('Block', { statements: [lit(1), call(ref('f'), '@m', [lit(1), node('VarRef', { id: 1 })])] }), 'At `statements[1].message.args[1].id`: Expected a `symbol` or a `VarId`; got a value of class `Int`.'],
    ['a hole in a node array', null, () => node('Block', { statements: withHole() }), 'At `statements[1]`: Expected an element (no hole); got a hole.'],
    ['an empty `vars`', null, () => node('Block', { vars: [], statements: [] }), 'At `vars`: Expected a non-empty `array` of `VarDef`s (or no such field); got an empty `array`.'],
    ['a non-`VarDef` in `vars`', null, () => node('Block', { vars: [ref('x')], statements: [] }), 'At `vars[0]`: Expected a `VarDef`; got a `VarRef`.'],
    ['an unnamed function in `funcs`', null, () => node('Block', { funcs: [node('Function', { args: [], expr: lit(1) })], statements: [] }), 'At `funcs[0]`: Expected a `Function` with an `id`; got one without.'],
    ['a method with an `id`', null, () => node('Class', { id: '@P', superclass: ref('Object'), instanceConstructor: ctorNode(), instanceMethods: [node('Function', { id: '@m', name: '@m', args: [], expr: lit(1) })], staticConstructor: staticNode() }), 'At `instanceMethods[0].name`: Expected no `name` (one with an `id` has none); got a value of class `Symbol`.'],
    ['a helper function with a `name`', null, () => node('Class', { id: '@P', superclass: ref('Object'), instanceConstructor: ctorNode(), instanceFuncs: [node('Function', { name: '@h', args: [], expr: lit(1) })], staticConstructor: staticNode() }), 'At `instanceFuncs[0]`: Expected a `Function` with an `id`; got one without.'],
    ['a constructor with an `id`', null, () => node('Class', { id: '@P', superclass: ref('Object'), instanceConstructor: node('Function', { id: '@c', args: [], expr: lit(1) }), staticConstructor: staticNode() }), 'At `instanceConstructor.id`: Expected no `id` (a constructor has none); got a value of class `Symbol`.'],
    ['a function expression with a `name`', null, () => node('Block', { statements: [node('Function', { name: '@f', args: [], expr: lit(1) })] }), 'At `statements[0].name`: Expected no `name` (only a class\'s method has one); got a value of class `Symbol`.'],
    ['two definitions of one name', null, () => node('Block', { vars: [node('VarDef', { id: '@a', expr: lit(1) })], funcs: [node('Function', { id: '@a', args: [], expr: lit(1) })], statements: [] }), 'At `funcs[0]`: Cannot declare `a` twice.'],
    ['two arguments of one name', null, () => node('Function', { args: [node('Arg', { id: '@a', kind: '@required' }), node('Arg', { id: '@a', kind: '@opt' })], expr: lit(1) }), 'At `args[1]`: Cannot declare `a` twice.'],
    ['arguments out of order', null, () => node('Function', { args: [node('Arg', { id: '@a', kind: '@opt' }), node('Arg', { id: '@b', kind: '@required' })], expr: lit(1) }), 'At `args[1]`: Cannot put an argument of kind `@required` after one of kind `@opt`.'],
    ['two rest arguments', null, () => node('Function', { args: [node('Arg', { id: '@a', kind: '@rest' }), node('Arg', { id: '@b', kind: '@rest' })], expr: lit(1) }), 'At `args[1]`: Cannot put an argument of kind `@rest` after one of kind `@rest`.'],
    ['an unknown argument kind', null, () => node('Function', { args: [node('Arg', { id: '@a', kind: '@nope' })], expr: lit(1) }), 'At `args[0].kind`: Expected one of `@required`, `@opt`, `@rest`, `@keyword`, `@optKeyword`, and `@keywordRest`; got a value of class `Symbol`.'],
    ['a keyword argument without a key', null, () => node('Function', { args: [node('Arg', { id: '@a', kind: '@keyword' })], expr: lit(1) }), 'At `args[0]`: Missing field `key` of an `Arg`.'],
    ['a key on a positional argument', null, () => node('Function', { args: [node('Arg', { id: '@a', kind: '@required', key: '@k' })], expr: lit(1) }), 'At `args[0].key`: Expected no `key` (only a keyword argument has one); got a value of class `Symbol`.'],
    ['two keyword arguments of one key', null, () => node('Function', { args: [node('Arg', { id: '@a', kind: '@keyword', key: '@k' }), node('Arg', { id: '@b', kind: '@optKeyword', key: '@k' })], expr: lit(1) }), 'At `args[1]`: Cannot declare the keyword argument `k` twice.'],
    ['a record for an argument', null, () => node('Function', { args: [{ id: '@a', kind: '@required' }], expr: lit(1) }), 'At `args[0]`: Expected a Flan AST node; got a value of class `Record`.'],
    ['a `VarDef` for an argument', null, () => node('Function', { args: [node('VarDef', { id: '@a', expr: lit(1) })], expr: lit(1) }), 'At `args[0]`: Expected an `Arg`; got a `VarDef`.'],
    ['an argument guard that is not a `VarRef`', null, () => node('Function', { args: [node('Arg', { id: '@a', kind: '@required', guard: lit(1) })], expr: lit(1) }), 'At `args[0].guard`: Expected a `VarRef`; got a `Literal`.'],
    ['a `VarDef` guard that is not a `VarRef`', null, () => node('VarDef', { id: '@x', guard: lit(1), expr: lit(1) }), 'At `guard`: Expected a `VarRef`; got a `Literal`.'],
    ['a `VoidGuard` as a `VarDef` guard', null, () => node('VarDef', { id: '@x', guard: node('VoidGuard', {}), expr: lit(1) }), 'At `guard`: Expected a `VarRef`; got a `VoidGuard`.'],
    ['a `VarDef` using its own name in its `guard`', null, () => node('Program', { body: node('Block', { vars: [node('VarDef', { id: '@G', guard: ref('G'), expr: lit(1) })], statements: [], result: ref('G') }) }), 'At `body.vars[0].guard`: Cannot use `G` in its own declaration.'],
    ['a result guard of another type', null, () => node('Function', { args: [], resultGuard: lit(1), expr: lit(1) }), 'At `resultGuard`: Expected a `VarRef`, an `OptionalGuard`, or a `VoidGuard`; got a `Literal`.'],
    ['an `OptionalGuard` as an argument guard', null, () => node('Function', { args: [node('Arg', { id: '@a', kind: '@required', guard: node('OptionalGuard', { guard: ref('Int') }) })], expr: lit(1) }), 'At `args[0].guard`: Expected a `VarRef`; got an `OptionalGuard`.'],
    ['an `OptionalGuard` as a `VarDef` guard', null, () => node('VarDef', { id: '@x', guard: node('OptionalGuard', { guard: ref('Int') }), expr: lit(1) }), 'At `guard`: Expected a `VarRef`; got an `OptionalGuard`.'],
    ['an `OptionalGuard` in expression position', null, () => node('If', { test: node('OptionalGuard', { guard: ref('Int') }), then: lit(1) }), 'At `test`: Expected an expression; got an `OptionalGuard`.'],
    ['an `OptionalGuard` with no `guard`', null, () => node('Function', { args: [], resultGuard: node('OptionalGuard', {}), expr: lit(1) }), 'At `resultGuard`: Missing field `guard` of an `OptionalGuard`.'],
    ['an `OptionalGuard` of a `VoidGuard`', null, () => node('Function', { args: [], resultGuard: node('OptionalGuard', { guard: node('VoidGuard', {}) }), expr: lit(1) }), 'At `resultGuard.guard`: Expected a `VarRef`; got a `VoidGuard`.'],
    ['an `OptionalGuard` of an `OptionalGuard`', null, () => node('Function', { args: [], resultGuard: node('OptionalGuard', { guard: node('OptionalGuard', { guard: ref('Int') }) }), expr: lit(1) }), 'At `resultGuard.guard`: Expected a `VarRef`; got an `OptionalGuard`.'],
    ['an `OptionalGuard` of an instance variable', null, () => node('Program', { body: node('Block', { funcs: [node('Class', { id: '@P', superclass: ref('Object'), instanceVars: [node('ClassVar', { id: '@x', opt: true })], instanceConstructor: ctorNode(), instanceMethods: [node('Function', { name: '@m', args: [], resultGuard: node('OptionalGuard', { guard: ref('x') }), expr: lit(1) })], staticConstructor: staticNode() })], statements: [] }) }), 'At `body.funcs[0].instanceMethods[0].resultGuard.guard`: Cannot use instance variable `x` in a method\'s guard.'],
    ['a `GuardCheck` with no `guard`', null, () => node('GuardCheck', { expr: lit(1) }), 'At the root: Missing field `guard` of a `GuardCheck`.'],
    ['a `GuardCheck` with a guard of another type', null, () => node('GuardCheck', { expr: lit(1), guard: lit(1) }), 'At `guard`: Expected a `VarRef` or an `OptionalGuard`; got a `Literal`.'],
    ['a `GuardCheck` with a `VoidGuard`', null, () => node('GuardCheck', { expr: lit(1), guard: node('VoidGuard', {}) }), 'At `guard`: Expected a `VarRef` or an `OptionalGuard`; got a `VoidGuard`.'],
    ['a `GuardCheck` of a `VarSet`', null, () => node('GuardCheck', { expr: node('VarSet', { id: '@x', expr: lit(1) }), guard: ref('Int') }), 'At `expr`: Expected an expression; got a `VarSet`.'],
    ['a `VarDef` using its own name in a `GuardCheck`', null, () => node('Program', { body: node('Block', { vars: [node('VarDef', { id: '@G', expr: node('GuardCheck', { expr: ref('G'), guard: ref('Int') }) })], statements: [], result: ref('G') }) }), 'At `body.vars[0].expr.expr`: Cannot use `G` in its own declaration.'],
    ['a `VarDef` using its own name in a `GuardCheck`\'s guard', null, () => node('Program', { body: node('Block', { vars: [node('VarDef', { id: '@G', expr: node('GuardCheck', { expr: lit(1), guard: node('OptionalGuard', { guard: ref('G') }) }) })], statements: [], result: ref('G') }) }), 'At `body.vars[0].expr.guard.guard`: Cannot use `G` in its own declaration.'],
    ['a constructor with an `OptionalGuard` result guard', null, () => node('Class', { id: '@P', superclass: ref('Object'), instanceConstructor: node('Function', { args: [], resultGuard: node('OptionalGuard', { guard: ref('Int') }), expr: node('Block', { statements: [] }) }), staticConstructor: staticNode() }), 'At `instanceConstructor.resultGuard`: Expected no such field (a constructor has no result guard); got a value of class `Pickle`.'],
    ['a `VoidGuard` as an argument guard', null, () => node('Function', { args: [node('Arg', { id: '@a', kind: '@required', guard: node('VoidGuard', {}) })], expr: lit(1) }), 'At `args[0].guard`: Expected a `VarRef`; got a `VoidGuard`.'],
    ['a `VoidGuard` in expression position', null, () => node('If', { test: node('VoidGuard', {}), then: lit(1) }), 'At `test`: Expected an expression; got a `VoidGuard`.'],
    ['a `:: void` function with an expression body', null, () => node('Function', { args: [], resultGuard: node('VoidGuard', {}), expr: lit(1) }), 'At `expr`: Cannot give a result in this function.'],
    ['a `:: void` function with a block result', null, () => node('Function', { args: [], resultGuard: node('VoidGuard', {}), expr: node('Block', { statements: [], result: lit(1) }) }), 'At `expr.result`: Cannot give a result in this function.'],
    ['a `:: void` function with a `return` value', null, () => node('Function', { args: [], resultGuard: node('VoidGuard', {}), expr: node('Block', { breakerId: varId('@return'), statements: [], result: node('Block', { statements: [call(refTo(varId('@return')), '@break', [lit(1)])] }) }) }), 'At `expr.result.statements[0]`: Cannot return a value from this function.'],
    ['a `:: void` function with its `return`\'s breaker as a value', null, () => node('Function', { args: [], resultGuard: node('VoidGuard', {}), resultOpt: true, expr: node('Block', { breakerId: varId('@return'), statements: [refTo(varId('@return'))] }) }), 'At `expr.statements[0]`: Cannot use the breaker of a `return` except to call its `break`.'],
    ['a `:: void` function missing `resultOpt`', null, () => node('Function', { args: [], resultGuard: node('VoidGuard', {}), expr: node('Block', { statements: [] }) }), 'At the root: Missing field `resultOpt` of a `Function`.'],
    ['a constructor with a `VoidGuard` result guard', null, () => node('Class', { id: '@P', superclass: ref('Object'), instanceConstructor: node('Function', { args: [], resultGuard: node('VoidGuard', {}), expr: node('Block', { statements: [] }), resultOpt: true }), staticConstructor: staticNode() }), 'At `instanceConstructor.resultGuard`: Expected no such field (a constructor has no result guard); got a value of class `Pickle`.'],
    ['a constructor with a result guard', null, () => node('Class', { id: '@P', superclass: ref('Object'), instanceConstructor: node('Function', { args: [], resultGuard: ref('Int'), expr: lit(1) }), staticConstructor: staticNode() }), 'At `instanceConstructor.resultGuard`: Expected no such field (a constructor has no result guard); got a value of class `Pickle`.'],
    ['a static constructor with a result guard', null, () => node('Class', { id: '@P', superclass: ref('Object'), instanceConstructor: ctorNode(), staticConstructor: node('Function', { args: [], resultGuard: ref('Int'), expr: lit(1) }) }), 'At `staticConstructor.resultGuard`: Expected no such field (a static constructor has no result guard); got a value of class `Pickle`.'],
    ['a guarded catch name', null, () => node('Try', { body: lit(1), catchArg: node('Arg', { id: '@e', kind: '@required', guard: ref('Error') }), handler: lit(1) }), 'At `catchArg.guard`: Expected no such field (a `catchArg` has no guard); got a value of class `Pickle`.'],
    ['a catch name of another kind', null, () => node('Try', { body: lit(1), catchArg: node('Arg', { id: '@e', kind: '@opt' }), handler: lit(1) }), 'At `catchArg`: Expected an `Arg` of kind `@required` with an `id` and no `doc`; got one of kind `@opt`.'],
    ['a catch name with no handler', null, () => node('Try', { body: lit(1), catchArg: node('Arg', { id: '@e', kind: '@required' }), finally: lit(1) }), 'At the root: Missing field `handler` of a `Try`.'],
    ['an `Arg` for a class\'s variable', null, () => node('Class', { id: '@P', superclass: ref('Object'), instanceVars: [node('Arg', { id: '@x', kind: '@required' })], instanceConstructor: ctorNode(), staticConstructor: staticNode() }), 'At `instanceVars[0]`: Expected a `ClassVar`; got an `Arg`.'],
    ['unpaired keywords', null, () => node('Message', { name: '@op ()', args: [], keywords: ['@k'] }), 'At `keywords`: Expected keyword pairs (an even number of elements); got 1.'],
    ['a keyword given twice', null, () => node('Message', { name: '@op ()', args: [], keywords: ['@k', lit(1), '@k', lit(2)] }), 'At `keywords[2]`: Cannot give the keyword argument `k` twice.'],
    ['too few operands', null, () => node('VoidWrangler', { operands: [lit(1)] }), 'At `operands`: Expected at least two operands; got 1.'],
    ['a bad span', null, () => node('VarRef', { id: '@x', span: { start: -1 } }), 'At `span.start`: Expected a non-negative `int`; got a value of class `Int`.'],
    ['a span count past 2^53 - 1', null, () => node('VarRef', { id: '@x', span: { length: new FabricInt(2n ** 53n) } }), 'At `span.length`: `length` too large: more than 9007199254740991.'],
    ['a span with an unknown field', null, () => node('VarRef', { id: '@x', span: { line: 1 } }), 'At `span`: Unexpected field `line` in a span.'],
    ['a class-side reference outside a class', null, () => node('Program', { body: call(refTo(varId('@class')), '@"get k"', []) }), 'At `body`: Cannot use `class.<name>` outside a class\'s body.'],
    ['an instance variable with an `expr`', null, () => node('Class', { id: '@P', superclass: ref('Object'), instanceVars: [node('ClassVar', { id: '@x', expr: lit(1) })], instanceConstructor: ctorNode(), staticConstructor: staticNode() }), 'At `instanceVars[0]`: Unexpected field `expr` in a `ClassVar`.'],
    ['a static variable with an `expr`', null, () => node('Class', { id: '@P', superclass: ref('Object'), instanceConstructor: ctorNode(), staticVars: [node('ClassVar', { id: '@k', expr: lit(1) })], staticConstructor: staticNode() }), 'At `staticVars[0]`: Unexpected field `expr` in a `ClassVar`.'],
    ['an unnamed class in `funcs`', null, () => node('Block', { funcs: [node('Class', { superclass: ref('Object'), instanceConstructor: ctorNode(), staticConstructor: staticNode() })], statements: [] }), 'At `funcs[0]`: Expected a `Class` with an `id`; got one without.'],
    ['a `final` method name of no method', null, () => node('Class', { id: '@P', superclass: ref('Object'), instanceConstructor: ctorNode(), finalMethodNames: ['@m'], staticConstructor: staticNode() }), 'At `finalMethodNames[0]`: Expected a non-empty `array` of `symbol`s, each the name of one of the class\'s methods of that side, no name twice (or no such field); got a value of class `Symbol`.'],
    ['a member class among the helper functions', null, () => node('Class', { id: '@P', superclass: ref('Object'), instanceConstructor: ctorNode(), instanceFuncs: [node('Class', { id: '@I', superclass: ref('Object'), instanceConstructor: ctorNode(), staticConstructor: staticNode() })], staticConstructor: staticNode() }), 'At `instanceFuncs[0]`: Expected a `Function` with an `id`; got a `Class`.'],
    ['a member class\'s slot which may hold `void`', null, () => node('Class', { id: '@P', superclass: ref('Object'), instanceVars: [node('ClassVar', { id: '@I', memberClass: true, opt: true })], instanceConstructor: ctorNode(), staticConstructor: staticNode() }), 'At `instanceVars[0].memberClass`: Expected no such field with `opt` or `mutable` (a member class\'s slot is neither); got `true`.'],
    ['a class variable with a non-`VarRef` guard', null, () => node('Class', { id: '@P', superclass: ref('Object'), instanceVars: [node('ClassVar', { id: '@x', guard: lit(1) })], instanceConstructor: ctorNode(), staticConstructor: staticNode() }), 'At `instanceVars[0].guard`: Expected a `VarRef`; got a `Literal`.'],
    ['a class variable with a `VoidGuard`', null, () => node('Class', { id: '@P', superclass: ref('Object'), instanceVars: [node('ClassVar', { id: '@x', guard: node('VoidGuard', {}) })], instanceConstructor: ctorNode(), staticConstructor: staticNode() }), 'At `instanceVars[0].guard`: Expected a `VarRef`; got a `VoidGuard`.'],
    ['a member class\'s slot with a guard', null, () => node('Class', { id: '@P', superclass: ref('Object'), instanceVars: [node('ClassVar', { id: '@I', memberClass: true, guard: ref('Int') })], instanceConstructor: ctorNode(), staticConstructor: staticNode() }), 'At `instanceVars[0].guard`: Expected no such field (a member class\'s slot has no guard); got a value of class `Pickle`.'],
    ['a class with no `superclass`', null, () => node('Class', { id: '@P', instanceConstructor: ctorNode(), staticConstructor: staticNode() }), 'At the root: Missing field `superclass` of a `Class`.'],
    ['a class with no `instanceConstructor`', null, () => node('Class', { id: '@P', superclass: ref('Object'), staticConstructor: staticNode() }), 'At the root: Missing field `instanceConstructor` of a `Class`.'],
    ['a class with no `staticConstructor`', null, () => node('Class', { id: '@P', superclass: ref('Object'), instanceConstructor: ctorNode() }), 'At the root: Missing field `staticConstructor` of a `Class`.'],
    ['a static constructor with arguments', null, () => node('Class', { id: '@P', superclass: ref('Object'), instanceConstructor: ctorNode(), staticConstructor: node('Function', { args: [node('Arg', { id: '@a', kind: '@required' })], expr: lit(1) }) }), 'At `staticConstructor.args`: Expected an empty `array` (a static constructor has no arguments); got a value of class `Array`.'],
    ['a literal holding an `iota`', null, () => node('Literal', { value: [1, new IotaFactory().makeIota()] }), 'At `value[1]`: A `Literal` cannot hold a value of class `Iota`.'],
    ['a literal holding an `iota` in a message\'s argument', null, () => node('Literal', { value: msg([1, [new IotaFactory().makeIota()]], {}) }), 'At `value.args[1][0]`: A `Literal` cannot hold a value of class `Iota`.'],
    ['a literal holding an `iota` in a message\'s keyword argument', null, () => node('Literal', { value: msg([1], { k: new IotaFactory().makeIota() }) }), 'At `value.keywords.k`: A `Literal` cannot hold a value of class `Iota`.'],
    ['a literal holding an `iota` at a key which is not graphic', null, () => node('Literal', { value: { 'a\n\u{d800}': new IotaFactory().makeIota() } }), 'At `value.a\\n\\u{d800}`: A `Literal` cannot hold a value of class `Iota`.']
  ])('reports %s', (label_unused, base, make, message) => {
    const value = (base === null) ? make() : make(base);

    if (message === null) {
      expect(() => FlanAst.fromValue(value)).toThrow(FlanAstError);
    } else {
      expect(errorOf(value)).toBe(message);
    }
  });

  test('reports the first problem in depth-first field order', () => {
    const tree = call(node('VarRef', { id: 1 }), '@m',
      [node('VarRef', { id: 2 })]);

    expect(errorOf(tree)).toBe(
      'At `target.id`: Expected a `symbol` or a `VarId`; got a value of class '
      + '`Int`.');
  });

  test('holds a literal\'s value as data, AST or not', () => {
    const inner = node('Nope', {});

    expect(/** @type {*} */ (FlanAst.fromValue(lit(inner))).value).toBe(inner);
  });
});

describe('stated results which are not used', () => {
  const ifWith = (result) => node('If', {
    test: ref('c'), then: node('Block', { statements: [], result })
  });

  test('reports a `=>` of an `if` statement, with its path', () => {
    const tree = node('Program', {
      body: node('Block', { statements: [ifWith(lit(1))] })
    });

    expect(errorOf(tree, (x) => FlanAst.programFromValue(x))).toBe(
      'At `body.statements[0].then.result`: Cannot use a `=>` statement in '
      + 'an `if` whose value is not used.');
  });

  test('reports a `break` with a value out of a `block` statement', () => {
    const brk = call(refTo(varId('@breaker', '@k')), '@break', [lit(1)]);
    const tree = node('Block', {
      statements: [node('Block', { breakerId: varId('@breaker', '@k'), statements: [brk] })]
    });

    expect(errorOf(tree)).toBe(
      'At `statements[0].statements[0]`: Cannot `break k` with a value out of '
      + '`block k`, whose value is not used.');
  });

  test('reads an `if` whose value is used', () => {
    expect(FlanAst.expressionFromValue(ifWith(lit(1))).kind).toBe('if');
  });
});

describe('a result which may produce `void`, as `resultOpt`', () => {
  test('reads a block\'s and a function\'s, as `=> ?` parses them', () => {
    for (const text of ['{ => ?x }', 'fn () => ?x', 'fn () { => x }']) {
      const ast  = FlanParser.parseExpression(text);
      const read = FlanAst.fromValue(
        Fval1Parser.parseOne(Fval1Stringifier.stringify(ast)));

      expect(read.equals(ast)).toBe(true);
    }

    const block = node('Block',
      { statements: [], result: lit(1), resultOpt: true });

    expect(/** @type {*} */ (FlanAst.fromValue(block)).resultOpt).toBe(true);
    expect(/** @type {*} */ (FlanAst.fromValue(
      node('Function', { args: [], expr: lit(1), resultOpt: true })))
      .resultOpt).toBe(true);
  });

  test('throws for it on a block with no result', () => {
    expect(errorOf(node('Block', { statements: [], resultOpt: true })))
      .toMatch(/resultOpt/);
  });
});

describe('FlanAst.expressionFromValue()', () => {
  test('reads an expression', () => {
    expect(FlanAst.expressionFromValue(lit(1)).kind).toBe('literal');
  });

  test('throws for a root which is not an expression', () => {
    expect(errorOf(node('VarSet', { id: '@x', expr: lit(1) }),
      (x) => FlanAst.expressionFromValue(x)))
      .toBe('At the root: Expected an expression; got a `VarSet`.');
  });
});

describe('doc comments\' text, as `doc` fields', () => {
  test('reads back a parsed program\'s, with `docs: true`', () => {
    const ast  = FlanParser.parseProgram(
      '---\nF.\n---\n\n---\nX.\n---\nconst x = 1\n'
      + '---\nG.\n\n* args:\n  * a: A.\n* returns: R.\n---\nfn g(a) => a\n'
      + '=> g(x)', 'p',
      { docs: true });
    const read = FlanAst.programFromValue(Fval1Parser.parseOne(
      Fval1Stringifier.stringify(ast)));

    expect(read.equals(ast)).toBe(true);
    expect(read.doc).toBe('F.\n');

    const body = /** @type {*} */ (read.body);

    expect(body.vars[0].doc).toBe('X.\n');
    expect(body.funcs[0].doc).toBe('G.\n');
    expect(body.funcs[0].resultDoc).toBe('R.\n');
    expect(body.funcs[0].args[0].doc).toBe('A.\n');
  });

  test('keeps them through `FlanAst.withoutSpans()`', () => {
    const ast = FlanParser.parseProgram('---\nF.\n---\n\n---\nX.\n---\n'
      + 'const x = 1\n=> x', 'p', { docs: true });
    const bare = /** @type {*} */ (FlanAst.withoutSpans(ast));

    expect(bare.doc).toBe('F.\n');
    expect(bare.body.vars[0].doc).toBe('X.\n');
  });

  test.each`
    label               | value                                                                  | message
    ${'a `Program`\'s'} | ${node('Program', { body: lit(1), doc: '@x' })}                        | ${'At `doc`: Expected a `string`; got a value of class `Symbol`.'}
    ${'a `VarDef`\'s'}  | ${node('VarDef', { id: '@a', expr: lit(1), doc: 1 })}                 | ${'At `doc`: Expected a `string`; got a value of class `Int`.'}
    ${'a `Function`\'s'} | ${node('Function', { args: [], expr: lit(1), doc: true })}          | ${'At `doc`: Expected a `string`; got `true`.'}
    ${'a `Function`\'s `resultDoc`'} | ${node('Function', { args: [], expr: lit(1), resultDoc: 1 })} | ${'At `resultDoc`: Expected a `string`; got a value of class `Int`.'}
    ${'an argument\'s'} | ${node('Function', { args: [node('Arg', { kind: '@required', id: '@a', doc: '@d' })], expr: lit(1) })} | ${'At `args[0].doc`: Expected a `string`; got a value of class `Symbol`.'}
  `('throws for $label which is not a `string`', ({ value, message }) => {
    expect(errorOf(value)).toBe(message);
  });
});
