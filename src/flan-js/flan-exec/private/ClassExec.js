import {
  FabricClass, FabricObject, FabricUserClass, FabricUserObject
} from '@this/data-model';
import { FlanArgError, FlanInternalError, FlanRuntimeError } from '@this/error';
import { Class } from '@this/flan-ast';

import { Cell } from '#p/Cell';
import { ExecFrame } from '#p/ExecFrame';
import { FuncsExec } from '#p/FuncsExec';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('@this/data-model').FabricFunction} FabricFunction */
/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').CaptureSpec} CaptureSpec */
/** @typedef {import('#p/FunctionExec').FunctionExec} FunctionExec */
/** @typedef {import('#p/FunctionExec').ResolvedTypes} ResolvedTypes */
/** @typedef {import('#p/VarSetExec').VarSetExec} VarSetExec */
/**
 * @typedef {{
 *   construct: ?ResolvedTypes,
 *   methods: Array<?ResolvedTypes>,
 *   helpers: ?Array<?ResolvedTypes>,
 *   staticMethods: Array<?ResolvedTypes>,
 *   staticHelpers: ?Array<?ResolvedTypes>,
 *   resolved: boolean
 * }} ClassTypes
 * Per-class resolved type holders for outer/run-scoped types on the class's
 * constructor, methods, helper functions, static methods, and static helper
 * functions. Shared across all objects of the class (zero per-object type
 * storage). `null` on classes whose functions are all untyped or use only
 * compile-time constant types.
 */
/**
 * @typedef {{ cls: FabricUserClass, slots: ReadonlyMap<string, Cell>,
 *   methods: ReadonlyMap<string, FabricFunction>,
 *   run: (args: Array<BaseFabricValue>,
 *     keywords: ReadonlyMap<string, BaseFabricValue>) => void,
 *   check: () => void }} Level
 * A class's part of an object being made (see `FabricUserClass`), with what
 * runs the class's construction on it (its initializers and constructor,
 * given the arguments, which also make its member classes) and what checks,
 * once the object is made, that its instance variables are assigned.
 */
/**
 * @typedef {{ cls: FabricUserClass, slots: ReadonlyMap<string, Cell>,
 *   helpers: ReadonlyMap<string, FabricFunction|Cell>,
 *   methods: ReadonlyMap<string, FabricFunction>,
 *   run: ?(() => void) }} StaticLevel
 * A class's part of a class (of itself, or of a class under it), which is
 * its metaclass's part of its metaclass's one object (see
 * `FabricUserClass`): the metaclass (`cls`); its static variables' slots, its
 * static helper functions (and its static member classes' slots) and static
 * methods, bound to the class the part is of; and what runs its static
 * constructor on the part, or `null` if it has none.
 */
/**
 * @typedef {{ name: string, slot: number, opt: boolean,
 *   memberClass?: boolean }} VarExec
 * An instance or static variable, translated: its name, its local slot index
 * in its level frame, whether it may hold `void`, and whether it is a member
 * class's slot (which the constructor assigns the class it makes; it is no
 * part of the object's state).
 */
/**
 * @typedef {{ inits: ReadonlyArray<VarSetExec>,
 *   post: ReadonlyArray<VarSetExec>, pass: boolean,
 *   superSpan: ?FlanSpan }} SimpleConstructor
 * A constructor run with no function made or called (see `ClassExec`): the
 * assignments of instance variables it makes before its call of the
 * superclass's construction (`inits`) and after it (`post`); whether that
 * call passes all of `new`'s arguments (`pass`), or is `super()`, with none
 * (so that `new` takes none); and the call's span (`superSpan`), or `null`
 * for none (a call the parser wrote in).
 */
/**
 * @typedef {{
 *   frameSize: number,
 *   thisSlot: number,
 *   classSlot: number,
 *   superSlot: number,
 *   vars: ReadonlyArray<VarExec>,
 *   simple: ?SimpleConstructor,
 *   construct: ?FunctionExec,
 *   methods: ReadonlyArray<FunctionExec>,
 *   helpers: ?FuncsExec
 * }} InstanceLevelSpec
 * The translated instance-side layout of a class.
 */
/**
 * @typedef {{
 *   frameSize: number,
 *   thisSlot: number,
 *   superSlot: number,
 *   typesSlot: number,
 *   vars: ReadonlyArray<VarExec>,
 *   construct: ?FunctionExec,
 *   methods: ReadonlyArray<FunctionExec>,
 *   helpers: ?FuncsExec
 * }} StaticsExec
 * A class's static members, translated: its level frame layout, static
 * variables, static constructor (or `null` for none), static methods, and
 * static helper functions. `typesSlot` is the anonymous local slot index in
 * the static level frame holding static-member-scoped predicate targets, or
 * `-1` if no static method or helper uses a static member as a type.
 */

