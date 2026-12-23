import { CutLimits } from '@this/codec-fval1';
import { FabricClass, FabricIota } from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { StandardImports, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { FabricDebugger, FabricDebuggerFormat } from '@this/std-builtins';
import { PrintFormat, TextPrintSink } from '@this/std-print';

/**
 * Runs a program in a vat granted `stdout`, which collects text, and
 * `debugger`; gives what it printed.
 *
 * @param {string} text The program.
 * @returns {string} What it printed.
 */
const printed = (text) => {
  const out     = [];
  const vat     = new Vat(StandardImports.of({
    stdout: new TextPrintSink((t) => out.push(t)), debugger: true
  }));
  const program = FlanParser.parseEvalProgram(text);

  vat.prepareProgram(program).evaluateElseNull(vat.environmentFor(program));

  return out.join('');
};

describe('FabricDebugger', () => {
  test('is an object of class `Debugger`', () => {
    const one = new FabricDebugger(new FabricIota(0n, 'debugger'),
      new FabricIota(1n, 'debuggerFormat'));

    expect(one.className).toBe('Debugger');
    expect(FabricDebugger.CLASS).toBeInstanceOf(FabricClass);
    expect(FabricDebugger.CLASS.iota.sequence).toBeLessThan(0n);
    expect(FabricDebugger.CLASS.metaclass.iota.sequence).toBeLessThan(0n);
    expect(FabricDebugger.CLASS.iota.sequence)
      .not.toBe(FabricDebugger.CLASS.metaclass.iota.sequence);
    expect(FabricDebugger.NAME).toBe('debugger');
  });

  /**
   * Runs a program that defines `class P { unused const x = 3 }` and
   * `const p = new P()`, prints `p.iota.sequence` on a first line, and runs
   * `body`, then returns the rest of the output with `p`'s sequence number
   * replaced by `<seq>`.
   *
   * @param {string} body The statements after `p` is made.
   * @param {string} [prefix] Optional imports before `class P`.
   * @returns {string} The output of `body`, with `p`'s sequence normalized.
   */
  const printedWithP = (body, prefix = '') => {
    const out = printed(`${prefix}class P { unused const x = 3 }\n`
      + 'const p = new P()\n'
      + `stdout.printStr(\`\${p.iota.sequence}\\n\`)\n${body}`);
    const nl  = out.indexOf('\n');
    const seq = out.slice(0, nl);

    return out.slice(nl + 1).replaceAll(`#P(${seq})`, '#P(<seq>)');
  };

  test('`inspectTo` shows an object\'s state, as `debug`\'s `write` does not',
    () => {
      const importing = 'import { debug } from core:dataFormats\n';

      expect(printedWithP(
        'debugger.inspectTo([p, 1], stdout, layout: @compact)'))
        .toBe('[#P(<seq>) {x:3},1]\n');
      expect(printedWithP(
        'debug.write(stdout, [p, 1], layout: @compact)', importing))
        .toBe('[#P(<seq>),1]\n');
    });

  test('shows objects as they were, though its sink changes them', () => {
    // The state's first variable alone is more text than is held before it is
    // passed on, so the rest of the state has still to be written when the sink
    // is first called.
    const long     = 'x'.repeat(100000);
    const program  = FlanParser.parseEvalProgram(`
      class Box {
        unused const a = "${long}"
        unused let z = 1
        public link() { z = [this]; return 1 }
      }
      const box = new Box()
      => [box, fn () => box.link(), box.iota.sequence]`);
    const vat      = new Vat(StandardImports.of({ debugger: true }));
    const env      = vat.environmentFor(program);
    const value    =
      /** @type {*} */ (vat.prepareProgram(program).evaluateElseNull(env));
    const box      = value.getElseNull(0);
    const link     = value.getElseNull(1).callerElseNull();
    const seq      = value.getElseNull(2).value;
    const format   =
      new PrintFormat(PrintFormat.DEBUG, false, false, null,
        PrintFormat.UNLIMITED_WIDTH, true, [], PrintFormat.DEFAULT_INDENT,
        true, CutLimits.NONE);
    const pieces   = [];
    const sink     = new TextPrintSink((t) => {
      pieces.push(t);
      link([]);
    });
    const shown    = (z, label = '') =>
      `${label}#Box(${seq}) {a:"${long}",z:${z}}\n`;

    sink.printValue(box, format);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.join('')).toBe(shown('1'));

    pieces.length = 0;
    sink.printValue(box, format);
    expect(pieces.join('')).toBe(shown('[#1]', '#1='));
  });

  test('`inspect` gives the text as a plain string, with no newline', () => {
    expect(printedWithP(
      'stdout.printStr(debugger.inspect([p, 1], layout: @compact))'))
      .toBe('[#P(<seq>) {x:3},1]');
    expect(printedWithP('stdout.printStr(debugger.inspect(p))'))
      .toBe('#P(<seq>) {\n  x: 3\n}');
  });

  test('`inspectTo` takes `debug`\'s keywords, and no others', () => {
    expect(() => printed('debugger.inspectTo(1, stdout, bogus: 1)'))
      .toThrow(FlanRuntimeError);
    expect(printed('debugger.inspectTo({ a: 1 }, stdout, layout: @compact)'))
      .toBe('{a:1}\n');
  });

  test('its methods and its `format` take the limits past which the text is cut', () => {
    for (const call of [
      'debugger.inspectTo(x, stdout, ', 'debugger.format.write(stdout, x, '
    ]) {
      expect(printed(`const x = [1, 2, 3]; ${call}layout: @compact, maxItems: 1)`))
        .toBe('[1,...size 3]\n');
    }

    expect(printed('stdout.printStr(debugger.inspect([["ab"], 2], '
      + 'layout: @compact, maxDepth: 1, maxItems: 1, maxLength: 1))'))
      .toBe('[[...size 1],...size 2]');
  });

  test('`inspect` takes no style or writing keywords', () => {
    for (const keyword of ['palette: {}', 'incrementalWrites: true',
      'prefixed: false']) {
      expect(() => printed(`debugger.inspect(1, ${keyword})`))
        .toThrow(FlanRuntimeError);
    }

    expect(printed('stdout.printStr(debugger.inspect([1], layout: @compact))'))
      .toBe('[1]');
  });

  test('`inspectTo` takes the value first, then the stream', () => {
    expect(() => printed('debugger.inspectTo(stdout, 1)'))
      .toThrow(FlanRuntimeError);
  });

  test('has a `format`, the same each time, which writes as `inspectTo`',
    () => {
      const one = new FabricDebugger(new FabricIota(0n, 'debugger'),
        new FabricIota(1n, 'debuggerFormat'));

      expect(one.format).toBeInstanceOf(FabricDebuggerFormat);
      expect(one.format.className).toBe('DebuggerFormat');
      expect(one.format.debugger).toBe(one);
      expect(one.format.iota.sequence).toBe(1n);
      expect(FabricDebuggerFormat.CLASS.iota.sequence).toBeLessThan(0n);
      expect(FabricDebuggerFormat.CLASS.metaclass.iota.sequence)
        .toBeLessThan(0n);
      expect(FabricDebuggerFormat.CLASS.iota.sequence)
        .not.toBe(FabricDebuggerFormat.CLASS.metaclass.iota.sequence);
      expect(printedWithP(
        'debugger.format.write(stdout, p, layout: @compact)'))
        .toBe('#P(<seq>) {x:3}\n');
      expect(printed(
        'debugger.inspectTo(debugger.format == debugger.format, stdout)'))
        .toBe('true\n');
    });

  test('`format` has no `read` or `parse`, and only `debug`\'s keywords',
    () => {
      expect(() => printed('debugger.format.parse("1")'))
        .toThrow(FlanRuntimeError);
      expect(() => printed('debugger.format.read(stdout)'))
        .toThrow(FlanRuntimeError);
      expect(() => printed('debugger.format.write(stdout, 1, bogus: 1)'))
        .toThrow(FlanRuntimeError);
    });

  test('has no `write`, `read`, or `parse`, and is not a function', () => {
    expect(() => printed('debugger.write(stdout, 1)'))
      .toThrow(FlanRuntimeError);
    expect(() => printed('debugger.parse("1")')).toThrow(FlanRuntimeError);
    expect(() => printed('debugger.read(stdout)')).toThrow(FlanRuntimeError);
    expect(() => printed('debugger(1)')).toThrow(FlanRuntimeError);
  });
});
