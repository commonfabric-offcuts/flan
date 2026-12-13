import { FabricFunction, FabricRecord, IotaFactory } from '@this/data-model';
import { FlanArgError, FlanInternalError } from '@this/error';
import {
  Environment, FlanRuntime, ImportSources, Vat
} from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

import { CoreModules } from '#p/CoreModules';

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

describe('ImportSources and `sys:`', () => {
  test('has no `sys:` source, in a vat or out of one', () => {
    const vat = new Vat(ImportSources.CORE);

    for (const source of ['sys:', 'sys:options', 'sys:ttyPolicy']) {
      expect(vat.importSources.recordElseNull(source)).toBeNull();
      expect(ImportSources.CORE.recordElseNull(source)).toBeNull();
    }

    expect(() => runIn(vat, 'import { parse } from sys:options\n=> parse'))
      .toThrow('Cannot import from `sys:options`: no such source.');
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

describe('CoreModules', () => {
  test('`NAMES` lists the embedded modules, in order', () => {
    expect(CoreModules.NAMES).toContain('options');
    expect([...CoreModules.NAMES].sort()).toStrictEqual([...CoreModules.NAMES]);
  });

  test('a module\'s spans have its source as their path', () => {
    expect(CoreModules.pathOf('options')).toBe('core:options');
  });

  test('loads a module of functions', () => {
    const module = CoreModules._testing_loadText('ok',
      'import { modeOf } from core:tty\n'
      + 'fn twice(x) => x * 2\n=> { :modeOf, :twice }\n',
      freshEnvironment());

    expect(module.getElseNull('twice')).toBeInstanceOf(FabricFunction);
  });

  test('joins a module to its source\'s built-in members', () => {
    const builtIn = /** @type {FabricRecord} */ (
      ImportSources.CORE.recordElseNull('core:tty'));
    const module  = CoreModules._testing_loadText('tty',
      'import { modeOf } from core:tty\n'
      + 'fn mode(c) => modeOf(c)\n=> { :mode }\n',
      freshEnvironment());

    expect(module.getElseNull('mode')).toBeInstanceOf(FabricFunction);
    expect(module.getElseNull('modeOf')).toBe(builtIn.getElseNull('modeOf'));
    expect(module.size).toBe(builtIn.size + 1);
  });

  test('reports a module which exports a built-in member\'s name', () => {
    const text = 'fn modeOf(c) => c\n=> { :modeOf }\n';

    expect(() => CoreModules._testing_loadText('tty', text,
      freshEnvironment()))
      .toThrow('System Flan module `core:tty`: It exports `modeOf`, which '
        + 'its source has built in.');
  });

  test.each`
    what                            | text
    ${'text which does not parse'}  | ${'fn (\n'}
    ${'a name from outside'}        | ${'fn f() => stdout\n=> { :f }\n'}
    ${'a result not a record'}      | ${'=> 1\n'}
    ${'a record not of functions'}  | ${'=> { a: 1 }\n'}
    ${'no result'}                  | ${'const a = 1\n'}
    ${'a failure as it runs'}       | ${'const a = 1 / 0\n=> {}\n'}
    ${'an import from `cap:`'}      | ${'import { stdout } from cap:\n=> {}\n'}
    ${'an import from `sys:`'}      | ${'import { parse } from sys:options\n=> {}\n'}
    ${'an import of a Flan source'} | ${'import { parse } from core:options\n=> {}\n'}
  `('reports $what as a bug, naming the module', ({ text }) => {
    expect(() => CoreModules._testing_loadText('bad', text, freshEnvironment()))
      .toThrow(FlanInternalError);
    expect(() => CoreModules._testing_loadText('bad', text, freshEnvironment()))
      .toThrow(/^System Flan module `core:bad`: /);
  });
});
