import { FabricUserClass } from '@this/data-model';
import { FlanInternalError, FlanRuntimeError } from '@this/error';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricClass} FabricClass */
/** @typedef {import('@this/data-model').FabricUserObject} FabricUserObject */
/**
 * @typedef {{
 *   run: (args: Array<BaseFabricValue>,
 *     keywords: ReadonlyMap<string, BaseFabricValue>) => void
 * }} ConstructionLevel
 * A class part's construction runner, registered on an object while `new` is
 * under way so `super(<args>)` can run a superclass's part.
 */

/**
 * Tracks objects currently under construction so `super(<args>)` (from
 * `SuperConstructExec` or `MethodCaller`) can invoke a superclass's
 * construction without depending on `ClassExec`.
 */
export class SuperConstruction {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {string} The method `new` calls, as `super(<args>)` does (see
   * {@link #superConstruct}).
   */
  static NEW_METHOD = 'op new';

  /**
   * @type {WeakMap<FabricUserObject,
   *   ReadonlyMap<FabricUserClass, ConstructionLevel>>}
   * The parts of the objects being made, by object, while their construction
   * runs, for `super(<args>)` to run a superclass's part's.
   */
  static #constructing = new WeakMap();

  /**
   * Registers an object's construction parts while its constructor runs.
   *
   * @param {FabricUserObject} obj The object being made.
   * @param {ReadonlyMap<FabricUserClass, ConstructionLevel>} levels Its parts,
   *   by class.
   */
  static begin(obj, levels) {
    SuperConstruction.#constructing.set(obj, levels);
  }

  /**
   * Clears an object's construction parts once its constructor finishes.
   *
   * @param {FabricUserObject} obj The object.
   */
  static end(obj) {
    SuperConstruction.#constructing.delete(obj);
  }

  /**
   * Runs a superclass's construction on an object being made, as
   * `super(<args>)` in a class's constructor does.
   *
   * @param {FabricUserObject} obj The object.
   * @param {FabricClass} superclass The superclass.
   * @param {Array<BaseFabricValue>} args The arguments.
   * @param {ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments.
   * @returns {null} Nothing: `void`.
   */
  static superConstruct(obj, superclass, args, keywords) {
    if (!(superclass instanceof FabricUserClass)) {
      if (keywords.size !== 0) {
        throw FlanRuntimeError.methodNoKeyword(SuperConstruction.NEW_METHOD,
          /** @type {string} */ (keywords.keys().next().value));
      } else if (args.length !== 0) {
        throw FlanRuntimeError.methodArgCount(SuperConstruction.NEW_METHOD, 0,
          args.length);
      }

      return null;
    }

    const level = SuperConstruction.#constructing.get(obj)?.get(superclass);

    if (level === undefined) {
      // The parser's checks guarantee `super(<args>)` is called only by a
      // constructor, as the object is made.
      throw FlanInternalError.unexpectedState('no construction under way');
    }

    level.run(args, keywords);
    return null;
  }

  static {
    Object.freeze(this);
  }
}
