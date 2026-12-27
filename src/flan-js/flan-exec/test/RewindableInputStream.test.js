import {
  FabricArray, FabricBlob, FabricBoolean, FabricInt, FabricRecord,
  FabricString, FabricSymbol
} from '@this/data-model';
import { StandardImports, Vat, VatMaker } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { Utf8 } from '@this/util';

/** @type {import('@this/std-core').PrintSink} Quiet sink for test vats. */
const QUIET_SINK = {
  printStr:   () => null,
  printValue: () => null
};

/**
 * Makes a vat with `stdin` holding the given UTF-8 text or raw bytes, plus
 * `vats` enabled.
 *
 * @param {string|Uint8Array|Array<number>} input The `stdin` input.
 * @returns {Vat} The vat.
 */
const vatWithStdin = (input) => {
  const bytes = (typeof input === 'string')
    ? Utf8.encode(input)
    : Uint8Array.from(input);
  let at = 0;

  return new Vat(StandardImports.of({
    stdout: QUIET_SINK,
    stderr: QUIET_SINK,
    vats:   VatMaker.STANDARD,
    stdin:  {
      read: (buffer) => {
        const count = Math.min(buffer.length, bytes.length - at);

        buffer.set(bytes.subarray(at, at + count));
        at += count;

        return count;
      }
    }
  }));
};

/**
 * Evaluates a Flan top-level program in a fresh vat over `input`.
 *
 * @param {string|Uint8Array|Array<number>} input The `stdin` input.
 * @param {string} source The Flan program.
 * @returns {*} The program's result.
 */
const run = (input, source) => {
  const vat = vatWithStdin(input);
  const ast = FlanParser.parseProgram(source, 'program');

  return vat.prepareProgram(ast).evaluateElseNull(vat.environmentFor(ast));
};

