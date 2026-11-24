import { JsonEntry, JsonNode } from '@this/codec-json';
import { FabrivalArgumentError } from '@this/error';
import { CharStream, Token } from '@this/lexer';

const stream = new CharStream('{"a": 1}', 'f');
const at     = new Token('number', '1', 1, 6, stream);

describe('JsonNode and JsonEntry', () => {
  test('hold their parts, frozen', () => {
    const one   = new JsonNode('number', 1, at);
    const entry = new JsonEntry('a', at, one);
    const node  = new JsonNode('object', null, at, [], [entry]);

    expect(node.kind).toBe('object');
    expect(node.entries).toStrictEqual([entry]);
    expect(node.items).toStrictEqual([]);
    expect(node.token).toBe(at);
    expect(node.location).toStrictEqual(
      { path: 'f', line: 1, column: 7, valueIndex: null });
    expect(entry.key).toBe('a');
    expect(entry.keyToken).toBe(at);
    expect(entry.keyLocation).toStrictEqual(node.location);
    expect(entry.value).toBe(one);
    expect(Object.isFrozen(node)).toBe(true);
    expect(Object.isFrozen(node.entries)).toBe(true);
    expect(Object.isFrozen(entry)).toBe(true);
  });

  test('throws an argument error for bad parts', () => {
    const one      = new JsonNode('number', 1, at);
    const notNodes = [1];
    const notEntry = [{ key: 'a' }];

    expect(() => new JsonNode('float', 1, at))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: `null` for a `Token`, on purpose
    expect(() => new JsonNode('number', 1, null))
      .toThrow(FabrivalArgumentError);
    const location = /** @type {*} */ ({ line: 1, column: 1 });
    expect(() => new JsonNode('number', 1, location))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: numbers for child nodes, on purpose
    expect(() => new JsonNode('array', null, at, notNodes))
      .toThrow(FabrivalArgumentError);
    expect(() => new JsonNode('object', null, at, [], notEntry))
      .toThrow(FabrivalArgumentError);
    // @ts-expect-error: a number for a string, on purpose
    expect(() => new JsonEntry(1, at, one)).toThrow(FabrivalArgumentError);
    // @ts-expect-error: a number for a child node, on purpose
    expect(() => new JsonEntry('a', at, 1)).toThrow(FabrivalArgumentError);
  });
});
