import {
  FabricArray, FabricInt, FabricIota, FabricRecord, FabricString, IotaFactory
} from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { ImportSources, StandardImports, Vat, VatMaker } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { FabricBreaker, FabricVat, FabricVats } from '@this/std-core';

/**
 * Makes a vat of a program's text, with the given grant, as `vats.make()`
 * does.
 *
 * @param {string} text The program's text.
 * @param {?FabricRecord} [cap] What the vat is granted.
 * @returns {{ handle: *, caller: IotaFactory }} The vat's host side, and
 *   the factory of the making vat's identities.
 */
const make = (text, cap = null) => {
  const caller = new IotaFactory();
  const handle =
    VatMaker.STANDARD.make(FlanParser.parseProgram(text), cap, caller);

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

  test('refuses an object as an argument or a result', () => {
    const { handle } = make('fn main(x) => x');
    const object     = new FabricIota(5n);

    expect(problemOf(() => handle.call([object], null)))
      .toBe('NotCrossable');
    expect(problemOf(() => handle.call(
      [new FabricArray([new FabricInt(1n), object])], null)))
      .toBe('NotCrossable');

    const { handle: h2 } = make('fn main() => fn () => 1');

    expect(problemOf(() => h2.call([], null))).toBe('NotCrossable');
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

  test('ends the vat on its `exit`, and not the making one', () => {
    const exit = FabricBreaker.makeExit(new FabricIota(-15n, 'exit'));
    const { handle } = make(
      'import { exit } from cap:\nfn main() => exit.break(2)',
      new FabricRecord([['exit', exit]]));

    expect(problemOf(() => handle.call([], null)))
      .toBe('core.problem.VatEnded@1');
  });

  test('refuses to grant `iota` or a non-data value', () => {
    const vat = new Vat(ImportSources.CORE);
    const iota = vat.capabilityElseNull('iota');

    expect(problemOf(() => make('=> 1', new FabricRecord([['iota', iota]]))))
      .toBe('NotGrantable');
    expect(problemOf(() => make('=> 1', new FabricRecord([['x', iota]]))))
      .toBe('NotGrantable');
  });

  test('grants data under any name', () => {
    const { handle } = make('import { n } from cap:\n=> n',
      new FabricRecord([['n', new FabricString('hi')]]));

    expect(handle.call([], null)).toStrictEqual(new FabricString('hi'));
  });

  test('refuses an unbound variable at the making', () => {
    expect(problemOf(() => make('=> x'))).toBe('UnboundVariable');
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
    expect(made['_model_op ()']()).toStrictEqual(new FabricInt(7n));
  });
});
