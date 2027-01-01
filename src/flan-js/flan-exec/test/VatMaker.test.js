import {
  FabricArray, FabricBlob, FabricBoolean, FabricFunction, FabricInt,
  FabricMessage, FabricPickle, FabricRecord, FabricString, FabricSymbol,
  IotaFactory
} from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { FlanAst } from '@this/flan-ast';
import {
  ImportSources, PreparedExpression, StandardImports, Vat, VatMaker
} from '@this/flan-exec';
import { FlanParser, VatMains } from '@this/flan-parse';
import {
  BuiltIns, FabricDataFormats, FabricDebugger, FabricDebuggerFormat
} from '@this/std-builtins';
import {
  FabricError, FabricFileSystem, FabricForwarder, FabricInputStream,
  FabricIntrinsics, FabricOutputStream, FabricRewindableInputStream,
  FabricTerminal, FabricVat, FabricVats
} from '@this/std-core';
import { Utf8 } from '@this/util';
import { hostError } from 'flan-tester/unit/hostError.js';

import { MethodCaller } from '#p/MethodCaller';
import { VatSides } from '#p/VatSides';

/**
 * Makes a vat of a program's text with the given grant, as `vats.make()` does,
 * and initializes it with no arguments, as `vat.init()` does (unless asked not
 * to).
 *
 * @param {string} text The program's text.
 * @param {?FabricRecord} [grant] What the vat is granted, or `null` for
 *   nothing.
 * @param {boolean} [init] Whether to initialize it.
 * @returns {{ handle: *, caller: IotaFactory, face: * }} The vat's host
 *   side, the factory of the making vat's identities, and the vat's face,
 *   as the making vat has it (or `null` if not initialized).
 */
const make = (text, grant = null, init = true) => {
  const caller = new IotaFactory();
  const handle = VatMaker.STANDARD.make(
    FlanParser.parseProgram(text), caller, false, grant);
  const face   = init ? handle.init([], null) : null;

  return { handle, caller, face };
};

/**
 * Calls a vat's face, a forwarder to a function of the vat's, as a call of
 * it does.
 *
 * @param {*} face The face.
 * @param {...*} args The arguments.
 * @returns {*} What the call gives.
 */
const call = (face, ...args) => face.forward('op ()', args, new Map());

/**
 * Makes the keyword arguments of a top-level program's initialization: an
 * output stream as `resultFile`, collecting the text of each value written to
 * it, FVAL1 as `format`, and `print`.
 *
 * @param {Array<string>} [printed] Where the values written go, each as
 *   its `value`'s text.
 * @returns {Map<string, *>} The keyword arguments.
 */
const writingKeywords = (printed = []) => {
  const stream = new FabricOutputStream(new IotaFactory().makeIota(),
    Object.freeze({
      printStr:   () => null,
      printValue: (/** @type {*} */ value) => {
        printed.push(`${value.value}`);
      }
    }));

  return new Map([
    ['resultFile', stream],
    ['format', /** @type {*} */ (FabricDataFormats.forNameElseNull('fval1'))],
    ['print', new FabricRecord([])]
  ]);
};

/**
 * Calls a function, and gives the problem of what it throws.
 *
 * @param {() => *} fn The function.
 * @returns {?string} The problem's name (or a carried error's tag), or
 *   `null` if nothing was thrown.
 */
const problemOf = (fn) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof FlanRuntimeError) {
      return (e.value === null)
        ? e.problem?.name ?? null
        : e.value.problem.tag.string;
    }

    throw e;
  }

  return null;
};

/**
 * Calls a function, and gives what it throws.
 *
 * @param {() => *} fn The function.
 * @returns {FlanRuntimeError} What it threw.
 * @throws {Error} Thrown if it threw nothing.
 */
const errorOf = (fn) => {
  try {
    fn();
  } catch (e) {
    return /** @type {FlanRuntimeError} */ (e);
  }

  throw new Error('Nothing was thrown.');
};

/**
 * Makes the keyword arguments of a call of `vats.make()` with a grant.
 *
 * @param {Array<[string, *]>} entries The grant's entries.
 * @returns {Map<string, *>} The keyword arguments.
 */
const granting = (entries) => new Map([['grant', new FabricRecord(entries)]]);

