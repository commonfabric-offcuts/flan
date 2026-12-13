import {
  BaseFabricValue, FabricBoolean, FabricFunction, FabricInt, FabricRecord,
  FabricString, FabricSymbol, IotaFactory
} from '@this/data-model';
import { FlanArgError, FlanInternalError } from '@this/error';
import { FreeVariables } from '@this/flan-ast';
import {
  Environment, FlanRuntime, ImportSources, Vat, VatMaker
} from '@this/flan-exec';
import { FlanParser, VatMains } from '@this/flan-parse';

import { SYSTEM_FLAN_PROGRAMS } from '#generated/programs';
import { SYSTEM_FLAN_SOURCES } from '#generated/sources';

/** @typedef {import('@this/flan-ast').Program} Program */
/** @typedef {import('@this/std-core').FabricForwarder} FabricForwarder */
/**
 * @typedef {ReturnType<VatMaker['make']>} VatHandle
 * The host side of a vat a system program runs in.
 */

/**
 * The system Flan modules: Flan source which is part of the implementation,
 * the same for every implementation (`src/flan-system/`, whose `README.md`
 * gives the module format), which the build embeds in this package. A
 * module is loaded the first time it is asked for, once per process: its
 * text parsed, checked to name nothing but what it imports (from the
 * `core:` sources only, the default when preparing outside a vat, and
 * granted nothing), and evaluated in the system modules' own vat, which has no
 * capabilities, giving the record
 * of its functions. {@link SystemFlan.call} calls one of them from
 * JavaScript, with plain JS values in and out.
 *
 * A module is the implementation's own code, so its failing to load, or one
 * of its functions failing, is a bug: a `FlanInternalError`. What a
 * module makes (its functions, say) is of the system modules' vat, and is
 * not handed to a program's.
 *
 * Beside the modules are the system **programs** (`src/flan-system/
 * programs/`), which the build embeds too: each an ordinary program which
 * declares `main(grant)`, run in a vat of its own as a program's
 * `vats.make` would make one (see {@link SystemFlan.makeProgram} and
 * {@link SystemFlan.runProgram}), with what the host grants it, its data
 * (`options`) included, and nothing else.
 *
 * This is the interim loading of system Flan; `import` (the backlog's
 * BL-102) is to bind the same modules' exports for programs.
 */
export class SystemFlan {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {Map<string, FabricRecord>} The modules loaded so far, by name. */
  static #modules = new Map();

  /** @type {Map<string, Program>} The programs parsed so far, by name. */
  static #programs = new Map();

  /** @type {string} The method of a program's face which runs it. */
  static #RUN_METHOD = 'run';

  /** @type {ReadonlyMap<string, BaseFabricValue>} No keyword arguments. */
  static #NO_KEYWORDS = new Map();

  /**
   * @type {?Environment} The environment modules are evaluated in, made
   * when the first one is loaded: an empty one, in the system modules'
   * vat.
   */
  static #environment = null;

  /**
   * @type {?Vat} The vat the implementation reads the `core:` sources
   * through (see {@link #coreSource}), made the first time one is asked
   * for.
   */
  static #coreVat = null;

  /**
   * @type {ReadonlyArray<string>} The names of the system modules, in
   * order.
   */
  static get NAMES() {
    return Object.freeze(Object.keys(SYSTEM_FLAN_SOURCES).sort());
  }

  /**
   * @type {ReadonlyArray<string>} The names of the system programs, in
   * order.
   */
  static get PROGRAM_NAMES() {
    return Object.freeze(Object.keys(SYSTEM_FLAN_PROGRAMS).sort());
  }

  /**
   * Calls a function of a system module, converting plain JS values to
   * Fabric values on the way in, and the result back (see
   * {@link SystemFlan.toFabric} and {@link SystemFlan.fromFabric}).
   *
   * @param {string} moduleName The module's name.
   * @param {string} functionName The function's name, a key of the module's
   *   record.
   * @param {ReadonlyArray<*>} [args] The positional arguments, each a plain
   *   JS value or a Fabric value.
   * @param {?object} [keywords] The keyword arguments, as an object from
   *   each keyword to its value, or `null` (the default) for none.
   * @returns {*} The result, as a plain JS value where there is one, and
   *   `undefined` for `void`.
   * @throws {FlanInternalError} Thrown if the module fails to load, it
   *   has no such function, or the function fails.
   */
  static call(moduleName, functionName, args = [], keywords = null) {
    const func = SystemFlan.module(moduleName).getElseNull(functionName);

    if (!(func instanceof FabricFunction)) {
      throw FlanInternalError.systemFlan(moduleName,
        `It has no function \`${functionName}\`.`);
    }

    const fabricArgs     = args.map((a) => SystemFlan.toFabric(a));
    const fabricKeywords = (keywords === null)
      ? null
      : new Map(Object.entries(keywords)
        .filter(([, v]) => (v !== undefined))
        .map(([k, v]) => [k, SystemFlan.toFabric(v)]));
    let result;

    try {
      result = func.call(fabricArgs, fabricKeywords);
    } catch (e) {
      throw FlanInternalError.systemFlan(moduleName,
        `\`${functionName}()\` failed: ${SystemFlan.#messageOf(e)}`, e);
    }

    return SystemFlan.fromFabric(result);
  }

