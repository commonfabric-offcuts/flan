import { CharStream } from '@this/lexer';
import { chunkySource } from 'fabrival-tester/unit/chunkySource.js';

import { Base64UrlTokenizer } from '#p/Base64UrlTokenizer';

describe('Base64UrlTokenizer', () => {
  test('reads one run, with `-` and `_` as payload', () => {
    const stream = new CharStream('12-ab_cd ]');
    const b64    = new Base64UrlTokenizer(stream);

    expect(b64.next()).toMatchObject({ kind: 'base64url', value: '12-ab_cd' });
    expect(b64.next().isPunctuation(']')).toBe(true);
  });

  test('takes `+`, `/`, and `=` into the run, for topical errors', () => {
    const b64 = new Base64UrlTokenizer(new CharStream('AB+/== /C ]'));

    expect(b64.next()).toMatchObject({ kind: 'base64url', value: 'AB+/==' });
    expect(b64.next()).toMatchObject({ kind: 'base64url', value: '/C' });
    expect(b64.next().isPunctuation(']')).toBe(true);
  });

  test('ends a run at a comment', () => {
    const b64 = new Base64UrlTokenizer(
      new CharStream(chunkySource('AB/* c */CD// c\nE/F/*c*/]')));

    expect(b64.next()).toMatchObject({ kind: 'base64url', value: 'AB' });
    expect(b64.next()).toMatchObject({ kind: 'base64url', value: 'CD' });
    expect(b64.next()).toMatchObject({ kind: 'base64url', value: 'E/F' });
    expect(b64.next().isPunctuation(']')).toBe(true);
  });

  test('reads the whole runs the stream has buffered as one token, and leaves the rest', () => {
    const stream = new CharStream(' AQ-_ ID\r\n AB+C AQ== AQ]');
    const b64    = new Base64UrlTokenizer(stream);

    expect(b64.nextRuns())
      .toMatchObject({ kind: 'base64urlRuns', text: 'AQ-_ ID\r\n ' });
    expect(b64.nextRuns()).toBeNull();
    expect(b64.next()).toMatchObject({ kind: 'base64url', value: 'AB+C' });
    expect(b64.nextRuns()).toBeNull();
    expect(b64.next()).toMatchObject({ kind: 'base64url', value: 'AQ==' });
    // A run with no whitespace after it.
    expect(b64.nextRuns()).toBeNull();
    expect(b64.next()).toMatchObject({ kind: 'base64url', value: 'AQ' });
  });
});
