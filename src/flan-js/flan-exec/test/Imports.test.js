import {
  FabricFunction, FabricInt, FabricIota, FabricRecord, FabricString
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError } from '@this/error';
import { Import, Program } from '@this/flan-ast';
import { ImportSources, StandardImports, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { CoreSources, FabricDataFormats } from '@this/std-builtins';
import { FabricIntrinsics, FabricOutputStream } from '@this/std-core';

import { FlanRuntime } from '#p/FlanRuntime';

/** The vat this file's code is prepared in and evaluated in. */
const coreVat = new Vat(ImportSources.CORE);

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/**
 * Parses a program as `flan` runs one, from a source named `test`.
 *
 * @param {string} text The text.
 * @returns {*} The program.
 */
const parse = (text) => FlanParser.parseProgram(text, 'test');

/**
 * Makes a print sink which collects what is printed to it.
 *
 * @returns {{ sink: *, out: Array<string> }} The sink, and what it got.
 */
const collector = () => {
  /** @type {Array<string>} */
  const out = [];

  return {
    out,
    sink: Object.freeze({
      printStr:   (/** @type {string} */ text) => { out.push(text); },
      printValue: () => { out.push('<value>'); },
      writeBytes: () => { out.push('<bytes>'); }
    })
  };
};

describe('preparing imports', () => {
  test('binds a `core:` source\'s values', () => {
    const result = coreVat.prepareProgram(
      parse('import { json: j } from core:dataFormats\n=> j'))
      .evaluate(coreVat.globalEnvironment);

    expect(result).toBe(FabricDataFormats.forNameElseNull('json'));
  });

  test('has no `cap:` source, in any vat', () => {
    expect(() => coreVat.prepareProgram(
      parse('import { stdout } from cap:\n=> stdout')))
      .toThrow('test@0+27: Cannot import from `cap:`: no such source.');
    expect(() => new Vat(StandardImports.of({ stdout: collector().sink }))
      .prepareProgram(parse('import { stdout } from cap:\n=> stdout')))
      .toThrow('test@0+27: Cannot import from `cap:`: no such source.');
  });

  test('reports a name a source has not, at the import', () => {
    let thrown = null;

    try {
      coreVat.prepareProgram(parse('import { x } from core:base\n=> x'));
    } catch (e) {
      thrown = e;
    }

    expect(thrown).toBeInstanceOf(FlanRuntimeError);
    expect(/** @type {*} */ (thrown).catalogMessage).toBe(
      'Cannot import `x` from `core:base`: it has no `x`.');
    expect(/** @type {*} */ (thrown).span).toStrictEqual(
      { path: 'test', start: 0, length: 27 });
  });

  test('reports before evaluating anything', () => {
    const { sink, out } = collector();
    const vat = new Vat(StandardImports.of({ stdout: sink }));

    expect(() => vat.prepareProgram(parse(
      'import { x } from core:\nstdout.printStr("hi")\n=> x')))
      .toThrow(FlanRuntimeError);
    expect(out).toStrictEqual([]);
  });

  test('takes given sources, besides the `core:` ones', () => {
    const sources = ImportSources.CORE.with('my:thing',
      new FabricRecord([['n', new FabricInt(7n)]]));
    const result  = FlanRuntime.prepareProgram(
      parse('import { n } from my:thing\nimport { Breaker } from core:base\n'
        + '=> [n, Breaker]'),
      { sources })
      .evaluate(coreVat.globalEnvironment);

    expect(/** @type {*} */ (result).length).toBe(2);
  });

  test.each`
    what                       | options
    ${'an unknown option'}     | ${{ nope: 1 }}
    ${'intrinsics, no more'}   | ${{ intrinsics: FabricIntrinsics.STANDARD }}
    ${'sources not so'}        | ${{ sources: new Map() }}
    ${'options not an object'} | ${null}
  `('throws for $what', ({ options }) => {
    expect(() => FlanRuntime.prepareProgram(parse('=> 1'), options))
      .toThrow(FlanArgError);
  });
});

describe('imports of a top-level program', () => {
  /**
   * Runs a top-level program (as `fvi` runs one) against each given value,
   * and collects what it emits.
   *
   * @param {*} program The program.
   * @param {Array<BaseFabricValue>} items The values.
   * @returns {Array<BaseFabricValue>} The results.
   */
  const runAll = (program, items) => {
    /** @type {Array<BaseFabricValue>} */
    const results = [];
    const runner  = coreVat.prepareTopLevelProgram(program)
      .runnerFor((v) => results.push(v));

    for (const item of items) {
      runner(coreVat.globalEnvironment, item);
    }

    return results;
  };

  test('binds them around the program\'s function, for every value', () => {
    const program = FlanParser.parseTopLevelProgram(
      'import { Breaker } from core:base\n[it, Breaker]', 'test', 'it');
    const results = runAll(program, [new FabricInt(1n), new FabricInt(2n)]);

    expect(results.map((r) => /** @type {*} */ (r).length))
      .toStrictEqual([2, 2]);
  });

  test('lets the function\'s declared argument hide an import of its name', () => {
    const program = Program.of(
      [Import.of('core:base', [{ key: 'Any', name: 'it' }])],
      /** @type {*} */ (FlanParser.parseTopLevelProgram('it', 'test', 'it')
        .body));

    expect(runAll(program, [new FabricInt(5n)]))
      .toStrictEqual([new FabricInt(5n)]);
  });

  test('reports an import a source has not, when prepared', () => {
    expect(() => coreVat.prepareTopLevelProgram(
      FlanParser.parseTopLevelProgram('import { x } from core:base\nx',
        'test', 'it')))
      .toThrow('test@0+27: Cannot import `x` from `core:base`: it has no `x`.');
  });

  test.each`
    what                  | node
    ${'a bare function'}  | ${FlanParser.parseTopLevelProgram('1', null, 'it').body}
    ${'a block program'}  | ${FlanParser.parseProgram('=> 1')}
  `('throws for $what', ({ node }) => {
    expect(() => coreVat.prepareTopLevelProgram(node))
      .toThrow(FlanArgError);
  });
});

describe('preparing a program or an expression', () => {
  test('`prepareExpression()` throws for a `Program`', () => {
    expect(() => coreVat.prepareExpression(
      /** @type {*} */ (FlanParser.parseProgram('=> 1'))))
      .toThrow(FlanArgError);
  });

  test('`prepareProgram()` throws for an expression', () => {
    expect(() => coreVat.prepareProgram(
      /** @type {*} */ (FlanParser.parseExpression('1'))))
      .toThrow(FlanArgError);
  });

  test('`prepareProgram()` takes a lone expression body', () => {
    expect(coreVat.prepareProgram(
      FlanParser.parseEvalProgram('import { json } from core:dataFormats\njson'))
      .evaluate(coreVat.globalEnvironment))
      .toBe(FabricDataFormats.forNameElseNull('json'));
  });
});

describe('ImportSources', () => {
  test('has the `core:` sources, with the standard intrinsics', () => {
    const std = FabricIntrinsics.STANDARD;

    expect(ImportSources.CORE.recordElseNull('core:base'))
      .toBe(CoreSources.recordElseNull('base', std));
    expect(ImportSources.CORE.recordElseNull('cap:')).toBeNull();
    expect(ImportSources.CORE.intrinsics).toBe(std);
    expect(ImportSources.CORE.fileOpener).toBeNull();
  });

  test('`withIntrinsics()` changes the intrinsics, but not `core:intrinsics`', () => {
    const set     = FabricIntrinsics.STANDARD.withOverrides({});
    const sources = ImportSources.CORE.withIntrinsics(set);

    expect(sources.intrinsics).toBe(set);
    expect(sources.recordElseNull('core:intrinsics')?.getElseNull('intrinsics'))
      .toBe(FabricIntrinsics.STANDARD);
    expect(ImportSources.CORE.intrinsics).toBe(FabricIntrinsics.STANDARD);
    expect(() => ImportSources.CORE.withIntrinsics(/** @type {*} */ (1)))
      .toThrow(FlanArgError);
  });

  test('`withFileOpener()` carries the host\'s file opener', () => {
    const opener  = Object.freeze({
      openSource: () => null, openOutput: () => null, kindOf: () => null,
      subDirectory: () => null
    });
    const sources =
      ImportSources.CORE.withFileOpener(/** @type {*} */ (opener));

    expect(sources.fileOpener).toBe(opener);
    expect(sources.withFileOpener(null).fileOpener).toBeNull();
    expect(() => ImportSources.CORE.withFileOpener(/** @type {*} */ ({})))
      .toThrow(FlanArgError);
  });

  test('throws for a `core:` source given', () => {
    expect(() => ImportSources.CORE.with('core:mine', new FabricRecord([])))
      .toThrow(FlanArgError);
  });

  test.each`
    what               | source        | record
    ${'a bad source'}  | ${'nope'}     | ${new FabricRecord([])}
    ${'not a record'}  | ${'my:'}      | ${new Map()}
  `('throws for $what', ({ source, record }) => {
    expect(() => ImportSources.CORE.with(source, record))
      .toThrow(FlanArgError);
  });

  test('is immutable', () => {
    const sources = ImportSources.CORE.with('my:', new FabricRecord([]));

    expect(sources.recordElseNull('my:')).not.toBeNull();
    expect(ImportSources.CORE.recordElseNull('my:')).toBeNull();
    expect(Object.isFrozen(sources)).toBe(true);
  });
});

describe('a vat\'s grant', () => {
  /**
   * Evaluates a program in a vat, the program taking the vat's grant
   * through its free names (as `flan` runs one).
   *
   * @param {Vat} vat The vat.
   * @param {string} text The program's text.
   * @returns {*} What it evaluates to.
   */
  const evaluateIn = (vat, text) => {
    const program = parse(text);

    return vat.prepareProgram(program)
      .evaluateElseNull(vat.environmentFor(program));
  };

  test('holds the built-in objects it has', () => {
    const { sink } = collector();
    const vat      = new Vat(StandardImports.of({ stdout: sink }));
    const grant    = vat.grant;

    // Not `exit`, which is the vat's own, in its intrinsics.
    expect([...grant.keys()].sort()).toStrictEqual(['stdout', 'terminal']);
    expect(grant.getElseNull('stdout'))
      .toBe(vat.capabilityElseNull('stdout'));
  });

  test('holds `args`, `argv`, and `env`, when its host gives them', () => {
    const vat    = new Vat(StandardImports.of(
      { env: { A: 'b' }, argv: ['x'], args: [new FabricInt(1n)] }));
    const result = evaluateIn(vat,
      '=> [args, argv, env] :==: [[1], ["x"], { A: "b" }]');

    expect(/** @type {*} */ (result).value).toBe(true);
  });

  test('is what the host\'s resolution gives, plus what the vat makes', () => {
    const fake   = new FabricOutputStream(new FabricIota(-99n, 'fake'),
      collector().sink);
    const vat    = new Vat(ImportSources.CORE.withGrant(
      new FabricRecord([['stdout', fake]])));

    expect(evaluateIn(vat, '=> stdout')).toBe(fake);
    expect(vat.environmentFor(parse('=> stderr')).has('stderr')).toBe(false);
  });

  test('a mock stream gets what a program prints to it', () => {
    const { sink, out } = collector();
    const mock = new FabricOutputStream(new FabricIota(-99n, 'mock'), sink);
    const vat  = new Vat(ImportSources.CORE.withGrant(
      new FabricRecord([['stdout', mock]])));

    evaluateIn(vat, 'stdout.printStr("hello\\n")');

    expect(out).toStrictEqual(['hello\n']);
  });

  test.each`
    what                     | options
    ${'args not an array'}   | ${{ args: 1 }}
    ${'args not of values'}  | ${{ args: [1] }}
    ${'argv not of strings'} | ${{ argv: [1] }}
    ${'env not an object'}   | ${{ env: 'x' }}
    ${'a bad file opener'}   | ${{ fileSystem: {} }}
    ${'intrinsics not so'}   | ${{ intrinsics: 1 }}
  `('`StandardImports.of()` throws for $what', ({ options }) => {
    expect(() => StandardImports.of(options)).toThrow(FlanArgError);
  });

  test('`StandardImports.of()` takes `env` as a `Map`, keeping strings only', () => {
    const vat    = new Vat(StandardImports.of(
      { env: new Map([['A', 'b'], ['N', /** @type {*} */ (1)]]) }));
    const result = evaluateIn(vat, '=> env :==: { A: "b" }');

    expect(/** @type {*} */ (result).value).toBe(true);
  });
});

/**
 * Makes the preparation options of the `core:` sources with the given
 * intrinsics.
 *
 * @param {FabricIntrinsics} intrinsics The intrinsics.
 * @returns {{ sources: ImportSources }} The options.
 */
const withIntrinsics = (intrinsics) =>
  ({ sources: ImportSources.CORE.withIntrinsics(intrinsics) });

describe('the intrinsics, as an evaluation option', () => {
  /** @type {FabricIntrinsics} A set whose `+` subtracts. */
  const MINUS = FabricIntrinsics.STANDARD.withOverrides({
    'infix +': (/** @type {*} */ a, /** @type {*} */ b) =>
      new FabricInt(BigInt(a.value) - BigInt(b.value))
  });

  test('a derived set is not the standard one', () => {
    expect(FabricIntrinsics.STANDARD.isStandard).toBe(true);
    expect(MINUS.isStandard).toBe(false);
    expect(MINUS.iota.name).toBe('intrinsics');
    expect(typeof MINUS.iota.sequence).toBe('bigint');
  });

  test('the translation uses the set it is given', () => {
    const block = parse('=> 10 + 3');

    expect(coreVat.prepareProgram(block)
      .evaluate(coreVat.globalEnvironment)).toStrictEqual(new FabricInt(13n));
    expect(FlanRuntime.prepareProgram(block, withIntrinsics(MINUS))
      .evaluate(coreVat.globalEnvironment)).toStrictEqual(new FabricInt(7n));
  });

  test('a vat prepares with its own copy, which `core:intrinsics` holds', () => {
    const vat = new Vat(StandardImports.of({ intrinsics: MINUS }));

    expect(vat.intrinsics).not.toBe(MINUS);
    expect(vat.intrinsics).toBeInstanceOf(MINUS.constructor);
    expect(vat.intrinsics.isStandard).toBe(false);
    expect(vat.globalEnvironment.has('intrinsics')).toBe(false);
    expect(vat.prepareProgram(parse(
      '=> intrinsics'))
      .evaluate(vat.globalEnvironment)).toBe(vat.intrinsics);
    expect(vat.prepareProgram(parse('=> 10 + 3'))
      .evaluate(vat.globalEnvironment)).toStrictEqual(new FabricInt(7n));
  });

  test('`intrinsics` is the set prepared with, and `core:intrinsics` the standard one', () => {
    const block = parse(
      'import { intrinsics: i } from core:intrinsics\n=> [i, intrinsics]');
    const result = /** @type {*} */ (
      FlanRuntime.prepareProgram(block, withIntrinsics(MINUS))
        .evaluate(coreVat.globalEnvironment));

    expect(result.getElseNull(0)).toBe(FabricIntrinsics.STANDARD);
    expect(result.getElseNull(1)).toBe(MINUS);
    expect(/** @type {*} */ (coreVat.prepareProgram(block)
      .evaluate(coreVat.globalEnvironment)).getElseNull(1))
      .toBe(coreVat.intrinsics);

    // The universal prelude's `intrinsics` is not an import of the program's.
    expect(block.imports.some((n) => n.bindings.some(
      (b) => (b.name === 'intrinsics')))).toBe(false);
  });

  test('the forms with `?` call the set\'s methods, not shortcuts', () => {
    /** @type {Array<number>} */
    const seen  = [];
    const std   = /** @type {*} */ (FabricIntrinsics.STANDARD);
    const SPY   = FabricIntrinsics.STANDARD.withOverrides({
      array: (/** @type {ReadonlyArray<BaseFabricValue>} */ items) => {
        seen.push(items.length);
        return std._model_array(items);
      }
    });
    const block = parse('const ?v = 1\n=> [?v, 2].length');
    const fn    = new FabricFunction(new FabricIota(-98n, 'f'), 0,
      (args) => new FabricInt(BigInt(args.length)), true);
    const env   = coreVat.globalEnvironment.with('f', fn);
    const call  = parse('const ?v = 1\n=> f(?v, 2)');

    expect(FlanRuntime.prepareProgram(block, withIntrinsics(SPY))
      .evaluate(env)).toStrictEqual(new FabricInt(2n));
    expect(FlanRuntime.prepareProgram(call, withIntrinsics(SPY))
      .evaluate(env)).toStrictEqual(new FabricInt(2n));
    expect(seen.length).toBeGreaterThan(0);
  });

  test.each`
    what                       | overrides
    ${'a method it has not'}   | ${{ nope: () => null }}
    ${'a replacement not fn'}  | ${{ 'infix +': 1 }}
    ${'not a map or object'}   | ${'x'}
  `('`withOverrides()` throws for $what', ({ overrides }) => {
    expect(() => FabricIntrinsics.STANDARD.withOverrides(overrides))
      .toThrow(FlanArgError);
  });

  test('`withOverrides()` takes a map', () => {
    const set = FabricIntrinsics.STANDARD.withOverrides(
      new Map([['infix -', () => new FabricString('x')]]));

    expect(FlanRuntime.prepareProgram(parse('=> 1 - 2'),
      withIntrinsics(set)).evaluate(coreVat.globalEnvironment))
      .toStrictEqual(new FabricString('x'));
    expect(Object.isFrozen(set)).toBe(true);
  });
});

describe('namespace imports, prepared', () => {
  test('bind each name the program refers to', () => {
    const result = coreVat.prepareProgram(
      parse('import ns from core:dataFormats\n=> [ns.json, ns.fval1, ns.json]'))
      .evaluate(coreVat.globalEnvironment);

    const array = /** @type {*} */ (result);

    expect(array.length).toBe(3);
    expect(array.getElseNull(0)).toBe(FabricDataFormats.forNameElseNull('json'));
    expect(array.getElseNull(1))
      .toBe(FabricDataFormats.forNameElseNull('fval1'));
    expect(array.getElseNull(2)).toBe(FabricDataFormats.forNameElseNull('json'));
  });

  test('report a name the source has not, at the first reference to it', () => {
    let thrown = null;

    try {
      coreVat.prepareProgram(
        parse('import ns from core:base\nconst a = 1\n=> [ns.Nope, ns.Nope, a]'));
    } catch (e) {
      thrown = e;
    }

    expect(thrown).toBeInstanceOf(FlanRuntimeError);
    expect(/** @type {*} */ (thrown).catalogMessage).toBe(
      'Cannot import `ns.Nope`: `core:base` has no `Nope`.');
    expect(/** @type {*} */ (thrown).span).toStrictEqual(
      { path: 'test', start: 41, length: 7 });
  });

  test('of a source there is not, report it at the import', () => {
    expect(() => coreVat.prepareProgram(
      parse('import ns from core:nope\n=> ns.x')))
      .toThrow('test@0+24: Cannot import from `core:nope`: no such source.');
  });
});
