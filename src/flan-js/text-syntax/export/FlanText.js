/**
 * The text of Flan strings and names, held as JS strings. A Flan string is a
 * sequence of code points, of which a surrogate may be one whatever is beside
 * it. A JS string is a sequence of UTF-16 code units, in which a lead surrogate
 * directly before a trail one is a pair, and stands for a single other code
 * point. So a **split surrogate pair**, the two as code points of their own,
 * has no JS string of its own, and this class defines a form for it:
 *
 * * Text with no split pair is the JS string of its code points, but for the
 *   case below.
 * * Between the halves of a split pair is a **mark**, `U+FFFF`, which stands
 *   for nothing.
 * * Where the text itself has a lead surrogate, then one or more `U+FFFF`, and
 *   then a trail surrogate, its form has one `U+FFFF` more there.
 *
 * So each text has exactly one form and each JS string is the form of exactly
 * one text: two texts are equal when their forms are `===`, and a form serves
 * as a `Map` key or a property's name. Nearly every text is its own form, and
 * {@link FlanText.hasMark} tells which is not. What counts, orders, measures,
 * encodes, or takes apart text has to ask that.
 *
 * What two texts make side by side is decided here (and in `TextBuilder`, for
 * many texts) and nowhere else, since `+` would make a pair of a lead surrogate
 * and a trail one. So whatever makes text of a program's texts (a literal's
 * runs and escapes, an array's elements, a template's pieces and holes) joins
 * them with one of these classes, and not with `+`, `join('')`, or a JS
 * template literal. Three things need not: text which is only for a person to
 * read, such as a message; a format's output, in which each unpaired surrogate
 * is an escape; and slices of one text, put back in the order they had in it.
 */
export class FlanText {
  //
  // Static members
  //

  /** @type {string} The mark. */
  static MARK = '\uffff';

  /** @type {number} The mark's code unit. */
  static #MARK_UNIT = 0xffff;

  /** @type {RegExp} Matcher for what has a mark in it, and nothing less. */
  static #MARKED = /[\ud800-\udbff]\uffff+[\udc00-\udfff]/;

  /**
   * @type {(text: string) => boolean} Function which does what {@link
   * #isWellFormed} does: the host's check (ECMAScript 2024), or, where it has
   * none, a pattern. (Under the `u` flag, a surrogate pair is one code point,
   * which the class does not match.)
   */
  static #IS_WELL_FORMED =
    (typeof (/** @type {*} */ (String.prototype)).isWellFormed === 'function')
      ? (text) => (/** @type {*} */ (text)).isWellFormed()
      : (text) => !/[\ud800-\udfff]/u.test(text);

  /**
   * @type {Uint16Array} Scratch space in which {@link #ofPoints} writes code
   * units, to make a string of as many as it holds at a time, since a call can
   * have only so many arguments.
   */
  static #UNITS = new Uint16Array(4096);

  /** @type {RegExp} Matcher for a split pair. */
  static #SPLIT_PAIR = /[\ud800-\udbff]\uffff[\udc00-\udfff]/;

  /** @type {RegExp} Matcher, global, for each mark. */
  static #MARKS = /(?<=[\ud800-\udbff])\uffff(?=\uffff*[\udc00-\udfff])/g;

  /**
   * @type {RegExp} Matcher, global, for each place in a JS string where the
   * form of its text has a mark more.
   */
  static #UNMARKED = /(?<=[\ud800-\udbff])(?=\uffff+[\udc00-\udfff])/g;

  /**
   * Gets a text's code points, each as a one-code-point string: a surrogate
   * pair, or one code unit.
   *
   * @param {string} text The text.
   * @returns {Array<string>} The code points.
   */
  static codePointsOf(text) {
    const result = [];

    for (const segment of FlanText.segmentsOf(text)) {
      for (const point of segment) {
        result.push(point);
      }
    }

    return result;
  }

  /**
   * Compares two texts by code point, a surrogate counting as itself: the
   * order of strings, and that which record keys are kept in. (JS's own
   * comparison is by UTF-16 code unit, which differs for the characters past
   * `U+FFFF`.)
   *
   * @param {string} a The first text.
   * @param {string} b The second text.
   * @returns {number} Negative, zero, or positive, in the usual way.
   */
  static compare(a, b) {
    const mark = FlanText.#MARK_UNIT;
    let   i    = 0;
    let   j    = 0;

    while ((i < a.length) && (j < b.length)) {
      const ca = /** @type {number} */ (a.codePointAt(i));
      const cb = /** @type {number} */ (b.codePointAt(j));

      if (ca !== cb) {
        // A mark, if one matters here, is one of the two or just before them.
        return ((ca === mark) || (cb === mark)
            || (a.charCodeAt(i - 1) === mark))
          ? FlanText.#compareByPoint(a, b)
          : (ca - cb);
      }

      i += (ca > 0xffff) ? 2 : 1;
      j += (cb > 0xffff) ? 2 : 1;
    }

    return (a.charCodeAt(i - 1) === mark)
      ? FlanText.#compareByPoint(a, b)
      : ((a.length - i) - (b.length - j));
  }