describe('VatMaker', () => {
  test('makes a free name which the grant lacks an unbound variable, located by a fact', () => {
    const program = FlanParser.parseTopLevelProgram('a + b\nc', 'kid', 'it');
    const made    = (/** @type {?Array<string>} */ names) =>
      VatMaker.STANDARD.make(program, new IotaFactory(), false,
        (names === null)
          ? null
          : new FabricRecord(names.map((n) => [n, new FabricInt(1n)])));
    /** @type {*} */
    let error = null;

    try {
      made(['a']);
    } catch (e) {
      error = e;
    }

    expect(error).toBeInstanceOf(FlanRuntimeError);
    expect(error.problem.name).toBe('UnboundVariable');
    expect(error.problem.facts.reference).toBe('b');
    expect(error.problem.facts.span).toStrictEqual(
      { path: 'kid', start: 4, length: 1 });
    expect(() => made(['a', 'b', 'c'])).not.toThrow();
    expect(() => made(['a', 'b', 'c', 'd'])).not.toThrow();
    expect(() => made(null)).toThrow('Unbound variable: `a`.');
  });

  test('makes a vat whose `init` runs a program without `main`', () => {
    const { face } = make('=> 1 + 2');

    expect(face).toStrictEqual(new FabricInt(3n));
  });

  test('calls a program\'s `main`, whose face keeps its state across calls', () => {
    const { face } =
      make('let n = 0\nfn main() :: Function => fn (k) { n += k; return n }');

    expect(call(face, new FabricInt(1n)))
      .toStrictEqual(new FabricInt(1n));
    expect(call(face, new FabricInt(2n)))
      .toStrictEqual(new FabricInt(3n));
  });

  test('crosses an `iota` in and out as a stand-in, and back as itself', () => {
    const { face, caller } = make('fn main() => fn (x) => [x, x]');
    const iota               = caller.makeIota();
    const result             = /** @type {FabricArray} */ (
      call(face, new FabricArray([new FabricInt(1n), iota])));
    const [inner, again]     = [result.getElseNull(0), result.getElseNull(1)];

    // The vat's stand-in, crossing back, is the original again.
    expect(/** @type {*} */ (inner).getElseNull(1)).toBe(iota);
    expect(/** @type {*} */ (again).getElseNull(1)).toBe(iota);
  });

  test('crosses a message\'s arguments in and out, and back as themselves', () => {
    const { face, caller } = make(
      'fn main() => fn (m) => [m, m.args[0] == m.keywords[@k], m.args[0].sequence < intrinsics.iota().sequence]');
    const iota    = caller.makeIota();
    const message = new FabricMessage(new FabricSymbol('m'),
      new FabricArray([iota]), new FabricRecord([['k', iota]]));
    const result  = /** @type {FabricArray} */ (call(face, message));

    // In the vat, each argument is the one stand-in, made as it crossed.
    expect(result.getElseNull(1)).toBe(FabricBoolean.TRUE);
    expect(result.getElseNull(2)).toBe(FabricBoolean.TRUE);

    // Crossing back, the message holds the original again.
    const back = /** @type {FabricMessage} */ (result.getElseNull(0));

    expect(back.args.getElseNull(0)).toBe(iota);
    expect(back.keywords.getElseNull('k')).toBe(iota);
  });

  test('crosses an object as a forwarder, whose calls run in its own vat', () => {
    const { caller, face } =
      make('fn main() => fn (x) => [x, intrinsics.iota().sequence]');
    const forwarder = /** @type {*} */ (face);

    expect(forwarder).toBeInstanceOf(FabricForwarder);
    expect(forwarder.className).toBe('Forwarder');

    // Its `iota` is the making vat's next, in the order made.
    expect(forwarder.iota.sequence < caller.makeIota().sequence).toBe(true);

    const result = forwarder.forward('op ()', [new FabricInt(7n)], new Map());

    // The `iota` is made in the function's vat, from its own count.
    expect(result.getElseNull(0).value).toBe(7n);
    expect(result.getElseNull(1).value >= 0n).toBe(true);
  });

  test('makes an uncaught error again in the calling vat', () => {
    const { face } = make('fn main() => fn () => [1][@x]');

    expect(problemOf(() => call(face)))
      .toBe('core.problem.IndexNotInt@1');

    // The vat lives on.
    expect(problemOf(() => call(face)))
      .toBe('core.problem.IndexNotInt@1');
  });

  test('raises an error of the call itself as one of the calling vat\'s', () => {
    const { face } = make('fn main() => fn (x :: Int) => x.nope');
    const thrownBy = (/** @type {Array<*>} */ ...args) => {
      try {
        call(face, ...args);
      } catch (e) {
        return /** @type {*} */ (e);
      }

      throw new Error('Did not throw.');
    };

    // It is not an `Error` until it leaves the calling vat's code, and arose in
    // no built-in.
    for (const [args, problem] of [
      [[], 'ArgCount'],
      [[new FabricString('x')], 'NotAccepted']
    ]) {
      const error = thrownBy(.../** @type {Array<*>} */(args));

      expect(error.value).toBeNull();
      expect(error.problem.name).toBe(problem);
      expect(error.builtIns).toEqual([]);
    }

    // One of the vat's own code is made again.
    expect(thrownBy(new FabricInt(1n)).value).toBeInstanceOf(FabricError);
  });

  test('crosses the stack of an error it makes again', () => {
    const from  = VatSides.of(new IotaFactory());
    const to    = VatSides.of(new IotaFactory());
    const iota  = from.iotaFactory.makeIota();
    const error = new FabricError(from.iotaFactory.makeIota(),
      new FabricPickle(new FabricSymbol('my.Oops@1'), new FabricInt(1n)),
      null, new FabricArray([new FabricRecord([['at', iota]])]));
    const again = VatSides.remade(error, from, to);
    const held  = /** @type {*} */ (again.stack.getElseNull(0))
      .getElseNull('at');

    expect(held).not.toBe(iota);
    expect(held.sequence < to.iotaFactory.makeIota().sequence).toBe(true);
  });

  test('makes an `Error` again once in each vat, and the original again back home', () => {
    const from  = VatSides.of(new IotaFactory());
    const to    = VatSides.of(new IotaFactory());
    const cause = new FabricError(from.iotaFactory.makeIota(),
      new FabricPickle(new FabricSymbol('my.Why@1'), new FabricInt(2n)),
      null, new FabricArray([]));
    const error = new FabricError(from.iotaFactory.makeIota(),
      new FabricPickle(new FabricSymbol('my.Oops@1'), new FabricInt(1n)),
      cause, new FabricArray([]));
    const again = /** @type {*} */ (VatSides.cross(error, from, to));

    expect(again).toBeInstanceOf(FabricError);
    expect(again).not.toBe(error);
    expect(again.problem).toBe(error.problem);
    expect(again.cause).toBe(VatSides.cross(cause, from, to));
    expect(VatSides.cross(error, from, to)).toBe(again);
    expect(VatSides.remade(error, from, to)).toBe(again);
    expect(VatSides.cross(again, to, from)).toBe(error);
    expect(VatSides.cross(new FabricArray([error]), from, to))
      .toStrictEqual(new FabricArray([again]));
  });

  test('keeps which vat the stack of an `Error` is of, in each vat it crosses into', () => {
    const [first, second, third] =
      [1, 2, 3].map(() => VatSides.of(new IotaFactory()));
    const problem = new FabricPickle(
      new FabricSymbol('my.Oops@1'), new FabricInt(1n));
    const errorIn = (/** @type {*} */ side, /** @type {*} */ cause) =>
      new FabricError(side.iotaFactory.makeIota(), problem, cause, []);

    const error  = errorIn(first, null);
    const passed = VatSides.remade(error, first, second);
    const around = errorIn(second, passed);

    expect(error.stackVat).toBeNull();
    expect(passed.stackVat).toBe(first.iotaFactory);

    // It is made again from the original while there is one, and once the first
    // vat lets go of that, from what the second has.
    expect(VatSides.remade(passed, second, third).stackVat)
      .toBe(first.iotaFactory);
    first.clear();

    const fourth = VatSides.of(new IotaFactory());
    const again  = VatSides.remade(around, second, fourth);

    expect(again.stackVat).toBe(second.iotaFactory);
    expect(again.cause?.stackVat).toBe(first.iotaFactory);
  });

  test('makes an `Error` again with any number of errors inside it', () => {
    const from  = VatSides.of(new IotaFactory());
    const to    = VatSides.of(new IotaFactory());
    const tag   = new FabricSymbol('my.Oops@1');
    const depth = 100_000;

    const errorAround = (/** @type {*} */ payload, /** @type {*} */ cause) =>
      new FabricError(from.iotaFactory.makeIota(),
        new FabricPickle(tag, payload), cause, []);

    for (const nextOf of [
      (/** @type {*} */ e) => errorAround(new FabricInt(1n), e),
      (/** @type {*} */ e) => errorAround(new FabricArray([e]), null),
      (/** @type {*} */ e) => errorAround(new FabricArray([e]), e)
    ]) {
      const innermost = errorAround(new FabricInt(0n), null);
      let   error     = innermost;

      for (let i = 0; i < depth; i++) {
        error = nextOf(error);
      }

      let again = VatSides.remade(error, from, to);
      let count = 0;

      expect(VatSides.remade(error, from, to)).toBe(again);

      while (again.problem.payload instanceof FabricArray
          || (again.cause !== null)) {
        const payload = /** @type {*} */ (again.problem.payload);
        const held    = (payload instanceof FabricArray)
          ? /** @type {FabricError} */ (payload.getElseNull(0))
          : null;

        if ((held !== null) && (again.cause !== null)
            && (held !== again.cause)) {
          break;
        }

        again = /** @type {FabricError} */ (again.cause ?? held);
        count++;
      }

      expect(count).toBe(depth);
      expect(VatSides.remade(innermost, from, to)).toBe(again);
    }
  });

  test('numbers an `Error` before what its problem holds, then its cause, and then its stack', () => {
    const from   = VatSides.of(new IotaFactory());
    const to     = VatSides.of(new IotaFactory());
    const iotaOf = () => from.iotaFactory.makeIota();
    const tag    = new FabricSymbol('my.Oops@1');

    /** @type {(payload: *, cause: *, stack: Array<*>) => FabricError} */
    const errorAround = (payload, cause, stack) =>
      new FabricError(iotaOf(), new FabricPickle(tag, payload), cause,
        new FabricArray(stack));

    const [inProblem, inCause, inStack] = [iotaOf(), iotaOf(), iotaOf()];

    const shared = errorAround(new FabricInt(1n), null, []);
    const cause  = errorAround(new FabricArray([inCause, shared]), null, []);
    const error  = errorAround(
      new FabricArray([inProblem, shared]), cause, [inStack]);

    VatSides.cross(error, from, to);

    const sequences = [error, inProblem, shared, cause, inCause, inStack]
      .map((v) => {
        const crossed = /** @type {*} */ (VatSides.cross(v, from, to));

        return Number((crossed.iota ?? crossed).sequence);
      });

    expect(sequences.map((n) => n - sequences[0]))
      .toStrictEqual([0, 1, 2, 3, 4, 5]);
  });

  test('closes a stream made again with its original, either way', () => {
    const from    = VatSides.of(new IotaFactory());
    const to      = VatSides.of(new IotaFactory());
    let   closes  = 0;
    const made    = () => new FabricOutputStream(from.iotaFactory.makeIota(),
      { printStr: () => null, printValue: () => null,
        close: () => { closes++; } });
    const write   = (/** @type {*} */ stream) =>
      problemOf(() => stream._model_printStr(FabricString.from('x')));

    const first = made();
    const again = /** @type {*} */ (VatSides.cross(first, from, to));

    expect(again).not.toBe(first);
    again.close();
    expect([first.closed, closes, write(first)])
      .toStrictEqual([true, 1, 'StreamClosed']);
    first.close();
    expect(closes).toBe(1);

    const second    = made();
    const secondToo = /** @type {*} */ (VatSides.cross(second, from, to));

    second.close();
    expect([secondToo.closed, closes, write(secondToo)])
      .toStrictEqual([true, 2, 'StreamClosed']);
    secondToo.close();
    expect(closes).toBe(2);
  });

  test('remakes standard streams across vats, sends them to a third vat, and returns originals back home', () => {
    const writes  = [];
    const bytes   = Utf8.encode('1+2\n3\r\n  ]');
    let   at      = 0;
    let   inClose = 0;
    let   outClose = 0;
    const stdinSrc = {
      read: (buffer) => {
        const count = Math.min(buffer.length, bytes.length - at);

        buffer.set(bytes.subarray(at, at + count));
        at += count;
        return count;
      },
      close:      () => { inClose++; },
      isTerminal: true
    };
    const stdoutSink = {
      printStr:   (text) => writes.push(['out', text]),
      printValue: (v) => writes.push(['out-val', v.value]),
      close:      () => { outClose++; },
      isTerminal: true,
      columns:    96
    };
    const stderrSink = {
      printStr:   (text) => writes.push(['err', text]),
      printValue: (v) => writes.push(['err-val', v.value]),
      isTerminal: false,
      columns:    null
    };

    const vatA   = new Vat(StandardImports.of({
      stdin: stdinSrc, stdout: stdoutSink, stderr: stderrSink
    }));
    const sideA  = VatSides.of(
      /** @type {IotaFactory} */ (vatA.globalEnvironment.iotaFactory));
    const sideB  = VatSides.of(new IotaFactory());
    const sideC  = VatSides.of(new IotaFactory());
    const stdinA  = /** @type {FabricInputStream} */ (
      vatA.capabilityElseNull('stdin'));
    const stdoutA = /** @type {FabricOutputStream} */ (
      vatA.capabilityElseNull('stdout'));
    const stderrA = /** @type {FabricOutputStream} */ (
      vatA.capabilityElseNull('stderr'));

    // Remade in B: distinct objects, same class and name, stable per vat.
    const stdinB  = /** @type {FabricInputStream} */ (
      VatSides.cross(stdinA, sideA, sideB));
    const stdoutB = /** @type {FabricOutputStream} */ (
      VatSides.cross(stdoutA, sideA, sideB));
    const stderrB = /** @type {FabricOutputStream} */ (
      VatSides.cross(stderrA, sideA, sideB));

    expect(stdinB).toBeInstanceOf(FabricInputStream);
    expect(stdinB).not.toBe(stdinA);
    expect(stdoutB).toBeInstanceOf(FabricOutputStream);
    expect(stdoutB).not.toBe(stdoutA);
    expect(stderrB).toBeInstanceOf(FabricOutputStream);
    expect(stderrB).not.toBe(stderrA);
    expect(VatSides.cross(stdinA, sideA, sideB)).toBe(stdinB);
    expect(VatSides.cross(stdoutA, sideA, sideB)).toBe(stdoutB);

    // Sent back to A: the exact originals.
    expect(VatSides.cross(stdinB, sideB, sideA)).toBe(stdinA);
    expect(VatSides.cross(stdoutB, sideB, sideA)).toBe(stdoutA);
    expect(VatSides.cross(stderrB, sideB, sideA)).toBe(stderrA);

    // Sent on to C: distinct again, returning to A gives A's, to B gives B's.
    const stdinC  = /** @type {FabricInputStream} */ (
      VatSides.cross(stdinB, sideB, sideC));
    const stdoutC = /** @type {FabricOutputStream} */ (
      VatSides.cross(stdoutB, sideB, sideC));

    expect(stdinC).not.toBe(stdinA);
    expect(stdinC).not.toBe(stdinB);
    expect(VatSides.cross(stdinC, sideC, sideA)).toBe(stdinA);
    expect(VatSides.cross(stdinC, sideC, sideB)).toBe(stdinB);
    expect(VatSides.cross(stdoutC, sideC, sideA)).toBe(stdoutA);
    expect(VatSides.cross(stdoutC, sideC, sideB)).toBe(stdoutB);

    // Interleaved output across A, B, and C, with identical terminal getters.
    stdoutA._model_printStr(new FabricString('a'));
    stdoutB._model_printStr(new FabricString('b'));
    stdoutC._model_printStr(new FabricString('c'));
    stderrB._model_printStr(new FabricString('e'));
    expect(writes).toStrictEqual([
      ['out', 'a'], ['out', 'b'], ['out', 'c'], ['err', 'e']
    ]);
    expect(stdoutB['_model_get isTerminal']()).toBe(FabricBoolean.TRUE);
    expect(stdoutC['_model_get columns']()?.equals(FabricInt.from(96)))
      .toBe(true);
    expect(stderrB['_model_get isTerminal']()).toBe(FabricBoolean.FALSE);
    expect(stderrB['_model_get columns']()).toBeNull();
    expect(stdinB['_model_get isTerminal']()).toBe(FabricBoolean.TRUE);

    // Interleaved byte reads across A, B, and C share buffered bytes/position.
    expect(stdinA._model_readByte()).toStrictEqual(new FabricInt(49n)); // '1'
    expect(stdinB._model_readByte()).toStrictEqual(new FabricInt(43n)); // '+'
    expect(stdinC._model_readByte()).toStrictEqual(new FabricInt(50n)); // '2'
    expect(stdinB._model_readBytes(new FabricInt(3n)))
      .toStrictEqual(new FabricBlob(Utf8.encode('\n3\r')));
    expect(stdinA._model_readSome(new FabricInt(10n)))
      .toStrictEqual(new FabricBlob(Utf8.encode('\n  ]')));

    // Closing from C closes A and B too, calling underlying `close()` once.
    stdinC.close();
    stdoutC.close();
    expect([stdinA.closed, stdinB.closed, stdinC.closed, inClose])
      .toStrictEqual([true, true, true, 1]);
    expect([stdoutA.closed, stdoutB.closed, stdoutC.closed, outClose])
      .toStrictEqual([true, true, true, 1]);
    stdinA.close();
    stdoutA.close();
    expect([inClose, outClose]).toStrictEqual([1, 1]);
  });

  test('keeps a third vat\'s remade stream working after the middle vat ends', () => {
    const bytes = Utf8.encode('10 20 30');
    let   at    = 0;
    const vatA  = new Vat(StandardImports.of({
      vats:  VatMaker.STANDARD,
      stdin: {
        read: (buffer) => {
          const count = Math.min(buffer.length, bytes.length - at);

          buffer.set(bytes.subarray(at, at + count));
          at += count;
          return count;
        }
      }
    }));
    const vatsA = /** @type {FabricVats} */ (vatA.capabilityElseNull('vats'));
    const stdinA = /** @type {FabricInputStream} */ (
      vatA.capabilityElseNull('stdin'));
    const kidC = FlanParser.parseProgram(
      'let ?held\n'
      + 'fn main() :: Record => {\n'
      + '  take: fn (s :: Object) :: void { held = s },\n'
      + '  bytes: fn () => held.readBytes(3) ?? @end,\n'
      + '  stream: fn () :: Object => held\n'
      + '}');
    const kidB = FlanParser.parseProgram(
      'fn main() :: void { take(stdin) }');

    const vatC  = /** @type {FabricVat} */ (vatsA._model_make(kidC));
    const faceC = /** @type {FabricRecord} */ (vatC._model_init([]));
    const vatB  = /** @type {FabricVat} */ (vatsA._model_make(kidB, granting([
      ['stdin', stdinA], ['take', faceC.getElseNull('take')]
    ])));

    // B has `stdinA` (remade as `stdinB`) and passes it directly into C.
    vatB._model_init([]);

    expect(stdinA._model_readBytes(new FabricInt(3n)))
      .toStrictEqual(new FabricBlob(Utf8.encode('10 ')));
    expect(call(faceC.getElseNull('bytes')))
      .toStrictEqual(new FabricBlob(Utf8.encode('20 ')));

    // Ending B leaves C's stream sharing state with A and returning A's origin.
    vatB._model_end();
    expect(stdinA._model_readBytes(new FabricInt(3n)))
      .toStrictEqual(new FabricBlob(Utf8.encode('30')));
    expect(call(faceC.getElseNull('bytes')))
      .toStrictEqual(new FabricSymbol('end'));
    expect(call(faceC.getElseNull('stream'))).toBe(stdinA);
  });

  test('propagates host-closed source and sink state across vats', () => {
    let   inCloses  = 0;
    let   outCloses = 0;
    const bytes     = Utf8.encode('1 2');
    let   at        = 0;
    const inSrc     = {
      read: (buffer) => {
        const count = Math.min(buffer.length, bytes.length - at);

        buffer.set(bytes.subarray(at, at + count));
        at += count;
        return count;
      },
      closed: false,
      close:  () => { inCloses++; }
    };
    const outSink = {
      printStr:   () => null,
      printValue: () => null,
      closed:     false,
      close:      () => { outCloses++; }
    };
    const vatA  = new Vat(
      StandardImports.of({ stdin: inSrc, stdout: outSink }));
    const sideA = VatSides.of(
      /** @type {IotaFactory} */ (vatA.globalEnvironment.iotaFactory));
    const sideB = VatSides.of(new IotaFactory());
    const inA   = /** @type {FabricInputStream} */ (
      vatA.capabilityElseNull('stdin'));
    const outA  = /** @type {FabricOutputStream} */ (
      vatA.capabilityElseNull('stdout'));
    const inB   = /** @type {FabricInputStream} */ (
      VatSides.cross(inA, sideA, sideB));
    const outB  = /** @type {FabricOutputStream} */ (
      VatSides.cross(outA, sideA, sideB));
    expect(inA._model_readByte()).toStrictEqual(new FabricInt(49n));
    inSrc.closed   = true;
    outSink.closed = true;

    expect([inA.closed, inB.closed, outA.closed, outB.closed])
      .toStrictEqual([true, true, true, true]);
    expect(problemOf(() => inB._model_readByte())).toBe('StreamClosed');
    expect(problemOf(() => outB._model_printStr(new FabricString('x'))))
      .toBe('StreamClosed');
    inB.close();
    outB.close();
    expect([inCloses, outCloses]).toStrictEqual([0, 0]);
  });

  test('gives a standard stream a fresh sequence number when the receiving vat already has one', () => {
    const quiet = { printStr: () => null, printValue: () => null };
    const vatA  = new Vat(StandardImports.of({ stdout: quiet }));
    const vatB  = new Vat(StandardImports.of({ stdout: quiet }));
    const sideA = VatSides.of(
      /** @type {IotaFactory} */ (vatA.globalEnvironment.iotaFactory));
    const sideB = VatSides.of(
      /** @type {IotaFactory} */ (vatB.globalEnvironment.iotaFactory));
    const outA  = /** @type {FabricOutputStream} */ (
      vatA.capabilityElseNull('stdout'));
    const outB  = /** @type {FabricOutputStream} */ (
      vatB.capabilityElseNull('stdout'));
    const remade = /** @type {FabricOutputStream} */ (
      VatSides.cross(outA, sideA, sideB));

    expect(remade).not.toBe(outA);
    expect(remade).not.toBe(outB);
    expect(remade.iota.sequence >= 0n).toBe(true);
    expect(remade.iota.sequence).not.toBe(outB.iota.sequence);
    expect(VatSides.cross(remade, sideB, sideA)).toBe(outA);
  });

  test('remakes every built-in capability kind with a fresh `0+` `iota` and returns the original back home', () => {
    const quiet  = { printStr: () => null, printValue: () => null };
    const opener = {
      openSource: () => { throw new Error('unused'); },
      openOutput: () => { throw new Error('unused'); },
      kindOf:     () => null,
      subDirectory: () => { throw new Error('unused'); }
    };
    const vatA   = new Vat(StandardImports.of({
      stdout: quiet, stderr: quiet, stdin: { read: () => 0 },
      fileSystem: opener, vats: VatMaker.STANDARD, debugger: true
    }));
    const vatB   = new Vat(ImportSources.CORE);
    const vatC   = new Vat(ImportSources.CORE);
    const sideA  = VatSides.of(
      /** @type {IotaFactory} */ (vatA.globalEnvironment.iotaFactory));
    const sideB  = VatSides.of(
      /** @type {IotaFactory} */ (vatB.globalEnvironment.iotaFactory));
    const sideC  = VatSides.of(
      /** @type {IotaFactory} */ (vatC.globalEnvironment.iotaFactory));

    /** @type {Array<[string, Function]>} */
    const expectedClasses = [
      ['stdout', FabricOutputStream],
      ['stderr', FabricOutputStream],
      ['stdin', FabricInputStream],
      ['fileSystem', FabricFileSystem],
      ['terminal', FabricTerminal],
      ['vats', FabricVats],
      ['debugger', FabricDebugger]
    ];

    for (const [name, cls] of expectedClasses) {
      const orig   = /** @type {*} */ (vatA.capabilityElseNull(name));
      const remade = /** @type {*} */ (VatSides.cross(orig, sideA, sideB));

      expect(remade).toBeInstanceOf(cls);
      expect(remade).not.toBe(orig);
      expect(remade.iota.sequence >= 0n).toBe(true);
      expect(remade.iota.name).toBe(name);
      expect(VatSides.cross(remade, sideB, sideA)).toBe(orig);
    }

    // `debugger.format` accessed off a remade `debugger` returns the original
    // `debugger.format` and forwards cleanly to a third vat.
    const dbgA = /** @type {FabricDebugger} */ (
      vatA.capabilityElseNull('debugger'));
    const dbgB = /** @type {FabricDebugger} */ (
      VatSides.cross(dbgA, sideA, sideB));
    const fmtC = /** @type {FabricDebuggerFormat} */ (
      VatSides.cross(dbgB.format, sideB, sideC));

    expect(dbgB.format).toBeInstanceOf(FabricDebuggerFormat);
    expect(dbgB.format.iota.sequence >= 0n).toBe(true);
    expect(VatSides.cross(dbgB.format, sideB, sideA)).toBe(dbgA.format);
    expect(fmtC).toBeInstanceOf(FabricDebuggerFormat);
    expect(VatSides.cross(fmtC, sideC, sideA)).toBe(dbgA.format);
    expect(VatSides.cross(fmtC, sideC, sideB)).toBe(dbgB.format);

    // Crossing `debugger.format` alone also remakes its `debugger` and returns
    // the original back home.
    const sideD = VatSides.of(new IotaFactory());
    const fmtD  = /** @type {FabricDebuggerFormat} */ (
      VatSides.cross(dbgA.format, sideA, sideD));

    expect(fmtD).toBeInstanceOf(FabricDebuggerFormat);
    expect(fmtD.iota.sequence >= 0n).toBe(true);
    expect(VatSides.cross(fmtD, sideD, sideA)).toBe(dbgA.format);

    // Per-vat `intrinsics` and `exit` cross as forwarders; shared
    // `core:intrinsics` crosses as itself.
    const fwdIntrinsics = /** @type {FabricForwarder} */ (
      VatSides.cross(vatA.intrinsics, sideA, sideB));
    const fwdExit = /** @type {FabricForwarder} */ (
      VatSides.cross(/** @type {*} */ (vatA.intrinsics.vatExit), sideA, sideB));

    expect(fwdIntrinsics).toBeInstanceOf(FabricForwarder);
    expect(fwdIntrinsics.iota.sequence >= 0n).toBe(true);
    expect(VatSides.cross(fwdIntrinsics, sideB, sideA)).toBe(vatA.intrinsics);
    expect(fwdExit).toBeInstanceOf(FabricForwarder);
    expect(fwdExit.iota.sequence >= 0n).toBe(true);
    expect(VatSides.cross(fwdExit, sideB, sideA)).toBe(vatA.intrinsics.vatExit);
    expect(VatSides.cross(FabricIntrinsics.STANDARD, sideA, sideB))
      .toBe(FabricIntrinsics.STANDARD);
  });

  test('resolves `fileSystem` and `vats` to the receiving vat\'s own over the same facility, and remakes them over a different one', () => {
    const makeOpener = () => ({
      openSource: () => { throw new Error('unused'); },
      openOutput: () => { throw new Error('unused'); },
      kindOf:     () => null,
      subDirectory: () => { throw new Error('unused'); }
    });
    const makeVatFacility = () => ({
      make: (/** @type {*} */ p, /** @type {*} */ i) =>
        VatMaker.STANDARD.make(p, i)
    });
    const opener1 = makeOpener();
    const opener2 = makeOpener();
    const maker1  = makeVatFacility();
    const maker2  = makeVatFacility();
    const vatA    = new Vat(StandardImports.of(
      { fileSystem: opener1, vats: maker1 }));
    const vatB    = new Vat(StandardImports.of(
      { fileSystem: opener1, vats: maker1 }));
    const vatC    = new Vat(StandardImports.of(
      { fileSystem: opener2, vats: maker2 }));
    const vatD    = new Vat(ImportSources.CORE);
    const sideOf  = (/** @type {Vat} */ vat) => VatSides.of(
      /** @type {IotaFactory} */ (vat.globalEnvironment.iotaFactory));
    const [sideA, sideB, sideC, sideD] = [vatA, vatB, vatC, vatD].map(sideOf);
    const fsA   = /** @type {FabricFileSystem} */ (
      vatA.capabilityElseNull('fileSystem'));
    const fsB   = /** @type {FabricFileSystem} */ (
      vatB.capabilityElseNull('fileSystem'));
    const fsC   = /** @type {FabricFileSystem} */ (
      vatC.capabilityElseNull('fileSystem'));
    const vatsA = /** @type {FabricVats} */ (vatA.capabilityElseNull('vats'));
    const vatsB = /** @type {FabricVats} */ (vatB.capabilityElseNull('vats'));
    const vatsC = /** @type {FabricVats} */ (vatC.capabilityElseNull('vats'));

    // Same host facility: resolves to B's own and back to A's own, without
    // tagging B's own as remade from A.
    expect(VatSides.cross(fsA, sideA, sideB)).toBe(fsB);
    expect(VatSides.cross(vatsA, sideA, sideB)).toBe(vatsB);
    expect(VatSides.cross(fsB, sideB, sideA)).toBe(fsA);
    expect(VatSides.cross(vatsB, sideB, sideA)).toBe(vatsA);

    const fsD   = /** @type {FabricFileSystem} */ (
      VatSides.cross(fsB, sideB, sideD));
    const vatsD = /** @type {FabricVats} */ (
      VatSides.cross(vatsB, sideB, sideD));

    expect(VatSides.cross(fsD, sideD, sideB)).toBe(fsB);
    expect(VatSides.cross(vatsD, sideD, sideB)).toBe(vatsB);

    // Different host facility: remakes over A's facility with a fresh `0+`
    // `iota`, distinct from C's own, and returns A's original back home.
    const fsInC   = /** @type {FabricFileSystem} */ (
      VatSides.cross(fsA, sideA, sideC));
    const vatsInC = /** @type {FabricVats} */ (
      VatSides.cross(vatsA, sideA, sideC));

    expect(fsInC).toBeInstanceOf(FabricFileSystem);
    expect(fsInC).not.toBe(fsA);
    expect(fsInC).not.toBe(fsC);
    expect(fsInC.opener).toBe(opener1);
    expect(fsInC.iota.sequence >= 0n).toBe(true);
    expect(VatSides.cross(fsInC, sideC, sideA)).toBe(fsA);

    expect(vatsInC).toBeInstanceOf(FabricVats);
    expect(vatsInC).not.toBe(vatsA);
    expect(vatsInC).not.toBe(vatsC);
    expect(vatsInC.maker).toBe(maker1);
    expect(vatsInC.iota.sequence >= 0n).toBe(true);
    expect(VatSides.cross(vatsInC, sideC, sideA)).toBe(vatsA);
  });

  test('crosses user objects named like built-ins as forwarders rather than capabilities', () => {
    const sideA = VatSides.of(new IotaFactory());
    const sideB = VatSides.of(new IotaFactory());
    const names = [...BuiltIns.NAMES, 'debuggerFormat', 'exit', 'intrinsics'];

    for (const name of names) {
      const fake = new FabricFunction(sideA.iotaFactory.makeIota(name), 0,
        () => new FabricInt(1n));
      const crossed = /** @type {FabricForwarder} */ (
        VatSides.cross(fake, sideA, sideB));

      expect(crossed).toBeInstanceOf(FabricForwarder);
      expect(crossed.iota.name).toBe(name);
      expect(crossed.iota.sequence >= 0n).toBe(true);
      expect(VatSides.cross(crossed, sideB, sideA)).toBe(fake);
    }
  });

  test('ends the vat on an error which ends the run', () => {
    const { face } = make('fn main() => fn () => 1 << 600000');

    expect(problemOf(() => call(face)))
      .toBe('core.problem.VatEnded@1');
    expect(problemOf(() => call(face)))
      .toBe('core.problem.VatEnded@1');
  });

  test('keeps the stack of an error which ends the vat in the cause', () => {
    const { face }   =
      make('fn grow(n) => [1, (n): 2]\nfn main() => fn go(n) => grow(n)');
    const causeOf    = () =>
      errorOf(() => call(face, new FabricInt(4294967295n))).value.cause;
    const framesOf   = (cause) => {
      const stack  = cause.stack;
      const result = [];

      for (let i = 0; i < stack.length; i++) {
        const frame = stack.getElseNull(i);

        result.push([
          frame.getElseNull('name').string,
          frame.getElseNull('span').getElseNull('start')?.value ?? null
        ]);
      }

      return result;
    };

    const first = causeOf();

    expect(first.problem.tag.string).toBe('core.problem.ArrayTooLong@1');
    expect(framesOf(first)).toStrictEqual(
      [['with', null], ['grow', 14n], ['go', 51n]]);

    // And so does every later call's.
    expect(framesOf(causeOf())).toStrictEqual(framesOf(first));
  });

  test('gives a stack no frame for the call of `main`, with spans or without', () => {
    const program = FlanParser.parseProgram('fn f() { throw #a@1(1) }\n'
      + 'fn main() { => try { => f() } catch (e) { => e.stack } }');

    for (const p of [program, FlanAst.withoutSpans(program)]) {
      const handle = VatMaker.STANDARD.make(p, new IotaFactory(), false, null);
      const stack  = /** @type {*} */ (handle.init([], null));

      expect([0, 1].map((i) => stack.getElseNull(i).getElseNull('name').string))
        .toEqual(['f', 'main']);
      expect(stack.length).toBe(2);
    }
  });

  test('gives the cause no stack for an ending by `exit`', () => {
    const { face } = make(
      'fn f() => intrinsics.exit.break(2)\nfn main() => fn () => f()');

    const cause = errorOf(() => call(face)).value.cause;

    expect(cause.problem.tag.string).toBe('core.problem.Exited@1');
    expect(cause.stack.length).toBe(0);
  });

  test('gives a host which runs a top-level program as a controller would the vat\'s ending on an engine\'s failure', () => {
    const handle = VatMaker.STANDARD.make(FlanParser.parseTopLevelProgram(
      '(fn f(n) => f(n + 1))(0)'), new IotaFactory(), true);
    const face   = /** @type {FabricForwarder} */
      (handle.init([], writingKeywords()));
    const error  = /** @type {*} */
      (errorOf(() => face.forward('run', [], new Map())));

    expect(face).toBeInstanceOf(FabricForwarder);
    expect(error.value.problem.tag.string).toBe('core.problem.VatEnded@1');
    expect(error.value.cause.problem.tag.string)
      .toBe('core.problem.EngineFailure@1');
    expect(handle.endReasonElseNull()?.tag.string)
      .toBe('core.problem.EngineFailure@1');
  });

  test('ends the vat on an engine\'s failure which a `finally` would swallow', () => {
    const { handle, face } = make('fn overflow(n) => overflow(n + 1)\n'
      + 'fn main() => fn () { try { overflow(0) } finally { return 1 } }');

    expect(problemOf(() => call(face))).toBe('core.problem.VatEnded@1');
    expect(handle.endReasonElseNull()?.tag.string)
      .toBe('core.problem.EngineFailure@1');
  });

  test('ends the vat on its `exit`, and not the making one', () => {
    const { face } = make('fn main() => fn () => intrinsics.exit.break(2)');

    expect(problemOf(() => call(face))).toBe('core.problem.VatEnded@1');
  });

  test('grants an `iota` as a stand-in of the vat\'s own', () => {
    const iota       = new IotaFactory().makeIota();
    const { face }   =
      make('=> [x.sequence < intrinsics.iota().sequence, x.class]',
        new FabricRecord([['x', iota]]));
    const result     = /** @type {FabricArray} */ (face);

    expect(/** @type {*} */ (result.getElseNull(0)).value).toBe(true);
  });

  test('grants data under any name', () => {
    const { face } = make('=> n',
      new FabricRecord([['n', new FabricString('hi')]]));

    expect(face).toStrictEqual(new FabricString('hi'));
  });

  test('binds a program\'s names to its grant, with `main` or without', () => {
    const grant = new FabricRecord([['n', new FabricString('hi')]]);

    expect(make('fn main() => n', grant).face)
      .toStrictEqual(new FabricString('hi'));
    expect(make('const m = n\nfn main() => m', grant).face)
      .toStrictEqual(new FabricString('hi'));
  });

  test('crosses the whole grant into the vat as it is made, the program running none', () => {
    const calls  = [];
    const caller = new IotaFactory();
    const object = new FabricFunction(caller.makeIota('f'), 0, () => {
      calls.push('f');
      return null;
    });
    const handle = VatMaker.STANDARD.make(
      FlanParser.parseProgram('f()\n=> f.iota.sequence < intrinsics.iota().sequence'),
      caller, true, new FabricRecord([['f', object], ['g', object]]));

    expect(calls).toStrictEqual([]);
    expect(handle.init([], null)).toBe(FabricBoolean.TRUE);
    expect(calls).toStrictEqual(['f']);
  });

  test('lets a vat call a function of a host which waits on it, but not one of a vat which does', () => {
    const program = FlanParser.parseProgram('=> fn () => f()');
    const faceFor = (/** @type {boolean} */ forHost) => {
      const caller = new IotaFactory();
      /** @type {*} */
      let   inner  = null;
      const f      = new FabricFunction(caller.makeIota('f'), 0, () =>
        ((inner === null) ? new FabricInt(1n) : inner()));
      const faceOf = () => VatMaker.STANDARD.make(program, caller, forHost,
        new FabricRecord([['f', f]])).init([], null);
      const face   = /** @type {*} */ (faceOf());
      const other  = /** @type {*} */ (faceOf());

      return () => {
        // The first call of the function calls another vat, which calls it.
        inner = () => {
          inner = null;
          return other.forward('op ()', [], new Map());
        };

        return face.forward('op ()', [], new Map());
      };
    };

    expect(faceFor(true)()).toStrictEqual(new FabricInt(1n));
    expect(problemOf(faceFor(false))).toBe('core.problem.VatBlocked@1');
  });

  test('throws for an unbound variable as the vat is made, with `main` or without', () => {
    expect(problemOf(() => make('fn main() => x', null, false)))
      .toBe('UnboundVariable');
    expect(problemOf(() => make('=> x', null, false))).toBe('UnboundVariable');
  });

  test.each([
    ['fn main() => f()\nfn f() => zork', 'UnboundVariable', 27, 4],
    ['import { foo } from core:base\nfn main() => foo', 'ImportNoName', 0, 29],
    ['import ns from core:base\nfn main() => ns.zip', 'ImportNoNamespaceName',
      38, 6],
    ['import { x } from nope:x\nfn main() => x', 'ImportNoSource', 0, 24]
  ])('locates a made program\'s error by its span fact: %j',
    (text, name, start, length) => {
      const error = errorOf(() => VatMaker.STANDARD.make(
        FlanParser.parseProgram(text, 'made'), new IotaFactory()));

      expect(error.problem?.name).toBe(name);
      expect(error.problem?.facts.span).toEqual(
        { path: 'made', start, length });

      // It has no location of its own: it is located in the making program.
      expect(error.span).toBeNull();
    });
});

