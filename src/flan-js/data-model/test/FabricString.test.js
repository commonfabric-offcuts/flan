import {
  FabricArray, FabricChar, FabricFunction, FabricInt, FabricIota, FabricString,
  FabricSymbol
} from '@this/data-model';
import { FlanInternalError, FlanRuntimeError } from '@this/error';
import { FlanText } from '@this/text-syntax';
import { StringUtil } from '@this/util';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/**
 * Makes a `char`.
 *
 * @param {string} text The text of just it.
 * @returns {FabricChar} The `char`.
 */
const char = (text) =>
  /** @type {FabricChar} */ (FabricChar.fromTextElseNull(text));

describe('FabricString', () => {
  // Each a string, and its code points: a surrogate pair is one, and so is
  // a lone surrogate, wherever it is.
  test.each`
    label                                    | value                            | codePoints
    ${'empty'}                               | ${''}                            | ${[]}
    ${'ASCII'}                               | ${'abc'}                         | ${['a', 'b', 'c']}
    ${'a pair'}                              | ${'a\u{1f600}b'}                 | ${['a', '\u{1f600}', 'b']}
    ${'pairs only'}                          | ${'\u{1f600}\u{1f601}'}          | ${['\u{1f600}', '\u{1f601}']}
    ${'a lone high surrogate at the end'}    | ${'a\ud800'}                     | ${['a', '\ud800']}
    ${'a lone low surrogate at the start'}   | ${'\udc00a'}                     | ${['\udc00', 'a']}
    ${'two highs, then a low'}               | ${'\ud800𐀀'}          | ${['\ud800', '𐀀']}
    ${'a low, then a high'}                  | ${'\udc00\ud800'}                | ${['\udc00', '\ud800']}
  `('counts and indexes by code point: $label', ({ value, codePoints }) => {
    const s = new FabricString(value);

    expect(s.length).toBe(codePoints.length);
    expect(s.size).toBe(codePoints.length);
    expect(s['_model_get length']().value).toBe(BigInt(codePoints.length));

    for (let i = 0; i < codePoints.length; i++) {
      const element = s['_model_op []'](FabricInt.from(i));

      expect(element).toBeInstanceOf(FabricChar);
      expect(element?.text).toBe(codePoints[i]);
    }

    // `null` (for `void`) out of range.
    expect(s['_model_op []'](FabricInt.from(codePoints.length))).toBeNull();
    expect(s['_model_op []'](FabricInt.from(-1))).toBeNull();
  });

  test('`op []` throws for a key that is not an `int`', () => {
    expect(() => new FabricString('abc')['_model_op []'](new FabricString('a')))
      .toThrow(new FlanRuntimeError(
        'Index must be an `Int`; got a value of class `String`.'));
  });

  // `null` is not found; an index counts code points.
  test.each`
    label                                | value                      | search          | first   | last
    ${'ASCII'}                           | ${'abcabc'}                | ${'bc'}         | ${1}    | ${4}
    ${'not found'}                       | ${'abc'}                   | ${'z'}          | ${null} | ${null}
    ${'empty search'}                    | ${'a\u{1f600}b'}           | ${''}           | ${0}    | ${3}
    ${'empty both'}                      | ${''}                      | ${''}           | ${0}    | ${0}
    ${'after pairs'}                     | ${'\u{1f600}x\u{1f600}x'}  | ${'x'}          | ${1}    | ${3}
    ${'half a pair, no match'}           | ${'\u{1f600}'}             | ${'\ude00'}     | ${null} | ${null}
    ${'a lone surrogate matches itself'} | ${'x\ud83dx\ud83d'}        | ${'\ud83d'}     | ${1}    | ${3}
    ${'a pair across a lone high'}       | ${'\ud83d\u{1f600}'}       | ${'\u{1f600}'}  | ${1}    | ${1}
    ${'lone surrogates around matches'}  | ${'\udc00b\ud800b\udc00'}  | ${'b'}          | ${1}    | ${3}
    ${'a lone surrogate after a match'}  | ${'ab\ud800'}              | ${'b'}          | ${1}    | ${1}
  `('locateSeq and locateLastSeq: $label', ({ value, search, first, last }) => {
    const s      = new FabricString(value);
    const target = new FabricString(search);
    const asInt  = (r) => (r === null) ? null : Number(r.value);

    expect(asInt(s._model_locateSeq(target))).toBe(first);
    expect(asInt(s._model_locateLastSeq(target))).toBe(last);
  });

  // `from` (not negative; clamped to the length): forward searches start
  // there; backward ones find the last match starting at or before it.
  test.each`
    label                   | value              | search      | from    | first   | last
    ${'in range'}           | ${'abab'}          | ${'a'}      | ${1n}   | ${2}    | ${0}
    ${'at the end'}         | ${'abab'}          | ${'b'}      | ${4n}   | ${null} | ${3}
    ${'past the end'}       | ${'abab'}          | ${'a'}      | ${99n}  | ${null} | ${2}
    ${'empty search'}       | ${'abab'}          | ${''}       | ${2n}   | ${2}    | ${2}
    ${'after a pair'}       | ${'\u{1f600}x\u{1f600}x'} | ${'x'} | ${2n} | ${3}    | ${1}
  `('locate and locateLast with `from`: $label',
    ({ value, search, from, first, last }) => {
      const s        = new FabricString(value);
      const target   = new FabricString(search);
      const keywords = new Map([['from', FabricInt.from(from)]]);
      const asInt    = (r) => (r === null) ? null : Number(r.value);

      expect(asInt(s._model_locateSeq(target, keywords))).toBe(first);
      expect(asInt(s._model_locateLastSeq(target, keywords))).toBe(last);

      if (search.length === 1) {
        const item = char(search);

        expect(asInt(s._model_locate(item, keywords))).toBe(first);
        expect(asInt(s._model_locateLast(item, keywords))).toBe(last);
      }
    });

  test('`from` must be an `int`', () => {
    const keywords = new Map([['from', new FabricString('x')]]);

    expect(() => new FabricString('ab')._model_locate(
      char('a'), keywords))
      .toThrow(new FlanRuntimeError(
        'Keyword argument `from` must be an `Int`; got a value of class `String`.'));
  });

  test('`from` must not be negative', () => {
    const keywords = new Map([['from', FabricInt.from(-1)]]);
    const s        = new FabricString('ab');
    const target   = new FabricString('a');
    const error    = new FlanRuntimeError(
      'Keyword argument `from` must not be negative; got `-1`.');

    expect(() => s._model_locate(char('a'), keywords)).toThrow(error);
    expect(() => s._model_locateLast(char('a'), keywords)).toThrow(error);
    expect(() => s._model_locateSeq(target, keywords)).toThrow(error);
    expect(() => s._model_locateLastSeq(target, keywords)).toThrow(error);
  });

  test.each`
    label                             | value            | search       | starts   | ends
    ${'both'}                         | ${'abcab'}       | ${'ab'}      | ${true}  | ${true}
    ${'neither'}                      | ${'abc'}         | ${'z'}       | ${false} | ${false}
    ${'empty search'}                 | ${'abc'}         | ${''}        | ${true}  | ${true}
    ${'half of a pair at the start'}  | ${'\u{1f600}'}   | ${'\ud83d'}  | ${false} | ${false}
    ${'half of a pair at the end'}    | ${'\u{1f600}'}   | ${'\ude00'}  | ${false} | ${false}
    ${'a lone surrogate at the end'}  | ${'a\ud83d'}     | ${'\ud83d'}  | ${false} | ${true}
  `('startsWithSeq and endsWithSeq: $label', ({ value, search, starts, ends }) => {
    const s      = new FabricString(value);
    const target = new FabricString(search);

    expect(s._model_startsWithSeq(target).value).toBe(starts);
    expect(s._model_endsWithSeq(target).value).toBe(ends);
  });

  test.each`
    label                             | value            | item         | starts   | ends
    ${'both'}                         | ${'aba'}         | ${'a'}       | ${true}  | ${true}
    ${'neither'}                      | ${'abc'}         | ${'z'}       | ${false} | ${false}
    ${'empty string'}                 | ${''}            | ${'a'}       | ${false} | ${false}
    ${'a pair'}                       | ${'\u{1f600}'}   | ${'\u{1f600}'} | ${true} | ${true}
    ${'half of a pair'}               | ${'\u{1f600}'}   | ${'\ud83d'}  | ${false} | ${false}
  `('startsWith and endsWith: $label', ({ value, item, starts, ends }) => {
    const s      = new FabricString(value);
    const target = char(item);

    expect(s._model_startsWith(target).value).toBe(starts);
    expect(s._model_endsWith(target).value).toBe(ends);
  });

  test.each`
    method
    ${'_model_startsWith'}
    ${'_model_endsWith'}
    ${'_model_locate'}
    ${'_model_locateLast'}
  `('$method throws for an item which is not a `char`', ({ method }) => {
    const s = new FabricString('abc');

    for (const item of [new FabricString('a'), FabricInt.from(97)]) {
      expect(() => s[method](item)).toThrow(
        new FlanRuntimeError(`Argument 1 of \`.${method.replace('_model_', '')}()\``
          + ` must be a \`Char\`; got a value of class \`${item.className}\`.`));
    }
  });

  test.each`
    method
    ${'_model_startsWithSeq'}
    ${'_model_endsWithSeq'}
    ${'_model_locateSeq'}
    ${'_model_locateLastSeq'}
  `('$method throws for a non-string argument', ({ method }) => {
    const s = new FabricString('abc');

    expect(() => s[method](FabricInt.from(1))).toThrow(FlanRuntimeError);
    expect(() => s[method](char('a'))).toThrow(FlanRuntimeError);
  });

  test('`split` throws for what is neither a string nor a `char`', () => {
    const s = new FabricString('abc');

    for (const separator of [FabricInt.from(97), new FabricSymbol('a')]) {
      expect(() => s._model_split(separator)).toThrow(
        new FlanRuntimeError('Argument 1 of `.split()` must be a `String` or a'
          + ` \`Char\`; got a value of class \`${separator.className}\`.`));
    }
  });
});

