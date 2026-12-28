import {
  FabricArray, FabricBoolean, FabricFunction, FabricInt, FabricIota,
  FabricPickle, FabricRecord, FabricString, FabricSymbol, IotaFactory
} from '@this/data-model';
import { FlanArgError, FlanRuntimeError, ProblemCatalog } from '@this/error';
import { FabricError, FabricErrors } from '@this/std-core';

/**
 * Makes a pickle.
 *
 * @param {string} tag The tag.
 * @param {Array<[string, *]>} fields The payload's fields.
 * @returns {FabricPickle} The pickle.
 */
const pickle = (tag, fields) =>
  new FabricPickle(new FabricSymbol(tag), new FabricRecord(fields));

const SLICE_PROBLEM = pickle('core.problem.SliceEndBeforeStart@1',
  [['start', new FabricInt(3n)], ['end', new FabricInt(1n)]]);

const iotas = new IotaFactory();

describe('FabricError', () => {
  test('carries its problem, cause, and class', () => {
    const cause = new FabricError(iotas.makeIota(), SLICE_PROBLEM, null, []);
    const error = new FabricError(iotas.makeIota(),
      pickle('my.Oops@1', []), cause, []);

    expect(error.problem).toBe(error['_model_get problem']());
    expect(error.cause).toBe(cause);
    expect(error['_model_get cause']()).toBe(cause);
    expect(cause.cause).toBeNull();
    expect(error.className).toBe('Error');
    expect(error['_model_get class']()).toBe(FabricError.CLASS);
  });

  test('has the vat which its stack is of only if that is another', () => {
    const other = new IotaFactory();
    const own   = new FabricError(iotas.makeIota(), SLICE_PROBLEM, null, []);
    const error =
      new FabricError(iotas.makeIota(), SLICE_PROBLEM, null, [], other);

    expect(own.stackVat).toBeNull();
    expect(error.stackVat).toBe(other);
  });

  test('makes its stack from raw frames once, on first read', () => {
    const error = new FabricError(iotas.makeIota(), SLICE_PROBLEM, null, [
      { span: { path: 'q' }, name: 'm', builtIn: true },
      { span: { path: 'p', start: 3, length: 2 }, name: 'f', builtIn: false },
      { span: { start: 9 }, name: null, builtIn: false }
    ]);
    const stack = error.stack;

    expect(stack).toBeInstanceOf(FabricArray);
    expect(error.stack).toBe(stack);
    expect(stack.length).toBe(3);

    const [first, second, third] = [0, 1, 2].map(
      (i) => /** @type {FabricRecord} */ (stack.getElseNull(i)));

    expect(first.getElseNull('builtIn')).toBe(FabricBoolean.TRUE);
    expect(first.getElseNull('name')).toEqual(new FabricSymbol('m'));
    expect(second.getElseNull('builtIn')).toBeNull();
    expect(second.getElseNull('name')).toEqual(new FabricSymbol('f'));
    expect(second.getElseNull('span')).toEqual(new FabricRecord([
      ['length', new FabricInt(2n)], ['path', FabricString.from('p')],
      ['start', new FabricInt(3n)]
    ]));
    expect(third.getElseNull('name')).toBeNull();
  });

  test('keeps a stack given as a value', () => {
    const given = new FabricArray([]);
    const error = new FabricError(iotas.makeIota(), SLICE_PROBLEM, null, given);

    expect(error.stack).toBe(given);
  });

  test('has the built-ins\' frames which its stack begins with', () => {
    const inner   = { span: { path: 'q' }, name: 'm', builtIn: true };
    const program = { span: { path: 'p' }, name: 'f', builtIn: false };
    const framesOf = (/** @type {*} */ stack) => new FabricError(
      iotas.makeIota(), SLICE_PROBLEM, null, stack).builtInFrames;

    expect(framesOf([inner, inner, program, inner])).toEqual([inner, inner]);
    expect(framesOf([inner])).toEqual([inner]);
    expect(framesOf([program, inner])).toEqual([]);
    expect(framesOf([])).toEqual([]);
    expect(framesOf(new FabricArray([]))).toEqual([]);
  });

  test('has one carrier, with its message and first frame\'s span', () => {
    const error = new FabricError(iotas.makeIota(), SLICE_PROBLEM, null,
      [{ span: { path: 'p', start: 3, length: 2 }, name: null, builtIn: false }]);
    const carrier = error.carrier;

    expect(carrier).toBeInstanceOf(FlanRuntimeError);
    expect(error.carrier).toBe(carrier);
    expect(carrier.value).toBe(error);
    expect(carrier.catalogMessage).toBe('Slice end must not be less than its start (`3`); got `1`.');
    expect(carrier.span).toEqual({ path: 'p', start: 3, length: 2 });
  });

  test('takes its carrier\'s span from a stack given as a value', () => {
    const given = new FabricArray([new FabricRecord([
      ['span', new FabricRecord([['start', new FabricInt(4n)]])]
    ])]);
    const error = new FabricError(iotas.makeIota(),
      pickle('my.Oops@1', []), null, given);

    expect(error.carrier.span).toEqual({ start: 4 });
  });

  describe('`reportSpan`', () => {
    const builtIn = { span: { path: 'core:base' }, name: 'm', builtIn: true };
    const own     = { span: { start: 4 }, name: null, builtIn: false };

    test('is that of the first frame which is not built in', () => {
      const error = new FabricError(iotas.makeIota(), SLICE_PROBLEM, null,
        [builtIn, builtIn, own, { ...own, span: { start: 5 } }]);
      const given = new FabricError(iotas.makeIota(), SLICE_PROBLEM, null,
        error.stack);

      expect(error.reportSpan).toEqual({ start: 4 });
      expect(error.carrier.span).toEqual({ start: 4 });
      expect(given.reportSpan).toEqual({ start: 4 });
      expect(given.carrier.span).toEqual({ start: 4 });
    });

    test('is `null` with no such frame', () => {
      const error = new FabricError(iotas.makeIota(), SLICE_PROBLEM, null,
        [builtIn]);
      const given = new FabricError(iotas.makeIota(), SLICE_PROBLEM, null,
        error.stack);

      expect(error.reportSpan).toBeNull();
      expect(given.reportSpan).toBeNull();
      expect(new FabricError(iotas.makeIota(), SLICE_PROBLEM, null, [])
        .reportSpan).toBeNull();
    });

    test('is `null` for a problem whose message has its own location', () => {
      const error = new FabricError(iotas.makeIota(),
        pickle('core.problem.NotWellFormed@1', []), null, [own]);

      expect(error.reportSpan).toBeNull();
    });
  });

  test('throws for a problem which is not a pickle, and a bad cause', () => {
    // @ts-expect-error: Deliberately not a pickle.
    expect(() => new FabricError(iotas.makeIota(), 1, null, []))
      .toThrow(FlanArgError);
    expect(() => new FabricError(iotas.makeIota(), SLICE_PROBLEM,
      // @ts-expect-error: Deliberately not an error.
      SLICE_PROBLEM, [])).toThrow(FlanArgError);
  });

  describe('messageOf()', () => {
    test('renders a system problem from the catalog', () => {
      expect(FabricError.messageOf(SLICE_PROBLEM))
        .toBe('Slice end must not be less than its start (`3`); got `1`.');
    });

    test('renders any other pickle in compact `debug` form', () => {
      expect(FabricError.messageOf(
        pickle('my.Oops@1', [['x', new FabricInt(1n)]])))
        .toBe('#my.Oops@1{x:1}');
    });

    test('renders a system problem with a span fact from the catalog', () => {
      const span = new FabricRecord([['path', FabricString.from('p')],
        ['start', new FabricInt(3n)]]);

      expect(FabricError.messageOf(pickle('core.problem.UnboundVariable@1',
        [['reference', FabricString.from('x')], ['span', span]])))
        .toBe('Unbound variable: `x`.');
      expect(FabricError.messageOf(pickle('core.problem.UnboundVariable@1',
        [['reference', FabricString.from('x')], ['span', new FabricInt(1n)]])))
        .toBe('#core.problem.UnboundVariable@1{reference:"x",span:1}');
    });

    test('renders a system problem missing a fact in `debug` form', () => {
      expect(FabricError.messageOf(pickle('core.problem.SliceEndBeforeStart@1',
        [['start', new FabricInt(3n)]])))
        .toBe('#core.problem.SliceEndBeforeStart@1{start:3}');
    });

    test('renders in `debug` form a system problem whose message has nothing to show for a fact', () => {
      expect(FabricError.messageOf(pickle('core.problem.ArgCount@1', [
        ['actual', new FabricInt(2n)], ['callee', new FabricSymbol('method')],
        ['min', new FabricInt(1n)]
      ]))).toBe('#core.problem.ArgCount@1{actual:2,callee:@method,min:1}');
      expect(FabricError.messageOf(pickle('core.problem.PartWrongClass@1', [
        ['className', new FabricSymbol('Int')],
        ['expected', new FabricArray([new FabricSymbol('Boolean')])],
        ['part', FabricString.from('')]
      ]))).toBe('#core.problem.PartWrongClass@1{className:@Int,'
        + 'expected:[@Boolean],part:""}');
    });

    test('reads a `span` fact field by field, leaving out a field which is not of its form', () => {
      const messageWith = (span) => FabricError.messageOf(
        pickle('core.problem.NotAccepted@1', [
          ['className', new FabricSymbol('Int')], ['span', new FabricRecord(span)]
        ]));

      expect(messageWith([['path', FabricString.from('p')],
        ['start', new FabricInt(-1n)]]))
        .toBe('The value must be accepted by the guard made at `p`; got a'
          + ' value of class `Int`.');
      expect(messageWith([['path', new FabricInt(1n)],
        ['start', new FabricInt(3n)], ['length', FabricString.from('2')]]))
        .toBe('The value must be accepted by the guard made at `@3`; got a'
          + ' value of class `Int`.');
      expect(messageWith([['start', new FabricInt(2n ** 53n)]]))
        .toBe('The value must be accepted by the guard; got a value of class'
          + ' `Int`.');
    });
  });

  describe('messageOf() of every system problem, from any payload', () => {
    /**
     * @type {Array<string>} Words a symbol fact may be, among them each which
     * chooses a form of a message.
     */
    const WORDS = [
      'method', 'function', 'getter', 'bracket', 'call', 'slice', 'input',
      'output', 'reader', 'stream', 'stackOverflow', 'other', 'print',
      'keyword', 'start', 'end', 'break return', 'break break',
      'break continue', 'exit', 'pickle', 'hash', 'quantUnit', 'fval1',
      'get x', ''
    ];

    /**
     * Makes a field's fact, of its kind: for a text, one which marks where
     * the message shows it (`MnameM`); for a list, two such.
     *
     * @param {{ name: string, kind: string }} field The field.
     * @returns {*} The value.
     */
    const factOf = ({ name, kind }) => {
      const symbol = new FabricSymbol(`M${name}M`);
      const string = FabricString.from(`M${name}M`);
      const span   = new FabricRecord([['path', FabricString.from('p')],
        ['start', new FabricInt(1n)]]);

      switch (kind) {
        case 'int':     return new FabricInt(2n);
        case 'symbol':  return symbol;
        case 'string':  return string;
        case 'boolean': return FabricBoolean.TRUE;
        case 'span':    return span;
        case 'symbols': return new FabricArray([symbol, symbol]);
        default:        return new FabricArray([string, string]);
      }
    };

    /**
     * Makes the empty fact of a field's kind, or `null` for a kind which has
     * none.
     *
     * @param {string} kind The kind.
     * @returns {*} The value, or `null`.
     */
    const emptyOf = (kind) => {
      switch (kind) {
        case 'symbol':  return new FabricSymbol('');
        case 'string':  return FabricString.from('');
        case 'symbols':
        case 'strings': return new FabricArray([]);
        default:        return null;
      }
    };

    /**
     * Tells whether a message has a gap where a fact should be, outside its
     * backticks.
     *
     * @param {string} text The message.
     * @returns {boolean} `true` iff so.
     */
    const hasGap = (text) => {
      const bare = text.replace(/`[^`]*`/g, 'Q');

      return (text === '')
        || /\bnull\b|\bundefined\b|NaN|\[object|  |\s[.;:,]|\s$/.test(bare);
    };

    /**
     * Gets the fields whose marks a message shows outside its backticks, in
     * lower case, since a message may change a fact's case (a format's name
     * is written in capitals).
     *
     * @param {string} text The message.
     * @returns {Set<string>} The fields' names, in lower case.
     */
    const unquotedOf = (text) => {
      const result = new Set();

      text.split('`').forEach((part, i) => {
        if ((i % 2) === 0) {
          for (const [, name] of part.matchAll(/M([A-Za-z0-9]+)M/gi)) {
            result.add(name.toLowerCase());
          }
        }
      });

      return result;
    };

    test.each(ProblemCatalog.names())('renders `%s` with no gap, or in `debug` form', (name) => {
      const fields  = /** @type {ReadonlyArray<*>} */ (
        ProblemCatalog.fieldsOf(name));
      const base    = new Map(fields.map((f) => [f.name, factOf(f)]));
      const render  = (entries) => FabricError.messageOf(pickle(
        `core.problem.${name}@1`, [...entries.entries()]));
      const isDebug = (text) => text.startsWith(`#core.problem.${name}@1`);
      const changed = (field, value, from = base) => {
        const result = new Map(from);

        if (value === null) {
          result.delete(field);
        } else {
          result.set(field, value);
        }

        return result;
      };

      // Each field the message shows as it is, outside backticks, is one
      // which may not be empty, but for a syntax error's `path`, which the
      // message gives as the syntax error's own message does, empty or not,
      // before the line.
      const baseText = render(base);
      const unquoted = unquotedOf(baseText);

      expect(isDebug(baseText)).toBe(false);
      expect(hasGap(baseText)).toBe(false);
      for (const f of fields) {
        if (unquoted.has(f.name.toLowerCase()) && (emptyOf(f.kind) !== null)
            && !((name === 'NotWellFormed') && (f.name === 'path'))) {
          expect([name, f.name, f.filled]).toEqual([name, f.name, true]);
        }
      }

      /** @type {Array<Map<string, *>>} */
      const rendered = [changed('zzzExtra', new FabricInt(1n))];

      for (const f of fields) {
        const missing = changed(f.name, null);
        const wrong   = changed(f.name, (f.kind === 'int')
          ? FabricString.from('2')
          : new FabricInt(2n));
        const empty   = emptyOf(f.kind);

        if (f.opt) {
          rendered.push(missing);
        } else {
          expect(isDebug(render(missing))).toBe(true);
        }

        expect(isDebug(render(wrong))).toBe(true);

        if (empty !== null) {
          if (f.filled) {
            expect(isDebug(render(changed(f.name, empty)))).toBe(true);
          } else {
            rendered.push(changed(f.name, empty));
          }
        }

        if ((f.kind === 'symbols') || (f.kind === 'strings')) {
          const list = /** @type {FabricArray} */ (factOf(f));
          const one  = new FabricArray([list.getElseNull(0)]);

          rendered.push(changed(f.name, one));
        } else if (f.kind === 'symbol') {
          for (const word of WORDS) {
            const worded = changed(f.name, new FabricSymbol(word));

            rendered.push(worded);
            for (const g of fields) {
              if (g.opt && (g.name !== f.name)) {
                rendered.push(changed(g.name, null, worded));
              }
            }
          }
        }
      }

      for (const entries of rendered) {
        const text = render(entries);

        if (!isDebug(text) && hasGap(text)) {
          // A failure shows the payload and its message.
          expect([...entries.keys(), text]).toEqual([]);
        }
      }
    });
  });
});