describe('`vats`, as a vat has it', () => {
  test('a vat has `vats` if its resolution has a vat maker', () => {
    const withIt = new Vat(StandardImports.of({ vats: VatMaker.STANDARD }));
    const without = new Vat(StandardImports.of({}));

    expect(withIt.capabilityElseNull('vats')).toBeInstanceOf(FabricVats);
    expect(without.capabilityElseNull('vats')).toBeNull();
    expect(Vat.grantNamesOf(StandardImports.of({ vats: VatMaker.STANDARD })))
      .toContain('vats');
  });

  test('`make` gives a `Vat`, whose `init` gives its face', () => {
    const vat  = new Vat(StandardImports.of({ vats: VatMaker.STANDARD }));
    const vats = /** @type {FabricVats} */ (vat.capabilityElseNull('vats'));
    const made = vats._model_make(FlanParser.parseProgram('=> 7 + n'),
      granting([['n', new FabricInt(1n)]]));

    expect(made).toBeInstanceOf(FabricVat);
    expect(made._model_init([])).toStrictEqual(new FabricInt(8n));
  });

  test('`make` takes a grant which is a record, and nothing else', () => {
    const vat  = new Vat(StandardImports.of({ vats: VatMaker.STANDARD }));
    const vats = /** @type {FabricVats} */ (vat.capabilityElseNull('vats'));

    expect(() => vats._model_make(FlanParser.parseProgram('=> 7'),
      new Map([['grant', new FabricInt(1n)]]))).toThrow(
      'Keyword argument `grant` must be a `Record`; got a value of class `Int`.');
  });

  test('`init` passes its positional and keyword arguments on', () => {
    const vat  = new Vat(StandardImports.of({ vats: VatMaker.STANDARD }));
    const vats = /** @type {FabricVats} */ (vat.capabilityElseNull('vats'));
    const made = /** @type {FabricVat} */ (vats._model_make(
      FlanParser.parseProgram('fn main(x, k: k) => [x, k]')));

    expect(made._model_init([new FabricInt(1n)],
      new Map([['k', new FabricInt(2n)]]))).toStrictEqual(
      new FabricArray([new FabricInt(1n), new FabricInt(2n)]));
  });
});

