import {
  BaseFabricValue, FabricClass, FabricUserObject
} from '@this/data-model';
import { FlanArgError, FlanInternalError, FlanRuntimeError } from '@this/error';
import { IntfOutputSink, SpanKind } from '@this/output';
import { FlanText, IdentifierUtil } from '@this/text-syntax';
import {
  Base64Url, FormatLimits, Hex, StringUtil, TagSyntax
} from '@this/util';

import { CutLimits } from '#x/CutLimits';
import { IntfObjectWalk } from '#x/IntfObjectWalk';

/** @typedef {import('@this/data-model').FabricBlob} FabricBlob */
/** @typedef {import('@this/data-model').FabricIota} FabricIota */
/** @typedef {import('@this/data-model').FabricMessage} FabricMessage */
/** @typedef {import('@this/data-model').FabricObject} FabricObject */
/** @typedef {import('@this/data-model').FabricChar} FabricChar */
/** @typedef {import('@this/data-model').FabricQuant} FabricQuant */
/** @typedef {import('@this/data-model').FabricString} FabricString */
/**
 * @typedef {(tag: string, kind: string, spaced: boolean) => string}
 *   TypeTagText Function that makes the output text of a tag of the given
 *   kind: `pickle` for a pickle type tag, `hash` for a hash algorithm
 *   tag, or `quantUnit` for a quant's unit; `spaced` says whether the output
 *   is indented (and so a `\u{...}` escape of more than one code point
 *   in it is written with `, ` between them, and otherwise with `,`).
 */

/**
 * Writer of a value in FVAL1's layout, compact or indented, per the
 * manual's FVAL1 chapter, to an {@link IntfOutputSink}. An instance is the
 * state of one write. `Fval1Stringifier` is the entry point for FVAL1 text and
 * spans; this class is exported so that another form can use the layout and
 * differ only in how it writes a tag, how deep it writes, and whether and how
 * it writes the values FVAL1 has no form for (see the constructor), as the
 * `debug` writer (`@this/codec-debug`'s `DebugStringifier`) does to write every
 * value.
 *
 * A value nested deeper than the writer's limit (counted as FVAL1's reader
 * counts them) is a runtime error: the layout counts the depth
 * down as it descends, and throws at the container that would pass the limit,
 * before writing any of its text. A form which is never read back may give
 * limits past which its text is cut short instead (see `CutLimits`). The layout
 * is recursive, so it writes a value within the limit with the engine's call
 * stack, about 200 bytes of it per level.
 */
export class Fval1Writer {
  /** @type {IntfOutputSink} Where to write. */
  #out;

  /** @type {number} The most levels of nesting written. */
  #maxDepth;

  /**
   * @type {boolean} Whether a container nested past {@link #maxDepth} is cut
   * short, and not a runtime error.
   */
  #cutsDepth;

  /**
   * @type {number} The most items of a container written, or `Infinity`: see
   * `CutLimits`.
   */
  #maxItems;

  /**
   * @type {number} The most of a string or `blob` written, or `Infinity`: see
   * `CutLimits`.
   */
  #maxLength;

  /** @type {TypeTagText} Function that makes a tag's output text. */
  #tagText;

  /**
   * @type {?(() => IntfObjectWalk)} Function that walks what is written, if a
   * value FVAL1 has no form for (an `iota` or an `object`) is written, in a
   * form of the layout's own; or `null` if one is a runtime error.
   */
  #walkObjects;

  /**
   * @type {?IntfObjectWalk} What {@link #walkObjects} returned, or `null` until
   * the first `iota` or object is reached.
   */
  #walk = null;

  /**
   * @type {?Map<BaseFabricValue, number>} The number of the label of each
   * `iota` and object labeled so far, or `null` as {@link #walk} is.
   */
  #labels = null;

  /**
   * @type {string} One level of indentation of the indented form, as set by
   * {@link #writeIndented}.
   */
  #indentUnit = '';

  /**
   * Constructs an instance, the state of one write. By default it writes as
   * FVAL1 does; a form that differs only in how it writes a tag and how deep
   * it writes gives its own.
   *
   * @param {IntfOutputSink} out Where to write.
   * @param {number} [maxDepth] The most levels of nesting to write, counted as
   *   FVAL1's reader counts them: each array, record, and pickle is a
   *   level, and a message is two, itself and its argument list. A value
   *   nested deeper is a runtime error. Default
   *   `FormatLimits.MAX_DEPTH`, what FVAL1 reads; `Infinity` for no limit, for
   *   a form that is never read back.
   * @param {TypeTagText} [tagText] Function that makes the output text of
   *   a tag (a pickle type tag, a hash algorithm tag, or a quant's unit),
   *   the only difference in writing that the layout allows. Default FVAL1's,
   *   which writes a pickle tag only if it fits the type tag syntax, and a
   *   hash tag or a unit only if it fits the tag syntax (both `@this/util`'s
   *   `TagSyntax`), as itself, and throws a runtime error for any other.
   * @param {?(() => IntfObjectWalk)} [walkObjects] Function that walks the
   *   value to be written, to write the values FVAL1 has no form for; or
   *   `null`, the default and FVAL1's, to throw a runtime error for one. It is
   *   called once, when the first of them is reached, before that is written,
   *   and so not at all for a value with none. An `iota` or an `object` is
   *   written by its class and its `iota`'s name or number: `#Iota(<name>)`,
   *   `#OutputStream(stdout)`, `#Class(Int)`, `#Point(<sequence>)` (see
   *   {@link #identity}). One which the walk has a state for has that after it,
   *   as a record: `#Point(<sequence>) { ... }`. One which the walk has as
   *   repeated has a label, `#<n>=`, before it the first time, and is `#<n>`
   *   alone each time after that, with `<n>` counting from `1` in the order
   *   written.
   * @param {?CutLimits} [cutLimits] The limits past which the text is cut
   *   short, whose depth is then the one which counts, in place of `maxDepth`;
   *   or `null`, the default and FVAL1's, to cut nothing. In place of what is
   *   left out, the size of the whole is written (see {@link #cut}).
   */
  constructor(out, maxDepth = FormatLimits.MAX_DEPTH,
      tagText = Fval1Writer.#fval1TagText, walkObjects = null,
      cutLimits = null) {
    this.#out         = out;
    this.#maxDepth    = cutLimits?.maxDepth ?? maxDepth;
    this.#cutsDepth   = (cutLimits !== null);
    this.#maxItems    = cutLimits?.maxItems ?? Infinity;
    this.#maxLength   = cutLimits?.maxLength ?? Infinity;
    this.#tagText     = tagText;
    this.#walkObjects = walkObjects;
  }

