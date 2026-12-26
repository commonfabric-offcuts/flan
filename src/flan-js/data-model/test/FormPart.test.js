import {
  FabricBlob, FabricInt, FabricString, FabricSymbol, FormPart
} from '@this/data-model';
import { FlanRuntimeError } from '@this/error';

const BLOB   = new FabricBlob(new Uint8Array(1));
const INT    = FabricInt.from(1);
const STRING = new FabricString('a');
const SYMBOL = new FabricSymbol('a');

describe('check()', () => {
  test.each`
    part              | value
    ${'hash payload'} | ${BLOB}
    ${'hash tag'}     | ${SYMBOL}
    ${'message name'} | ${SYMBOL}
    ${'pickle tag'}   | ${SYMBOL}
    ${'quant unit'}   | ${SYMBOL}
    ${'quant value'}  | ${INT}
  `('takes a value of the type of a $part', ({ part, value }) => {
    expect(() => FormPart.check(part, value)).not.toThrow();
  });

  test.each`
    part              | message
    ${'hash payload'} | ${'Hash payload must be a `Blob`; got a value of class `String`.'}
    ${'hash tag'}     | ${'Hash tag must be a `Symbol`; got a value of class `String`.'}
    ${'message name'} | ${'Message name must be a `Symbol`; got a value of class `String`.'}
    ${'pickle tag'}   | ${'Pickle tag must be a `Symbol`; got a value of class `String`.'}
    ${'quant unit'}   | ${'Quant unit must be a `Symbol`; got a value of class `String`.'}
    ${'quant value'}  | ${'Quant value must be an `Int` or a `Float`; got a value of class `String`.'}
  `('throws for a `string` as a $part', ({ part, message }) => {
    expect(() => FormPart.check(part, STRING)).toThrow(message);
    expect(() => FormPart.check(part, STRING)).toThrow(FlanRuntimeError);
  });
});