describe('FabricString with surrogates side by side', () => {
  /** What the texts are made of, with the halves of a pair, and a pair. */
  const POINTS = ['a', '\ud83d', '\ude00', '\uffff', '\u{1f600}'];

  /**
   * Makes a string of code points.
   *
   * @param {Array<string>} points The code points.
   * @returns {FabricString} The string.
   */
  const stringOf = (points) =>
    new FabricString(points.reduce((a, b) => FlanText.join(a, b), ''));

  /**
   * Gets the texts of an array of strings.
   *
   * @param {*} array The array.
   * @returns {Array<string>} The texts.
   */
  const textsOf = (array) =>
    Array.from({ length: array.length }, (_unused, i) =>
      array.getElseNull(i).text);

  /** @type {Array<Array<string>>} Every sequence of up to 4 of the points. */
  const sequences = [[]];

  for (let from = 0, length = 1; length <= 4; length++) {
    for (const end = sequences.length; from < end; from++) {
      sequences.push(...POINTS.map((p) => [...sequences[from], p]));
    }
  }

  test('counts, indexes, and slices by code point', () => {
    for (const points of sequences) {
      const s = stringOf(points);

      expect(s.length).toBe(points.length);
      expect(textsOf(s._model_split(new FabricString(''))))
        .toStrictEqual(points);

      for (let i = 0; i <= points.length; i++) {
        const at = FabricInt.from(i);

        expect(s['_model_op []'](at)?.text).toBe(points[i]);
        expect(s['_model_op [..]'](at).text)
          .toBe(stringOf(points.slice(i)).text);
        expect(s['_model_op [..!]'](FabricInt.from(0), at).text)
          .toBe(stringOf(points.slice(0, i)).text);
      }
    }
  });

  test('searches and splits by code point', () => {
    const wanted =
      sequences.filter((s) => ((s.length === 1) || (s.length === 2)));

    for (const points of sequences) {
      const s       = stringOf(points);
      const indexOf = (want, from, step) => {
        for (let at = from; (at >= 0) && (at <= points.length); at += step) {
          if (want.every((p, i) => (p === points[at + i]))) {
            return BigInt(at);
          }
        }

        return undefined;
      };

      for (const want of wanted) {
        const seq   = stringOf(want);
        const first = indexOf(want, 0, 1);

        expect(s._model_locateSeq(seq)?.value).toBe(first);
        expect(s._model_locateLastSeq(seq)?.value)
          .toBe(indexOf(want, points.length, -1));
        expect(s._model_startsWithSeq(seq).value).toBe(first === 0n);

        const tail = points.length - want.length;

        expect(s._model_endsWithSeq(seq).value)
          .toBe(want.every((p, i) => (p === points[tail + i])));

        const pieces = textsOf(s._model_split(seq));

        if (want.length === 1) {
          expect(textsOf(s._model_split(char(want[0])))).toStrictEqual(pieces);
        }

        expect(pieces[0]).toBe((first === undefined)
          ? s.text
          : stringOf(points.slice(0, Number(first))).text);
        expect(pieces.reduce((a, b) =>
          FlanText.join(FlanText.join(a, seq.text), b))).toBe(s.text);
      }
    }
  });

  test('is the same string once it is indexed', () => {
    const some = sequences.filter((points) => (points.length <= 3));

    /**
     * Makes a string, and indexes it.
     *
     * @param {Array<string>} points The code points.
     * @returns {FabricString} The string.
     */
    const indexedOf = (points) => {
      const result = stringOf(points);

      result['_model_op []'](FabricInt.from(0));

      return result;
    };

    const asIs = new FabricFunction(new FabricIota(-5n, 'asIs'), 2,
      ([index_unused, point]) => point);

    for (const a of some) {
      const text = stringOf(a).text;

      expect(indexedOf(a).text).toBe(text);
      expect(indexedOf(a)._model_map(asIs).text).toBe(text);

      for (const b of some) {
        const same = (a === b);

        expect(indexedOf(a).equals(indexedOf(b))).toBe(same);
        expect(indexedOf(a).equals(stringOf(b))).toBe(same);
        expect(stringOf(a).equals(indexedOf(b))).toBe(same);
        expect(Math.sign(indexedOf(a).compare(indexedOf(b))))
          .toBe(Math.sign(stringOf(a).compare(stringOf(b))));
      }
    }
  });

  test('slices a long string, and slices of it, by code point', () => {
    const points = Array.from({ length: 70 }, (_unused, i) =>
      ((i % 7) < POINTS.length) ? POINTS[i % 7] : String(i % 10));
    const whole  = stringOf(points);

    /**
     * Checks a string, and slices of it, down to a small one.
     *
     * @param {FabricString} s The string.
     * @param {number} from Where it starts in `points`.
     * @param {number} to Where it ends there.
     */
    const check = (s, from, to) => {
      const length = to - from;

      expect(s.length).toBe(length);
      expect(s.text).toBe(stringOf(points.slice(from, to)).text);

      if (length > 5) {
        for (const [start, end] of [[1, length], [0, length - 9], [3, 30]]) {
          const last = Math.max(start, Math.min(end, length));

          check(
            /** @type {FabricString} */ (s['_model_op [..!]'](
              FabricInt.from(start), FabricInt.from(last))),
            from + start, from + last);
        }
      }
    };

    // Each slice of one is shorter by one at least, so what is left of the
    // string is what bounds this.
    check(/** @type {FabricString} */ (whole['_model_op [..!]'](
      FabricInt.from(30), FabricInt.from(52))), 30, 52);
    check(/** @type {FabricString} */ (whole['_model_op [..]'](
      FabricInt.from(60))), 60, 70);
    expect(whole['_model_op [..]'](FabricInt.from(1)).text)
      .toBe(stringOf(points.slice(1)).text);
  });

  test('has a JS string unless it has a split pair', () => {
    expect(stringOf(['\ud83d', '\uffff', '\ude00']).value)
      .toBe('\ud83d\uffff\ude00');
    expect(() => stringOf(['a', '\ud83d', '\ude00']).value)
      .toThrow(FlanInternalError);
  });
});