describe('a vat made with no program', () => {
  /**
   * Makes one, as a program does.
   *
   * @returns {{ vat: FabricVat, loader: * }} The vat, and its loader.
   */
  function makeEmpty() {
    const maker = new Vat(StandardImports.of({ vats: VatMaker.STANDARD }));
    const vats  = /** @type {FabricVats} */ (maker.capabilityElseNull('vats'));
    const vat   = vats._model_make();

    return { vat, loader: vat['_model_get loader']() };
  }

  test('has one loader, which takes a number only when it is asked for', () => {
    const maker = new Vat(StandardImports.of({ vats: VatMaker.STANDARD }));
    const vats  = /** @type {FabricVats} */ (maker.capabilityElseNull('vats'));
    const vat   = vats._model_make();
    const other = vats._model_make();
    const seq   = (object) => object.iota.sequence;

    expect(seq(other)).toBe(seq(vat) + 1n);
    expect(seq(vat['_model_get loader']())).toBe(seq(vat) + 2n);
    expect(vat['_model_get loader']()).toBe(vat['_model_get loader']());
  });

  test('evaluates a module only as it is initialized', () => {
    const { vat, loader }        = makeEmpty();
    const { prototype }          = PreparedExpression;
    const { evaluateElseNull }   = prototype;
    let   count                  = 0;

    // This is all of the evaluating there is, but for that of system modules.
    prototype.evaluateElseNull = function (env) {
      count++;
      return evaluateElseNull.call(this, env);
    };

    try {
      loader._model_addProgram(
        FlanParser.parseProgram('import { x } from module:a; => x'));
      loader._model_addName(new FabricString('a'), new FabricSymbol('file'));
      loader._model_addModule(new FabricString('a'),
        FlanParser.parseModule('export const x = 5'));
      expect(count).toBe(0);
      expect(vat._model_init([])).toStrictEqual(new FabricInt(5n));
      expect(count).toBe(2);
    } finally {
      prototype.evaluateElseNull = evaluateElseNull;
    }
  });

  test('makes the init function only as it is initialized', () => {
    const { prototype }        = PreparedExpression;
    const { evaluateElseNull } = prototype;
    let   count                = 0;

    prototype.evaluateElseNull = function (env) {
      count++;
      return evaluateElseNull.call(this, env);
    };

    try {
      const { handle } = make('=> 1', null, false);

      expect(count).toBe(0);
      expect(handle.init([], null)).toStrictEqual(new FabricInt(1n));
      expect(count).toBe(1);
    } finally {
      prototype.evaluateElseNull = evaluateElseNull;
    }
  });

  test('is not ended by an initialization which comes too early', () => {
    const { vat, loader } = makeEmpty();

    expect(() => vat._model_init([])).toThrow('The vat has no program yet.');
    loader._model_addProgram(FlanParser.parseProgram('=> 5'));
    expect(vat._model_init([])).toStrictEqual(new FabricInt(5n));
  });
});

