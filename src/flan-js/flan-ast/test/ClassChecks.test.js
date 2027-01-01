import { FabricArray, FabricInt } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { Arg } from '#x/Arg';
import { Block } from '#x/Block';
import { Call } from '#x/Call';
import { Class } from '#x/Class';
import { ClassChecks } from '#x/ClassChecks';
import { ClassVar } from '#x/ClassVar';
import { Function as FunctionNode } from '#x/Function';
import { If } from '#x/If';
import { Intrinsics } from '#x/Intrinsics';
import { Literal } from '#x/Literal';
import { Loop } from '#x/Loop';
import { StaticRef } from '#x/StaticRef';
import { Super } from '#x/Super';
import { SuperConstruct } from '#x/SuperConstruct';
import { Throw } from '#x/Throw';
import { VarDef } from '#x/VarDef';
import { VarRef } from '#x/VarRef';
import { VarSet } from '#x/VarSet';

// Small builders for hand-made trees.
const ref   = (/** @type {string} */ name) => VarRef.of(name);
const lit   = (/** @type {number} */ v) =>
  Literal.of(new FabricInt(BigInt(v)));
const set   = (/** @type {string} */ name, /** @type {*} */ expr) =>
  VarSet.of(name, expr);
const block = (/** @type {Array<*>} */ statements, /** @type {*} */ result
  = null) => Block.of(statements, result);
const arg   = (/** @type {string} */ name,
    /** @type {import('#x/Arg').ArgKind} */ kind = 'required') =>
  Arg.of(name, kind);
// A class's variable, from the fields of its `ClassVar`.
const cvar  = (/** @type {*} */ v) => ClassVar.of(v.id, v);
const ctor  = (/** @type {Array<*>} */ argDecls, /** @type {*} */ body) =>
  FunctionNode.of(null, argDecls, body);
const named = (/** @type {string} */ name, /** @type {*} */ body) =>
  FunctionNode.methodOf(name, [], body);
const func  = (/** @type {string} */ name, /** @type {*} */ body) =>
  FunctionNode.of(name, [], body);
// `super(<args>)`, its arguments an array: a literal one when they are
// none, else as `intrinsics.array(...)` makes one.
const superOf = (/** @type {Array<*>} */ args) => SuperConstruct.of(
  (args.length === 0)
    ? Literal.of(new FabricArray([]))
    : Call.of(Intrinsics.of(), 'array', args));

/**
 * Makes a class's instance variables and constructor as the parser does
 * from text: a constructor's argument named like an instance variable is
 * renamed, and assigns the variable first thing; then each variable given
 * with an initializer (`expr`) is assigned by it, in order; a constructor
 * which calls no `super(...)` calls `super()` after them; and with no
 * constructor, the constructor takes any arguments, and passes them all to
 * `super(...)` after them.
 *
 * @param {Array<*>} vars The variables, each with an optional `expr`.
 * @param {*} construct The constructor, or `null` for none.
 * @returns {[Array<*>, *]} The variables without `expr`, and the
 *   constructor.
 */
const desugared = (vars, construct) => {
  const names = new Set(vars.map((v) => v.id));
  const sets  = vars.filter((v) => v.expr !== undefined)
    .map((v) => set(v.id, v.expr));
  const bare  = vars.map(({ expr: expr_unused, ...v }) => cvar(v));
  const inits = (/** @type {Array<*>} */ argDecls,
      /** @type {Array<*>} */ first, /** @type {*} */ body) => {
    const all = [...first, ...sets];

    return ctor(argDecls, (all.length === 0) ? body : block(all, body));
  };

  if (construct === null) {
    const pass = SuperConstruct.of(ref('new args'), null, ref('new keywords'));

    return [bare, inits(
      [arg('new args', 'rest'), arg('new keywords', 'keywordRest')], [],
      block([pass]))];
  }

  /** @type {Array<*>} */
  const first    = [];
  const argDecls = construct.args.map((/** @type {*} */ a) => {
    if (!names.has(a.id)) {
      return a;
    }

    const opt = (a.argKind === 'opt') || (a.argKind === 'optKeyword');

    first.push(VarSet.of(a.id, ref(`arg ${a.id}`), null, opt));

    return Arg.of(`arg ${a.id}`, a.argKind, { key: a.key });
  });

  return [bare, inits(argDecls, first,
    ClassChecks.callsSuper(construct)
      ? construct.expr
      : block([superOf([])], construct.expr))];
};

