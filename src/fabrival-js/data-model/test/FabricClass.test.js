import {
  FabricBoolean, FabricClass, FabricFunction, FabricInt, FabricIota,
  FabricObject, FabricSymbol
} from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

const aFunction =
  new FabricFunction(new FabricIota(-1n, 'f'), 0, () => null);

describe('FabricClass', () => {
  test('`Base` is the root, a class named `Base`, numbered -6', () => {
    const base = FabricClass.BASE;

    expect(base).toBeInstanceOf(FabricObject);
    expect(base.typeName).toBe('object');
    expect(base.classNameString).toBe('Base');
    expect(base.superclass).toBeNull();
    expect(base['_model_get superclass']()).toBeNull();
    expect(base['_model_get name']())
      .toStrictEqual(new FabricSymbol('Base'));
    expect(base.iota.sequence).toBe(-6n);
    expect(base.iota.name).toBe('Base');
  });

  test('`Class` is the class of classes, its own class, numbered -7', () => {
    const cls = FabricClass.CLASS;

    expect(cls.classNameString).toBe('Class');
    expect(cls.superclass).toBe(FabricClass.BASE);
    expect(cls['_model_get class']()).toBe(cls);
    expect(FabricClass.BASE['_model_get class']()).toBe(cls);
    expect(FabricFunction.CLASS['_model_get class']()).toBe(cls);
    expect(cls.className).toBe('Class');
    expect(cls.iota.sequence).toBe(-7n);
  });

  test('`define()` makes a class whose superclass is `Base`', () => {
    const cls = FabricClass.define('Thing', -99n);

    expect(cls.classNameString).toBe('Thing');
    expect(cls.superclass).toBe(FabricClass.BASE);
    expect(cls.iota.sequence).toBe(-99n);
    expect(cls.iota.name).toBe('Thing');
  });

  test.each`
  className    | sequence
  ${1}         | ${-1n}
  ${'Thing'}   | ${1n}
  ${'Thing'}   | ${0n}
  ${'Thing'}   | ${-1}
  `('`define($className, $sequence)` is an argument error', ({ className, sequence }) => {
    expect(() => FabricClass.define(className, sequence))
      .toThrow(FabrivalArgumentError);
  });

  test('`isInstance()` follows the superclass chain', () => {
    const { BASE, CLASS } = FabricClass;
    const fnClass         = FabricFunction.CLASS;

    expect(fnClass.isInstance(aFunction)).toBe(true);
    expect(BASE.isInstance(aFunction)).toBe(true);
    expect(CLASS.isInstance(aFunction)).toBe(false);
    expect(CLASS.isInstance(fnClass)).toBe(true);
    expect(BASE.isInstance(CLASS)).toBe(true);
    expect(fnClass.isInstance(CLASS)).toBe(false);
  });

  test('`isInstance()` is false for a value which is not an object', () => {
    expect(FabricClass.BASE.isInstance(new FabricInt(1n))).toBe(false);
    expect(FabricFunction.CLASS.isInstance(new FabricSymbol('Function')))
      .toBe(false);
  });

  test('`_model_isInstance()` gives a `boolean`', () => {
    expect(FabricClass.BASE._model_isInstance(aFunction))
      .toBe(FabricBoolean.TRUE);
    expect(FabricClass.BASE._model_isInstance(new FabricInt(1n)))
      .toBe(FabricBoolean.FALSE);
  });

  test('a class is equal only to itself, and ordered by its `iota`', () => {
    const { BASE, CLASS } = FabricClass;

    expect(BASE.equals(BASE)).toBe(true);
    expect(BASE.equals(CLASS)).toBe(false);
    expect(BASE.compare(CLASS)).toBe(1);
    expect(CLASS.compare(BASE)).toBe(-1);
  });
});