  //
  // Instance members
  //

  /**
   * Writes a value in compact form.
   *
   * @param {BaseFabricValue} value The value.
   * @throws {FlanRuntimeError} Thrown if the value has a tag that the
   *   writer's tag function throws for, nests deeper than its limit, or holds
   *   a value which this writer does not write.
   */
  writeCompact(value) {
    BaseFabricValue.mustBeValue(value);
    this.#compact(value, this.#maxDepth);
  }

  /**
   * Writes a value in indented form, its first line placed by the
   * caller.
   *
   * @param {BaseFabricValue} value The value.
   * @param {number} [indent] The number of spaces per level of
   *   indentation, a positive integer. Default
   *   {@link Fval1Writer.DEFAULT_INDENT}.
   * @throws {FlanRuntimeError} Thrown if the value has a tag that the
   *   writer's tag function throws for, nests deeper than its limit, or holds
   *   a value which this writer does not write.
   */
  writeIndented(value, indent = Fval1Writer.DEFAULT_INDENT) {
    BaseFabricValue.mustBeValue(value);

    if (!(Number.isSafeInteger(indent) && (indent >= 1))) {
      throw FlanArgError.mustBe('indent', 'positive integer');
    }

    this.#indentUnit = ' '.repeat(indent);

    if (value.typeName === 'string') {
      // The lines of a string that is the whole of what is written are not
      // indented.
      this.#string(/** @type {FabricString} */ (value), '');
    } else {
      this.#indented(value, '', this.#maxDepth);
    }
  }

  /**
   * Writes a value in compact form.
   *
   * @param {BaseFabricValue} value The value.
   * @param {number} levels How many more levels of nesting may open here.
   * @throws {FlanRuntimeError} Thrown if the value nests deeper than
   *   that.
   */
  #compact(value, levels) {
    const out = this.#out;

    switch (value.typeName) {
      case 'array': {
        if (levels === 0) {
          this.#cutContainer(
            '[', value.length === 0, value.size, ']', false);
          break;
        }

        const items = value.items();
        let   count = 0;
        out.emit(SpanKind.DELIMITER, '[');
        while (items.next()) {
          if (items.index !== 0) {
            out.emit(SpanKind.PUNCTUATION, ',');
          }
          if (count++ === this.#maxItems) {
            this.#cut(value.size, false);
            break;
          }
          if (items.holeCount === 0) {
            this.#compact(items.element, levels - 1);
          } else {
            this.#holes(items.holeCount, false);
          }
        }
        out.emit(SpanKind.DELIMITER, ']');
        break;
      }

