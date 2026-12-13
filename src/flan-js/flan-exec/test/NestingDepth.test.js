import { FabricInt } from '@this/data-model';
import { ImportSources, StandardImports, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

/** The vat this file's code is prepared in and evaluated in. */
const coreVat = new Vat(ImportSources.CORE);

/**
 * The depth to which Flan source nesting is guaranteed (see the manual's
 * `limits.md`, "Nesting depth").
 */
const DEPTH = 256;

/**
 * Parses and evaluates an expression in a new vat's standard global
 * environment.
 *
 * @param {string} text The expression.
 * @returns {*} The result value.
 */
const run = (text) => {
  const vat = new Vat(StandardImports.of({}));

  return coreVat.prepareExpression(FlanParser.parseExpression(text))
    .evaluate(vat.globalEnvironment);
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
    label                    | text
    ${'parentheses'}         | ${nested('(', '1', ')')}
    ${'computed values'}       | ${nested('[(', '1', ')]')}
    ${'pickle payloads'}     | ${nested('#T@1(', '1', ')')}
    ${'method calls'}        | ${nested('[0]."op []"(', '0', ')')}
    ${'bracket keys'}        | ${nested('[0][', '0', ']')}
    ${'blocks'}              | ${nested('{ => ', '1', ' }')}
    ${'ifs'}                 | ${nested('if (true) { => ', '1', ' }')}
    ${'arithmetic'}          | ${nested('(1 + ', '0', ')')}
  `('parses and evaluates nested $label', ({ text }) => {
    expect(() => run(text)).not.toThrow();
  });

  test('arithmetic at the limit gives the expected sum', () => {
    const result = run(nested('(1 + ', '0', ')'));

    expect(result).toBeInstanceOf(FabricInt);
    expect(/** @type {FabricInt} */ (result).value).toBe(BigInt(DEPTH));
  });
});
