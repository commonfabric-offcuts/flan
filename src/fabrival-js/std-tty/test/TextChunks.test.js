import { TextBatcher } from '@this/output';

import { TextChunks } from '#p/TextChunks';

describe('TextChunks', () => {
  test('gives the empty string when nothing was added', () => {
    expect(new TextChunks().text()).toBe('');
  });

  test('gives the pieces joined, in order, with small chunks', () => {
    const chunks = new TextChunks(4);
    const pieces = ['a', 'bc', 'def', '', 'g', 'hijkl', 'm', 'nop'];

    for (const p of pieces) {
      chunks.add(p);
    }

    expect(chunks.text()).toBe(pieces.join(''));
  });

  test('gives the same text however long the chunks are', () => {
    const pieces = [];

    for (let i = 0; i < 1000; i++) {
      pieces.push(`<${i}>`, 'x'.repeat(i % 7), '\n');
    }

    const expected = pieces.join('');

    for (const length of [1, 2, 3, 10, 100, 10_000, 1_000_000]) {
      const chunks = new TextChunks(length);

      for (const p of pieces) {
        chunks.add(p);
      }

      expect(chunks.text()).toBe(expected);
    }
  });

  test('gives back a lone piece as it is, short or long', () => {
    const short = 'xyz';
    const long  = 'q'.repeat(100);

    const one = new TextChunks(10);
    one.add(short);
    expect(one.text()).toBe(short);

    const two = new TextChunks(10);
    two.add(long);
    expect(two.text()).toBe(long);
  });

  test('keeps a long piece between short ones in order', () => {
    const chunks = new TextChunks(10);

    chunks.add('ab');
    chunks.add('L'.repeat(25));
    chunks.add('cd');

    expect(chunks.text()).toBe(`ab${'L'.repeat(25)}cd`);
  });

  test('can give the text more than once, with more added between', () => {
    const chunks = new TextChunks(3);

    chunks.add('ab');
    expect(chunks.text()).toBe('ab');
    chunks.add('cdef');
    chunks.add('g');
    expect(chunks.text()).toBe('abcdefg');
  });

  test('joins at the batch length by default', () => {
    expect(TextChunks.DEFAULT_CHUNK_LENGTH).toBe(TextBatcher.DEFAULT_LENGTH);
  });
});