describe('FabricString in pieces', () => {
  /** What the texts are made of, with the halves of a pair, and a pair. */
  const POINTS = ['a', '\ud83d', '\ude00', '\uffff', '\u{1f600}'];

  const int = (n) => FabricInt.from(n);

  /**
   * Gets the text of code points.
   *
   * @param {Array<string>} points The code points.
   * @returns {string} The text.
   */
  const textOf = (points) =>
    points.reduce((a, b) => FlanText.join(a, b), '');

  /**
   * Makes every sequence of some of the points, up to a length.
   *
   * @param {number} length The length.
   * @returns {Array<Array<string>>} The sequences.
   */
  const sequencesTo = (length) => (length === 0)
    ? [[]]
    : [[], ...sequencesTo(length - 1).flatMap((s) =>
      POINTS.map((p) => [p, ...s]))];

  /**
   * Makes a string of code points for every way to cut them into pieces, each
   * held in those pieces.
   *
   * @param {Array<string>} points The code points.
   * @returns {Array<FabricString>} The strings.
   */
  const stringsOf = (points) => {
    const count = 2 ** Math.max(points.length - 1, 0);

    return Array.from({ length: count }, (_unused, cuts) => {
      /** @type {Array<Array<string>>} */
      const pieces = [];

      points.forEach((point, i) => {
        if ((i === 0) || ((cuts >> (i - 1)) & 1)) {
          pieces.push([]);
        }

        pieces.at(-1)?.push(point);
      });

      return FabricString._testing_ofPieces(pieces.map(textOf));
    });
  };

  /**
   * Gets the texts of an array of strings.
   *
   * @param {*} array The array.
   * @returns {Array<string>} The texts.
   */
  const textsOf = (array) =>
    Array.from({ length: array.length }, (_unused, i) =>
      array.getElseNull(i).text);

  /**
   * Checks that something is so. (To check each of so many by `expect()` would
   * take many seconds.)
   *
   * @param {*} got What there is.
   * @param {*} expected What there should be.
   * @param {...*} what What it is of.
   */
  const check = (got, expected, ...what) => {
    if (got !== expected) {
      throw new Error(`Of ${JSON.stringify(what)}: got `
        + `${JSON.stringify(got)}, not ${JSON.stringify(expected)}.`);
    }
  };

  test('is what its code points are, however it is cut', () => {
    const asIs = new FabricFunction(new FabricIota(-5n, 'asIs'), 2,
      ([index_unused, point]) => point);

    for (const points of sequencesTo(4)) {
      const text = textOf(points);
      const last = points.length;

      for (const s of stringsOf(points)) {
        const how  = s._testing_pieces();
        const seen = [];

        s._model_forEach(new FabricFunction(new FabricIota(-5n, 'f'), 2,
          ([index, point]) => {
            seen.push(`${/** @type {FabricInt} */ (index).value}${
              /** @type {FabricChar} */ (point).text}`);
            return null;
          }));

        check(s.text, text, how);
        check(s.length, last, how);
        check(s.displayWidth, new FabricString(text).displayWidth, how);
        check(s._model_map(asIs), s, how);
        check(seen.join(), points.map((p, i) => `${i}${p}`).join(), how);
        check(textsOf(s._model_split(new FabricString(''))).join(),
          points.join(), how);

        for (let from = 0; from <= last; from++) {
          check(s['_model_op []'](int(from))?.text, points[from], how, from);

          for (let to = from; to <= last; to++) {
            check(s['_model_op [..!]'](int(from), int(to)).text,
              textOf(points.slice(from, to)), how, from, to);
          }
        }
      }
    }
  });

  test('is searched by code point, across its pieces', () => {
    const wanted = sequencesTo(2).flatMap((points) =>
      [new FabricString(textOf(points)), ...stringsOf(points)].map((s) =>
        ({ s, points })));

    for (const points of sequencesTo(4).filter((p) => (p.length >= 3))) {
      for (const s of stringsOf(points)) {
        for (const { s: seq, points: want } of wanted) {
          const places = [];

          for (let at = 0; (at + want.length) <= points.length; at++) {
            if (want.every((p, i) => (p === points[at + i]))) {
              places.push(at);
            }
          }

          const last = points.length - want.length;
          const what = [s._testing_pieces(), want];

          check(s._model_startsWithSeq(seq).value, places[0] === 0, what);
          check(s._model_endsWithSeq(seq).value,
            places.at(-1) === last, what);

          for (let from = 0; from <= points.length; from++) {
            const keywords = new Map([['from', int(from)]]);
            const first    = s._model_locateSeq(seq, keywords);
            const final    = s._model_locateLastSeq(seq, keywords);

            check((first === null) ? undefined : Number(first.value),
              places.find((at) => (at >= from)), what, from);
            check((final === null) ? undefined : Number(final.value),
              places.findLast((at) => (at <= from)), what, from);
          }
        }
      }
    }
  });

  test('is equal to, and ordered against, one in other pieces', () => {
    const all = sequencesTo(3).flatMap((points) => {
      const text = textOf(points);

      return [new FabricString(text), ...stringsOf(points)].map((s) =>
        ({ s, text }));
    });

    for (const { s, text } of all) {
      for (const { s: other, text: otherText } of all) {
        check(s.equals(other), text === otherText, text, otherText);
        check(Math.sign(s.compare(other)),
          Math.sign(FlanText.compare(text, otherText)), text, otherText);
      }
    }
  });

  test('is joined by code point, in every way there is', () => {
    const all     = sequencesTo(3).flatMap(stringsOf);
    const between = ['', '\uffff', '\ud83d', '\ude00', 'a'];

    for (const one of all) {
      for (const other of all) {
        const text = FlanText.join(one.text, other.text);
        const what = [one._testing_pieces(), other._testing_pieces()];

        check(one._model_concat([other]).text, text, what);
        check(one._model_concat([other]).length, one.length + other.length,
          what);

        if (other.length === 1) {
          check(one._model_append([char(other.text)]).text, text, what);
        }

        if ((one.length + other.length) > 3) {
          continue;
        }

        for (const middle of between) {
          const builder = new FabricString.Builder();

          builder.add([one, middle]);
          builder.add([other, '']);
          check(builder.build().text,
            FlanText.join(FlanText.join(one.text, middle), other.text),
            what, middle);
        }
      }
    }
  });

  test('is held to the bound on strings just as a text is', () => {
    const some  = [...sequencesTo(2), Array(4).fill('\u{1f600}')]
      .flatMap((points) =>
        [...stringsOf(points), new FabricString(textOf(points))]);
    const parts = [...some, '', '\uffff', '\ude00\ud83d'];
    const last  = parts.filter((part) => (part.length <= 1));
    const text  = (part) => (typeof part === 'string') ? part : part.text;

    // The expected text, made by joining the parts two at a time.
    const expectedOf = (steps, max) => {
      let result = '';

      for (const step of steps) {
        if ((step.reduce((sum, part) => sum + text(part).length, 0)
            + result.length) > max) {
          return null;
        }

        result = step.map(text).reduce(FlanText.join, result);
      }

      return result;
    };

    let refused = 0;

    for (const a of some) {
      for (const b of parts) {
        for (const c of last) {
          const steps = [[a, b], [c]];

          for (const max of [2, 3, 5, 7]) {
            const got = StringUtil._testing_withMaxLength(max, () => {
              const builder = new FabricString.Builder();

              try {
                steps.forEach((step) => builder.add(step));

                return builder.build().text;
              } catch (e) {
                check(e.message, FlanRuntimeError.textTooLong(max).message);
                refused++;

                return null;
              }
            });

            check(got, expectedOf(steps, max), steps.flat().map(text), max);
          }
        }
      }
    }

    expect(refused).toBeGreaterThan(1000);
  });

  test('is in few pieces when made of a long text', () => {
    const long    = 'x'.repeat(200000);
    const s       = new FabricString(`${long}\u{1f600}${long}`);
    const lengths = (string) =>
      string._testing_pieces().map((text) => text.length);

    expect(s.length).toBe(400001);
    // The part with the emoji is cut out of the rest.
    expect(lengths(s)).toStrictEqual([196608, 65536, 137858]);

    const more = s._model_append([char('y')])
      ._model_concat([new FabricString('\u{1f600}'), new FabricString('z')]);

    expect(more.length).toBe(400004);
    expect(lengths(more)).toStrictEqual([196608, 65536, 137859, 3]);
    expect(more.text === `${long}\u{1f600}${long}y\u{1f600}z`).toBe(true);
  });

  test('is not looked into when most of what it is made of has not been', () => {
    const long  = `${'x'.repeat(100000)}\u{1f600}`;
    const seen  = new FabricString(long);
    const fresh = () => new FabricString(long);

    expect(seen.length).toBe(100001);
    expect(seen._testing_pieces().length).toBe(2);
    expect(fresh()._model_concat([fresh()])._testing_pieces().length).toBe(1);
    expect(seen._model_concat([fresh(), fresh()])._testing_pieces().length)
      .toBe(1);
    expect(seen._testing_isSettled()).toBe(true);
    expect(seen._model_concat([seen, fresh()])._testing_pieces().length)
      .toBeGreaterThan(3);
  });

  describe('when many strings are made from a long one', () => {
    const x    = new FabricString('x');
    const look = (string) => string['_model_op []'](int(5));

    /**
     * Makes a string from another, and maybe looks into it.
     *
     * @param {FabricString} long The other.
     * @param {number} steps How many joins to make it by.
     * @param {boolean} isLookedInto Whether to look into it.
     */
    const makeOne = (long, steps, isLookedInto) => {
      const before = long.text;
      let   made   = long;

      for (let i = 0; i < steps; i++) {
        made = made._model_concat([x]);
      }

      if (isLookedInto) {
        look(made);
      }

      check(made.text, `${before}${'x'.repeat(steps)}`);
    };

    test.each([1, 2, 5])(
      'is looked into once what is made of it is, by %d joins', (steps) => {
        for (const point of ['a', '\u{732b}', '\u{1f600}']) {
          const long = new FabricString(point.repeat(2000));

          // At the first, nothing says that there will be more. The next finds
          // it joined before, and tells it, for the one after that.
          for (const isSettled of [false, false, true]) {
            makeOne(long, steps, true);
            expect(long._testing_isSettled()).toBe(isSettled);
          }
        }
      });

    test('is not if nothing which is made of it is, or if it is short', () => {
      const long  = new FabricString('\u{1f600}'.repeat(2000));
      const short = new FabricString('\u{1f600}'.repeat(500));

      for (let i = 0; i < 10; i++) {
        makeOne(long, 2, false);
        makeOne(short, 2, true);
      }

      expect(long._testing_isSettled()).toBe(false);
      expect(short._testing_isSettled()).toBe(false);
    });

    test('is if the strings between are made from it, and then many of each',
      () => {
        const long = new FabricString('\u{1f600}'.repeat(2000));

        for (let i = 0; i < 4; i++) {
          const between = long._model_concat([x]);

          for (let n = 0; n < 4; n++) {
            makeOne(between, 2, true);
          }

          expect(between._testing_isSettled()).toBe(true);
        }

        expect(long._testing_isSettled()).toBe(true);
      });

    test('drops its base once it is looked into, and when the base already has been',
      () => {
        const long = new FabricString('\u{1f600}'.repeat(2000));

        long._model_concat([x]);

        const [one, other] = [1, 2].map(() => long._model_concat([x]));

        expect(one._testing_baseCount()).toBe(1);
        look(one);
        expect(one._testing_baseCount()).toBe(0);

        look(long);
        look(other);
        expect(other._testing_baseCount()).toBe(0);
        expect(long._testing_isSettled()).toBe(true);

        // Most of this one is of a text which has not been looked into.
        const most = long._model_concat(
          [new FabricString('b'.repeat(5000))]);

        expect(most._testing_isSettled()).toBe(false);
        expect(most._testing_baseCount()).toBe(0);
      });

    test('keeps hold of no more than two before it', () => {
      const all = [new FabricString('\u{1f600}'.repeat(2000))];

      // Each is made from the one before, which was joined already.
      for (let i = 0; i < 10; i++) {
        const last = /** @type {FabricString} */ (all.at(-1));

        last._model_concat([x]);
        all.push(last._model_concat([x]));
        expect(all.at(-1)?._testing_baseCount()).toBe(Math.min(i + 1, 2));
      }

      // One which just grows has none.
      let grown = all[0]._model_concat([new FabricString('b'.repeat(5000))]);

      look(grown);
      grown = new FabricString('c'.repeat(5000));

      for (let i = 0; i < 10; i++) {
        grown = grown._model_concat([x]);
        expect(grown._testing_baseCount()).toBe(0);
      }
    });
  });

  test('has what is between two parts with a surrogate', () => {
    // The first and last are in parts of their own, and what is between them is
    // longer than any part which is taken apart at once.
    const middle = 'x'.repeat(131072);
    const s      = new FabricString(`\u{1f600}${middle}\u{1f600}`);

    expect(s['_model_op []'](int(70000))?.text).toBe('x');
    expect(s.length).toBe(131074);
    expect(s._testing_pieces().join('') === `\u{1f600}${middle}\u{1f600}`)
      .toBe(true);
  });

  test('is right when a text with a surrogate joins a string with none', () => {
    const s       = new FabricString('hello');
    const builder = new FabricString.Builder();

    expect(s._model_locateSeq(new FabricString('l'))?.value).toBe(2n);
    expect(s._testing_isSettled()).toBe(true);
    builder.add([s, '\u{1f600}!']);

    const joined = builder.build();

    expect(joined.length).toBe(7);
    expect(joined['_model_op []'](int(5))?.text).toBe('\u{1f600}');
    expect(joined['_model_op []'](int(6))?.text).toBe('!');
  });

  test('stays one JS string while it has no surrogate', () => {
    let s = new FabricString('\u{732b}'.repeat(3000));

    expect(s._testing_isSettled()).toBe(false);
    expect(s.length).toBe(3000);

    // It is not looked through again as it is added to.
    for (let i = 1; i < 100; i++) {
      s = s._model_concat([new FabricString('ab')]);
      expect(s._testing_isSettled()).toBe(true);
      expect(s._testing_pieces().length).toBe(1);
      expect(s.length).toBe(3000 + (i * 2));
    }

    // Nor is a slice of it.
    const slice = /** @type {FabricString} */ (
      s['_model_op [..]'](int(1)));

    expect(slice._testing_isSettled()).toBe(true);
  });

  test('is as one made at once is, after anything', () => {
    let state    = 12345;
    let inPieces = 0;

    const chance = (n) => {
      state = (Math.imul(state, 1103515245) + 12345) >>> 0;
      return (state >>> 8) % n;
    };

    /** @type {Array<{ s: FabricString, points: Array<string> }>} */
    const all = [{ s: new FabricString(''), points: [] }];

    for (let i = 0; i < 1500; i++) {
      const one  = all[chance(all.length)];
      const two  = all[chance(all.length)];
      const from = chance(one.points.length + 1);
      const to   = from + chance(one.points.length - from + 1);

      let made;

      switch (chance(4)) {
        case 0: {
          const length = chance([30, 1300][chance(2)]);
          const kinds  = [1, 5, 20][chance(3)];
          const points = Array.from({ length }, () =>
            (chance(kinds) === 0) ? POINTS[chance(5)] : 'ab\u{732b}'[chance(3)]);

          made = { s: new FabricString(textOf(points)), points };
          break;
        }

        case 1: {
          made = {
            s:      one.s['_model_op [..!]'](int(from), int(to)),
            points: one.points.slice(from, to)
          };
          break;
        }

        default: {
          made = {
            s:      one.s._model_concat([two.s]),
            points: [...one.points, ...two.points]
          };
          break;
        }
      }

      const { s, points } = made;
      const length        = points.length;

      if (length > 6000) {
        continue;
      }

      check(s.length, length);
      check(s.text, textOf(points));

      for (const at of [0, length >> 1, length - 1, chance(length + 1)]) {
        check(s['_model_op []'](int(at))?.text, points[at]);
      }

      const start = chance(length + 1);
      const want  = points.slice(start, start + 1 + chance(4));
      const seq   = new FabricString(textOf(want));
      const isAt  = (at) => want.every((p, n) => (p === points[at + n]));
      const first = s._model_locateSeq(seq);
      const last  = s._model_locateLastSeq(seq);

      check(Number(first?.value), (want.length === 0)
        ? 0
        : points.findIndex((_unused, at) => isAt(at)));
      check(Number(last?.value), (want.length === 0)
        ? length
        : points.findLastIndex((_unused, at) => isAt(at)));
      check(s.equals(new FabricString(textOf(points))), true);
      check(Math.sign(s.compare(one.s)),
        Math.sign(FlanText.compare(textOf(points), textOf(one.points))));

      inPieces += (s._testing_pieces().length > 1) ? 1 : 0;

      const place = chance(40);

      if (place < all.length) {
        all[place] = made;
      } else {
        all.push(made);
      }
    }

    expect(inPieces).toBeGreaterThan(200);
  });
});

