import {
  FabricFunction, FabricInt, FabricPickle, FabricRecord, FabricString,
  FabricSymbol, IotaFactory
} from '@this/data-model';
import {
  FlanArgError, FlanAstError, FlanInternalError, FlanRuntimeError,
  FlanSyntaxError
} from '@this/error';
import {
  Arg, Block, Call, FlanAst, FreeVariables, Function as FunctionNode,
  GuardCheck, IgnoredResults, Intrinsics, IsVoid, Literal, Message,
  OptionalGuard, Program, Throw, Try, VarId, VarRef, VoidWrangler
} from '@this/flan-ast';
import { ImportSources, StandardImports, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { FabricDataFormats } from '@this/std-builtins';
import { FabricBreaker, FabricError } from '@this/std-core';

import { Environment } from '#p/Environment';
import { ErrorValues } from '#p/ErrorValues';
import { FlanModules } from '#p/FlanModules';

/** The vat this file's code is prepared in and evaluated in. */
const coreVat = new Vat(ImportSources.CORE);

/**
 * Gets the environment the expressions here are evaluated in: a vat's
 * global environment with `stdout` and the intrinsics bound, as a program
 * would import them.
 *
 * @param {Vat} vat The vat.
 * @returns {Environment} The environment.
 */
const envOf = (vat) => vat.globalEnvironment
  .with('intrinsics', vat.intrinsics);

/**
 * Evaluates a program's text (as `flan --eval` would, without the
 * prelude), giving its Fabric value, or `null` for `void`.
 *
 * @param {string} text The text.
 * @returns {*} The value.
 */
const run = (text) => {
  const vat     = new Vat(StandardImports.of({}));
  const program = FlanParser.parseEvalProgram(text, 'program');

  return vat.prepareProgram(program).evaluateElseNull(envOf(vat));
};

/**
 * Gets the error a function throws.
 *
 * @param {function(): *} fn The function.
 * @returns {*} The error.
 */
const thrown = (fn) => {
  try {
    fn();
  } catch (e) {
    return e;
  }

  throw new Error('Did not throw.');
};

const ONE = Literal.of(new FabricInt(1n));

describe('the AST nodes', () => {
  test('`Try` holds its parts, and is its pickle', () => {
    const node = Try.of(Block.of([], ONE), Arg.of('e', 'required'),
      Block.of([], ONE),
      Block.of([ONE]));

    expect(node.kind).toBe('try');
    expect(node.catchName).toBe('e');
    expect(node.tag.string).toBe('core.flan.ast.Try@1');
    const keysOf = (/** @type {*} */ n) => [...n.payload.keys()];

    expect(keysOf(node))
      .toEqual(['body', 'catchArg', 'finally', 'handler']);
    expect(FlanAst.isExpression(node)).toBe(true);
  });

  test('`Try` needs a handler or a `finally`, a name only with a handler',
    () => {
      expect(() => Try.of(ONE, null, null, null)).toThrow(FlanArgError);
      expect(() => Try.of(ONE, Arg.of('e', 'required'), null, ONE))
        .toThrow(FlanArgError);
      expect(() => Try.of(ONE, Arg.of('e', 'opt'), ONE, null))
        .toThrow(FlanArgError);
      expect(Try.of(ONE, null, null, ONE).handler).toBeNull();
    });

  test('`Throw` holds its parts, and is its pickle', () => {
    const plain  = Throw.of(ONE);
    const braced = Throw.of(ONE, Literal.of(new FabricRecord([])));

    expect(plain.kind).toBe('throw');
    expect(plain.keywords).toBeNull();
    const keysOf = (/** @type {*} */ n) => [...n.payload.keys()];

    expect(keysOf(plain)).toEqual(['problem']);
    expect(keysOf(braced))
      .toEqual(['keywords', 'problem']);
  });

  test('both survive `withoutSpans()` and a trip through data', () => {
    const node = FlanParser.parseExpression(
      '(try { => throw { #a@1(1), stack: [] } } catch (e) { => e } '
      + 'finally { 1 })');
    const bare = FlanAst.withoutSpans(node);
    const read = FlanAst.expressionFromValue(bare);

    expect(read.kind).toBe('try');
    expect(FlanAst.withoutSpans(read)).toEqual(bare);
  });

  test('a `Try` from data needs a handler or a `finally`', () => {
    const bad = new FabricPickle(Try.TAG, new FabricRecord([['body', ONE]]));

    expect(() => FlanAst.expressionFromValue(bad)).toThrow(FlanAstError);
  });

  test('the catch name is bound in the handler only', () => {
    const node = FlanParser.parseExpression(
      '(try { => e } catch (e) { => [e, x] })');

    expect([...FreeVariables.of(node)].sort()).toEqual(['e', 'x']);

    const inHandlerOnly = FlanParser.parseExpression(
      '(try { => 1 } catch (e) { => e })');

    expect([...FreeVariables.of(inHandlerOnly)]).toEqual([]);
  });

  test('a `finally`\'s stated result is reported as never used', () => {
    const node = Try.of(ONE, null, null, Block.of([], ONE));
    const found = IgnoredResults.firstOf(node);

    expect(found?.construct).toBe('finally');
    expect(found && IgnoredResults.messageOf(found)).toBe(
      'Cannot use a `=>` statement in the `finally` of a `try`, whose value '
      + 'is never used.');
  });
});

describe('parsing', () => {
  test.each`
    text                                         | message
    ${'try { => 1 }'}                            | ${/must be followed by a `catch`/}
    ${'catch { 1 }'}                             | ${/Cannot use `catch` except after/}
    ${'throw'}                                   | ${/must be followed by what it throws/}
    ${'throw { cause: 1 }'}                      | ${/must begin with its problem/}
    ${'throw { #a@1(1), #b@1(1) }'}              | ${/holds one problem/}
    ${'throw { #a@1(1), nope: 1 }'}              | ${/Cannot use `nope` in a `throw`/}
    ${'throw { #a@1(1), z: 1, b: 2 }'}           | ${/Cannot use `b` and `z` in/}
    ${'throw { #a@1(1), ...: x, (x): 1, b: 2 }'} | ${/use `b`, `\(...\):`, and `...:` in/}
    ${'1 + throw #a@1(1)'}                       | ${/Cannot use a `throw` as an operand/}
    ${'try { 1 } catch (e) { e = 2 }'}           | ${/Cannot assign to catch name `e`/}
  `('throws for $text', ({ text, message }) => {
    const error = thrown(() => FlanParser.parseEvalProgram(text, 'program'));

    expect(error).toBeInstanceOf(FlanSyntaxError);
    expect(error.message).toMatch(message);
  });

  test('`try`, `catch`, `finally`, and `throw` are reserved', () => {
    for (const word of ['try', 'catch', 'finally', 'throw']) {
      expect(() => FlanParser.parseEvalProgram(`const ${word} = 1`, 'p'))
        .toThrow(FlanSyntaxError);
    }
  });
});

describe('evaluation', () => {
  test('a `catch` catches a thrown pickle as an `Error`', () => {
    const result = run('try { throw #a@1(1) } catch (e) { => e }');

    expect(result).toBeInstanceOf(FabricError);
    expect(result.problem.tag).toEqual(new FabricSymbol('a@1'));
  });

  test('a `catch` catches an index of the wrong class, as its problem', () => {
    const result = run('try { => [1][@x] } catch (e) { => e.problem }');

    expect(result.tag.string).toBe('core.problem.IndexNotInt@1');
  });

  test.each`
    text                              | name
    ${'1[0]'}                         | ${'NotIndexable'}
    ${'[1][2..1]'}                    | ${'SliceEndBeforeStart'}
    ${'(1).nope'}                     | ${'ClassLacksGetter'}
    ${'(1).nope()'}                   | ${'ClassLacksMethod'}
    ${'1()'}                          | ${'NotCallable'}
    ${'"x".hash("fid1")'}             | ${'ArgWrongClass'}
    ${'[1]."get length"(1)'}          | ${'ArgCount'}
    ${'(fn (a) => a)()'}              | ${'ArgCount'}
    ${'(fn () => 1)(k: 1)'}           | ${'KeywordUnknown'}
    ${'[1].hash(intrinsics.iota().name)'} | ${'VoidUsed'}
    ${'1 / 0'}                        | ${'DivisionByZero'}
    ${'2 ** -1'}                      | ${'NegativeExponent'}
    ${'1 + "a"'}                      | ${'OperandClassesDiffer'}
    ${'1 < 1.0'}                       | ${'ComparedClassesDiffer'}
    ${'"a" as (0).class'}             | ${'NotConvertible'}
    ${'1.5 as (0).class'}             | ${'NotConvertibleExactly'}
    ${'1 as 2'}                       | ${'AsTargetNotClass'}
    ${'1 instanceof 2'}               | ${'NotAClass'}
    ${'`$nope{1}`'}                   | ${'TemplateUnknownDirective'}
    ${'"x".hash(@nope)'}              | ${'HashAlgorithmUnknown'}
  `('a `catch` catches $text as `$name`', ({ text, name }) => {
    const result = run(`try { => ${text} } catch (e) { => e.problem }`);

    expect(result.tag.string).toBe(`core.problem.${name}@1`);
  });

  test('a `catch` catches an unbound variable found at run time', () => {
    const vat    = new Vat(ImportSources.CORE);
    const node   = FlanParser.parseExpression(
      'try { => nope } catch (e) { => e.problem }');
    const result = /** @type {*} */ (coreVat.prepareExpression(node)
      .evaluateElseNull(vat.globalEnvironment));

    expect(result.tag.string).toBe('core.problem.UnboundVariable@1');
  });

  test('a `catch` catches a syntax error a data format raises', () => {
    const result = run('import { fval1 } from core:dataFormats\n'
      + 'try { => fval1.parse("1\\n[") } catch (e) { => e.problem }');
    const payload = result.payload;

    expect(result.tag.string).toBe('core.problem.NotWellFormed@1');
    expect([...payload.keys()])
      .toEqual(['column', 'formatName', 'line', 'message', 'path']);
    expect(payload.getElseNull('formatName'))
      .toEqual(new FabricSymbol('fval1'));
    expect(payload.getElseNull('line').value).toBe(2n);
    expect(payload.getElseNull('column').value).toBe(1n);
    expect(payload.getElseNull('path').value).toBe('(text)');
    expect(payload.getElseNull('message').value)
      .toBe('Unexpected token `[` after the value.');
  });

  test('a caught syntax error\'s first frames are of what raised it, and its call',
    () => {
      const result = run('import { fval1 } from core:dataFormats\n'
        + 'try { => fval1.parse("[") } catch (e) { => e.stack }');
      const span   = result.getElseNull(1).getElseNull('span');

      expect(result.getElseNull(0).getElseNull('name').string).toBe('parse');
      expect(span.getElseNull('start').value).toBe(48n);
      expect(span.getElseNull('length').value).toBe(16n);
    });

  test('a syntax error out of a function is reported by its own message',
    () => {
      const error = thrown(() => run('import { fval1 } from core:dataFormats'
        + '\nfn f() => fval1.parse("[")\nf()'));

      expect(error).toBeInstanceOf(FlanRuntimeError);
      expect(error.value).toBeInstanceOf(FabricError);
      expect(error.span).toBeNull();
      expect(error.message).toBe('(text):1:2: Expected a value.');
    });

  test('a syntax error not in a function or a `try` stays as it was', () => {
    expect(() => run('import { fval1 } from core:dataFormats\n'
      + 'fval1.parse("[")')).toThrow(FlanSyntaxError);
  });

  test('a problem\'s value renders as its error\'s message', () => {
    const errors = [
      FlanRuntimeError.methodArgClass('m', 1, ['Symbol', 'String'], 'Int'),
      FlanRuntimeError.methodArgsUnpaired('with', 3, true),
      FlanRuntimeError.functionArgCount(null, 1, 2),
      FlanRuntimeError.functionArgCountAtLeast('f', 1, 0),
      FlanRuntimeError.methodArgClass('m', 1, 'Function', 'Int'),
      FlanRuntimeError.objectLacksMethod('call', null, null),
      FlanRuntimeError.breakerFinished('exit'),
      FlanRuntimeError.voidFor('a method argument'),
      FlanRuntimeError.divisionByZero()
    ];

    for (const error of errors) {
      const { name, facts } = /** @type {*} */ (error.problem);
      const value = ErrorValues.problemValueOf(name, facts);

      expect(FabricError.messageOf(value)).toBe(error.catalogMessage);
    }
  });

  test('a problem\'s value leaves an absent fact out', () => {
    const { name, facts } = /** @type {*} */ (
      FlanRuntimeError.functionArgCount(null, 1, 2).problem);
    const payload = /** @type {FabricRecord} */
      (ErrorValues.problemValueOf(name, facts).payload);

    expect(payload.getElseNull('name')).toBeNull();
    expect(payload.getElseNull('callee'))
      .toEqual(new FabricSymbol('function'));
  });

  test('a system tag with a payload of the wrong kinds renders as `debug`',
    () => {
      const tag   = new FabricSymbol('core.problem.IndexNotInt@1');
      const value = new FabricPickle(tag,
        new FabricRecord([['type', new FabricInt(1n)]]));

      expect(FabricError.messageOf(value))
        .toBe('#core.problem.IndexNotInt@1{type:1}');
    });

  test('an error past a limit passes through', () => {
    expect(() => run('fn deep(n) { let a = []; let i = 0; while (i < n) '
      + '{ a = [a]; i += 1 }; return a }\n'
      + '=> try { => deep(600) :==: deep(600) } catch (unused e) { => 0 }'))
      .toThrow(/nesting too deep/);
  });

  test('an error past a limit is not an `Error` and ends the run', () => {
    const error = FlanRuntimeError.intTooLarge(524288);

    expect(ErrorValues.endsRun(error)).toBe(true);
    expect(ErrorValues.carrierOf(error, new IotaFactory())).toBe(error);
    expect(ErrorValues.endsRun(FlanRuntimeError.divisionByZero()))
      .toBe(false);
  });

  test('an error past a limit in the system\'s Flan is located at the call into it',
    () => {
      const vat     = new Vat(StandardImports.of({}));
      const program =
        FlanParser.parseEvalProgram('=> [grow(4294967295)]', 'program');
      const module  = FlanModules._testing_loadText('sys', 'grower',
        'fn inner(n) => [1, (n): 2]\nexport fn grow(n) => inner(n)\n');
      const grow    =
        /** @type {FabricFunction} */ (module.getElseNull('grow'));
      const env     = envOf(vat).with('grow', grow);
      const error   = thrown(
        () => vat.prepareProgram(program).evaluateElseNull(env));

      expect(error.span).toEqual({ path: 'program', start: 4, length: 16 });
      expect(error.problem.name).toBe('ArrayTooLong');
      expect(ErrorValues.endingStackOf(error).map((f) => [f.name, f.builtIn]))
        .toEqual([
          ['with', true], ['inner', true], ['grow', true], [null, false]
        ]);
    });

  test('a syntax error past a limit, raised by a data format, passes through',
    () => {
      const json = 'import { json } from core:dataFormats\n';

      expect(() => run(`${json}let s = ""\nlet i = 0\n`
        + 'while (i < 600) { s = `${s}[`; i += 1 }\n'
        + '=> try { => json.parse(s) } catch (unused e) { => 0 }'))
        .toThrow(/Nesting too deep/);
      expect(run(`${json}=> try { => json.parse("[") } `
        + 'catch (unused e) { => 0 }').value).toBe(0n);
    });

  test('no `catch` or `finally` runs as an error past a limit passes', () => {
    const printed = [];
    const stdout  = Object.freeze({
      printStr:   (text) => { printed.push(text); },
      printValue: () => null
    });
    const vat     = new Vat(StandardImports.of({ stdout }));
    const runOut  = (text) => {
      const program = FlanParser.parseEvalProgram(text, 'program');

      return coreVat.prepareProgram(program).evaluateElseNull(
        envOf(vat).with('stdout', /** @type {*} */ (
          vat.capabilityElseNull('stdout'))));
    };
    const deep = 'fn deep(n) { let a = []; let i = 0; while (i < n) '
      + '{ a = [a]; i += 1 }; return a }\n';

    expect(() => runOut(`${deep}=> block k { => try { => deep(600) :==: `
      + 'deep(600) } finally { stdout.printStr("fin"); break k 1 } }'))
      .toThrow(/nesting too deep/);
    expect(() => runOut(`${deep}fn f() { try { return deep(600) :==: `
      + 'deep(600) } finally { stdout.printStr("fin"); return 1 } }\n'
      + '=> f()')).toThrow(/nesting too deep/);
    expect(() => runOut(`${deep}=> try { => deep(600) :==: deep(600) } `
      + 'catch (unused e) { stdout.printStr("caught") } '
      + 'finally { stdout.printStr("fin") }')).toThrow(/nesting too deep/);
    expect(() => runOut(`${deep}fn g() { try { return deep(600) :==: `
      + 'deep(600) } finally { stdout.printStr("inner") } }\n'
      + '=> try { => [1].map(fn (-, -) { return g() }) } '
      + 'finally { stdout.printStr("outer") }')).toThrow(/nesting too deep/);
    expect(printed).toEqual([]);

    // The same `finally` does run as an ordinary error passes.
    expect(() => runOut('=> try { => [1][@x] } finally { stdout.printStr("fin") }'))
      .toThrow();
    expect(printed).toEqual(['fin']);
  });

  describe('a failure of the engine', () => {
    const overflow = 'fn overflow(n) => overflow(n + 1)\n';

    test.each([
      ['a `return`',
        'fn f() { try { overflow(0) } finally { ran = true; return 1 } }\nf()'],
      ['a `break`',
        'while (true) { try { overflow(0) } finally { ran = true; break } }'],
      ['a named block\'s `break`',
        'block k { try { overflow(0) } finally { ran = true; break k } }'],
      ['a `throw`',
        'try { try { overflow(0) } finally { ran = true; throw #a@1(1) } } '
        + 'catch { ran = true }'],
      ['a `catch` beside it',
        'try { overflow(0) } catch { ran = true } finally { ran = true }'],
      ['a `try` around its own',
        'try { try { overflow(0) } finally { ran = true } } '
        + 'catch { ran = true } finally { ran = true }'],
      ['a built-in method\'s callback',
        'fn g() { try { overflow(0) } finally { ran = true; return 1 } }\n'
        + 'try { [1].forEach(fn (-, -) { g() }) } finally { ran = true }'],
      ['a constructor',
        'class C { constructor() { try { overflow(0) } finally '
        + '{ ran = true } } }\n'
        + 'try { new C() } catch { ran = true }']
    ])('passes by a `finally` with %s', (label_unused, text) => {
      const log     = [];
      const note    = new FabricFunction(new IotaFactory().makeIota('note'), 0,
        () => {
          log.push('ran');
          return null;
        });
      const program = FlanParser.parseEvalProgram(
        `${overflow}${text.replaceAll('ran = true', 'note()')}\nnote()`, 'program');

      expect(() => coreVat.prepareProgram(program).evaluateElseNull(
        envOf(coreVat).with('note', note))).toThrow(RangeError);
      expect(log).toEqual([]);
    });
  });

  test.each([
    ['a limit error', () => FlanRuntimeError.intTooLarge(524288), true],
    ['an engine\'s error', () => new RangeError('nope'), true],
    ['an internal error',
      () => FlanInternalError.systemFlan('m', 'It failed.'), true],
    ['a catchable error', () => FlanRuntimeError.divisionByZero(), false]
  ])('`endsVat()` of %s is right', (label_unused, make, expected) => {
    expect(ErrorValues.endsVat(make())).toBe(expected);
  });

  test('`endsVat()` of a breaker\'s escape is `false`, and of an exit `true`', () => {
    const iotas   = new IotaFactory();
    const breaker = new FabricBreaker(iotas.makeIota(), 'k');
    const exit    = FabricBreaker.makeExit(iotas.makeIota());

    expect(ErrorValues.endsVat(thrown(() => breaker._model_break())))
      .toBe(false);
    expect(ErrorValues.endsVat(thrown(() => exit._model_break()))).toBe(true);
  });

  test('breakers pass through, and `finally` runs on each way out', () => {
    expect(run('block k { => try { break k 7 } catch (unused e) { => 0 } }')
      .value).toBe(7n);
    expect(run(
      'fn f() { try { return 1 } catch (unused e) { return 2 } }\n=> f()')
      .value).toBe(1n);
    expect(run('let n = 0\ntry { n = 1 } finally { n += 10 }\n=> n').value)
      .toBe(11n);
    expect(run('let n = 0\nblock k { try { break k } finally '
      + '{ n += 10 } }\n=> n').value).toBe(10n);
    expect(run('let n = 0\ntry { try { throw #a@1(1) } finally { n += 10 } } '
      + 'catch { n += 1 }\n=> n').value).toBe(11n);
  });

  test('an `Error` thrown again is the same error', () => {
    const result = run('const e1 = try { throw #a@1(1) } catch (e) { => e }\n'
      + '=> try { throw e1 } catch (e) { => e :==: e1 }');

    expect(result.value).toBe(true);
  });

  test('the braced form gives the cause and stack', () => {
    const result = run('const c = try { throw #a@1(1) } catch (e) { => e }\n'
      + '=> try { throw { #b@1(2), stack: [], cause: c } } '
      + 'catch (e) { => [e.cause :==: c, e.stack.length] }');

    expect(result.getElseNull(0).value).toBe(true);
    expect(result.getElseNull(1).value).toBe(0n);
  });

  test('the stack has a frame per call, with names and call sites', () => {
    const text = 'fn f(i) { return [1][i] }\nfn g() { return f(5) }\n'
      + '=> try { => g() } catch (e) { => e.stack }';
    const stack = run(text);
    const frames = [0, 1, 2].map((i) => stack.getElseNull(i));
    const startOf = (/** @type {*} */ f) =>
      f.getElseNull('span').getElseNull('start').value;

    expect(stack.length).toBe(3);
    expect(frames.map((f) => f.getElseNull('name')?.string ?? null))
      .toEqual(['f', 'g', null]);
    expect(frames.map(startOf)).toEqual([17n, 42n, 61n]);
  });

  test('the stack has a frame for a call with no span, and those outside it', () => {
    const text = 'fn f() { => [1][@x] }; fn g() => f(); '
      + '=> try { => g() } catch (e) { => e.stack }';
    const program = FlanAst.withoutSpans(
      FlanParser.parseEvalProgram(text, 'program'));
    const vat     = new Vat(StandardImports.of({}));
    const stack   = /** @type {*} */ (
      vat.prepareProgram(program).evaluateElseNull(envOf(vat)));
    const frames  = [0, 1, 2, 3].map((i) => stack.getElseNull(i));

    expect(stack.length).toBe(4);
    expect(frames.map((f) => f.getElseNull('name')?.string ?? null))
      .toEqual(['op []', 'f', 'g', null]);
    expect(frames.map((f) => f.getElseNull('span').size))
      .toEqual([1, 0, 0, 0]);
  });

  describe('an error in a part with no span', () => {
    const SPAN = { path: 'p', start: 3, length: 10 };

    /**
     * Gets the span of the error of an expression, with no spans in it but one
     * which `wrap` puts around it.
     *
     * @param {string} text The expression's text.
     * @param {(node: *) => *} wrap What makes the node with the span, given the
     *   expression.
     * @returns {*} The span.
     */
    const spanOf = (text, wrap) => {
      const expr = FlanAst.withoutSpans(FlanParser.parseExpression(text));
      const vat  = new Vat(StandardImports.of({}));
      const node = wrap(expr);
      const made = (node.kind === 'program')
        ? vat.prepareProgram(node)
        : vat.prepareExpression(node);

      return thrown(() => made.evaluateElseNull(envOf(vat))).span;
    };

    test('is located at the program', () => {
      expect(spanOf('[1][@x]', (e) => Program.of([], e, SPAN))).toEqual(SPAN);
      expect(spanOf('(fn () => [1][@x])()', (e) => Program.of([], e, SPAN)))
        .toEqual(SPAN);
    });

    test('is located at the function it arises in', () => {
      expect(spanOf('[1][@x]', (e) => Call.of(
        FunctionNode.of(null, [], e, SPAN), 'op ()', []))).toEqual(SPAN);
    });

    // Each of these is a part which the translation fuses with the one around
    // it, so that nothing is made for it to locate an error.
    test.each([
      ['the message of a call', (e) => Call.ofMessage(ONE,
        Message.of('m', [e], SPAN), null)],
      ['a keyword argument\'s message', (e) => Call.ofMessage(ONE,
        Message.of('m', [], SPAN, ['k', e]), null)],
      ['the call which makes a message', (e) => Call.ofMessage(ONE,
        Call.of(Intrinsics.of(), 'message',
          [Literal.of(new FabricSymbol('m')), e], SPAN), null)],
      ['the message of a breaker\'s call', (e) => Block.of([], Call.ofMessage(
        VarRef.of(VarId.ofBreaker('b')), Message.of('break', [e], SPAN), null),
      null, VarId.ofBreaker('b'))],
      ['an `OptionalGuard`', () => Call.of(FunctionNode.of(null, [], ONE, null,
        null, true, false, OptionalGuard.of(VarRef.of('guard'), SPAN)),
      'op ()', [])]
    ])('is located at %s', (label_unused, wrap) => {
      const vat = new Vat(StandardImports.of({}));
      const env = envOf(vat).with('guard', FabricError.CLASS);
      const e   = FlanAst.withoutSpans(FlanParser.parseExpression('[1][@x]'));

      expect(thrown(() => vat.prepareExpression(wrap(e))
        .evaluateElseNull(env)).span).toEqual(SPAN);
    });

    test('is located at the `try` which catches it, in the stack', () => {
      const expr  = FlanAst.withoutSpans(FlanParser.parseExpression('[1][@x]'));
      const node  = Try.of(expr, Arg.of('e', 'required'),
        Call.of(VarRef.of('e'), 'get stack', []), null, SPAN);
      const vat   = new Vat(StandardImports.of({}));
      const stack = /** @type {*} */ (
        vat.prepareExpression(node).evaluateElseNull(envOf(vat)));

      expect(FabricError.spanOfValue(
        stack.getElseNull(1).getElseNull('span'))).toEqual(SPAN);
    });

    test.each([
      ['a `Message`', (e) => Message.of('m', [e], SPAN)],
      ['an `IsVoid`', (e) => IsVoid.of(e, SPAN)],
      ['a `GuardCheck`', (e) => GuardCheck.of(e, VarRef.of('Int'), SPAN)],
      ['a `GuardCheck` which its value fails',
        () => GuardCheck.of(ONE, VarRef.of('String'), SPAN)],
      ['a `VoidWrangler`', (e) => VoidWrangler.of([e, e], SPAN)],
      ['a `Try` with no handler', (e) => Try.of(e, null, null, ONE, SPAN)]
    ])('is located at %s around it', (label_unused, wrap) => {
      expect(spanOf('[1][@x]', wrap)).toEqual(SPAN);
    });
  });

  test('an uncaught `Error` reaches the host as its carrier', () => {
    const error = thrown(() => run('throw #my.Oops@1(1)'));

    expect(error).toBeInstanceOf(FlanRuntimeError);
    expect(error.value).toBeInstanceOf(FabricError);
    expect(error.catalogMessage).toBe('#my.Oops@1(1)');
    expect(error.span).toEqual({ path: 'program', start: 0, length: 19 });
  });

  test('a vat with only `core:` still has errors', () => {
    const vat = new Vat(ImportSources.CORE);
    const program = FlanParser.parseEvalProgram(
      'try { throw #a@1(1) } catch (unused e) { => 1 }', 'program');

    const result = /** @type {*} */ (coreVat.prepareProgram(program)
      .evaluateElseNull(vat.globalEnvironment));

    expect(result.value).toBe(1n);
  });

  test('a `throw` of neither an `Error` nor a pickle is an error', () => {
    expect(() => run('throw 5')).toThrow(
      /Cannot throw a value of class `Int`: a `throw` takes an `Error`/);
    expect(() => run('throw { 5 }')).toThrow(
      /the problem of a braced `throw` must be a pickle/);
  });

  test('a `Throw` with another keyword (from data) is an error', () => {
    const problem = /** @type {*} */ (FlanParser.parseExpression('#a@1(1)'));
    const node    = Throw.of(Literal.of(problem.value),
      Literal.of(new FabricRecord([['nope', new FabricInt(1n)]])));

    expect(() => coreVat.prepareExpression(node)
      .evaluateElseNull(new Vat(ImportSources.CORE).globalEnvironment))
      .toThrow(/Cannot use keyword `nope` in a `throw`/);
  });

  test('a `Throw`\'s keywords which are not a record are an error, located', () => {
    const problem = /** @type {*} */ (FlanParser.parseExpression('#a@1(1)'));
    const inner   = { path: 'p', start: 5, length: 1 };
    const outer   = { path: 'p', start: 0, length: 9 };
    const errorOf = (/** @type {?object} */ span) => {
      const node = Throw.of(Literal.of(problem.value),
        Literal.of(new FabricInt(1n), span), outer);

      return thrown(() => coreVat.prepareExpression(node)
        .evaluateElseNull(new Vat(ImportSources.CORE).globalEnvironment));
    };

    expect(errorOf(inner).catalogMessage).toBe(
      'Keyword arguments must be a `Record`; got a value of class `Int`.');
    expect(errorOf(inner).span).toEqual(inner);
    expect(errorOf(null).span).toEqual(outer);
  });

  test('a keyword which is not taken is reported before a wrong value', () => {
    const problem = /** @type {*} */ (FlanParser.parseExpression('#a@1(1)'));
    const one     = new FabricInt(1n);
    const node    = Throw.of(Literal.of(problem.value),
      Literal.of(new FabricRecord([['cause', one], ['nope', one]])));

    expect(() => coreVat.prepareExpression(node)
      .evaluateElseNull(new Vat(ImportSources.CORE).globalEnvironment))
      .toThrow(/Cannot use keyword `nope` in a `throw`/);
    expect(() => run('new Error(#a@1(1), cause: 1, z: 1, b: 1)'))
      .toThrow(/does not take the keyword arguments `b` and `z`/);
  });

  test('a wrong `cause` is reported before a wrong `stack`', () => {
    expect(() => run('throw { #a@1(1), stack: 1, cause: 1 }'))
      .toThrow(/The `cause` of a `throw` must be an `Error`/);
    expect(() => run('new Error(#a@1(1), stack: 1, cause: 1)'))
      .toThrow(/Keyword argument `cause` must be an `Error`/);
  });
});

describe('Vat.problemOf()', () => {
  test('gives a runtime error\'s problem as a pickle', () => {
    const problem = /** @type {*} */ (Vat.problemOf(
      FlanRuntimeError.ioFailed('open', 'ENOENT', { path: 'x' })));

    expect(problem).toBeInstanceOf(FabricPickle);
    expect(problem.tag.string).toBe('core.problem.IoFailed@1');
    expect(problem.payload.getElseNull('code')?.string).toBe('ENOENT');
    expect(problem.payload.getElseNull('path')?.value).toBe('x');
    expect(problem.payload.getElseNull('objectName')).toBeNull();
  });

  test('gives a syntax error\'s as `NotWellFormed`, of its facts', () => {
    let error;

    try {
      FlanParser.parseExpression('[1', 'p');
    } catch (e) {
      error = e;
    }

    const problem = /** @type {*} */ (Vat.problemOf(error));

    expect(error).toBeInstanceOf(FlanSyntaxError);
    expect(problem.tag.string).toBe('core.problem.NotWellFormed@1');
    expect(problem.payload.getElseNull('path')?.value).toBe('p');
    expect(problem.payload.getElseNull('line')?.value).toBe(1n);
  });

  test('gives `null` for an error which is not a catalogued problem', () => {
    expect(Vat.problemOf(new Error('x'))).toBeNull();
    expect(Vat.problemOf(new FlanRuntimeError('x'))).toBeNull();
  });
});

describe('Vat.callMethod()', () => {
  test('calls a method as a program\'s call does, keywords and all', () => {
    const record = new FabricRecord([['a', FabricInt.from(1)]]);

    const keys = /** @type {*} */ (Vat.callMethod(record, 'keys'));

    expect(keys.length).toBe(1);
    expect(keys.getElseNull(0).string).toBe('a');
    expect(() => Vat.callMethod(
      /** @type {*} */ (FabricDataFormats.forNameElseNull('fval1')), 'parse',
      [new FabricString('[1')], new Map([['path', new FabricString('p')]])))
      .toThrow(/^p:1:3: /);
  });

  test('raises what the call raises, before any program\'s handling', () => {
    expect(() => Vat.callMethod(FabricInt.from(1), 'nope'))
      .toThrow(FlanRuntimeError);
  });
});
