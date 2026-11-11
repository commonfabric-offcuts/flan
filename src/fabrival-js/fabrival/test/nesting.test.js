/**
 * Checks the limit on nesting, `BaseFabricValue.MAX_DEPTH`, on every path
 * that visits a value or a text level by level: each reader, each writer,
 * hashing, equality, and Flan's parsing and evaluation. Each path is checked
 * at a lowered limit (a value or text at the limit works, and one level more
 * is refused, located for a reader), and at the real limit, so that the
 * engine's stack is proven to hold a value of the limit's depth wherever the
 * tests run (Node and Chromium). And each path's backstop, which turns the
 * engine's stack overflow into a project error, is exercised by calling the
 * path with little of the stack left.
 */

import {
  BaseFabricValue, DebugStringifier, Environment, Expression, Fabrival,
  FabricArray, FabricBytes, FabricInstance, FabricInteger, FabricKeyPair,
  FabricNull, FabricRecord, FabricSymbol, FabrivalRuntimeError,
  FabrivalSyntaxError, Fval1Parser, Fval1Stringifier, Fvj1Parser,
  Fvj1Stringifier, JsonParser, JsoncParser, JsonStringifier
} from '@this/fabrival';

/** @type {number} The real limit. */
const MAX = 1024;

/** @type {number} The lowered limit most of the checks use. */
const LOW = 3;

const rep = (s, n) => s.repeat(n);

/**
 * Makes a value nested to a given depth, of a given shape.
 *
 * @param {string} shape The shape: `arrays`, `records`, `alternating`,
 *   `instances` (each the payload of the next), `slashRecords` (records
 *   whose keys begin with `/`, which FVJ1 writes escaped), `holes` (arrays
 *   with a run of holes beside each element), or `keyPair` (arrays, with a
 *   key pair, written in the primitive form, inside the deepest).
 * @param {number} depth The depth.
 * @returns {BaseFabricValue} The value.
 */
function nested(shape, depth) {
  const tag = new FabricSymbol('T@1');

  /** @type {BaseFabricValue} */
  let v = (shape === 'keyPair')
    ? new FabricKeyPair('A', new FabricBytes(new Uint8Array([1])),
      new FabricBytes(new Uint8Array([2])))
    : FabricInteger.from(1);

  for (let i = 0; i < depth; i++) {
    switch (shape) {
      case 'arrays':
      case 'keyPair': {
        v = new FabricArray([v]);
        break;
      }

      case 'records': {
        v = new FabricRecord([['a', v]]);
        break;
      }

      case 'alternating': {
        v = (i % 2) ? new FabricRecord([['a', v]]) : new FabricArray([v]);
        break;
      }

      case 'instances': {
        v = new FabricInstance(tag, v);
        break;
      }

      case 'slashRecords': {
        v = new FabricRecord([['/a', v], ['b', FabricNull.INSTANCE]]);
        break;
      }

      case 'holes': {
        const elements = [];
        elements[3] = v;
        v = new FabricArray(elements);
        break;
      }
    }
  }

  return v;
}

/**
 * Gets the error a function throws.
 *
 * @param {() => *} fn The function.
 * @returns {*} What it throws.
 */
function thrownBy(fn) {
  try {
    fn();
  } catch (e) {
    return e;
  }

  throw new Error('Nothing thrown.');
}

/**
 * Checks that a message ends as given.
 *
 * @param {string} message The message.
 * @param {string} ending The ending.
 */
function expectEnding(message, ending) {
  expect(message.slice(-ending.length)).toBe(ending);
}

/**
 * Checks that a function throws the syntax error for nesting past a limit,
 * located at the given column of the first line.
 *
 * @param {() => *} fn The function.
 * @param {number} max The limit.
 * @param {number} column The column.
 */
function expectRefusedAt(fn, max, column) {
  const e = thrownBy(fn);

  expect(e).toBeInstanceOf(FabrivalSyntaxError);
  expect(e.message).toBe(`1:${column}: Nesting too deep: more than ${max} levels.`);
}

