import { FormatSpec } from '@this/cli-common';
import { FabrivalArgumentError } from '@this/fabrival';

import { ReadFormat } from '#p/ReadFormat';

/**
 * The `--arg-format` option: how the command-line arguments after the
 * expression are translated into the values of `globals.args`. The formats
 * are those of `--read-format` (`fval1`, `fvj1`, `json`, `jsonc`, `string`,
 * and `flan-code`), with `string` the default: each argument is one string,
 * as given. With a value format, each argument is parsed as exactly one
 * value of that format, and with `flan-code`, as a program, whose AST is
 * the value. The option takes no variants: an argument is a whole item,
 * so none of `--read-format`'s variants (which specify how input is split up)
 * applies.
 */
export class ArgFormat {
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
   * @returns {string} The format, one of {@link ArgFormat.FORMATS}.
   * @throws {FabrivalArgumentError} Thrown if the value is malformed, with
   *   the message to report.
   */
  static parse(text) {
    if (typeof text !== 'string') {
      throw FabrivalArgumentError.mustBe('text', 'string');
    } else if (text.includes(':')) {
      throw FabrivalArgumentError.badFormatOption(
        `\`--arg-format\` takes no variants: \`${text}\`.`);
    }

    // No variants at all, so none stands alone either.
    const spec = FormatSpec.parse(text, {
      option:        '--arg-format',
      kind:          'arg',
      formats:       ArgFormat.FORMATS,
      variants:      [],
      variantsAlone: false
    });

    return spec.format;
  }

  static {
    Object.freeze(this);
  }
}