  /**
   * Converts a Fabric value to a plain JS value where there is one: a
   * `boolean` to a JS boolean, an `int` to a JS number if it is a safe
   * integer and a `bigint` otherwise, a `string` to a JS string, a `symbol`
   * to the registered JS symbol of its name (`Symbol.for(...)`), and a
   * `record` to a frozen JS object of its keys, its values converted
   * likewise. Anything else is returned as it is. `null` (`void`) is
   * `undefined`.
   *
   * @param {?BaseFabricValue} value The value, or `null` for `void`.
   * @returns {*} The JS value.
   */
  static fromFabric(value) {
    if (value === null) {
      return undefined;
    } else if (value instanceof FabricBoolean) {
      return value.value;
    } else if (value instanceof FabricInt) {
      const n = value.value;

      return ((n >= BigInt(Number.MIN_SAFE_INTEGER))
          && (n <= BigInt(Number.MAX_SAFE_INTEGER)))
        ? Number(n)
        : n;
    } else if (value instanceof FabricString) {
      return value.value;
    } else if (value instanceof FabricSymbol) {
      return Symbol.for(value.string);
    } else if (value instanceof FabricRecord) {
      const result = {};

      for (const [k, v] of value.entries()) {
        result[k] = SystemFlan.fromFabric(v);
      }

      return Object.freeze(result);
    }

    return value;
  }

  /**
   * Makes a vat of a system program, as `vats.make` makes one of a program
   * (with `VatMaker`): not yet initialized. The host then calls it as a
   * Flan program which made it would: its `init([grant], null)` gives the
   * program's face, as a forwarder in the host's vat, whose
   * `forward('run', [], ...)` calls the face's `run()`. An error the
   * program raises reaches the host as an `Error` of the host's vat, made
   * again from the program's, and the vat's ending as `VatEnded`;
   * {@link VatHandle#exitStatusElseNull} gives the status of the program's
   * `exit`, if it called it.
   *
   * @param {string} name The program's name, one of {@link
   *   SystemFlan.PROGRAM_NAMES}.
   * @param {IotaFactory} [iotaFactory] The factory of the host's
   *   identities, for the errors the vat raises there; a new one (the
   *   default) for none of the host's own.
   * @returns {VatHandle} The vat.
   * @throws {FlanArgError} Thrown if there is no such program.
   * @throws {FlanInternalError} Thrown if the program fails to parse, does
   *   not declare `main`, or fails to be made into a vat (an unbound
   *   variable, or an import of what is not there).
   */
  static makeProgram(name, iotaFactory = new IotaFactory()) {
    return SystemFlan.#makeVat(name, SystemFlan.program(name), iotaFactory);
  }

  /**
   * Gets a system module: the record of its functions, loading it if it
   * has not been loaded yet.
   *
   * @param {string} name The module's name, one of {@link SystemFlan.NAMES}.
   * @returns {FabricRecord} The module's record.
   * @throws {FlanArgError} Thrown if there is no such module.
   * @throws {FlanInternalError} Thrown if the module fails to load.
   */
  static module(name) {
    let result = SystemFlan.#modules.get(name);

    if (result === undefined) {
      result = SystemFlan.#load(name);
      SystemFlan.#modules.set(name, result);
    }

    return result;
  }

  /**
   * Gets a system program, parsed (once per process) and checked to declare
   * `main`.
   *
   * @param {string} name The program's name, one of {@link
   *   SystemFlan.PROGRAM_NAMES}.
   * @returns {Program} The program.
   * @throws {FlanArgError} Thrown if there is no such program.
   * @throws {FlanInternalError} Thrown if the program fails to parse, or
   *   does not declare `main`.
   */
  static program(name) {
    let result = SystemFlan.#programs.get(name);

    if (result === undefined) {
      if (!Object.hasOwn(SYSTEM_FLAN_PROGRAMS, name)) {
        throw FlanArgError.noSuch('system Flan program', name);
      }

      result = SystemFlan.#parseProgram(name, SYSTEM_FLAN_PROGRAMS[name]);
      SystemFlan.#programs.set(name, result);
    }

    return result;
  }