describe('spans as values', () => {
  test('makes a span a record, each field absent where the span has none', () => {
    const value = FabricError.spanValueOf({ path: 'p', start: 3, length: 4 });

    expect(value).toStrictEqual(new FabricRecord([
      ['length', new FabricInt(4n)], ['path', FabricString.from('p')],
      ['start', new FabricInt(3n)]
    ]));
    expect(FabricError.spanValueOf({ start: 1 }))
      .toStrictEqual(new FabricRecord([['start', new FabricInt(1n)]]));
  });

  test('gets a span back from its value, leaving out a malformed field', () => {
    expect(FabricError.spanOfValue(
      FabricError.spanValueOf({ path: 'p', start: 3, length: 4 })))
      .toEqual({ path: 'p', start: 3, length: 4 });
    expect(FabricError.spanOfValue(new FabricRecord([
      ['start', new FabricInt(-1n)], ['path', new FabricInt(1n)],
      ['length', new FabricInt(2n)]
    ]))).toEqual({ length: 2 });
  });
});

describe('stacks as values', () => {
  /**
   * Makes a frame as a value.
   *
   * @param {Array<[string, *]>} fields The frame's fields.
   * @returns {FabricRecord} The frame.
   */
  const frame = (fields) => new FabricRecord(fields);

  const SPAN = FabricError.spanValueOf({ path: 'p', start: 3, length: 4 });

  test('takes an `array` of frames, each of a span and, optionally, a name and whether it is built in', () => {
    expect(FabricError.stackProblemElseNull(new FabricArray([]))).toBeNull();
    expect(FabricError.stackProblemElseNull(new FabricArray([
      frame([['name', new FabricSymbol('f')], ['span', SPAN]]),
      frame([['builtIn', FabricBoolean.TRUE], ['span', SPAN]]),
      frame([['span', new FabricRecord([])]])
    ]))).toBeNull();
  });

  test.each([
    [[new FabricInt(1n)],
      'its element at index 0 must be a `Record`; got a value of class `Int`.'],
    [[frame([['span', SPAN]]), frame([['name', new FabricSymbol('f')]])],
      'its element at index 1 has no `span`.'],
    [[frame([['span', SPAN], ['name', FabricString.from('f')]])],
      'the `name` of its element at index 0 must be a `Symbol`; got a value of'
        + ' class `String`.'],
    [[frame([['span', SPAN], ['builtIn', FabricBoolean.FALSE]])],
      'the `builtIn` of its element at index 0 must be `true`; got `false`.'],
    [[frame([['span', SPAN], ['builtIn', new FabricInt(1n)]])],
      'the `builtIn` of its element at index 0 must be `true`; got a value of'
        + ' class `Int`.'],
    [[frame([['span', new FabricInt(1n)]])],
      'the `span` of its element at index 0 must be a `Record`; got a value of'
        + ' class `Int`.'],
    [[frame([['span', SPAN], ['thing', iotas.makeIota()]])],
      'its element at index 0 has an unknown key, `thing`.'],
    [[frame([['span', new FabricRecord([['at', iotas.makeIota()]])]])],
      'the `span` of its element at index 0 has an unknown key, `at`.'],
    [[frame([['span', new FabricRecord([['start', iotas.makeIota()]])]])],
      'the `start` of the `span` of its element at index 0 must be an `Int`;'
        + ' got a value of class `Iota`.'],
    [[frame([['span', new FabricRecord([['path', new FabricInt(1n)]])]])],
      'the `path` of the `span` of its element at index 0 must be a'
        + ' `String`; got a value of class `Int`.']
  ])('reports what is wrong with any other stack (%#)', (elements, why) => {
    expect(FabricError.stackProblemElseNull(new FabricArray(elements)))
      .toBe(why);
  });

  test('reports a hole in a stack', () => {
    const builder = new FabricArray.Builder();

    builder.addElement(frame([['span', SPAN]]));
    builder.addHoles(1);

    const stack = builder.build();

    expect(FabricError.stackProblemElseNull(stack))
      .toBe('it has a hole at index 1.');
  });
});