const cls   = (/** @type {Array<*>} */ vars, /** @type {*} */ construct,
    methods = [], funcs = []) =>
  Class.of('C', ...desugared(vars, construct), methods, funcs, null, false,
    null, null, ref('Object'));

/**
 * Gets the message of the first problem in a tree.
 *
 * @param {*} root The tree.
 * @returns {?string} The message, or `null` for none.
 */
const messageOf = (/** @type {*} */ root) =>
  ClassChecks.firstOf(root)?.message ?? null;

describe('ClassChecks.firstOf()', () => {
  test('needs a node', () => {
    expect(() => ClassChecks.firstOf(/** @type {*} */ (1)))
      .toThrow(FlanArgError);
  });

  test('passes a class whose constructor assigns on every path', () => {
    const body = block([If.of(ref('a'),
      block([set('x', lit(1))]), block([set('x', lit(2))]))]);

    expect(messageOf(cls([{ id: 'x' }], ctor([arg('a')], body))))
      .toBeNull();
  });

  test('passes a constructor argument which is an instance variable', () => {
    expect(messageOf(cls([{ id: 'x' }], ctor([arg('x')], block([])))))
      .toBeNull();
  });

  test('passes a throwing path which assigns nothing', () => {
    const body = block([
      If.of(ref('a'), block([Throw.of(lit(1))]),
        block([set('x', lit(1))]))
    ]);

    expect(messageOf(cls([{ id: 'x' }], ctor([arg('a')], body))))
      .toBeNull();
  });

  test.each([
    ['a path not assigning',
      cls([{ id: 'x' }], ctor([arg('a')],
        block([If.of(ref('a'), block([set('x', lit(1))]), null)]))),
      /not assigned on every path/],
    ['no constructor', cls([{ id: 'x' }], null), /no constructor assigns/],
    ['two assignments',
      cls([{ id: 'x' }], ctor([], block([set('x', lit(1)),
        set('x', lit(2))]))), /twice/],
    ['an assignment in a loop',
      cls([{ id: 'x' }], ctor([], block([Loop.of(block([set('x', lit(1))]))]))),
      /here: a constructor assigns/],
    ['a read too early',
      cls([{ id: 'x' }, { id: 'y' }], ctor([],
        block([set('y', ref('x')), set('x', lit(1))]))), /`x` before/],
    ['an initializer using a later variable',
      cls([{ id: 'y', expr: ref('x') }, { id: 'x', expr: lit(1) }], null),
      /`x` before it is assigned/],
    ['an initializer and a constructor argument alike',
      cls([{ id: 'x', expr: lit(1) }], ctor([arg('x')], block([]))),
      /`x` twice/],
    ['a variable no constructor assigns, with initializers',
      cls([{ id: 'x', expr: lit(1) }, { id: 'y' }], null),
      /`y` has no initializer, and no constructor assigns/],
    ['a method assigning',
      cls([{ id: 'x', expr: lit(1) }], null,
        [named('m', block([set('x', lit(2))]))]), /outside the constructor/],
    ['a method named like an instance variable',
      cls([{ id: 'x', expr: lit(1) }], null, [named('x', lit(1))]),
      /like an instance variable/],
    ['a universal method\'s name',
      cls([], null, [named('iota', lit(1))]), /every object has/],
    ['an optional argument for a required variable (an assignment with `?`)',
      cls([{ id: 'x' }], ctor([arg('x', 'opt')], block([]))),
      /Cannot assign with `\?` to `x`/],
    ['an argument named like an instance variable (as only an AST can have)',
      Class.of('C', [cvar({ id: 'x' })], ctor([arg('x')], block([
        superOf([])])),
      [], [], null, false, null, null, ref('Object')),
      /Cannot declare `x` in the constructor/],
    ['a variable with an initializer assigned again',
      cls([{ id: 'x', expr: lit(1) }], ctor([], block([set('x', lit(2))]))),
      /`x` twice/]
  ])('finds %s', (label_unused, root, message) => {
    expect(messageOf(root)).toMatch(message);
  });

  // A method with arguments, for the getter and operator rules.
  const method = (/** @type {string} */ name,
      /** @type {Array<*>} */ argDecls) =>
    FunctionNode.methodOf(name, argDecls, lit(1));

  test.each([
    ['a getter', method('get size', [])],
    ['a binary operator\'s method', method('op *', [arg('k')])],
    ['an optional-argument binary operator\'s method',
      method('op *', [arg('k', 'opt')])],
    ['`op +` as a prefix operator', method('op +', [])],
    ['`op -` as a binary operator', method('op -', [arg('o')])],
    ['`op ~`', method('op ~', [])],
    ['`op !`', method('op !', [])],
    ['`op as`', method('op as', [arg('c')])],
    ['`op []` with two arguments', method('op []', [arg('a'), arg('b')])],
    ['`op ()` with a rest argument', method('op ()', [arg('r', 'rest')])],
    ['a name which is not an identifier', method('a b', [])]
  ])('passes %s', (label_unused, m) => {
    expect(messageOf(cls([], null, [m]))).toBeNull();
  });

  test.each([
    ['a getter with an argument', method('get size', [arg('z')]),
      'Cannot define getter `"get size"` with arguments: a getter call '
        + 'passes none.'],
    ['a class\'s own `op new`', method('op new', []),
      'Cannot define method `"op new"`: it is a class\'s own method, not an '
        + 'object\'s.'],
    ['a class\'s own `op as from`', method('op as from', [arg('v')]),
      'Cannot define method `"op as from"`: it is a class\'s own method, not '
        + 'an object\'s.'],
    ['a class\'s own `op instanceof from`',
      method('op instanceof from', [arg('v')]),
      'Cannot define method `"op instanceof from"`: it is a class\'s own '
        + 'method, not an object\'s.'],
    ['an `op` name no operator calls', method('op !=', [arg('o')]),
      'Cannot define method `"op !="`: no operator a class may define for '
        + 'its objects calls it.'],
    ['a universal getter\'s full name', method('get class', []),
      'Cannot define method `"get class"`: every object has a method of '
        + 'that name.'],
    ['a universal comparison', method('op ==', [arg('o')]),
      'Cannot define method `"op =="`: every object has a method of that '
        + 'name.'],
    ['a binary operator with none', method('op *', []),
      'Cannot define method `"op *"` with these arguments: its operator '
        + 'passes 1 argument, positionally.'],
    ['a binary operator with a keyword',
      method('op *', [Arg.of('k', 'keyword', { key: 'k' })]),
      'Cannot define method `"op *"` with these arguments: its operator '
        + 'passes 1 argument, positionally.'],
    ['`op ~` with one', method('op ~', [arg('a')]),
      'Cannot define method `"op ~"` with these arguments: its operator '
        + 'passes none.'],
    ['`op !` with one', method('op !', [arg('a')]),
      'Cannot define method `"op !"` with these arguments: its operator '
        + 'passes none.'],
    ['`op +` with two', method('op +', [arg('a'), arg('b')]),
      'Cannot define method `"op +"` with these arguments: its operator '
        + 'passes none or 1 argument, positionally.']
  ])('finds %s', (label_unused, m, message) => {
    expect(messageOf(cls([], null, [m]))).toBe(message);
  });

  test('gives the path to the problem', () => {
    const root  = Block.of([], null, null, null, [], [
      cls([{ id: 'x', expr: lit(1) }], null,
        [named('m', block([set('x', lit(2))]))])
    ]);
    const found = ClassChecks.firstOf(root);

    expect(found?.path)
      .toStrictEqual(
        ['funcs', 0, 'instanceMethods', 0, 'expr', 'statements', 0]);
  });
});