describe('initializing a vat', () => {
  test('a second `init` is an error', () => {
    const { handle } = make('=> 1', null, false);

    expect(handle.initialized).toBe(false);
    expect(handle.init([], null)).toStrictEqual(new FabricInt(1n));
    expect(handle.initialized).toBe(true);
    expect(problemOf(() => handle.init([], null)))
      .toBe('VatAlreadyInitialized');
  });

  test('`init` calls `main` with its arguments, after the top level', () => {
    const { handle } = make(
      'let n = 1\nn = n + 1\nfn main(k) :: Int => n + k', null, false);

    expect(handle.init([new FabricInt(10n)], null))
      .toStrictEqual(new FabricInt(12n));
  });

  test.each([
    ['a positional argument', [new FabricInt(1n)], null,
      'ArgCount', 'Method `.init()` takes 0 arguments; got 1.'],
    ['a keyword argument', [], new Map([['k', new FabricInt(1n)]]),
      'KeywordUnknown', 'Method `.init()` does not take the keyword argument `k`.']
  ])('an argument which the program does not take is an error for the call to locate, and ends the vat: %s',
    (label_unused, args, keywords, name, message) => {
      const { handle } = make('=> 1', null, false);
      const error      = errorOf(() => handle.init(args, keywords));

      // A problem which is not an `Error` yet, with no span, as a built-in
      // method's own error is.
      expect(error.value).toBeNull();
      expect(error.span).toBeNull();
      expect(error.problem?.name).toBe(name);
      expect(error.message).toBe(message);
      expect(handle.endReasonElseNull().tag.string)
        .toBe('core.problem.VatInitFailed@1');
    });

  test('a missing keyword argument in the program is the program\'s error', () => {
    const { handle } = make('const f = fn (k: k) => k\n=> f()', null, false);

    expect(problemOf(() => handle.init([], null)))
      .toBe('core.problem.KeywordMissing@1');
  });

  test('an initialization which fails ends the vat', () => {
    const { handle } = make('[1][@x]\nfn main() :: Int => 1', null, false);

    expect(problemOf(() => handle.init([], null))).toBe('core.problem.IndexNotInt@1');
    expect(handle.ended).toBe(true);
    expect(handle.endReasonElseNull().tag.string)
      .toBe('core.problem.VatInitFailed@1');
  });
});