describe('FabricString `append` and `concat`', () => {
  const str = (s) => new FabricString(s);

  test('join what they are given, in order', () => {
    expect(str('a')._model_append([char('\u{1f389}'), char('b')]).value)
      .toBe('a\u{1f389}b');
    expect(str('a')._model_concat([str('bc'), str(''), str('d')]).value)
      .toBe('abcd');
  });

  test('with no arguments, are the string', () => {
    expect(str('ab')._model_append([]).value).toBe('ab');
    expect(str('ab')._model_concat([]).value).toBe('ab');
  });

  test('join a string which has been indexed', () => {
    const string = str('\u{1f389}a');

    string['_model_op []'](FabricInt.from(0));

    expect(string._model_append([char('b')]).value).toBe('\u{1f389}ab');
    expect(str('b')._model_concat([string]).value).toBe('b\u{1f389}a');
  });

  test('keep both halves of a split surrogate pair', () => {
    const joined = str('\ud83d')._model_append([char('\udc00')]);

    expect(joined.length).toBe(2);
    expect(joined.equals(str('\ud83d\udc00'))).toBe(false);
    expect(str('\ud83d')._model_concat([str('\udc00')]).equals(joined))
      .toBe(true);
  });

  test('say which argument is wrong', () => {
    expect(() => str('')._model_append([char('a'), str('b')])).toThrow(
      new FlanRuntimeError('Argument 2 of `.append()` must be a `Char`; '
        + 'got a value of class `String`.'));
    expect(() => str('')._model_concat([str('a'), FabricInt.from(1)])).toThrow(
      new FlanRuntimeError('Argument 2 of `.concat()` must be a `String`; '
        + 'got a value of class `Int`.'));
  });

  test('are held to the bound on strings, counted in UTF-16 code units', () => {
    const error =
      new FlanRuntimeError('Text too long: more than 4 UTF-16 code units.');

    StringUtil._testing_withMaxLength(4, () => {
      expect(str('ab')._model_append([char('\u{1f389}')]).value)
        .toBe('ab\u{1f389}');
      expect(() => str('abc')._model_append([char('\u{1f389}')])).toThrow(error);
      expect(() => str('abc')._model_concat([str('de')])).toThrow(error);
    });
  });
});

