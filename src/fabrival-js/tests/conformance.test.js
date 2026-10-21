// Plumbing check: the conformance cases reach the unit tests, both under Node
// and in the browser bundle. BL-005 replaces this with tests that run the
// cases through the library.

import { ConformanceUtil } from 'fabrival-tester/conformance/ConformanceUtil.js';
import { CONFORMANCE_FILES } from 'fabrival-tester/conformance/generated/files.js';


describe('conformance cases', () => {
  test('are present and parse', () => {
    const files = ConformanceUtil.parseAll(CONFORMANCE_FILES);
    const kinds = new Set(files.map((f) => f.kind));

    expect(files.length).toBeGreaterThan(10);
    expect([...kinds].sort()).toStrictEqual(['access', 'conversion', 'reject', 'round-trip']);
  });
});
