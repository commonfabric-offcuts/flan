import {
  FabrivalArgumentError, FlanParser, FlanRuntime, Fval1Parser, PrintFormat,
  TextStreamPort, ValueFormatter, Vat
} from '@this/fabrival';

/**
 * Parses the text of an expression and prepares it for evaluation.
 *
 * @param {string} text The text.
 * @returns {ReturnType<typeof FlanRuntime.prepareExpression>} The prepared
 *   expression.
 */
const prepare = (text) =>
  FlanRuntime.prepareExpression(FlanParser.parseExpression(text));

describe('TextStreamPort', () => {
  test('checks its argument', () => {
    // @ts-expect-error: `null` for a function, on purpose
    expect(() => new TextStreamPort(null)).toThrow(FabrivalArgumentError);
  });

  test('writes what a program prints, in order', () => {
    const out = [];
    const err = [];
    const vat = new Vat({
      stdout: new TextStreamPort((text) => out.push(text)),
      stderr: new TextStreamPort((text) => err.push(text))
    });
    const env = vat.globalEnvironment;
    const run = (text) =>
      prepare(text).evaluateElseNull(env);

    run('stdout.printStr("a")');
    run('stdout.printValue([1, "x"])');
    run('stderr.printValue([1.5, "x"], { format: @json, layout: @compact })');
    run('stdout.printValue(iota)');
    run('stdout.printValue(1.5, { format: @jsonc, prefixed: true })');

    expect(out.join('')).toBe(
      'a[\n  1,\n  "x"\n]\n#object(iota)\n// -*- jsonc -*-\n1.5\n');
    expect(err.join('')).toBe('[1.5,"x"]\n');
  });

  test('writes nothing for a value its format cannot write', () => {
    const out = [];
    const vat = new Vat({ stdout: new TextStreamPort((t) => out.push(t)) });
    const run = (text) =>
      prepare(text).evaluateElseNull(vat.globalEnvironment);

    expect(() => run('stdout.printValue(iota, { format: @fval1 })')).toThrow(
      'Cannot write a value of type `object` as FVAL1.');
    expect(out).toStrictEqual([]);
  });

  test('writes a value as its text is made, with `incrementalWrites`', () => {
    const out = [];
    const vat = new Vat({ stdout: new TextStreamPort((t) => out.push(t)) });
    const run = (text) =>
      prepare(text).evaluateElseNull(vat.globalEnvironment);

    run('stdout.printValue([1, "x"], { format: @fval1, layout: @compact, incrementalWrites: true })');
    expect(out.join('')).toBe('[1,"x"]\n');

    out.length = 0;
    expect(() => run('stdout.printValue([1, iota], { format: @fval1, layout: @compact, incrementalWrites: true })'))
      .toThrow('Cannot write a value of type `object` as FVAL1.');
    expect(out.join('')).toBe('[1,');

    out.length = 0;
    expect(() => run('stdout.printValue([1, iota], { format: @fval1, layout: @compact, incrementalWrites: false })'))
      .toThrow('Cannot write a value of type `object` as FVAL1.');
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
