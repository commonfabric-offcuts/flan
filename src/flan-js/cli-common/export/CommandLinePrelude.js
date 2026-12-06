import { Vat } from '@this/flan';

/** @typedef {import('@this/flan').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/flan').Environment} Environment */

/**
 * The command-line prelude: the names a program given on a command line
 * (`fvi '<program>'`, `flan --eval '<program>'`) gets without importing
 * them. They are every binding of the vat's `cap:`, and the `core:`
 * namespaces, each under its name (`base`, `dataFormats`, `intrinsics`, and
 * `tty`, each the record its own source is).
 *
 * The prelude is an environment around the program, not imports of the
 * program's own: the program's declarations and imports shadow its names,
 * so binding one of them is never "declared twice"; and it is not in the
 * program's AST. A program from a file (or one given as an AST) gets none.
 */
export class CommandLinePrelude {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<string>} The `core:` namespaces the prelude binds,
   * each under its name, in order.
   */
  static NAMESPACES = Object.freeze(['base', 'dataFormats', 'intrinsics', 'tty']);

  /**
   * Gets the prelude's bindings for a vat: every binding of its `cap:`, then
   * the {@link CommandLinePrelude.NAMESPACES}, each the record of its
   * `core:` source.
   *
   * @param {Vat} vat The vat.
   * @returns {Map<string, BaseFabricValue>} The bindings, by name.
   */
  static bindingsOf(vat) {
    const sources    = vat.importSources;
    const intrinsics = vat.intrinsics;
    const cap        = sources.recordElseNull(Vat.CAP_SOURCE, intrinsics);
    const core       = sources.recordElseNull('core:', intrinsics);
    const result     = new Map();

    if (cap !== null) {
      for (const [name, value] of cap.entries()) {
        result.set(name, value);
      }
    }

    for (const name of CommandLinePrelude.NAMESPACES) {
      const value = core?.getElseNull(name) ?? null;

      if (value !== null) {
        result.set(name, value);
      }
    }

    return result;
  }

  /**
   * Makes the environment a command-line program runs in: the vat's global
   * environment, with the prelude's bindings, or just those of them a
   * program uses. A binding a program does not use makes no difference to
   * what it does, but costs each binding the program's evaluation makes
   * (binding a name copies an environment's bindings), so a runner binds
   * only the names the program mentions free.
   *
   * @param {Vat} vat The vat.
   * @param {?Iterable<string>} [names] The names to bind, of those the
   *   prelude has (others are ignored), such as `FreeVariables.of(program)`;
   *   `null` (the default) for all of them.
   * @returns {Environment} The environment.
   */
  static environmentOf(vat, names = null) {
    const bindings = CommandLinePrelude.bindingsOf(vat);
    const wanted   = (names === null) ? bindings.keys() : names;
    let   env      = vat.globalEnvironment;

    for (const name of wanted) {
      const value = bindings.get(name);

      if (value !== undefined) {
        env = env.with(name, value);
      }
    }

    return env;
  }

  static {
    Object.freeze(this);
  }
}
