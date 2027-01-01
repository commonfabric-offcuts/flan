import { constants } from 'node:os';

/**
 * The codes by which the tools name a host's errors: their usual Unix names,
 * the same on every system, as the manual's errors page states.
 *
 * Node names an error by its own list, which lacks some that a file can give:
 * `EDQUOT` for a full quota, and `ESTALE` for a file of a server which has lost
 * it, say. For such a one, its `code` is `Unknown system error -69` or
 * `UNKNOWN`. But the error also has the host's number, as `errno`, negated, and
 * Node gives the numbers of the system it runs on by name, in the constants of
 * `node:os`. So we never need a number of our own, which would be of one
 * system.
 *
 * A class of static methods only.
 */
export class HostErrorCode {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<string>} The names: those which Node has, or gives a
   * number for, and which the Rust implementation has too
   * (`errno_code_of()` of `flan-host`), so that both give the same one.
   * `EAGAIN` and `ENOTSUP` are here without `EWOULDBLOCK` and `EOPNOTSUPP`,
   * since on some systems each pair has one number.
   */
  static NAMES = Object.freeze([
    'E2BIG', 'EACCES', 'EADDRINUSE', 'EADDRNOTAVAIL', 'EAFNOSUPPORT', 'EAGAIN',
    'EALREADY', 'EBADF', 'EBADMSG', 'EBUSY', 'ECANCELED', 'ECHILD',
    'ECONNABORTED', 'ECONNREFUSED', 'ECONNRESET', 'EDEADLK', 'EDESTADDRREQ',
    'EDOM', 'EDQUOT', 'EEXIST', 'EFAULT', 'EFBIG', 'EHOSTDOWN', 'EHOSTUNREACH',
    'EIDRM', 'EILSEQ', 'EINPROGRESS', 'EINTR', 'EINVAL', 'EIO', 'EISCONN',
    'EISDIR', 'ELOOP', 'EMFILE', 'EMLINK', 'EMSGSIZE', 'EMULTIHOP',
    'ENAMETOOLONG', 'ENETDOWN', 'ENETRESET', 'ENETUNREACH', 'ENFILE', 'ENOBUFS',
    'ENODATA', 'ENODEV', 'ENOENT', 'ENOEXEC', 'ENOLCK', 'ENOLINK', 'ENOMEM',
    'ENOMSG', 'ENOPROTOOPT', 'ENOSPC', 'ENOSR', 'ENOSTR', 'ENOSYS', 'ENOTCONN',
    'ENOTDIR', 'ENOTEMPTY', 'ENOTSOCK', 'ENOTSUP', 'ENOTTY', 'ENXIO',
    'EOVERFLOW', 'EPERM', 'EPIPE', 'EPROTO', 'EPROTONOSUPPORT', 'EPROTOTYPE',
    'ERANGE', 'EROFS', 'ESHUTDOWN', 'ESOCKTNOSUPPORT', 'ESPIPE', 'ESRCH',
    'ESTALE', 'ETIME', 'ETIMEDOUT', 'ETXTBSY', 'EXDEV'
  ]);

  /** @type {ReadonlyMap<string, string>} The name for each other name of it. */
  static #ALIASES = new Map([
    ['EOPNOTSUPP', 'ENOTSUP'], ['EWOULDBLOCK', 'EAGAIN']
  ]);

  /** @type {ReadonlyMap<number, string>} The names by this system's numbers. */
  static #BY_NUMBER = HostErrorCode.#byNumber();

  /**
   * Gets the code of what one of Node's functions threw: for an error of the
   * host's, its name, or, if it has none of {@link HostErrorCode.NAMES},
   * `ERRNO_` and the host's number for it. For an error of Node's own, it is
   * Node's code.
   *
   * @param {*} error What was thrown.
   * @returns {?string} The code, or `null` if it has none, and so isn't an
   *   error of the host's.
   */
  static ofElseNull(error) {
    const code = error?.code;

    if (typeof code !== 'string') {
      return null;
    } else if (HostErrorCode.NAMES.includes(code)) {
      return code;
    }

    const number = -error.errno;

    return Number.isInteger(number)
      ? (HostErrorCode.#BY_NUMBER.get(number) ?? `ERRNO_${number}`)
      : code;
  }

  /**
   * Gets what one of Node's functions threw with the code of an error of the
   * host's as this class has it.
   *
   * @param {*} error What was thrown.
   * @returns {*} If it has a code other than that, an `Error` with that as its
   *   `code` and its message, and otherwise what was thrown.
   */
  static named(error) {
    const code = HostErrorCode.ofElseNull(error);

    return ((code === null) || (code === error.code))
      ? error
      : Object.assign(new Error(code), { code });
  }

  /**
   * Calls a function of Node's, and throws what it throws as {@link #named}
   * gives that, for a caller which looks at the `code`.
   *
   * @template T
   * @param {() => T} call Function which makes the call.
   * @returns {T} What it returns.
   * @throws {*} Thrown if the call throws.
   */
  static naming(call) {
    try {
      return call();
    } catch (e) {
      throw HostErrorCode.named(e);
    }
  }

  /**
   * Makes the map of names by number.
   *
   * @returns {Map<number, string>} The map.
   */
  static #byNumber() {
    const numbers = /** @type {Record<string, number|undefined>} */ (
      constants.errno);
    const result  = new Map();

    for (const [other, name] of HostErrorCode.#ALIASES) {
      result.set(numbers[other], name);
    }

    for (const name of HostErrorCode.NAMES) {
      result.set(numbers[name], name);
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