/**
 * The executable form of a class statement or expression (a `Class` node):
 * what defining the class does, which is to capture the class's outer free
 * variables into one flat `classCaptures` array and make a `FabricUserClass`
 * (and its metaclass) whose `op new` makes an object and runs the constructor.
 *
 * Each object part (`#makeLevel`) and class part (`#makeStaticLevel`) builds
 * one transient `ExecFrame` sharing `classCaptures` as its `captures` array
 * and holding `this`, optional `class`/`super`, the level's `Cell`s,
 * and its helper functions in `locals`. Each method and helper captures only
 * the exact slots it uses into its own flat capture array, after which the
 * transient level frame is dropped once construction completes.
 */
export class ClassExec {
  /**
   * @type {string} The class's name, which its own code binds: `(anonymous)`
   * for an anonymous class.
   */
  #name;

  /**
   * @type {?string} The name of the class's `iota`s (its own, its
   * metaclass's, and its objects'): its name, or `null` for an anonymous
   * class.
   */
  #iotaName;

  /** @type {ReadonlyArray<CaptureSpec>} The class's flat capture specs. */
  #captureSpecs;

  /**
   * @type {number} Capture slot index in `classCaptures` filled with the new
   * `FabricUserClass` (for a class expression referring to its own name), or
   * `-1` for none.
   */
  #selfCaptureSlot;

  /** @type {number} Local slot count for an instance level frame. */
  #instanceFrameSize;

  /** @type {number} Local slot index for `this` in an instance level frame. */
  #instanceThisSlot;

  /**
   * @type {number} Local slot index for `class` in an instance level frame,
   * or `-1`.
   */
  #instanceClassSlot;

  /**
   * @type {number} Local slot index for `super` in an instance level frame,
   * or `-1`.
   */
  #instanceSuperSlot;

  /** @type {ReadonlyArray<VarExec>} The instance variables. */
  #vars;

  /**
   * @type {?SimpleConstructor} The constructor, if it is run with no
   * function made or called, or `null` if not.
   */
  #simple;

  /**
   * @type {?FunctionExec} The constructor, or `null` if it is run with no
   * function made or called.
   */
  #construct;

  /** @type {ReadonlyArray<FunctionExec>} The methods. */
  #methods;

  /** @type {?FuncsExec} The helper functions, or `null` for none. */
  #helpers;

  /** @type {ReadonlyArray<string>} The names of methods declared `final`. */
  #finalMethods;

  /**
   * @type {ReadonlyArray<string>} The names of the static methods declared
   * `final`.
   */
  #finalStatics;

  /** @type {boolean} Whether the class is declared `final`. */
  #final;

  /** @type {number} Local slot count for a static level frame. */
  #staticFrameSize;

  /**
   * @type {number} Local slot index for `this` in a static level frame, or
   * `-1`.
   */
  #staticThisSlot;

  /**
   * @type {number} Local slot index for `super` in a static level frame, or
   * `-1`.
   */
  #staticSuperSlot;

  /** @type {ReadonlyArray<VarExec>} The static variables. */
  #staticVars;

  /** @type {ReadonlyArray<FunctionExec>} The static methods. */
  #staticMethods;

  /** @type {?FuncsExec} The static helper functions, or `null` for none. */
  #staticHelpers;

  /** @type {?FunctionExec} The static constructor, or `null` for none. */
  #staticConstruct;

  /**
   * @type {number} Local slot index in a static level frame holding the target
   * descriptors for static-member-scoped method/helper types, or `-1`.
   */
  #staticTypesSlot;

  /**
   * @type {boolean} Whether any constructor, method, or helper on this class
   * has dynamic (non-constant) argument or result types.
   */
  #hasClassLevelTypes;

  /**
   * @type {boolean} Whether any static method or static helper on this class
   * has a static-member-scoped argument or result type.
   */
  #hasStaticMemberTypes;

  /** @type {ExpressionExec} The superclass expression. */
  #superclass;

  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /**
   * @type {{ vars: ReadonlyArray<string>, methods: ReadonlyArray<string>,
   *   finals: { finalMethods: ReadonlyArray<string> },
   *   staticVars: ReadonlyArray<string>,
   *   staticMethods: ReadonlyArray<string> }} The names the class's
   * `FabricUserClass` is made with.
   */
  #names;