  /**
   * Finds a place where a text can be cut in two, each a text by itself, whose
   * code points are, one after the other, those of the whole. That is anywhere
   * but between the halves of a surrogate pair, or of a split one, beside its
   * mark.
   *
   * @param {string} text The text.
   * @param {number} index The index to look from.
   * @returns {number} The first such index at or after it, which is the text's
   *   length if there is none before the end.
   */
  static cutAt(text, index) {
    if (index >= text.length) {
      return text.length;
    }

    // The place is no good if there is a lead surrogate before it and a trail
    // one after it, with nothing but `U+FFFF`s between them.
    let before = index - 1;
    let after  = index;

    while (text.charCodeAt(before) === FlanText.#MARK_UNIT) {
      before--;
    }

    while (text.charCodeAt(after) === FlanText.#MARK_UNIT) {
      after++;
    }

    return (((text.charCodeAt(before) & ~0x3ff) === 0xd800)
        && ((text.charCodeAt(after) & ~0x3ff) === 0xdc00))
      ? (after + 1)
      : index;
  }

  /**
   * Indicates whether a text, put before another, could have the first part of
   * a split pair at its end: whether it ends with a lead surrogate, or one and
   * then `U+FFFF`s. Internal: for `TextBuilder` only.
   *
   * @param {string} text The text.
   * @returns {boolean} `true` iff so.
   */
  static endsOpen(text) {
    let at = text.length - 1;

    while (text.charCodeAt(at) === FlanText.#MARK_UNIT) {
      at--;
    }

    const unit = text.charCodeAt(at);

    return (unit >= 0xd800) && (unit <= 0xdbff);
  }

  /**
   * Gets the text of a text's first code points.
   *
   * @param {string} text The text.
   * @param {number} count The most code points to take, or `Infinity`.
   * @returns {string} The text of them, which is `text` if it has no more.
   */
  static firstOf(text, count) {
    if (text.length <= count) {
      return text;
    } else if (FlanText.hasMark(text)) {
      return FlanText.#firstOfMarked(text, count);
    }

    let end = 0;

    for (let i = 0; (i < count) && (end < text.length); i++) {
      end += (/** @type {number} */ (text.codePointAt(end)) > 0xffff) ? 2 : 1;
    }

    return text.slice(0, end);
  }

