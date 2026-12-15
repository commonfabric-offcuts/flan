import {
  FabricFunction, FabricInt, FabricRecord, IotaFactory
} from '@this/data-model';
import { FlanArgError, FlanInternalError } from '@this/error';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

import { Environment } from '#p/Environment';
import { FlanModules } from '#p/FlanModules';
import { FlanRuntime } from '#p/FlanRuntime';

/**
 * Parses a program as `flan` runs one, from a source named `test`.
 *
 * @param {string} text The text.
 * @returns {*} The program.
 */
const parse = (text) => FlanParser.parseProgram(text, 'test');

/**
 * Gets what a program run in a vat gives.
 *
 * @param {Vat} vat The vat.
 * @param {string} text The program's text.
 * @returns {*} Its value.
 */
const runIn = (vat, text) =>
  vat.prepareProgram(parse(text)).evaluate(vat.globalEnvironment);

/**
 * Makes an environment of a vat of its own, for loading a module in.
 *
 * @returns {Environment} The environment.
 */
const freshEnvironment = () =>
  Environment.fromBindings(new Map(), new IotaFactory());

describe('a vat\'s `core:` sources written in Flan', () => {
  test('serve each module, as the record of its exports', () => {
    const vat    = new Vat(ImportSources.CORE);
    const record = vat.importSources.recordElseNull('core:options');

    expect(record).toBeInstanceOf(FabricRecord);
    expect(/** @type {FabricRecord} */ (record).getElseNull('parse'))
      .toBeInstanceOf(FabricFunction);
    expect(runIn(vat, 'import { parse } from core:options\n=> parse'))
      .toBe(/** @type {FabricRecord} */ (record).getElseNull('parse'));
  });

  test('evaluate a module once per vat, as the vat\'s own', () => {
    const vat1  = new Vat(ImportSources.CORE);
    const vat2  = new Vat(ImportSources.CORE);
    const text  = 'import { parse } from core:options\n=> parse';
    const first = runIn(vat1, text);

    expect(runIn(vat1, text)).toBe(first);
    expect(runIn(vat2, text)).not.toBe(first);
    expect(runIn(vat2, text)).toBeInstanceOf(FabricFunction);
  });

  test('are in the naked `core:`, beside the built-in ones', () => {
    const vat   = new Vat(ImportSources.CORE);
    const naked = /** @type {FabricRecord} */ (
      vat.importSources.recordElseNull('core:'));

    expect(naked.getElseNull('options'))
      .toBe(vat.importSources.recordElseNull('core:options'));
    expect(naked.getElseNull('base'))
      .toBe(vat.importSources.recordElseNull('core:base'));
    expect(runIn(vat, 'import core from core:\n=> core.options[@parse]'))
      .toBe(runIn(vat, 'import { parse } from core:options\n=> parse'));
  });

  test('are evaluated from the naked `core:` only as their names are imported', () => {
    // Each `iota` a module's evaluation makes takes the vat's next number,
    // so the next one a program makes after its imports shows which
    // modules they evaluated.
    const nextAfter = (/** @type {string} */ imports,
        /** @type {string} */ names) =>
      runIn(new Vat(ImportSources.CORE),
        `${imports}\n=> [${names}, intrinsics.iota().sequence]`)
        .getElseNull(1).value;
    const alone   = nextAfter('import { json } from core:dataFormats', 'json');
    const options = nextAfter('import { parse } from core:options', 'parse');
    const tty     =
      nextAfter('import { resolvePalette } from core:tty', 'resolvePalette');

    expect(nextAfter('import { dataFormats } from core:', 'dataFormats'))
      .toBe(alone);
    expect(nextAfter('import { options } from core:', 'options'))
      .toBe(options);
    expect(nextAfter('import { tty } from core:', 'tty')).toBe(tty);
    expect(nextAfter('import c from core:', 'c.options')).toBe(options);
    expect(nextAfter('import { options, tty } from core:', '[options, tty]'))
      .toBe(options + tty - alone);
  });

  test('number what a module makes from the vat\'s sequence, when it is made', () => {
    const vat    = new Vat(ImportSources.CORE);
    const before = runIn(vat, '=> intrinsics.iota()');
    const made   =
      runIn(vat, 'import { options } from core:\n=> options[@parse]');
    const after  = runIn(vat, '=> intrinsics.iota()');

    expect(before.sequence < made.iota.sequence).toBe(true);
    expect(made.iota.sequence < after.sequence).toBe(true);
  });

  test.each`
    what                       | source
    ${'a module there is not'} | ${'core:nope'}
    ${'an internal module'}    | ${'core:ttyPolicy'}
    ${'an inherited name'}     | ${'core:toString'}
  `('have no $what', ({ source }) => {
    const vat = new Vat(ImportSources.CORE);

    expect(vat.importSources.recordElseNull(source)).toBeNull();
    expect(() => runIn(vat, `import { a } from ${source}\n=> a`))
      .toThrow(`Cannot import from \`${source}\`: no such source.`);
  });

  test('are not there outside a vat', () => {
    expect(ImportSources.CORE.recordElseNull('core:options')).toBeNull();
    expect(/** @type {FabricRecord} */ (
      ImportSources.CORE.recordElseNull('core:')).getElseNull('options'))
      .toBeNull();
    expect(() => FlanRuntime.prepareProgram(
      parse('import { parse } from core:options\n=> parse')))
      .toThrow('Cannot import from `core:options`: no such source.');
  });
});

