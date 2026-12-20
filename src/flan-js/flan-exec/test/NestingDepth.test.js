import { FabricInt } from '@this/data-model';
import { StandardImports, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

/**
 * The depth to which Flan source nesting is guaranteed (see the manual's
 * `limits.md`, "Nesting depth").
 */
const DEPTH = 64;

/**
 * Parses and evaluates a program, as `flan --eval` does, in a new vat.
 *
 * @param {string} text The program.
 * @returns {*} The result value.
 */
const run = (text) => {
  const vat     = new Vat(StandardImports.of({}));
  const program = FlanParser.parseEvalProgram(text);

  return vat.prepareProgram(program).evaluate(vat.environmentFor(program));
};

/**
 * Makes text nesting `open` and `close` `DEPTH` times around `inner`.
 *
 * @param {string} open The text before each level.
 * @param {string} inner The innermost text.
 * @param {string} close The text after each level.
 * @returns {string} The nested text.
 */
const nested = (open, inner, close) =>
  `${open.repeat(DEPTH)}${inner}${close.repeat(DEPTH)}`;

describe(`Flan source nesting to ${DEPTH} levels`, () => {
  test.each`
    label                       | text
    ${'parentheses'}            | ${nested('(', '1', ')')}
    ${'computed values'}        | ${nested('[(', '1', ')]')}
    ${'array spreads'}          | ${nested('[...(', '[1]', ')]')}
    ${'record values'}          | ${nested('{a: (', '1', ')}')}
    ${'optional record values'} | ${nested('{a: ?', '1', '}')}
    ${'record spreads'}         | ${nested('{...{a: ?', '1', '}}')}
    ${'pickle payloads'}        | ${nested('#T@1(', '1', ')')}
    ${'message arguments'}      | ${nested('#.foo(', '1', ')')}
    ${'templates'}              | ${nested('`a${', '1', '}b`')}
    ${'method calls'}           | ${nested('[0]."op []"(', '0', ')')}
    ${'call spreads'}           | ${nested('[0].concat(...[', '[1]', '])')}
    ${'keyword arguments'}      | ${nested('(fn(a: ?x) => x)(a: ?', '1', ')')}
    ${'bracket keys'}           | ${nested('[0][', '0', ']')}
    ${'functions'}              | ${nested('(fn() { return ', '1', ' })()')}
    ${'classes'}                | ${nested('new (class { public f() { return ', '1', ' } })().f()')}
    ${'blocks'}                 | ${nested('{ => ', '1', ' }')}
    ${'named blocks'}           | ${nested('block b { break b ', '1', ' }')}
    ${'ifs'}                    | ${nested('if (true) { => ', '1', ' }')}
    ${'else ifs'}               | ${nested('if (false) { => 0 } else ', '{ => 1 }', '')}
    ${'whiles'}                 | ${nested('while (true) { break ', '1', ' }')}
    ${'tries'}                  | ${nested('try { => ', '1', ' } catch { => 0 } finally { 0 }')}
    ${'conditionals'}           | ${nested('true ? ', '1', ' : 0')}
    ${'arithmetic'}             | ${nested('(1 + ', '0', ')')}
    ${'prefix operators'}       | ${nested('-(', '1', ')')}
  `('parses and evaluates nested $label', ({ text }) => {
    expect(() => run(text)).not.toThrow();
  });

  test('arithmetic at the limit gives the expected sum', () => {
    const result = run(nested('(1 + ', '0', ')'));

    expect(result).toBeInstanceOf(FabricInt);
    expect(/** @type {FabricInt} */ (result).value).toBe(BigInt(DEPTH));
  });
});
