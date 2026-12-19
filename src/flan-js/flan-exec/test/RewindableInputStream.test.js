import {
  FabricArray, FabricBlob, FabricBoolean, FabricInt, FabricString,
  FabricSymbol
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
    `)).toThrow('Method `."op new"()` takes no keyword argument `maxBytes`.');
  });

  test('wraps partly-read `stdin`, falls back across formats, and preserves error locations', () => {
    const out = /** @type {FabricArray} */ (run(
      [0x31, 0x0a, 0xff], `
      import { RewindableInputStream } from core:base
      import { fval1, json } from core:dataFormats
      import { messageOf } from core:errors

      const one  = fval1.read(stdin)
      const r    = new RewindableInputStream(stdin)
      const m    = r.mark(maxBytes: 2)
      const err1 = try { => fval1.read(r) } catch (e) { => messageOf(e) }
      m.rewind()
      const err2 = try { => json.read(r) } catch (e) { => messageOf(e) }
      m.rewind()
      const raw  = r.readAll()
      m.release()
      => [one, err1, err2, raw]
    `));

    expect(/** @type {FabricInt} */ (out.getElseNull(0)).value).toBe(1n);
    expect(/** @type {FabricString} */ (out.getElseNull(1)).value)
      .toBe('stdin:2:1: Invalid UTF-8 byte sequence at byte 2.');
    expect(/** @type {FabricString} */ (out.getElseNull(2)).value)
      .toBe('stdin:2:1: Invalid UTF-8 byte sequence at byte 2.');
    const raw = /** @type {FabricBlob} */ (out.getElseNull(3));

    expect([...raw.value]).toStrictEqual([0x0a, 0xff]);
  });

  test('`RewindableInputStream` is remade across vats sharing state; `StreamMark` crosses as a `Forwarder`', () => {
    const out = /** @type {FabricArray} */ (run('abcdef', `
      import { Forwarder, RewindableInputStream, StreamMark } from core:base
      import { flanCode } from core:dataFormats

      const r = new RewindableInputStream(stdin)
      const parentMark = r.mark(maxBytes: 4)

      const childCode = flanCode.parse("""
        import { Forwarder, InputStream, RewindableInputStream } from core:base
        const childMark = r.mark()
        const b1 = r.readByte()
        const b2 = r.readByte()
        const mClass = parentMark.class.name
        const mFwd = parentMark instanceof Forwarder
        const liveBefore = parentMark.isLive
        parentMark.rewind()
        const childLiveAfterParentRewind = childMark.isLive
        const bAgain = r.readByte()
        => [
          r instanceof RewindableInputStream,
          r instanceof InputStream,
          r == r2,
          mClass,
          mFwd,
          liveBefore,
          childLiveAfterParentRewind,
          b1,
          b2,
          bAgain,
          childMark
        ]
      """, form: @program)

      const v = vats.make(childCode)
      const res = v.init({ :r, r2: r, :parentMark })
      const childMark = res[10]
      const childMarkIsForwarder = childMark instanceof Forwarder
      const parentRead = r.readByte()
      parentMark.rewind()
      const parentAfterRewind = r.readBytes(4)
      parentMark.release()
      const rest = r.readAll()
      => [
        res[0], res[1], res[2], res[3], res[4], res[5], res[6],
        res[7], res[8], res[9],
        childMarkIsForwarder,
        parentMark instanceof StreamMark,
        parentRead,
        parentAfterRewind,
        rest
      ]
    `));

    expect(out.getElseNull(0)).toBe(FabricBoolean.TRUE);
    expect(out.getElseNull(1)).toBe(FabricBoolean.TRUE);
    expect(out.getElseNull(2)).toBe(FabricBoolean.TRUE);
    expect(/** @type {FabricSymbol} */ (out.getElseNull(3)).string)
      .toBe('Forwarder');
    expect(out.getElseNull(4)).toBe(FabricBoolean.TRUE);
    expect(out.getElseNull(5)).toBe(FabricBoolean.TRUE);
    // `childMark` was at pos 0 == `parentMark.position`, so it stays live.
    expect(out.getElseNull(6)).toBe(FabricBoolean.TRUE);
    expect(/** @type {FabricInt} */ (out.getElseNull(7)).value).toBe(0x61n);
    expect(/** @type {FabricInt} */ (out.getElseNull(8)).value).toBe(0x62n);
    expect(/** @type {FabricInt} */ (out.getElseNull(9)).value).toBe(0x61n);
    expect(out.getElseNull(10)).toBe(FabricBoolean.TRUE);
    expect(out.getElseNull(11)).toBe(FabricBoolean.TRUE);
    expect(/** @type {FabricInt} */ (out.getElseNull(12)).value).toBe(0x62n);
    expect(Utf8.decode(/** @type {FabricBlob} */ (out.getElseNull(13)).value))
      .toBe('abcd');
    expect(Utf8.decode(/** @type {FabricBlob} */ (out.getElseNull(14)).value))
      .toBe('ef');
  });
});
