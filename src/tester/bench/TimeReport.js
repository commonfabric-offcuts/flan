/**
 * What `/usr/bin/time` reports about one run of a command, as far as the CLI
 * bench (`run-cli.js`) uses it: the peak resident set size of the command's
 * process. The utility runs the command as its child and reports the child's
 * resource usage from `wait4()`, so in a pipeline it measures exactly the
 * command it wraps, not the shell or the other commands of the pipeline.
 * Runtime-neutral: the parsing is over text, and the platform is passed in.
 *
 * Two forms are understood, each for the platform whose `/usr/bin/time` makes
 * it: macOS's (`-l`, a line `<bytes>  maximum resident set size`) and GNU's on
 * Linux (`-v`, a line `Maximum resident set size (kbytes): <kbytes>`). Other
 * platforms, whose utilities report in other units under the same words
 * (FreeBSD's `-l` reports kilobytes), get no report rather than a wrong one.
 */
export class TimeReport {
  /** @type {number} The peak resident set size, in bytes. */
  #maxRss;

  /**
   * Constructs an instance.
   *
   * @param {number} maxRss The peak resident set size, in bytes. A
   *   non-negative safe integer.
   */
  constructor(maxRss) {
    if (!Number.isSafeInteger(maxRss) || (maxRss < 0)) {
      throw new Error('`maxRss` must be a non-negative safe integer.');
    }

    this.#maxRss = maxRss;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @returns {number} The peak resident set size, in bytes. */
  get maxRss() {
    return this.#maxRss;
  }

  //
  // Static members
  //

  /**
   * @type {RegExp} Matches macOS's peak resident set size line, capturing
   * the number of bytes.
   */
  static #DARWIN_REGEX = /^\s*(\d+)\s+maximum resident set size\s*$/m;

  /**
   * @type {RegExp} Matches GNU's peak resident set size line, capturing the
   * number of kilobytes (units of 1024 bytes).
   */
  static #LINUX_REGEX =
    /^\s*Maximum resident set size \(kbytes\):\s*(\d+)\s*$/m;

  /**
   * Gets the option which makes `/usr/bin/time` report the peak resident set
   * size on a platform.
   *
   * @param {string} platform The platform, as Node names it
   *   (`process.platform`).
   * @returns {?string} The option, or `null` if this class does not
   *   understand the platform's report.
   */
  static flagFor(platform) {
    switch (platform) {
      case 'darwin': {
        return '-l';
      }

      case 'linux': {
        return '-v';
      }

      default: {
        return null;
      }
    }
  }

  /**
   * Parses the report `/usr/bin/time` wrote with the option of
   * {@link TimeReport.flagFor} on a platform.
   *
   * @param {string} text The report.
   * @param {string} platform The platform, as Node names it.
   * @returns {?TimeReport} The parsed report, or `null` if the platform is
   *   not understood or the text has no peak resident set size line in its
   *   form.
   */
  static parse(text, platform) {
    let regex;
    let unit;

    switch (platform) {
      case 'darwin': {
        regex = TimeReport.#DARWIN_REGEX;
        unit  = 1;
        break;
      }

      case 'linux': {
        regex = TimeReport.#LINUX_REGEX;
        unit  = 1024;
        break;
      }

      default: {
        return null;
      }
    }

    const match = text.match(regex);

    if (match === null) {
      return null;
    }

    const maxRss = Number(match[1]) * unit;

    return Number.isSafeInteger(maxRss) ? new TimeReport(maxRss) : null;
  }

  static {
    Object.freeze(this);
  }
}
