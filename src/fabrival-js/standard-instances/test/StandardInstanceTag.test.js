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
  /** @type {StandardInstanceTag} */ (StandardInstanceTag.forFvj1(tag));

describe('StandardInstanceTag', () => {
  test('describes the six tags, which FVJ1 recognizes, and only those', () => {
    expect(StandardInstanceTag.ALL.map((d) => [d.tag, d.hashTagByte]))
      .toStrictEqual([
        ['EpochNsec@1', 0x27], ['EpochDay@1', 0x28],
        ['DurationNsec@1', 0x2e], ['DurationDay@1', 0x2f],
        ['KeyPair@1', null], ['Unavailable@1', null]
      ]);

    for (const d of StandardInstanceTag.ALL) {
      expect(StandardInstanceTag.forFvj1(d.tag)).toBe(d);
      expect(Object.isFrozen(d)).toBe(true);
    }

    for (const tag of ['EpochDay@2', 'x.EpochDay@1', 'Bytes@1', '']) {
      expect(StandardInstanceTag.forFvj1(tag)).toBeNull();
      expect(StandardInstanceTag.forFid1(tag)).toBeNull();
    }
  });

  test('finds for `fid1` the four with a tag byte of their own', () => {
    for (const d of StandardInstanceTag.ALL) {
      expect(StandardInstanceTag.forFid1(d.tag))
        .toBe((d.hashTagByte === null) ? null : d);
    }
  });

  test('describes a count tag as taking an `int`, and a record tag by its fields', () => {
    const count   = described('DurationDay@1');
    const keyPair = described('KeyPair@1');
    const unavail = described('Unavailable@1');
    const shapeOf = (f) => [f.key, f.typeName, f.optional, f.nonEmpty];

    expect(count.fields).toBeNull();
    expect(/** @type {ReadonlyArray<*>} */ (keyPair.fields).map(shapeOf))
      .toStrictEqual([
        ['algorithm', 'string', false, true],
        ['publicKey', 'blob', false, false],
        ['privateKey', 'blob', false, false]
      ]);
    expect(/** @type {ReadonlyArray<*>} */ (unavail.fields).map(shapeOf))
      .toStrictEqual([
        ['reason', 'string', false, false],
        ['errorKind', 'string', true, false],
        ['message', 'string', true, false]
      ]);
  });

  test.each`
    tag                | payload
    ${'EpochDay@1'}    | ${'7'}
    ${'KeyPair@1'}     | ${'{ algorithm: "A", privateKey: #0x[], publicKey: #0x[01] }'}
    ${'Unavailable@1'} | ${'{ reason: "pending" }'}
    ${'Unavailable@1'} | ${'{ reason: "syncing" }'}
    ${'Unavailable@1'} | ${'{ reason: "error", errorKind: "sync" }'}
    ${'Unavailable@1'} | ${'{ reason: "error", errorKind: "network", message: "" }'}
  `('takes `$payload` under `$tag`', ({ tag, payload }) => {
    expect(described(tag).payloadProblemOf(payloadOf(payload))).toBeNull();
  });

  test.each`
    tag                | payload                                                         | key            | detail
    ${'EpochNsec@1'}   | ${'1.5'}                                                        | ${null}        | ${'expected a value of type `int`; got `float`.'}
    ${'KeyPair@1'}     | ${'[]'}                                                         | ${null}        | ${'expected a value of type `record`; got `array`.'}
    ${'KeyPair@1'}     | ${'{ algorithm: "", x: 1 }'}                                    | ${'x'}         | ${'unexpected property `x`.'}
    ${'KeyPair@1'}     | ${'{ algorithm: 1, x: 1 }'}                                     | ${'algorithm'} | ${'`algorithm` must be a value of type `string`; got `int`.'}
    ${'KeyPair@1'}     | ${'{ algorithm: "A", privateKey: "AQ", publicKey: #0x[] }'}     | ${'privateKey'} | ${'`privateKey` must be a value of type `blob`; got `string`.'}
    ${'KeyPair@1'}     | ${'{ algorithm: "" }'}                                          | ${null}        | ${'missing property `privateKey`.'}
    ${'KeyPair@1'}     | ${'{ algorithm: "", privateKey: #0x[], publicKey: #0x[] }'}    | ${'algorithm'} | ${'`algorithm` must be non-empty.'}
    ${'Unavailable@1'} | ${'{ errorKind: "bogus", reason: "bogus" }'}                    | ${null}        | ${'Unknown unavailable reason: `bogus`.'}
    ${'Unavailable@1'} | ${'{ reason: "error", message: "m" }'}                          | ${null}        | ${'Unavailable reason `error` requires an error kind.'}
    ${'Unavailable@1'} | ${'{ reason: "error", errorKind: "bogus" }'}                    | ${null}        | ${'Unknown unavailable error kind: `bogus`.'}
    ${'Unavailable@1'} | ${'{ reason: "syncing", errorKind: "network", message: "m" }'}  | ${null}        | ${'Unavailable reason `syncing` does not take an error kind.'}
    ${'Unavailable@1'} | ${'{ reason: "pending", message: "m" }'}                        | ${null}        | ${'Unavailable reason `pending` does not take a message.'}
  `('finds the first problem of `$payload` under `$tag`: $detail', ({ tag, payload, key, detail }) => {
    const problem = /** @type {Problem} */
      (described(tag).payloadProblemOf(payloadOf(payload)));

    expect(problem.tag).toBe(tag);
    expect(problem.key).toBe(key);
    expect(problem.detail).toBe(detail);
  });
});