/**
 * @type {Array<{ name: string, read: (text: string) => BaseFabricValue,
 *   text: (n: number) => string, column: ?(n: number) => number,
 *   far?: (max: number) => number }>} The readers' cases: each a text
 *   nested `n` levels deep, the column of the token that opens the `n`th
 *   level (`null` for minimal errors, which are not located), and, for a
 *   text far past the limit, the level past which its opener is refused if
 *   that is not the limit (for FVJ1, whose JSON is read to as deep as any
 *   value within the limit needs before the value's levels are counted).
 */
const READ_CASES = [
  {
    name:   'FVAL1 arrays',
    read:   (t) => Fval1Parser.parseOne(t),
    text:   (n) => rep('[', n) + rep(']', n),
    column: (n) => n
  },
  {
    name:   'FVAL1 records',
    read:   (t) => Fval1Parser.parseOne(t),
    text:   (n) => rep('{a:', n) + '1' + rep('}', n),
    column: (n) => (3 * (n - 1)) + 1
  },
  {
    name:   'FVAL1 instances, payload in parentheses',
    read:   (t) => Fval1Parser.parseOne(t),
    text:   (n) => rep('#T@1(', n) + '1' + rep(')', n),
    column: (n) => (5 * (n - 1)) + 1
  },
  {
    name:   'FVAL1 records, minimal errors',
    read:   (t) => Fval1Parser.parseOne(t, null, { errors: 'minimal' }),
    text:   (n) => rep('{a:', n) + '1' + rep('}', n),
    column: null
  },
  {
    name:   'JSON arrays',
    read:   (t) => JsonParser.parseOne(t),
    text:   (n) => rep('[', n) + rep(']', n),
    column: (n) => n
  },
  {
    name:   'JSON objects',
    read:   (t) => JsonParser.parseOne(t),
    text:   (n) => rep('{"a":', n) + '1' + rep('}', n),
    column: (n) => (5 * (n - 1)) + 1
  },
  {
    name:   'JSONC arrays',
    read:   (t) => JsoncParser.parseOne(t),
    text:   (n) => rep('[ /*c*/', n) + rep(']', n),
    column: (n) => (7 * (n - 1)) + 1
  },
  {
    name:   'FVJ1 arrays',
    read:   (t) => Fvj1Parser.parseOne(t),
    text:   (n) => 'fvj1:' + rep('[', n) + rep(']', n),
    column: (n) => 5 + n,
    far:    (max) => (2 * max) + 2
  },
  {
    name:   'FVJ1 objects',
    read:   (t) => Fvj1Parser.parseOne(t),
    text:   (n) => 'fvj1:' + rep('{"a":', n) + '1' + rep('}', n),
    column: (n) => 5 + (5 * (n - 1)) + 1,
    far:    (max) => (2 * max) + 2
  },
  {
    name:   'FVJ1 instances',
    read:   (t) => Fvj1Parser.parseOne(t),
    text:   (n) => 'fvj1:' + rep('{"/T@1":', n) + '1' + rep('}', n),
    column: (n) => 5 + (8 * (n - 1)) + 1,
    far:    (max) => (2 * max) + 2
  },
  {
    name:   'FVJ1 records in `/object`',
    read:   (t) => Fvj1Parser.parseOne(t),
    text:   (n) => 'fvj1:' + rep('{"/object":{"/a":', n) + '1' + rep('}}', n),
    column: (n) => 5 + (17 * (n - 1)) + 1,
    far:    (max) => max + 1
  },
  {
    name:   'FVJ1 arrays in `/quote`',
    read:   (t) => Fvj1Parser.parseOne(t),
    text:   (n) => 'fvj1:{"/quote":' + rep('[', n) + rep(']', n) + '}',
    column: (n) => 15 + n,
    far:    (max) => (2 * max) + 1
  }
];

beforeAll(async () => {
  await Fabrival.init();
});