  /**
   * Runs a system program, as a host runs one: makes its vat (see {@link
   * #makeProgram}), initializes it with the grant, and calls the face's
   * `run()`. A host which needs the vat itself (for the status of the
   * program's `exit`, say) makes it with {@link #makeProgram} instead.
   *
   * @param {string} name The program's name, one of {@link
   *   SystemFlan.PROGRAM_NAMES}.
   * @param {*} grant The grant: a plain JS object or a `record`, converted
   *   as {@link SystemFlan.toFabric} converts a value (so its `options` may
   *   be plain JS data, and its capabilities Fabric values).
   * @returns {*} What `run()` gives, as {@link SystemFlan.fromFabric}
   *   converts it.
   * @throws {FlanInternalError} Thrown if the program cannot be made into a
   *   vat (see {@link #makeProgram}).
   * @throws {*} What the program's initialization or run raises, made again
   *   as an `Error` of the host's vat (see {@link #makeProgram}).
   */
  static runProgram(name, grant) {
    return SystemFlan.#run(SystemFlan.makeProgram(name), grant);
  }

  /**
   * Gets a `core:` source's record, as a program importing
   * <code>core:<i>name</i></code> in a vat gets it, the members its system
   * Flan module exports included: for the implementation's own use of a
   * source written in Flan (`fvi`'s use of `core:options`, say). The
   * sources are read through one vat of the implementation's own, made the
   * first time, with no capabilities; what a module's functions make is of
   * that vat. Unlike {@link #call}, nothing here converts values or wraps
   * errors: a caller calls the functions as Fabric functions, and handles
   * what they throw.
   *
   * @param {string} name The source's path, as in
   *   <code>core:<i>name</i></code>.
   * @returns {FabricRecord} The source's record.
   * @throws {FlanArgError} Thrown if there is no such source.
   */
  static coreSource(name) {
    SystemFlan.#coreVat ??= new Vat(ImportSources.CORE);

    const record = (name === '')
      ? null
      : SystemFlan.#coreVat.importSources.recordElseNull(`core:${name}`);

    if (record === null) {
      throw FlanArgError.mustBe('name', 'the name of a `core:` source');
    }

    return record;
  }

  /**
   * Converts a plain JS value to a Fabric value: a Fabric value is itself; a
   * JS boolean is a `boolean`; an integer JS number or a `bigint` is an
   * `int`; a JS string is a `string`; a registered JS symbol
   * (`Symbol.for(...)`) is the `symbol` of its name; and a plain JS object
   * is a `record` of its properties, each converted likewise, a property
   * whose value is `undefined` left out.
   *
   * @param {*} value The JS value.
   * @returns {BaseFabricValue} The Fabric value.
   * @throws {FlanArgError} Thrown if the value is none of those.
   */
  static toFabric(value) {
    switch (typeof value) {
      case 'boolean': {
        return FabricBoolean.from(value);
      }

      case 'bigint': {
        return FabricInt.from(value);
      }

      case 'number': {
        if (Number.isInteger(value)) {
          return FabricInt.from(value);
        }
        break;
      }

      case 'string': {
        return FabricString.from(value);
      }

      case 'symbol': {
        const name = Symbol.keyFor(value);

        if (name !== undefined) {
          return new FabricSymbol(name);
        }
        break;
      }

      case 'object': {
        if (value instanceof BaseFabricValue) {
          return value;
        } else if ((value !== null)
            && (Object.getPrototypeOf(value) === Object.prototype)) {
          return new FabricRecord(Object.entries(value)
            .filter(([, v]) => (v !== undefined))
            .map(([k, v]) => [k, SystemFlan.toFabric(v)]));
        }
        break;
      }
    }

    throw FlanArgError.mustBeOneOf('value', [
      'Fabric value', 'boolean', 'integer', 'bigint', 'string',
      'registered symbol', 'plain object'
    ]);
  }

  /**
   * Loads a module from the given text, as a system module is loaded, and
   * without keeping it: for a unit test of the loading, which cannot change
   * the embedded modules.
   *
   * @param {string} name The module's name, for messages.
   * @param {string} text The module's text.
   * @returns {FabricRecord} The module's record.
   * @throws {FlanInternalError} Thrown if the module fails to load.
   */
  static _testing_loadText(name, text) {
    return SystemFlan.#loadText(name, text);
  }

  /**
   * Runs a program from the given text, as a system program is run (see
   * {@link #runProgram}), and without keeping it: for a unit test, which
   * cannot change the embedded programs.
   *
   * @param {string} name The program's name, for messages.
   * @param {string} text The program's text.
   * @param {*} grant The grant.
   * @returns {*} What `run()` gives.
   */
  static _testing_runProgramText(name, text, grant) {
    return SystemFlan.#run(SystemFlan.#makeVat(name,
      SystemFlan.#parseProgram(name, text), new IotaFactory()), grant);
  }