  /**
   * Gets the text which a JS string of UTF-16 holds, for one which comes from
   * outside: in a JS string from a host, `U+FFFF` is only itself. Only a string
   * with unpaired surrogates is not its own text.
   *
   * @param {string} string The JS string.
   * @returns {string} The text.
   */
  static fromUtf16(string) {
    return FlanText.hasMark(string)
      ? string.replace(FlanText.#UNMARKED, FlanText.MARK)
      : string;
  }

  /**
   * Indicates whether a text has a mark in it, so that its form is not just the
   * JS string of its code points.
   *
   * @param {string} text The text.
   * @returns {boolean} `true` iff so.
   */
  static hasMark(text) {
    // Asking first whether there is any unpaired surrogate costs next to
    // nothing, where the host has the means.
    return !FlanText.isWellFormed(text) && FlanText.#MARKED.test(text);
  }

  /**
   * Indicates whether a text has a split surrogate pair, and so has no UTF-16
   * and no FID1 encoding.
   *
   * @param {string} text The text.
   * @returns {boolean} `true` iff so.
   */
  static hasSplitPair(text) {
    return !FlanText.isWellFormed(text) && FlanText.#SPLIT_PAIR.test(text);
  }

  /**
   * Indicates whether a text has no unpaired surrogate, and so can be encoded
   * as UTF-8. Such a text is its own form.
   *
   * @param {string} text The text.
   * @returns {boolean} `true` iff it has none.
   */
  static isWellFormed(text) {
    return FlanText.#IS_WELL_FORMED(text);
  }

  /**
   * Joins two texts. For more than a few, one after another, a `TextBuilder`
   * costs less.
   *
   * @param {string} first The first text.
   * @param {string} second The text after it.
   * @returns {string} The two, joined.
   */
  static join(first, second) {
    // The shorter is asked first, and what it answers is nearly always `false`.
    // The longer may well be a text which is itself just joined, and to look at
    // that costs a copy of it, in some engines. A text which grows by a little
    // at a time would be copied at every step.
    const isSplit = (first.length < second.length)
      ? (FlanText.endsOpen(first) && FlanText.startsClosing(second))
      : (FlanText.startsClosing(second) && FlanText.endsOpen(first));

    return isSplit
      ? `${first}${FlanText.MARK}${second}`
      : (first + second);
  }

  /**
   * Counts a text's code points.
   *
   * @param {string} text The text.
   * @returns {number} The count.
   */
  static lengthOf(text) {
    let result = 0;

    for (const segment of FlanText.segmentsOf(text)) {
      for (let i = 0; i < segment.length; result++) {
        i += (/** @type {number} */ (segment.codePointAt(i)) > 0xffff) ? 2 : 1;
      }
    }

    return result;
  }

  /**
   * Gets the text which has the given code points: what {@link #pointsOf} takes
   * apart.
   *
   * @param {Uint32Array} points The code points.
   * @returns {string} The text.
   */
  static ofPoints(points) {
    const units  = FlanText.#UNITS;
    let   result = '';
    let   at     = 0;

    // Whether what is before ends with a lead surrogate, or one and then
    // `U+FFFF`s: see `endsOpen()`.
    let isOpen = false;

    for (let i = 0; i < points.length; i++) {
      const point = points[i];

      // A code point is two units at most: a pair, or a mark and a surrogate.
      if ((at + 2) > units.length) {
        result += String.fromCharCode.apply(
          null, /** @type {*} */ (units.subarray(0, at)));
        at = 0;
      }

      if (point > 0xffff) {
        units[at++] = 0xd7c0 + (point >> 10);
        units[at++] = 0xdc00 + (point & 0x3ff);
        isOpen      = false;
        continue;
      }

      const kind = point & ~0x3ff;

      if (isOpen && (kind === 0xdc00)) {
        units[at++] = FlanText.#MARK_UNIT;
      }

      units[at++] = point;
      isOpen      = (kind === 0xd800)
        || (isOpen && (point === FlanText.#MARK_UNIT));
    }

    return result + String.fromCharCode.apply(
      null, /** @type {*} */ (units.subarray(0, at)));
  }

  /**
   * Gets a text's code points, as numbers.
   *
   * @param {string} text The text.
   * @returns {Uint32Array} The code points.
   */
  static pointsOf(text) {
    const result = new Uint32Array(FlanText.lengthOf(text));
    let   at     = 0;

    for (const segment of FlanText.segmentsOf(text)) {
      for (let i = 0; i < segment.length; at++) {
        const point = /** @type {number} */ (segment.codePointAt(i));

        result[at]  = point;
        i          += (point > 0xffff) ? 2 : 1;
      }
    }

    return result;
  }

  /**
   * Gets the segments of a text: the pieces between its marks, each of which is
   * plain UTF-16 with no mark in it. A text with none is its one segment.
   *
   * @param {string} text The text.
   * @returns {Array<string>} The segments.
   */
  static segmentsOf(text) {
    return FlanText.hasMark(text) ? text.split(FlanText.#MARKS) : [text];
  }

  /**
   * Indicates whether a text, put after another, could have the last part of a
   * split pair at its start: whether it starts with a trail surrogate, or
   * `U+FFFF`s and then one. Internal: for `TextBuilder` only.
   *
   * @param {string} text The text.
   * @returns {boolean} `true` iff so.
   */
  static startsClosing(text) {
    let at = 0;

    while (text.charCodeAt(at) === FlanText.#MARK_UNIT) {
      at++;
    }

    const unit = text.charCodeAt(at);

    return (unit >= 0xdc00) && (unit <= 0xdfff);
  }

  /**
   * Gets the JS string of a text's code points, if it has one: any text but one
   * with a split surrogate pair.
   *
   * @param {string} text The text.
   * @returns {?string} The JS string, or `null` if there is none.
   */
  static toUtf16ElseNull(text) {
    if (!FlanText.hasMark(text)) {
      return text;
    }

    return FlanText.hasSplitPair(text)
      ? null
      : text.replace(FlanText.#MARKS, '');
  }

  /**
   * {@link #compare}, for texts of which either might have a mark.
   *
   * @param {string} a The first text.
   * @param {string} b The second text.
   * @returns {number} Negative, zero, or positive.
   */
  static #compareByPoint(a, b) {
    const pointsA = FlanText.codePointsOf(a);
    const pointsB = FlanText.codePointsOf(b);
    const length  = Math.min(pointsA.length, pointsB.length);

    for (let i = 0; i < length; i++) {
      if (pointsA[i] !== pointsB[i]) {
        return /** @type {number} */ (pointsA[i].codePointAt(0))
          - /** @type {number} */ (pointsB[i].codePointAt(0));
      }
    }

    return pointsA.length - pointsB.length;
  }

  /**
   * Does {@link #firstOf} for a text with a mark in it.
   *
   * @param {string} text The text.
   * @param {number} count The most code points to take.
   * @returns {string} The text of them.
   */
  static #firstOfMarked(text, count) {
    const segments = FlanText.segmentsOf(text);
    let   rest     = count;

    for (let i = 0; i < segments.length; i++) {
      const points = [...segments[i]];

      if (points.length > rest) {
        // The mark before this segment stays only if what is taken of it still
        // has the trail surrogate which the mark is for, as a join decides.
        return FlanText.join(segments.slice(0, i).join(FlanText.MARK),
          points.slice(0, rest).join(''));
      }

      rest -= points.length;
    }

    return text;
  }

  static {
    Object.freeze(this);
  }
}
