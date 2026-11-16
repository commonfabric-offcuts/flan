import { Fval1Stringifier, Fval1Writer } from '@this/codec-fval1';
import {
  FabricArray, FabricBlob, FabricHash, FabricInstance, FabricInt,
  FabricQuant, FabricRecord, FabricSymbol
} from '@this/data-model';
import { FabrivalRuntimeError } from '@this/error';
import { TextSink } from '@this/output';

describe('`Fval1Writer`', () => {
  const one      = new FabricInt(1n);
  const instance = new FabricInstance(new FabricSymbol('Odd Tag'), one);

  test('writes as FVAL1 does, given only a sink', () => {
    const value = new FabricRecord([['a', new FabricArray([one])]]);
    const out   = new TextSink();

    new Fval1Writer(out).writeIndented(value);
    expect(out.text).toBe(Fval1Stringifier.stringify(value));
    expect(() => new Fval1Writer(new TextSink()).writeCompact(instance))
      .toThrow(FabrivalRuntimeError);
  });

  test('writes tags with the function it is given, and to the depth it is given', () => {
    const tagText = (tag, kind) => `<${tag}:${kind}>`;
    const out     = new TextSink();
    const sym     = (s) => new FabricSymbol(s);

    new Fval1Writer(out, 2, tagText).writeCompact(new FabricArray([
      instance,
      new FabricHash(sym('a b'), new FabricBlob(new Uint8Array([1]))),
      new FabricQuant(sym('c d'), one)
    ]));
    expect(out.text).toBe('[#<Odd Tag:instance>(1),#base64[<a b:hash>:AQ],#quant[<c d:quantUnit>:1]]');
    expect(() => new Fval1Writer(new TextSink(), 1, tagText)
      .writeCompact(new FabricArray([instance])))
      .toThrow(FabrivalRuntimeError);
  });
});
