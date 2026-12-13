import {
  FabricArray, FabricBoolean, FabricFunction, FabricInt, FabricRecord,
  FabricString, FabricSymbol, IotaFactory
} from '@this/data-model';
import {
  FlanArgError, FlanInternalError, FlanRuntimeError
} from '@this/error';
import { SystemFlan } from '@this/flan-system';
import { FabricOutputStream } from '@this/std-core';

describe('SystemFlan.NAMES', () => {
  test('lists the embedded modules, in order', () => {
    expect(SystemFlan.NAMES).toContain('ttyPolicy');
    expect([...SystemFlan.NAMES].sort()).toStrictEqual([...SystemFlan.NAMES]);
  });
});

describe('SystemFlan.coreSource()', () => {
  test('gives a `core:` source\'s record, written in Flan, the same each time', () => {
    const module = SystemFlan.coreSource('options');

    expect(module).toBeInstanceOf(FabricRecord);
    expect(module.getElseNull('parse')).toBeInstanceOf(FabricFunction);
    expect(SystemFlan.coreSource('options')).toBe(module);
  });

  test('gives a built-in `core:` source\'s record', () => {
    expect(SystemFlan.coreSource('base').getElseNull('Int'))
      .not.toBeNull();
  });

  test('rejects a name which is not a `core:` source', () => {
    expect(() => SystemFlan.coreSource('nope')).toThrow(FlanArgError);
    expect(() => SystemFlan.coreSource('ttyPolicy')).toThrow(FlanArgError);
    expect(() => SystemFlan.coreSource('')).toThrow(FlanArgError);
  });
});

describe('the module `fviOptions`', () => {
  test('describes options `core:options` parses', () => {
    const describe = /** @type {FabricFunction} */ (
      SystemFlan.module('fviOptions').getElseNull('description'));
    const description = /** @type {FabricRecord} */ (describe.call([]));
    const parse = /** @type {FabricFunction} */ (
      SystemFlan.coreSource('options').getElseNull('parse'));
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
      'fn twice(x) => x * 2;\n=> { :twice }\n');

    expect(module.getElseNull('twice')).toBeInstanceOf(FabricFunction);
  });

  test.each`
    what                              | text
    ${'text which does not parse'}    | ${'fn (\n'}
    ${'a name from outside'}          | ${'fn f() => stdout;\n=> { :f }\n'}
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
      + 'fn add(a, b) => intrinsics."infix +"(a, b);\n=> { :add }\n');

    expect(module.getElseNull('add')).toBeInstanceOf(FabricFunction);
  });

  test('allows imports from `core:`', () => {
    const module = SystemFlan._testing_loadText('ok',
      'import { modeOf } from core:tty\n'
      + 'fn mode(c) => modeOf(c);\n=> { :mode }\n');
    const mode   = /** @type {FabricFunction} */ (module.getElseNull('mode'));

    expect(mode.call([new FabricString('#ffffff')]))
      .toStrictEqual(new FabricSymbol('light'));
  });

  test('names the module in its message', () => {
    expect(() => SystemFlan._testing_loadText('bad', '=> 1\n'))
      .toThrow(/^System Flan module `bad`: /);
  });
});

describe('SystemFlan.PROGRAM_NAMES', () => {
  test('lists the embedded programs, in order', () => {
    expect([...SystemFlan.PROGRAM_NAMES].sort())
      .toStrictEqual([...SystemFlan.PROGRAM_NAMES]);
  });
});

describe('SystemFlan.program(), .makeProgram(), and .runProgram()', () => {
  test('reject a name which is not a program', () => {
    for (const name of ['noSuch', 'toString', 'ttyPolicy']) {
      expect(() => SystemFlan.program(name)).toThrow(FlanArgError);
      expect(() => SystemFlan.makeProgram(name)).toThrow(FlanArgError);
      expect(() => SystemFlan.runProgram(name, {})).toThrow(FlanArgError);
    }
  });

  test('give each embedded program', () => {
    for (const name of SystemFlan.PROGRAM_NAMES) {
      expect(SystemFlan.program(name)).toBe(SystemFlan.program(name));
      expect(SystemFlan.makeProgram(name).initialized).toBe(false);
    }
  });
});

describe('SystemFlan._testing_runProgramText()', () => {
  /**
   * A small system program: its face's `run()` gives a record of what it
   * was granted, and writes a line to the stream it was granted, if any.
   */
  const text = [
    'fn main(grant) {',
    '  const options = grant[@options]',
    '  class Face {',
    '    public run() {',
    '      if (grant[@out]?) { grant[@out].printStr("ran") }',
    '      => { greeting: options[@greeting], next: options[@count] + 1 }',
    '    }',
    '  }',
    '  => new Face()',
    '}',
    ''
  ].join('\n');

  test('runs a program with its grant, its `options` included', () => {
    expect(SystemFlan._testing_runProgramText('ok', text,
      { options: { greeting: 'hi', count: 2 } }))
      .toStrictEqual({ greeting: 'hi', next: 3 });
  });

  test('grants it a capability as a vat is granted one', () => {
    /** @type {Array<string>} */
    const printed = [];
    const out     = new FabricOutputStream(new IotaFactory().makeIota(),
      Object.freeze({
        printStr:   (/** @type {*} */ s) => { printed.push(`${s}`); },
        printValue: () => null
      }));

    SystemFlan._testing_runProgramText('ok', text,
      { options: { greeting: 'hi', count: 0 }, out });
    expect(printed).toStrictEqual(['ran']);
  });

  test('gives an error of the program\'s run as it is', () => {
    expect(() => SystemFlan._testing_runProgramText('ok', text,
      { options: { greeting: 'hi', count: 'two' } }))
      .toThrow(FlanRuntimeError);
  });

  test('rejects a program which does not declare `main`', () => {
    expect(() => SystemFlan._testing_runProgramText('bad', '=> 1\n', {}))
      .toThrow('System Flan program `bad`: It declares no `main`');
  });

  test('rejects a program which names what it is not granted', () => {
    expect(() => SystemFlan._testing_runProgramText('bad',
      'fn main(grant) => stdout\n', {}))
      .toThrow('System Flan program `bad`: Unbound variable: `stdout`.');
  });

  test('rejects a program which does not parse', () => {
    expect(() => SystemFlan._testing_runProgramText('bad', 'fn main(\n', {}))
      .toThrow(FlanInternalError);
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
