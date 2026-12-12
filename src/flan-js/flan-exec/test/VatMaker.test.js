import {
  FabricArray, FabricInt, FabricIota, FabricRecord, FabricString, IotaFactory
} from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { ImportSources, StandardImports, Vat, VatMaker } from '@this/flan-exec';
import { FlanParser, VatMains } from '@this/flan-parse';
import {
  FabricBreaker, FabricForwarder, FabricVat, FabricVats
} from '@this/std-core';

/**
 * Makes a vat of a program's text, with the given grant, as `vats.make()`
 * does, and initializes it, as `vat.init()` does (unless asked not to).
 *
 * @param {string} text The program's text.
 * @param {?FabricRecord} [cap] What the vat is granted.
 * @param {boolean} [init] Whether to initialize it.
 * @returns {{ handle: *, caller: IotaFactory }} The vat's host side, and
 *   the factory of the making vat's identities.
 */
const make = (text, cap = null, init = true) => {
  const caller = new IotaFactory();
  const handle =
    VatMaker.STANDARD.make(FlanParser.parseProgram(text), cap, caller);

  if (init) {
    handle.init([], null);
  }

  return { handle, caller };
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

describe('VatMaker', () => {
  test('makes a vat whose call runs a program without `main`', () => {
    const { handle } = make('=> 1 + 2');

    expect(handle.call([], null)).toStrictEqual(new FabricInt(3n));
    expect(handle.call([], null)).toStrictEqual(new FabricInt(3n));
  });

  test('calls a program\'s `main`, keeping its state across calls', () => {
    const { handle } = make('let n = 0\nfn main(k) { n += k; return n }');

    expect(handle.call([new FabricInt(1n)], null))
      .toStrictEqual(new FabricInt(1n));
    expect(handle.call([new FabricInt(2n)], null))
      .toStrictEqual(new FabricInt(3n));
  });

  test('crosses an `iota` in and out as a stand-in, and back as itself', () => {
    const { handle, caller } = make('fn main(x) => [x, x]');
    const iota               = caller.makeIota();
    const result             = /** @type {FabricArray} */ (
      handle.call([new FabricArray([new FabricInt(1n), iota])], null));
    const [inner, again]     = [result.getElseNull(0), result.getElseNull(1)];

    // The vat's stand-in, crossing back, is the original again.
    expect(/** @type {*} */ (inner).getElseNull(1)).toBe(iota);
    expect(/** @type {*} */ (again).getElseNull(1)).toBe(iota);
  });

  test('crosses an object as a forwarder, whose calls run in its own vat', () => {
    const { handle } = make('fn main() => fn (x) => [x, intrinsics.iota().sequence]');
    const forwarder  = /** @type {*} */ (handle.call([], null));

    expect(forwarder).toBeInstanceOf(FabricForwarder);
    expect(forwarder.className).toBe('Forwarder');
    expect(forwarder.iota.sequence < IotaFactory.SYSTEM_FIRST + 1n)
      .toBe(true);

    const result = forwarder.forward('op ()', [new FabricInt(7n)], new Map());

    // The `iota` is made in the function's vat, from its own count.
    expect(result.getElseNull(0).value).toBe(7n);
    expect(result.getElseNull(1).value >= 0n).toBe(true);
  });

  test('makes an uncaught error again in the calling vat', () => {
    const { handle } = make('fn main() => [1][5]');

    expect(problemOf(() => handle.call([], null)))
      .toBe('core.problem.IndexOutOfRange@1');

    // The vat lives on.
    expect(problemOf(() => handle.call([], null)))
      .toBe('core.problem.IndexOutOfRange@1');
  });

  test('ends the vat on an error which ends the run', () => {
    const { handle } = make('fn main() => 1 << 600000');

    expect(problemOf(() => handle.call([], null)))
      .toBe('core.problem.VatEnded@1');
    expect(problemOf(() => handle.call([], null)))
      .toBe('core.problem.VatEnded@1');
  });

  test('keeps the stack of an error which ends the vat in the cause', () => {
    const { handle } = make('fn grow(n) => [1, (n): 2]\nfn main(n) => grow(n)');
    const causeOf    = () =>
      errorOf(() => handle.call([new FabricInt(4294967295n)], null))
        .value.cause;
    const framesOf   = (cause) => {
      const stack  = cause.stack;
      const result = [];

      for (let i = 0; i < stack.length; i++) {
        const frame = stack.getElseNull(i);

        result.push([
          frame.getElseNull('name').string,
          frame.getElseNull('span').getElseNull('start').value
        ]);
      }

      return result;
    };

    const first = causeOf();

    expect(first.problem.tag.string).toBe('core.problem.ArrayTooLong@1');
    expect(framesOf(first)).toStrictEqual([['grow', 14n], ['main', 40n]]);

    // And so does every later call's.
    expect(framesOf(causeOf())).toStrictEqual(framesOf(first));
  });

  test('gives the cause no stack for an ending by `exit`', () => {
    const exit = FabricBreaker.makeExit(new FabricIota(-15n, 'exit'));
    const { handle } = make(
      'import { exit } from cap:\nfn f() => exit.break(2)\nfn main() => f()',
      new FabricRecord([['exit', exit]]));

    const cause = errorOf(() => handle.call([], null)).value.cause;

    expect(cause.problem.tag.string).toBe('core.problem.Exited@1');
    expect(cause.stack.length).toBe(0);
  });

  test('gives a host an engine\'s failure as `EngineFailure`', () => {
    const handle = VatMaker.STANDARD.make(
      FlanParser.parseProgram('fn main() => (fn f(n) => f(n + 1))(0)'), null,
      new IotaFactory(), true);

    handle.initFromHost([], null);
    expect(problemOf(() => handle.runFromHost([], null)))
      .toBe('EngineFailure');
    expect(handle.endReasonElseNull()?.tag.string)
      .toBe('core.problem.EngineFailure@1');
  });

  test('ends the vat on its `exit`, and not the making one', () => {
    const exit = FabricBreaker.makeExit(new FabricIota(-15n, 'exit'));
    const { handle } = make(
      'import { exit } from cap:\nfn main() => exit.break(2)',
      new FabricRecord([['exit', exit]]));

    expect(problemOf(() => handle.call([], null)))
      .toBe('core.problem.VatEnded@1');
  });

  test('grants an `iota` as a stand-in of the vat\'s own', () => {
    const iota       = new IotaFactory().makeIota();
    const { handle } = make('import { x } from cap:\nfn main() => [x.sequence < 0, x.type]',
      new FabricRecord([['x', iota]]));
    const result     = /** @type {FabricArray} */ (handle.call([], null));

    expect(/** @type {*} */ (result.getElseNull(0)).value).toBe(true);
  });

  test('grants data under any name', () => {
    const { handle } = make('import { n } from cap:\n=> n',
      new FabricRecord([['n', new FabricString('hi')]]));

    expect(handle.call([], null)).toStrictEqual(new FabricString('hi'));
  });

  test('refuses an unbound variable at the making', () => {
    expect(problemOf(() => make('=> x'))).toBe('UnboundVariable');
  });

  test.each([
    ['fn main() => 1\nfn f() => zork', 'UnboundVariable', 25, 4],
    ['import { foo } from cap:\nfn main() => 1', 'ImportNoName', 0, 24],
    ['import ns from core:base\nfn main() => ns.zip', 'ImportNoNamespaceName',
      38, 6],
    ['import { x } from nope:x\nfn main() => 1', 'ImportNoSource', 0, 24]
  ])('locates a made program\'s error by its span fact: %j',
    (text, name, start, length) => {
      const error = errorOf(() => VatMaker.STANDARD.make(
        FlanParser.parseProgram(text, 'made'), null, new IotaFactory()));

      expect(error.problem?.name).toBe(name);
      expect(error.problem?.facts.span).toEqual(
        { path: 'made', start, length });

      // Its own location is none: it is located in the making program.
      expect(error.span).toBeNull();
    });
});

describe('`vats`, as a vat has it', () => {
  test('a vat has `vats` if its resolution has a vat maker', () => {
    const withIt = new Vat(StandardImports.of({ vats: VatMaker.STANDARD }));
    const without = new Vat(StandardImports.of({}));

    expect(withIt.capabilityElseNull('vats')).toBeInstanceOf(FabricVats);
    expect(without.capabilityElseNull('vats')).toBeNull();
    expect(Vat.capNamesOf(StandardImports.of({ vats: VatMaker.STANDARD })))
      .toContain('vats');
  });

  test('`make` gives a `Vat`, which a call calls', () => {
    const vat  = new Vat(StandardImports.of({ vats: VatMaker.STANDARD }));
    const vats = /** @type {FabricVats} */ (vat.capabilityElseNull('vats'));
    const made = vats._model_make(FlanParser.parseProgram('=> 7'));

    expect(made).toBeInstanceOf(FabricVat);
    expect(made._model_init()).toBeNull();
    expect(made['_model_run']()).toStrictEqual(new FabricInt(7n));
  });
});

describe('initializing a vat', () => {
  test('`run` before `init` is an error, and so is a second `init`', () => {
    const { handle } = make('=> 1', null, false);

    expect(handle.initialized).toBe(false);
    expect(problemOf(() => handle.call([], null))).toBe('VatNotInitialized');
    handle.init([], null);
    expect(handle.initialized).toBe(true);
    expect(problemOf(() => handle.init([], null)))
      .toBe('VatAlreadyInitialized');
    expect(handle.call([], null)).toStrictEqual(new FabricInt(1n));
  });

  test('`init` gives a program\'s `init` its arguments, after its top level', () => {
    const { handle } = make(
      'let n = 1\nfn init(k) { n = n + k }\nfn main() => n', null, false);

    handle.init([new FabricInt(10n)], null);
    expect(handle.call([], null)).toStrictEqual(new FabricInt(11n));
  });

  test('an initialization which fails ends the vat', () => {
    const { handle } = make('[1][5]\nfn main() => 1', null, false);

    expect(problemOf(() => handle.init([], null))).toBe('core.problem.IndexOutOfRange@1');
    expect(handle.ended).toBe(true);
    expect(handle.endReasonElseNull().tag.string)
      .toBe('core.problem.VatInitFailed@1');
  });
});

describe('ending a vat', () => {
  test('`end()` ends a running vat, idempotently', () => {
    const { handle } = make('fn main(x) => x');

    expect(handle.ended).toBe(false);
    expect(handle.endReasonElseNull()).toBeNull();
    expect(handle.call([new FabricInt(5n)], null))
      .toStrictEqual(new FabricInt(5n));

    handle.end();
    expect(handle.ended).toBe(true);
    expect(handle.endReasonElseNull().tag.string)
      .toBe('core.problem.EndedByController@1');

    handle.end();
    expect(handle.endReasonElseNull().tag.string)
      .toBe('core.problem.EndedByController@1');
    expect(problemOf(() => handle.call([], null)))
      .toBe('core.problem.VatEnded@1');
  });

  test('the end reason is the problem which ended the vat', () => {
    const exits = make('import { exit } from cap:\nfn main() => exit.break(3)',
      new FabricRecord([['exit', FabricBreaker.makeExit(new FabricIota(-9n))]]));

    problemOf(() => exits.handle.call([], null));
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
      openOutput: () => ({ write: () => null, close: () => { closed++; } })
    };
    const parent = new Vat(StandardImports.of({
      fileSystem: opener, vats: VatMaker.STANDARD
    }));
    const vats   = /** @type {FabricVats} */ (parent.capabilityElseNull('vats'));
    const made   = vats._model_make(
      FlanParser.parseProgram('import { fileSystem } from cap:\n'
        + 'const out = fileSystem.openWrite("x")\nfn main() => 1'),
      new Map([['cap', new FabricRecord([
        ['fileSystem', parent.capabilityElseNull('fileSystem')]
      ])]]));

    made._model_init();
    made['_model_run']();
    expect(closed).toBe(0);
    made._model_end();
    expect(closed).toBe(1);
  });

  test('ending a vat ends the vats it made, at any depth', () => {
    /** @type {Array<*>} */
    const handles = [];
    const maker   = {
      make: (program, cap, iotas) => {
        const handle = VatMaker.STANDARD.make(program, cap, iotas);
        handles.push(handle);
        return handle;
      }
    };
    const parent = new Vat(StandardImports.of({ vats: maker }));
    const vats   = /** @type {FabricVats} */ (parent.capabilityElseNull('vats'));
    const grandchild = 'import { vats } from cap:\n'
      + 'import dataFormats from core:dataFormats\n'
      + 'const g = vats.make(dataFormats.flanCode.parse("=> 1"))\n'
      + 'g.init()\n'
      + 'fn main() => g.run()';
    const made = vats._model_make(
      FlanParser.parseProgram(
        'import { vats } from cap:\n'
        + 'import dataFormats from core:dataFormats\n'
        + `const c = vats.make(dataFormats.flanCode.parse(${JSON.stringify(grandchild)}), cap: { vats: vats })\n`
        + 'c.init()\n'
        + 'fn main() => c.run()'),
      new Map([['cap', new FabricRecord([['vats', vats]])]]));

    made._model_init();
    expect(made['_model_run']()).toStrictEqual(new FabricInt(1n));
    expect(handles.length).toBe(3);
    expect(handles.map((h) => h.ended)).toStrictEqual([false, false, false]);

    made._model_end();
    expect(handles.map((h) => h.ended)).toStrictEqual([true, true, true]);
    expect(handles[2].endReasonElseNull().tag.string)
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
   * its own (the second of which can `exit`), and initializes it, so that
   * its top level has run.
   *
   * @returns {{ vats: FabricVats, made: FabricVat }} The `vats` object, and
   *   the made vat.
   */
  const makeParent = () => {
    const vat  = new Vat(StandardImports.of({ vats: VatMaker.STANDARD }));
    const vats = /** @type {FabricVats} */ (vat.capabilityElseNull('vats'));
    const text = 'import { vats, exit } from cap:\n'
      + 'import dataFormats from core:dataFormats\n'
      + 'const a = vats.make(dataFormats.flanCode.parse("fn main(x) => x * 10"))\n'
      + 'const b = vats.make(dataFormats.flanCode.parse('
      + '"import { exit } from cap:\\nfn main(s) => exit.break(s)"), '
      + 'cap: { exit: exit })\n'
      + 'a.init()\n'
      + 'b.init()\n'
      + 'fn main() => 1';
    const made = /** @type {FabricVat} */ (vats._model_make(
      FlanParser.parseProgram(text),
      new Map([['cap', new FabricRecord([
        ['vats', vats],
        ['exit', FabricBreaker.makeExit(new FabricIota(-15n, 'exit'))]
      ])]])));

    made._model_init();

    return { vats, made };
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

  test('lists the vats a vat made, in order, each callable', () => {
    const { made } = makeParent();
    const kids     = made['_model_get children']();

    expect(kids).toBeInstanceOf(FabricArray);
    expect(kids.length).toBe(2);
    expect(childOf(made, 0)['_model_run'](new FabricInt(4n)))
      .toStrictEqual(new FabricInt(40n));
  });

  test('gives the same `Vat` for a child each time', () => {
    const { made } = makeParent();

    expect(childOf(made, 1)).toBe(childOf(made, 1));
  });

  test('keeps an ended child listed, with its end reason', () => {
    const { made } = makeParent();
    const exits    = childOf(made, 1);

    expect(problemOf(() => exits['_model_run'](new FabricInt(3n))))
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

describe('a top-level program\'s state machine', () => {
  test('its functions are system-made, each with an `iota` of its own', () => {
    const vat      = new Vat(ImportSources.CORE);
    const program  = VatMains.programOf(
      FlanParser.parseTopLevelProgram('1; 2', null, 'it'));
    const prepared = vat.prepareProgram(program);
    const one      =
      /** @type {*} */ (prepared.evaluateElseNull(vat.globalEnvironment));
    const two      =
      /** @type {*} */ (prepared.evaluateElseNull(vat.globalEnvironment));
    const runOne   = one.call([]);
    const runTwo   = one.call([]);

    const iotas = [one, two, runOne, runTwo].map((f) => f.iota);

    for (const iota of iotas) {
      expect(iota.sequence).toBeLessThanOrEqual(IotaFactory.SYSTEM_FIRST);
    }

    expect(new Set(iotas.map((i) => i.sequence)).size).toBe(4);
    expect(one).not.toBe(two);
    expect(one.equals(two)).toBe(false);
    expect(one.iota.equals(two.iota)).toBe(false);

    // The program's sequence is untouched.
    expect(vat.makeIota().sequence).toBe(0n);
  });
});