describe('RewindableInputStream and StreamMark in Flan', () => {
  test('sealing and finality: `InputStream` is sealed; `RewindableInputStream` and `StreamMark` are final', () => {
    expect(() => run('', `
      import { InputStream } from core:base
      unused class Sub extends InputStream {}
    `)).toThrow('Cannot extend class `InputStream`: it is sealed.');

    expect(() => run('', `
      import { RewindableInputStream } from core:base
      unused class Sub extends RewindableInputStream {}
    `)).toThrow('Cannot extend class `RewindableInputStream`: it is final.');

    expect(() => run('', `
      import { StreamMark } from core:base
      unused class Sub extends StreamMark {}
    `)).toThrow('Cannot extend class `StreamMark`: it is final.');

    expect(() => run('', `
      import { StreamMark } from core:base
      new StreamMark()
    `)).toThrow('Cannot make an instance of class `StreamMark` with `new`.');
  });

  test('`new RewindableInputStream(...)` checks its arguments', () => {
    expect(() => run('', `
      import { RewindableInputStream } from core:base
      new RewindableInputStream()
    `)).toThrow('Method `."op new"()` takes 1 argument; got 0.');

    expect(() => run('', `
      import { RewindableInputStream } from core:base
      new RewindableInputStream(1)
    `)).toThrow(
      'Argument 1 of `."op new"()` must be an `InputStream`; got a value of class `Int`.');

    expect(() => run('', `
      import { RewindableInputStream } from core:base
      new RewindableInputStream(stdin, maxBytes: 10)
    `)).toThrow('Method `."op new"()` does not take the keyword argument `maxBytes`.');
  });

  test('wraps partly-read `stdin`, counts `location` from wrap start, and agrees with error locations', () => {
    const out = /** @type {FabricArray} */ (run(
      [0x31, 0x0a, 0xff], `
      import { RewindableInputStream } from core:base
      import { fval1, json } from core:dataFormats
      import { messageOf } from core:errors

      const prefix = stdin.readBytes(2)
      const r      = new RewindableInputStream(stdin)
      const start  = r.location
      const m      = r.mark(maxBytes: 2)
      const err1   = try { => fval1.reader(r).read() } catch (e) { => messageOf(e) }
      m.rewind()
      const err2   = try { => json.reader(r).read() } catch (e) { => messageOf(e) }
      m.rewind()
      const raw    = r.readAll()
      const end    = r.location
      m.release()
      => [prefix, start, err1, err2, raw, end]
    `));

    expect([...(/** @type {FabricBlob} */ (out.getElseNull(0)).value)])
      .toStrictEqual([0x31, 0x0a]);
    expect(out.getElseNull(1)).toStrictEqual(new FabricRecord([
      ['byte', FabricInt.from(0)],
      ['column', FabricInt.from(1)],
      ['line', FabricInt.from(1)]
    ]));
    expect(/** @type {FabricString} */ (out.getElseNull(2)).value)
      .toBe('(stdin):1:1: Invalid UTF-8 byte sequence at byte 0.');
    expect(/** @type {FabricString} */ (out.getElseNull(3)).value)
      .toBe('(stdin):1:1: Invalid UTF-8 byte sequence at byte 0.');
    const raw = /** @type {FabricBlob} */ (out.getElseNull(4));

    expect([...raw.value]).toStrictEqual([0xff]);
    expect(out.getElseNull(5)).toStrictEqual(new FabricRecord([
      ['byte', FabricInt.from(1)],
      ['column', FabricInt.from(2)],
      ['line', FabricInt.from(1)]
    ]));
  });

  test('`FormatReader` class, calling-vat `iota`, cross-vat crossing, and absence of `format.read()`', () => {
    expect(() => run('', `
      import { FormatReader } from core:base
      unused class Sub extends FormatReader {}
    `)).toThrow('Cannot extend class `FormatReader`: it is final.');

    expect(() => run('', `
      import { FormatReader } from core:base
      new FormatReader()
    `)).toThrow('Cannot make an instance of class `FormatReader` with `new`.');

    const out = /** @type {FabricArray} */ (run('1 {"a": 2}\n3 4', `
      import { flanCode } from core:dataFormats

      const ownerCode = flanCode.parse("""
        import { FormatReader, RewindableInputStream } from core:base
        import { flanCode, fval1, json, string } from core:dataFormats

        const r        = new RewindableInputStream(stdin)
        const reader   = fval1.reader(r)
        const jReader  = json.reader(r)
        const sReader  = string.reader(r)
        const noRead   = try { fval1.read(r); => @ok } catch (e) { => e.problem.tag }
        const noFlanR  = try { flanCode.reader(r); => @ok } catch (e) { => e.problem.tag }

        const v1 = reader.read()
        const v2 = jReader.read()
        const nl = sReader.read()

        => {
          facts: [
            reader instanceof FormatReader,
            reader.iota != jReader.iota,
            noRead,
            noFlanR,
            v1,
            v2,
            nl
          ],
          :reader
        }
      """)

      const childCode = flanCode.parse("""
        import { FormatReader, Forwarder } from core:base
        => [
          reader instanceof Forwarder,
          reader instanceof FormatReader,
          reader.read(),
          reader.read(),
          reader.read() ?? @end
        ]
      """)

      const owner    = vats.make(ownerCode, grant: { :stdin }).init()
      const childRes = vats.make(childCode, grant: { reader: owner[@reader] }).init()

      => [...owner[@facts], ...childRes]
    `));

    expect(out.getElseNull(0)).toBe(FabricBoolean.TRUE);
    expect(out.getElseNull(1)).toBe(FabricBoolean.TRUE);
    expect(/** @type {FabricSymbol} */ (out.getElseNull(2)).string)
      .toBe('core.problem.ObjectLacksMethod@1');
    expect(/** @type {FabricSymbol} */ (out.getElseNull(3)).string)
      .toBe('core.problem.ObjectLacksMethod@1');
    expect(/** @type {FabricInt} */ (out.getElseNull(4)).value).toBe(1n);
    expect(out.getElseNull(6)).toStrictEqual(new FabricString(''));
    expect(out.getElseNull(7)).toBe(FabricBoolean.TRUE);
    expect(out.getElseNull(8)).toBe(FabricBoolean.FALSE);
    expect(/** @type {FabricInt} */ (out.getElseNull(9)).value).toBe(3n);
    expect(/** @type {FabricInt} */ (out.getElseNull(10)).value).toBe(4n);
    expect(/** @type {FabricSymbol} */ (out.getElseNull(11)).string)
      .toBe('end');
  });
});
