import { FabricFunction, FabricRecord, IotaFactory } from '@this/data-model';
import { FlanArgError, FlanInternalError } from '@this/error';
import {
  Environment, FlanRuntime, ImportSources, Vat
} from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

import { SysModules } from '#p/SysModules';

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

describe('a vat\'s `sys:` sources', () => {
  test('serve each module, as the record of its exports', () => {
    const vat    = new Vat(ImportSources.CORE);
    const record = vat.importSources.recordElseNull('sys:options');

    expect(record).toBeInstanceOf(FabricRecord);
    expect(/** @type {FabricRecord} */ (record).getElseNull('parse'))
      .toBeInstanceOf(FabricFunction);
    expect(runIn(vat, 'import { parse } from sys:options\n=> parse'))
      .toBe(/** @type {FabricRecord} */ (record).getElseNull('parse'));
  });

  test('evaluate a module once per vat, as the vat\'s own', () => {
    const vat1  = new Vat(ImportSources.CORE);
    const vat2  = new Vat(ImportSources.CORE);
    const text  = 'import { parse } from sys:options\n=> parse';
    const first = runIn(vat1, text);

    expect(runIn(vat1, text)).toBe(first);
    expect(runIn(vat2, text)).not.toBe(first);
    expect(runIn(vat2, text)).toBeInstanceOf(FabricFunction);
  });

  test.each`
    what                       | source
    ${'the naked scheme'}      | ${'sys:'}
    ${'a module there is not'} | ${'sys:nope'}
    ${'an internal module'}    | ${'sys:ttyPolicy'}
    ${'an inherited name'}     | ${'sys:toString'}
  `('have no $what', ({ source }) => {
    const vat = new Vat(ImportSources.CORE);

    expect(vat.importSources.recordElseNull(source)).toBeNull();
    expect(() => runIn(vat, `import { a } from ${source}\n=> a`))
      .toThrow(`Cannot import from \`${source}\`: no such source.`);
  });

  test('are not there outside a vat', () => {
    expect(ImportSources.CORE.recordElseNull('sys:options')).toBeNull();
    expect(() => FlanRuntime.prepareProgram(
      parse('import { parse } from sys:options\n=> parse')))
      .toThrow('Cannot import from `sys:options`: no such source.');
  });
});

describe('ImportSources and `sys:`', () => {
  test('rejects a `sys:` source given', () => {
    expect(() => ImportSources.CORE.with('sys:mine', new FabricRecord([])))
      .toThrow(FlanArgError);
  });

  test('`withSysModules()` takes a set of modules, or `null`', () => {
    const record  = new FabricRecord([]);
    const modules = Object.freeze({
      recordElseNull: (/** @type {string} */ name) =>
        ((name === 'mine') ? record : null)
    });
    const sources = ImportSources.CORE.withSysModules(modules);

    expect(sources.recordElseNull('sys:mine')).toBe(record);
    expect(sources.recordElseNull('sys:other')).toBeNull();
    expect(sources.recordElseNull('sys:')).toBeNull();
    expect(sources.withSysModules(null).recordElseNull('sys:mine'))
      .toBeNull();
    expect(sources.with('my:', record).recordElseNull('sys:mine'))
      .toBe(record);
    expect(() => ImportSources.CORE.withSysModules(/** @type {*} */ ({})))
      .toThrow(FlanArgError);
  });
});

describe('SysModules', () => {
  test('`NAMES` lists the embedded modules, in order', () => {
    expect(SysModules.NAMES).toContain('options');
    expect([...SysModules.NAMES].sort()).toStrictEqual([...SysModules.NAMES]);
  });

  test('a module\'s spans have its source as their path', () => {
    expect(SysModules.pathOf('options')).toBe('sys:options');
  });

  test('loads a module of functions', () => {
    const module = SysModules._testing_loadText('ok',
      'import { modeOf } from core:tty\n'
      + 'fn twice(x) => x * 2\n=> { modeOf: modeOf, twice: twice }\n',
      freshEnvironment());

    expect(module.getElseNull('twice')).toBeInstanceOf(FabricFunction);
  });

  test.each`
    what                            | text
    ${'text which does not parse'}  | ${'fn (\n'}
    ${'a name from outside'}        | ${'fn f() => stdout\n=> { f: f }\n'}
    ${'a result not a record'}      | ${'=> 1\n'}
    ${'a record not of functions'}  | ${'=> { a: 1 }\n'}
    ${'no result'}                  | ${'const a = 1\n'}
    ${'a failure as it runs'}       | ${'const a = 1 / 0\n=> {}\n'}
    ${'an import from `cap:`'}      | ${'import { stdout } from cap:\n=> {}\n'}
    ${'an import from `sys:`'}      | ${'import { parse } from sys:options\n=> {}\n'}
  `('reports $what as a bug, naming the module', ({ text }) => {
    expect(() => SysModules._testing_loadText('bad', text, freshEnvironment()))
      .toThrow(FlanInternalError);
    expect(() => SysModules._testing_loadText('bad', text, freshEnvironment()))
      .toThrow(/^System Flan module `sys:bad`: /);
  });
});