describe('ending a vat', () => {
  test('`end()` ends a running vat, idempotently', () => {
    const { handle, face } = make('fn main() => fn (x) => x');

    expect(handle.ended).toBe(false);
    expect(handle.endReasonElseNull()).toBeNull();
    expect(call(face, new FabricInt(5n))).toStrictEqual(new FabricInt(5n));

    handle.end();
    expect(handle.ended).toBe(true);
    expect(handle.endReasonElseNull().tag.string)
      .toBe('core.problem.EndedByController@1');

    handle.end();
    expect(handle.endReasonElseNull().tag.string)
      .toBe('core.problem.EndedByController@1');
    expect(problemOf(() => call(face, new FabricInt(1n))))
      .toBe('core.problem.VatEnded@1');
  });

  test('a forwarder for an object of an ended vat lets go of it, and its calls raise `VatEnded`', () => {
    const { handle, caller, face } = make('fn main() => fn (x) => x');
    const forwarder                = /** @type {*} */ (face);
    const originSide               = forwarder.originSide;

    expect(originSide.originElseNull(forwarder)).not.toBeNull();

    handle.end();
    expect(originSide.originElseNull(forwarder)).toBeNull();
    expect(problemOf(() => call(face, new FabricInt(1n))))
      .toBe('core.problem.VatEnded@1');

    // Passed on to another vat, it crosses as an object of the vat holding
    // it, and a call through what stands for it there raises `VatEnded` too.
    const other  = VatSides.of(new IotaFactory());
    const passed =
      /** @type {*} */ (VatSides.cross(face, VatSides.of(caller), other));

    expect(passed).toBeInstanceOf(FabricForwarder);
    expect(passed).not.toBe(face);
    expect(problemOf(() => call(passed, new FabricInt(1n))))
      .toBe('core.problem.VatEnded@1');
  });

  test('the end reason is the problem which ended the vat', () => {
    const exits = make('fn main() => fn () => intrinsics.exit.break(3)');

    problemOf(() => call(exits.face));
    expect(exits.handle.ended).toBe(true);

    const reason = exits.handle.endReasonElseNull();

    expect(reason.tag.string).toBe('core.problem.Exited@1');
    expect(reason.payload.getElseNull('status'))
      .toStrictEqual(new FabricInt(3n));

    // `end()` after another ending keeps that ending.
    exits.handle.end();
    expect(exits.handle.endReasonElseNull().tag.string)
      .toBe('core.problem.Exited@1');
  });

  test('`whenEnded()` calls its function once the vat ends, or at once', () => {
    const { handle } = make('=> 1');
    const calls      = [];

    handle.whenEnded(() => calls.push('first'));
    expect(calls).toStrictEqual([]);
    handle.end();
    expect(calls).toStrictEqual(['first']);
    handle.whenEnded(() => calls.push('second'));
    expect(calls).toStrictEqual(['first', 'second']);
  });

  test('ending a vat closes the files it opened', () => {
    let closed   = 0;
    const opener = {
      openSource: () => { throw new Error('unused'); },
      openOutput: () => ({ write: () => null, close: () => { closed++; } }),
      kindOf:     () => null,
      subDirectory: () => { throw new Error('unused'); }
    };
    const parent = new Vat(StandardImports.of({
      fileSystem: opener, vats: VatMaker.STANDARD
    }));
    const vats   = /** @type {FabricVats} */ (parent.capabilityElseNull('vats'));
    const made   = vats._model_make(
      FlanParser.parseProgram(
        'unused const out = fileSystem.openWrite("x")\n=> 1'),
      granting([['fileSystem', parent.capabilityElseNull('fileSystem')]]));

    made._model_init([]);
    expect(closed).toBe(0);
    made._model_end();
    expect(closed).toBe(1);
  });

  test('ending a vat ends the vats it made, at any depth', () => {
    /** @type {Array<*>} */
    const handles = [];
    const maker   = {
      make: (program, iotas, forHost, grant) => {
        const handle = VatMaker.STANDARD.make(program, iotas, forHost, grant);
        handles.push(handle);
        return handle;
      }
    };
    const parent = new Vat(StandardImports.of({ vats: maker }));
    const vats   = /** @type {FabricVats} */ (parent.capabilityElseNull('vats'));
    const grandchild = 'import dataFormats from core:dataFormats\n'
      + '=> vats.make(dataFormats.flanCode.parse("=> 1")).init()';
    const made = vats._model_make(
      FlanParser.parseProgram(
        'import dataFormats from core:dataFormats\n'
        + 'const c = vats.make(dataFormats.flanCode.parse('
        + `${JSON.stringify(grandchild)}), grant: { :vats })\n`
        + '=> c.init()'),
      granting([['vats', vats]]));

    expect(made._model_init([])).toStrictEqual(new FabricInt(1n));
    expect(handles.length).toBe(3);
    expect(handles.map((h) => h.ended)).toStrictEqual([false, false, false]);

    made._model_end();
    expect(handles.map((h) => h.ended)).toStrictEqual([true, true, true]);
    expect(handles[2].endReasonElseNull().tag.string)
      .toBe('core.problem.EndedByController@1');
  });

  test('ending a vat closes its files and ends its children in order, each child entirely before the next', () => {
    /** @type {Array<string>} */
    const events = [];
    const opener = {
      openSource:   () => { throw new Error('unused'); },
      openOutput:   (/** @type {string} */ path) => ({
        write: () => null,
        close: () => { events.push(`close ${path}`); }
      }),
      kindOf:       () => null,
      subDirectory: () => { throw new Error('unused'); }
    };
    const maker  = {
      make: (program, iotas, forHost, grant) => {
        const handle = VatMaker.STANDARD.make(program, iotas, forHost, grant);
        const name   = grant.getElseNull('name').value;

        handle.whenEnded(() => events.push(`end ${name}`));
        return handle;
      }
    };
    const host   = new Vat(StandardImports.of({
      fileSystem: opener, vats: maker
    }));
    const vats   = /** @type {FabricVats} */ (host.capabilityElseNull('vats'));

    // Each vat opens a file by its own `fileSystem`. It has one child which its
    // own `vats` makes for each level beneath it, and then another which it
    // makes with the `vats` which its caller passes it.
    const code = FlanParser.parseProgram(
      `unused const out = fileSystem.openWrite(name)
      fn child(maker, which, depth) {
        const made = maker.make(code,
          grant: { :code, :fileSystem, name: \`\${name}\${which}\`, :vats })
        made.init()(vats, depth)
      }
      => fn (given, depth) {
        let i = 0
        while (i < depth) {
          child(vats, i, i)
          i += 1
        }
        if (depth > 0) { child(given, "x", 0) }
      }`);
    const made = vats._model_make(code, granting([
      ['code', code],
      ['fileSystem', host.capabilityElseNull('fileSystem')],
      ['name', new FabricString('t')],
      ['vats', vats]
    ]));

    /** @type {*} */ (made._model_init([]))
      .forward('op ()', [vats, new FabricInt(2n)], new Map());
    expect(events).toStrictEqual([]);
    made._model_end();
    expect(events).toStrictEqual([
      'close t',
      'close t0', 'end t0',
      'close t1', 'close t10', 'end t10', 'close t1x', 'end t1x', 'end t1',
      'close tx', 'end tx',
      'end t'
    ]);
  });

  test('ending a vat ends a chain of vats beneath it of any length', () => {
    const vat   = new Vat(StandardImports.of({ vats: VatMaker.STANDARD }));
    const vats  = /** @type {FabricVats} */ (vat.capabilityElseNull('vats'));
    const code  = FlanParser.parseProgram(
      '=> fn () => vats.make(code, grant: { :code, :vats }).init()');
    const made  = vats._model_make(
      code, granting([['code', code], ['vats', vats]]));
    const depth = 5000;
    let   next  = made._model_init([]);

    for (let i = 0; i < depth; i++) {
      next = call(next);
    }

    made._model_end();

    let handle = vats.madeHandles[0];
    let count  = 0;

    while (handle.children().length === 1) {
      handle = handle.children()[0];
      count += handle.ended ? 1 : 0;
    }

    expect(count).toBe(depth);
    expect(handle.endReasonElseNull()?.tag.string)
      .toBe('core.problem.EndedByController@1');
  });

  test('a `Vat` has `ended`, `endReason`, and `end()`', () => {
    const vat  = new Vat(StandardImports.of({ vats: VatMaker.STANDARD }));
    const vats = /** @type {FabricVats} */ (vat.capabilityElseNull('vats'));
    const made = /** @type {FabricVat} */
      (vats._model_make(FlanParser.parseProgram('=> 7')));

    expect(made['_model_get ended']().value).toBe(false);
    expect(made['_model_get endReason']()).toBeNull();
    expect(made._model_end()).toBeNull();
    expect(made['_model_get ended']().value).toBe(true);
    expect(made['_model_get endReason']()?.tag.string)
      .toBe('core.problem.EndedByController@1');
  });
});