describe('reading', () => {
  describe.each(READ_CASES)('$name', ({ read, text, column, far = (max) => max }) => {
    test('reads a text at the limit, and refuses one level past it, at its opener', () => {
      BaseFabricValue._testing_withMaxDepth(LOW, () => {
        expect(read(text(LOW)).depth).toBe(LOW);

        if (column === null) {
          const e = thrownBy(() => read(text(LOW + 1)));
          expect(e).toBeInstanceOf(FabrivalSyntaxError);
          expect(e.message).toBe(`Nesting too deep: more than ${LOW} levels.`);
        } else {
          expectRefusedAt(() => read(text(LOW + 1)), LOW, column(LOW + 1));
        }
      });
    });

    test('reads a text at the real limit', () => {
      expect(read(text(MAX)).depth).toBe(MAX);
    });

    test('refuses a text one level past the real limit, at the opener past the limit', () => {
      const e = thrownBy(() => read(text(MAX + 1)));

      expect(e).toBeInstanceOf(FabrivalSyntaxError);
      expectEnding(e.message, `Nesting too deep: more than ${MAX} levels.`);

      if (column !== null) {
        expect(e.column).toBe(column(MAX + 1));
      }
    });

    test('refuses a text far past the real limit', () => {
      // FVJ1's JSON is read to twice the limit and two more before its
      // value's levels are counted, so for it this is where it is refused.
      const e = thrownBy(() => read(text(50_000)));

      expect(e).toBeInstanceOf(FabrivalSyntaxError);
      expectEnding(e.message, `Nesting too deep: more than ${MAX} levels.`);

      if (column !== null) {
        expect(e.column).toBe(column(far(MAX) + 1));
      }
    });
  });

  describe('levels close as they are left', () => {
    // Each element at the limit, after others that were: the levels of each
    // are closed before the next opens.
    const siblings = (one) => rep(`${one},`, 5) + one;

    test.each`
    name                       | read                                 | text
    ${'FVAL1'}                 | ${(t) => Fval1Parser.parseOne(t)}    | ${'[' + siblings('{a:[#T@1(1)]}') + ']'}
    ${'FVAL1 primitive forms'} | ${(t) => Fval1Parser.parseOne(t)}    | ${'[' + siblings('[##integer(##integer(1))]') + ']'}
    ${'JSON'}                  | ${(t) => JsonParser.parseOne(t)}     | ${'[' + siblings('{"a":[{"b":1}]}') + ']'}
    ${'FVJ1'}                  | ${(t) => Fvj1Parser.parseOne(t)}     | ${'fvj1:[' + siblings('{"/T@1":[{"/object":{"/b":1}}]}') + ']'}
    ${'Flan'}                  | ${(t) => Expression.parse(t).evaluate(Environment.EMPTY)} | ${'[' + siblings('(([1]))') + ']'}
    `('$name', ({ read, text }) => {
      BaseFabricValue._testing_withMaxDepth(LOW + 1, () => {
        expect(read(text).depth).toBeLessThanOrEqual(LOW + 1);
      });
    });
  });

  describe('FVAL1 primitive forms', () => {
    const keyPair = '##keyPair { algorithm: "A", publicKey: [: 0x 01 :], privateKey: [: 0x 02 :] }';

    test('reads a primitive form in the deepest container, with its payload past the limit', () => {
      BaseFabricValue._testing_withMaxDepth(LOW, () => {
        for (const form of [keyPair, keyPair.replace('##keyPair ', '##keyPair(') + ')',
          '##epochDay(1)', '##integer(1)']) {
          const value = Fval1Parser.parseOne(rep('[', LOW) + form + rep(']', LOW));
          expect(value.depth).toBe(LOW);
        }
      });
    });

    test('refuses a primitive form inside a payload past the limit, at its `##`', () => {
      BaseFabricValue._testing_withMaxDepth(LOW, () => {
        expectRefusedAt(
          () => Fval1Parser.parseOne(rep('[', LOW) + '##integer(##integer(1))' + rep(']', LOW)),
          LOW, LOW + 11);
      });
    });

    test('refuses a container inside a payload past the limit, at its opener', () => {
      BaseFabricValue._testing_withMaxDepth(LOW, () => {
        expectRefusedAt(
          () => Fval1Parser.parseOne(rep('[', LOW) + '##keyPair { algorithm: [1] }' + rep(']', LOW)),
          LOW, LOW + 24);
      });
    });

    test('reads a chain of primitive forms each the payload of the next, to one more than the limit', () => {
      const chain = (n) => rep('##integer(', n) + '1' + rep(')', n);

      BaseFabricValue._testing_withMaxDepth(LOW, () => {
        const value = Fval1Parser.parseOne(chain(LOW + 1));
        expect(value.equals(FabricInteger.from(1))).toBe(true);
        expectRefusedAt(() => Fval1Parser.parseOne(chain(LOW + 2)), LOW,
          (10 * (LOW + 1)) + 1);
      });

      expect(Fval1Parser.parseOne(chain(MAX + 1)).equals(FabricInteger.from(1)))
        .toBe(true);
      expect(() => Fval1Parser.parseOne(chain(MAX + 2)))
        .toThrow(FabrivalSyntaxError);
    });

    test('counts an instance and its bracketed payload as two levels', () => {
      BaseFabricValue._testing_withMaxDepth(4, () => {
        expect(Fval1Parser.parseOne('#T@1 [#T@1 [1]]').depth).toBe(4);
        expectRefusedAt(() => Fval1Parser.parseOne('#T@1 [#T@1 [[1]]]'), 4, 13);
      });
    });
  });

  describe('FVJ1, whose JSON nests deeper than its value', () => {
    test('reads a value whose JSON is twice as deep, and two more', () => {
      const text = 'fvj1:{"/object":{"/a":{"/object":{"/b":'
        + '{"/KeyPair@1":{"algorithm":"A","privateKey":"Ag","publicKey":"AQ"}}}}}}';

      BaseFabricValue._testing_withMaxDepth(2, () => {
        expect(Fvj1Parser.parseOne(text).depth).toBe(2);
      });
    });

    test('refuses JSON deeper than any value within the limit needs, at its opener', () => {
      BaseFabricValue._testing_withMaxDepth(2, () => {
        // Six levels of JSON at most; the seventh `{` is refused, as the
        // JSON reader reads it.
        const text = 'fvj1:' + rep('{"/hole":', 7) + '1' + rep('}', 7);
        expectRefusedAt(() => Fvj1Parser.parseOne(text), 2, 5 + (9 * 6) + 1);
      });
    });
  });
});

