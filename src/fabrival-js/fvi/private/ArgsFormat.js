import { FabrivalArgumentError } from '@this/fabrival';

import { FormatSpec } from '#p/FormatSpec';
import { ReadFormat } from '#p/ReadFormat';

/**
 * The `--args-format` option: how the command-line arguments after the
 * expression are translated into the values of `globals.args`. The formats
 * are those of `--read-format` (`fval1`, `fvj1`, `json`, `jsonc`, and
 * `string`), with `string` the default: each argument is one string, as
 * given. With a value format, each argument is parsed as exactly one value
 * of that format. The option takes no variants: an argument is a whole item,
 * so none of `--read-format`'s variants (which say how input is split up)
 * applies.
 */
export class ArgsFormat {
  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<string>} The formats, the same as
   * `--read-format`'s.
   */
  static FORMATS = ReadFormat.FORMATS;

  /** @type {string} The default format: `string`. */
  static DEFAULT = ReadFormat.STRING;

  /**
   * Parses an option value.
   *
   * @param {string} text The option value.
   * @returns {string} The format, one of {@link ArgsFormat.FORMATS}.
   * @throws {FabrivalArgumentError} Thrown if the value is malformed, with
   *   the message to report.
   */
  static parse(text) {
    if (typeof text !== 'string') {
      throw FabrivalArgumentError.mustBe('text', 'string');
    } else if (text.includes(':')) {
      throw FabrivalArgumentError.badFormatOption(
        `\`--args-format\` takes no variants: \`${text}\`.`);
    }

    // No variants at all, so none stands alone either.
    const spec = FormatSpec.parse(text, {
      option:        '--args-format',
      kind:          'args',
      formats:       ArgsFormat.FORMATS,
      variants:      [],
      variantsAlone: false
    });

    return spec.format;
  }

  static {
    Object.freeze(this);
  }
}