describe('a vat\'s children', () => {
  /**
   * Makes a vat, through a `vats` object, whose program makes two vats of
   * its own (the second of which exits), and initializes it, granting it
   * the `vats` object, so that its top level has run.
   *
   * @returns {{ vats: FabricVats, made: FabricVat, face: * }} The `vats`
   *   object, the made vat, and its face, a function of which child to call
   *   (`@a` or `@b`) and its argument.
   */
  const makeParent = () => {
    const vat  = new Vat(StandardImports.of({ vats: VatMaker.STANDARD }));
    const vats = /** @type {FabricVats} */ (vat.capabilityElseNull('vats'));
    const text = 'import dataFormats from core:dataFormats\n'
      + 'fn make(t) => vats.make(dataFormats.flanCode.parse(t)).init()\n'
      + 'const a = make("fn main() => fn (x) => x * 10")\n'
      + 'const b = make("fn main() => fn (s) => intrinsics.exit.break(s)")\n'
      + '=> fn (which, x) => (which == @a) ? a(x) : b(x)';
    const made = /** @type {FabricVat} */ (vats._model_make(
      FlanParser.parseProgram(text), granting([['vats', vats]])));
    const face = made._model_init([]);

    return { vats, made, face };
  };

  /**
   * Gets one of a vat's children.
   *
   * @param {FabricVat} vat The vat.
   * @param {number} index The child's index.
   * @returns {FabricVat} The child.
   */
  const childOf = (vat, index) =>
    /** @type {FabricVat} */ (vat['_model_get children']().getElseNull(index));

  test('lists the vats a vat made, in order', () => {
    const { made, face } = makeParent();
    const kids           = made['_model_get children']();

    expect(kids).toBeInstanceOf(FabricArray);
    expect(kids.length).toBe(2);
    expect(call(face, new FabricSymbol('a'), new FabricInt(4n)))
      .toStrictEqual(new FabricInt(40n));
  });

  test('gives the same `Vat` for a child each time', () => {
    const { made } = makeParent();

    expect(childOf(made, 1)).toBe(childOf(made, 1));
  });

  test('keeps an ended child listed, with its end reason', () => {
    const { made, face } = makeParent();
    const exits          = childOf(made, 1);

    expect(problemOf(() => call(face, new FabricSymbol('b'), new FabricInt(3n))))
      .toBe('core.problem.VatEnded@1');
    expect(made['_model_get children']().length).toBe(2);
    expect(exits['_model_get endReason']()?.tag.string)
      .toBe('core.problem.Exited@1');
  });

  test('keeps an ended vat\'s children listed, ended', () => {
    const { made } = makeParent();

    made._model_end();

    expect(made['_model_get children']().length).toBe(2);
    expect(childOf(made, 0)['_model_get ended']().value).toBe(true);
    expect(childOf(made, 1)['_model_get ended']().value).toBe(true);
  });

  test('`reap()` drops an ended child, and only that', () => {
    const { made } = makeParent();
    const first    = childOf(made, 0);

    expect(problemOf(() => made._model_reap(first)))
      .toBe('VatNotEnded');

    first._model_end();
    expect(made._model_reap(first)).toBeNull();
    expect(made['_model_get children']().length).toBe(1);
    expect(childOf(made, 0)).not.toBe(first);
    expect(first['_model_get ended']().value).toBe(true);
    expect(problemOf(() => made._model_reap(first)))
      .toBe('NotAChildVat');
    expect(problemOf(() => made._model_reap(new FabricInt(5n))))
      .toBe('ArgWrongClass');
  });

  test('a vat made without `vats` has no children', () => {
    const { handle } = make('fn main() => 1');

    expect(handle.children()).toStrictEqual([]);
  });

  test('a `vats` lists every vat it made, ended ones included', () => {
    const vat  = new Vat(StandardImports.of({ vats: VatMaker.STANDARD }));
    const vats = /** @type {FabricVats} */ (vat.capabilityElseNull('vats'));
    const one  = vats._model_make(FlanParser.parseProgram('=> 1'));
    const two  = vats._model_make(FlanParser.parseProgram('=> 2'));

    one._model_end();
    expect(vats.madeHandles.length).toBe(2);
    expect(vats.madeHandles.map((h) => h.ended)).toStrictEqual([true, false]);
    expect(two['_model_get ended']().value).toBe(false);

    vats.drop(vats.madeHandles[0]);
    expect(vats.madeHandles.length).toBe(1);
  });
});