/**
 * @type {Array<{ name: string, write: (value: BaseFabricValue) => *,
 *   read: ?(text: string) => BaseFabricValue, shapes: Array<string> }>}
 *   The writers' cases: each writer, with the reader of its text if it has
 *   one, and the shapes of value it can write.
 */
const WRITE_CASES = [
  {
    name:   'FVAL1, simple indented',
    write:  (v) => Fval1Stringifier.stringify(v),
    read:   (t) => Fval1Parser.parseOne(t),
    shapes: ['arrays', 'records', 'alternating', 'instances', 'holes', 'keyPair']
  },
  {
    name:   'FVAL1, compact',
    write:  (v) => Fval1Stringifier.stringify(v, Fval1Stringifier.COMPACT),
    read:   (t) => Fval1Parser.parseOne(t),
    shapes: ['arrays', 'records', 'alternating', 'instances', 'holes', 'keyPair']
  },
  {
    name:   'FVAL1, as spans',
    write:  (v) => Fval1Stringifier.spans(v).map((s) => s.text).join(''),
    read:   (t) => Fval1Parser.parseOne(t),
    shapes: ['arrays', 'records', 'instances']
  },
  {
    name:   'FVJ1',
    write:  (v) => Fvj1Stringifier.stringify(v),
    read:   (t) => Fvj1Parser.parseOne(t),
    shapes: ['arrays', 'records', 'alternating', 'instances', 'slashRecords', 'holes', 'keyPair']
  },
  {
    name:   '`debug`',
    write:  (v) => DebugStringifier.stringify(v),
    read:   null,
    shapes: ['arrays', 'records', 'instances']
  }
];

describe('writing, and reading back', () => {
  describe.each(WRITE_CASES)('$name', ({ write, read, shapes }) => {
    test.each(shapes)('writes %s at the real limit, and reads the text back', (shape) => {
      const value = nested(shape, MAX);
      const text  = write(value);

      expect(typeof text).toBe('string');

      if (read !== null) {
        expect(read(text).equals(value)).toBe(true);
      }
    });
  });

  test('JSON writes and reads back arrays and records of floats at the real limit', () => {
    let value = FabricNull.INSTANCE;

    for (let i = 0; i < MAX; i++) {
      value = (i % 2) ? new FabricRecord([['a', value]]) : new FabricArray([value]);
    }

    const forms = [JsonStringifier.SIMPLE_INDENTED, JsonStringifier.COMPACT];

    for (const form of forms) {
      const text = JsonStringifier.stringify(value, form);

      expect(JsonParser.parseOne(text).equals(value)).toBe(true);
    }
  });
});