      case 'blob': {
        const blob   = /** @type {FabricBlob} */ (value);
        const length = Math.min(blob.length, this.#maxLength);
        out.emit(SpanKind.KEYWORD, Fval1Writer.#HEX_MARKER);
        out.emit(SpanKind.DELIMITER, '[');
        if (length !== 0) {
          out.emit(SpanKind.BLOB, Fval1Writer.#hexOf(blob, 0, length));
        }
        if (length !== blob.length) {
          this.#cut(blob.length, false);
        }
        out.emit(SpanKind.DELIMITER, ']');
        break;
      }

      case 'hash': {
        const tag = this.#tagText(value.tag.string, 'hash', false);
        const payload = Fval1Writer.#base64urlOf(value.blob);
        out.emit(SpanKind.KEYWORD, Fval1Writer.#BASE64_MARKER);
        out.emit(SpanKind.DELIMITER, '[');
        out.emit(SpanKind.TYPE, tag);
        out.emit(SpanKind.PUNCTUATION, ':');
        if (payload !== '') {
          out.emit(SpanKind.BLOB, payload);
        }
        out.emit(SpanKind.DELIMITER, ']');
        break;
      }

      case 'iota':
      case 'object': {
        this.#object(value, null, levels);
        break;
      }

      case 'message': {
        this.#message(/** @type {FabricMessage} */ (value), null, levels);
        break;
      }

      case 'pickle': {
        if (levels === 0) {
          this.#cutPickle(value, false);
        } else {
          this.#compactPickle(value, levels - 1);
        }
        break;
      }

      case 'quant': {
        this.#quant(/** @type {FabricQuant} */ (value), false);
        break;
      }

      case 'record': {
        if (levels === 0) {
          this.#cutContainer(
            '{', value.size === 0, value.size, '}', false);
          break;
        }

        let count = 0;
        out.emit(SpanKind.DELIMITER, '{');
        for (const key of value.keys()) {
          if (count !== 0) {
            out.emit(SpanKind.PUNCTUATION, ',');
          }
          if (count === this.#maxItems) {
            this.#cut(value.size, false);
            break;
          }
          count++;
          out.emit(SpanKind.KEY, Fval1Writer.#keyText(key, false));
          out.emit(SpanKind.PUNCTUATION, ':');
          this.#compact(value.getElseNull(key), levels - 1);
        }
        out.emit(SpanKind.DELIMITER, '}');
        break;
      }

      case 'string': {
        this.#string(/** @type {FabricString} */ (value), null);
        break;
      }

      default: {
        this.#atom(value, false);
        break;
      }
    }
  }

  /**
   * Writes a value in indented form, at the given indentation. The
   * first line written carries no indentation (the caller places it);
   * subsequent lines are indented relative to `indent`.
   *
   * @param {BaseFabricValue} value The value.
   * @param {string} indent The indentation of the value's nesting level.
   * @param {number} levels How many more levels of nesting may open here.
   * @throws {FlanRuntimeError} Thrown if the value nests deeper than
   *   that.
   */
  #indented(value, indent, levels) {
    const out = this.#out;

    switch (value.typeName) {
      case 'array': {
        if (levels === 0) {
          this.#cutContainer(
            '[', value.length === 0, value.size, ']', true);
          break;
        }

        const items = value.items();
        const inner = indent + this.#indentUnit;
        let   count = 0;
        out.emit(SpanKind.DELIMITER, '[');
        while (items.next()) {
          if (items.index !== 0) {
            out.emit(SpanKind.PUNCTUATION, ',');
          }
          out.newline(inner);
          if (count++ === this.#maxItems) {
            this.#cut(value.size, true);
            break;
          }
          if (items.holeCount === 0) {
            this.#indented(items.element, inner, levels - 1);
          } else {
            this.#holes(items.holeCount, true);
          }
        }
        if (items.index !== 0) {
          out.newline(indent);
        }
        out.emit(SpanKind.DELIMITER, ']');
        break;
      }

      case 'blob': {
        this.#indentedBlob(value, indent);
        break;
      }

      case 'hash': {
        this.#indentedHash(value, indent);
        break;
      }

      case 'iota':
      case 'object': {
        this.#object(value, indent, levels);
        break;
      }

      case 'message': {
        this.#message(/** @type {FabricMessage} */ (value), indent, levels);
        break;
      }

      case 'pickle': {
        if (levels === 0) {
          this.#cutPickle(value, true);
        } else {
          this.#indentedPickle(value, indent, levels - 1);
        }
        break;
      }

      case 'quant': {
        this.#quant(/** @type {FabricQuant} */ (value), true);
        break;
      }

      case 'record': {
        if (levels === 0) {
          this.#cutContainer(
            '{', value.size === 0, value.size, '}', true);
          break;
        }

        const inner = indent + this.#indentUnit;
        let   count = 0;
        out.emit(SpanKind.DELIMITER, '{');
        for (const key of value.keys()) {
          if (count !== 0) {
            out.emit(SpanKind.PUNCTUATION, ',');
          }
          out.newline(inner);
          if (count === this.#maxItems) {
            this.#cut(value.size, true);
            break;
          }
          count++;
          out.emit(SpanKind.KEY, Fval1Writer.#keyText(key, true));
          out.emit(SpanKind.PUNCTUATION, ':');
          out.emit(SpanKind.WHITESPACE, ' ');
          this.#indented(value.getElseNull(key), inner, levels - 1);
        }
        if (count !== 0) {
          out.newline(indent);
        }
        out.emit(SpanKind.DELIMITER, '}');
        break;
      }

      case 'string': {
        this.#string(
          /** @type {FabricString} */ (value), indent + this.#indentUnit);
        break;
      }

      default: {
        this.#atom(value, true);
        break;
      }
    }
  }