describe('FabricString `split`', () => {
  test.each`
    label                            | value                     | sep           | pieces
    ${'between pieces'}              | ${'a,b,c'}                | ${','}        | ${['a', 'b', 'c']}
    ${'empty pieces kept'}           | ${'a,,b'}                 | ${','}        | ${['a', '', 'b']}
    ${'leading and trailing'}        | ${',a,'}                  | ${','}        | ${['', 'a', '']}
    ${'only a separator'}            | ${','}                    | ${','}        | ${['', '']}
    ${'no occurrence'}               | ${'abc'}                  | ${','}        | ${['abc']}
    ${'empty string'}                | ${''}                     | ${','}        | ${['']}
    ${'multi-unit separator'}        | ${'a<>b<>c'}              | ${'<>'}       | ${['a', 'b', 'c']}
    ${'no overlap'}                  | ${'aaa'}                  | ${'aa'}       | ${['', 'a']}
    ${'empty separator'}             | ${'a\u{1f600}b'}         | ${''}         | ${['a', '\u{1f600}', 'b']}
    ${'empty separator, empty'}      | ${''}                     | ${''}         | ${[]}
    ${'lone surrogate, empty sep'}   | ${'a\ud83db'}            | ${''}         | ${['a', '\ud83d', 'b']}
    ${'half a pair, no match'}       | ${'x\u{1f600}y'}         | ${'\ude00'}  | ${['x\u{1f600}y']}
    ${'a lone surrogate splits'}     | ${'a\ud83db'}            | ${'\ud83d'}  | ${['a', 'b']}
    ${'a pair as the separator'}     | ${'a\u{1f600}b'}         | ${'\u{1f600}'} | ${['a', 'b']}
  `('$label', ({ value, sep, pieces }) => {
    /** @type {Array<FabricString|FabricChar>} */
    const separators = [new FabricString(sep)];

    if ([...sep].length === 1) {
      separators.push(char(sep));
    }

    for (const separator of separators) {
      const result = new FabricString(value)._model_split(separator);

      expect(result).toBeInstanceOf(FabricArray);
      expect(result.length).toBe(pieces.length);

      for (let i = 0; i < pieces.length; i++) {
        const piece = /** @type {FabricString} */ (result.getElseNull(i));

        expect(piece).toBeInstanceOf(FabricString);
        expect(piece.value).toBe(pieces[i]);
      }
    }
  });

  test('with no occurrence, the one piece is the string itself', () => {
    const s = new FabricString('abc');

    expect(s._model_split(new FabricString(',')).getElseNull(0)).toBe(s);
    expect(s._model_split(char(',')).getElseNull(0)).toBe(s);
  });

  test('by an empty separator gives strings, and no `char`s', () => {
    const pieces = new FabricString('a\u{1f600}')._model_split(
      new FabricString(''));

    expect(pieces.getElseNull(0)).toBeInstanceOf(FabricString);
    expect(pieces.getElseNull(1)).toBeInstanceOf(FabricString);
  });

  test('a piece split off is a new string', () => {
    const s = new FabricString('a,b');

    expect(s._model_split(new FabricString(',')).getElseNull(0)).not.toBe(s);
  });
});