describe('hashing and equality', () => {
  test.each(['arrays', 'records', 'alternating', 'instances', 'holes'])(
    'hash and compare %s at the real limit', (shape) => {
      const a = nested(shape, MAX);
      const b = nested(shape, MAX);

      expect(a.equals(b)).toBe(true);
      expect(a.hashUsing('fid1').equals(b.hashUsing('fid1'))).toBe(true);
      expect(a.hashUsing('fid1').equals(nested(shape, MAX - 1).hashUsing('fid1')))
        .toBe(false);
    });
});

describe('Flan', () => {
  const env = (value) => Environment.EMPTY.with('value', value);
  /**
   * Parses and evaluates a program, with `value` bound.
   *
   * @param {string} text The program.
   * @param {BaseFabricValue} [value] The value of `value`.
   * @returns {*} The result.
   */
  const run = (text, value = FabricInteger.from(1)) =>
    Expression.parse(text).evaluate(env(value));

  /**
   * @type {Array<{ name: string, text: (n: number) => string, levels: number,
   *   column: (n: number) => number }>} Each a program nested `n` times over,
   *   each time `levels` levels, and the column of the token that opens its
   *   deepest level.
   */
  const PROGRAM_CASES = [
    {
      name:   'parentheses',
      text:   (n) => rep('(', n) + 'value' + rep(')', n),
      levels: 1,
      column: (n) => n
    },
    {
      name:   'a literal of arrays',
      text:   (n) => rep('[', n) + rep(']', n),
      levels: 1,
      column: (n) => n
    },
    {
      name:   'constructions, each an element of the next',
      text:   (n) => rep('[(', n) + 'value' + rep(')]', n),
      levels: 2,
      column: (n) => 2 * n
    },
    {
      name:   'constructions, each a record value of the next',
      text:   (n) => rep('{a:(', n) + 'value' + rep(')}', n),
      levels: 2,
      column: (n) => 4 * n
    },
    {
      name:   'instances, each the payload of the next, in parentheses',
      text:   (n) => rep('#T@1((', n) + 'value' + rep('))', n),
      levels: 2,
      column: (n) => 6 * n
    }
  ];

  // Each program is made one level deeper by putting it in parentheses,
  // which moves its deepest opener one column on.
  describe.each(PROGRAM_CASES)('$name', ({ text, levels, column }) => {
    test('parses and evaluates a program at the limit, and refuses one level past it, at its opener', () => {
      BaseFabricValue._testing_withMaxDepth(2 * LOW, () => {
        const n = (2 * LOW) / levels;

        run(text(n));
        expectRefusedAt(
          () => Expression.parse(`(${text(n)})`), 2 * LOW, column(n) + 1);
      });
    });

    test('parses and evaluates a program at the real limit, and refuses one level past it', () => {
      const n = MAX / levels;

      run(text(n));
      expectRefusedAt(
        () => Expression.parse(`(${text(n)})`), MAX, column(n) + 1);
    });
  });

  test('locates the opener past the limit', () => {
    BaseFabricValue._testing_withMaxDepth(LOW, () => {
      expectRefusedAt(() => Expression.parse('((((value))))'), LOW, LOW + 1);
      expectRefusedAt(() => Expression.parse('[([(value)])]'), LOW, LOW + 1);
      expectRefusedAt(() => Expression.parse('[[[[1]]]]'), LOW, LOW + 1);
      expectRefusedAt(() => Expression.parse('value.x([[[[1]]]])'), LOW, 12);
    });
  });

  test.each`
  where                  | text
  ${'an array element'}  | ${'[(value)]'}
  ${'a record value'}    | ${'{ a: (value) }'}
  ${'an instance payload'} | ${'#T@1((value))'}
  `('refuses a construction past the limit as a runtime error, with $where', ({ text }) => {
    BaseFabricValue._testing_withMaxDepth(LOW, () => {
      expect(run(text, nested('arrays', LOW - 1)).depth).toBe(LOW);

      const e = thrownBy(() => run(text, nested('arrays', LOW)));
      expect(e).toBeInstanceOf(FabrivalRuntimeError);
      expect(e.message).toBe(`Nesting too deep: more than ${LOW} levels.`);
    });
  });

  test('builds a value at the real limit around a variable, and refuses one past it', () => {
    expect(run('[(value)]', nested('arrays', MAX - 1)).depth).toBe(MAX);
    expect(() => run('[(value)]', nested('arrays', MAX)))
      .toThrow(`Nesting too deep: more than ${MAX} levels.`);
  });

  test('reaches the bottom of a value at the real limit with a chain of steps', () => {
    expect(run('value' + rep('[0]', MAX), nested('arrays', MAX)).value).toBe(1n);
    expect(run('value' + rep('.payload', MAX), nested('instances', MAX)).value)
      .toBe(1n);
  });

  test('hashes a value at the real limit', () => {
    expect(run('value.hash', nested('records', MAX)).typeName).toBe('hash');
  });
});