describe('a stream from another vat', () => {
  test.each([
    ['made again', 'fval1.readToEnd(s)', (stream) => stream],
    ['reached through a forwarder', 'fval1.reader(s).read()', (stream) => {
      const iotas = new IotaFactory();

      return new FabricRewindableInputStream(
        iotas.makeIota('own'), iotas, stream);
    }]
  ])('%s, has text located by its source\'s name', (label_unused, read, granted) => {
    const bytes  = Utf8.encode(' ]');
    let   isRead = false;
    const stream = new FabricInputStream(
      new IotaFactory().makeIota('own'),
      FabricInputStream.makeState({
        read: (buffer) => {
          if (isRead) {
            return 0;
          }
          isRead = true;
          buffer.set(bytes);
          return bytes.length;
        }
      }, 'source'));

    const { face } = make(`
      import { fval1 } from core:dataFormats
      import { messageOf } from core:errors
      fn main() => [
        s.iota.name,
        try { => ${read} } catch (e) { => messageOf(e) }
      ]`,
    new FabricRecord([['s', granted(stream)]]));

    expect(face).toStrictEqual(new FabricArray([
      new FabricString('own'),
      new FabricString('source:1:2: Unexpected token `]`; expected a value.')
    ]));
  });
});

describe('a top-level program\'s face', () => {
  test('writes each result as it is made, and gives `void`', () => {
    const printed = [];
    const vat     = new Vat(ImportSources.CORE);
    const program = VatMains.programOf(
      FlanParser.parseTopLevelProgram('it + 1; void; it * 10', null, 'it'));
    const init    = /** @type {*} */ (
      vat.prepareProgram(program).evaluateElseNull(vat.globalEnvironment));
    const face    = init.call([], writingKeywords(printed));
    const run     = (/** @type {*} */ item) =>
      new MethodCaller('run').invoke(face, [item], new Map());

    expect(face.className).toBe('VatFace');
    expect(run(new FabricInt(5n))).toBeNull();
    expect(run(new FabricInt(7n))).toBeNull();
    expect(printed).toStrictEqual(['6', '50', '8', '70']);
  });

  test('needs `resultFile` and `format`', () => {
    const handle = VatMaker.STANDARD.make(
      FlanParser.parseTopLevelProgram('1'), new IotaFactory());

    expect(() => handle.init([], null)).toThrow(
      'Method `.init()` requires the keyword argument `resultFile`.');
  });
});

describe('makeOfPath()', () => {
  /**
   * Makes a vat of a path, from another vat, given the files there are.
   *
   * @param {{ [path: string]: string }} texts The texts of the files, by path.
   * @param {string} path The path.
   * @returns {{ caller: IotaFactory, handle: *, error: *, opened: number,
   *   closed: number }} The making vat's identities, the vat's host side or the
   *   error, and how many files were opened and closed.
   */
  const makeOf = (texts, path) => {
    const caller = new IotaFactory();
    /** @type {ReturnType<typeof makeOf>} */
    const result = { caller, handle: null, error: null, opened: 0, closed: 0 };
    const files  = new FabricFileSystem(caller.makeIota(), caller, {
      kindOf:       (at) => Object.hasOwn(texts, at) ? 'file' : null,
      openOutput:   () => { throw new Error('unexpected'); },
      openSource:   (at) => {
        if (texts[at] === 'not opened') {
          throw hostError('EACCES');
        }

        let bytes = Utf8.encode(texts[at]);

        // There is never more than one open.
        expect(result.opened).toBe(result.closed);
        result.opened++;

        return {
          read: (/** @type {Uint8Array} */ buffer) => {
            if (texts[at] === 'too deep') {
              throw new RangeError('Maximum call stack size exceeded');
            } else if (texts[at] === 'not read') {
              throw hostError('EIO');
            }

            const count = Math.min(bytes.length, buffer.length);

            buffer.set(bytes.subarray(0, count));
            bytes = bytes.subarray(count);
            return count;
          },
          close: () => { result.closed++; }
        };
      },
      subDirectory: () => { throw new Error('unexpected'); }
    });

    new Vat(ImportSources.CORE, caller);

    const before = caller.makeIota().sequence;

    try {
      result.handle = VatMaker.STANDARD.makeOfPath(path, files, caller);
    } catch (e) {
      result.error = e;
    }

    // Nothing which it uses has a number of the vat's.
    expect(caller.makeIota().sequence).toBe(before + 1n);

    return result;
  };

  test('makes a vat of a project, and closes the files', () => {
    const { handle, opened, closed } = makeOf({
      'p/project.flan': 'import { x } from module:a; => x',
      'p/a.flan':       'export const x = 5'
    }, 'p/project.flan');

    expect(handle.init([], null)).toStrictEqual(new FabricInt(5n));
    expect([opened, closed]).toStrictEqual([2, 2]);
  });

  test('closes the files, and throws, where something is wrong', () => {
    const { error, opened, closed } =
      makeOf({ 'p.flan': '=> zork' }, 'p.flan');

    expect(error).toBeInstanceOf(FlanRuntimeError);
    expect(error.message).toBe('Cannot make a vat of `p.flan`: '
      + 'p.flan:1:4-7: Unbound variable: `zork`.');
    // The file isn't read again for the lines.
    expect([opened, closed]).toStrictEqual([1, 1]);
  });

  test.each`
    text            | opened | why
    ${'not opened'} | ${1}   | ${'Cannot open file: EACCES.'}
    ${'not read'}   | ${2}   | ${'Cannot read: EIO.'}
  `('says which import needs a file which is $text', ({ text, opened, why }) => {
    const result = makeOf({
      'p/project.flan': 'import { x } from module:a; => x',
      'p/a.flan':       text
    }, 'p/project.flan');

    expect(result.error.message).toBe('Cannot make a vat of `p/project.flan`: '
      + 'p/project.flan:1:1-26: Cannot import from `module:a` (`project:a`): '
      + `\`p/a.flan\`: ${why}`);
    expect([result.opened, result.closed]).toStrictEqual([opened, opened]);
  });

  test('closes a file which the engine failed to read', () => {
    const { error, opened, closed } =
      makeOf({ 'p.flan': 'too deep' }, 'p.flan');

    expect(error).toBeInstanceOf(Error);
    expect(error.message).not.toMatch(/^Cannot make a vat/);
    expect([opened, closed]).toStrictEqual([1, 1]);
  });
});