describe('the `sys:` sources', () => {
  test('are a vat of system Flan\'s, each module as the record of its exports', () => {
    const vat    = new Vat(ImportSources.SYSTEM);
    const record = /** @type {FabricRecord} */ (
      vat.importSources.recordElseNull('sys:ttyPolicy'));

    expect(record.getElseNull('decide')).toBeInstanceOf(FabricFunction);
    expect(vat.importSources.recordElseNull('sys:ttyPolicy')).toBe(record);
    expect(runIn(vat, 'import { decide } from sys:ttyPolicy\n=> decide'))
      .toBe(record.getElseNull('decide'));
    expect(new Vat(ImportSources.SYSTEM).importSources
      .recordElseNull('sys:ttyPolicy')).not.toBe(record);
  });

  test.each`
    what                       | source
    ${'the naked scheme'}      | ${'sys:'}
    ${'a module there is not'} | ${'sys:nope'}
    ${'a `core:` module'}      | ${'sys:options'}
    ${'an inherited name'}     | ${'sys:toString'}
  `('of system Flan have no $what', ({ source }) => {
    expect(new Vat(ImportSources.SYSTEM).importSources.recordElseNull(source))
      .toBeNull();
  });

  test('are no other vat\'s, nor of any resolution outside a vat', () => {
    const vat = new Vat(ImportSources.CORE);

    for (const source of ['sys:', 'sys:ttyPolicy', 'sys:fviOptions']) {
      expect(vat.importSources.recordElseNull(source)).toBeNull();
      expect(ImportSources.CORE.recordElseNull(source)).toBeNull();
      expect(ImportSources.SYSTEM.recordElseNull(source)).toBeNull();
    }

    expect(() => runIn(vat, 'import { decide } from sys:ttyPolicy\n=> decide'))
      .toThrow('Cannot import from `sys:ttyPolicy`: no such source.');
  });

  test('`SYS_NAMES` lists them, in order', () => {
    expect(ImportSources.SYS_NAMES).toContain('ttyPolicy');
    expect(ImportSources.SYS_NAMES).not.toContain('options');
    expect([...ImportSources.SYS_NAMES].sort())
      .toStrictEqual([...ImportSources.SYS_NAMES]);
  });
});

describe('ImportSources and `sys:`', () => {
  test('`isSystem` tells a resolution of system Flan', () => {
    expect(ImportSources.SYSTEM.isSystem).toBe(true);
    expect(ImportSources.CORE.isSystem).toBe(false);
    expect(ImportSources.SYSTEM.with('my:', new FabricRecord([])).isSystem)
      .toBe(true);
  });

  test('`withSysModules()` takes a set of modules, or `null`, only of system Flan', () => {
    const record = new FabricRecord([]);

    /**
     * Gets a source's record: only `sys:mine` has one.
     *
     * @param {string} path The source's path.
     * @returns {?FabricRecord} The record, or `null`.
     */
    const recordElseNull = (path) => ((path === 'mine') ? record : null);
    const modules = Object.freeze({ recordElseNull });
    const sources = ImportSources.SYSTEM.withSysModules(modules);

    expect(sources.recordElseNull('sys:mine')).toBe(record);
    expect(sources.recordElseNull('sys:')).toBeNull();
    expect(sources.withSysModules(null).recordElseNull('sys:mine'))
      .toBeNull();
    expect(() => ImportSources.CORE.withSysModules(modules))
      .toThrow(FlanArgError);
    expect(() => ImportSources.SYSTEM.withSysModules(/** @type {*} */ ({})))
      .toThrow(FlanArgError);
  });

  test('rejects a `sys:` or `core:` source given', () => {
    expect(() => ImportSources.CORE.with('sys:mine', new FabricRecord([])))
      .toThrow(FlanArgError);
    expect(() => ImportSources.CORE.with('core:mine', new FabricRecord([])))
      .toThrow(FlanArgError);
  });
});

describe('ImportSources and `core:` modules', () => {
  test('`withCoreModules()` takes a set of modules, or `null`', () => {
    const record  = new FabricRecord([]);
    /**
     * Gets a source's record: only `core:mine` has one.
     *
     * @param {string} path The source's path.
     * @param {?FabricRecord} builtIn_unused Its built-in record.
     * @returns {?FabricRecord} The record, or `null`.
     */
    const recordElseNull = (path, builtIn_unused) =>
      ((path === 'mine') ? record : null);
    const modules = Object.freeze({ recordElseNull });
    const sources = ImportSources.CORE.withCoreModules(modules);
    const base    = ImportSources.CORE.recordElseNull('core:base');

    expect(sources.recordElseNull('core:mine')).toBe(record);
    expect(sources.recordElseNull('core:other')).toBeNull();
    expect(sources.recordElseNull('core:base')).toBe(base);
    expect(sources.withCoreModules(null).recordElseNull('core:mine'))
      .toBeNull();
    expect(sources.with('my:', record).recordElseNull('core:mine'))
      .toBe(record);
    expect(() => ImportSources.CORE.withCoreModules(/** @type {*} */ ({})))
      .toThrow(FlanArgError);
  });
});