describe('the backstop against the engine\'s stack overflow', () => {
  // With the limit raised far past what the engine's stack holds, each path
  // runs out of stack, as it would within the limit for a caller that left
  // it too little; and each entry point turns the overflow into a project
  // error of its own.
  const DEEP = 200_000;
  const RAISED = 10 * DEEP;

  const deepText = rep('[', DEEP) + rep(']', DEEP);

  /**
   * @type {Array<[string, () => *, Function]>} The entry points: each with
   *   what calls it on something too deep for the stack, and the class of
   *   error its backstop throws.
   */
  const ENTRY_POINTS = [
    ['FVAL1 reading', () => Fval1Parser.parseOne(deepText), FabrivalSyntaxError],
    ['FVJ1 reading', () => Fvj1Parser.parseOne(`fvj1:${deepText}`), FabrivalSyntaxError],
    ['JSON reading', () => JsonParser.parseOne(deepText), FabrivalSyntaxError],
    ['Flan parsing', () => Expression.parse(deepText), FabrivalSyntaxError],
    ['FVAL1 writing', () => Fval1Stringifier.stringify(nested('arrays', DEEP)), FabrivalRuntimeError],
    ['FVJ1 writing', () => Fvj1Stringifier.stringify(nested('arrays', DEEP)), FabrivalRuntimeError],
    ['JSON writing', () => JsonStringifier.stringify(nested('arrays', DEEP)), FabrivalRuntimeError],
    ['`debug` writing', () => DebugStringifier.stringify(nested('arrays', DEEP)), FabrivalRuntimeError],
    ['hashing', () => nested('arrays', DEEP).hashUsing('fid1'), FabrivalRuntimeError],
    ['equality', () => nested('arrays', DEEP).equals(nested('arrays', DEEP)), FabrivalRuntimeError]
  ];

  test.each(ENTRY_POINTS)('%s turns an overflow into a project error', (name_unused, fn, errorClass) => {
    const e = thrownBy(() => BaseFabricValue._testing_withMaxDepth(RAISED, fn));

    expect(e).toBeInstanceOf(errorClass);
    expectEnding(e.message, 'Nesting too deep: the call stack ran out.');
  });

  test('a reader\'s backstop error is located where the reader ran out of stack', () => {
    const e = thrownBy(() => BaseFabricValue._testing_withMaxDepth(
      RAISED, () => Fval1Parser.parseOne(deepText)));

    expect(e.line).toBe(1);
    expect(e.column).toBeGreaterThan(MAX);
    expect(e.column).toBeLessThan(DEEP);
  });

  test('Flan evaluation turns an overflow into a project error', () => {
    // A program that parses with all of the stack, evaluated with less of
    // it, from inside a recursion that takes more and more.
    const atDepth = (depth, fn) =>
      ((depth === 0) ? fn() : atDepth(depth - 1, fn));
    const program = BaseFabricValue._testing_withMaxDepth(RAISED,
      () => Expression.parse(rep('[(', 600) + '1' + rep(')]', 600)));

    BaseFabricValue._testing_withMaxDepth(RAISED, () => {
      for (let depth = 0; ; depth += 200) {
        let reached = false;
        const e = thrownBy(() => {
          atDepth(depth, () => {
            reached = true;
            program.evaluate(Environment.EMPTY);
          });
          throw new Error('Evaluated.');
        });

        if (e.message !== 'Evaluated.') {
          expect(reached).toBe(true);
          expect(e).toBeInstanceOf(FabrivalRuntimeError);
          expect(e.message).toBe('Nesting too deep: the call stack ran out.');
          return;
        }
      }
    });
  });
});
