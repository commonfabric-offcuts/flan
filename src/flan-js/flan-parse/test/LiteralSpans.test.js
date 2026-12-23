import { FlanParser } from '@this/flan-parse';

/**
 * Gets every node of a program's AST, each before those inside it.
 *
 * @param {string} source The program, an expression.
 * @returns {Array<*>} The nodes, as pickles.
 */
const nodesOf = (source) => {
  const result = [];

  const visit = (/** @type {*} */ value) => {
    switch (value.typeName) {
      case 'array': {
        for (let i = 0; i < value.length; i++) {
          const element = value.getElseNull(i);

          if (element !== null) {
            visit(element);
          }
        }

        break;
      }

      case 'pickle': {
        result.push(value);
        visit(value.payload);
        break;
      }

      case 'record': {
        for (const member of value.values()) {
          visit(member);
        }

        break;
      }

      // no default
    }
  };

  visit(FlanParser.parseExpression(source));

  return result;
};

/**
 * Gets the text of a node's span.
 *
 * @param {string} source The program.
 * @param {*} node The node, as a pickle.
 * @returns {string} The text.
 */
const textOf = (source, node) => {
  const span  = node.payload.getElseNull('span');
  const start = Number(span.getElseNull('start').value);
  const end   = start + Number(span.getElseNull('length').value);

  // A span counts code points.
  return [...source].slice(start, end).join('');
};

/**
 * Gets the text of the span of each call in a program's AST which is a piece of
 * an array or record literal: one which makes an array or a record, or one
 * which joins those so far.
 *
 * @param {string} source The program, an expression.
 * @returns {Array<string>} The texts, each after the method's name.
 */
const pieceTexts = (source) => {
  const names  = new Set(['array', 'record', 'emptyArray', 'concat', 'overlay']);
  const result = [];

  for (const node of nodesOf(source)) {
    const name = node.payload.getElseNull?.('message')
      ?.payload.getElseNull('name')?.string;

    if (names.has(name)) {
      result.push(`${name}: ${textOf(source, node)}`);
    }
  }

  return result;
};

