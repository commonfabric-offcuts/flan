import {
  FabricArray, FabricBoolean, FabricFloat, FabricInt, FabricRecord,
  FabricString, FabricSymbol, JsValueUtil
} from '@this/data-model';
import { FlanArgError } from '@this/error';

describe('JsValueUtil.toFabric()', () => {
  test.each`
    value                       | expected
    ${true}                     | ${FabricBoolean.TRUE}
    ${12}                       | ${FabricInt.from(12)}
    ${12n}                      | ${FabricInt.from(12)}
    ${'x'}                      | ${new FabricString('x')}
    ${Symbol.for('x')}          | ${new FabricSymbol('x')}
    ${[1, 'a']}                 | ${new FabricArray([FabricInt.from(1), new FabricString('a')])}
    ${{ a: 1, b: undefined }}   | ${new FabricRecord([['a', FabricInt.from(1)]])}
    ${{ a: [{ b: true }] }}     | ${new FabricRecord([['a', new FabricArray([new FabricRecord([['b', FabricBoolean.TRUE]])])]])}
  `('converts $value', ({ value, expected }) => {
    expect(JsValueUtil.toFabric(value).equals(expected)).toBe(true);
  });

  test('keeps a JS array\'s holes', () => {
    // eslint-disable-next-line no-sparse-arrays
    const value = JsValueUtil.toFabric([1, , 2]);

    expect(value.equals(new FabricArray(
      // eslint-disable-next-line no-sparse-arrays
      [FabricInt.from(1), , FabricInt.from(2)]))).toBe(true);
  });

  test('leaves a Fabric value as it is', () => {
    const value = new FabricFloat(1.5);

    expect(JsValueUtil.toFabric(value)).toBe(value);
  });

  test.each`
    value
    ${1.5}
    ${null}
    ${undefined}
    ${Symbol('local')}
    ${[1.5]}
    ${[undefined]}
    ${{ a: null }}
    ${new Map()}
  `('throws for $value', ({ value }) => {
    expect(() => JsValueUtil.toFabric(value)).toThrow(FlanArgError);
  });
});

describe('JsValueUtil.fromFabric()', () => {
  test('converts each kind', () => {
    expect(JsValueUtil.fromFabric(null)).toBeUndefined();
    expect(JsValueUtil.fromFabric(FabricBoolean.FALSE)).toBe(false);
    expect(JsValueUtil.fromFabric(FabricInt.from(7))).toBe(7);
    expect(JsValueUtil.fromFabric(FabricInt.from(2n ** 64n))).toBe(2n ** 64n);
    expect(JsValueUtil.fromFabric(new FabricString('s'))).toBe('s');
    expect(JsValueUtil.fromFabric(new FabricSymbol('s'))).toBe(Symbol.for('s'));
    expect(JsValueUtil.fromFabric(new FabricArray([FabricBoolean.TRUE])))
      .toStrictEqual([true]);
    expect(JsValueUtil.fromFabric(new FabricRecord([['a', FabricBoolean.TRUE]])))
      .toStrictEqual({ a: true });
  });

  test('converts within arrays and records, freezing what it makes', () => {
    const result = JsValueUtil.fromFabric(new FabricRecord([
      ['a', new FabricArray([new FabricString('x')])]
    ]));

    expect(result).toStrictEqual({ a: ['x'] });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.a)).toBe(true);
  });

  test('keeps an `array`\'s holes, without visiting each index', () => {
    const builder = new FabricArray.Builder();

    builder.addElement(FabricInt.from(1));
    builder.addHoles(2 ** 32 - 3);
    builder.addElement(FabricInt.from(2));

    const result = JsValueUtil.fromFabric(builder.build());

    expect(result.length).toBe(2 ** 32 - 1);
    expect(result[0]).toBe(1);
    expect(1 in result).toBe(false);
    expect(result[2 ** 32 - 2]).toBe(2);
  });

  test('leaves other values as they are', () => {
    const value = new FabricFloat(1.5);
    const other = { typeName: 'x' };

    expect(JsValueUtil.fromFabric(value)).toBe(value);
    expect(JsValueUtil.fromFabric(/** @type {*} */ (other))).toBe(other);
  });

  test('converts a value and back', () => {
    const value = new FabricRecord([
      ['n', FabricInt.from(3)],
      ['s', new FabricSymbol('x')],
      ['a', new FabricArray([new FabricString('y'), FabricBoolean.TRUE])]
    ]);

    expect(JsValueUtil.toFabric(JsValueUtil.fromFabric(value)).equals(value))
      .toBe(true);
  });
});
