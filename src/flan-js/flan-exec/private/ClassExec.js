import {
  BaseFabricValue, FabricClass, FabricObject, FabricUserClass,
  FabricUserObject
} from '@this/data-model';
import { FlanArgError, FlanInternalError, FlanRuntimeError } from '@this/error';
import { Class } from '@this/flan-ast';

import { CallSite } from '#p/CallSite';
import { Cell } from '#p/Cell';
import { ErrorValues } from '#p/ErrorValues';
import { ExecFrame } from '#p/ExecFrame';
import { Frames } from '#p/Frames';
import { FuncsExec } from '#p/FuncsExec';
import { GuardedCell } from '#p/GuardedCell';
import { MemberGuardExec } from '#p/MemberGuardExec';
import { SuperConstruction } from '#p/SuperConstruction';

/** @typedef {import('@this/data-model').FabricFunction} FabricFunction */
/** @typedef {import('@this/data-model').IotaFactory} IotaFactory */
/** @typedef {import('#p/Evaluation').ExpressionExec} ExpressionExec */
/** @typedef {import('#p/Evaluation').FlanSpan} FlanSpan */
/** @typedef {import('#p/ExecFrame').CaptureSpec} CaptureSpec */
/** @typedef {import('#p/IotaPlan').ClassIotaMakers} ClassIotaMakers */
/** @typedef {import('#p/FunctionExec').FunctionExec} FunctionExec */
/** @typedef {import('#p/FunctionExec').ResolvedGuards} ResolvedGuards */
/**
 * @typedef {import('#p/LoggedVarSetExec').LoggedVarSetExec} LoggedVarSetExec
 */
/** @typedef {import('#p/Unassigned').Unassigned} Unassigned */
/** @typedef {import('#p/VarSetExec').VarSetExec} VarSetExec */
/**
 * @typedef {{
 *   construct: ?ResolvedGuards,
 *   methods: Array<?ResolvedGuards>,
 *   helpers: ?Array<?ResolvedGuards>,
 *   staticMethods: Array<?ResolvedGuards>,
 *   staticHelpers: ?Array<?ResolvedGuards>,
 *   resolved: boolean
 * }} ClassGuards
 * Per-class resolved guard holders for outer/run-scoped guards on the class's
 * constructor, methods, helper functions, static methods, and static helper
 * functions. Shared across all objects of the class (zero per-object guard
 * storage). `null` on classes whose functions are all unguarded or use only
 * compile-time constant guards.
 */
/**
 * @typedef {{ cls: FabricUserClass,
 *   slots: ReadonlyMap<string, Cell|GuardedCell>,
 *   methods: ReadonlyMap<string, FabricFunction>,
 *   run: (args: ReadonlyArray<BaseFabricValue>,
 *     keywords: ReadonlyMap<string, BaseFabricValue>) => void,
 *   check: () => void }} Level
 * A class's part of an object being made (see `FabricUserClass`), with what
 * runs the class's construction on it (its initializers and constructor,
 * given the arguments, which also make its member classes) and what checks,
 * once the object is made, that its instance variables are assigned.
 */
/**
 * @typedef {{ cls: FabricUserClass,
 *   slots: ReadonlyMap<string, Cell|GuardedCell>,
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
 *   memberClass?: boolean, guarded?: boolean, unassigned: Unassigned }} VarExec
 * An instance or static variable, translated: its name, its local slot index
 * in its level frame, whether it may hold `void`, whether it is a member
 * class's slot (which the constructor assigns the class it makes; it is not
 * part of the object's state), whether it is a guarded `let` member (whose slot
 * is a deferred {@link GuardedCell}), and what its slot is until it is
 * assigned.
 */
