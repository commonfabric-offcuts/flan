import {
  BaseFabricValue, FabricArray, FabricBoolean, FabricClass, FabricFunction,
  FabricInt, FabricIota, FabricNull, FabricObject, FabricPickle,
  FabricRecord, FabricString, FabricSymbol, IotaFactory
} from '@this/data-model';
import { FlanArgError, FlanInternalError } from '@this/error';

const aFunction =
  new FabricFunction(new FabricIota(-1n, 'f'), 0, () => null);

describe('FabricClass', () => {
  test('`Any` is the root, a class named `Any`', () => {
    const any = FabricClass.ANY;

    expect(any).toBeInstanceOf(FabricObject);
    expect(any.typeName).toBe('object');
    expect(any.classNameString).toBe('Any');
    expect(any.superclass).toBeNull();
    expect(any['_model_get superclass']()).toBeNull();
    expect(any['_model_get name']())
      .toStrictEqual(new FabricSymbol('Any'));
    expect(any.iota.sequence).toBeLessThan(0n);
    expect(any.iota.name).toBe('Any');
  });

  test('`Class` is the class of classes', () => {
    const cls = FabricClass.CLASS;

    expect(cls.classNameString).toBe('Class');
    expect(cls.superclass).toBe(FabricClass.OBJECT);
    expect(cls['_model_get class']()).toBe(cls.metaclass);
    expect(cls.metaclass['_model_get class']()).toBe(cls);
    expect(FabricClass.ANY.metaclass['_model_get class']()).toBe(cls);
    expect(cls.className).toBe('metaclass Class');
    expect(cls.iota.sequence).toBeLessThan(0n);
    expect(cls.iota.sequence).not.toBe(FabricClass.ANY.iota.sequence);
  });

  test('each class is the one instance of its metaclass', () => {
    const { ANY, CLASS, OBJECT, VALUE } = FabricClass;
    const intClass = /** @type {FabricClass} */ (
      FabricClass.typeClassForNameElseNull('Int'));
    const fnClass  = FabricFunction.CLASS;

    for (const cls of [ANY, CLASS, OBJECT, VALUE, intClass, fnClass]) {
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

    expect(ANY.metaclass.superclass).toBe(CLASS);
    expect(VALUE.metaclass.superclass).toBe(ANY.metaclass);
    expect(intClass.metaclass.superclass).toBe(VALUE.metaclass);
    expect(fnClass.metaclass.superclass).toBe(OBJECT.metaclass);
    expect(VALUE.isInstance(intClass)).toBe(false);
    expect(intClass.metaclass.isInstance(fnClass)).toBe(false);
  });

  test('the built-in metaclasses have negative, distinct numbers', () => {
    const intClass = /** @type {FabricClass} */ (
      FabricClass.typeClassForNameElseNull('Int'));
    const iotaClass = /** @type {FabricClass} */ (
      FabricClass.typeClassForNameElseNull('Iota'));
    const classes = [
      FabricClass.ANY, FabricClass.CLASS, FabricFunction.CLASS,
      FabricClass.OBJECT, intClass, iotaClass
    ];
    const seqs = classes.flatMap(
      (cls) => [cls.iota.sequence, cls.metaclass.iota.sequence]);

    for (const seq of seqs) {
      expect(seq).toBeLessThan(0n);
    }

    expect(new Set(seqs).size).toBe(seqs.length);
  });

  test('a metaclass is not constructable', () => {
    /** @type {*} */
    let error = null;

    try {
      FabricClass.ANY.metaclass['_model_op new']();
    } catch (e) {
      error = e;
    }

    expect(error.problem).toEqual(
      { name: 'NotConstructable', facts: { className: 'metaclass Any' } });
  });

  test('`Value` and `Object` are under `Any`', () => {
    const { ANY, OBJECT, VALUE } = FabricClass;

    expect(VALUE.classNameString).toBe('Value');
    expect(VALUE.superclass).toBe(ANY);
    expect(VALUE.iota.sequence).toBeLessThan(0n);
    expect(OBJECT.classNameString).toBe('Object');
    expect(OBJECT.superclass).toBe(ANY);
    expect(OBJECT.iota.sequence).toBeLessThan(0n);
    expect(new Set([
      ANY.iota.sequence, VALUE.iota.sequence, OBJECT.iota.sequence
    ]).size).toBe(3);
  });

  test.each`
  typeName       | className
  ${'array'}     | ${'Array'}
  ${'blob'}      | ${'Blob'}
  ${'boolean'}   | ${'Boolean'}
  ${'float'}     | ${'Float'}
  ${'hash'}      | ${'Hash'}
  ${'int'}       | ${'Int'}
  ${'null'}      | ${'Null'}
  ${'pickle'}    | ${'Pickle'}
  ${'quant'}     | ${'Quant'}
  ${'record'}    | ${'Record'}
  ${'string'}    | ${'String'}
  ${'symbol'}    | ${'Symbol'}
  ${'undefined'} | ${'Undefined'}
  ${'iota'}      | ${'Iota'}
  `('the class of a `$typeName` is `$className`', ({ typeName, className }) => {
    const cls = /** @type {FabricClass} */ (
      FabricClass.typeClassForNameElseNull(className));

    expect(cls).toBeInstanceOf(FabricClass);
    expect(cls.classNameString).toBe(className);
    expect(cls.iota.sequence).toBeLessThan(0n);
    expect(cls.superclass).toBe(
      (typeName === 'iota') ? FabricClass.ANY : FabricClass.VALUE);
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

  test('`define()` makes a class whose superclass is `Object`, with its own negative `iota` and lazy metaclass', () => {
    const one = FabricClass.define('ThingOne');
    const two = FabricClass.define('ThingTwo');

    expect(one.classNameString).toBe('ThingOne');
    expect(one.superclass).toBe(FabricClass.OBJECT);
    expect(one.iota.sequence).toBeLessThan(0n);
    expect(two.iota.sequence).toBeLessThan(0n);
    expect(one.iota.sequence).not.toBe(two.iota.sequence);
    expect(one.iota.name).toBe('ThingOne');
    expect(one.metaclass.classNameString).toBe('metaclass ThingOne');
    expect(one.metaclass.iota.sequence).toBeLessThan(0n);
    expect(one.metaclass.iota.sequence).not.toBe(one.iota.sequence);
    expect(one.metaclass.superclass).toBe(FabricClass.OBJECT.metaclass);
  });

  test('using a built-in class\'s metaclass takes no new shared `iota`', () => {
    const cls    = FabricClass.define('LazyMetaCheck');
    const before = IotaFactory.makeShared('beforeMeta');
    const meta   = cls.metaclass;
    const after  = IotaFactory.makeShared('afterMeta');

    expect(meta.classNameString).toBe('metaclass LazyMetaCheck');
    expect(meta.iota.sequence).toBeLessThan(0n);
    expect(meta.iota.sequence).not.toBe(cls.iota.sequence);
    expect(after.sequence).toBe(before.sequence - 1n);
  });

  test.each([1, null, undefined])('`define(%p)` is an argument error', (className) => {
    expect(() => FabricClass.define(/** @type {*} */ (className)))
      .toThrow(FlanArgError);
  });

  test('`isInstance()` follows the superclass chain', () => {
    const { ANY, CLASS } = FabricClass;
    const fnClass         = FabricFunction.CLASS;

    expect(fnClass.isInstance(aFunction)).toBe(true);
    expect(ANY.isInstance(aFunction)).toBe(true);
    expect(CLASS.isInstance(aFunction)).toBe(false);
    expect(CLASS.isInstance(fnClass)).toBe(true);
    expect(ANY.isInstance(CLASS)).toBe(true);
    expect(fnClass.isInstance(CLASS)).toBe(false);
  });

  test('`isInstance()` covers values which are not objects', () => {
    const { ANY, OBJECT, VALUE } = FabricClass;
    const intClass  = FabricClass.typeClassForNameElseNull('Int');
    const iotaClass = FabricClass.typeClassForNameElseNull('Iota');
    const one       = new FabricInt(1n);
    const iota      = new FabricIota(5n);

    expect(intClass?.isInstance(one)).toBe(true);
    expect(VALUE.isInstance(one)).toBe(true);
    expect(ANY.isInstance(one)).toBe(true);
    expect(OBJECT.isInstance(one)).toBe(false);
    expect(FabricFunction.CLASS.isInstance(new FabricSymbol('Function')))
      .toBe(false);
    expect(iotaClass?.isInstance(iota)).toBe(true);
    expect(ANY.isInstance(iota)).toBe(true);
    expect(OBJECT.isInstance(iota)).toBe(false);
    expect(VALUE.isInstance(iota)).toBe(false);
    expect(OBJECT.isInstance(aFunction)).toBe(true);
    expect(VALUE.isInstance(aFunction)).toBe(false);
  });

  test('`op instanceof from` gives a `boolean`', () => {
    expect(FabricClass.ANY['_model_op instanceof from'](aFunction))
      .toBe(FabricBoolean.TRUE);
    expect(FabricClass.OBJECT['_model_op instanceof from'](new FabricInt(1n)))
      .toBe(FabricBoolean.FALSE);
  });

  test('`accepts` agrees with `op instanceof from`', () => {
    const { ANY, CLASS, OBJECT, VALUE } = FabricClass;
    const one = new FabricInt(1n);

    for (const cls of [ANY, CLASS, OBJECT, VALUE]) {
      for (const item of [one, aFunction, ANY, CLASS.metaclass]) {
        expect(cls._model_accepts(item))
          .toBe(cls['_model_op instanceof from'](item));
      }
    }
  });

  test('`assertAccepts` gives `void` for an item it accepts', () => {
    expect(FabricClass.ANY._model_assertAccepts(aFunction)).toBeNull();
    expect(FabricClass.VALUE._model_assertAccepts(new FabricInt(1n)))
      .toBeNull();
  });

  test('`assertAccepts` throws `NotAccepted` for an item it does not', () => {
    /** @type {*} */
    let error = null;

    try {
      FabricClass.VALUE._model_assertAccepts(aFunction);
    } catch (e) {
      error = e;
    }

    expect(error.problem).toEqual({
      name:  'NotAccepted',
      facts: { guardName: 'Value', className: 'Function' }
    });

    error = null;

    try {
      FabricClass.OBJECT._model_assertAccepts(new FabricInt(1n));
    } catch (e) {
      error = e;
    }

    expect(error.problem).toEqual({
      name:  'NotAccepted',
      facts: { guardName: 'Object', className: 'Int' }
    });
  });

  test('a class is equal only to itself, and ordered by its class first', () => {
    const { ANY, CLASS } = FabricClass;

    expect(ANY.equals(ANY)).toBe(true);
    expect(ANY.equals(CLASS)).toBe(false);

    // `metaclass Any` is before `metaclass Class`, by class name.
    expect(ANY.compare(CLASS)).toBe(-1);
    expect(CLASS.compare(ANY)).toBe(1);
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
      { name: 'NotConstructable', facts: { className: 'Int' } });
    expect(BaseFabricValue.isVariadic(int['_model_op new'])).toBe(true);
    expect(BaseFabricValue.keywordArgsOf(int['_model_op new'])).toBeNull();
  });

  test('`op new` calls a registered constructor, keywords apart', () => {
    const cls   = FabricClass.define('TestNewable');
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
    const cls = FabricClass.define('TestNewableTwice');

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
