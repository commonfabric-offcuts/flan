import { Fval1Parser } from '@this/codec-fval1';
import {
  FabricFloat, FabricInstance, FabricInt, FabricQuant, FabricString,
  FabricSymbol
} from '@this/data-model';
import { FabrivalArgumentError } from '@this/error';

const sym   = (s) => new FabricSymbol(s);
const int   = (n) => new FabricInt(BigInt(n));
const float = (n) => new FabricFloat(n);
const quant = (unit, value) => new FabricQuant(sym(unit), value);
const parse = (text) => Fval1Parser.parseOne(text);

describe('FabricQuant', () => {
  test('holds its unit and its value, and is frozen', () => {
    const unit  = sym('durationNsec');
    const value = int(123);
    const q     = new FabricQuant(unit, value);

    expect(q.typeName).toBe('quant');
    expect(q.unit).toBe(unit);
    expect(q.value).toBe(value);
    expect(q['_model_get unit']()).toBe(unit);
    expect(q['_model_get value']()).toBe(value);
    expect(q['_model_get type']().string).toBe('quant');
    expect(Object.isFrozen(q)).toBe(true);
  });

  test.each`
    unit    | value
    ${'x'}  | ${float(1.5)}
    ${'x'}  | ${float(NaN)}
    ${'x'}  | ${float(-0)}
    ${'x'}  | ${float(-Infinity)}
    ${''}   | ${int(-1)}
    ${'a b'} | ${int(2n ** 100n)}
  `('takes the unit `$unit` with any `int` or `float`: $value.value', ({ unit, value }) => {
    expect(quant(unit, value).value).toBe(value);
  });

  test.each`
    value
    ${1n}
    ${1}
    ${null}
    ${new FabricString('1')}
    ${parse('[1]')}
    ${parse('#quant[y: 1]')}
  `('throws an argument error for a value that is not an `int` or a `float`: $value', ({ value }) => {
    expect(() => new FabricQuant(sym('x'), value))
      .toThrow(FabrivalArgumentError);
    expect(() => new FabricQuant(sym('x'), value))
      .toThrow('`value` must be of type `FabricInt` or `FabricFloat`.');
  });

  test.each`
    unit
    ${'x'}
    ${null}
    ${new FabricString('x')}
  `('throws an argument error for a unit that is not a symbol: $unit', ({ unit }) => {
    expect(() => new FabricQuant(unit, int(1))).toThrow(FabrivalArgumentError);
    expect(() => new FabricQuant(unit, int(1)))
      .toThrow('`unit` must be of type `FabricSymbol`.');
  });

  test.each`
    a                           | b                           | equal
    ${'#quant[x: 7]'}           | ${'#quant[x: 7]'}           | ${true}
    ${'#quant[x: 7]'}           | ${'#quant [ x : 0x7 ]'}     | ${true}
    ${'#quant[x: 7.]'}          | ${'#quant[x: 7.0]'}         | ${true}
    ${'#quant[x: nan]'}         | ${'#quant[x: nan]'}         | ${true}
    ${'#quant[x: 7]'}           | ${'#quant[x: 7.]'}          | ${false}
    ${'#quant[x: 0.]'}          | ${'#quant[x: -0.]'}         | ${false}
    ${'#quant[x: 7]'}           | ${'#quant[y: 7]'}           | ${false}
    ${'#quant[x: 7]'}           | ${'#quant[x: 8]'}           | ${false}
    ${'#quant[epochDay: 7]'}    | ${'#EpochDay@1(7)'}         | ${false}
    ${'#quant[x: 7]'}           | ${'7'}                      | ${false}
    ${'#quant[x: 7]'}           | ${'#base64[x: AA]'}         | ${false}
  `('`$a` equals `$b`: $equal', ({ a, b, equal }) => {
    expect(parse(a).equals(parse(b))).toBe(equal);
    expect(parse(b).equals(parse(a))).toBe(equal);
  });

  test('is not a container', () => {
    expect(FabricQuant.IS_CONTAINER).toBe(false);
    expect(new FabricInstance(sym('T@1'), quant('x', int(1)))
      .equals(new FabricInstance(sym('T@1'), quant('x', int(1))))).toBe(true);
  });
});