describe('FabricErrors', () => {
  const functionOf = (/** @type {string} */ name) =>
    /** @type {FabricFunction} */ (FabricErrors.RECORD.getElseNull(name));
  const call = (/** @type {string} */ name, ...args) =>
    /** @type {*} */ (functionOf(name).call(args));

  test('holds `messageOf` and `locationOf`, with distinct negative numbers', () => {
    const msgSeq = /** @type {FabricIota} */ (
      functionOf('messageOf')['_model_get iota']()).sequence;
    const locSeq = /** @type {FabricIota} */ (
      functionOf('locationOf')['_model_get iota']()).sequence;

    expect([...FabricErrors.RECORD.keys()])
      .toEqual(['locationOf', 'messageOf']);
    expect(msgSeq).toBeLessThan(0n);
    expect(locSeq).toBeLessThan(0n);
    expect(msgSeq).not.toBe(locSeq);
  });

  test('`messageOf()` renders a problem, or an error\'s', () => {
    const error = new FabricError(iotas.makeIota(), SLICE_PROBLEM, null, []);

    expect(call('messageOf', SLICE_PROBLEM).value)
      .toBe('Slice end must not be less than its start (`3`); got `1`.');
    expect(call('messageOf', error).value)
      .toBe('Slice end must not be less than its start (`3`); got `1`.');
    expect(() => call('messageOf', new FabricInt(1n)))
      .toThrow(/Argument 1 of `messageOf\(\)` must be/);
  });

  test('`locationOf()` renders a span', () => {
    const span = new FabricRecord([['path', FabricString.from('p')],
      ['start', new FabricInt(2n)], ['length', new FabricInt(2n)]]);

    expect(call('locationOf', span).value).toBe('p@2+2');
    expect(call('locationOf', span, FabricString.from('a\nbcd')).value)
      .toBe('p:2:1-2');
    expect(call('locationOf', new FabricRecord([]))).toBeNull();
    expect(() => call('locationOf', span, new FabricInt(1n)))
      .toThrow(/Argument 2 of `locationOf\(\)` must be/);
  });

  test('`locationOf()` renders where an error is reported', () => {
    const error = new FabricError(iotas.makeIota(), SLICE_PROBLEM, null, [
      { span: { path: 'core:base' }, name: 'm', builtIn: true },
      { span: { start: 2, length: 2 }, name: null, builtIn: false }
    ]);
    const none  = new FabricError(iotas.makeIota(), SLICE_PROBLEM, null, []);

    expect(call('locationOf', error).value).toBe('@2+2');
    expect(call('locationOf', error, FabricString.from('a\nbcd')).value)
      .toBe('2:1-2');
    expect(call('locationOf', none)).toBeNull();
  });
});