/**
 * @typedef {{ inits: ReadonlyArray<VarSetExec|LoggedVarSetExec>,
 *   post: ReadonlyArray<VarSetExec|LoggedVarSetExec>, quiet: boolean,
 *   pass: boolean, span: ?FlanSpan, superSpan: ?FlanSpan,
 *   callSpan: ?FlanSpan }} SimpleConstructor
 * A constructor run with no function made or called (see `ClassExec`): the
 * assignments of instance variables it makes before its call of the
 * superclass's construction (`inits`) and after it (`post`); whether those are
 * all of constants, with no guard (`quiet`), so that none can fail or make an
 * error; whether that call passes all of `new`'s arguments (`pass`), as only
 * the one the parser writes for a class with no constructor does, or is
 * `super()`, with none (so that `new` takes none); the constructor's span
 * (`span`), or that of the nearest part around it which has one, or `null` for
 * none; the call's span (`superSpan`), the constructor's for a call the parser
 * wrote in one, or `null` for none; and the span an error of the call is
 * located at (`callSpan`): that one, or that of the nearest part around it.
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
 *   guardsSlot: number,
 *   vars: ReadonlyArray<VarExec>,
 *   construct: ?FunctionExec,
 *   methods: ReadonlyArray<FunctionExec>,
 *   helpers: ?FuncsExec
 * }} StaticsExec
 * A class's static members, translated: its level frame layout, static
 * variables, static constructor (or `null` for none), static methods, and
 * static helper functions. `guardsSlot` is the anonymous local slot index in
 * the static level frame holding static-member-scoped guard targets, or `-1`
 * if no static method or helper uses a static member as a guard.
 */