describe('ClassChecks.firstOf(), of static members', () => {
  /**
   * Makes a class with static members.
   *
   * @param {*} statics The static members.
   * @param {Array<*>} [vars] The instance variables.
   * @param {Array<*>} [methods] The methods.
   * @param {Array<*>} [funcs] The helper functions.
   * @returns {Class} The class.
   */
  const sCls = (statics, vars = [], methods = [], funcs = []) =>
    Class.of('C', ...desugared(vars, null), methods, funcs, null, false,
      null,
      { ...statics, staticVars: (statics.staticVars ?? []).map(cvar) },
      ref('Object'));
  const sMethod = (/** @type {string} */ name, /** @type {Array<*>} */ argDecls,
      /** @type {*} */ body = lit(1)) =>
    FunctionNode.methodOf(name, argDecls, body);

  /**
   * Makes the static members for static variables each with an initializer,
   * which the static constructor assigns, in order, before any more of it.
   *
   * @param {Array<[string, *]>} pairs Each variable's name and initializer.
   * @param {*} [rest] The other static members.
   * @param {Array<*>} [more] More statements of the static constructor.
   * @returns {*} The static members.
   */
  const withVars = (pairs, rest = {}, more = []) => ({
    staticVars:        pairs.map(([id]) => ({ id })),
    staticConstructor: ctor([],
      block([...pairs.map(([name, expr]) => set(name, expr)), ...more])),
    ...rest
  });

  test('passes a class whose static code names its own side', () => {
    expect(messageOf(sCls(withVars([['a', lit(1)], ['b', ref('a')]], {
      staticMethods: [named('m', ref('b')), named('t', ref(Class.THIS_NAME))],
      staticFuncs:   [func('h', ref('a'))]
    })))).toBeNull();
  });

  test.each([
    ['a static method twice',
      { staticMethods: [named('m', lit(1)), named('m', lit(2))] },
      'Cannot define static method `m` twice.'],
    ['a static method named like a static variable',
      withVars([['m', lit(1)]], { staticMethods: [named('m', lit(1))] }),
      'Cannot name static method `m` like a static variable.'],
    ['a static method every class has',
      { staticMethods: [named('superclass', lit(1))] },
      'Cannot define static method `superclass`: every class has a method '
        + 'of that name.'],
    ['`op new`',
      { staticMethods: [sMethod('op new', [])] },
      'Cannot define static method `"op new"`: every class has a method '
        + 'of that name.'],
    ['an `op` name no operator calls',
      { staticMethods: [sMethod('op nope', [])] },
      'Cannot define static method `"op nope"`: no operator a class may '
        + 'define for itself calls it.'],
    ['`op as from` with none',
      { staticMethods: [sMethod('op as from', [])] },
      'Cannot define static method `"op as from"` with these arguments: '
        + 'its operator passes 1 argument, positionally.'],
    ['a getter with arguments',
      { staticMethods: [sMethod('get g', [arg('a')])] },
      'Cannot define getter `"get g"` with arguments: a getter call passes '
        + 'none.'],
    ['a static variable used before its initializer',
      withVars([['a', ref('b')], ['b', lit(1)]]),
      'Cannot use static variable `b` before it is assigned.'],
    ['a static variable used in its own initializer',
      withVars([['a', ref('a')]]),
      'Cannot use static variable `a` before it is assigned.'],
    ['a static variable assigned outside a static block',
      withVars([['a', lit(1)]],
        { staticMethods: [named('m', block([set('a', lit(2))]))] }),
      'Cannot assign to static variable `a` outside a static block.'],
    ['a static variable no static block assigns',
      { staticVars: [{ id: 'a' }] },
      'Static variable `a` has no initializer, and no static block assigns '
        + 'it.'],
    ['a static variable the static constructor never assigns',
      withVars([['a', lit(1)]], { staticVars: [{ id: 'a' }, { id: 'b' }] }),
      'Static variable `b` has no initializer, and no static block assigns '
        + 'it.'],
    ['a static variable assigned on some paths',
      withVars([], { staticVars: [{ id: 'a' }] },
        [If.of(ref('t'), block([set('a', lit(1))]), null)]),
      'Static variable `a` is not assigned on every path through the static '
        + 'block.'],
    ['a static variable assigned twice',
      withVars([['a', lit(1)]], {}, [block([set('a', lit(2))])]),
      'Cannot assign static variable `a` twice.'],
    ['a static variable assigned in a loop',
      withVars([], { staticVars: [{ id: 'a' }] },
        [Loop.of(block([set('a', lit(1))]))]),
      'Cannot assign static variable `a` here: a static block assigns one '
        + 'only in a statement of its body, or of a block of an `if` there.'],
    ['a static variable assigned in a function',
      withVars([], { staticVars: [{ id: 'a' }] },
        [func('f', block([set('a', lit(1))])), set('a', lit(2))]),
      'Cannot assign static variable `a` here: a static block assigns one '
        + 'only in a statement of its body, or of a block of an `if` there.'],
    ['a static block declaring a static variable\'s name',
      withVars([['a', lit(1)]], {},
        [Block.of([], null, null, null, [VarDef.of('a', lit(2))])]),
      'Cannot declare `a` in a static block: it is a static variable\'s '
        + 'name.']
  ])('finds %s', (label_unused, statics, message) => {
    expect(messageOf(sCls(statics))).toBe(message);
  });

  test('passes `op as from` with one argument', () => {
    expect(messageOf(sCls({
      staticMethods: [sMethod('op as from', [arg('v')])]
    }))).toBeNull();
  });

  test('finds an object\'s code naming the class\'s side', () => {
    const statics = withVars([['k', lit(1)]],
      { staticFuncs: [func('h', lit(1))] });

    expect(messageOf(sCls(statics, [], [named('m', ref('k'))])))
      .toBe('Cannot use static variable `k` outside the class\'s static code.');
    expect(messageOf(sCls(statics, [], [], [func('f', ref('h'))])))
      .toBe('Cannot use static helper function `h` outside the class\'s '
        + 'static code.');
    expect(messageOf(sCls(statics, [{ id: 'x', expr: ref('k') }])))
      .toBe('Cannot use static variable `k` outside the class\'s static code.');
  });

  test('finds the class\'s code naming an object\'s side', () => {
    expect(messageOf(sCls({ staticMethods: [named('m', ref('x'))] },
      [{ id: 'x', expr: lit(1) }])))
      .toBe('Cannot use instance variable `x` in the class\'s static code.');
    expect(messageOf(sCls(withVars([['k', ref('f')]]),
      [], [], [func('f', lit(1))])))
      .toBe('Cannot use helper function `f` in the class\'s static code.');
    expect(messageOf(sCls({ staticMethods: [named('m',
      block([set('x', lit(2))]))] }, [{ id: 'x', expr: lit(1) }])))
      .toBe('Cannot use instance variable `x` in the class\'s static code.');
  });

  describe('references to the class', () => {
    const statics = withVars([['k', lit(1)]], {
      staticFuncs: [func('h', lit(1))],
      staticMethods: [named('s', lit(1)), named('get g', lit(2))] });
    const get     = (/** @type {string} */ target,
        /** @type {string} */ name) => Call.of(ref(target), `get ${name}`, []);
    const call    = (/** @type {string} */ target,
        /** @type {string} */ name, /** @type {Array<*>} */ args = []) =>
      Call.of(ref(target), name, args);
    // What the parser writes for a reference which reaches the class's
    // private state.
    const state   = (/** @type {string} */ target,
        /** @type {string} */ name) => StaticRef.of(ref(target), name);

    test('passes an object\'s code reaching the class\'s side', () => {
      expect(messageOf(sCls(statics, [{ id: 'x', expr: state(Class.CLASS_NAME, 'k') }],
        [named('m', state(Class.CLASS_NAME, 'h')), named('n', call(Class.CLASS_NAME, 's')),
          named('o', get(Class.CLASS_NAME, 'g')),
          named('p', Call.of(state(Class.CLASS_NAME, 'h'), Call.CALL_METHOD, [])),
          named('q', get(Class.CLASS_NAME, 'name'))],
        [func('f', state('C', 'k'))])))
        .toBeNull();
    });

    test('passes the class\'s static code reaching it by name', () => {
      expect(messageOf(sCls({ ...statics,
        staticMethods: [named('t', state('C', 'k'))] })))
        .toBeNull();
    });

    test('passes one its body does not show, as a call of a method the '
        + 'class may inherit', () => {
      expect(messageOf(sCls(statics, [], [named('m', get(Class.CLASS_NAME, 'z'))])))
        .toBeNull();
      expect(messageOf(sCls(statics, [], [named('m', call('C', 'z'))])))
        .toBeNull();
      expect(messageOf(sCls(statics, [], [named('m', call(Class.CLASS_NAME, 'k'))])))
        .toBeNull();
      expect(messageOf(cls([], null, [named('m', get(Class.CLASS_NAME, 'k'))])))
        .toBeNull();
    });

    test('passes a reference by a name a nearer declaration hides', () => {
      const hides = sMethod('m', [arg('C')], call('C', 'z'));

      expect(messageOf(sCls(statics, [], [hides]))).toBeNull();
    });

    test('finds `class` in the class\'s static code', () => {
      expect(messageOf(sCls({ ...statics,
        staticMethods: [named('t', state(Class.CLASS_NAME, 'k'))] })))
        .toBe('Cannot use `class.k` in the class\'s static code.');
    });

    test('finds a getter call through `class` in the class\'s static code, '
        + 'shown as it is written', () => {
      for (const [name, text] of [['g', 'g'], ['name', 'name'],
        ['a b', '"a b"'], ['get g', '"get g"']]) {
        expect(messageOf(sCls({ ...statics,
          staticMethods: [named('t', get(Class.CLASS_NAME, name))] })))
          .toBe(`Cannot use \`class.${text}\` in the class's static code.`);
      }
    });

    test('finds `class` other than as a call\'s target', () => {
      expect(messageOf(sCls(statics, [], [named('m', ref(Class.CLASS_NAME))])))
        .toBe('Cannot use `class` except to begin a class or '
          + '`class.<name>`.');
    });

    test('finds `class` as a variable\'s guard', () => {
      expect(messageOf(cls([{ id: 'x', guard: ref(Class.CLASS_NAME), expr: lit(1) }],
        null)))
        .toBe('Cannot use `class` except to begin a class or '
          + '`class.<name>`.');
    });

    test.each([
      ['a name no static member has', state('C', 'z'),
        'Cannot use `C.z`: class `C` has no static variable, static '
          + 'member class, or static helper function `z`.'],
      ['a getter\'s name, with no such static member', state('C', 'g'),
        'Cannot use `C.g`: class `C` has no static variable, static '
          + 'member class, or static helper function `g`.']
    ])('finds a `StaticRef` of %s', (label_unused, node, message) => {
      expect(messageOf(sCls(statics, [], [named('m', node)]))).toBe(message);
    });

    test('shows a `StaticRef` as a program writes it, and its name as a string literal', () => {
      const odd = Class.of('C\x1b', ...desugared([], null),
        [named('m', state('C\x1b', 'z\u2028'))], [], null, false, null,
        { ...statics, staticVars: (statics.staticVars ?? []).map(cvar) },
        ref('Object'));

      expect(messageOf(odd)).toBe('Cannot use `#ident("C\\e")."z\\u{2028}"`:'
        + ' class `"C\\e"` has no static variable, static member class, or'
        + ' static helper function `"z\\u{2028}"`.');
    });

    test('finds a `StaticRef` of a name for which its class has a getter', () => {
      const withGetter = withVars([['g', lit(1)]], {
        staticMethods: [named('get g', lit(2))] });

      expect(messageOf(sCls(withGetter, [], [named('m', state('C', 'g'))])))
        .toBe('Cannot use `C.g` as the class\'s static state: the class has '
          + 'a getter of that name.');
    });

    test('finds a `StaticRef` outside its class\'s body', () => {
      expect(messageOf(Block.of([state('C', 'k')], null, null, null, [],
        [sCls(statics)])))
        .toBe('Cannot use `C.k` outside its class\'s body.');
    });

    test('finds a static variable named before it is assigned', () => {
      expect(messageOf(sCls(withVars([['a', state('C', 'b')], ['b', lit(1)]]))))
        .toBe('Cannot use static variable `b` before it is assigned.');
    });

    test('passes the static constructor using the class early', () => {
      // A static method called before the class is ready ends the run (a
      // check of the run, not this one's).
      expect(messageOf(sCls(withVars([['a', call('C', 's')],
        ['b', ref(Class.THIS_NAME)]], {
        staticMethods: [named('s', lit(1))] }))))
        .toBeNull();
    });

    test('finds a static helper used before every static variable is '
      + 'assigned', () => {
      expect(messageOf(sCls(withVars([['a', lit(1)], ['c', ref('h')]], {
        staticFuncs: [func('h', lit(1))] }))))
        .toBe('Cannot use static helper function `h` before every static '
          + 'variable is assigned.');
    });

    test('passes a static helper used once every static variable is '
      + 'assigned', () => {
      expect(messageOf(sCls(withVars([['a', lit(1)]], {
        staticFuncs: [func('h', lit(1))] }, [ref('h')]))))
        .toBeNull();
    });

    test('finds a static method named like a static helper function', () => {
      expect(messageOf(sCls({ staticFuncs: [func('h', lit(1))],
        staticMethods: [named('h', lit(2))] })))
        .toBe('Cannot name static method `h` like a static helper function.');
    });

    test('leaves `class` in a class inside the class to that class', () => {
      const inner = Class.of('D', ...desugared([], null),
        [named('g', state(Class.CLASS_NAME, 'j'))],
        [], null, false, null,
        { ...withVars([['j', lit(1)]]), staticVars: [cvar({ id: 'j' })] },
        ref('Object'));
      const body  = Block.of([], state(Class.CLASS_NAME, 'k'), null, null, [], [inner]);

      expect(messageOf(sCls(statics, [], [named('m', body)]))).toBeNull();
    });

    test('passes a reference by name in a class inside the class', () => {
      const inner = Class.of('D', ...desugared([], null),
        [named('g', get('C', 'z'))], [], null, false, null, null,
        ref('Object'));
      const body  = Block.of([], state(Class.CLASS_NAME, 'k'), null, null, [], [inner]);

      expect(messageOf(sCls(statics, [], [named('m', body)]))).toBeNull();
    });
  });

  test('passes a name a nearer declaration hides', () => {
    const hides = sMethod('m', [arg('x')], ref('x'));

    expect(messageOf(sCls({ staticMethods: [hides] },
      [{ id: 'x', expr: lit(1) }]))).toBeNull();
  });

  test('gives the path to the problem', () => {
    const root  = Block.of([], null, null, null, [], [
      sCls(withVars([['k', lit(1)]]), [], [named('m', ref('k'))])
    ]);

    expect(ClassChecks.firstOf(root)?.path)
      .toStrictEqual(['funcs', 0, 'instanceMethods', 0, 'expr']);
  });
});