  /**
   * Constructs an instance.
   *
   * @param {?string} name The class's name, or `null` for an anonymous class.
   * @param {ReadonlyArray<CaptureSpec>} captureSpecs The class's outer capture
   *   specs.
   * @param {number} selfCaptureSlot Capture slot index for the class's own
   *   name (class expressions), or `-1` for none.
   * @param {InstanceLevelSpec} instance The translated instance side.
   * @param {boolean} isFinal Whether the class is declared `final`.
   * @param {?FlanSpan} span The span, or `null` for none.
   * @param {ExpressionExec} superclass The superclass expression.
   * @param {?StaticsExec} [statics] The static members, or `null` (the
   *   default) for none.
   * @param {?{ instance: ReadonlyArray<string>,
   *   static: ReadonlyArray<string> }} [finals] The names of its methods and
   *   static methods declared `final`, or `null` (the default) for none.
   */
  constructor(name, captureSpecs, selfCaptureSlot, instance, isFinal, span,
      superclass, statics = null, finals = null) {
    this.#name              = name ?? FabricObject.ANONYMOUS_NAME;
    this.#iotaName          = name;
    this.#captureSpecs      = captureSpecs;
    this.#selfCaptureSlot   = selfCaptureSlot;
    this.#instanceFrameSize = instance.frameSize;
    this.#instanceThisSlot  = instance.thisSlot;
    this.#instanceClassSlot = instance.classSlot;
    this.#instanceSuperSlot = instance.superSlot;
    this.#vars              = Object.freeze([...instance.vars]);
    this.#simple            = instance.simple;
    this.#construct         = instance.construct;
    this.#methods           = Object.freeze([...instance.methods]);
    this.#helpers           = instance.helpers;
    this.#finalMethods      = Object.freeze([...(finals?.instance ?? [])]);
    this.#finalStatics      = Object.freeze([...(finals?.static ?? [])]);
    this.#final             = isFinal;
    this.#span              = span;

    this.#staticFrameSize = statics?.frameSize ?? 0;
    this.#staticThisSlot  = statics?.thisSlot ?? -1;
    this.#staticSuperSlot = statics?.superSlot ?? -1;
    this.#staticTypesSlot = statics?.typesSlot ?? -1;
    this.#staticVars      = Object.freeze([...(statics?.vars ?? [])]);
    this.#staticMethods   = Object.freeze([...(statics?.methods ?? [])]);
    this.#staticHelpers   = statics?.helpers ?? null;
    this.#staticConstruct = statics?.construct ?? null;
    this.#superclass      = superclass;

    const helperFns = (this.#helpers === null)
      ? []
      : /** @type {ReadonlyArray<FunctionExec>} */ (this.#helpers.functions);
    const staticHelperFns = (this.#staticHelpers === null)
      ? []
      : /** @type {ReadonlyArray<FunctionExec>} */ (
        this.#staticHelpers.functions);

    this.#hasStaticMemberTypes =
      this.#staticMethods.some((f) => f.hasStaticMemberTypes)
      || staticHelperFns.some((f) => f.hasStaticMemberTypes);
    this.#hasClassLevelTypes =
      (this.#construct?.hasDynamicTypes ?? false)
      || this.#methods.some((f) => f.hasDynamicTypes)
      || helperFns.some((f) => f.hasDynamicTypes)
      || this.#staticMethods.some((f) => f.hasDynamicTypes)
      || staticHelperFns.some((f) => f.hasDynamicTypes);

    const varNames = (/** @type {ReadonlyArray<VarExec>} */ vs) =>
      Object.freeze(vs.filter((v) => !v.memberClass).map((v) => v.name));
    const funcNames = (/** @type {ReadonlyArray<FunctionExec>} */ fs) =>
      Object.freeze(fs.map((f) => /** @type {string} */ (f.name)));

    this.#names = Object.freeze({
      vars:          varNames(this.#vars),
      methods:       funcNames(this.#methods),
      finals:        Object.freeze({ finalMethods: this.#finalMethods }),
      staticVars:    varNames(this.#staticVars),
      staticMethods: funcNames(this.#staticMethods)
    });
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /**
   * @returns {boolean} Whether the class has a static side to set up once it
   * is made (see {@link #setUpClassSide}), which every class has.
   */
  get hasClassSide() {
    return true;
  }

  /** @returns {string} The class's name. */
  get name() {
    return this.#name;
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  /**
   * Evaluates this as a class expression: evaluates `superclass` in `frame`,
   * makes the class with its own flat `classCaptures` (binding its own name
   * there if referenced), sets up its static side, and runs its static
   * constructor.
   *
   * @param {ExecFrame} frame The enclosing activation frame.
   * @returns {FabricUserClass} The class.
   */
  evaluateElseNull(frame) {
    try {
      const { cls, captures, classTypes } = this.makeClass(frame);

      if (classTypes !== null) {
        this.resolveClassTypes(captures, classTypes, frame.iotaFactory);
      }

      const init = this.setUpClassSide(cls, captures, classTypes,
        frame.iotaFactory);

      if (init !== null) {
        init();
      }

      return cls;
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, this.#span);
    }
  }

  /**
   * Makes the class and its flat `classCaptures` array, evaluating its
   * superclass expression in `frame`.
   *
   * @param {ExecFrame} frame The enclosing activation frame, which must be of
   *   a vat.
   * @returns {{ cls: FabricUserClass, captures: Array<*>,
   *   classTypes: ?ClassTypes }} The new class, its captured bindings, and its
   *   per-class type holder (or `null` if all functions are untyped or use
   *   only compile-time constants).
   */
  makeClass(frame) {
    const iotaFactory = frame.iotaFactory;

    if (iotaFactory === null) {
      throw FlanArgError.mustBe('frame', 'a frame of a vat');
    }

    const superclass = this.#superclassOf(frame);
    const captures   = ExecFrame.capture(frame, this.#captureSpecs);
    const classTypes = this.#makeClassTypes(captures, iotaFactory);
    const self       = this;
    /** @type {?FabricUserClass} */
    let   cls        = null;

    const construct = (
        /** @type {Array<BaseFabricValue>} */ args,
        /** @type {ReadonlyMap<string, BaseFabricValue>} */ keywords) =>
      self.#makeObject(/** @type {FabricUserClass} */ (cls), captures,
        classTypes, iotaFactory, args, keywords);
    const makeLevel = (/** @type {BaseFabricValue} */ obj) =>
      self.#makeLevel(/** @type {FabricUserClass} */ (cls), captures,
        classTypes, iotaFactory, /** @type {FabricUserObject} */ (obj));
    const makeStaticLevel = (/** @type {BaseFabricValue} */ receiver) =>
      self.#makeStaticLevel(/** @type {FabricUserClass} */ (cls), captures,
        classTypes, iotaFactory, /** @type {FabricUserClass} */ (receiver));

    // The class's `iota`, then its metaclass's, each taking the next
    // sequence number.
    const iota = iotaFactory.makeIota(this.#iotaName);

    try {
      const names = this.#names;

      cls = new FabricUserClass(iota, this.#name, names.vars, this.#final,
        construct,
        iotaFactory.makeIota((this.#iotaName === null)
          ? null
          : FabricClass.metaclassNameOf(this.#iotaName)),
        superclass, names.methods, makeLevel, names.finals,
        {
          varNames:     names.staticVars,
          methodNames:  names.staticMethods,
          finalMethods: this.#finalStatics,
          makeLevel:    makeStaticLevel
        });
    } catch (e) {
      // A method or static method a class over it declares `final`.
      throw FlanRuntimeError.withSpan(e, this.#span);
    }

    if (this.#selfCaptureSlot >= 0) {
      captures[this.#selfCaptureSlot] = cls;
    }

    return { cls, captures, classTypes };
  }

  /**
   * Resolves all outer/run-scoped argument and result types on this class's
   * constructor, methods, helper functions, static methods, and static helper
   * functions (in that fixed AST field order, each in declaration order) once
   * the class (or its run) has settled, before static initialization runs.
   *
   * @param {ReadonlyArray<*>} captures The class's captured bindings.
   * @param {ClassTypes} classTypes The per-class type holder to populate.
   * @param {?IotaFactory} iotaFactory The vat's `iota` factory.
   */
  resolveClassTypes(captures, classTypes, iotaFactory) {
    if (classTypes.resolved) {
      return;
    }

    const classFrame = new ExecFrame(
      /** @type {Array<*>} */ (/** @type {*} */ (ExecFrame.EMPTY)),
      captures, iotaFactory);

    if ((this.#construct !== null) && this.#construct.hasDynamicTypes) {
      this.#construct.fillTypes(
        /** @type {ResolvedTypes} */ (classTypes.construct), classFrame);
    }

    for (let i = 0; i < this.#methods.length; i++) {
      const fn = this.#methods[i];

      if (fn.hasDynamicTypes) {
        fn.fillTypes(
          /** @type {ResolvedTypes} */ (classTypes.methods[i]), classFrame);
      }
    }

    if (this.#helpers !== null) {
      const helperFns   = /** @type {ReadonlyArray<FunctionExec>} */ (
        this.#helpers.functions);
      const helperTypes = /** @type {Array<?ResolvedTypes>} */ (
        classTypes.helpers);

      for (let i = 0; i < helperFns.length; i++) {
        if (helperFns[i].hasDynamicTypes) {
          helperFns[i].fillTypes(
            /** @type {ResolvedTypes} */ (helperTypes[i]), classFrame);
        }
      }
    }

    for (let i = 0; i < this.#staticMethods.length; i++) {
      const fn = this.#staticMethods[i];

      if (fn.hasDynamicTypes) {
        fn.fillTypes(
          /** @type {ResolvedTypes} */ (classTypes.staticMethods[i]),
          classFrame);
      }
    }

    if (this.#staticHelpers !== null) {
      const staticHelperFns   = /** @type {ReadonlyArray<FunctionExec>} */ (
        this.#staticHelpers.functions);
      const staticHelperTypes = /** @type {Array<?ResolvedTypes>} */ (
        classTypes.staticHelpers);

      for (let i = 0; i < staticHelperFns.length; i++) {
        if (staticHelperFns[i].hasDynamicTypes) {
          staticHelperFns[i].fillTypes(
            /** @type {ResolvedTypes} */ (staticHelperTypes[i]), classFrame);
        }
      }
    }

    // Clear `resolve` on every holder only once the whole class has resolved
    // cleanly, so any object or function that escaped before a failure still
    // re-evaluates and throws the proper error rather than reading `null`.
    classTypes.resolved = true;

    if (classTypes.construct !== null) {
      classTypes.construct.resolve = null;
    }

    for (const h of classTypes.methods) {
      if (h !== null) {
        h.resolve = null;
      }
    }

    if (classTypes.helpers !== null) {
      for (const h of classTypes.helpers) {
        if (h !== null) {
          h.resolve = null;
        }
      }
    }

    for (const h of classTypes.staticMethods) {
      if (h !== null) {
        h.resolve = null;
      }
    }

    if (classTypes.staticHelpers !== null) {
      for (const h of classTypes.staticHelpers) {
        if (h !== null) {
          h.resolve = null;
        }
      }
    }
  }

  /**
   * Sets up the class's static side, once the names of its run are all bound.
   * Returns a thunk running the parts' static constructors from the topmost
   * class down, or `null` if there are none (the class being ready already).
   *
   * @param {BaseFabricValue} value The class, as {@link #makeClass} made it.
   * @param {ReadonlyArray<*>} captures The class's captured bindings.
   * @param {?ClassTypes} classTypes The class's resolved types, or `null`.
   * @param {?IotaFactory} iotaFactory The vat's `iota` factory.
   * @returns {?() => void} What runs the static constructors, or `null`.
   */
  setUpClassSide(value, captures, classTypes, iotaFactory) {
    const cls    = /** @type {FabricUserClass} */ (value);
    const levels = ClassExec.#setUpParts(cls.metaclassObject,
      /** @type {FabricUserClass} */ (cls.metaclass), cls,
      this.#makeStaticLevel(cls, captures, classTypes, iotaFactory, cls));
    const runs   = [...levels.values()]
      .map((p) => /** @type {StaticLevel} */ (/** @type {*} */ (p)).run)
      .filter((r) => r !== null);

    if (runs.length === 0) {
      // No part has a static constructor, so (the parser's checks
      // guarantee) no static variables: the class is ready now.
      cls.markReady();
      return null;
    }

    return () => {
      for (const run of runs) {
        /** @type {() => void} */ (run)();
      }

      // Its static initialization is complete: the class is ready. (If a
      // static constructor throws, the class is never ready.)
      cls.markReady();
    };
  }

  /**
   * Allocates the per-class {@link ClassTypes} holder if this class has any
   * dynamic argument or result types, or returns `null` otherwise. Every
   * dynamic holder shares one on-demand `resolve` closure so a constructor,
   * method, or helper called early (for example, from a later sibling class's
   * `extends` expression) resolves the class's types once before checking.
   *
   * @param {ReadonlyArray<*>} captures The class's captured bindings.
   * @param {?IotaFactory} iotaFactory The vat's `iota` factory.
   * @returns {?ClassTypes} The holder, or `null`.
   */
  #makeClassTypes(captures, iotaFactory) {
    if (!this.#hasClassLevelTypes) {
      return null;
    }

    /** @type {ClassTypes} */
    const classTypes = {
      construct:     null,
      methods:       [],
      helpers:       null,
      staticMethods: [],
      staticHelpers: null,
      resolved:      false
    };
    const resolveAll = () => {
      this.resolveClassTypes(captures, classTypes, iotaFactory);
    };
    const holderOf = (/** @type {FunctionExec} */ fn) => {
      if (!fn.hasDynamicTypes) {
        return fn.staticTypes;
      }

      const holder = fn.makeEmptyTypes();

      holder.resolve = resolveAll;
      return holder;
    };

    classTypes.construct = (this.#construct === null)
      ? null
      : holderOf(this.#construct);
    classTypes.methods = this.#methods.map(holderOf);
    classTypes.helpers = (this.#helpers === null)
      ? null
      : /** @type {ReadonlyArray<FunctionExec>} */ (
        this.#helpers.functions).map(holderOf);
    classTypes.staticMethods = this.#staticMethods.map(holderOf);
    classTypes.staticHelpers = (this.#staticHelpers === null)
      ? null
      : /** @type {ReadonlyArray<FunctionExec>} */ (
        this.#staticHelpers.functions).map(holderOf);

    return classTypes;
  }

  /**
   * Makes this class's part of a class: of itself, or of a class under it.
   *
   * @param {FabricUserClass} cls This class.
   * @param {ReadonlyArray<*>} captures The class's captured bindings.
   * @param {?ClassTypes} classTypes The class's resolved types, or `null`.
   * @param {?IotaFactory} iotaFactory The vat's `iota` factory.
   * @param {FabricUserClass} receiver The class the part is of.
   * @returns {StaticLevel} The part.
   */
  #makeStaticLevel(cls, captures, classTypes, iotaFactory, receiver) {
    /** @type {Map<string, Cell>} */
    const slots   = new Map();
    /** @type {Map<string, *>} */
    const helpers = new Map();
    /** @type {Map<string, FabricFunction>} */
    const methods = new Map();

    if ((this.#staticVars.length === 0) && (this.#staticHelpers === null)
        && (this.#staticMethods.length === 0)
        && (this.#staticConstruct === null)) {
      return {
        cls: /** @type {FabricUserClass} */ (cls.metaclass),
        slots, helpers, methods, run: null
      };
    }

    const locals = new Array(this.#staticFrameSize);
    const frame  = new ExecFrame(locals, captures, iotaFactory);

    locals[this.#staticThisSlot] = receiver;

    if (this.#staticSuperSlot >= 0) {
      locals[this.#staticSuperSlot] =
        /** @type {FabricClass} */ (cls.superclass);
    }

    for (const v of this.#staticVars) {
      // A static member class's slot is bound, and found as the static
      // helpers are, but is no part of the class's state.
      const slot = new Cell(null, true);

      (v.memberClass ? helpers : slots).set(v.name, slot);
      locals[v.slot] = slot;
    }

    let staticMethodTypes = classTypes?.staticMethods ?? null;
    let staticHelperTypes = classTypes?.staticHelpers ?? null;

    if (this.#hasStaticMemberTypes) {
      /** @type {Array<{ resolved: ResolvedTypes, argIndex: number }>} */
      const targets = [];

      staticMethodTypes = this.#staticMethods.map((fn, i) => {
        const base = /** @type {ClassTypes} */ (classTypes).staticMethods[i];

        if (!fn.hasStaticMemberTypes) {
          return base;
        }

        const cloned = fn.cloneTypes(/** @type {ResolvedTypes} */ (base));

        for (const entry of fn.staticMemberTypeEntries()) {
          targets.push({ resolved: cloned, argIndex: entry.argIndex });
        }

        return cloned;
      });

      if (this.#staticHelpers !== null) {
        const staticHelperFns = /** @type {ReadonlyArray<FunctionExec>} */ (
          this.#staticHelpers.functions);

        staticHelperTypes = staticHelperFns.map((fn, i) => {
          const base = /** @type {Array<?ResolvedTypes>} */ (
            /** @type {ClassTypes} */ (classTypes).staticHelpers)[i];

          if (!fn.hasStaticMemberTypes) {
            return base;
          }

          const cloned = fn.cloneTypes(/** @type {ResolvedTypes} */ (base));

          for (const entry of fn.staticMemberTypeEntries()) {
            targets.push({ resolved: cloned, argIndex: entry.argIndex });
          }

          return cloned;
        });
      }

      if (this.#staticTypesSlot >= 0) {
        locals[this.#staticTypesSlot] = targets;
      }
    }

    if (this.#staticHelpers !== null) {
      this.#staticHelpers.bind(frame, staticHelperTypes);

      const helperNames = this.#staticHelpers.names;
      const helperSlots = this.#staticHelpers.slots;

      for (let i = 0; i < helperNames.length; i++) {
        helpers.set(helperNames[i], locals[helperSlots[i]]);
      }
    }

    for (let i = 0; i < this.#staticMethods.length; i++) {
      const m = this.#staticMethods[i];

      methods.set(/** @type {string} */ (m.name), m.makeFunction(frame, null,
        (staticMethodTypes === null) ? undefined : staticMethodTypes[i]));
    }

    const construct = this.#staticConstruct;
    const run       = (construct === null)
      ? null
      : () => {
        construct.makeFunction(frame).call([], null);
      };

    return {
      cls: /** @type {FabricUserClass} */ (cls.metaclass),
      slots, helpers, methods, run
    };
  }

  /**
   * Evaluates the class's superclass expression in `frame` and checks that it
   * is an extendable class.
   *
   * @param {ExecFrame} frame The activation frame.
   * @returns {FabricClass} The superclass.
   */
  #superclassOf(frame) {
    const exec = /** @type {ExpressionExec} */ (this.#superclass);

    try {
      const value = exec.evaluateElseNull(frame);

      if (value === null) {
        throw FlanRuntimeError.voidFor('a class\'s superclass');
      } else if (!(value instanceof FabricClass)) {
        throw FlanRuntimeError.notAClass(value.className,
          Class.EXTENDS_KEYWORD);
      } else if ((value !== FabricClass.OBJECT)
          && (!(value instanceof FabricUserClass) || value.isFinal
            || value.isMetaclass)) {
        // A built-in class (but `Object`) or a metaclass is final, as is a
        // class declared so; `Value` and `Any` are sealed.
        throw FlanRuntimeError.notExtendable(value.classNameString,
          (value === FabricClass.VALUE) || (value === FabricClass.ANY));
      }

      return value;
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, exec.span);
    }
  }

  /**
   * Makes this class's part of an object: its transient level frame, instance
   * variable cells, helper functions, and methods, and what runs its
   * construction and checks it.
   *
   * @param {FabricUserClass} cls The class.
   * @param {ReadonlyArray<*>} captures The class's captured bindings.
   * @param {?ClassTypes} classTypes The class's resolved types, or `null`.
   * @param {IotaFactory} iotaFactory The vat's `iota` factory.
   * @param {FabricUserObject} obj The object.
   * @returns {Level} The part.
   */
  #makeLevel(cls, captures, classTypes, iotaFactory, obj) {
    /** @type {Map<string, Cell>} */
    const slots  = new Map();
    const locals = new Array(this.#instanceFrameSize);
    const frame  = new ExecFrame(locals, captures, iotaFactory);

    locals[this.#instanceThisSlot] = obj;

    if (this.#instanceClassSlot >= 0) {
      locals[this.#instanceClassSlot] = cls;
    }

    if (this.#instanceSuperSlot >= 0) {
      locals[this.#instanceSuperSlot] =
        /** @type {FabricClass} */ (cls.superclass);
    }

    for (const v of this.#vars) {
      // Each slot may hold `void` until assigned; the parser's checks keep
      // a slot that may not from being read or left so. A member class's
      // slot is bound, but is no part of the object's state.
      const slot = new Cell(null, true);

      if (!v.memberClass) {
        slots.set(v.name, slot);
      }

      locals[v.slot] = slot;
    }

    if (this.#helpers !== null) {
      this.#helpers.bind(frame, classTypes?.helpers ?? null);
    }

    /** @type {Map<string, FabricFunction>} */
    const methods = new Map();

    for (let i = 0; i < this.#methods.length; i++) {
      const m = this.#methods[i];

      methods.set(/** @type {string} */ (m.name), m.makeFunction(frame, null,
        (classTypes === null) ? undefined : classTypes.methods[i]));
    }

    return {
      cls, slots, methods,
      run:   (args, keywords) =>
        this.#runLevel(cls, frame, classTypes, obj, args, keywords),
      check: () => this.#checkLevel(slots)
    };
  }

  /**
   * Runs the class's construction on its part of an object.
   *
   * @param {FabricUserClass} cls The class.
   * @param {ExecFrame} frame The transient level frame of the class's part.
   * @param {?ClassTypes} classTypes The class's resolved types, or `null`.
   * @param {FabricUserObject} obj The object.
   * @param {Array<BaseFabricValue>} args The arguments.
   * @param {ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments.
   */
  #runLevel(cls, frame, classTypes, obj, args, keywords) {
    const simple = this.#simple;

    if (simple === null) {
      /** @type {FunctionExec} */ (this.#construct).makeFunction(frame, null,
        (classTypes === null) ? undefined : classTypes.construct)
        .call(args, (keywords.size === 0) ? null : keywords);
      return;
    }

    const superclass = /** @type {FabricClass} */ (cls.superclass);

    if (simple.pass) {
      for (const init of simple.inits) {
        init.execute(frame);
      }

      ClassExec.superConstruct(obj, superclass, args, keywords);
      return;
    }

    // It takes no arguments, as `super()` gives none.
    if (keywords.size !== 0) {
      throw FlanRuntimeError.methodNoKeyword(ClassExec.NEW_METHOD,
        /** @type {string} */ (keywords.keys().next().value));
    } else if (args.length !== 0) {
      throw FlanRuntimeError.methodArgCount(ClassExec.NEW_METHOD, 0,
        args.length);
    }

    for (const init of simple.inits) {
      init.execute(frame);
    }

    try {
      ClassExec.superConstruct(obj, superclass, [], ClassExec.#NO_KEYWORDS);
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, simple.superSpan);
    }

    for (const set of simple.post) {
      set.execute(frame);
    }
  }

  /**
   * Checks that a part of an object has each instance variable assigned,
   * once the object is made.
   *
   * @param {ReadonlyMap<string, Cell>} slots The part's slots.
   */
  #checkLevel(slots) {
    for (const v of this.#vars) {
      if (v.memberClass) {
        continue;
      }

      const slot = /** @type {Cell} */ (slots.get(v.name));

      if (!v.opt && (slot.value === null)) {
        // The parser's checks guarantee every slot is assigned.
        throw FlanInternalError.unexpectedState(
          `instance variable \`${v.name}\` not assigned`);
      }
    }
  }

  /**
   * Makes an object of the class.
   *
   * @param {FabricUserClass} cls The class.
   * @param {ReadonlyArray<*>} captures The class's captured bindings.
   * @param {?ClassTypes} classTypes The class's resolved types, or `null`.
   * @param {IotaFactory} iotaFactory The vat's identities.
   * @param {Array<BaseFabricValue>} args The positional arguments of `new`.
   * @param {ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments of `new`.
   * @returns {FabricUserObject} The object.
   */
  #makeObject(cls, captures, classTypes, iotaFactory, args, keywords) {
    // The object's `iota` is named after its class, which is what `debug`
    // writes of it: `#object(<class>)`.
    const obj     = new FabricUserObject(iotaFactory.makeIota(this.#iotaName),
      cls);
    const classes = cls.levels;

    if (classes.length === 1) {
      // No class of a class statement over this one: one part.
      const level = this.#makeLevel(cls, captures, classTypes, iotaFactory,
        obj);

      obj.setUp(level.slots, level.methods);
      level.run(args, keywords);
      level.check();
      obj.markReady();
      return obj;
    }

    const levels = /** @type {Map<FabricUserClass, Level>} */ (
      ClassExec.#setUpParts(obj, cls, obj,
        this.#makeLevel(cls, captures, classTypes, iotaFactory, obj)));
    const own    = /** @type {Level} */ (levels.get(cls));

    ClassExec.#constructing.set(obj, levels);

    try {
      own.run(args, keywords);
    } finally {
      ClassExec.#constructing.delete(obj);
    }

    for (const level of levels.values()) {
      level.check();
    }

    obj.markReady();
    return obj;
  }

  //
  // Static members
  //

  /**
   * @type {string} The method `new` calls, as `super(<args>)` does (see
   * {@link #superConstruct}).
   */
  static NEW_METHOD = 'op new';

  /**
   * @type {WeakMap<FabricUserObject, ReadonlyMap<FabricUserClass, Level>>}
   * The parts of the objects being made, by object, while their
   * construction runs, for `super(<args>)` to run a superclass's part's.
   */
  static #constructing = new WeakMap();

  /** @type {ReadonlyMap<string, BaseFabricValue>} No keyword arguments. */
  static #NO_KEYWORDS = new Map();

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
        throw FlanRuntimeError.methodNoKeyword(ClassExec.NEW_METHOD,
          /** @type {string} */ (keywords.keys().next().value));
      } else if (args.length !== 0) {
        throw FlanRuntimeError.methodArgCount(ClassExec.NEW_METHOD, 0,
          args.length);
      }

      return null;
    }

    const level = ClassExec.#constructing.get(obj)?.get(superclass);

    if (level === undefined) {
      // The parser's checks guarantee `super(<args>)` is called only by a
      // constructor, as the object is made.
      throw FlanInternalError.unexpectedState('no construction under way');
    }

    level.run(args, keywords);
    return null;
  }

  /**
   * Makes an object's parts and methods, and gives them to it: a part of
   * each class from the topmost one defined by a class statement down to
   * the object's (its own given, the others made by their classes for
   * `receiver`), and its methods, flattened from the parts by its class's
   * table.
   *
   * @param {FabricUserObject} obj The object.
   * @param {FabricUserClass} cls The object's class.
   * @param {BaseFabricValue} receiver What the parts' code is bound to as
   *   `this`: the object, or, for a metaclass's object, the class it is.
   * @param {Level|StaticLevel} own The class's own part.
   * @returns {Map<FabricUserClass, Level|StaticLevel>}
   *   The parts, by class, from the topmost class's down.
   */
  static #setUpParts(obj, cls, receiver, own) {
    /** @type {Map<FabricUserClass, Level|StaticLevel>} */
    const levels = new Map();

    for (const c of cls.levels) {
      levels.set(c, (c === cls)
        ? own
        : /** @type {Level|StaticLevel} */ (c.makeLevel(receiver)));
    }

    /** @type {Map<string, FabricFunction>} */
    const methods = new Map();

    for (const [name, definer] of cls.methodTable) {
      methods.set(name, /** @type {FabricFunction} */ (
        /** @type {*} */ (levels.get(definer)).methods.get(name)));
    }

    obj.setUp(own.slots, methods, [...levels.values()]);
    return levels;
  }

  static {
    Object.freeze(this);
  }
}