/**
 * The executable form of a class statement or expression (a `Class` node):
 * what defining the class does, which is to capture the class's outer free
 * variables into one flat array of captures and make a `FabricUserClass` (and
 * its metaclass) whose `op new` makes an object and runs the constructor.
 *
 * Each object part (`#makeLevel`) and class part (`#makeStaticLevel`) builds
 * one transient `ExecFrame`, whose `captures` is the class's array of captures,
 * not a copy, and which holds `this`, optional `class`/`super`, the level's
 * `Cell`s, and its helper functions in `locals`. Each method and helper
 * captures only the exact slots it uses into its own flat capture array, after
 * which the transient level frame is dropped once construction completes.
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
   * @type {number} The slot in the class's array of captures which is filled
   * with the new `FabricUserClass` (for a class expression referring to its own
   * name), or `-1` for none.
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
  #finalMethodNames;

  /**
   * @type {ReadonlyArray<string>} The names of the static methods declared
   * `final`.
   */
  #staticFinalMethodNames;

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
   * descriptors for static-member-scoped method/helper guards, or `-1`.
   */
  #staticGuardsSlot;

  /**
   * @type {boolean} Whether any constructor, method, or helper on this class
   * has dynamic (non-constant) argument or result guards.
   */
  #hasClassLevelGuards;

  /**
   * @type {boolean} Whether any static method or static helper on this class
   * has a static-member-scoped argument or result guard.
   */
  #hasStaticMemberGuards;

  /** @type {ExpressionExec} The superclass expression. */
  #superclass;

  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /**
   * @type {{ vars: ReadonlyArray<string>, methods: ReadonlyArray<string>,
   *   finals: { finalMethodNames: ReadonlyArray<string> },
   *   staticVars: ReadonlyArray<string>,
   *   staticMethods: ReadonlyArray<string> }} The names the class's
   * `FabricUserClass` is made with.
   */
  #names;

  /**
   * @type {?ClassIotaMakers} The makers of the `iota`s of the class, of its
   * metaclass, and of its objects, or `null` for that of the vat they are made
   * in.
   */
  #iotaMakers;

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
   * @param {?ClassIotaMakers} [iotaMakers] The makers of the `iota`s of the
   *   class, of its metaclass, and of its objects, or `null` (the default) for
   *   that of the vat they are made in.
   */
  constructor(name, captureSpecs, selfCaptureSlot, instance, isFinal, span,
      superclass, statics = null, finals = null, iotaMakers = null) {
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
    this.#finalMethodNames  = Object.freeze([...(finals?.instance ?? [])]);
    this.#staticFinalMethodNames =
      Object.freeze([...(finals?.static ?? [])]);
    this.#final             = isFinal;
    this.#span              = span;

    this.#staticFrameSize  = statics?.frameSize ?? 0;
    this.#staticThisSlot   = statics?.thisSlot ?? -1;
    this.#staticSuperSlot  = statics?.superSlot ?? -1;
    this.#staticGuardsSlot = statics?.guardsSlot ?? -1;
    this.#staticVars       = Object.freeze([...(statics?.vars ?? [])]);
    this.#staticMethods    = Object.freeze([...(statics?.methods ?? [])]);
    this.#staticHelpers    = statics?.helpers ?? null;
    this.#staticConstruct  = statics?.construct ?? null;
    this.#superclass       = superclass;
    this.#iotaMakers       = iotaMakers;

    const helperFns = (this.#helpers === null)
      ? []
      : /** @type {ReadonlyArray<FunctionExec>} */ (this.#helpers.functions);
    const staticHelperFns = (this.#staticHelpers === null)
      ? []
      : /** @type {ReadonlyArray<FunctionExec>} */ (
        this.#staticHelpers.functions);

    this.#hasStaticMemberGuards =
      this.#staticMethods.some((f) => f.hasStaticMemberGuards)
      || staticHelperFns.some((f) => f.hasStaticMemberGuards);
    this.#hasClassLevelGuards =
      (this.#construct?.hasDynamicGuards ?? false)
      || this.#methods.some((f) => f.hasDynamicGuards)
      || helperFns.some((f) => f.hasDynamicGuards)
      || this.#staticMethods.some((f) => f.hasDynamicGuards)
      || staticHelperFns.some((f) => f.hasDynamicGuards);

    const varNames = (/** @type {ReadonlyArray<VarExec>} */ vs) =>
      Object.freeze(vs.filter((v) => !v.memberClass).map((v) => v.name));
    const funcNames = (/** @type {ReadonlyArray<FunctionExec>} */ fs) =>
      Object.freeze(fs.map((f) => /** @type {string} */ (f.name)));

    this.#names = Object.freeze({
      vars:          varNames(this.#vars),
      methods:       funcNames(this.#methods),
      finals:
        Object.freeze({ finalMethodNames: this.#finalMethodNames }),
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
   * makes the class with a flat array of captures of its own (binding its own
   * name there if referenced), sets up its static side, and runs its static
   * constructor.
   *
   * @param {ExecFrame} frame The enclosing activation frame.
   * @returns {FabricUserClass} The class.
   */
  evaluateElseNull(frame) {
    try {
      const { cls, captures, classGuards } = this.makeClass(frame);

      if (classGuards !== null) {
        this.resolveClassGuards(captures, classGuards, frame.iotaFactory);
      }

      const init = this.setUpClassSide(cls, captures, classGuards,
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
   * Makes the class and its flat array of captures, evaluating its superclass
   * expression in `frame`.
   *
   * @param {ExecFrame} frame The enclosing activation frame, which must be of
   *   a vat.
   * @returns {{ cls: FabricUserClass, captures: Array<*>,
   *   classGuards: ?ClassGuards }} The new class, its captured bindings, and
   *   its per-class guard holder (or `null` if all functions are unguarded or
   *   use only compile-time constants).
   */
  makeClass(frame) {
    const iotaFactory = frame.iotaFactory;

    if (iotaFactory === null) {
      throw FlanArgError.mustBe('frame', 'a frame of a vat');
    }

    const superclass  = this.#superclassOf(frame);
    const captures    = ExecFrame.capture(frame, this.#captureSpecs);
    const classGuards = this.#makeClassGuards(captures, iotaFactory);
    const self        = this;
    /** @type {?FabricUserClass} */
    let   cls         = null;

    const construct = (
        /** @type {ReadonlyArray<BaseFabricValue>} */ args,
        /** @type {ReadonlyMap<string, BaseFabricValue>} */ keywords) =>
      self.#makeObject(/** @type {FabricUserClass} */ (cls), captures,
        classGuards, iotaFactory, args, keywords);
    const makeLevel = (/** @type {BaseFabricValue} */ obj) =>
      self.#makeLevel(/** @type {FabricUserClass} */ (cls), captures,
        classGuards, iotaFactory, /** @type {FabricUserObject} */ (obj));
    const makeStaticLevel = (/** @type {BaseFabricValue} */ receiver) =>
      self.#makeStaticLevel(/** @type {FabricUserClass} */ (cls), captures,
        classGuards, iotaFactory, /** @type {FabricUserClass} */ (receiver));

    // The class's `iota`, then its metaclass's, each taking the next
    // sequence number.
    const makers = this.#iotaMakers;
    const iota   =
      (makers?.cls ?? iotaFactory).makeIota(this.#iotaName);

    try {
      const names = this.#names;

      cls = new FabricUserClass(iota, this.#name, names.vars, this.#final,
        construct,
        (makers?.metaclass ?? iotaFactory).makeIota((this.#iotaName === null)
          ? null
          : FabricClass.metaclassNameOf(this.#iotaName)),
        superclass, names.methods, makeLevel, names.finals,
        {
          varNames:     names.staticVars,
          methodNames:  names.staticMethods,
          finalMethodNames: this.#staticFinalMethodNames,
          makeLevel:    makeStaticLevel
        });
    } catch (e) {
      // A method or static method a class over it declares `final`.
      throw FlanRuntimeError.withSpan(e, this.#span);
    }

    if (this.#selfCaptureSlot >= 0) {
      captures[this.#selfCaptureSlot] = cls;
    }

    return { cls, captures, classGuards };
  }

  /**
   * Resolves all outer/run-scoped argument and result guards on this class's
   * constructor, methods, helper functions, static methods, and static helper
   * functions (in that fixed AST field order, each in declaration order) once
   * the class (or its run) has settled, before static initialization runs.
   *
   * @param {ReadonlyArray<*>} captures The class's captured bindings.
   * @param {ClassGuards} classGuards The per-class guard holder to populate.
   * @param {?IotaFactory} iotaFactory The vat's `iota` factory.
   */
  resolveClassGuards(captures, classGuards, iotaFactory) {
    if (classGuards.resolved) {
      return;
    }

    const classFrame = new ExecFrame(
      /** @type {Array<*>} */ (/** @type {*} */ (ExecFrame.EMPTY)),
      captures, iotaFactory);

    if ((this.#construct !== null) && this.#construct.hasDynamicGuards) {
      this.#construct.fillGuards(
        /** @type {ResolvedGuards} */ (classGuards.construct), classFrame);
    }

    for (let i = 0; i < this.#methods.length; i++) {
      const fn = this.#methods[i];

      if (fn.hasDynamicGuards) {
        fn.fillGuards(
          /** @type {ResolvedGuards} */ (classGuards.methods[i]), classFrame);
      }
    }

    if (this.#helpers !== null) {
      const helperFns    = /** @type {ReadonlyArray<FunctionExec>} */ (
        this.#helpers.functions);
      const helperGuards = /** @type {Array<?ResolvedGuards>} */ (
        classGuards.helpers);

      for (let i = 0; i < helperFns.length; i++) {
        if (helperFns[i].hasDynamicGuards) {
          helperFns[i].fillGuards(
            /** @type {ResolvedGuards} */ (helperGuards[i]), classFrame);
        }
      }
    }

    for (let i = 0; i < this.#staticMethods.length; i++) {
      const fn = this.#staticMethods[i];

      if (fn.hasDynamicGuards) {
        fn.fillGuards(
          /** @type {ResolvedGuards} */ (classGuards.staticMethods[i]),
          classFrame);
      }
    }

    if (this.#staticHelpers !== null) {
      const staticHelperFns    = /** @type {ReadonlyArray<FunctionExec>} */ (
        this.#staticHelpers.functions);
      const staticHelperGuards = /** @type {Array<?ResolvedGuards>} */ (
        classGuards.staticHelpers);

      for (let i = 0; i < staticHelperFns.length; i++) {
        if (staticHelperFns[i].hasDynamicGuards) {
          staticHelperFns[i].fillGuards(
            /** @type {ResolvedGuards} */ (staticHelperGuards[i]), classFrame);
        }
      }
    }

    // Clear `resolve` on every holder only once the whole class has resolved
    // cleanly, so any object or function that escaped before a failure still
    // re-evaluates and throws the proper error rather than reading `null`.
    classGuards.resolved = true;

    if (classGuards.construct !== null) {
      classGuards.construct.resolve = null;
    }

    for (const h of classGuards.methods) {
      if (h !== null) {
        h.resolve = null;
      }
    }

    if (classGuards.helpers !== null) {
      for (const h of classGuards.helpers) {
        if (h !== null) {
          h.resolve = null;
        }
      }
    }

    for (const h of classGuards.staticMethods) {
      if (h !== null) {
        h.resolve = null;
      }
    }

    if (classGuards.staticHelpers !== null) {
      for (const h of classGuards.staticHelpers) {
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
   * @param {?ClassGuards} classGuards The class's resolved guards, or `null`.
   * @param {?IotaFactory} iotaFactory The vat's `iota` factory.
   * @returns {?() => void} What runs the static constructors, or `null`.
   */
  setUpClassSide(value, captures, classGuards, iotaFactory) {
    const cls    = /** @type {FabricUserClass} */ (value);
    const levels = ClassExec.#setUpParts(cls.metaclassObject,
      /** @type {FabricUserClass} */ (cls.metaclass), cls, () =>
        this.#makeStaticLevel(cls, captures, classGuards, iotaFactory, cls));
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
        // The definition is what calls each static constructor, so is its
        // call site (see `Frames`).
        Frames.state.callSite = new CallSite(this.#span);
        /** @type {() => void} */ (run)();
      }

      // Its static initialization is complete: the class is ready. (If a
      // static constructor throws, the class is never ready.)
      cls.markReady();
    };
  }

  /**
   * Allocates the per-class {@link ClassGuards} holder if this class has any
   * dynamic argument or result guards, or returns `null` otherwise. Every
   * dynamic holder shares one on-demand `resolve` closure so a constructor,
   * method, or helper called early (for example, from a later sibling class's
   * `extends` expression) resolves the class's guards once before checking.
   *
   * @param {ReadonlyArray<*>} captures The class's captured bindings.
   * @param {?IotaFactory} iotaFactory The vat's `iota` factory.
   * @returns {?ClassGuards} The holder, or `null`.
   */
  #makeClassGuards(captures, iotaFactory) {
    if (!this.#hasClassLevelGuards) {
      return null;
    }

    /** @type {ClassGuards} */
    const classGuards = {
      construct:     null,
      methods:       [],
      helpers:       null,
      staticMethods: [],
      staticHelpers: null,
      resolved:      false
    };
    const resolveAll = () => {
      this.resolveClassGuards(captures, classGuards, iotaFactory);
    };
    const holderOf = (/** @type {FunctionExec} */ fn) => {
      if (!fn.hasDynamicGuards) {
        return fn.staticGuards;
      }

      const holder = fn.makeEmptyGuards();

      holder.resolve = resolveAll;
      return holder;
    };

    classGuards.construct = (this.#construct === null)
      ? null
      : holderOf(this.#construct);
    classGuards.methods = this.#methods.map(holderOf);
    classGuards.helpers = (this.#helpers === null)
      ? null
      : /** @type {ReadonlyArray<FunctionExec>} */ (
        this.#helpers.functions).map(holderOf);
    classGuards.staticMethods = this.#staticMethods.map(holderOf);
    classGuards.staticHelpers = (this.#staticHelpers === null)
      ? null
      : /** @type {ReadonlyArray<FunctionExec>} */ (
        this.#staticHelpers.functions).map(holderOf);

    return classGuards;
  }

  /**
   * Makes this class's part of a class: of itself, or of a class under it.
   *
   * @param {FabricUserClass} cls This class.
   * @param {ReadonlyArray<*>} captures The class's captured bindings.
   * @param {?ClassGuards} classGuards The class's resolved guards, or `null`.
   * @param {?IotaFactory} iotaFactory The vat's `iota` factory.
   * @param {FabricUserClass} receiver The class the part is of.
   * @returns {StaticLevel} The part.
   */
  #makeStaticLevel(cls, captures, classGuards, iotaFactory, receiver) {
    /** @type {Map<string, Cell|GuardedCell>} */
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
      // helpers are, but is not part of the class's state. A guarded `let`
      // static variable gets a deferred `GuardedCell`.
      const slot = v.guarded
        ? GuardedCell.deferred(v.opt, v.unassigned)
        : new Cell(null, true, v.unassigned);

      (v.memberClass ? helpers : slots).set(v.name, slot);
      locals[v.slot] = slot;
    }

    let staticMethodGuards = classGuards?.staticMethods ?? null;
    let staticHelperGuards = classGuards?.staticHelpers ?? null;

    if (this.#hasStaticMemberGuards) {
      /** @type {Array<{ resolved: ResolvedGuards, argIndex: number }>} */
      const targets = [];

      staticMethodGuards = this.#staticMethods.map((fn, i) => {
        const base = /** @type {ClassGuards} */ (classGuards).staticMethods[i];

        if (!fn.hasStaticMemberGuards) {
          return base;
        }

        const cloned = fn.cloneGuards(/** @type {ResolvedGuards} */ (base));

        for (const entry of fn.staticMemberGuardEntries()) {
          targets.push({ resolved: cloned, argIndex: entry.argIndex });
        }

        return cloned;
      });

      if (this.#staticHelpers !== null) {
        const staticHelperFns = /** @type {ReadonlyArray<FunctionExec>} */ (
          this.#staticHelpers.functions);

        staticHelperGuards = staticHelperFns.map((fn, i) => {
          const base = /** @type {Array<?ResolvedGuards>} */ (
            /** @type {ClassGuards} */ (classGuards).staticHelpers)[i];

          if (!fn.hasStaticMemberGuards) {
            return base;
          }

          const cloned  = fn.cloneGuards(/** @type {ResolvedGuards} */ (base));
          const entries = fn.staticMemberGuardEntries();

          for (const entry of entries) {
            targets.push({ resolved: cloned, argIndex: entry.argIndex });
          }

          // Code of a static member class may call it before its guards are
          // stored (see `Unassigned`), which then evaluates them.
          cloned.resolve = () => {
            for (const { guard, argIndex } of entries) {
              const name = /** @type {*} */ (guard).name;

              MemberGuardExec.setGuard(cloned, argIndex,
                ClassExec.#earlyGuardOf(name, guard.span,
                  slots.get(name) ?? helpers.get(name)));
            }

            cloned.resolve = null;
          };

          return cloned;
        });
      }

      if (this.#staticGuardsSlot >= 0) {
        locals[this.#staticGuardsSlot] = targets;
      }
    }

    if (this.#staticHelpers !== null) {
      this.#staticHelpers.bind(frame, staticHelperGuards);

      const helperNames = this.#staticHelpers.names;
      const helperSlots = this.#staticHelpers.slots;

      for (let i = 0; i < helperNames.length; i++) {
        helpers.set(helperNames[i], locals[helperSlots[i]]);
      }
    }

    for (let i = 0; i < this.#staticMethods.length; i++) {
      const m = this.#staticMethods[i];

      methods.set(/** @type {string} */ (m.name), m.makeFunction(frame, null,
        (staticMethodGuards === null) ? undefined : staticMethodGuards[i]));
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
   * is an extendable class. An error of it is located at the expression, or at
   * the class if that has no span.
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
        // class declared so; sealed built-in classes (`Any`, `Value`,
        // `DataFormat`, `InputStream`) report `sealed: true`.
        throw FlanRuntimeError.notExtendable(
          value.classNameString, value.isSealed);
      }

      return value;
    } catch (e) {
      throw FlanRuntimeError.withSpan(e, exec.span ?? this.#span);
    }
  }

  /**
   * Makes this class's part of an object: its transient level frame, instance
   * variable cells, helper functions, and methods, and what runs its
   * construction and checks it.
   *
   * @param {FabricUserClass} cls The class.
   * @param {ReadonlyArray<*>} captures The class's captured bindings.
   * @param {?ClassGuards} classGuards The class's resolved guards, or `null`.
   * @param {IotaFactory} iotaFactory The vat's `iota` factory.
   * @param {FabricUserObject} obj The object.
   * @returns {Level} The part.
   */
  #makeLevel(cls, captures, classGuards, iotaFactory, obj) {
    /** @type {Map<string, Cell|GuardedCell>} */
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
      // Each unguarded slot may hold `void` until assigned; the parser's
      // checks keep a slot that may not from being left so. A guarded
      // `let` member gets a deferred `GuardedCell` whose guard is set when its
      // declaration runs. A member class's slot is bound, but is not part of
      // the object's state.
      const slot = v.guarded
        ? GuardedCell.deferred(v.opt, v.unassigned)
        : new Cell(null, true, v.unassigned);

      if (!v.memberClass) {
        slots.set(v.name, slot);
      }

      locals[v.slot] = slot;
    }

    if (this.#helpers !== null) {
      this.#helpers.bind(frame, classGuards?.helpers ?? null);
    }

    /** @type {Map<string, FabricFunction>} */
    const methods = new Map();

    for (let i = 0; i < this.#methods.length; i++) {
      const m = this.#methods[i];

      methods.set(/** @type {string} */ (m.name), m.makeFunction(frame, null,
        (classGuards === null) ? undefined : classGuards.methods[i]));
    }

    return {
      cls, slots, methods,
      run:   (args, keywords) =>
        this.#runLevel(cls, frame, classGuards, obj, args, keywords),
      check: () => this.#checkLevel(slots)
    };
  }

  /**
   * Runs the class's construction on its part of an object.
   *
   * @param {FabricUserClass} cls The class.
   * @param {ExecFrame} frame The transient level frame of the class's part.
   * @param {?ClassGuards} classGuards The class's resolved guards, or `null`.
   * @param {FabricUserObject} obj The object.
   * @param {ReadonlyArray<BaseFabricValue>} args The arguments.
   * @param {ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments.
   */
  #runLevel(cls, frame, classGuards, obj, args, keywords) {
    const simple = this.#simple;

    if (simple === null) {
      /** @type {FunctionExec} */ (this.#construct).makeFunction(frame, null,
        (classGuards === null) ? undefined : classGuards.construct)
        .call(args, (keywords.size === 0) ? null : keywords);
      return;
    }

    const superclass = /** @type {FabricClass} */ (cls.superclass);

    if (!simple.pass) {
      // It takes no arguments, as `super()` gives none.
      if (keywords.size !== 0) {
        throw FlanRuntimeError.methodNoKeyword(SuperConstruction.NEW_METHOD,
          BaseFabricValue.keysNotTaken(keywords.keys()));
      } else if (args.length !== 0) {
        throw FlanRuntimeError.methodArgCount(SuperConstruction.NEW_METHOD, 0,
          args.length);
      }
    }

    const superCall = !simple.pass && (superclass instanceof FabricUserClass);

    if (simple.quiet && !superCall) {
      // No stack is captured in this, so it needs no activation.
      for (const init of simple.inits) {
        init.execute(frame);
      }

      for (const set of simple.post) {
        set.execute(frame);
      }
    } else {
      this.#runSimple(simple, frame, obj, superCall ? superclass : null);
    }

    if (simple.pass) {
      SuperConstruction.superConstruct(obj, superclass, args, keywords);
    }
  }

  /**
   * Runs the code of a simple constructor, in an activation of its own (see
   * `Frames`), as `FunctionExec` runs a function's: that it is run with no
   * function made does not show in a stack.
   *
   * @param {SimpleConstructor} simple The constructor.
   * @param {ExecFrame} frame The transient level frame of the class's part.
   * @param {FabricUserObject} obj The object.
   * @param {?FabricClass} superclass The superclass, for the constructor's
   *   `super()`; or `null` if that does nothing (the superclass is `Object`),
   *   or for a class with no constructor of its own, only whose initializers
   *   are run here.
   */
  #runSimple(simple, frame, obj, superclass) {
    const iotaFactory = frame.iotaFactory;
    const state       = Frames.state;
    const caller      = state.top;
    const callSite    = state.callSite;

    state.top = { name: null, callSite, caller, iotaFactory };

    try {
      for (const init of simple.inits) {
        init.execute(frame);
      }

      if (superclass !== null) {
        const site =
          new CallSite(simple.superSpan, SuperConstruction.NEW_METHOD);

        try {
          state.callSite = site;
          SuperConstruction.superConstruct(obj, superclass, [],
            ClassExec.#NO_KEYWORDS);
        } catch (e) {
          throw FlanRuntimeError.withSpan(
            Frames.errorOfCall(e, site), simple.callSpan);
        }
      }

      for (const set of simple.post) {
        set.execute(frame);
      }
    } catch (e) {
      throw ErrorValues.carrierOf(FlanRuntimeError.withSpan(e, simple.span),
        iotaFactory, simple.span === null);
    } finally {
      state.top      = caller;
      state.callSite = callSite;
    }
  }

  /**
   * Checks that a part of an object has each instance variable assigned,
   * once the object is made.
   *
   * @param {ReadonlyMap<string, Cell|GuardedCell>} slots The part's slots.
   */
  #checkLevel(slots) {
    for (const v of this.#vars) {
      if (v.memberClass) {
        continue;
      }

      const slot = /** @type {Cell|GuardedCell} */ (slots.get(v.name));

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
   * @param {?ClassGuards} classGuards The class's resolved guards, or `null`.
   * @param {IotaFactory} iotaFactory The vat's identities.
   * @param {ReadonlyArray<BaseFabricValue>} args The positional arguments of
   *   `new`.
   * @param {ReadonlyMap<string, BaseFabricValue>} keywords The keyword
   *   arguments of `new`.
   * @returns {FabricUserObject} The object.
   */
  #makeObject(cls, captures, classGuards, iotaFactory, args, keywords) {
    // The object's `iota` is named after its class, which is what messages
    // call it by. (`debug` writes it by its class and its sequence number.)
    const obj     = new FabricUserObject(
      (this.#iotaMakers?.object ?? iotaFactory).makeIota(this.#iotaName), cls);
    const classes = cls.levels;

    if (classes.length === 1) {
      // No class of a class statement over this one: one part.
      const level = this.#makeLevel(cls, captures, classGuards, iotaFactory,
        obj);

      obj.setUp(level.slots, level.methods);
      level.run(args, keywords);
      level.check();
      obj.markReady();
      return obj;
    }

    const levels = /** @type {Map<FabricUserClass, Level>} */ (
      ClassExec.#setUpParts(obj, cls, obj, () =>
        this.#makeLevel(cls, captures, classGuards, iotaFactory, obj)));
    const own    = /** @type {Level} */ (levels.get(cls));

    SuperConstruction.begin(obj, levels);

    try {
      own.run(args, keywords);
    } finally {
      SuperConstruction.end(obj);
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

  /** @type {ReadonlyMap<string, BaseFabricValue>} No keyword arguments. */
  static #NO_KEYWORDS = new Map();

  /**
   * Gets the guard which a static variable (or static member class) is, for a
   * call of a static helper function before the static constructor evaluates
   * its guards.
   *
   * @param {string} name The variable's name.
   * @param {?FlanSpan} span The guard's span, or `null`.
   * @param {Cell|GuardedCell} slot The variable's slot.
   * @returns {BaseFabricValue} The guard.
   */
  static #earlyGuardOf(name, span, slot) {
    if (slot.unassigned !== null) {
      throw slot.unassigned.errorOf(name, span);
    } else if (slot.value === null) {
      throw FlanRuntimeError.withSpan(
        FlanRuntimeError.voidFor(MemberGuardExec.GUARD_USE), span);
    }

    return slot.value;
  }

  /**
   * Makes an object's parts and methods, and gives them to it: a part of
   * each class from the topmost one defined by a class statement down to
   * the object's, made in that order, in which the helper functions of each
   * take their numbers (its own by the function given, the others by their
   * classes, for `receiver`), and its methods, flattened from the parts by its
   * class's table.
   *
   * @param {FabricUserObject} obj The object.
   * @param {FabricUserClass} cls The object's class.
   * @param {BaseFabricValue} receiver What the parts' code is bound to as
   *   `this`: the object, or, for a metaclass's object, the class it is.
   * @param {() => (Level|StaticLevel)} makeOwn Makes the class's own part.
   * @returns {Map<FabricUserClass, Level|StaticLevel>}
   *   The parts, by class, from the topmost class's down.
   */
  static #setUpParts(obj, cls, receiver, makeOwn) {
    /** @type {Map<FabricUserClass, Level|StaticLevel>} */
    const levels = new Map();

    for (const c of cls.levels) {
      levels.set(c, (c === cls)
        ? makeOwn()
        : /** @type {Level|StaticLevel} */ (c.makeLevel(receiver)));
    }

    /** @type {Map<string, FabricFunction>} */
    const methods = new Map();

    for (const [name, definer] of cls.methodTable) {
      methods.set(name, /** @type {FabricFunction} */ (
        /** @type {*} */ (levels.get(definer)).methods.get(name)));
    }

    const own = /** @type {Level|StaticLevel} */ (levels.get(cls));

    obj.setUp(own.slots, methods, [...levels.values()]);
    return levels;
  }

  static {
    Object.freeze(this);
  }
}