describe('FabricString `keys` and `forEach`', () => {
  /**
   * Makes a function of two arguments which records each call.
   *
   * @param {Array<Array<*>>} calls Where to record the calls: each index as
   *   a `bigint`, and each element, a `char`, as a JS string.
   * @returns {FabricFunction} The function.
   */
  const recorder = (calls) => new FabricFunction(new FabricIota(-5n, 'f'), 2,
    ([index, value]) => {
      calls.push([
        /** @type {FabricInt} */ (index).value,
        /** @type {FabricChar} */ (value).text
      ]);
      return null;
    });

  // Each a string, and its code points: a surrogate pair is one, and so is
  // a lone surrogate, wherever it is.
  test.each`
    label                        | value                      | codePoints
    ${'empty'}                   | ${''}                      | ${[]}
    ${'ASCII'}                   | ${'abc'}                   | ${['a', 'b', 'c']}
    ${'a surrogate pair'}        | ${'a\u{1f600}b'}           | ${['a', '\u{1f600}', 'b']}
    ${'a lone high surrogate'}   | ${'a\ud83db'}              | ${['a', '\ud83d', 'b']}
    ${'a lone low surrogate'}    | ${'\ude00a'}               | ${['\ude00', 'a']}
    ${'a lone one at the end'}   | ${'\u{1f600}\ud83d'}       | ${['\u{1f600}', '\ud83d']}
  `('$label', ({ value, codePoints }) => {
    const s     = new FabricString(value);
    const calls = [];

    const keys = s._model_keys();

    expect(keys.length).toBe(codePoints.length);

    for (let i = 0; i < codePoints.length; i++) {
      const key =
        /** @type {FabricInt} */ (keys['_model_op []'](FabricInt.from(i)));

      expect(key.value).toBe(BigInt(i));
    }

    expect(s._model_forEach(recorder(calls))).toBeNull();
    expect(calls).toStrictEqual(
      codePoints.map((cp, i) => [BigInt(i), cp]));
  });

  test('`forEach` gives what `[index]` gives', () => {
    const s     = new FabricString('x\u{1f600}\udc00y');
    const calls = [];

    s._model_forEach(recorder(calls));

    for (const [index, element] of calls) {
      expect(s['_model_op []'](FabricInt.from(index))?.text).toBe(element);
    }
  });

  test('`forEach` throws for an argument that cannot be called', () => {
    expect(() => new FabricString('a')._model_forEach(FabricInt.from(5)))
      .toThrow('Argument 1 of `.forEach()` must be a value which can be called; got a'
        + ' value of class `Int`.');
  });

  test('`forEach` throws the function\'s count error for one not taking two',
    () => {
      const one =
        new FabricFunction(new FabricIota(-5n, 'one'), 1, () => null);

      expect(() => new FabricString('a')._model_forEach(one)).toThrow(
        new FlanRuntimeError('Function `one` takes 1 argument; got 2.'));
    });

  test('`forEach` lets an exception from the function pass through', () => {
    const boom = new Error('boom');
    const fn   = new FabricFunction(new FabricIota(-5n, 'f'), 2, () => {
      throw boom;
    });

    expect(() => new FabricString('ab')._model_forEach(fn)).toThrow(boom);
  });
});

