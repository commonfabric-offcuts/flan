import { SystemIotas } from '@this/data-model';

/** @typedef {import('@this/data-model').IotaMaker} IotaMaker */
/** @typedef {import('@this/flan-ast').Call} Call */
/** @typedef {import('@this/flan-ast').Class} Class */
/** @typedef {import('@this/flan-ast').Function} FlanFunction */
/**
 * @typedef {{ cls: ?IotaMaker, metaclass: ?IotaMaker, object: ?IotaMaker }}
 *   ClassIotaMakers
 * The makers of the `iota`s of a class, of its metaclass, and of its objects,
 * each `null` for that of the vat they are made in.
 */

/**
 * Which `iota`s the objects that a program's code makes get, by the nodes which
 * make them. Each function, class, and object takes the next number of the
 * sequence of the vat it is made in, and so does each breaker which the program
 * can reach: that is {@link IotaPlan.PROGRAM}. A few which the system's own
 * code makes are numbered outside it, or are ones which no program can reach
 * (see `SystemIotas`), and a plan has those:
 *
 * * In a system Flan module ({@link IotaPlan.forModule}), the functions and
 *   classes which a `core:` source exports, each with the number of its unique
 *   name. (All else which a module's code makes is internal, since the maker of
 *   its `iota`s is; see `FlanModules`.)
 * * In a program desugared for a vat ({@link IotaPlan.forDesugaring}), what the
 *   desugaring added.
 *
 * The functions which are an object's methods, and a class's static methods and
 * constructors, are ones which no program can reach, in any code, so a plan
 * does not cover them.
 *
 * The plan of a desugared program also records which call in it is the
 * outermost one, by which the desugaring runs the program's own code
 * ({@link #isOutermostCall}), and which functions in it are not a part of the
 * program's text ({@link #isUnlocated}).
 */
export class IotaPlan {
  /**
   * @type {ReadonlyMap<object, IotaMaker>} The makers of the `iota`s of
   * functions, by node, for those which have one of their own.
   */
  #functions;

  /** @type {ReadonlyMap<object, ClassIotaMakers>} The same, of classes. */
  #classes;

  /**
   * @type {?Call} The call by which a program's desugaring runs the program's
   * own code, or `null` for none.
   */
  #outermostCall;

  /**
   * @type {Readonly<Set<object>>} The functions which are not a part of the
   * program's text (see {@link #isUnlocated}).
   */
  #unlocated;

  /**
   * Constructs an instance.
   *
   * @param {ReadonlyMap<object, IotaMaker>} functions The makers of the
   *   `iota`s of functions, by node.
   * @param {ReadonlyMap<object, ClassIotaMakers>} classes The same, of classes.
   * @param {?Call} [outermostCall] The call by which a program's desugaring
   *   runs the program's own code, or `null` (the default) for none.
   * @param {Readonly<Set<object>>} [unlocated] The functions which are not a
   *   part of the program's text (by default, there are none).
   */
  constructor(functions, classes, outermostCall = null,
      unlocated = new Set()) {
    this.#functions     = functions;
    this.#classes       = classes;
    this.#outermostCall = outermostCall;
    this.#unlocated     = unlocated;
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * Gets the makers of the `iota`s of a class, its metaclass, and its objects.
   *
   * @param {Class} node The class.
   * @returns {?ClassIotaMakers} The makers, or `null` for that of the vat for
   *   them all.
   */
  classMakersElseNull(node) {
    return this.#classes.get(node) ?? null;
  }

  /**
   * Gets the maker of the `iota` of a function.
   *
   * @param {FlanFunction} node The function.
   * @returns {?IotaMaker} The maker, or `null` for that of the vat.
   */
  functionMakerElseNull(node) {
    return this.#functions.get(node) ?? null;
  }

  /**
   * Indicates whether a call is the one by which a program's desugaring runs
   * the program's own code (see `CallSite.isOutermost`).
   *
   * @param {Call} node The call.
   * @returns {boolean} Whether it is.
   */
  isOutermostCall(node) {
    return this.#outermostCall === node;
  }

  /**
   * Indicates whether a node is not a part of the program's text, though the
   * program is around it, so that an error in it is not located at any part of
   * that: a function which a top-level program's desugaring adds.
   *
   * @param {object} node The node.
   * @returns {boolean} Whether it is.
   */
  isUnlocated(node) {
    return this.#unlocated.has(node);
  }

  //
  // Static members
  //

  /** @type {IotaPlan} The plan of a program's own code. */
  static PROGRAM = new IotaPlan(new Map(), new Map());

  /**
   * Makes the plan of a program which a vat is made of, desugared (see
   * `VatMains`).
   *
   * @param {import('@this/flan-parse').VatProgram} parts The desugared program,
   *   with the nodes which the desugaring added.
   * @returns {IotaPlan} The plan.
   */
  static forDesugaring({ call, init, topLevel }) {
    const functions = new Map([[init, SystemIotas.INTERNAL]]);
    const classes   = new Map();
    const unlocated = new Set();

    if (topLevel !== null) {
      const { emit, face: faceNode } = topLevel;

      for (const node of [init, emit, faceNode.instanceConstructor,
        ...faceNode.instanceMethods]) {
        unlocated.add(node);
      }

      const face      = SystemIotas.FACE;
      const faceClass = SystemIotas.classOf(face);

      functions.set(topLevel.body, SystemIotas.INTERNAL);
      functions.set(topLevel.emit, SystemIotas.makerOf(SystemIotas.EMIT));
      classes.set(topLevel.face, {
        cls:       SystemIotas.makerOf(faceClass),
        metaclass: SystemIotas.makerOf(SystemIotas.classOf(faceClass)),
        object:    SystemIotas.makerOf(face)
      });
    }

    return new IotaPlan(functions, classes, call, unlocated);
  }

  /**
   * Makes the plan of a system Flan module.
   *
   * @param {string} source The source it is the module of, such as
   *   `core:options`.
   * @param {ReadonlyArray<FlanFunction|Class>} exported The functions and
   *   classes it exports.
   * @returns {IotaPlan} The plan.
   */
  static forModule(source, exported) {
    const functions = new Map();
    const classes   = new Map();

    for (const node of exported) {
      const uniqueName = `${source}.${node.name}`;
      const maker      = SystemIotas.makerOf(uniqueName);

      if (node.kind === 'class') {
        classes.set(node, {
          cls:       maker,
          metaclass: SystemIotas.makerOf(SystemIotas.classOf(uniqueName)),
          object:    null
        });
      } else {
        functions.set(node, maker);
      }
    }

    return new IotaPlan(functions, classes);
  }

  static {
    Object.freeze(this);
  }
}