  /**
   * Writes a string, or as much of it as {@link #maxLength} allows: in the
   * indented form, as a multi-line string if what is written of it has a
   * newline in it. What stands for the rest is after the closing quotes, in
   * parentheses, since between them it would be text of the string's.
   *
   * @param {FabricString} string The string.
   * @param {?string} indentation The indentation of the lines after the first,
   *   if it is written as a multi-line string, or `null` for compact form.
   */
  #string(string, indentation) {
    const out    = this.#out;
    const spaced = (indentation !== null);
    const whole  = string.text;
    const text   = FlanText.firstOf(whole, this.#maxLength);

    if (spaced && text.includes('\n')) {
      this.#multiLineString(text, indentation);
    } else {
      out.emit(SpanKind.STRING, Fval1Writer.#stringText(text, spaced));
    }

    if (text !== whole) {
      out.emit(SpanKind.DELIMITER, '(');
      this.#cut(string.size, spaced);
      out.emit(SpanKind.DELIMITER, ')');
    }
  }

  /**
   * Writes a string as a multi-line string: the opening run of quotes where
   * the value starts, then each line of the string's content on a line of
   * its own, and then the closing run on a line of its own, the content
   * lines and the closing run at the given indentation. An empty content
   * line is written with no indentation. If the string does not end with a
   * newline, a `-` is written just before the closing run. The runs are of
   * three quotes, or of as many as it takes to be one more than the most
   * quotes any content line begins with, after a `-` or not.
   *
   * @param {string} string The string, which has a newline in it.
   * @param {string} indentation The indentation of the content lines and of
   *   the closing run.
   */
  #multiLineString(string, indentation) {
    const out    = this.#out;
    const quotes = '"'.repeat(Fval1Writer.#multiLineQuoteCount(string));

    out.emit(SpanKind.STRING, quotes);

    // We take the lines one at a time, and do not split the string into an
    // array of them: the engine fails fatally, in a way nothing can catch,
    // on making an array of more than about 2^27 elements.
    const endsLine = string.endsWith('\n');

    for (let start = 0; start < string.length;) {
      const end  = string.indexOf('\n', start);
      const last = (end === -1);
      const text =
        StringUtil.escapeLine(
          string.slice(start, last ? string.length : end), true);

      if (text === '') {
        out.newline('');
      } else {
        out.newline(indentation);
        out.emit(SpanKind.STRING, text);
      }

      if (last) {
        break;
      }

      start = end + 1;
    }

    // The string has a newline in it, so one which does not end with a
    // newline has a last line, of some text, for the `-` to follow.
    out.newline(indentation);
    out.emit(SpanKind.STRING, endsLine ? quotes : `-${quotes}`);
  }

  /**
   * Writes what stands for the part of a value which is cut: the size of the
   * whole value. No value is written so, in this form or in FVAL1.
   *
   * @param {number} size The size of the value: what its model method `get
   *   size` gives, or for a message, which has none, how many arguments it has.
   * @param {boolean} spaced Whether the output is indented.
   */
  #cut(size, spaced) {
    this.#out.emit(
      SpanKind.KEYWORD, `${Fval1Writer.#CUT}${spaced ? ' ' : ''}size ${size}`);
  }

  /**
   * Writes a container which is nested too deep to write any of what is in it,
   * on one line, or throws if this writer cuts nothing. One with nothing in it
   * is written as it is anywhere.
   *
   * @param {string} open Its opening bracket.
   * @param {boolean} isEmpty Whether it has nothing in it to write. (An array
   *   of holes alone has, though its size is `0`.)
   * @param {number} size Its size (see {@link #cut}).
   * @param {string} close Its closing bracket.
   * @param {boolean} spaced Whether the output is indented.
   * @throws {FlanRuntimeError} Thrown if this writer does not cut.
   */
  #cutContainer(open, isEmpty, size, close, spaced) {
    this.#mustCutDepth();

    const out   = this.#out;
    const space = spaced && (open === '{');

    out.emit(SpanKind.DELIMITER, open);

    if (!isEmpty) {
      if (space) {
        out.emit(SpanKind.WHITESPACE, ' ');
      }
      this.#cut(size, spaced);
      if (space) {
        out.emit(SpanKind.WHITESPACE, ' ');
      }
    }

    out.emit(SpanKind.DELIMITER, close);
  }

  /**
   * Writes a pickle which is nested too deep to write its payload, or throws if
   * this writer cuts nothing. A payload has no size of its own to give.
   *
   * @param {BaseFabricValue} pickle The pickle.
   * @param {boolean} spaced Whether the output is indented.
   * @throws {FlanRuntimeError} Thrown if this writer does not cut.
   */
  #cutPickle(pickle, spaced) {
    this.#mustCutDepth();

    const out = this.#out;

    out.emit(SpanKind.TYPE, this.#pickleTagText(pickle, spaced));
    out.emit(SpanKind.DELIMITER, '(');
    out.emit(SpanKind.KEYWORD, Fval1Writer.#CUT);
    out.emit(SpanKind.DELIMITER, ')');
  }

  /**
   * Checks that this writer cuts a value which is nested too deep, throwing if
   * it does not.
   *
   * @throws {FlanRuntimeError} Thrown if it does not.
   */
  #mustCutDepth() {
    if (!this.#cutsDepth) {
      throw FlanRuntimeError.cannotWriteTooDeep(FormatLimits.MAX_DEPTH);
    }
  }

  /**
   * Writes a `hash` value in indented form: on one line if its
   * payload is short enough, otherwise with the payload broken into lines,
   * each one level in. A space separates the `:` from a payload on the same
   * line, as it separates a record's key from its value.
   *
   * @param {BaseFabricValue} hash The hash.
   * @param {string} indent The indentation of the value's nesting level.
   */
  #indentedHash(hash, indent) {
    const out = this.#out;

    const tag     = this.#tagText(hash.tag.string, 'hash', true);
    const payload = Fval1Writer.#base64urlOf(hash.blob);
    const perLine = Fval1Writer.#HASH_CHARS_PER_LINE;
    const inner   = indent + this.#indentUnit;

    out.emit(SpanKind.KEYWORD, Fval1Writer.#BASE64_MARKER);
    out.emit(SpanKind.DELIMITER, '[');
    out.emit(SpanKind.TYPE, tag);
    out.emit(SpanKind.PUNCTUATION, ':');

    if (payload.length > perLine) {
      // Lines of one group each.
      out.emitLines(SpanKind.BLOB, payload, perLine, perLine, inner);
      out.newline(indent);
    } else if (payload !== '') {
      out.emit(SpanKind.WHITESPACE, ' ');
      out.emit(SpanKind.BLOB, payload);
    }

    out.emit(SpanKind.DELIMITER, ']');
  }

  /**
   * Makes the text a pickle begins with: the `#` marker and the tag, one
   * piece (as a symbol's `@` is part of its piece).
   *
   * @param {BaseFabricValue} pickle The pickle.
   * @param {boolean} spaced Whether the output is indented.
   * @returns {string} The text.
   * @throws {FlanRuntimeError} Thrown if the tag cannot be written.
   */
  #pickleTagText(pickle, spaced) {
    return `#${this.#tagText(pickle.tag.string, 'pickle', spaced)}`;
  }

  /**
   * Writes a pickle in compact form: the tag text (`#<tag>`), then the
   * payload, directly if it is an array or a record and in parentheses
   * otherwise.
   *
   * @param {BaseFabricValue} pickle The pickle.
   * @param {number} levels How many more levels of nesting may open in the
   *   payload's place.
   */
  #compactPickle(pickle, levels) {
    const out     = this.#out;
    const payload = pickle.payload;

    out.emit(SpanKind.TYPE, this.#pickleTagText(pickle, false));

    if (Fval1Writer.#isBracketed(payload)) {
      this.#compact(payload, levels);
    } else {
      out.emit(SpanKind.DELIMITER, '(');
      this.#compact(payload, levels);
      out.emit(SpanKind.DELIMITER, ')');
    }
  }

  /**
   * Writes a pickle in indented form: as {@link #compactPickle},
   * with a space between the tag text and an array or record payload, and
   * the payload at the value's own level.
   *
   * @param {BaseFabricValue} pickle The pickle.
   * @param {string} indent The indentation of the value's nesting level.
   * @param {number} levels How many more levels of nesting may open in the
   *   payload's place.
   */
  #indentedPickle(pickle, indent, levels) {
    const out     = this.#out;
    const payload = pickle.payload;

    out.emit(SpanKind.TYPE, this.#pickleTagText(pickle, true));

    if (Fval1Writer.#isBracketed(payload)) {
      out.emit(SpanKind.WHITESPACE, ' ');
      this.#indented(payload, indent, levels);
    } else {
      out.emit(SpanKind.DELIMITER, '(');
      this.#indented(payload, indent, levels);
      out.emit(SpanKind.DELIMITER, ')');
    }
  }

  /**
   * Writes a `quant` value, always on one line: `#quant(<unit>:<value>)`,
   * with a space after the `:` in indented form, as a record's `:`
   * has.
   *
   * @param {FabricQuant} quant The quant.
   * @param {boolean} spaced Whether the output is indented, which
   *   spaces after the `:`.
   */
  #quant(quant, spaced) {
    const out  = this.#out;
    const unit = this.#tagText(quant.unit.string, 'quantUnit', spaced);

    out.emit(SpanKind.KEYWORD, Fval1Writer.#QUANT_MARKER);
    out.emit(SpanKind.DELIMITER, '(');
    out.emit(SpanKind.TYPE, unit);
    out.emit(SpanKind.PUNCTUATION, ':');
    if (spaced) {
      out.emit(SpanKind.WHITESPACE, ' ');
    }
    this.#atom(quant.value, spaced);
    out.emit(SpanKind.DELIMITER, ')');
  }

  /**
   * Writes an unstructured (or barely structured) value, which is the same
   * in both formats but for the spaces in a `\u{...}` escape of more than
   * one code point.
   *
   * @param {BaseFabricValue} value The value.
   * @param {boolean} spaced Whether the output is indented.
   */
  #atom(value, spaced) {
    const out = this.#out;

    switch (value.typeName) {
      case 'boolean': {
        out.emit(SpanKind.BOOLEAN, value.value ? 'true' : 'false');
        return;
      }

      case 'char': {
        const { text } = /** @type {FabricChar} */ (value);
        out.emit(SpanKind.KEYWORD, Fval1Writer.#CHAR_MARKER);
        out.emit(SpanKind.DELIMITER, '(');
        out.emit(SpanKind.STRING, Fval1Writer.#stringText(text, spaced));
        out.emit(SpanKind.DELIMITER, ')');
        return;
      }

      case 'float': {
        out.emit(SpanKind.FLOAT, Fval1Writer.#floatText(value.value));
        return;
      }

      case 'int': {
        out.emit(SpanKind.INT, value.value.toString());
        return;
      }

      case 'null': {
        out.emit(SpanKind.NULL, 'null');
        return;
      }

      case 'symbol': {
        out.emit(
          SpanKind.SYMBOL, Fval1Writer.#symbolText(value.string, spaced));
        return;
      }

      case 'undefined': {
        out.emit(SpanKind.NULL, 'undefined');
        return;
      }
    }

    throw FlanInternalError.unexpectedTypeName(value.typeName);
  }

  /**
   * Writes what identifies a value FVAL1 has no form for: `#` and the name of
   * its class, and in parentheses what tells the value from
   * others of its class. The class of a class is written `Class`, whatever
   * its metaclass. What tells the value from others is the name of its
   * `iota` if that has one, and otherwise the `iota`'s sequence number; but
   * for an object of a class a program defines, whose `iota` is named after
   * its class, it is the sequence number always. A class's name is written
   * as it is if it is an identifier, and as a string otherwise.
   *
   * @param {BaseFabricValue} value The value, an `iota` or an `object`.
   * @param {boolean} spaced Whether the output is indented.
   */
  #identity(value, spaced) {
    const out       = this.#out;
    const iota      = (value.typeName === 'iota')
      ? /** @type {FabricIota} */ (value)
      : /** @type {FabricObject} */ (value).iota;
    const className = (value instanceof FabricClass)
      ? FabricClass.CLASS.classNameString
      : value.className;
    const name      = (value instanceof FabricUserObject) ? null : iota.name;

    out.emit(SpanKind.TYPE, `#${Fval1Writer.#nameText(className, spaced)}`);
    out.emit(SpanKind.DELIMITER, '(');

    if (name === null) {
      out.emit(SpanKind.INT, iota.sequence.toString());
    } else {
      out.emit(SpanKind.SYMBOL, Fval1Writer.#keyText(name, spaced));
    }

    out.emit(SpanKind.DELIMITER, ')');
  }

  /**
   * Writes a value FVAL1 has no form for, an `iota` or an `object`, if this
   * writer writes them: its label, if it is to have one, and then, unless it
   * has been written already under that label, its identity and the state there
   * is for it.
   *
   * @param {BaseFabricValue} value The value.
   * @param {?string} indent The indentation of the value's nesting level, or
   *   `null` for compact form.
   * @param {number} levels How many more levels of nesting may open here.
   * @throws {FlanRuntimeError} Thrown if this writer does not write them.
   */
  #object(value, indent, levels) {
    if (this.#walkObjects === null) {
      throw FlanRuntimeError.fval1CannotWriteClass(value.className);
    }

    if (this.#walk === null) {
      this.#walk   = this.#walkObjects();
      this.#labels = new Map();
    }

    const out    = this.#out;
    const walk   = this.#walk;
    const labels = /** @type {Map<BaseFabricValue, number>} */ (this.#labels);

    if (walk.repeated.has(value)) {
      const label = labels.get(value);

      if (label !== undefined) {
        out.emit(SpanKind.KEYWORD, `#${label}`);
        return;
      }

      labels.set(value, labels.size + 1);
      out.emit(SpanKind.KEYWORD, `#${labels.size}=`);
    }

    const spaced = (indent !== null);
    const state  = walk.states.get(value);

    this.#identity(value, spaced);

    if (state !== undefined) {
      out.emit(SpanKind.WHITESPACE, ' ');

      if (spaced) {
        this.#indented(state, indent, levels);
      } else {
        this.#compact(state, levels);
      }
    }
  }

  /**
   * Writes a message: `#.` and its name, one piece, then its arguments in
   * parentheses, the positional ones and then the keyword ones, each keyword
   * and its value as a record's key and value are written, in the order of
   * the keywords. In indented form, a message with arguments has each on a
   * line of its own, one level in, and its `)` on a line of its own, as an
   * array's elements and `]` are; one with none is `#.<name>()`. The message
   * is a level of nesting, and its argument list another.
   *
   * @param {FabricMessage} message The message.
   * @param {?string} indent The indentation of the value's nesting level, or
   *   `null` for compact form.
   * @param {number} levels How many more levels of nesting may open here.
   */
  #message(message, indent, levels) {
    const out      = this.#out;
    const spaced   = (indent !== null);
    const nameText = `#.${Fval1Writer.#nameText(message.name.string, spaced)}`;
    const size     = message.args.length + message.keywords.size;

    if (levels < 2) {
      this.#mustCutDepth();
      out.emit(SpanKind.TYPE, nameText);
      this.#cutContainer('(', size === 0, size, ')', spaced);
      return;
    }

    const inner    = spaced ? (indent + this.#indentUnit) : '';
    const args     = message.args.items();
    const keywords = message.keywords;
    let   count    = 0;

    // Starts an argument, or cuts the message short there. Returns whether it
    // started one.
    const startArg = () => {
      if (count !== 0) {
        out.emit(SpanKind.PUNCTUATION, ',');
      }
      if (spaced) {
        out.newline(inner);
      }
      if (count === this.#maxItems) {
        this.#cut(size, spaced);
        return false;
      }
      count++;
      return true;
    };

    const writeValue = (value) => {
      if (spaced) {
        this.#indented(value, inner, levels - 2);
      } else {
        this.#compact(value, levels - 2);
      }
    };

    out.emit(SpanKind.TYPE, nameText);
    out.emit(SpanKind.DELIMITER, '(');

    let isCut = false;

    // The positional arguments have no holes.
    while (!isCut && args.next()) {
      isCut = !startArg();
      if (!isCut) {
        writeValue(args.element);
      }
    }

    for (const key of isCut ? [] : keywords.keys()) {
      if (!startArg()) {
        break;
      }
      out.emit(SpanKind.KEY, Fval1Writer.#nameText(key, spaced));
      out.emit(SpanKind.PUNCTUATION, ':');
      if (spaced) {
        out.emit(SpanKind.WHITESPACE, ' ');
      }
      writeValue(keywords.getElseNull(key));
    }

    if (spaced && (count !== 0)) {
      out.newline(indent);
    }

    out.emit(SpanKind.DELIMITER, ')');
  }

  /**
   * Writes a run of holes: `hole` for one, `hole * <N>` (indented) or
   * `hole*<N>` (compact) for more.
   *
   * @param {number} holes The count.
   * @param {boolean} spaced Whether to space around the `*`.
   */
  #holes(holes, spaced) {
    const out = this.#out;

    out.emit(SpanKind.KEYWORD, 'hole');

    if (holes !== 1) {
      if (spaced) {
        out.emit(SpanKind.WHITESPACE, ' ');
      }
      out.emit(SpanKind.PUNCTUATION, '*');
      if (spaced) {
        out.emit(SpanKind.WHITESPACE, ' ');
      }
      out.emit(SpanKind.INT, String(holes));
    }
  }

  /**
   * Writes a `blob` value in indented form: on one line if it is
   * short enough, otherwise broken into lines, each one level in. Either way
   * the bytes go in groups of four. We write the lines of a long value a
   * slice of them at a time, making each slice's digits at once and leaving
   * the layout to the sink.
   *
   * @param {FabricBlob} blob The value.
   * @param {string} indent The indentation of the value's nesting level.
   */
  #indentedBlob(blob, indent) {
    const out = this.#out;

    const perLine = Fval1Writer.#BYTES_PER_LINE;
    const inner   = indent + this.#indentUnit;
    const length  = Math.min(blob.length, this.#maxLength);
    const isCut   = (length !== blob.length);

    out.emit(SpanKind.KEYWORD, Fval1Writer.#HEX_MARKER);
    out.emit(SpanKind.DELIMITER, '[');

    if (length <= perLine) {
      // The digits at once, then each group's from them.
      const hex = Fval1Writer.#hexOf(blob, 0, length);

      for (let i = 0; i < hex.length; i += 8) {
        if (i !== 0) {
          out.emit(SpanKind.WHITESPACE, ' ');
        }
        out.emit(SpanKind.BLOB, hex.slice(i, i + 8));
      }

      if (isCut) {
        out.emit(SpanKind.WHITESPACE, ' ');
        this.#cut(blob.length, true);
      }
    } else {
      // Whole lines, no more of them than a string can hold the digits of
      // (as it can a line's, unless the limit is lowered below that).
      const slice = perLine * Math.max(1, Math.min(
        Fval1Writer.#LINES_PER_SLICE,
        Math.floor(StringUtil.MAX_LENGTH / (perLine * 2))));

      for (let i = 0; i < length; i += slice) {
        const hex =
          Fval1Writer.#hexOf(blob, i, Math.min(i + slice, length));

        out.emitLines(SpanKind.BLOB, hex, perLine * 2, 8, inner);
      }

      if (isCut) {
        out.newline(inner);
        this.#cut(blob.length, true);
      }

      out.newline(indent);
    }

    out.emit(SpanKind.DELIMITER, ']');
  }

  //
  // Static members
  //

  /**
   * @type {RegExp} Matcher for the quotes that a line of a multi-line
   * string's content begins with, after any spaces and then a `-` if there
   * is one, for matching at a line's start (as a sticky copy does).
   */
  static #LEADING_QUOTES_REGEX = / *-?("+)/;

  /**
   * @type {number} The fewest quotes in the opening and closing runs of a
   * multi-line string.
   */
  static #MIN_MULTI_LINE_QUOTES = 3;

  /**
   * @type {number} The number of spaces per level of indentation of the
   * indented form, when the caller gives none.
   */
  static DEFAULT_INDENT = 2;

  /**
   * @type {string} The `#` and base with which a `blob` value is written,
   * always in hex.
   */
  static #HEX_MARKER = '#0x';

  /**
   * @type {string} The `#` and base with which a `hash` value is written,
   * always in base64.
   */
  static #BASE64_MARKER = '#base64';

  /** @type {string} What a part which is cut begins with. */
  static #CUT = '...';

  /** @type {string} The `#` and word with which a `char` value is written. */
  static #CHAR_MARKER = '#char';

  /** @type {string} The `#` and word with which a `quant` value is written. */
  static #QUANT_MARKER = '#quant';

  /**
   * @type {number} How many bytes of a `blob` value fit on one line in
   * indented form: a value of this many or fewer is written on a
   * single line, and a longer one is broken into lines of this many.
   */
  static #BYTES_PER_LINE = 32;

  /**
   * @type {number} How many lines of a `blob` value broken into lines are
   * converted to digits at a time: enough that each slice's fixed cost is
   * small, few enough that its digits stay small.
   */
  static #LINES_PER_SLICE = 1024;

  /**
   * @type {number} How many base64 characters of a hash payload go on one
   * line in indented form, and the most a payload may have while
   * staying on the form's single line.
   */
  static #HASH_CHARS_PER_LINE = 48;

  /**
   * Encodes a blob's bytes as base64url, as a hash's payload is written.
   *
   * @param {FabricBlob} blob The blob.
   * @returns {string} The digits.
   */
  static #base64urlOf(blob) {
    Base64Url.checkEncodable(blob.length);

    // The encoder only reads the buffer, and does not keep it.
    return Base64Url.encode(blob._unsafe_borrowBuffer());
  }

  /**
   * Makes FVAL1's output text of a tag: the tag itself, if it fits the type
   * tag syntax (a pickle tag) or the tag syntax (a hash tag or a unit).
   *
   * @param {string} tag The tag's text, its symbol's string.
   * @param {string} kind The kind of tag: `pickle`, `hash`, or
   *   `quantUnit`.
   * @returns {string} The text.
   * @throws {FlanRuntimeError} Thrown if the tag is outside the syntax.
   */
  static #fval1TagText(tag, kind) {
    switch (kind) {
      case 'pickle': {
        if (TagSyntax.isTypeTag(tag)) {
          return tag;
        }
        throw FlanRuntimeError.fval1PickleTagNotWritable(tag);
      }

      case 'hash': {
        if (TagSyntax.isTag(tag)) {
          return tag;
        }
        throw FlanRuntimeError.fval1HashTagNotWritable(tag);
      }

      default: {
        if (TagSyntax.isTag(tag)) {
          return tag;
        }
        throw FlanRuntimeError.fval1QuantUnitNotWritable(tag);
      }
    }
  }

  /**
   * Converts a float to text, per the manual's `float` page: ECMAScript
   * `Number::toString`, plus a trailing `.0` when the result would otherwise
   * look like an integer (and `-0.0` for negative zero), and `infinity` /
   * `-infinity` / `nan`.
   *
   * @param {number} value The float.
   * @returns {string} The text.
   */
  static #floatText(value) {
    if (!Number.isFinite(value)) {
      if (Number.isNaN(value)) {
        return 'nan';
      }
      return (value > 0) ? 'infinity' : '-infinity';
    } else if (Object.is(value, -0)) {
      return '-0.0';
    }

    // `Number::toString` writes a whole number below 1e21 as bare digits,
    // and anything else with a `.` or an exponent.
    const text = String(value);

    return (Number.isInteger(value) && (Math.abs(value) < 1e21))
      ? `${text}.0`
      : text;
  }

  /**
   * Converts a range of a blob's bytes to lower case hex.
   *
   * @param {FabricBlob} blob The blob.
   * @param {number} start The index of the first byte to convert.
   * @param {number} end The index just past the last.
   * @returns {string} The hex.
   */
  static #hexOf(blob, start, end) {
    Hex.checkEncodable(end - start);

    // The encoder only reads the bytes, and does not keep them.
    return Hex.encode(blob._unsafe_borrowBuffer(start, end));
  }

  /**
   * Indicates whether a pickle's payload is written directly after the
   * tag, with its own brackets (an array or a record), rather than in
   * parentheses.
   *
   * @param {BaseFabricValue} payload The payload.
   * @returns {boolean} `true` iff so.
   */
  static #isBracketed(payload) {
    const typeName = payload.typeName;

    return (typeName === 'array') || (typeName === 'record');
  }

  /**
   * Gets how many quotes the opening and closing runs of a multi-line string
   * take: {@link #MIN_MULTI_LINE_QUOTES}, or as many as it takes to be one
   * more than the most quotes any content line begins with, after any
   * spaces and then a `-` if there is one (a `-` and the closing run's count
   * of quotes close the string too). A line's escaped text begins with
   * spaces, a `-`, and quotes exactly where the line itself does (an escape
   * begins with a backslash, and a tab is written as one), so we look at the
   * lines as they are, in place.
   *
   * @param {string} string The string's content.
   * @returns {number} The count.
   */
  static #multiLineQuoteCount(string) {
    let count = Fval1Writer.#MIN_MULTI_LINE_QUOTES;

    if (!string.includes('"'.repeat(count))) {
      // No line begins with a run that long, since none has one at all.
      return count;
    }

    const leading = new RegExp(Fval1Writer.#LEADING_QUOTES_REGEX.source, 'y');

    for (let start = 0; ;) {
      leading.lastIndex = start;

      const match = leading.exec(string);

      if ((match !== null) && (match[1].length >= count)) {
        count = match[1].length + 1;
      }

      const end = string.indexOf('\n', start);

      if (end === -1) {
        return count;
      }

      start = end + 1;
    }
  }

  /**
   * Converts a record key to its output text: unquoted if it may be written
   * unquoted (a tag or a minimal whole number, per `@this/util`'s
   * `TagSyntax`, the one predicate the reader takes keys by too), quoted
   * otherwise.
   *
   * @param {string} key The key.
   * @param {boolean} spaced Whether the output is indented.
   * @returns {string} The text.
   */
  static #keyText(key, spaced) {
    return TagSyntax.isUnquotedKey(key)
      ? key
      : Fval1Writer.#stringText(key, spaced);
  }

  /**
   * Converts a name to its output text (the name of a message or one of its
   * keywords, or of a class): as is if it is an identifier, and as a string
   * literal otherwise.
   *
   * @param {string} name The name.
   * @param {boolean} spaced Whether the output is indented.
   * @returns {string} The text.
   */
  static #nameText(name, spaced) {
    return IdentifierUtil.isIdentifier(name)
      ? name
      : Fval1Writer.#stringText(name, spaced);
  }

  /**
   * Converts a string to its quoted-and-escaped output text.
   *
   * @param {string} string The string.
   * @param {boolean} spaced Whether the output is indented, which
   *   writes `, ` between the code points of a `\u{...}` escape, where
   *   compact output writes `,`.
   * @returns {string} The text.
   */
  static #stringText(string, spaced) {
    return StringUtil.quoted(StringUtil.escapeContent(string, spaced));
  }

  /**
   * Converts a symbol's string to the symbol's output text: `@` and the
   * string unquoted if it is in the unquoted form (`@this/util`'s
   * `TagSyntax`, the form a tag may take unquoted: `@Tag@1`,
   * `@com.example.Draft`), and `@` and the string quoted otherwise.
   *
   * @param {string} string The symbol's string.
   * @param {boolean} spaced Whether the output is indented.
   * @returns {string} The text.
   */
  static #symbolText(string, spaced) {
    return TagSyntax.isUnquoted(string)
      ? `@${string}`
      : `@${Fval1Writer.#stringText(string, spaced)}`;
  }

  static {
    Object.freeze(this);
  }
}
