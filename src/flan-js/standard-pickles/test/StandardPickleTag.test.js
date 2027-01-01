import { Fval1Parser } from '@this/codec-fval1';
import { StandardPickleTag } from '@this/standard-pickles';

/** @typedef {import('@this/error').StandardPayloadProblem} Problem */

const payloadOf = (text) => Fval1Parser.parseOne(text);

/**
 * Finds the description of a tag which has one.
 *
 * @param {string} tag The tag.
 * @returns {StandardPickleTag} The description.
 */
const described = (tag) =>
  /** @type {StandardPickleTag} */ (StandardPickleTag.forFvj1(tag));

describe('StandardPickleTag', () => {
  test('describes the two tags, which FVJ1 recognizes, and only those', () => {
    expect(StandardPickleTag.ALL.map((d) => d.tag))
      .toStrictEqual(['KeyPair@1', 'Unavailable@1']);

    for (const d of StandardPickleTag.ALL) {
      expect(StandardPickleTag.forFvj1(d.tag)).toBe(d);
      expect(Object.isFrozen(d)).toBe(true);
    }

    for (const tag of ['KeyPair@2', 'x.KeyPair@1', 'EpochDay@1', 'Bytes@1', '']) {
      expect(StandardPickleTag.forFvj1(tag)).toBeNull();
    }
  });

  test('describes each tag by the fields of its record payload', () => {
    const keyPair = described('KeyPair@1');
    const unavail = described('Unavailable@1');
    const shapeOf = (f) => [f.key, f.typeName, f.opt, f.nonEmpty];

    expect(keyPair.fields.map(shapeOf))
      .toStrictEqual([
        ['algorithm', 'string', false, true],
        ['publicKey', 'blob', false, false],
        ['privateKey', 'blob', false, false]
      ]);
    expect(unavail.fields.map(shapeOf))
      .toStrictEqual([
        ['reason', 'string', false, false],
        ['errorKind', 'string', true, false],
        ['message', 'string', true, false]
      ]);
  });

  test.each`
    tag                | payload
    ${'KeyPair@1'}     | ${'{ algorithm: "A", privateKey: #0x[], publicKey: #0x[01] }'}
    ${'KeyPair@1'}     | ${'{ algorithm: "\\u{d83d, de00}", privateKey: #0x[], publicKey: #0x[] }'}
    ${'Unavailable@1'} | ${'{ reason: "pending" }'}
    ${'Unavailable@1'} | ${'{ reason: "syncing" }'}
    ${'Unavailable@1'} | ${'{ reason: "error", errorKind: "sync" }'}
    ${'Unavailable@1'} | ${'{ reason: "error", errorKind: "network", message: "" }'}
  `('takes `$payload` under `$tag`', ({ tag, payload }) => {
    expect(described(tag).payloadProblemOf(payloadOf(payload))).toBeNull();
  });

  test.each`
    tag                | payload                                                         | key            | detail
    ${'KeyPair@1'}     | ${'[]'}                                                         | ${null}        | ${'expected a `Record`; got a value of class `Array`.'}
    ${'KeyPair@1'}     | ${'{ algorithm: "", x: 1 }'}                                    | ${'x'}         | ${'unexpected property `x`.'}
    ${'KeyPair@1'}     | ${'{ algorithm: 1, x: 1 }'}                                     | ${'algorithm'} | ${'`algorithm` must be a `String`; got a value of class `Int`.'}
    ${'KeyPair@1'}     | ${'{ algorithm: "A", privateKey: "AQ", publicKey: #0x[] }'}     | ${'privateKey'} | ${'`privateKey` must be a `Blob`; got a value of class `String`.'}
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
