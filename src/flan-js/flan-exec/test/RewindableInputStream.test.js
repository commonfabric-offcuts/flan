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
    `)).toThrow('Method `."op new"()` takes no keyword argument `maxBytes`.');
  });

  test('wraps partly-read `stdin`, counts `location` from wrap start, and agrees with error locations', () => {
    const out = /** @type {FabricArray} */ (run(
      [0x31, 0x0a, 0xff], `
      import { RewindableInputStream } from core:base
      import { fval1, json, string } from core:dataFormats
      import { messageOf } from core:errors

      const line1 = string.read(stdin)
      const r     = new RewindableInputStream(stdin)
      const start = r.location
      const m     = r.mark(maxBytes: 2)
      const err1  = try { => fval1.read(r) } catch (e) { => messageOf(e) }
      m.rewind()
      const err2  = try { => json.read(r) } catch (e) { => messageOf(e) }
      m.rewind()
      const raw   = r.readAll()
      const end   = r.location
      m.release()
      => [line1, start, err1, err2, raw, end]
    `));

    expect(/** @type {FabricString} */ (out.getElseNull(0)).value).toBe('1');
    expect(out.getElseNull(1)).toStrictEqual(new FabricRecord([
      ['byte', FabricInt.from(0)],
      ['column', FabricInt.from(1)],
      ['line', FabricInt.from(1)]
    ]));
    expect(/** @type {FabricString} */ (out.getElseNull(2)).value)
      .toBe('stdin:1:1: Invalid UTF-8 byte sequence at byte 0.');
    expect(/** @type {FabricString} */ (out.getElseNull(3)).value)
      .toBe('stdin:1:1: Invalid UTF-8 byte sequence at byte 0.');
    const raw = /** @type {FabricBlob} */ (out.getElseNull(4));

    expect([...raw.value]).toStrictEqual([0xff]);
    expect(out.getElseNull(5)).toStrictEqual(new FabricRecord([
      ['byte', FabricInt.from(1)],
      ['column', FabricInt.from(2)],
      ['line', FabricInt.from(1)]
    ]));
  });

  test('`RewindableInputStream` and `StreamMark` cross vats as `Forwarder`s; forgotten child mark stays live', () => {
    const out = /** @type {FabricArray} */ (run('abcdef', `
      import { RewindableInputStream, StreamMark } from core:base
      import { flanCode } from core:dataFormats

      const r = new RewindableInputStream(stdin)
      const parentMark = r.mark(maxBytes: 4)

      const childCode = flanCode.parse("""
        import { Forwarder, InputStream, RewindableInputStream } from core:base
        import { fval1 } from core:dataFormats

        fn takesInput(s :: InputStream) => s
        const guardErr = try { takesInput(r); => @ok } catch (e) { => e.problem.tag }
        const fmtErr   = try { fval1.read(r); => @ok } catch (e) { => e.problem.tag }

        const childMark = r.mark()
        const b1 = r.readByte()
        const b2 = r.readByte()
        const locMid = r.location
        const mClass = parentMark.class.name
        const mFwd = parentMark instanceof Forwarder
        const liveBefore = parentMark.isLive
        parentMark.rewind()
        const childLiveAfterParentRewind = childMark.isLive
        const bAgain = r.readByte()
        => [
          r instanceof Forwarder,
          r instanceof RewindableInputStream,
          r instanceof InputStream,
          r == r2,
          guardErr,
          fmtErr,
          mClass,
          mFwd,
          liveBefore,
          childLiveAfterParentRewind,
          b1,
          b2,
          bAgain,
          locMid,
          childMark,
          r
        ]
      """, form: @program)

      const v = vats.make(childCode)
      const res = v.init({ :r, r2: r, :parentMark })
      const childMark = res[14]
      const rBack = res[15]
      // Ending the child vat does not release the mark it made on r.
      v.end()
      const childMarkLiveAfterEnd = childMark.isLive
      const parentRead = r.readByte()
      parentMark.rewind()
      const parentAfterRewind = r.readBytes(4)
      parentMark.release()
      childMark.release()
      const rest = r.readAll()
      => [
        res[0], res[1], res[2], res[3], res[4], res[5], res[6], res[7],
        res[8], res[9], res[10], res[11], res[12], res[13],
        childMark instanceof StreamMark,
        rBack == r,
        childMarkLiveAfterEnd,
        parentMark instanceof StreamMark,
        parentRead,
        parentAfterRewind,
        rest
      ]
    `));

    // `r` crosses as a `Forwarder`, not `RewindableInputStream`/`InputStream`.
    expect(out.getElseNull(0)).toBe(FabricBoolean.TRUE);
    expect(out.getElseNull(1)).toBe(FabricBoolean.FALSE);
    expect(out.getElseNull(2)).toBe(FabricBoolean.FALSE);
    expect(out.getElseNull(3)).toBe(FabricBoolean.TRUE);
    expect(/** @type {FabricSymbol} */ (out.getElseNull(4)).string)
      .toBe('core.problem.NotAccepted@1');
    expect(/** @type {FabricSymbol} */ (out.getElseNull(5)).string)
      .toBe('core.problem.ArgWrongClass@1');
    expect(/** @type {FabricSymbol} */ (out.getElseNull(6)).string)
      .toBe('Forwarder');
    expect(out.getElseNull(7)).toBe(FabricBoolean.TRUE);
    expect(out.getElseNull(8)).toBe(FabricBoolean.TRUE);
    expect(out.getElseNull(9)).toBe(FabricBoolean.TRUE);
    expect(/** @type {FabricInt} */ (out.getElseNull(10)).value).toBe(0x61n);
    expect(/** @type {FabricInt} */ (out.getElseNull(11)).value).toBe(0x62n);
    expect(/** @type {FabricInt} */ (out.getElseNull(12)).value).toBe(0x61n);
    expect(out.getElseNull(13)).toStrictEqual(new FabricRecord([
      ['byte', FabricInt.from(2)],
      ['column', FabricInt.from(3)],
      ['line', FabricInt.from(1)]
    ]));
    // `childMark` unwraps to `StreamMark`, `rBack == r`, mark stays live.
    expect(out.getElseNull(14)).toBe(FabricBoolean.TRUE);
    expect(out.getElseNull(15)).toBe(FabricBoolean.TRUE);
    expect(out.getElseNull(16)).toBe(FabricBoolean.TRUE);
    expect(out.getElseNull(17)).toBe(FabricBoolean.TRUE);
    expect(/** @type {FabricInt} */ (out.getElseNull(18)).value).toBe(0x62n);
    expect(Utf8.decode(/** @type {FabricBlob} */ (out.getElseNull(19)).value))
      .toBe('abcd');
    expect(Utf8.decode(/** @type {FabricBlob} */ (out.getElseNull(20)).value))
      .toBe('ef');
  });
});
