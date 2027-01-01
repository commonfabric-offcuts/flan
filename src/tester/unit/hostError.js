/**
 * Makes an error as a host's own functions throw one, such as a write to a full
 * disk.
 *
 * @param {string} code The host's error code, such as `ENOSPC`.
 * @returns {Error} The error, whose `code` is that.
 */
export function hostError(code) {
  return Object.assign(new Error(`The host says: ${code}`), { code });
}
