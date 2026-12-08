import {
  BaseFabricValue, FabricArray, FabricBoolean, FabricClass, FabricFunction,
  FabricInt, FabricIota, FabricNull, FabricObject, FabricPickle,
  FabricRecord, FabricString, FabricSymbol
} from '@this/data-model';
import { FlanArgError, FlanInternalError } from '@this/error';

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

  test('`Class` is the class of classes, numbered -7', () => {
    const cls = FabricClass.CLASS;

    expect(cls.classNameString).toBe('Class');
    expect(cls.superclass).toBe(FabricClass.OBJECT);
    expect(cls['_model_get class']()).toBe(cls.metaclass);
    expect(cls.metaclass['_model_get class']()).toBe(cls);
    expect(FabricClass.BASE.metaclass['_model_get class']()).toBe(cls);
    expect(cls.className).toBe('metaclass Class');
    expect(cls.iota.sequence).toBe(-7n);
  });

  test('each class is the one instance of its metaclass', () => {
    const { BASE, CLASS, OBJECT, VALUE } = FabricClass;
    const intClass = /** @type {FabricClass} */ (
      FabricClass.typeClassForNameElseNull('Int'));
    const fnClass  = FabricFunction.CLASS;

    for (const cls of [BASE, CLASS, OBJECT, VALUE, intClass, fnClass]) {
      const meta = cls.metaclass;

      expect(cls.metaclass).toBe(meta);
      expect(FabricClass.classOf(cls)).toBe(meta);
      expect(meta.isMetaclass).toBe(true);
      expect(cls.isMetaclass).toBe(false);
      expect(meta.classNameString).toBe(`metaclass ${cls.classNameString}`);
      expect(meta.iota.name).toBe(`metaclass ${cls.classNameString}`);
      expect(FabricClass.classOf(meta)).toBe(CLASS);
      expect(meta.isInstance(cls)).toBe(true);
      expect(CLASS.isInstance(cls)).toBe(true);
      expect(CLASS.isInstance(meta)).toBe(true);
      expect(() => meta.metaclass).toThrow(FlanInternalError);
    }

    expect(BASE.metaclass.superclass).toBe(CLASS);
    expect(VALUE.metaclass.superclass).toBe(BASE.metaclass);
    expect(intClass.metaclass.superclass).toBe(VALUE.metaclass);
    expect(fnClass.metaclass.superclass).toBe(OBJECT.metaclass);
    expect(VALUE.isInstance(intClass)).toBe(false);
    expect(intClass.metaclass.isInstance(fnClass)).toBe(false);
  });

  test('the built-in metaclasses have fixed numbers, from -41', () => {
    const intClass = /** @type {FabricClass} */ (
      FabricClass.typeClassForNameElseNull('Int'));
    const iotaClass = /** @type {FabricClass} */ (
      FabricClass.typeClassForNameElseNull('Iota'));

    expect(FabricClass.BASE.metaclass.iota.sequence).toBe(-41n);
    expect(FabricClass.CLASS.metaclass.iota.sequence).toBe(-42n);
    expect(FabricFunction.CLASS.metaclass.iota.sequence).toBe(-43n);
    expect(FabricClass.OBJECT.metaclass.iota.sequence).toBe(-52n);
    expect(intClass.metaclass.iota.sequence).toBe(-58n);
    expect(iotaClass.metaclass.iota.sequence).toBe(-66n);
  });

  test('a metaclass is not constructable', () => {
    /** @type {*} */
    let error = null;

    try {
      FabricClass.BASE.metaclass['_model_op new']();
    } catch (e) {
      error = e;
    }

    expect(error.problem).toEqual(
      { name: 'NotConstructable', facts: { class: 'metaclass Base' } });
  });

  test('`Value` and `Object` are under `Base`, numbered -25 and -26', () => {
    const { BASE, OBJECT, VALUE } = FabricClass;

    expect(VALUE.classNameString).toBe('Value');
    expect(VALUE.superclass).toBe(BASE);
    expect(VALUE.iota.sequence).toBe(-25n);
    expect(OBJECT.classNameString).toBe('Object');
    expect(OBJECT.superclass).toBe(BASE);
    expect(OBJECT.iota.sequence).toBe(-26n);
  });

  test.each`
  typeName       | className      | sequence
  ${'array'}     | ${'Array'}     | ${-27n}
  ${'blob'}      | ${'Blob'}      | ${-28n}
  ${'boolean'}   | ${'Boolean'}   | ${-29n}
  ${'float'}     | ${'Float'}     | ${-30n}
  ${'hash'}      | ${'Hash'}      | ${-31n}
  ${'int'}       | ${'Int'}       | ${-32n}
  ${'null'}      | ${'Null'}      | ${-33n}
  ${'pickle'}    | ${'Pickle'}    | ${-34n}
  ${'quant'}     | ${'Quant'}     | ${-35n}
  ${'record'}    | ${'Record'}    | ${-36n}
  ${'string'}    | ${'String'}    | ${-37n}
  ${'symbol'}    | ${'Symbol'}    | ${-38n}
  ${'undefined'} | ${'Undefined'} | ${-39n}
  ${'iota'}      | ${'Iota'}      | ${-40n}
  `('the class of a `$typeName` is `$className`, numbered $sequence', ({ typeName, className, sequence }) => {
    const cls = /** @type {FabricClass} */ (
      FabricClass.typeClassForNameElseNull(className));

    expect(cls).toBeInstanceOf(FabricClass);
    expect(cls.classNameString).toBe(className);
    expect(cls.iota.sequence).toBe(sequence);
    expect(cls.superclass).toBe(
      (typeName === 'iota') ? FabricClass.OBJECT : FabricClass.VALUE);
    expect(BaseFabricValue.typeClassOf(typeName)).toBe(cls);
  });

  test('every value has a class, `get class`', () => {
    const intClass = FabricClass.typeClassForNameElseNull('Int');
    const iota     = new FabricIota(5n);

    expect(new FabricInt(1n)['_model_get class']()).toBe(intClass);
    expect(FabricClass.classOf(new FabricInt(1n))).toBe(intClass);
    expect(new FabricString('a')['_model_get class']())
      .toBe(FabricClass.typeClassForNameElseNull('String'));
    expect(new FabricArray([])['_model_get class']())
      .toBe(FabricClass.typeClassForNameElseNull('Array'));
    expect(new FabricRecord([])['_model_get class']())
      .toBe(FabricClass.typeClassForNameElseNull('Record'));
    expect(FabricNull.INSTANCE['_model_get class']())
      .toBe(FabricClass.typeClassForNameElseNull('Null'));
    expect(iota['_model_get class']())
      .toBe(FabricClass.typeClassForNameElseNull('Iota'));
    expect(aFunction['_model_get class']()).toBe(FabricFunction.CLASS);
  });

  test('every pickle is of the class `Pickle`, whatever its tag', () => {
    const pickleClass = FabricClass.typeClassForNameElseNull('Pickle');
    const one = new FabricPickle(new FabricSymbol('a'), new FabricInt(1n));
    const two = new FabricPickle(new FabricSymbol('b'), new FabricRecord([]));

    expect(one['_model_get class']()).toBe(pickleClass);
    expect(two['_model_get class']()).toBe(pickleClass);
  });

  test('`typeClassForNameElseNull()` is `null` for no such class', () => {
    expect(FabricClass.typeClassForNameElseNull('Function')).toBeNull();
    expect(FabricClass.typeClassForNameElseNull('Nope')).toBeNull();
  });

  test('`define()` makes a class whose superclass is `Object`', () => {
    const cls = FabricClass.define('Thing', -99n);

    expect(cls.classNameString).toBe('Thing');
    expect(cls.superclass).toBe(FabricClass.OBJECT);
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
      .toThrow(FlanArgError);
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

  test('`isInstance()` covers values which are not objects', () => {
    const { BASE, OBJECT, VALUE } = FabricClass;
    const intClass  = FabricClass.typeClassForNameElseNull('Int');
    const iotaClass = FabricClass.typeClassForNameElseNull('Iota');
    const one       = new FabricInt(1n);
    const iota      = new FabricIota(5n);

    expect(intClass?.isInstance(one)).toBe(true);
    expect(VALUE.isInstance(one)).toBe(true);
    expect(BASE.isInstance(one)).toBe(true);
    expect(OBJECT.isInstance(one)).toBe(false);
    expect(FabricFunction.CLASS.isInstance(new FabricSymbol('Function')))
      .toBe(false);
    expect(iotaClass?.isInstance(iota)).toBe(true);
    expect(OBJECT.isInstance(iota)).toBe(true);
    expect(VALUE.isInstance(iota)).toBe(false);
    expect(OBJECT.isInstance(aFunction)).toBe(true);
    expect(VALUE.isInstance(aFunction)).toBe(false);
  });

  test('`op instanceof from` gives a `boolean`', () => {
    expect(FabricClass.BASE['_model_op instanceof from'](aFunction))
      .toBe(FabricBoolean.TRUE);
    expect(FabricClass.OBJECT['_model_op instanceof from'](new FabricInt(1n)))
      .toBe(FabricBoolean.FALSE);
  });

  test('has no method `isInstance` (`op instanceof from` replaces it)', () => {
    expect(/** @type {*} */ (FabricClass.BASE)._model_isInstance)
      .toBeUndefined();
  });

  test('an `iota`\'s `iota` is itself', () => {
    const iota = new FabricIota(5n);

    expect(iota['_model_get iota']()).toBe(iota);
  });

  test('a class is equal only to itself, and ordered by its `iota`', () => {
    const { BASE, CLASS } = FabricClass;

    expect(BASE.equals(BASE)).toBe(true);
    expect(BASE.equals(CLASS)).toBe(false);
    expect(BASE.compare(CLASS)).toBe(1);
    expect(CLASS.compare(BASE)).toBe(-1);
  });

  test('`op new` of a class with no constructor is not constructable', () => {
    const int   = /** @type {FabricClass} */ (
      FabricClass.typeClassForNameElseNull('Int'));
    /** @type {*} */
    let error = null;

    try {
      int['_model_op new']();
    } catch (e) {
      error = e;
    }

    expect(error.problem).toEqual(
      { name: 'NotConstructable', facts: { class: 'Int' } });
    expect(BaseFabricValue.isVariadic(int['_model_op new'])).toBe(true);
    expect(BaseFabricValue.keywordArgsOf(int['_model_op new'])).toBeNull();
  });

  test('`op new` calls a registered constructor, keywords apart', () => {
    const cls   = FabricClass.define('TestNewable', -999n);
    const calls = [];

    FabricClass.registerConstructor(cls, (args, keywords) => {
      calls.push([args, keywords]);
      return FabricNull.INSTANCE;
    });

    const one = new FabricInt(1n);
    const kws = new Map([['k', one]]);

    expect(cls['_model_op new'](one)).toBe(FabricNull.INSTANCE);
    expect(cls['_model_op new'](one, kws)).toBe(FabricNull.INSTANCE);
    expect(calls[0][0]).toEqual([one]);
    expect(calls[0][1].size).toBe(0);
    expect(calls[1][0]).toEqual([one]);
    expect(calls[1][1]).toBe(kws);
  });

  test('`registerConstructor()` checks its arguments, once per class', () => {
    const cls = FabricClass.define('TestNewableTwice', -998n);

    expect(() => FabricClass.registerConstructor(
      /** @type {*} */ (1), () => FabricNull.INSTANCE))
      .toThrow(FlanArgError);
    expect(() => FabricClass.registerConstructor(cls, /** @type {*} */ (1)))
      .toThrow(FlanArgError);

    const construct = () => FabricNull.INSTANCE;

    FabricClass.registerConstructor(cls, construct);
    expect(() => FabricClass.registerConstructor(cls, construct))
      .toThrow(FlanArgError);
  });
});
