import { BenchFigure } from 'fabrival-tester/bench/BenchFigure.js';

describe('parse()', () => {
  test('takes a writing or reading case\'s megabytes per second', () => {
    const f = BenchFigure.parse(
      'fval1-compact/records                 112      2.38e+6      11.8');

    expect([f?.name, f?.value, f?.unit])
      .toStrictEqual(['fval1-compact/records', 112, 'MB/s']);
  });

  test('takes a call case\'s nanoseconds per call', () => {
    const f = BenchFigure.parse(
      'hash-fid1-bytes/16MiB                     6.83e+6 ns/call');

    expect([f?.name, f?.value, f?.unit])
      .toStrictEqual(['hash-fid1-bytes/16MiB', 6.83e6, 'ns/call']);
  });

  test('takes a memory case\'s bytes per character, not its time', () => {
    const f = BenchFigure.parse(
      'hash-fid1-memory/bytes-16MiB                 0.0123 B/char      7.51 ms');

    expect([f?.name, f?.value, f?.unit])
      .toStrictEqual(['hash-fid1-memory/bytes-16MiB', 0.0123, 'B/char']);
  });

  test('takes a memory case\'s bytes per value, and its retained figure', () => {
    const peak = BenchFigure.parse(
      'fval1-read-memory/stream                       512 B/value      12.5 ms');
    const retained = BenchFigure.parse(
      'fval1-read-memory/stream/retained              256 B/value');

    expect([peak?.name, peak?.value, peak?.unit])
      .toStrictEqual(['fval1-read-memory/stream', 512, 'B/value']);
    expect([retained?.name, retained?.value, retained?.unit])
      .toStrictEqual(['fval1-read-memory/stream/retained', 256, 'B/value']);
  });

  test('takes a memory case\'s bytes per element', () => {
    const f = BenchFigure.parse(
      'fval1-element-memory/integer/retained         56.0 B/element');

    expect([f?.name, f?.value, f?.unit]).toStrictEqual(
      ['fval1-element-memory/integer/retained', 56, 'B/element']);
  });

  test.each`
    line
    ${'case                                  MB/s  values/s    ms/doc'}
    ${'json-compact/binary                      (skipped: JSON has no form for its bytes, hashes, and integers)'}
    ${'sha256-noble-digest                      (skipped: not available here)'}
    ${'fvj1/records                     (cannot write: too deep)'}
    ${''}
  `('gives nothing for a line with no figure: $line', ({ line }) => {
    expect(BenchFigure.parse(line)).toBeNull();
  });
});

describe('constructor', () => {
  test.each`
    args
    ${['', 1, 'MB/s']}
    ${['a', NaN, 'MB/s']}
    ${['a', Infinity, 'MB/s']}
    ${['a', 1, '']}
  `('throws for $args', ({ args }) => {
    expect(() => new BenchFigure(args[0], args[1], args[2])).toThrow();
  });
});
