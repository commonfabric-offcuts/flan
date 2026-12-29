import {
  FabricFunction, FabricInt, FabricIota, FabricPickle, FabricRecord,
  FabricSymbol
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import {
  ImportSources, StandardImports, Vat, VatMaker
} from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { BuiltIns, FabricDebugger } from '@this/std-builtins';
import {
  FabricBreaker, FabricError, FabricInputStream, FabricIntrinsics,
  FabricOutputStream
} from '@this/std-core';
import { withSpanText } from 'flan-tester/unit/spanText.js';

import { Environment } from '#p/Environment';

/** The vat this file's code is prepared in and evaluated in. */
const coreVat = new Vat(ImportSources.CORE);

/**
 * Gets the environment the expressions here are evaluated in: a vat's
 * global environment, which binds no names, with the vat's built-in objects
 * and its intrinsics bound under their names, as a program would have
 * them (from its vat's grant, and from `core:intrinsics`).
 *
 * @param {Vat} vat The vat.
 * @returns {Environment} The environment.
 */
const envOf = (vat) => {
  let env = vat.globalEnvironment.with('intrinsics', vat.intrinsics);

  for (const name of BuiltIns.NAMES) {
    const value = vat.capabilityElseNull(name);

    if (value !== null) {
      env = env.with(name, value);
    }
  }

  return env;
};

/**
 * Parses the text of an expression, from a source named `test`, and prepares
 * it for evaluation; a runtime error from it says, in its message, what text
 * its span covers (see `withSpanText()`).
 *
 * @param {string} text The text.
 * @returns {ReturnType<typeof coreVat.prepareExpression>} The prepared
 *   expression, as `withSpanText()` wraps it.
 */
const prepare = (text) => withSpanText(text,
  coreVat.prepareExpression(FlanParser.parseExpression(text, 'test')));

/** A print sink which prints nothing. */
const QUIET_SINK = Object.freeze({
  printStr:   () => null,
  printValue: () => null
});

/**
 * Evaluates an expression in a vat's standard global environment.
 *
 * @param {Vat} vat The vat.
 * @param {string} text The expression.
 * @returns {*} The result.
 */
const evaluate = (vat, text) =>
  prepare(text).evaluate(envOf(vat));

describe('Vat', () => {
  test('the global environment binds no names', () => {
    const vat = new Vat(StandardImports.of({
      stdout: QUIET_SINK, stderr: QUIET_SINK, stdin: { read: () => 0 }
    }));
    const env = vat.globalEnvironment;

    expect(env).toBeInstanceOf(Environment);
    expect(env.names).toStrictEqual([]);
    expect(vat.globalEnvironment).toBe(env);
    expect(Object.isFrozen(vat)).toBe(true);
    expect(() => prepare('stdout').evaluate(env)).toThrow(
      'Unbound variable: `stdout`.');
  });

  test('has the built-in objects, which its grant holds', () => {
    const vat = new Vat(StandardImports.of({
      stdout: QUIET_SINK, stderr: QUIET_SINK, stdin: { read: () => 0 }
    }));
    const cap = vat.grant;

    expect(vat.capabilityElseNull('stdout')).toBeInstanceOf(FabricOutputStream);
    expect(vat.capabilityElseNull('stderr')).toBeInstanceOf(FabricOutputStream);
    expect(vat.capabilityElseNull('stdin')).toBeInstanceOf(FabricInputStream);
    expect(vat.capabilityElseNull('nope')).toBeNull();
    expect(cap.getElseNull('stdout')).toBe(vat.capabilityElseNull('stdout'));
  });

  test('a stream the vat was given no sink or source for is not there', () => {
    const vat = new Vat(StandardImports.of({ stdout: QUIET_SINK }));

    expect(vat.capabilityElseNull('stdout')).not.toBeNull();
    expect(vat.capabilityElseNull('stderr')).toBeNull();
    expect(vat.capabilityElseNull('stdin')).toBeNull();
    expect(new Vat(ImportSources.CORE).capabilityElseNull('stdout')).toBeNull();
    expect(() => evaluate(vat, 'stderr.printStr("a")')).toThrow(
      'Unbound variable: `stderr`.');
  });

  test('checks its import resolution', () => {
    expect(() => new (/** @type {*} */ (Vat))()).toThrow(
      'Missing `imports`: a vat needs an import resolution.');
    expect(() => new Vat(/** @type {*} */ (undefined))).toThrow(
      'Missing `imports`: a vat needs an import resolution.');
    expect(() => new Vat(/** @type {*} */ (null))).toThrow(
      '`imports` must be of type `ImportSources`.');
    expect(() => new Vat(/** @type {*} */ ({}))).toThrow(FlanArgError);
    expect(() => new Vat(/** @type {*} */ ({ stdout: QUIET_SINK })))
      .toThrow(FlanArgError);
    expect(() => StandardImports.of(/** @type {*} */ ({ exit: true })))
      .toThrow(FlanArgError);
    expect(() => StandardImports.of(/** @type {*} */ ({ stdio: null })))
      .toThrow(FlanArgError);
    expect(() => StandardImports.of({ stdout: /** @type {*} */ ({}) }))
      .toThrow(FlanArgError);
    expect(() => StandardImports.of({ stdin: /** @type {*} */ ({}) }))
      .toThrow(FlanArgError);
  });

  test.each([...BuiltIns.NAMES])('throws for a host grant with `%s` when the vat makes it from its facilities', (name) => {
    const opener  = Object.freeze({
      openSource: () => { throw new Error('nope'); },
      openOutput: () => { throw new Error('nope'); },
      kindOf:     () => null,
      subDirectory: () => { throw new Error('unused'); }
    });
    const base    = StandardImports.of({
      stdout: QUIET_SINK, stderr: QUIET_SINK, stdin: { read: () => 0 },
      fileSystem: opener, vats: VatMaker.STANDARD, debugger: true
    });
    const imports = base.withGrant(
      new FabricRecord([[name, new FabricInt(1n)]]));

    expect(() => new Vat(imports)).toThrow(FlanArgError);
  });

  test('with no host capabilities, its grant holds nothing', () => {
    const vat = new Vat(ImportSources.CORE);

    expect([...vat.grant.keys()]).toStrictEqual([]);
    expect(vat.importSources.recordElseNull('cap:')).toBeNull();
    expect(vat.intrinsics).not.toBe(FabricIntrinsics.STANDARD);
    expect(vat.intrinsics.isStandard).toBe(true);
  });

  test('takes whatever grant its host resolution holds, such as a mock', () => {
    const printed = [];
    const mock    = new FabricOutputStream(new FabricIota(0n, 'stdout'),
      Object.freeze({
        printStr:   (/** @type {string} */ text) => { printed.push(text); },
        printValue: () => null
      }));
    const imports = ImportSources.CORE.withGrant(
      new FabricRecord([['stdout', mock]]));
    const vat     = new Vat(imports);
    const program = FlanParser.parseProgram('stdout.printStr("hi")');

    vat.prepareProgram(program).evaluateElseNull(vat.environmentFor(program));
    expect(printed).toStrictEqual(['hi']);
    expect(vat.capabilityElseNull('stdout')).toBe(mock);
  });

  test('prepares with its own copy of its resolution\'s intrinsics, `core:intrinsics`', () => {
    const MINUS = FabricIntrinsics.STANDARD.withOverrides({
      'infix +': (/** @type {*} */ a, /** @type {*} */ b) =>
        new FabricInt(BigInt(a.value) - BigInt(b.value))
    });
    const vat   = new Vat(StandardImports.of({ intrinsics: MINUS }));

    expect(vat.intrinsics).not.toBe(MINUS);
    expect(vat.intrinsics).toBeInstanceOf(MINUS.constructor);
    expect(vat.prepareExpression(FlanParser.parseExpression('5 + 2'))
      .evaluate(vat.globalEnvironment)).toStrictEqual(new FabricInt(3n));
    expect(vat.prepareProgram(FlanParser.parseProgram(
      '=> intrinsics'))
      .evaluate(vat.globalEnvironment)).toBe(vat.intrinsics);
  });

  test('`intrinsics.iota()` and the streams `fileSystem` opens number from the vat\'s sequence', () => {
    const opener = Object.freeze({
      openSource: () => Object.freeze({ read: () => 0, close: () => null }),
      openOutput: () => { throw new Error('nope'); },
      kindOf:     () => null,
      subDirectory: () => { throw new Error('unused'); }
    });
    const vat    = new Vat(StandardImports.of({ fileSystem: opener }));
    const program = FlanParser.parseProgram(
      '=> [intrinsics.iota().sequence, fileSystem.openRead("x").iota.sequence,'
        + ' intrinsics.iota().sequence, fileSystem.iota.sequence]');
    const result  = vat.prepareProgram(program)
      .evaluate(vat.environmentFor(program));
    const [a, opened, b, fs] = [0, 1, 2, 3].map((i) =>
      /** @type {*} */ (result).getElseNull(i).value);

    expect(fs < a).toBe(true);
    expect(opened - a).toBe(1n);
    expect(b - opened).toBe(1n);
    expect(new Vat(ImportSources.CORE).capabilityElseNull('fileSystem'))
      .toBeNull();
  });

  test('vats sharing one host resolution have their own sequences and built-in objects', () => {
    const imports = StandardImports.of({ stdout: QUIET_SINK });
    const one     = new Vat(imports);
    const two     = new Vat(imports);
    const first   = evaluate(one, 'intrinsics.iota()').sequence;
    const out1    = /** @type {FabricOutputStream} */ (
      one.capabilityElseNull('stdout'));
    const out2    = /** @type {FabricOutputStream} */ (
      two.capabilityElseNull('stdout'));

    expect(evaluate(one, 'intrinsics.iota()').sequence).toBe(first + 1n);
    expect(evaluate(two, 'intrinsics.iota()').sequence).toBe(first);
    expect(out1).not.toBe(out2);
    expect(out1.sink).toBe(QUIET_SINK);
    expect(out2.sink).toBe(QUIET_SINK);
    expect(out1.iota.sequence).toBe(out2.iota.sequence);
  });

  test('numbers its intrinsics, its exit breaker, and its grant\'s objects, in order', () => {
    const bare = new Vat(ImportSources.CORE);

    expect(bare.intrinsics.iota.sequence).toBe(0n);
    expect(/** @type {FabricBreaker} */ (bare.intrinsics.vatExit).iota.sequence)
      .toBe(1n);
    expect(bare.makeIota().sequence).toBe(2n);

    const opener = Object.freeze({
      openSource: () => { throw new Error('nope'); },
      openOutput: () => { throw new Error('nope'); },
      kindOf:     () => null,
      subDirectory: () => { throw new Error('unused'); }
    });
    const full = new Vat(StandardImports.of({
      stdout: QUIET_SINK, stderr: QUIET_SINK, stdin: { read: () => 0 },
      fileSystem: opener, vats: VatMaker.STANDARD, debugger: true
    }));
    const dbg  = /** @type {FabricDebugger} */ (
      full.capabilityElseNull('debugger'));
    const seqs = [
      full.intrinsics.iota.sequence,
      /** @type {FabricBreaker} */ (full.intrinsics.vatExit).iota.sequence,
      dbg.iota.sequence,
      dbg.format.iota.sequence,
      ...BuiltIns.NAMES.slice(1).map((name) =>
        /** @type {*} */ (full.capabilityElseNull(name)).iota.sequence),
      full.makeIota().sequence
    ];

    expect(seqs).toStrictEqual([
      0n, 1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n, 9n, 10n
    ]);
  });

  test('`makeIota()` counts up', () => {
    const vat   = new Vat(ImportSources.CORE);
    const first = vat.makeIota();

    expect(first).toBeInstanceOf(FabricIota);
    expect(vat.makeIota().sequence).toBe(first.sequence + 1n);
    expect(vat.makeIota().sequence).toBe(first.sequence + 2n);
  });

  test('`intrinsics.iota()` makes the vat\'s next `iota`', () => {
    const vat   = new Vat(ImportSources.CORE);
    const first = evaluate(vat, 'intrinsics.iota()').sequence;

    expect(vat.makeIota().sequence).toBe(first + 1n);
    expect(evaluate(vat, 'intrinsics.iota().sequence').value).toBe(first + 2n);
  });

  test('the count goes on from one evaluation to the next', () => {
    const vat        = new Vat(ImportSources.CORE);
    const expression = FlanParser.parseExpression('[intrinsics.iota().sequence, intrinsics.iota().sequence]');
    const env        = envOf(vat);
    const first      = /** @type {*} */ (
      coreVat.prepareExpression(expression).evaluate(env));
    const second     = /** @type {*} */ (
      coreVat.prepareExpression(expression).evaluate(env));
    const base       = first.getElseNull(0).value;

    expect(first.getElseNull(1).value - base).toBe(1n);
    expect(second.getElseNull(0).value - base).toBe(2n);
    expect(second.getElseNull(1).value - base).toBe(3n);
  });

  test('each vat has its own count', () => {
    const one   = new Vat(ImportSources.CORE);
    const two   = new Vat(ImportSources.CORE);
    const first = evaluate(one, 'intrinsics.iota()').sequence;

    expect(evaluate(one, 'intrinsics.iota()').sequence).toBe(first + 1n);
    expect(evaluate(two, 'intrinsics.iota()').sequence).toBe(first);
  });

  test('a built-in object is the same object each time it is looked up', () => {
    const vat = new Vat(StandardImports.of({ stdout: QUIET_SINK }));

    expect(evaluate(vat, 'stdout').equals(evaluate(vat, 'stdout')))
      .toBe(true);
    expect(evaluate(vat, 'stdout.iota').equals(evaluate(vat, 'stdout.iota')))
      .toBe(true);
    expect(evaluate(vat, 'intrinsics.iota()').equals(evaluate(vat, 'intrinsics.iota()')))
      .toBe(false);
  });
});

describe('Vat#hasStackOf()', () => {
  const problem = new FabricPickle(
    new FabricSymbol('my.Oops@1'), new FabricInt(1n));
  const first   = new Vat(ImportSources.CORE);
  const second  = new Vat(ImportSources.CORE);
  const errorOf = (/** @type {?Vat} */ stackVat) => new FabricError(
    first.makeIota(), problem, null, [],
    stackVat?.globalEnvironment.iotaFactory ?? null).carrier;

  test('is so of an error whose stack is of the vat', () => {
    expect(first.hasStackOf(errorOf(null))).toBe(true);
    expect(first.hasStackOf(errorOf(first))).toBe(true);
    expect(first.hasStackOf(errorOf(second))).toBe(false);
    expect(second.hasStackOf(errorOf(second))).toBe(true);
  });

  test('is so of anything thrown which has no `Error`', () => {
    expect(first.hasStackOf(FlanRuntimeError.unboundVariable('x'))).toBe(true);
    expect(first.hasStackOf(new RangeError('x'))).toBe(true);
    expect(first.hasStackOf(null)).toBe(true);
  });
});

describe('the exit breaker', () => {
  /**
   * Evaluates an expression in a new vat, catching what its exit breaker
   * throws as a host does.
   *
   * @param {string} text The expression.
   * @returns {{ status: ?number, vat: Vat }} The exit status, or `null` if
   *   the expression did not exit; and the vat.
   */
  const run = (text) => {
    const vat = new Vat(ImportSources.CORE);

    try {
      evaluate(vat, text);
      return { status: null, vat };
    } catch (e) {
      const status = vat.exitStatusOf(e);

      if (status === null) {
        throw e;
      }

      return { status, vat };
    }
  };

  test('is every vat\'s own, in its intrinsics, not its `cap:`', () => {
    const one = new Vat(ImportSources.CORE);
    const two = new Vat(ImportSources.CORE);

    expect(one.capabilityElseNull('exit')).toBeNull();

    const exit = one.intrinsics.vatExit;

    expect(exit).toBeInstanceOf(FabricBreaker);
    expect(/** @type {FabricBreaker} */ (exit).isExit).toBe(true);
    expect(evaluate(one, 'intrinsics.exit')).toBe(exit);
    expect(two.intrinsics.vatExit).not.toBe(exit);

    const { iota } = /** @type {FabricBreaker} */ (exit);

    expect(iota.sequence < one.makeIota().sequence).toBe(true);
    expect(iota.name).toBe('exit');
  });

  test.each([
    ['intrinsics.exit.break()', 0],
    ['intrinsics.exit.break(0)', 0],
    ['intrinsics.exit.break(3)', 3],
    ['intrinsics.exit.break(255)', 255],
    ['1 + { intrinsics.exit.break(4); => 2 }', 4],
    ['(fn () => intrinsics.exit.break(5))()', 5],
    ['block k { try { intrinsics.exit.break(6) } finally { break k } }', 6],
    ['try { intrinsics.exit.break(7) } catch { } finally { intrinsics.exit.break(8) }', 7]
  ])('`%s` exits with status %p', (text, status) => {
    expect(run(text).status).toBe(status);
  });

  test('an expression which does not exit has no status', () => {
    expect(run('1 + 2').status).toBe(null);
  });

  test.each([
    ['intrinsics.exit.break(256)', 'Argument 1 of `.break()` must be from 0 to 255; got `256`.'],
    ['intrinsics.exit.break(-1)', 'Argument 1 of `.break()` must be from 0 to 255; got `-1`.'],
    ['intrinsics.exit.break("x")', 'Argument 1 of `.break()` must be an `Int`; got a value of class `String`.'],
    ['intrinsics.exit.break(1.0)', 'Argument 1 of `.break()` must be an `Int`; got a value of class `Float`.']
  ])('`%s` is an error', (text, message) => {
    expect(() => run(text)).toThrow(message);
  });

  test('an escape by another breaker, or an error, is not an exit', () => {
    const vat = new Vat(ImportSources.CORE);

    expect(vat.exitStatusOf(new Error('x'))).toBe(null);
    expect(new Vat(ImportSources.CORE).exitStatusOf(new Error('x'))).toBe(null);

    let thrown = null;

    try {
      evaluate(vat, 'const b = block k { => breaker k }; b.break(1)');
    } catch (e) {
      thrown = e;
    }

    expect(vat.exitStatusOf(thrown)).toBe(null);
  });

  test('an exit of one vat is not another\'s', () => {
    const one = new Vat(ImportSources.CORE);
    const two = new Vat(ImportSources.CORE);
    let thrown = null;

    try {
      evaluate(one, 'intrinsics.exit.break(6)');
    } catch (e) {
      thrown = e;
    }

    expect(one.exitStatusOf(thrown)).toBe(6);
    expect(two.exitStatusOf(thrown)).toBe(null);
  });

  test('after `finish()`, it is finished', () => {
    const { vat } = run('1');

    vat.finish();
    expect(() => evaluate(vat, 'intrinsics.exit.break(1)')).toThrow(
      'Cannot exit: the program has finished.');
    new Vat(ImportSources.CORE).finish();
  });
});

describe('an expression which produces `void`', () => {
  const sink = { printStr: () => null, printValue: () => null };
  const env  = () => envOf(new Vat(StandardImports.of({ stdout: sink })));

  test('`evaluateElseNull()` yields `null`, and `evaluate()` throws', () => {
    const expression = FlanParser.parseExpression('stdout.printStr("a")');

    expect(coreVat.prepareExpression(expression).evaluateElseNull(env()))
      .toBeNull();
    expect(() => coreVat.prepareExpression(expression).evaluate(env()))
      .toThrow(
        'Cannot use an expression which produces `void` as a result.');
    expect(prepare('(stdout.printStr("a"))').evaluateElseNull(env()))
      .toBeNull();
    expect(prepare('1').evaluateElseNull(env())).not.toBeNull();
  });

  test.each`
    text                               | message
    ${'stdout.printStr("a").class'}    | ${'`stdout.printStr("a").class`: Cannot use an expression which produces `void` as the receiver of a getter call.'}
    ${'(stdout.printStr("a"))[0]'}     | ${'`(stdout.printStr("a"))[0]`: Cannot use an expression which produces `void` as the receiver of a bracket form.'}
    ${'(fn f(x) => x)(stdout.printStr("a"))'} | ${'`stdout.printStr("a")`: Cannot use an expression which produces `void` as a call argument.'}
    ${'[stdout.printStr("a")]'}        | ${'`stdout.printStr("a")`: Cannot use an expression which produces `void` as a method argument.'}
    ${'{ a: stdout.printStr("a") }'}   | ${'`stdout.printStr("a")`: Cannot use an expression which produces `void` as a method argument.'}
    ${'[...stdout.printStr("a")]'}     | ${'`stdout.printStr("a")`: Cannot use an expression which produces `void` as a method argument.'}
  `('is an error where a value is required: $text', ({ text, message }) => {
    expect(() => prepare(text).evaluateElseNull(env()))
      .toThrow(message);
  });

  test('a function may produce `void`', () => {
    const quiet = new FabricFunction(new FabricIota(-9n, 'quiet'), 0,
      () => null);

    expect(quiet.call([])).toBeNull();
    expect(prepare('quiet()')
      .evaluateElseNull(env().with('quiet', quiet))).toBeNull();
  });
});

describe('a method with an optional argument', () => {
  const run = (text) => prepare(text)
    .evaluateElseNull(
      envOf(new Vat(StandardImports.of({ stdout: QUIET_SINK }))));

  test('takes the required arguments alone, or with the optional one', () => {
    expect(run('(5)."op -"()')).toStrictEqual(new FabricInt(-5n));
    expect(run('(5)."op -"(2)')).toStrictEqual(new FabricInt(3n));
    expect(run('(5)."op -"(...[2])')).toStrictEqual(new FabricInt(3n));
  });

  test.each`
    text                         | count
    ${'(5)."op -"(1, 2)'}        | ${2}
    ${'(5)."op -"(...[1, 2, 3])'} | ${3}
  `('throws for $count arguments', ({ text, count }) => {
    expect(() => run(text)).toThrow(
      `Method \`."op -"()\` takes 0 or 1 arguments; got ${count}.`);
  });
});

describe('a method an object lacks', () => {
  const run = (text) =>
    prepare(text).evaluate(
      envOf(new Vat(StandardImports.of({ stdout: QUIET_SINK }))));

  test.each`
    text               | message
    ${'stdout.florp'}  | ${'`stdout.florp`: Cannot get `.florp` of `stdout`: it has no such getter.'}
    ${'stdout.f(1)'}   | ${'`stdout.f(1)`: Cannot call `.f()` on `stdout`: it has no such method.'}
    ${'stdout[0]'}     | ${'`stdout[0]`: Cannot index `stdout`: it has no method `op []`.'}
    ${'stdout()'}      | ${'`stdout()`: Cannot call `stdout`: it has no method `op ()`.'}
    ${'stdout.sequence'} | ${'`stdout.sequence`: Cannot get `.sequence` of `stdout`: it has no such getter.'}
    ${'(1)()'}         | ${'`(1)()`: Cannot call a value of class `Int`.'}
  `('is reported of the object: $text', ({ text, message }) => {
    expect(() => run(text)).toThrow(message);
  });

  test.each`
    text             | message
    ${'thing.florp'} | ${'`thing.florp`: Cannot get `.florp` of an object which has no such getter.'}
    ${'thing.f(1)'}  | ${'`thing.f(1)`: Cannot call `.f()` on an object which has no such method.'}
    ${'thing[0]'}    | ${'`thing[0]`: Cannot index an object which has no method `op []`.'}
    ${'thing()'}     | ${'`thing()`: Cannot call an object which has no method `op ()`.'}
  `('is reported of an object with no name: $text', ({ text, message }) => {
    const thing = new FabricOutputStream(new FabricIota(0n), QUIET_SINK);
    const env   = envOf(new Vat(ImportSources.CORE)).with('thing', thing);

    expect(() => prepare(text).evaluate(env))
      .toThrow(message);
  });

  test('an `iota` which a vat makes has no name', () => {
    const vat = new Vat(ImportSources.CORE);

    expect(vat.makeIota().name).toBeNull();
    expect(prepare('intrinsics.iota().name')
      .evaluateElseNull(envOf(vat))).toBeNull();
  });
});
