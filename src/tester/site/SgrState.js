import { XtermColors } from './XtermColors.js';

/**
 * The style in force at a point in the text, as the SGR parameters set it:
 * those which `fvi` writes at every depth (see the manual's
 * `formats/styled-output.md`). Runtime-neutral.
 */
export class SgrState {
  /** @type {boolean} Bold? */
  bold = false;

  /** @type {boolean} Dim? */
  dim = false;

  /** @type {?string} The foreground, as a CSS color, or `null` if unset. */
  color = null;

  /** @type {?string} The background, as a CSS color, or `null` if unset. */
  background = null;

  //
  // Instance members
  //

  /** @returns {boolean} Whether nothing is set. */
  get isEmpty() {
    return !this.bold && !this.dim
      && (this.color === null) && (this.background === null);
  }

  /** @returns {string} The CSS declarations for this state. */
  get css() {
    const parts = [];

    if (this.bold) {
      parts.push('font-weight: bold');
    }
    if (this.dim) {
      parts.push('opacity: 0.6');
    }
    if (this.color !== null) {
      parts.push(`color: ${this.color}`);
    }
    if (this.background !== null) {
      parts.push(`background-color: ${this.background}`);
    }

    return parts.join('; ');
  }

  /**
   * Applies an SGR parameter list.
   *
   * @param {string} params The parameters, `;`-separated.
   */
  apply(params) {
    const nums = (params === '') ? [0] : params.split(';').map(Number);

    for (let i = 0; i < nums.length; i++) {
      const n = nums[i];

      if (n === 0) {
        this.bold       = false;
        this.dim        = false;
        this.color      = null;
        this.background = null;
      } else if (n === 1) {
        this.bold = true;
      } else if (n === 2) {
        this.dim = true;
      } else if ((n === 38) || (n === 48)) {
        const [color, used] = SgrState.#extendedColor(nums, i + 1);
        this.#set(n === 38, color);
        i += used;
      } else if (((n >= 30) && (n <= 37)) || ((n >= 90) && (n <= 97))) {
        this.#set(true, XtermColors.at((n < 90) ? (n - 30) : (n - 90 + 8)));
      } else if (((n >= 40) && (n <= 47)) || ((n >= 100) && (n <= 107))) {
        this.#set(false, XtermColors.at((n < 100) ? (n - 40) : (n - 100 + 8)));
      } else {
        throw new Error(`Unexpected SGR parameter: ${n}`);
      }
    }
  }

  /**
   * Sets the foreground or background.
   *
   * @param {boolean} foreground Foreground (`true`) or background?
   * @param {string} color The color.
   */
  #set(foreground, color) {
    if (foreground) {
      this.color = color;
    } else {
      this.background = color;
    }
  }

  //
  // Static members
  //

  /**
   * Reads the color of an extended (`38`/`48`) parameter.
   *
   * @param {Array<number>} nums All the parameters.
   * @param {number} at Index of the parameter after the `38`/`48`.
   * @returns {[string, number]} The color and how many parameters it used.
   */
  static #extendedColor(nums, at) {
    switch (nums[at]) {
      case 2: {
        const [r, g, b] = nums.slice(at + 1, at + 4);
        return [XtermColors.hex(r, g, b), 4];
      }

      case 5: {
        return [XtermColors.at(nums[at + 1]), 2];
      }

      default: {
        throw new Error(`Unexpected SGR color form: ${nums.join(';')}`);
      }
    }
  }

  static {
    Object.freeze(this);
  }
}
