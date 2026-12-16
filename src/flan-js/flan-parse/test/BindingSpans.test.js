import { FlanParser } from '@this/flan-parse';

/**
 * Gets the text a node's span covers in a source.
 *
 * @param {string} source The source.
 * @param {*} node The node.
 * @returns {?string} The text, or `null` if the node has no span.
 */
const textOf = (source, node) => {
  const span = node.span;

  return (span === null)
    ? null
    : source.slice(span.start, span.start + span.length);
};

describe('the spans of a parse\'s bindings', () => {
  test('a parameter\'s covers its whole form, without `unused` or its doc', () => {
    const source = 'fn (a, unused ?b, ...c, k: ?v, :w, ...: r) => [a, c, v, w, r]';
    const node   = /** @type {*} */ (FlanParser.parseExpression(source));

    expect(node.params.map((/** @type {*} */ p) => textOf(source, p)))
      .toStrictEqual(['a', '?b', '...c', 'k: ?v', ':w', '...: r']);
  });

  test('a typed parameter\'s span includes its type, and the type\'s covers the name', () => {
    const source = 'fn (a :: Int, unused ?b :: String, ...c :: Any, k: ?v :: Int, :w :: Int, ...: r :: Rec) => [a, c, v, w, r]';
    const node   = /** @type {*} */ (FlanParser.parseExpression(source));

    expect(node.params.map((/** @type {*} */ p) => textOf(source, p)))
      .toStrictEqual([
        'a :: Int', '?b :: String', '...c :: Any', 'k: ?v :: Int',
        ':w :: Int', '...: r :: Rec'
      ]);
    expect(node.params.map((/** @type {*} */ p) => textOf(source, p.type)))
      .toStrictEqual(['Int', 'String', 'Any', 'Int', 'Int', 'Rec']);
  });

  test('a catch name\'s covers its name', () => {
    const source = 'try { 1 } catch (unused e) { 2 }';
    const node   = /** @type {*} */ (FlanParser.parseExpression(source));

    expect(textOf(source, node.catchParam)).toBe('e');
    expect(node.catchParam.unused).toBe(true);
  });

  test('a class\'s variable\'s covers its declaration', () => {
    const source = 'class C {\n  const ?x = 1\n  static let n = 0\n'
      + '  unused const u\n  class I {}\n  constructor() { u = 2 }\n'
      + '  public m() => [x, class.n, I]\n}';
    const node   = /** @type {*} */ (FlanParser.parseExpression(source));

    expect(node.instanceVars.map((/** @type {*} */ v) => textOf(source, v)))
      .toStrictEqual(['const ?x = 1', 'const u', 'class I {}']);
    expect(node.staticVars.map((/** @type {*} */ v) => textOf(source, v)))
      .toStrictEqual(['static let n = 0']);
  });

  test('a constructor\'s parameter named like an instance variable keeps its text\'s', () => {
    const source = 'class C { const x; constructor(x) {}; public m() => x }';
    const node   = /** @type {*} */ (FlanParser.parseExpression(source));
    const [p]    = node.instanceConstructor.params;

    expect(p.name).not.toBe('x');
    expect(textOf(source, p)).toBe('x');
  });
});
