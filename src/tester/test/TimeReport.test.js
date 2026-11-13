import { TimeReport } from 'fabrival-tester/bench/TimeReport.js';

/** macOS's `/usr/bin/time -l` report, as it writes it. */
const DARWIN_TEXT = `        0.85 real         0.94 user         0.05 sys
           140394496  maximum resident set size
                   0  average shared memory size
                   0  average unshared data size
                   0  average unshared stack size
                8731  page reclaims
                   1  page faults
                   0  swaps
                   0  block input operations
                   0  block output operations
                   0  messages sent
                   0  messages received
                   0  signals received
                   1  voluntary context switches
                 391  involuntary context switches
          9244976551  instructions retired
          3106647017  cycles elapsed
           120885312  peak memory footprint
`;

/** GNU `time -v`'s report, as it writes it. */
const LINUX_TEXT = `\tCommand being timed: "node fvi.js"
\tUser time (seconds): 0.94
\tSystem time (seconds): 0.05
\tPercent of CPU this job got: 110%
\tElapsed (wall clock) time (h:mm:ss or m:ss): 0:00.85
\tAverage shared text size (kbytes): 0
\tAverage unshared data size (kbytes): 0
\tAverage stack size (kbytes): 0
\tAverage total size (kbytes): 0
\tMaximum resident set size (kbytes): 137104
\tAverage resident set size (kbytes): 0
\tMajor (requiring I/O) page faults: 0
\tMinor (reclaiming a frame) page faults: 8731
\tVoluntary context switches: 1
\tInvoluntary context switches: 391
\tSwaps: 0
\tFile system inputs: 0
\tFile system outputs: 0
\tSocket messages sent: 0
\tSocket messages received: 0
\tSignals delivered: 0
\tPage size (bytes): 4096
\tExit status: 0
`;

describe('flagFor()', () => {
  test.each`
    platform     | expected
    ${'darwin'}  | ${'-l'}
    ${'linux'}   | ${'-v'}
    ${'freebsd'} | ${null}
    ${'win32'}   | ${null}
  `('gives $expected for $platform', ({ platform, expected }) => {
    expect(TimeReport.flagFor(platform)).toBe(expected);
  });
});

describe('parse()', () => {
  test('reads macOS\'s report, in bytes', () => {
    expect(TimeReport.parse(DARWIN_TEXT, 'darwin')?.maxRss).toBe(140394496);
  });

  test('reads GNU\'s report, in kilobytes', () => {
    expect(TimeReport.parse(LINUX_TEXT, 'linux')?.maxRss).toBe(137104 * 1024);
  });

  test('does not take one platform\'s report for the other\'s', () => {
    expect(TimeReport.parse(DARWIN_TEXT, 'linux')).toBeNull();
    expect(TimeReport.parse(LINUX_TEXT, 'darwin')).toBeNull();
  });

  test('gives no report for a platform it does not understand', () => {
    expect(TimeReport.parse(DARWIN_TEXT, 'freebsd')).toBeNull();
  });

  test('gives no report for text without the line', () => {
    expect(TimeReport.parse('', 'darwin')).toBeNull();
    expect(TimeReport.parse('Command terminated by signal 9\n', 'linux'))
      .toBeNull();
    expect(TimeReport.parse('        0.85 real\n', 'darwin')).toBeNull();
  });

  test('reads the line wherever it is in the text', () => {
    const text = 'fvi: some error\n           1179648  maximum resident '
      + 'set size\n';

    expect(TimeReport.parse(text, 'darwin')?.maxRss).toBe(1179648);
  });
});

describe('constructor', () => {
  test.each`
    maxRss
    ${-1}
    ${1.5}
    ${Number.NaN}
    ${'12'}
  `('throws for $maxRss', ({ maxRss }) => {
    expect(() => new TimeReport(maxRss)).toThrow();
  });
});
