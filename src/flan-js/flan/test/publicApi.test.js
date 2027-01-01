/**
 * Checks what `@this/flan`, whose exports are the library's public API, exports
 * of the other packages.
 */

import { FabricPickle } from '@this/data-model';
import * as flan from '@this/flan';
import * as flanAst from '@this/flan-ast';

describe('the public API', () => {
  test('has every class of Flan AST node', () => {
    // The other exports of `@this/flan-ast` are not classes of values.
    const nodeNames = Object.entries(flanAst)
      .filter(([, value]) => value.prototype instanceof FabricPickle)
      .map(([name]) => name);
    const missing   = nodeNames.filter((name) => flan[name] !== flanAst[name]);

    expect(nodeNames).toContain('Program');
    expect(missing).toStrictEqual([]);
  });
});