describe('ClassChecks.firstOf(), of subclasses', () => {
  const superCall = (/** @type {Array<*>} */ args = []) => superOf(args);
  const sub = (/** @type {Array<*>} */ vars, /** @type {*} */ construct,
      methods = []) =>
    Class.of('C', ...desugared(vars, construct), methods, [], null, false,
      null, null, ref('A'));

  test('passes a constructor which calls `super(...)` on every path', () => {
    expect(messageOf(sub([{ id: 'x' }],
      ctor([arg('x')], block([superCall(), ref('x')]))))).toBeNull();
  });

  test('passes an assignment after `super(...)`', () => {
    expect(messageOf(sub([{ id: 'x' }],
      ctor([arg('a')], block([superCall(), set('x', ref('a'))])))))
      .toBeNull();
  });

  test('passes a constructor of the implicit sort, and none at all', () => {
    expect(messageOf(sub([{ id: 'x', expr: lit(1) }], null))).toBeNull();
    expect(messageOf(sub([], null))).toBeNull();
  });

  test('passes `super.<name>` in a method', () => {
    expect(messageOf(sub([], null,
      [named('m', Call.of(Super.of(), 'm', []))]))).toBeNull();
  });

  test.each([
    ['a constructor which calls none (as only an AST can have)',
      () => Class.of('C', [], ctor([arg('a')], block([])), [], [], null,
        false, null, null, ref('A')),
      'The constructor does not call `super(...)`.'],
    ['a constructor of a class extending `Object` which calls none',
      () => Class.of('C', [], ctor([], block([])), [], [], null, false, null,
        null, ref('Object')),
      'The constructor does not call `super(...)`.'],
    ['a call on one path only',
      () => sub([], ctor([arg('a')],
        block([If.of(ref('a'), block([superCall()]), null)]))),
      'The constructor does not call `super(...)` on every path.'],
    ['two calls',
      () => sub([], ctor([], block([superCall(), superCall()]))),
      'Cannot call `super(...)` twice.'],
    ['a call in a loop',
      () => sub([], ctor([], block([Loop.of(block([superCall()]))]))),
      'Cannot call `super(...)` here: a constructor calls it only in a '
        + 'statement of its body, or of a block of an `if` there.'],
    ['a call in a method',
      () => sub([], null, [named('m', block([superCall()]))]),
      'Cannot call `super(...)` outside the constructor.'],
    ['a bare `super`',
      () => sub([], null, [named('m', Super.of())]),
      'Cannot use `super` except as `super(...)` or `super.<name>`.']
  ])('finds %s', (label_unused, make, message) => {
    expect(messageOf(make())).toBe(message);
  });

  test.each([
    ['`this` in a constructor',
      () => cls([{ id: 'x' }], ctor([], block([ref(Class.THIS_NAME),
        set('x', lit(1))])))],
    ['`this` in a function made in a constructor',
      () => cls([{ id: 'x' }], ctor([], block([
        FunctionNode.of(null, [], ref(Class.THIS_NAME)), set('x', lit(1))])))],
    ['an initializer using `this`',
      () => cls([{ id: 'x', expr: ref(Class.THIS_NAME) }], null)],
    ['`this` and `super.<name>` before and after the call',
      () => sub([], ctor([], block([ref(Class.THIS_NAME),
        Call.of(Super.of(), 'm', []), superCall(), ref(Class.THIS_NAME),
        Call.of(Super.of(), 'm', [])])))]
  ])('passes %s (an error at run time, if the object is used)',
    (label_unused, make) => {
      expect(messageOf(make())).toBeNull();
    });

  test('passes `super.<name>` in a class with no `extends`', () => {
    expect(messageOf(cls([], null,
      [named('m', Call.of(Super.of(), 'm', []))]))).toBeNull();
  });

  test('passes `super(...)` in a class with no `extends`', () => {
    expect(messageOf(cls([], ctor([], block([superCall()]))))).toBeNull();
  });

  test('`callsSuper()` finds a call anywhere in a constructor', () => {
    expect(ClassChecks.callsSuper(ctor([], block([superCall()])))).toBe(true);
    expect(ClassChecks.callsSuper(ctor([], block([ref(Class.THIS_NAME)]))))
      .toBe(false);
  });
});
