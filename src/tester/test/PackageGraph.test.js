import { PackageGraph } from 'fabrival-tester/lint/PackageGraph.js';

/**
 * Makes a graph from a plain object of dependency lists.
 *
 * @param {object} deps The dependencies, by package name.
 * @returns {PackageGraph} The graph.
 */
function graphOf(deps) {
  return new PackageGraph(new Map(Object.entries(deps)));
}

describe('constructor', () => {
  test('sorts the names and each package\'s dependencies', () => {
    const graph = graphOf({ b: ['c', 'a'], a: [], c: [] });

    expect(graph.names).toStrictEqual(['a', 'b', 'c']);
    expect(graph.depsOf('b')).toStrictEqual(['a', 'c']);
    expect(graph.edgeCount).toBe(2);
  });

  test('rejects a dependency on an unknown package', () => {
    expect(() => graphOf({ a: ['x'] })).toThrow(/unknown `x`/);
  });
});

describe('reduced()', () => {
  test('drops a dependency which another implies', () => {
    const graph = graphOf({ a: ['b', 'c'], b: ['c'], c: [] }).reduced();

    expect(graph.depsOf('a')).toStrictEqual(['b']);
    expect(graph.depsOf('b')).toStrictEqual(['c']);
    expect(graph.edgeCount).toBe(2);
  });

  test('drops one implied through a longer path', () => {
    const graph =
      graphOf({ a: ['b', 'd'], b: ['c'], c: ['d'], d: [] }).reduced();

    expect(graph.depsOf('a')).toStrictEqual(['b']);
  });

  test('keeps dependencies which no other implies', () => {
    const graph = graphOf({ a: ['b', 'c'], b: ['d'], c: ['d'], d: [] });

    expect(graph.reduced().depsOf('a')).toStrictEqual(['b', 'c']);
    expect(graph.reduced().edgeCount).toBe(graph.edgeCount);
  });

  test('leaves the original as it was', () => {
    const graph = graphOf({ a: ['b', 'c'], b: ['c'], c: [] });

    graph.reduced();
    expect(graph.depsOf('a')).toStrictEqual(['b', 'c']);
  });
});

describe('toDot()', () => {
  test('writes the header, the nodes, and the edges, in order', () => {
    const text = graphOf({ b: ['a'], a: [] }).toDot(['One.', '', 'Two.']);

    expect(text).toBe([
      '// One.',
      '//',
      '// Two.',
      '',
      'digraph packages {',
      '  rankdir = TB;',
      '  node [shape = box, fontname = "Helvetica", fontsize = 12];',
      '  edge [arrowsize = 0.7];',
      '',
      '  "a";',
      '  "b";',
      '',
      '  "b" -> "a";',
      '}',
      ''
    ].join('\n'));
  });

  test('depends only on the graph, not on the order given', () => {
    const one = graphOf({ a: ['c', 'b'], b: [], c: [] }).toDot([]);
    const two = graphOf({ c: [], b: [], a: ['b', 'c'] }).toDot([]);

    expect(one).toBe(two);
  });
});
