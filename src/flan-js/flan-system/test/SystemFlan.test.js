import {
  FabricArray, FabricBoolean, FabricFunction, FabricInt, FabricRecord,
  FabricString, FabricSymbol
} from '@this/data-model';
import { FlanArgError, FlanInternalError } from '@this/error';
import { SystemFlan } from '@this/flan-system';

describe('SystemFlan.NAMES', () => {
  test('lists the embedded modules, in order', () => {
    expect(SystemFlan.NAMES).toContain('ttyPolicy');
    expect([...SystemFlan.NAMES].sort()).toStrictEqual([...SystemFlan.NAMES]);
  });
});

describe('SystemFlan.sysModule()', () => {
  test('gives a `sys:` module\'s record, the same each time', () => {
    const module = SystemFlan.sysModule('options');

    expect(module).toBeInstanceOf(FabricRecord);
    expect(module.getElseNull('parse')).toBeInstanceOf(FabricFunction);
    expect(SystemFlan.sysModule('options')).toBe(module);
  });

  test('rejects a name which is not a `sys:` module', () => {
    expect(() => SystemFlan.sysModule('nope')).toThrow(FlanArgError);
    expect(() => SystemFlan.sysModule('ttyPolicy')).toThrow(FlanArgError);
  });
});

describe('the module `fviOptions`', () => {
  test('describes options `sys:options` parses', () => {
    const describe = /** @type {FabricFunction} */ (
      SystemFlan.module('fviOptions').getElseNull('description'));
    const description = /** @type {FabricRecord} */ (describe.call([]));
    const parse = /** @type {FabricFunction} */ (
      SystemFlan.sysModule('options').getElseNull('parse'));
    const args = ['--no-read', '--read-format=json', 'it', '--help']
      .map((a) => new FabricString(a));
    const result = /** @type {FabricRecord} */ (
      parse.call([description, new FabricArray(args)]));
    const options = /** @type {FabricRecord} */ (result.getElseNull('options'));

    expect([...options.keys()]).toStrictEqual(['noRead', 'readFormat']);
    expect(SystemFlan.fromFabric(result.getElseNull('args')))
      .toBeInstanceOf(FabricArray);
  });
});

describe('SystemFlan.module()', () => {
  test('gives a module\'s record of functions', () => {
    const module = SystemFlan.module('ttyPolicy');

    expect(module).toBeInstanceOf(FabricRecord);
    for (const name of [
      'colorModeOf', 'decide', 'depthOf', 'incrementalWritesOf', 'isTerminal',
      'needsBackground', 'widthOf'
    ]) {
      expect(module.getElseNull(name)).toBeInstanceOf(FabricFunction);
    }
  });

  test('loads a module once', () => {
    expect(SystemFlan.module('ttyPolicy')).toBe(SystemFlan.module('ttyPolicy'));
  });

  test('rejects a name which is not a module', () => {
    expect(() => SystemFlan.module('noSuch')).toThrow(FlanArgError);
    expect(() => SystemFlan.module('toString')).toThrow(FlanArgError);
  });
});

describe('SystemFlan.call()', () => {
  test('calls a function, converting its arguments and its result', () => {
    expect(SystemFlan.call('ttyPolicy', 'widthOf',
      [{ width: Symbol.for('auto') }, { isTerminal: true, columns: 120 }]))
      .toBe(120);
    expect(SystemFlan.call('ttyPolicy', 'widthOf',
      [{}, { isTerminal: false }]))
      .toBe(Symbol.for('none'));
    expect(SystemFlan.call('ttyPolicy', 'decide',
      [{ notTerminal: true }, { isTerminal: true, columns: 120 }]))
      .toStrictEqual({
        colorMode:         Symbol.for('none'),
        depth:             Symbol.for('none'),
        incrementalWrites: false,
        isTerminal:        false,
        width:             Symbol.for('none')
      });
    expect(SystemFlan.call('ttyPolicy', 'colorModeOf', [
      { color: Symbol.for('rgb') },
      { isTerminal: true, background: '#1e1e1e' }
    ])).toBe(Symbol.for('dark'));
  });

  test('leaves out a property whose value is `undefined`', () => {
    expect(SystemFlan.call('ttyPolicy', 'widthOf',
      [{ width: undefined }, { isTerminal: true, columns: undefined }]))
      .toBe(80);
  });

  test('takes Fabric values as they are', () => {
    const tty = new FabricRecord([['width', FabricInt.from(60)]]);

    expect(SystemFlan.call('ttyPolicy', 'widthOf',
      [tty, { isTerminal: false }]))
      .toBe(60);
  });

  test('reports a missing function as a bug', () => {
    expect(() => SystemFlan.call('ttyPolicy', 'noSuch'))
      .toThrow(FlanInternalError);
  });

  test('reports a failing call as a bug', () => {
    // `isTerminal` must be a boolean; this is not one of the inputs the
    // module was written for.
    expect(() => SystemFlan.call('ttyPolicy', 'isTerminal',
      [{}, { isTerminal: 1 }]))
      .toThrow(FlanInternalError);
    expect(() => SystemFlan.call('ttyPolicy', 'isTerminal', [{}]))
      .toThrow(FlanInternalError);
  });
});

