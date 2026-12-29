import {
  FabricBoolean, FabricInt, FabricRecord, FabricString, FabricSymbol,
  IotaFactory
} from '@this/data-model';
import { FlanArgError } from '@this/error';
import { FabricLoader } from '@this/std-core';

/**
 * Makes a loader over a host side which notes what it is given.
 *
 * @param {?{ name: string, what: 'kind'|'module' }} [need] What the host side
 *   says is needed next, or `null` (the default) for nothing.
 * @returns {{ loader: FabricLoader, given: Array<*>, iotas: IotaFactory }} The
 *   loader, what the host side is given, by each call, and the maker of the
 *   `iota`s of the vat which has the loader.
 */
function loaderOver(need = null) {
  const given = [];
  const note  = (name) => (...args) => {
    given.push([name, ...args]);
    return need;
  };
  const iotas = new IotaFactory();
  const host  = {
    addModule:  note('addModule'),
    addName:    note('addName'),
    addProgram: note('addProgram'),
    fail:       note('fail'),
    needNext:   need
  };

  const vat   = {
    exportsOf: (...args) => {
      given.push(['exportsOf', ...args]);
      return new FabricRecord([]);
    },
    loader:    () => host
  };

  return {
    given, iotas, loader: new FabricLoader(iotas.makeIota(), iotas, vat)
  };
}

const str  = (text) => new FabricString(text);
const sym  = (text) => new FabricSymbol(text);
const keys = (record) => new Map(Object.entries(record)
  .map(([key, value]) => [key, str(value)]));

test('the constructor takes the maker of a vat\'s `iota`s, and a host side', () => {
  const iotas = new IotaFactory();
  const make  = (/** @type {*} */ maker, /** @type {*} */ vat) =>
    new FabricLoader(iotas.makeIota(), maker, vat);

  expect(() => make(null, { exportsOf: () => null, loader: () => null }))
    .toThrow(FlanArgError);
  expect(() => make(iotas, null)).toThrow(FlanArgError);
  expect(() => make(iotas, { loader: () => null })).toThrow(FlanArgError);
});

test('each method passes on what it is given', () => {
  const { given, loader } = loaderOver();
  const ast               = new FabricInt(1n);

  loader._model_addProgram(ast);
  loader._model_addProgram(ast, keys({ path: 'p' }));
  loader._model_addName(str('a'), sym('file'));
  loader._model_addName(
    str('a'), sym('plainDirectory'), keys({ path: 'p', why: 'w.' }));
  loader._model_addModule(str('a'), ast);
  loader._model_addModule(str('a'), ast, keys({ path: 'p' }));
  loader._model_addModule(str('a'), ast, new Map([['scope', sym('public')]]));
  loader._model_addModule(str('a'), ast, new Map([['scope', sym('module')]]));
  loader._model_fail(str('a'), str('w.'));
  expect(given).toStrictEqual([
    ['addProgram', ast, null],
    ['addProgram', ast, 'p'],
    ['addName', 'a', 'file', null, null],
    ['addName', 'a', 'plainDirectory', 'p', 'w.'],
    ['addModule', 'a', ast, null, false],
    ['addModule', 'a', ast, 'p', false],
    ['addModule', 'a', ast, null, true],
    ['addModule', 'a', ast, null, false],
    ['fail', 'a', 'w.']
  ]);
});

test('`exportsOf` passes on whether a private module is allowed, and by which vat', () => {
  const { given, iotas, loader } = loaderOver();
  const allowing                 = (value) => new Map([['allowPrivate', value]]);

  expect(loader._model_exportsOf(str('a'))).toStrictEqual(new FabricRecord([]));
  loader._model_exportsOf(str('a'), allowing(FabricBoolean.TRUE));
  loader._model_exportsOf(str('a'), allowing(FabricBoolean.FALSE));
  expect(given).toStrictEqual([
    ['exportsOf', 'a', false, iotas],
    ['exportsOf', 'a', true, iotas],
    ['exportsOf', 'a', false, iotas]
  ]);
});

test('what is needed next is a record', () => {
  const { loader } = loaderOver({ name: 'a.b', what: 'kind' });

  expect(loader._model_addProgram(new FabricInt(1n))).toStrictEqual(
    new FabricRecord([['name', str('a.b')], ['what', sym('kind')]]));
  expect(loaderOver().loader._model_addProgram(new FabricInt(1n))).toBeNull();
  expect(loader['_model_get needNext']()).toStrictEqual(
    new FabricRecord([['name', str('a.b')], ['what', sym('kind')]]));
  expect(loaderOver().loader['_model_get needNext']()).toBeNull();
});

test.each([
  [(l) => l._model_addName(sym('a'), sym('file')),
    'Argument 1 of `.addName()` must be a `String`; got a value of class `Symbol`.'],
  [(l) => l._model_addName(str('a'), str('file')),
    'Argument 2 of `.addName()` must be a `Symbol`; got a value of class `String`.'],
  [(l) => l._model_addName(str('a'), sym('link')),
    'Argument 2 of `.addName()` must be `@file`, `@directory`, or '
      + '`@plainDirectory`; got `@link`.'],
  [(l) => l._model_addName(str('a'), sym('file'), keys({ why: '' })),
    'Keyword argument `why` must be a `String` which is not empty; got `""`.'],
  [(l) => l._model_addName(str('a'), sym('file'), new Map([['path', sym('a')]])),
    'Keyword argument `path` must be a `String`; got a value of class `Symbol`.'],
  [(l) => l._model_addModule(new FabricInt(1n), new FabricInt(1n)),
    'Argument 1 of `.addModule()` must be a `String`; got a value of class `Int`.'],
  [(l) => l._model_exportsOf(sym('a')),
    'Argument 1 of `.exportsOf()` must be a `String`; got a value of class `Symbol`.'],
  [(l) => l._model_exportsOf(str('a'), keys({ allowPrivate: 'yes' })),
    'Keyword argument `allowPrivate` must be a `Boolean`; got a value of class `String`.'],
  [(l) => l._model_fail(str('a'), new FabricInt(1n)),
    'Argument 2 of `.fail()` must be a `String`; got a value of class `Int`.'],
  [(l) => l._model_fail(str('a'), str('')),
    'Argument 2 of `.fail()` must be a `String` which is not empty; got `""`.']
])('call %# is refused, and nothing is passed on', (call, message) => {
  const { given, loader } = loaderOver();

  expect(() => call(loader)).toThrow(message);
  expect(given).toStrictEqual([]);
});
