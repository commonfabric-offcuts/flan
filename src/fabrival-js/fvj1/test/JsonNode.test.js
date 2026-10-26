import { FabrivalArgumentError } from '@this/error';

import { JsonEntry } from '#p/JsonEntry';
import { JsonNode } from '#p/JsonNode';


const at = { path: null, line: 1, column: 1 };

describe('JsonNode and JsonEntry', () => {
  test('hold their parts, frozen', () => {
    const one   = new JsonNode('number', 1, at);
    const entry = new JsonEntry('a', at, one);
    const node  = new JsonNode('object', null, at, [], [entry]);

    expect(node.kind).toBe('object');
    expect(node.entries).toStrictEqual([entry]);
    expect(node.items).toStrictEqual([]);
    expect(node.location).toBe(at);
    expect(entry.key).toBe('a');
    expect(entry.keyLocation).toBe(at);
    expect(entry.value).toBe(one);
    expect(Object.isFrozen(node)).toBe(true);
    expect(Object.isFrozen(node.entries)).toBe(true);
    expect(Object.isFrozen(entry)).toBe(true);
  });

  test('reject bad parts', () => {
    const one      = new JsonNode('number', 1, at);
    const notNodes = [1];
    const notEntry = [{ key: 'a' }];

    expect(() => new JsonNode('float', 1, at))
      .toThrow(FabrivalArgumentError);
    expect(() => new JsonNode('number', 1, null))
      .toThrow(FabrivalArgumentError);
    expect(() => new JsonNode('array', null, at, notNodes))
      .toThrow(FabrivalArgumentError);
    expect(() => new JsonNode('object', null, at, [], notEntry))
      .toThrow(FabrivalArgumentError);
    expect(() => new JsonEntry(1, at, one)).toThrow(FabrivalArgumentError);
    expect(() => new JsonEntry('a', at, 1)).toThrow(FabrivalArgumentError);
  });
});