describe('the spans of a literal\'s pieces', () => {
  test.each`
    label                                | value
    ${'a name'}                          | ${'n'}
    ${'a name which goes on'}            | ${'n.x + 1'}
    ${'an operator after a literal'}     | ${'1 + 2'}
    ${'a sign'}                          | ${'-1 + 2'}
    ${'a character of two code units'}   | ${'"😀" + n'}
    ${'a `void` test of a literal'}      | ${'1?'}
    ${'a getter of a literal'}           | ${'"x".length'}
    ${'a conversion of a literal'}       | ${'1 as String'}
    ${'a condition'}                     | ${'true ? 1 : n'}
    ${'an operator after an array'}      | ${'[1] + n'}
    ${'a method of a record'}            | ${'{ a: 1 }.map(n)'}
    ${'a getter of a pickle'}            | ${'#a@1 {}.tag'}
    ${'a getter of a digits form'}       | ${'#0x[00].length'}
    ${'an expression in parentheses'}    | ${'(n + 1)'}
    ${'an operator after parentheses'}   | ${'(n) + 1'}
    ${'a value over lines'}              | ${'1\n  + 2'}
    ${'a value with a comment in it'}    | ${'[1] /* c */ .length'}
  `('ends an item where its value does: $label', ({ value }) => {
    for (const after of ['', ' ', ' /* c */ ', ' // c\n']) {
      expect(pieceTexts(`[n, hole, ${value}${after}, hole]`))
        .toContain(`array: ${value}`);
      expect(pieceTexts(`[...n, m, ${value}${after}]`))
        .toContain(`array: m, ${value}`);
      expect(pieceTexts(`{ ...n, a: ${value}${after}, ...n }`))
        .toContain(`record: a: ${value}`);
      expect(pieceTexts(`{ ...n, (m): ${value}${after}}`))
        .toContain(`record: (m): ${value}`);
    }
  });

  test('ends each call of a chain where its last piece does', () => {
    expect(pieceTexts('[n, hole * n + 1, 2 + 3 /* c */ , 4: n]'))
      .toStrictEqual([
        'concat: n, hole * n + 1, 2 + 3', 'array: n',
        'emptyArray: hole * n + 1', 'array: 2 + 3'
      ]);
    expect(pieceTexts('{ ...{ n: 1 }, a: 1 + 2 /* c */ , b: delete }'))
      .toStrictEqual([
        'overlay: ...{ n: 1 }, a: 1 + 2', 'record: a: 1 + 2'
      ]);
  });

  test.each`
    args                            | piece
    ${'1 /* c */, ...n'}            | ${'1'}
    ${'1 /* c */ , 2 // c\n, ...n'} | ${'1 /* c */ , 2'}
    ${'...n, "a" /* c */'}          | ${'"a"'}
    ${'(1) /* c */, ...n'}          | ${'(1)'}
  `('ends a call\'s arguments where its last one does: $args', ({ args, piece }) => {
    const source   = `f(${args})`;
    const literals = nodesOf(source).filter((node) =>
      (node.payload.getElseNull?.('value')?.length > 0)
        && (node.payload.getElseNull('span') !== null));

    expect(literals.map((node) => textOf(source, node)))
      .toStrictEqual([piece]);
  });

  test.each`
    source
    ${'{ : /* c */ ?abc }'}
    ${'{ :\n?abc }'}
    ${'f(: /* c */ ?abc)'}
    ${'f(:?abc /* c */ )'}
  `('begins an optional shorthand at its `?`: $source', ({ source }) => {
    const blocks = nodesOf(source).filter((node) =>
      (node.tag.string === 'core.flan.ast.Block@1'));

    expect(blocks.map((node) => textOf(source, node)))
      .toStrictEqual(['?abc']);
  });

  test.each`
    payload        | text
    ${'([(1)])'}   | ${'[(1)]'}
    ${'({a:(1)})'} | ${'{a:(1)}'}
  `('gives a literal payload with a part in it its own text: $payload', ({ payload, text }) => {
    const source = `#T@1${payload}`;
    const texts  = nodesOf(source)
      .filter((node) => node.tag.string === 'core.flan.ast.Literal@1')
      .map((node) => textOf(source, node));

    expect(texts).toStrictEqual(['T@1', text]);
  });

  test.each`
    payload                      | text
    ${'(1)'}                     | ${'1'}
    ${'( [1, 2] )'}              | ${'[1, 2]'}
    ${'(( /* c */ 1 /* d */ ))'} | ${'1'}
    ${'(x)'}                     | ${'x'}
    ${'( 1 + 2 )'}               | ${'1 + 2'}
    ${' [1, 2]'}                 | ${'[1, 2]'}
    ${' { a: (x) }'}             | ${'{ a: (x) }'}
  `('gives the payload `$payload` of a computed tag its own text', ({ payload, text }) => {
    const source = `#(@T@1)${payload}`;
    const node   = /** @type {*} */ (FlanParser.parseExpression(source));
    const span   = node.message.payload.getElseNull('args')
      .getElseNull(1).payload.getElseNull('span');
    const start  = Number(span.getElseNull('start').value);
    const length = Number(span.getElseNull('length').value);

    expect(source.slice(start, start + length)).toBe(text);
  });

  test('ends one after an indexed entry\'s value', () => {
    const source = '[n, 0: 1 + 2 /* c */ , (n): ?1.x /* c */ , 2: hole]';
    const node   = /** @type {*} */ (FlanParser.parseExpression(source));
    const texts  = [];

    for (let call = node; call?.span; call = call.target) {
      texts.push(source.slice(
        call.span.start, call.span.start + call.span.length));
    }

    expect(texts).toStrictEqual([
      source, '[n, 0: 1 + 2 /* c */ , (n): ?1.x'.slice(1), 'n, 0: 1 + 2', 'n'
    ]);
  });
});
