import { Fval1Parser } from '@this/codec-fval1';
import { StandardInstanceTag } from '@this/standard-instances';

/** @typedef {import('@this/error').StandardPayloadProblem} Problem */

const payloadOf = (text) => Fval1Parser.parseOne(text);

/**
 * Finds the description of a tag which has one.
 *
 * @param {string} tag The tag.
 * @returns {StandardInstanceTag} The description.
 */
const described = (tag) =>
  /** @type {StandardInstanceTag} */ (StandardInstanceTag.forTag(tag));

describe('StandardInstanceTag', () => {
  test('describes the six tags, and only those', () => {
    expect(StandardInstanceTag.ALL.map((d) => [d.tag, d.hashTagByte]))
      .toStrictEqual([
        ['EpochNsec@1', 0x27], ['EpochDay@1', 0x28], ['KeyPair@1', 0x2c],
        ['Unavailable@1', 0x2d], ['DurationNsec@1', 0x2e],
        ['DurationDay@1', 0x2f]
      ]);

    for (const d of StandardInstanceTag.ALL) {
      expect(StandardInstanceTag.forTag(d.tag)).toBe(d);
      expect(Object.isFrozen(d)).toBe(true);
    }

    for (const tag of ['EpochDay@2', 'x.EpochDay@1', 'Bytes@1', '']) {
      expect(StandardInstanceTag.forTag(tag)).toBeNull();
    }
  });

  test('describes a count tag as taking an `int`, and a record tag by its fields, in stream order', () => {
    const count   = described('DurationDay@1');
    const keyPair = described('KeyPair@1');
    const unavail = described('Unavailable@1');

    expect(count.fields).toBeNull();
    const shapeOf = (f) => [f.key, f.typeName, f.optional, f.nonEmpty];

    const fields  = /** @type {ReadonlyArray<*>} */ (keyPair.fields);

    expect(fields.map(shapeOf)).toStrictEqual([
      ['algorithm', 'string', false, true],
      ['publicKey', 'blob', false, false],
      ['privateKey', 'blob', false, false]
    ]);
    expect(keyPair.requiredKeys)
      .toStrictEqual(['algorithm', 'privateKey', 'publicKey']);
    expect(unavail.requiredKeys).toStrictEqual(['reason']);
    expect(unavail.optionalKeys)
      .toStrictEqual(['errorKind', 'errorMessage']);
  });

  test('gives the values of a payload the tag takes, in stream order', () => {
    const count   = described('EpochDay@1');
    const unavail = described('Unavailable@1');
    const seven   = payloadOf('7');

    expect(count.valuesOf(seven)).toStrictEqual([seven]);
    expect(count.payloadProblemOf(seven)).toBeNull();

    const pending = payloadOf('{ reason: "pending" }');
    const values  = /** @type {Array<*>} */ (unavail.valuesOf(pending));

    expect(values.length).toBe(3);
    expect(values[0].value).toBe('pending');
    expect(values.slice(1)).toStrictEqual([null, null]);
    expect(unavail.payloadProblemOf(pending)).toBeNull();
  });

  test.each`
    tag                | payload                                                                 | detail
    ${'EpochNsec@1'}   | ${'1.5'}                                                                | ${'expected a value of type `int`; got `float`.'}
    ${'KeyPair@1'}     | ${'[]'}                                                                 | ${'expected a value of type `record`; got `array`.'}
    ${'KeyPair@1'}     | ${'{ algorithm: "", x: 1 }'}                                            | ${'unexpected property `x`.'}
    ${'KeyPair@1'}     | ${'{ algorithm: 1, x: 1 }'}                                             | ${'`algorithm` must be a value of type `string`; got `int`.'}
    ${'KeyPair@1'}     | ${'{ algorithm: "" }'}                                                  | ${'missing property `privateKey`.'}
    ${'KeyPair@1'}     | ${'{ algorithm: "", privateKey: #0x[], publicKey: #0x[] }'}            | ${'`algorithm` must be non-empty.'}
    ${'Unavailable@1'} | ${'{ errorKind: "bogus", reason: "bogus" }'}                            | ${'Unknown unavailable reason: `bogus`.'}
    ${'Unavailable@1'} | ${'{ reason: "error", errorMessage: "m" }'}                             | ${'Unavailable reason `error` requires an error kind.'}
    ${'Unavailable@1'} | ${'{ reason: "error", errorKind: "bogus" }'}                            | ${'Unknown unavailable error kind: `bogus`.'}
    ${'Unavailable@1'} | ${'{ reason: "syncing", errorKind: "network", errorMessage: "m" }'}     | ${'Unavailable reason `syncing` does not take an error kind.'}
    ${'Unavailable@1'} | ${'{ reason: "pending", errorMessage: "m" }'}                           | ${'Unavailable reason `pending` does not take an error message.'}
  `('finds the first problem of `$payload` under `$tag`: $detail', ({ tag, payload, detail }) => {
    const description = described(tag);
    const value       = payloadOf(payload);
    const problem     =
      /** @type {Problem} */ (description.payloadProblemOf(value));

    expect(description.valuesOf(value)).toBeNull();
    expect(problem.tag).toBe(tag);
    expect(problem.detail).toBe(detail);
  });
});