  /**
   * Loads a system module.
   *
   * @param {string} name The module's name.
   * @returns {FabricRecord} The module's record.
   * @throws {FlanArgError} Thrown if there is no such module.
   * @throws {FlanInternalError} Thrown if the module fails to load.
   */
  static #load(name) {
    if (!Object.hasOwn(SYSTEM_FLAN_SOURCES, name)) {
      throw FlanArgError.mustBeOneOf('name', SystemFlan.NAMES);
    }

    return SystemFlan.#loadText(name, SYSTEM_FLAN_SOURCES[name]);
  }

  /**
   * Loads a module from its text: parses it, checks that it names nothing
   * but what it imports, prepares it (with the `core:`
   * import sources alone, so that an import from any other is an error),
   * evaluates it, and checks that its result is a record of functions.
   *
   * @param {string} name The module's name.
   * @param {string} text The module's text.
   * @returns {FabricRecord} The module's record.
   * @throws {FlanInternalError} Thrown if the module fails to load.
   */
  static #loadText(name, text) {
    let program;

    try {
      program = FlanParser.parseProgram(text, `flan-system/${name}.flan`);
    } catch (e) {
      throw FlanInternalError.systemFlan(
        name, SystemFlan.#messageOf(e), e);
    }

    const others = FreeVariables.of(program);

    if (others.length !== 0) {
      throw FlanInternalError.systemFlan(name,
        `It names \`${others[0]}\`; a module may name nothing from outside`
        + ' itself but what it imports.');
    }

    let result;

    try {
      // A module's import resolution is the `core:` sources alone: it has
      // no capabilities.
      result = FlanRuntime.prepareProgram(
        program, { sources: ImportSources.CORE })
        .evaluate(SystemFlan.#environmentOf());
    } catch (e) {
      throw FlanInternalError.systemFlan(
        name, SystemFlan.#messageOf(e), e);
    }

    if (!((result instanceof FabricRecord)
        && [...result.values()].every((v) => (v instanceof FabricFunction)))) {
      throw FlanInternalError.systemFlan(name,
        'Its result is not a record of functions.');
    }

    return result;
  }

  /**
   * Makes a vat of a system program (see {@link #makeProgram}).
   *
   * @param {string} name The program's name, for messages.
   * @param {Program} program The program.
   * @param {IotaFactory} iotaFactory The factory of the host's identities.
   * @returns {VatHandle} The vat.
   * @throws {FlanInternalError} Thrown if the program fails to be made into
   *   a vat.
   */
  static #makeVat(name, program, iotaFactory) {
    try {
      return VatMaker.STANDARD.make(program, iotaFactory, true);
    } catch (e) {
      throw FlanInternalError.systemFlanProgram(
        name, SystemFlan.#messageOf(e), e);
    }
  }

  /**
   * Parses a system program's text, and checks that it declares `main`.
   *
   * @param {string} name The program's name.
   * @param {string} text The program's text.
   * @returns {Program} The program.
   * @throws {FlanInternalError} Thrown if it fails to parse, or does not
   *   declare `main`.
   */
  static #parseProgram(name, text) {
    let program;

    try {
      program = FlanParser.parseProgram(
        text, `flan-system/programs/${name}.flan`);
    } catch (e) {
      throw FlanInternalError.systemFlanProgram(
        name, SystemFlan.#messageOf(e), e);
    }

    if (!VatMains.declaresMain(program)) {
      throw FlanInternalError.systemFlanProgram(name,
        `It declares no \`${VatMains.MAIN_NAME}\`; a program declares`
        + ' `main(grant)`.');
    }

    return program;
  }

  /**
   * Initializes a system program's vat with a grant, and runs it.
   *
   * @param {VatHandle} vat The vat.
   * @param {*} grant The grant (see {@link #runProgram}).
   * @returns {*} What `run()` gives, converted.
   */
  static #run(vat, grant) {
    const face = /** @type {FabricForwarder} */
      (vat.init([SystemFlan.toFabric(grant)], null));

    return SystemFlan.fromFabric(
      face.forward(SystemFlan.#RUN_METHOD, [], SystemFlan.#NO_KEYWORDS));
  }

  /**
   * Gets the environment modules are evaluated in, making it if this is
   * the first time.
   *
   * @returns {Environment} The environment.
   */
  static #environmentOf() {
    if (SystemFlan.#environment === null) {
      SystemFlan.#environment =
        Environment.fromBindings([], new IotaFactory());
    }

    return SystemFlan.#environment;
  }

  /**
   * Gets the message of something thrown.
   *
   * @param {*} thrown What was thrown.
   * @returns {string} Its message, or its string form if it is not an error.
   */
  static #messageOf(thrown) {
    return (thrown instanceof Error) ? thrown.message : String(thrown);
  }

  static {
    Object.freeze(this);
  }
}