describe('FlanModules', () => {
  test('`namesOf()` lists the embedded modules of a scheme, in order', () => {
    expect(FlanModules.namesOf('core')).toContain('options');
    expect(FlanModules.namesOf('sys')).toContain('ttyPolicy');
    expect([...FlanModules.namesOf('core')].sort())
      .toStrictEqual([...FlanModules.namesOf('core')]);
  });

  test('a module\'s spans have its source as their path', () => {
    expect(FlanModules.pathOf('core', 'options')).toBe('core:options');
    expect(FlanModules.pathOf('sys', 'ttyPolicy')).toBe('sys:ttyPolicy');
  });

  test('takes only a scheme it has', () => {
    expect(() => new FlanModules('cap', freshEnvironment()))
      .toThrow(FlanArgError);
  });

  test.each`
    scheme
    ${'core'}
    ${'sys'}
  `('loads a `$scheme:` module, whose members are its exports', ({ scheme }) => {
    const module = FlanModules._testing_loadText(scheme, 'ok',
      'import { modeOf } from core:tty\n'
      + 'export fn twice(x) => x * 2\nunused fn hidden() => 1\n'
      + 'export const LIMIT = twice(modeOf("#000000") == @dark ? 2 : 3)\n'
      + 'export class Point {}\n',
      freshEnvironment());

    expect([...module.keys()].sort()).toStrictEqual(['LIMIT', 'Point', 'twice']);
    expect(module.getElseNull('twice')).toBeInstanceOf(FabricFunction);
    expect(module.getElseNull('LIMIT')).toStrictEqual(new FabricInt(4n));
  });

  test('loads a module which exports nothing as the empty record', () => {
    const module = FlanModules._testing_loadText('sys', 'none',
      'unused const a = 1\n', freshEnvironment());

    expect(module.size).toBe(0);
  });

  test('loads exports defined after a statement, in a nested block', () => {
    const module = FlanModules._testing_loadText('sys', 'nested',
      'export fn a() => 1\na()\nexport fn b() => a() + 1\n',
      freshEnvironment());

    expect([...module.keys()].sort()).toStrictEqual(['a', 'b']);
  });

  test('allows the intrinsics, which every program has', () => {
    const module = FlanModules._testing_loadText('sys', 'ok',
      'export fn add(a, b) => intrinsics."infix +"(a, b)\n',
      freshEnvironment());

    expect(module.getElseNull('add')).toBeInstanceOf(FabricFunction);
  });

  test('joins a `core:` module to its source\'s built-in members', () => {
    const builtIn = /** @type {FabricRecord} */ (
      ImportSources.CORE.recordElseNull('core:tty'));
    const module  = FlanModules._testing_loadText('core', 'tty',
      'import { modeOf } from core:tty\n'
      + 'export fn mode(c) => modeOf(c)\n',
      freshEnvironment());

    expect(module.getElseNull('mode')).toBeInstanceOf(FabricFunction);
    expect(module.getElseNull('modeOf')).toBe(builtIn.getElseNull('modeOf'));
    expect(module.size).toBe(builtIn.size + 1);
  });

  test('reports a module which exports a built-in member\'s name', () => {
    const text = 'export fn modeOf(c) => c\n';

    expect(() => FlanModules._testing_loadText('core', 'tty', text,
      freshEnvironment()))
      .toThrow('System Flan module `core:tty`: It exports `modeOf`, which '
        + 'its source has built in.');
  });

  test.each`
    what                            | text
    ${'text which does not parse'}  | ${'fn (\n'}
    ${'a name from outside'}        | ${'export fn f() => stdout\n'}
    ${'a global even unused'}       | ${'unused const c = core\n'}
    ${'a result'}                   | ${'export const a = 1\n=> { :a }\n'}
    ${'an exported `let`'}          | ${'export let a = 1\n'}
    ${'a failure as it runs'}       | ${'unused const a = 1 / 0\n'}
    ${'an import from `cap:`'}      | ${'import { stdout } from cap:\nexport fn f() => stdout\n'}
    ${'an import of nothing there'} | ${'import { nope } from core:base\nexport fn f() => nope\n'}
    ${'an import from `sys:`'}      | ${'import { decide } from sys:ttyPolicy\nexport fn f() => decide\n'}
    ${'an import of a Flan source'} | ${'import { parse } from core:options\nexport fn f() => parse\n'}
  `('reports $what as a bug, naming the module', ({ text }) => {
    for (const scheme of ['core', 'sys']) {
      const load = () => FlanModules._testing_loadText(scheme, 'bad', text,
        freshEnvironment());

      expect(load).toThrow(FlanInternalError);
      expect(load).toThrow(
        new RegExp(`^System Flan module \`${scheme}:bad\`: `));
    }
  });
});