describe('the model method `map`', () => {
  /**
   * Makes a function of two arguments from a JS function of the index (a
   * `number`) and the code point (a JS string).
   *
   * @param {function(number, string): ?BaseFabricValue} body The body.
   * @returns {FabricFunction} The function.
   */
  const fn = (body) => new FabricFunction(new FabricIota(-5n, 'f'), 2,
    ([index, point]) => body(
      Number(/** @type {FabricInt} */ (index).value),
      /** @type {FabricChar} */ (point).text));

  test('maps each code point, a pair and a lone surrogate as one each', () => {
    const calls  = [];
    const result = new FabricString('a\u{1f389}\u{d83d}b')._model_map(
      fn((index, point) => {
        calls.push([index, point]);
        return char((index === 0) ? 'X' : point);
      }));

    expect(calls).toStrictEqual(
      [[0, 'a'], [1, '\u{1f389}'], [2, '\u{d83d}'], [3, 'b']]);
    expect(/** @type {FabricString} */ (result).value)
      .toBe('X\u{1f389}\u{d83d}b');
  });

  test('is the string itself when every result is its code point', () => {
    const string = new FabricString('a\u{1f389}b');

    expect(string._model_map(
      fn((index_unused, point) => char(point))))
      .toBe(string);
  });

  test.each`
    label                    | result                        | got
    ${'`void`'}              | ${null}                       | ${'`void`'}
    ${'an `int`'}            | ${FabricInt.from(97)}         | ${'a value of class `Int`'}
    ${'a `string`'}          | ${new FabricString('x')}      | ${'a value of class `String`'}
  `('throws for a result of $label', ({ result, got }) => {
    expect(() => new FabricString('a')._model_map(fn(() => result))).toThrow(
      new FlanRuntimeError('The result of the function given to `.map()`'
        + ` must be a \`Char\`; got ${got}.`));
  });

  test('joins the results of a string longer than one stretch of them', () => {
    const length = (2 ** 17) + 3;
    const result = new FabricString('x'.repeat(length))._model_map(
      fn((index, point) =>
        char(((index % (2 ** 16)) === 1) ? '\u{1f389}' : point)));
    const value  = /** @type {FabricString} */ (result).value;

    expect(value.length).toBe(length + 3);
    expect(value.slice(0, 4)).toBe('x\u{1f389}x');
    expect(value.slice((2 ** 16) + 1, (2 ** 16) + 5)).toBe('x\u{1f389}x');
    expect(value.slice(-4)).toBe('x\u{1f389}x');
  });

  test('is held to the bound on strings, counted in UTF-16 code units', () => {
    const astral = fn(() => char('\u{1f389}'));

    StringUtil._testing_withMaxLength(4, () => {
      expect(/** @type {FabricString} */ (
        new FabricString('ab')._model_map(astral)).value)
        .toBe('\u{1f389}\u{1f389}');

      const calls = [];

      expect(() => new FabricString('abc')._model_map(fn((index) => {
        calls.push(index);
        return char('\u{1f389}');
      }))).toThrow(
        new FlanRuntimeError('Text too long: more than 4 UTF-16 code units.'));
      expect(calls).toStrictEqual([0, 1, 2]);
    });
  });
});
