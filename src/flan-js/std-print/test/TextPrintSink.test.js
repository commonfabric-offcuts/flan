import { Fval1Parser } from '@this/codec-fval1';
import { FlanArgError } from '@this/error';
import { ImportSources, StandardImports, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import { FabricDataFormats } from '@this/std-builtins';
import { PrintFormat, TextPrintSink, ValueFormatter } from '@this/std-print';

/** The vat this file's code is prepared in and evaluated in. */
const coreVat = new Vat(ImportSources.CORE);

/** @typedef {import('@this/flan-exec').Vat['globalEnvironment']} Environment */

/**
 * Gets the environment the expressions here are evaluated in: a vat's
 * global environment, which binds no names, with the vat's built-in objects,
 * its intrinsics, and the data formats bound under their names, as a
 * program would import them (from `cap:`, `core:intrinsics`, and
 * `core:dataFormats`).
 *
 * @param {Vat} vat The vat.
 * @returns {Environment} The environment.
 */
const envOf = (vat) => {
  let env = vat.globalEnvironment.with('intrinsics', vat.intrinsics);

  for (const [name, format] of FabricDataFormats.RECORD.entries()) {
    env = env.with(name, format);
  }

  for (const name of ['exit', 'fileSystem', 'stderr', 'stdin',
    'stdout', 'terminal']) {
    const value = vat.capabilityElseNull(name);

    if (value !== null) {
      env = env.with(name, value);
    }
  }

  return env;
};

/**
 * Parses the text of an expression and prepares it for evaluation.
 *
 * @param {string} text The text.
 * @returns {ReturnType<typeof coreVat.prepareExpression>} The prepared
 *   expression.
 */
const prepare = (text) =>
  coreVat.prepareExpression(FlanParser.parseExpression(text));

describe('TextPrintSink', () => {
  test('checks its argument', () => {
    // @ts-expect-error: `null` for a function, on purpose
    expect(() => new TextPrintSink(null)).toThrow(FlanArgError);
  });

  test('writes what a program prints, in order', () => {
    const out = [];
    const err = [];
    const vat = new Vat(StandardImports.of({
      stdout: new TextPrintSink((text) => out.push(text)),
      stderr: new TextPrintSink((text) => err.push(text))
    }));
    const env = envOf(vat);
    const run = (text) =>
      prepare(text).evaluateElseNull(env);

    run('stdout.printStr("a")');
    run('debug.write(stdout, [1, "x"])');
    run('json.write(stderr, [1.5, "x"], layout: @compact)');
    run('debug.write(stdout, stdout)');
    run('jsonc.write(stdout, 1.5, prefixed: true)');

    expect(out.join('')).toBe(
      'a[\n  1,\n  "x"\n]\n#OutputStream(stdout)\n// -*- jsonc -*-\n1.5\n');
    expect(err.join('')).toBe('[1.5,"x"]\n');
  });

  test('writes nothing for a value its format cannot write', () => {
    const out = [];
    const vat = new Vat(
      StandardImports.of({ stdout: new TextPrintSink((t) => out.push(t)) }));
    const run = (text) =>
      prepare(text).evaluateElseNull(envOf(vat));

    expect(() => run('fval1.write(stdout, stdout)')).toThrow(
      'Cannot write a value of class `OutputStream` as FVAL1.');
    expect(out).toStrictEqual([]);
  });

  test('writes a value as its text is made, with `incrementalWrites`', () => {
    const out = [];
    const vat = new Vat(
      StandardImports.of({ stdout: new TextPrintSink((t) => out.push(t)) }));
    const run = (text) =>
      prepare(text).evaluateElseNull(envOf(vat));

    run('fval1.write(stdout, [1, "x"], layout: @compact, incrementalWrites: true)');
    expect(out.join('')).toBe('[1,"x"]\n');

    out.length = 0;
    expect(() => run('fval1.write(stdout, [1, stdout], layout: @compact, incrementalWrites: true)'))
      .toThrow('Cannot write a value of class `OutputStream` as FVAL1.');
    expect(out.join('')).toBe('[1,');

    out.length = 0;
    expect(() => run('fval1.write(stdout, [1, stdout], layout: @compact, incrementalWrites: false)'))
      .toThrow('Cannot write a value of class `OutputStream` as FVAL1.');
    expect(out).toStrictEqual([]);
  });
});

describe('ValueFormatter', () => {
  const value = Fval1Parser.parseOne('{ a: [1.5, "x"] }');

  test.each`
    format     | indented | prefixed | text
    ${'fval1'} | ${false} | ${false} | ${'{a:[1.5,"x"]}'}
    ${'fval1'} | ${false} | ${true}  | ${'fval1:{a:[1.5,"x"]}'}
    ${'fval1'} | ${true}  | ${false} | ${'{\n  a: [\n    1.5,\n    "x"\n  ]\n}'}
    ${'fvj1'}  | ${false} | ${false} | ${'fvj1:{"a":[1.5,"x"]}'}
    ${'json'}  | ${false} | ${false} | ${'{"a":[1.5,"x"]}'}
    ${'jsonc'} | ${false} | ${false} | ${'{"a":[1.5,"x"]}'}
    ${'debug'} | ${false} | ${false} | ${'{a:[1.5,"x"]}'}
  `('writes $format (indented $indented, prefixed $prefixed)', ({ format, indented, prefixed, text }) => {
    const print = new PrintFormat(format, indented, prefixed);
    const spans = ValueFormatter.spansOf(value, print);

    expect(ValueFormatter.textOf(value, print)).toBe(text);
    expect(spans.map((span) => span.text).join('')).toBe(text);
  });
});
