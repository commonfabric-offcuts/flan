import { FabricClass, FabricIota } from '@this/data-model';
import { FlanRuntimeError } from '@this/error';
import { StandardImports, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { FabricDebugState } from '@this/std-builtins';
import { TextPrintSink } from '@this/std-print';

/**
 * Runs a program in a vat granted `stdout`, which collects text, and
 * `debugState`; gives what it printed.
 *
 * @param {string} text The program.
 * @returns {string} What it printed.
 */
const printed = (text) => {
  const out     = [];
  const vat     = new Vat(StandardImports.of({
    stdout: new TextPrintSink((t) => out.push(t)), debugState: true
  }));
  const program = FlanParser.parseEvalProgram(text);

  vat.prepareProgram(program).evaluateElseNull(vat.environmentFor(program));

  return out.join('');
};

describe('FabricDebugState', () => {
  test('is an object of class `DebugState`', () => {
    const one = new FabricDebugState(new FabricIota(-78n, 'debugState'));

    expect(one.className).toBe('DebugState');
    expect(FabricDebugState.CLASS).toBeInstanceOf(FabricClass);
    expect(FabricDebugState.CLASS.iota.sequence).toBe(-76n);
    expect(FabricDebugState.CLASS.metaclass.iota.sequence).toBe(-77n);
    expect(FabricDebugState.NAME).toBe('debugState');
    expect(FabricDebugState.SEQUENCE).toBe(-78n);
  });

  test('`write` shows an object\'s state, as `debug`\'s does not', () => {
    const program = 'class P { unused const x = 3 }\nconst p = new P()\n';
    const importing = 'import { debug } from core:dataFormats\n';

    expect(printed(
      `${program}debugState.write(stdout, [p, 1], layout: @compact)`)).toBe(
      '[#object(P) {x:3},1]\n');
    expect(printed(`${importing}${program}`
      + 'debug.write(stdout, [p, 1], layout: @compact)'))
      .toBe('[#object(P),1]\n');
  });

  test('`write` takes `debug`\'s keywords, and no others', () => {
    expect(() => printed('debugState.write(stdout, 1, bogus: 1)'))
      .toThrow(FlanRuntimeError);
    expect(printed('debugState.write(stdout, { a: 1 }, layout: @compact)'))
      .toBe('{a:1}\n');
  });

  test('has no `read` or `parse`', () => {
    expect(() => printed('debugState.parse("1")')).toThrow(FlanRuntimeError);
    expect(() => printed('debugState.read(stdout)')).toThrow(FlanRuntimeError);
  });
});