describe('SystemFlan._testing_loadText()', () => {
  test('loads a module of functions', () => {
    const module = SystemFlan._testing_loadText('ok',
      'fn twice(x) => x * 2;\n=> { twice: twice }\n');

    expect(module.getElseNull('twice')).toBeInstanceOf(FabricFunction);
  });

  test.each`
    what                              | text
    ${'text which does not parse'}    | ${'fn (\n'}
    ${'a name from outside'}          | ${'fn f() => stdout;\n=> { f: f }\n'}
    ${'a global even unused'}         | ${'const c = core;\n=> {}\n'}
    ${'a result not a record'}        | ${'=> 1\n'}
    ${'a record not of functions'}    | ${'=> { a: 1 }\n'}
    ${'no result'}                    | ${'const a = 1;\n'}
    ${'a failure as it runs'}         | ${'const a = 1 / 0;\n=> {}\n'}
    ${'an import from `cap:`'}        | ${'import { stdout } from cap:\n=> {}\n'}
    ${'an import of nothing there'}   | ${'import { nope } from core:base\n=> {}\n'}
  `('reports $what as a bug', ({ text }) => {
    expect(() => SystemFlan._testing_loadText('bad', text))
      .toThrow(FlanInternalError);
  });

  test('allows the intrinsics, which every program has', () => {
    const module = SystemFlan._testing_loadText('ok',
      ''
      + 'fn add(a, b) => intrinsics."infix +"(a, b);\n=> { add: add }\n');

    expect(module.getElseNull('add')).toBeInstanceOf(FabricFunction);
  });

  test('allows imports from `core:`', () => {
    const module = SystemFlan._testing_loadText('ok',
      'import { modeOf } from core:tty\n'
      + 'fn mode(c) => modeOf(c);\n=> { mode: mode }\n');
    const mode   = /** @type {FabricFunction} */ (module.getElseNull('mode'));

    expect(mode.call([new FabricString('#ffffff')]))
      .toStrictEqual(new FabricSymbol('light'));
  });

  test('names the module in its message', () => {
    expect(() => SystemFlan._testing_loadText('bad', '=> 1\n'))
      .toThrow(/^System Flan module `bad`: /);
  });
});

describe('SystemFlan.toFabric()', () => {
  test.each`
    value                       | expected
    ${true}                     | ${FabricBoolean.TRUE}
    ${12}                       | ${FabricInt.from(12)}
    ${12n}                      | ${FabricInt.from(12)}
    ${'x'}                      | ${new FabricString('x')}
    ${Symbol.for('x')}          | ${new FabricSymbol('x')}
    ${{ a: 1, b: undefined }}   | ${new FabricRecord([['a', FabricInt.from(1)]])}
  `('converts $value', ({ value, expected }) => {
    expect(SystemFlan.toFabric(value).equals(expected)).toBe(true);
  });

  test.each`
    value
    ${1.5}
    ${null}
    ${undefined}
    ${Symbol('local')}
    ${[1]}
    ${new Map()}
  `('rejects $value', ({ value }) => {
    expect(() => SystemFlan.toFabric(value)).toThrow(FlanArgError);
  });
});

describe('SystemFlan.fromFabric()', () => {
  test('converts each kind', () => {
    expect(SystemFlan.fromFabric(null)).toBeUndefined();
    expect(SystemFlan.fromFabric(FabricBoolean.FALSE)).toBe(false);
    expect(SystemFlan.fromFabric(FabricInt.from(7))).toBe(7);
    expect(SystemFlan.fromFabric(FabricInt.from(2n ** 64n))).toBe(2n ** 64n);
    expect(SystemFlan.fromFabric(new FabricString('s'))).toBe('s');
    expect(SystemFlan.fromFabric(new FabricSymbol('s'))).toBe(Symbol.for('s'));
    expect(SystemFlan.fromFabric(new FabricRecord([['a', FabricBoolean.TRUE]])))
      .toStrictEqual({ a: true });
  });

  test('leaves other values as they are', () => {
    const value = FabricInt.from(1);
    const other = { typeName: 'x' };

    expect(SystemFlan.fromFabric(value)).toBe(1);
    expect(SystemFlan.fromFabric(/** @type {*} */ (other))).toBe(other);
  });
});
