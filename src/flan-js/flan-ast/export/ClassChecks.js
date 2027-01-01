import { FabricObject } from '@this/data-model';
import { FlanArgError } from '@this/error';
import { IdentifierUtil, MessageText } from '@this/text-syntax';

import { AstWalk } from '#p/AstWalk';
import { Block } from '#x/Block';
import { Class } from '#x/Class';
import { ClassRefs } from '#x/ClassRefs';
import { Completion } from '#x/Completion';
import { Function as FunctionNode } from '#x/Function';
import { VarRef } from '#x/VarRef';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#p/NameScope').NamesInScope} NamesInScope */
/** @typedef {import('#x/FreeVariables').FlanNode} FlanNode */

/** @typedef {import('#x/Function').Function} FlanFunction */

/** @typedef {import('#x/ClassVar').ClassVar} ClassVar */

/**
 * @typedef {{ message: string, span: ?FlanSpan,
 *   path: ?ReadonlyArray<string|number>, isOfName?: boolean,
 *   ofClass?: Class }} ClassProblem
 * A rule of a class statement a tree breaks: the message, the span of where
 * (the nearest one), and the path from the tree's root to there; and, if
 * `isOfName`, that what breaks it is the name which the declaration there
 * declares, which has no span of its own; and `ofClass`, the class statement
 * whose rule it is, if it is one's. (Within the checks, `path` is `null` while
 * only finding, before a second walk says where; see `allOf`.)
 */
/**
 * @typedef {(problem: ClassProblem) => ?ClassProblem} NoteProblem
 * Function called with each rule found broken, which gives it back to end the
 * checks with it, or `null` to go on.
 */

/**
 * @typedef {{ assigned: Set<string>, maybe: Set<string>, ever: Set<string>,
 *   guarded: Set<string>, done: boolean }} AssignState
 * What a constructor (or the static constructor) has assigned at a point in
 * it: the instance (or static) variables assigned on every path to the
 * point; those assigned on some path to it; those assigned anywhere before it
 * in the text, whether or not on a path to it; those guarded variables whose
 * guard has already been evaluated; and whether no path reaches the point
 * (every one has ended, by a `throw` or a `return`, or never does).
 */

/**
 * @typedef {{ ivars: ReadonlyMap<string, *>,
 *   helpers: ReadonlyMap<string, string>,
 *   all: ReadonlyArray<string>, shadow: Set<string>, isStatic: boolean,
 *   targetOf: ?((target: *, shadow: NamesInScope) => *),
 *   hasSuper: boolean, completion: Completion,
 *   returnBlock: ?Block, exits: ?Array<AssignState> }} AssignContext What the
 * analysis of a constructor (or the static constructor) uses: the variables it
 * assigns (`ivars`, the instance or the static variables, by name); the helper
 * functions, which the constructor does not use (none for the static
 * constructor); the variables which must be assigned (`all`); the names
 * declared around the point (hiding the class's); whether it is the static
 * constructor; and, for that, the resolver of the targets of `StaticRef`s which
 * refer to the class (see `ClassRefs`), through which a static variable may be
 * read too; whether the constructor calls the superclass's construction
 * (`super(<args>)`), which the assignment state notes as if it were a variable
 * (see {@link ClassChecks.#SUPER_CALLED}); the analysis of which statements of
 * the tree can complete normally; the block which the constructor's `return`s
 * end, or `null` if it has none; and, within that block, the states at the
 * `return`s so far (`null` outside of it).
 */

/**
 * The checks of class statements (`Class` nodes) which no single node can
 * make of itself, per the manual's page on Flan classes: what the parser
 * checks of a class's text, and the AST reader of a class given as data,
 * through one place. In brief:
 *
 * * A method's name can't be that of an instance variable, another method, or
 *   one of the methods every object has; a helper function's can't be that of
 *   an instance variable.
 * * A method named for a getter (`get <name>`) declares no arguments; one
 *   named for an operator (`op <operator>`) is one of the operators a class
 *   may define for its objects, declaring the arguments that operator passes
 *   where it passes a fixed number; and none is a class's own method (`op
 *   new`, `op instanceof from`, `op as from`).
 * * Nothing in the constructor declares an instance variable's name, its
 *   arguments included (the parser renames an argument named like one,
 *   and assigns the variable from it); an assignment with `?` assigns only
 *   an optional variable (`const ?x`).
 * * Every instance variable is assigned exactly once by the constructor
 *   (which holds the instance variables' initializers, as assignments
 *   before the rest of its body), on every path through it, to its end or to a
 *   `return`: by an
 *   assignment which is a statement of its body, of a
 *   block there, or of a block of an `if` there (nowhere else: not in a
 *   loop, a `try`, or a function inside it). An instance variable is not
 *   read before it is assigned, and a helper function or a member class,
 *   whose code may read any of them, is not used before every one is. The
 *   constructor (and so the initializers, and the functions inside it) may use
 *   `this` and `super.<name>` anywhere: a use of the object before it is ready
 *   is an error at run time (see the manual's page on initialization,
 *   "Readiness").
 * * The constructor, and likewise the static block, gives no value: it has no
 *   `=>`, and a `return` in it has nothing after it.
 * * Nothing outside the constructor assigns a `const` instance variable, the
 *   own code of a member class included, though the constructor has it in it.
 * * A static method's name can't be that of a static variable, a static helper
 *   function, another static method, or one of the methods every class has; the
 *   static methods named for getters and operators follow the same rules as an
 *   object's, but for `op as from`, which a class may define (and which takes
 *   one argument).
 * * Every static variable is assigned exactly once by the class's static
 *   constructor (its static variables' initializers and its static member
 *   classes' making, in the order of the class's text, followed by its static
 *   block if it has one), on every path through it, as an
 *   instance variable is by the constructor: by an assignment which is a
 *   statement of its body, of a block there, or of a block of an `if`
 *   there. A static variable is not read, by its name or by a reference to
 *   the class, before it is assigned. (Its static methods and static helper
 *   functions, and `this`, may be used before, unlike an object's.)
 * * The class's static code (its static constructor, its static methods,
 *   and its static helper functions) names no instance variable or helper
 *   function, which are an object's; the rest of its code names no static
 *   variable or static helper function, which are the class's. Nothing but
 *   the static constructor assigns a static variable.
 * * Every class has a superclass (`Object`, for a class with no `extends`),
 *   and `super` is written only as the target of a call: `super(<args>)` (a
 *   call of `op new` on `super`), which only the constructor makes, exactly
 *   once on every path, as a statement where it may assign an instance
 *   variable (the parser writes it in where the text does not); or
 *   `super.<name>`, a call of the superclass's method, which uses the object
 *   (or, in static code, the class) as `this` does.
 * * A reference of the class's code to the class itself (see `ClassRefs`),
 *   a getter or method call on `class` or on the class's name where that
 *   refers to the class, reaches a method of the class object, a static
 *   variable, or a static helper function. `class` is written only in an
 *   object's code (not in the class's static code), and only as such a
 *   call's target. (A `class` in the code of a class inside the class's is
 *   that class's.)
 */
export class ClassChecks {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {ReadonlyMap<string, ?{ min: number, max: number }>} The
   * operators' methods a class may define for itself, with a static method,
   * beyond those it may define for its objects; as for
   * {@link #OBJECT_OPERATORS}.
   */
  static #CLASS_OPERATORS = new Map([
    ['op as from', { min: 1, max: 1 }]
  ]);

  /** @type {string} The prefix of a getter's name in the model protocol. */
  static #GETTER_PREFIX = 'get ';

  /**
   * @type {string} The message for an assignment of a `const` instance
   * variable outside the constructor, `%` standing for its name.
   */
  static #CONST_ELSEWHERE =
    'Cannot assign to instance variable `%` outside the constructor.';

  /**
   * @type {string} The message for an assignment of an instance variable in
   * the class's static code, `%` standing for its name.
   */
  static #IVAR_IN_STATIC =
    'Cannot use instance variable `%` in the class\'s static code.';

  /**
   * @type {string} The name of the breaker which a `return` calls.
   */
  static #RETURN_BREAKER = Block.breakerNameOf(FunctionNode.RETURN_KEYWORD);

  /**
   * @type {string} What the assignment state of a constructor notes, as a
   * name among the variables', once it has called `super(<args>)`: no
   * variable's name, as no identifier has a NUL in it.
   */
  static #SUPER_CALLED = '\u0000super';

  /** @type {string} The prefix of an operator's method's name. */
  static #OPERATOR_PREFIX = 'op ';

  /**
   * @type {NamesInScope} The operators' methods which are a class's
   * own (the class object's), which an object's methods may not be.
   */
  static #CLASS_SIDE_OPERATORS = new Set([
    'op new', 'op instanceof from', 'op as from'
  ]);

  /**
   * @type {ReadonlyMap<string, ?{ min: number, max: number }>} The
   * operators' methods a class may define for its objects, each with how
   * many positional arguments it declares where its operator passes a fixed
   * number (none of them a rest or keyword argument), or `null` where it
   * does not: the bracket and slice forms, which take the arguments the class
   * declares, and a call, which takes any.
   */
  static #OBJECT_OPERATORS = new Map([
    ['op ()',    null],
    ['op []',    null],
    ['op [..]',  null],
    ['op [..!]', null],
    ['op as',    { min: 1, max: 1 }],
    ['op !',     { min: 0, max: 0 }],
    ['op +',     { min: 0, max: 1 }],
    ['op -',     { min: 0, max: 1 }],
    ['op ~',     { min: 0, max: 0 }],
    ['op *',     { min: 1, max: 1 }],
    ['op /',     { min: 1, max: 1 }],
    ['op %',     { min: 1, max: 1 }],
    ['op **',    { min: 1, max: 1 }],
    ['op <<',    { min: 1, max: 1 }],
    ['op >>',    { min: 1, max: 1 }],
    ['op &',     { min: 1, max: 1 }],
    ['op ^',     { min: 1, max: 1 }],
    ['op |',     { min: 1, max: 1 }]
  ]);

  /**
   * Finds the rules of class statements which a tree breaks, class by class,
   * depth first in each node's field order. What a constructor assigns is
   * followed from its start, so of the rules about that, this gives only the
   * first which each constructor and static constructor breaks: whatever comes
   * after depends on what the constructor was meant to do there.
   *
   * @param {FlanNode} root The tree's root.
   * @param {ReadonlyArray<string>} [builtInClasses] The names of the classes
   *   in it which declare built-in ones (none, by default), as a declaration
   *   skeleton's do. Such a class may have the methods which every object has,
   *   or which are a class's own, since it may be the class which defines
   *   them.
   * @returns {Array<ClassProblem>} The rules broken, in order.
   */
  static allOf(root, builtInClasses = []) {
    if (typeof root?.kind !== 'string') {
      throw FlanArgError.mustBe('root', 'a node of a parsed program');
    }

    // Find, making no paths for an error's sake (and keeping no names in
    // scope, which nothing outside a class needs); then, only if something
    // is found, walk again with paths, to say where.
    if (ClassChecks.#find(root, null, builtInClasses, (p) => p) === null) {
      return [];
    }

    /** @type {Array<ClassProblem>} */
    const found = [];

    ClassChecks.#find(root, [], builtInClasses, (problem) => {
      found.push(problem);
      return null;
    });

    return found;
  }

  /**
   * Finds the first of what {@link #allOf} does.
   *
   * @param {FlanNode} root The tree's root.
   * @param {ReadonlyArray<string>} [builtInClasses] As in {@link #allOf}.
   * @returns {?ClassProblem} The first rule broken, or `null` if none.
   */
  static firstOf(root, builtInClasses = []) {
    return ClassChecks.allOf(root, builtInClasses)[0] ?? null;
  }

  /**
   * Tells whether a constructor's code calls the superclass's construction,
   * `super(<args>)`, anywhere (in some places, `ClassChecks` then reports it as
   * an error).
   *
   * @param {FlanFunction} ctor The constructor.
   * @returns {boolean} Whether it does.
   */
  static callsSuper(ctor) {
    return AstWalk.firstOf(ctor, null, new Set(), null,
      (n, at_unused, shadow_unused, span_unused, isNested) =>
        ((n.kind === 'superConstruct') && !isNested)
          ? true
          : null) !== null;
  }

  /**
   * Walks a tree for the class statements which break a rule.
   *
   * @param {FlanNode} root The tree's root.
   * @param {?Array<string|number>} path The root's path (`[]`) when saying
   *   where, or `null` when only finding.
   * @param {ReadonlyArray<string>} builtInClasses The names of the classes
   *   which declare built-in ones (see {@link ClassChecks.allOf}).
   * @param {NoteProblem} note Function called with each rule broken.
   * @returns {?ClassProblem} What `note` ended the walk with, or `null`.
   */
  static #find(root, path, builtInClasses, note) {
    // The `StaticRef`s the classes' checks find refer to them; any other is
    // outside its class's body (which no text can write).
    /** @type {Set<object>} */
    const claimed    = new Set();
    const completion = new Completion(root);

    return ClassChecks.#walk(root, path, null, null,
      (node, at) => (node.kind === 'class')
        ? ClassChecks.#checkClass(/** @type {Class} */ (node), at, claimed,
          completion,
          (node.name !== null) && builtInClasses.includes(node.name),
          (problem) => note({ ...problem, ofClass: node }))
        : null)
      ?? ClassChecks.#walk(root, path, null, null,
        (node, at, sh_unused, where) =>
          ((node.kind === 'staticRef') && !claimed.has(node))
            ? note({
              message: `Cannot use \`${ClassChecks.#staticRefTextOf(node)}\` `
                + 'outside its class\'s body.',
              span: node.span ?? where,
              path: at
            })
            : null);
  }

  /**
   * Checks one class statement.
   *
   * @param {Class} node The class statement.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while
   *   only finding.
   * @param {Set<object>} claimed The `StaticRef`s found to refer to a class,
   *   added to.
   * @param {Completion} completion The analysis of which of the tree's
   *   statements can complete normally.
   * @param {boolean} isBuiltIn Whether it declares a built-in class (see
   *   {@link ClassChecks.allOf}).
   * @param {NoteProblem} note Function called with each rule broken.
   * @returns {?ClassProblem} What `note` ended the check with, or `null`.
   */
  static #checkClass(node, path, claimed, completion, isBuiltIn, note) {
    const span    = node.span;
    // The instance variables, member classes' slots among them.
    const ivars   = new Map(node.instanceVars.map((v) => [v.name, v]));
    // The helper functions' and member classes' names, each with what it is.
    const helpers = new Map([
      ...node.instanceFuncs.map((f) => /** @type {[string, string]} */ ([
        /** @type {string} */ (f.name), ClassChecks.#memberWordOf(f)
      ])),
      ...node.instanceVars.filter((v) => v.memberClass)
        .map((v) => /** @type {[string, string]} */ (
          [v.name, 'member class']))
    ]);
    const problem = (/** @type {string} */ message,
        /** @type {?FlanSpan} */ where,
        /** @type {?ReadonlyArray<string|number>} */ at) =>
      note({ message, span: where ?? span, path: at });

    // The methods' and helper functions' names.
    const methodNames = new Set();

    for (const [i, m] of node.instanceMethods.entries()) {
      const name     = /** @type {string} */ (m.name);
      const nameText = () => IdentifierUtil.nameTextOf(name);
      let   message;

      if (methodNames.has(name)) {
        message = `Cannot define method \`${nameText()}\` twice.`;
      } else if (ivars.has(name)) {
        message = `Cannot name method \`${nameText()}\` like `
          + `${ClassChecks.#varWordOf(
            /** @type {ClassVar} */ (ivars.get(name)), true)}.`;
      } else if (!isBuiltIn && ClassRefs.objectMethodNames().has(name)) {
        message = `Cannot define method \`${nameText()}\`: every object has a `
          + 'method of that name.';
      } else {
        message =
          isBuiltIn ? null : ClassChecks.#methodKindProblemOf(m, false);
      }

      methodNames.add(name);

      const found = (message === null)
        ? null
        : problem(message, m.span, AstWalk.step(path, 'instanceMethods', i));

      if (found !== null) {
        return found;
      }
    }

    for (const [i, f] of node.instanceFuncs.entries()) {
      const name = /** @type {string} */ (f.name);

      if (ivars.has(name)) {
        const what  = ClassChecks.#varWordOf(
          /** @type {ClassVar} */ (ivars.get(name)), true);
        const found = problem(`Cannot name ${ClassChecks.#memberWordOf(f)} `
          + `\`${VarRef.referenceTextOf(name)}\` like ${what}.`, f.span,
        AstWalk.step(path, 'instanceFuncs', i));

        if (found !== null) {
          return found;
        }
      }
    }

    if (node.hasStatics) {
      const found = ClassChecks.#checkStatics(node, path, note);

      if (found !== null) {
        return found;
      }
    }

    const sidesFound =
      ClassChecks.#checkSides(node, path, ivars, helpers, claimed, note);

    if (sidesFound !== null) {
      return sidesFound;
    }

    // Nothing but the constructor assigns a `const` instance variable; the
    // methods and helper functions, and the member classes' own code, may also
    // assign a `let` one; the static code assigns none.
    const constIvars = new Map([...ivars].filter(([, v]) => !v.mutable));
    const elsewhere  = [];
    const ctor       = node.instanceConstructor;
    const ofMembers  = ClassChecks.#memberCodeSets(ctor, ivars);

    if (ofMembers.size !== 0) {
      elsewhere.push({ f: ctor, at: AstWalk.step(path, 'instanceConstructor'),
        vars: constIvars, template: ClassChecks.#CONST_ELSEWHERE,
        only: ofMembers });
    }

    for (const [field, list] of
      /** @type {Array<[string, ReadonlyArray<FlanFunction>]>} */ (
        [['instanceMethods', node.instanceMethods],
          ['instanceFuncs', node.instanceFuncs]])) {
      for (const [i, f] of list.entries()) {
        elsewhere.push({ f, at: AstWalk.step(path, field, i),
          vars: constIvars, template: ClassChecks.#CONST_ELSEWHERE });
      }
    }

    elsewhere.push({ f: node.staticConstructor,
      at: AstWalk.step(path, 'staticConstructor'), vars: ivars,
      template: ClassChecks.#IVAR_IN_STATIC });

    for (const [field, list] of
      /** @type {Array<[string, ReadonlyArray<FlanFunction>]>} */ (
        [['staticMethods', node.staticMethods],
          ['staticFuncs', node.staticFuncs]])) {
      for (const [i, f] of list.entries()) {
        elsewhere.push({ f, at: AstWalk.step(path, field, i), vars: ivars,
          template: ClassChecks.#IVAR_IN_STATIC });
      }
    }

    for (const { f, at, vars, template, only } of elsewhere) {
      const found =
        ClassChecks.#assignmentIn(f, at, vars, template, note, only);

      if (found !== null) {
        return found;
      }
    }

    const memberGuardFound =
      ClassChecks.#checkInstanceFnGuards(node, path, ivars, helpers, note)
      ?? ClassChecks.#checkStaticHelperFnGuards(node, path, note);

    if (memberGuardFound !== null) {
      return memberGuardFound;
    }

    const inConstructor =
      ClassChecks.#checkConstructor(node, path, ivars, helpers, completion);
    const found         = (inConstructor === null)
      ? null
      : note(inConstructor);

    if (found !== null) {
      return found;
    }

    const inStatic =
      ClassChecks.#checkStaticConstructor(node, path, completion);

    return (inStatic === null) ? null : note(inStatic);
  }

  /**
   * Checks a class's static methods' names (see the class's doc).
   *
   * @param {Class} node The class statement.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while
   *   only finding.
   * @param {NoteProblem} note Function called with each rule broken.
   * @returns {?ClassProblem} What `note` ended the check with, or `null`.
   */
  static #checkStatics(node, path, note) {
    const cvars        = new Map(node.staticVars.map((v) => [v.name, v]));
    const staticFuncs  = new Set(node.staticFuncs.map((f) =>
      /** @type {string} */ (f.name)));
    const methodNames  = new Set();

    for (const [i, m] of node.staticMethods.entries()) {
      const name     = /** @type {string} */ (m.name);
      const nameText = () => IdentifierUtil.nameTextOf(name);
      let   message;

      if (methodNames.has(name)) {
        message = `Cannot define static method \`${nameText()}\` twice.`;
      } else if (cvars.has(name)) {
        const what = cvars.get(name)?.memberClass
          ? 'a static member class'
          : 'a static variable';

        message = `Cannot name static method \`${nameText()}\` like ${what}.`;
      } else if (staticFuncs.has(name)) {
        // One name, one member, as a class-side reference names it.
        message = `Cannot name static method \`${nameText()}\` like a static `
          + 'helper function.';
      } else if (ClassRefs.classMethodNames().has(name)) {
        message = `Cannot define static method \`${nameText()}\`: every class `
          + 'has a method of that name.';
      } else {
        message = ClassChecks.#methodKindProblemOf(m, true);
      }

      methodNames.add(name);

      const found = (message === null)
        ? null
        : note({
          message,
          span: m.span ?? node.span,
          path: AstWalk.step(path, 'staticMethods', i)
        });

      if (found !== null) {
        return found;
      }
    }

    return null;
  }

  /**
   * Checks what each side of a class's code names of the other's (see the
   * class's doc): the class's static code (its static members) and the
   * rest of its code, an object's; and the class's references to itself
   * (`class.<name>`, and the class's name where it refers to the class; see
   * `ClassRefs`) in its own code, including that of a class inside it by
   * the class's name, but not the `class.<name>` a class inside it makes,
   * which are that class's.
   *
   * @param {Class} node The class statement.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while
   *   only finding.
   * @param {ReadonlyMap<string, ClassVar>} ivars The
   *   instance variables, by name.
   * @param {ReadonlyMap<string, string>} helpers The helper functions' and
   *   member classes' names, each with what it is (`helper function` or
   *   `member class`).
   * @param {Set<object>} claimed The `StaticRef`s found to refer to a class,
   *   added to.
   * @param {NoteProblem} note Function called with each rule broken.
   * @returns {?ClassProblem} What `note` ended the check with, or `null`.
   */
  static #checkSides(node, path, ivars, helpers, claimed, note) {
    const cvars       = new Set(node.staticVars.map((v) => v.name));
    const letCvars    = new Set(node.staticVars.filter((v) => v.mutable)
      .map((v) => v.name));
    const staticFuncs = new Set(node.staticFuncs.map((f) =>
      /** @type {string} */ (f.name)));
    const problem     = (/** @type {string} */ message,
        /** @type {?FlanSpan} */ where,
        /** @type {?ReadonlyArray<string|number>} */ at) =>
      note({ message, span: where ?? node.span, path: at });
    const resolve     = ClassRefs.resolverOf(node);
    const targetOf    = ClassRefs.targetResolverOf(node);
    const getters     = new Set([
      ...node.staticMethods.map((m) => /** @type {string} */ (m.name)),
      ...ClassRefs.classMethodNames()
    ].filter((m) => m.startsWith(ClassChecks.#GETTER_PREFIX)));

    // What each side's code may not name of the other's, each with what it
    // is, in words; and the message of a use of one, made when it is found.
    /** @type {Map<string, string>} */
    const ofObjects = new Map();
    /** @type {Map<string, string>} */
    const ofClass   = new Map();
    const crossUse  = (/** @type {Map<string, string>} */ names,
        /** @type {string} */ name) =>
      `Cannot use ${names.get(name)} \`${VarRef.referenceTextOf(name)}\` `
        + ((names === ofObjects)
          ? 'in the class\'s static code.'
          : 'outside the class\'s static code.');

    for (const name of ivars.keys()) {
      ofObjects.set(name, 'instance variable');
    }

    for (const [name, word] of helpers) {
      ofObjects.set(name, word);
    }

    for (const v of node.staticVars) {
      ofClass.set(v.name,
        v.memberClass ? 'static member class' : 'static variable');
    }

    for (const f of node.staticFuncs) {
      ofClass.set(/** @type {string} */ (f.name), 'static helper function');
    }

    const checkVarGuards = (/** @type {ReadonlyArray<ClassVar>} */ vars,
        /** @type {'instanceVars'|'staticVars'} */ field,
        /** @type {boolean} */ isStatic) => {
      const others = isStatic ? ofObjects : ofClass;
      const side   = isStatic ? 'static' : 'instance';

      for (const [i, v] of vars.entries()) {
        if (v.guard === null) {
          continue;
        }

        const guardName = v.guard.name;
        const guardAt   = AstWalk.step(path, field, i, 'guard');
        const where     = v.guard.span ?? v.span;

        let   message   = null;

        if (others.has(guardName)) {
          message = crossUse(others, guardName);
        } else if (guardName === v.name) {
          message = `Cannot use ${side} variable `
            + `\`${VarRef.referenceTextOf(v.name)}\` before it is assigned.`;
        } else if (targetOf(v.guard, new Set())?.viaKeyword) {
          message = 'Cannot use `class` except to begin a class or '
            + '`class.<name>`.';
        }

        const found =
          (message === null) ? null : problem(message, where, guardAt);

        if (found !== null) {
          return found;
        }
      }

      return null;
    };

    const instGuardFound = checkVarGuards(node.instanceVars, 'instanceVars',
      false);

    if (instGuardFound !== null) {
      return instGuardFound;
    }

    for (const { part, at, isStatic } of ClassRefs.partsOf(node, path)) {
      if (part === node.staticConstructor) {
        const staticGuardFound = checkVarGuards(node.staticVars, 'staticVars',
          true);

        if (staticGuardFound !== null) {
          return staticGuardFound;
        }
      }

      const others  = isStatic ? ofObjects : ofClass;
      // The static constructor assigns static variables, where its own
      // checks say (see `#checkStaticConstructor`).
      const assigns   = (part === node.staticConstructor);
      const ofMembers = ClassChecks.#memberCodeSets(assigns ? part : null,
        new Map(node.staticVars.map((v) => [v.name, v])));
      // The `class` and `super` references which are the targets of calls,
      // as each call is found (before its target is).
      const targets = new Set();
      const isCtor  = (part === node.instanceConstructor);
      const found   = ClassChecks.#walk(part, at, new Set(),
        part.span ?? node.span,
        (n, nAt, sh, where, isNested) => {
          const shadow = /** @type {NamesInScope} */ (sh);

          if (n.kind === 'staticRef') {
            // A read of the class's private state (as the parser writes a
            // `class.<name>` or `<C>.<name>` which reaches it), or another
            // class's (by `class` inside a class in this one's code).
            const ref = targetOf(n.target, shadow);

            if (ref === null) {
              return null;
            }

            claimed.add(n);
            targets.add(n.target);

            if (ref.viaKeyword && isStatic) {
              return problem('Cannot use'
                + ` \`${ClassChecks.#staticRefTextOf(n)}\` in the class's`
                + ' static code.', n.span ?? where, nAt);
            } else if (!cvars.has(n.name) && !staticFuncs.has(n.name)) {
              return problem('Cannot use'
                + ` \`${ClassChecks.#staticRefTextOf(n)}\`: class`
                + ` \`${MessageText.contentOf(
                  node.name ?? FabricObject.ANONYMOUS_NAME)}\` has no`
                + ' static variable, static member class, or static helper'
                + ` function \`${VarRef.referenceTextOf(n.name)}\`.`,
              n.span ?? where, nAt);
            } else if (getters.has(`${ClassChecks.#GETTER_PREFIX}${n.name}`)) {
              // As text, it would be the call of that getter.
              return problem('Cannot use'
                + ` \`${ClassChecks.#staticRefTextOf(n)}\` as the class's`
                + ' static state: the class has a getter of that name.',
              n.span ?? where, nAt);
            }

            return null;
          } else if ((n.kind === 'superConstruct') && !isNested) {
            return isCtor
              ? null
              : problem('Cannot call `super(...)` outside the constructor.',
                n.span ?? where, nAt);
          } else if ((n.kind === 'call') && (n.target.kind === 'super')) {
            targets.add(n.target);
            return null;
          } else if ((n.kind === 'super') && !isNested && !targets.has(n)) {
            return problem('Cannot use `super` except as `super(...)` or '
              + '`super.<name>`.', n.span ?? where, nAt);
          } else if (n.kind === 'call') {
            const ref = resolve(n, shadow);

            if (ref === null) {
              return null;
            }

            if (ref.viaKeyword) {
              targets.add(n.target);

              if (isStatic) {
                return problem('Cannot use'
                  + ` \`${ClassChecks.#refTextOf(n, ref)}\` in the class's`
                  + ' static code.', n.span ?? where, nAt);
              }
            }

            return null;
          } else if ((n.kind !== 'varRef') && (n.kind !== 'varSet')) {
            return null;
          } else if (shadow.has(n.name)) {
            return null;
          } else if ((n.kind === 'varSet') && cvars.has(n.name)
              && (!assigns || ofMembers.has(n))) {
            if (!letCvars.has(n.name)) {
              return problem('Cannot assign to static variable'
                + ` \`${VarRef.referenceTextOf(n.name)}\` outside a static block.`,
              n.span ?? where, nAt);
            } else if (!isStatic) {
              // A `static let` is assigned by the class's static code only.
              return problem(crossUse(ofClass, n.name), n.span ?? where, nAt);
            }

            return null;
          } else if ((n.kind === 'varRef') && others.has(n.name)) {
            return problem(crossUse(others, n.name), n.span ?? where, nAt);
          } else if (targetOf(n, shadow)?.viaKeyword && !targets.has(n)) {
            // `class` other than as the target of a call (which only an AST
            // read as data can have).
            return problem('Cannot use `class` except to begin a class or '
              + '`class.<name>`.', n.span ?? where, nAt);
          }

          return null;
        });

      if (found !== null) {
        return found;
      }
    }

    return null;
  }

  /**
   * Checks a class's constructor (or its lack of one): what it assigns, and
   * what it uses before.
   *
   * @param {Class} node The class statement.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while
   *   only finding.
   * @param {ReadonlyMap<string, ClassVar>} ivars The
   *   instance variables, by name.
   * @param {ReadonlyMap<string, string>} helpers The helper functions' and
   *   member classes' names, each with what it is (`helper function` or
   *   `member class`).
   * @param {Completion} completion The analysis of which of the tree's
   *   statements can complete normally.
   * @returns {?ClassProblem} The first rule it breaks, or `null` if none.
   */
  static #checkConstructor(node, path, ivars, helpers, completion) {
    const all     = [...ivars.keys()];
    const ctor    = node.instanceConstructor;
    const members = new Set(node.instanceVars.filter((v) => v.memberClass)
      .map((v) => v.name));
    const neverAssigned = (/** @type {string} */ name) => ({
      message: members.has(name)
        ? `Member class \`${VarRef.referenceTextOf(name)}\` is not made by the constructor.`
        : `Instance variable \`${VarRef.referenceTextOf(name)}\` has no initializer, and no `
          + 'constructor assigns it.',
      ...ClassChecks.#varPlaceOf(node, path, 'instanceVars', name)
    });

    const ctorPath = AstWalk.step(path, 'instanceConstructor');
    const { found: resultFound, returnBlock } =
      ClassChecks.#checkNoResult(ctor, ctorPath, node.span, false);

    if (resultFound !== null) {
      return resultFound;
    }

    const state      = ClassChecks.#newState();
    const locals     = new Set();
    /** @type {AssignContext} */
    const argContext = {
      ivars, helpers, all, shadow: new Set(), isStatic: false, targetOf: null,
      hasSuper: true, completion, returnBlock, exits: null
    };

    for (const [i, a] of ctor.args.entries()) {
      const { name, guard } = a;

      if (guard !== null) {
        const guardFound = ClassChecks.#uses(guard,
          AstWalk.step(ctorPath, 'args', i, 'guard'), state, argContext,
          a.span ?? ctor.span ?? node.span, true);

        if (guardFound !== null) {
          return guardFound;
        }
      }

      if (name === null) {
        // A placeholder, which binds nothing.
        continue;
      } else if (ivars.has(name)) {
        // The parser renames a constructor argument named like an instance
        // variable, and assigns the variable from it (see the manual's
        // desugaring).
        return {
          message: `Cannot declare \`${VarRef.referenceTextOf(name)}\` in the constructor: it is `
            + `${ClassChecks.#varWordOf(
              /** @type {ClassVar} */ (ivars.get(name)), true)}'s name.`,
          span: a.span ?? ctor.span ?? node.span,
          path: AstWalk.step(ctorPath, 'args', i),
          isOfName: true
        };
      }

      locals.add(name);
    }

    // The constructor calls `super(<args>)` exactly once on every path.
    /** @type {AssignContext} */
    const context = {
      ivars, helpers, all, shadow: locals, isStatic: false, targetOf: null,
      hasSuper: true, completion, returnBlock, exits: null
    };
    const found   = ClassChecks.#analyzeConstructor(node, path,
      node.instanceVars, 'instanceVars', ctor, ctorPath, state, context);

    if ((found !== null) || state.done) {
      return found;
    }

    for (const name of all) {
      if (!state.ever.has(name)) {
        return neverAssigned(name);
      } else if (!state.assigned.has(name)) {
        return {
          message: members.has(name)
            ? `Member class \`${VarRef.referenceTextOf(name)}\` is not made on every path through `
              + 'the constructor.'
            : `Instance variable \`${VarRef.referenceTextOf(name)}\` is not assigned on every `
              + 'path through the constructor.',
          span: ctor.span ?? node.span,
          path: ctorPath
        };
      }
    }

    if (!state.assigned.has(ClassChecks.#SUPER_CALLED)) {
      return {
        message: state.ever.has(ClassChecks.#SUPER_CALLED)
          ? 'The constructor does not call `super(...)` on every path.'
          : 'The constructor does not call `super(...)`.',
        span: ctor.span ?? node.span,
        path: ctorPath
      };
    }

    return null;
  }

  /**
   * Checks a class's static constructor: that it
   * assigns each static variable exactly once on every path, and reads none
   * before (see the class's doc).
   *
   * @param {Class} node The class statement.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while
   *   only finding.
   * @param {Completion} completion The analysis of which of the tree's
   *   statements can complete normally.
   * @returns {?ClassProblem} The first rule it breaks, or `null` if none.
   */
  static #checkStaticConstructor(node, path, completion) {
    const all     = node.staticVars.map((v) => v.name);
    const ctor    = node.staticConstructor;
    const members = new Set(node.staticVars.filter((v) => v.memberClass)
      .map((v) => v.name));
    const neverAssigned = (/** @type {string} */ name) => ({
      message: members.has(name)
        ? `Static member class \`${VarRef.referenceTextOf(name)}\` is not made by the static `
          + 'constructor.'
        : `Static variable \`${VarRef.referenceTextOf(name)}\` has no initializer, and no static `
          + 'block assigns it.',
      ...ClassChecks.#varPlaceOf(node, path, 'staticVars', name)
    });

    const ctorPath = AstWalk.step(path, 'staticConstructor');
    const { found: resultFound, returnBlock } =
      ClassChecks.#checkNoResult(ctor, ctorPath, node.span, true);

    if (resultFound !== null) {
      return resultFound;
    }

    const state   = ClassChecks.#newState();
    /** @type {AssignContext} */
    const context = {
      ivars: new Map(node.staticVars.map((v) => [v.name, v])),
      // The static helper functions and static member classes, which read
      // the static variables, and so may be used only once all are
      // assigned.
      helpers: new Map([
        ...node.staticFuncs.map((f) => /** @type {[string, string]} */ ([
          /** @type {string} */ (f.name), 'static helper function'])),
        ...node.staticVars.filter((v) => v.memberClass).map((v) =>
          /** @type {[string, string]} */ ([v.name, 'static member class']))
      ]),
      all, shadow: new Set(), isStatic: true,
      targetOf: ClassRefs.targetResolverOf(node), hasSuper: false,
      completion, returnBlock, exits: null
    };
    const found   = ClassChecks.#analyzeConstructor(node, path,
      node.staticVars, 'staticVars', ctor, ctorPath, state, context);

    if ((found !== null) || state.done) {
      return found;
    }

    for (const name of all) {
      if (!state.ever.has(name)) {
        return neverAssigned(name);
      } else if (!state.assigned.has(name)) {
        return {
          message: members.has(name)
            ? `Static member class \`${VarRef.referenceTextOf(name)}\` is not made on every path `
              + 'through the static constructor.'
            : `Static variable \`${VarRef.referenceTextOf(name)}\` is not assigned on every path `
              + 'through the static block.',
          span: ctor.span ?? node.span,
          path: ctorPath
        };
      }
    }

    return null;
  }

  /**
   * Analyzes an instance or static constructor's body together with its
   * members' `::` guards in text order: each member's guard is checked where
   * its declaration stands in the initializer phase (before its initializer,
   * if it has one, and before the constructor body or static block), never
   * shadowed by constructor arguments or locals.
   *
   * @param {Class} node The class statement.
   * @param {?ReadonlyArray<string|number>} path The class's path, or `null`.
   * @param {ReadonlyArray<ClassVar>} vars The side's variables, in text order.
   * @param {'instanceVars'|'staticVars'} field The class's field name.
   * @param {FlanFunction} ctor The constructor or static constructor.
   * @param {?ReadonlyArray<string|number>} ctorPath Its path, or `null`.
   * @param {AssignState} state What is assigned, updated in place.
   * @param {AssignContext} context The side's analysis context.
   * @returns {?ClassProblem} The first rule broken, or `null` if none.
   */
  static #analyzeConstructor(node, path, vars, field, ctor, ctorPath, state,
      context) {
    const expr     = /** @type {*} */ (ctor.expr);
    const exprPath = AstWalk.step(ctorPath, 'expr');
    const here     = ctor.span ?? node.span;

    const { isStatic, ivars } = context;
    const hasVarGuards        = vars.some((v) => (v.guard !== null));
    const hasStaticFnGuards   = isStatic
      && ClassChecks.#hasStaticMemberFnGuards(node, context);

    if (!hasVarGuards && !hasStaticFnGuards) {
      return ClassChecks.#analyze(expr, exprPath, state, context, here);
    }

    const guardContext        = { ...context, shadow: new Set() };
    const ctorArgNames        = isStatic
      ? null
      : new Set(ctor.args.flatMap((a) => (a.name === null) ? [] : [a.name]));
    const hasInitPhase        = ClassRefs.hasInitPhase(expr, ivars, isStatic);

    if (!hasInitPhase) {
      for (const [i, v] of vars.entries()) {
        if (v.guard !== null) {
          const found = ClassChecks.#uses(v.guard,
            AstWalk.step(path, field, i, 'guard'), state, guardContext,
            v.guard.span ?? v.span ?? here, true);

          if (found !== null) {
            return found;
          }

          state.guarded.add(v.name);
        }
      }

      if (hasStaticFnGuards) {
        const found = ClassChecks.#checkStaticMemberFnGuards(node, path, state,
          guardContext, here);

        if (found !== null) {
          return found;
        }
      }

      return ClassChecks.#analyze(expr, exprPath, state, context, here);
    }

    const stmts = expr.statements;
    let   idx   = 0;

    if (ctorArgNames !== null) {
      while ((idx < stmts.length) && (stmts[idx].expr.kind === 'varRef')
          && ctorArgNames.has(stmts[idx].expr.name)) {
        const found = ClassChecks.#statement(stmts[idx],
          AstWalk.step(exprPath, 'statements', idx), state, context, here);

        if (found !== null) {
          return found;
        }

        idx++;
      }
    }

    for (const [i, v] of vars.entries()) {
      if (v.guard !== null) {
        const found = ClassChecks.#uses(v.guard,
          AstWalk.step(path, field, i, 'guard'), state, guardContext,
          v.guard.span ?? v.span ?? here, true);

        if (found !== null) {
          return found;
        }

        state.guarded.add(v.name);
      }

      if ((idx < stmts.length) && (stmts[idx].name === v.name)) {
        const found = ClassChecks.#statement(stmts[idx],
          AstWalk.step(exprPath, 'statements', idx), state, context, here);

        if (found !== null) {
          return found;
        }

        idx++;
      }
    }

    while (idx < stmts.length) {
      const found = ClassChecks.#statement(stmts[idx],
        AstWalk.step(exprPath, 'statements', idx), state, context, here);

      if (found !== null) {
        return found;
      }

      idx++;
    }

    if (hasStaticFnGuards) {
      const found = ClassChecks.#checkStaticMemberFnGuards(node, path, state,
        guardContext, here);

      if (found !== null) {
        return found;
      }
    }

    return (expr.result === null)
      ? null
      : ClassChecks.#analyze(expr.result, AstWalk.step(exprPath, 'result'),
        state, context, here);
  }

  /**
   * Visits each named guard (`VarRef`) on a function's arguments (in
   * declaration order) and result guard, returning the first non-null result.
   *
   * @param {FlanFunction} fn The function.
   * @param {?ReadonlyArray<string|number>} fnPath Its path, or `null`.
   * @param {(ref: *, refPath: ?ReadonlyArray<string|number>,
   *   fallbackSpan: ?FlanSpan) => ?ClassProblem} visit Visitor callback.
   * @param {?FlanSpan} here Nearest enclosing span.
   * @returns {?ClassProblem} First problem found, or `null`.
   */
  static #visitFunctionGuards(fn, fnPath, visit, here) {
    const fnSpan = fn.span ?? here;

    for (const [i, a] of fn.args.entries()) {
      if (a.guard !== null) {
        const found = visit(a.guard, AstWalk.step(fnPath, 'args', i, 'guard'),
          a.span ?? fnSpan);

        if (found !== null) {
          return found;
        }
      }
    }

    const { resultGuard, resultGuardRef } = fn;

    if (resultGuardRef === null) {
      return null;
    }

    const guardPath = AstWalk.step(fnPath, 'resultGuard');

    return (resultGuardRef === resultGuard)
      ? visit(resultGuardRef, guardPath, fnSpan)
      : visit(resultGuardRef, AstWalk.step(guardPath, 'guard'),
        resultGuard?.span ?? fnSpan);
  }

  /**
   * Checks that the argument and result guards of the instance methods and the
   * helper functions use no instance member's name (an instance variable's, a
   * member class's, or a helper function's), since those guards are evaluated
   * when the class (or its run) settles, and not for each object.
   *
   * @param {Class} node The class statement.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null`.
   * @param {ReadonlyMap<string, ClassVar>} ivars Instance variables (including
   *   member classes).
   * @param {ReadonlyMap<string, string>} helpers Helper functions and member
   *   classes.
   * @param {NoteProblem} note Function called with each rule broken.
   * @returns {?ClassProblem} What `note` ended the check with, or `null`.
   */
  static #checkInstanceFnGuards(node, path, ivars, helpers, note) {
    /** @type {Array<[string, ReadonlyArray<FlanFunction>, string]>} */
    const groups = [
      ['instanceMethods', node.instanceMethods, 'a method\'s'],
      ['instanceFuncs', node.instanceFuncs, 'a helper function\'s']
    ];

    for (const [field, list, owner] of groups) {
      for (const [i, fn] of list.entries()) {
        const fnPath = AstWalk.step(path, field, i);
        const found  = ClassChecks.#visitFunctionGuards(fn, fnPath,
          (ref, refPath, fallbackSpan) => {
            const name = ref.name;

            if (ivars.has(name)) {
              const what = ivars.get(name)?.memberClass
                ? 'member class'
                : 'instance variable';

              return note({
                message: `Cannot use ${what} \`${VarRef.referenceTextOf(name)}\` in ${owner} guard.`,
                span:    ref.span ?? fallbackSpan,
                path:    refPath
              });
            } else if (helpers.has(name)) {
              return note({
                message: `Cannot use helper function \`${VarRef.referenceTextOf(name)}\` in `
                  + `${owner} guard.`,
                span: ref.span ?? fallbackSpan,
                path: refPath
              });
            }

            return null;
          }, node.span);

        if (found !== null) {
          return found;
        }
      }
    }

    return null;
  }

  /**
   * Checks that the argument and result guards of the static methods and the
   * static helper functions use no static helper function's name (of the static
   * members, they may name only static `const` variables and static member
   * classes).
   *
   * @param {Class} node The class statement.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null`.
   * @param {NoteProblem} note Function called with each rule broken.
   * @returns {?ClassProblem} What `note` ended the check with, or `null`.
   */
  static #checkStaticHelperFnGuards(node, path, note) {
    if (node.staticFuncs.length === 0) {
      return null;
    }

    const staticFuncs = new Set(node.staticFuncs.map((f) =>
      /** @type {string} */ (f.name)));
    /** @type {Array<[string, ReadonlyArray<FlanFunction>, string]>} */
    const groups = [
      ['staticMethods', node.staticMethods, 'a static method\'s'],
      ['staticFuncs', node.staticFuncs, 'a static helper function\'s']
    ];

    for (const [field, list, owner] of groups) {
      for (const [i, fn] of list.entries()) {
        const fnPath = AstWalk.step(path, field, i);
        const found  = ClassChecks.#visitFunctionGuards(fn, fnPath,
          (ref, refPath, fallbackSpan) => (staticFuncs.has(ref.name)
            ? note({
              message: `Cannot use static helper function \`${VarRef.referenceTextOf(ref.name)}\` in `
                + `${owner} guard.`,
              span: ref.span ?? fallbackSpan,
              path: refPath
            })
            : null), node.span);

        if (found !== null) {
          return found;
        }
      }
    }

    return null;
  }

  /**
   * Tells whether any static method or static helper function has a guard
   * naming a static variable or static member class of this class.
   *
   * @param {Class} node The class statement.
   * @param {AssignContext} context The static analysis context.
   * @returns {boolean} Whether any such guard exists.
   */
  static #hasStaticMemberFnGuards(node, context) {
    const { ivars } = context;

    for (const list of [node.staticMethods, node.staticFuncs]) {
      for (const fn of list) {
        for (const a of fn.args) {
          if ((a.guard !== null) && ivars.has(a.guard.name)) {
            return true;
          }
        }

        if ((fn.resultGuardRef !== null) && ivars.has(fn.resultGuardRef.name)) {
          return true;
        }
      }
    }

    return false;
  }

  /**
   * Checks static-member-scoped guards on static methods and static helper
   * functions against the static assignment state at the end of the static
   * declaration phase (just before the static block).
   *
   * @param {Class} node The class statement.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null`.
   * @param {AssignState} state Assigned static variables so far.
   * @param {AssignContext} context The static guard-check context.
   * @param {?FlanSpan} here Nearest enclosing span.
   * @returns {?ClassProblem} First problem found, or `null`.
   */
  static #checkStaticMemberFnGuards(node, path, state, context, here) {
    const { ivars } = context;
    /** @type {Array<[string, ReadonlyArray<FlanFunction>]>} */
    const groups    = [
      ['staticMethods', node.staticMethods],
      ['staticFuncs', node.staticFuncs]
    ];

    for (const [field, list] of groups) {
      for (const [i, fn] of list.entries()) {
        const fnPath = AstWalk.step(path, field, i);
        const found  = ClassChecks.#visitFunctionGuards(fn, fnPath,
          (ref, refPath, fallbackSpan) => {
            const name = ref.name;

            if (ivars.has(name) && !state.assigned.has(name)) {
              const isMember = ivars.get(name)?.memberClass ?? false;

              return {
                message: isMember
                  ? `Cannot use static member class \`${VarRef.referenceTextOf(name)}\` before it `
                    + 'is made.'
                  : `Cannot use static variable \`${VarRef.referenceTextOf(name)}\` before it is `
                    + 'assigned.',
                span: ref.span ?? fallbackSpan,
                path: refPath
              };
            }

            return null;
          }, here);

        if (found !== null) {
          return found;
        }
      }
    }

    return null;
  }

  /**
   * Analyzes part of a constructor's body, in order, for what it assigns and
   * uses: a block, statement by statement (an `if` among them branch by
   * branch, and a block which is its result as more of it); and anything
   * else as one statement.
   *
   * @param {FlanNode} node The part.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while
   *   only finding.
   * @param {AssignState} state What is assigned before it, updated to after.
   * @param {*} context The class's names, and the names hiding them.
   * @param {?FlanSpan} span The nearest span around.
   * @returns {?ClassProblem} The first rule broken, or `null` if none.
   */
  static #analyze(node, path, state, context, span) {
    const here = node.span ?? span;

    if (state.done) {
      // No path reaches here: nothing here is used.
      return null;
    }

    switch (node.kind) {
      case 'block': {
        const isReturnBlock = (node === context.returnBlock);

        if ((node.breakerName !== null) && !isReturnBlock) {
          // A named block (or the like), which a `break` may leave early:
          // assigning in it is assigning out of order.
          return ClassChecks.#leaf(node, path, state, context, here);
        } else if (isReturnBlock && (context.exits === null)) {
          return ClassChecks.#returnBlock(node, path, state, context, here);
        }

        const decls    = [...node.vars, ...node.funcs];
        const declared =
          decls.map((d) => /** @type {string} */ (d.name));

        for (const [i, name] of declared.entries()) {
          if (context.ivars.has(name)) {
            return {
              message: context.isStatic
                ? `Cannot declare \`${VarRef.referenceTextOf(name)}\` in a static block: it is a `
                  + 'static variable\'s name.'
                : `Cannot declare \`${VarRef.referenceTextOf(name)}\` in the constructor: it is `
                  + `${ClassChecks.#varWordOf(context.ivars.get(name), true)}'s `
                  + 'name.',
              span: decls[i].span ?? here,
              path: AstWalk.step(path,
                (i < node.vars.length) ? 'vars' : 'funcs',
                (i < node.vars.length) ? i : (i - node.vars.length)),
              isOfName: true
            };
          }
        }

        // A variable is in scope only after its own declaration.
        const inner = { ...context, shadow: new Set(context.shadow) };

        for (const [i, v] of node.vars.entries()) {
          const found = ((v.guard === null)
            ? null
            : ClassChecks.#uses(v.guard,
              AstWalk.step(path, 'vars', i, 'guard'), state, inner, here,
              true))
            ?? ClassChecks.#uses(v.expr,
              AstWalk.step(path, 'vars', i, 'expr'), state, inner, here, true);

          if (found !== null) {
            return found;
          }

          inner.shadow.add(v.name);
        }

        for (const f of node.funcs) {
          inner.shadow.add(f.name);
        }

        for (const [i, f] of node.funcs.entries()) {
          const found = ClassChecks.#uses(f, AstWalk.step(path, 'funcs', i),
            state, inner, here, true);

          if (found !== null) {
            return found;
          }
        }

        for (const [i, s] of node.statements.entries()) {
          const found = ClassChecks.#statement(s,
            AstWalk.step(path, 'statements', i), state, inner, here);

          if (found !== null) {
            return found;
          }
        }

        if (node.result === null) {
          return null;
        } else if (node.result.kind === 'block') {
          // A block as the result, as a declaration after a statement
          // begins (the rest of the body, in a scope of its own), is more of
          // the body, in order.
          return ClassChecks.#analyze(node.result,
            AstWalk.step(path, 'result'), state, inner, here);
        }

        return ClassChecks.#leaf(node.result, AstWalk.step(path, 'result'),
          state, inner, here);
      }

      default: {
        return ClassChecks.#statement(node, path, state, context, here);
      }
    }
  }

  /**
   * Analyzes one statement of a constructor's body.
   *
   * @param {FlanNode} node The statement.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while
   *   only finding.
   * @param {AssignState} state What is assigned before it, updated to after.
   * @param {*} context The class's names, and the names hiding them.
   * @param {?FlanSpan} span The nearest span around.
   * @returns {?ClassProblem} The first rule broken, or `null` if none.
   */
  static #statement(node, path, state, context, span) {
    const here = node.span ?? span;

    if (state.done) {
      return null;
    }

    if (context.hasSuper && (node.kind === 'superConstruct')) {
      return ClassChecks.#superConstruct(node, path, state, context, here);
    }

    switch (node.kind) {
      case 'varSet': {
        const name = node.name;

        if (!context.ivars.has(name) || context.shadow.has(name)) {
          return ClassChecks.#leaf(node, path, state, context, here);
        } else if (context.ivars.get(name).memberClass) {
          return ClassChecks.#memberClassMade(node, path, state, context,
            here);
        }

        const found = ClassChecks.#uses(node.expr, AstWalk.step(path, 'expr'),
          state, context, here, true);

        if (found !== null) {
          return found;
        } else if (node.opt && !(context.ivars.get(name).opt ?? false)) {
          return {
            message: `Cannot assign with \`?\` to \`${VarRef.referenceTextOf(name)}\`: it is declared `
              + 'without `?`, so it may not hold `void`.',
            span: here,
            path
          };
        } else if (state.maybe.has(name) && !context.ivars.get(name).mutable) {
          return {
            message: `Cannot assign ${context.isStatic ? 'static' : 'instance'} `
              + `variable \`${VarRef.referenceTextOf(name)}\` twice.`,
            span: here,
            path
          };
        }

        ClassChecks.#noteAssigned(state, name);
        return null;
      }

      case 'if': {
        const found = ClassChecks.#uses(node.test, AstWalk.step(path, 'test'),
          state, context, here, true);

        if (found !== null) {
          return found;
        }

        const thenState = ClassChecks.#copy(state);
        const elseState = ClassChecks.#copy(state);

        const branchFound =
          ClassChecks.#analyze(node.then, AstWalk.step(path, 'then'), thenState,
            context, here)
          ?? ((node.else === null)
            ? null
            : ClassChecks.#analyze(node.else, AstWalk.step(path, 'else'),
              elseState, context, here));

        if (branchFound !== null) {
          return branchFound;
        }

        if (thenState.done && elseState.done) {
          state.done = true;
        } else {
          // What comes after is reached only by an arm which can be got past.
          ClassChecks.#merge(state,
            [thenState, elseState].filter((s) => !s.done));
        }

        return null;
      }

      case 'block': {
        return ClassChecks.#analyze(node, path, state, context, here);
      }

      default: {
        return ClassChecks.#leaf(node, path, state, context, here);
      }
    }
  }

  /**
   * Analyzes the block which a constructor's `return`s end. What is so after it
   * is what is so on every path to its end: each of the `return`s, and the end
   * of the body.
   *
   * @param {FlanNode} node The block.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while
   *   only finding.
   * @param {AssignState} state What is assigned before it, updated to after.
   * @param {*} context The class's names, and the names hiding them.
   * @param {?FlanSpan} here Its span, or the nearest around.
   * @returns {?ClassProblem} The first rule broken, or `null` if none.
   */
  static #returnBlock(node, path, state, context, here) {
    /** @type {Array<AssignState>} */
    const exits  = [];
    // The block binds the name anew, whatever has it around.
    const shadow = new Set(context.shadow);

    shadow.delete(ClassChecks.#RETURN_BREAKER);

    const found = ClassChecks.#analyze(node, path, state,
      { ...context, shadow, exits }, here);

    if ((found === null) && (exits.length !== 0)) {
      ClassChecks.#merge(state, state.done ? exits : [state, ...exits]);
      state.done = false;
    }

    return found;
  }

  /**
   * Analyzes a part of a constructor's body which assigns nothing: checks what
   * it uses (see {@link #uses}), and notes whether it can be got past.
   *
   * @param {FlanNode} node The part.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while
   *   only finding.
   * @param {AssignState} state What is assigned before it, updated to after.
   * @param {*} context The class's names, and the names hiding them.
   * @param {?FlanSpan} span The nearest span around.
   * @returns {?ClassProblem} The first rule broken, or `null` if none.
   */
  static #leaf(node, path, state, context, span) {
    const found = ClassChecks.#uses(node, path, state, context, span, true);

    if ((found === null) && !context.completion.canComplete(node)) {
      state.done = true;
    }

    return found;
  }

  /**
   * Checks that a constructor or static constructor gives no value: that it is
   * a block with no result, but for a result which is a block that has none in
   * turn, holding more of the body. One of those may be the block which the
   * body's `return`s end.
   *
   * @param {FlanFunction} ctor The constructor or static constructor.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while only
   *   finding.
   * @param {?FlanSpan} span The nearest span around it.
   * @param {boolean} isStatic Whether it is the static constructor.
   * @returns {{ found: ?ClassProblem, returnBlock: ?Block }} The rule broken,
   *   or `null` if none; and the block which its `return`s end, or `null` if it
   *   has none.
   */
  static #checkNoResult(ctor, path, span, isStatic) {
    let at          = /** @type {*} */ (ctor.expr);
    let atPath      = AstWalk.step(path, 'expr');
    let here        = at.span ?? ctor.span ?? span;
    let returnBlock = null;

    for (;;) {
      if ((at.kind === 'block') && (returnBlock === null)
          && (at.breakerName === ClassChecks.#RETURN_BREAKER)) {
        returnBlock = at;
      } else if ((at.kind !== 'block') || (at.breakerName !== null)) {
        const found = {
          message: `Cannot use a \`=>\` statement in a ${isStatic
            ? 'static block'
            : 'constructor'}: it gives no value.`,
          span: here,
          path: atPath
        };

        return { found, returnBlock };
      }

      if (at.result === null) {
        return { found: null, returnBlock };
      }

      at     = at.result;
      atPath = AstWalk.step(atPath, 'result');
      here   = at.span ?? here;
    }
  }

  /**
   * Makes the state at the start of a constructor.
   *
   * @returns {AssignState} The state.
   */
  static #newState() {
    return {
      assigned: new Set(), maybe: new Set(), ever: new Set(),
      guarded: new Set(), done: false
    };
  }

  /**
   * Notes that a variable is assigned, or `super(...)` called.
   *
   * @param {AssignState} state The state, updated.
   * @param {string} name The variable's name, or {@link #SUPER_CALLED}.
   */
  static #noteAssigned(state, name) {
    state.assigned.add(name);
    state.maybe.add(name);
    state.ever.add(name);
  }

  /**
   * Sets which variables a state has as assigned, from the states at the ends
   * of the paths which come together there.
   *
   * @param {AssignState} state The state, updated.
   * @param {ReadonlyArray<AssignState>} ends The states, at least one.
   */
  static #merge(state, ends) {
    const [first, ...rest] = ends;

    state.assigned = new Set([...first.assigned]
      .filter((name) => rest.every((s) => s.assigned.has(name))));
    state.maybe    = new Set(ends.flatMap((s) => [...s.maybe]));
  }

  /**
   * Analyzes the making of a member class (not a static one), an assignment
   * of its slot in the constructor whose value is the class: made once on a
   * path, by a statement of the body (as an instance variable is assigned);
   * and what runs as it is made, its superclass expression and its static
   * constructor, as constructor code. Its superclass expression may be
   * the name of a member class made before it at any time (making a
   * subclass runs none of its superclass's code). Its own static members
   * are named in its static constructor as the outer class's members are in
   * the constructor's code: its static variables, once assigned, may be
   * read; its static helpers, and the member class itself, whose code reads
   * the object's instance variables, may be used once every other instance
   * variable is assigned.
   *
   * @param {*} node The assignment, a `VarSet`.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while
   *   only finding.
   * @param {AssignState} state What is assigned before it, updated to after.
   * @param {*} context The class's names, and the names hiding them.
   * @param {?FlanSpan} here Its span, or the nearest around.
   * @returns {?ClassProblem} The first rule broken, or `null` if none.
   */
  static #memberClassMade(node, path, state, context, here) {
    const name = node.name;
    const cls  = node.expr;
    const word = context.isStatic ? 'static member class' : 'member class';

    if ((cls.kind !== 'class') || node.opt) {
      return {
        message: `Cannot assign ${word} \`${VarRef.referenceTextOf(name)}\` anything but a class.`,
        span: here,
        path
      };
    } else if (state.maybe.has(name)) {
      return {
        message: `Cannot make ${word} \`${VarRef.referenceTextOf(name)}\` twice.`,
        span: here,
        path
      };
    }

    ClassChecks.#noteExits(cls, state, context);

    const clsPath = AstWalk.step(path, 'expr');
    const sup     = cls.superclass;
    const supAt   = AstWalk.step(clsPath, 'superclass');

    if ((sup.kind === 'varRef') && !context.shadow.has(sup.name)
        && (context.ivars.get(sup.name)?.memberClass ?? false)) {
      // A superclass which is an earlier member class, named alone: a class
      // made already, none of whose code runs as this one is made.
      if (!state.assigned.has(sup.name)) {
        return {
          message: `Cannot use ${word} \`${VarRef.referenceTextOf(sup.name)}\` before it is made.`,
          span: sup.span ?? here,
          path: supAt
        };
      }
    } else {
      const found = ClassChecks.#uses(sup, supAt, state,
        { ...context, making: name }, here, true);

      if (found !== null) {
        return found;
      }
    }

    const own     = new Map([
      ...cls.staticFuncs.map((/** @type {*} */ f) =>
        /** @type {[string, string]} */ ([f.name, 'static helper function'])),
      ...cls.staticVars.filter((/** @type {*} */ v) => v.memberClass)
        .map((/** @type {*} */ v) =>
          /** @type {[string, string]} */ ([v.name, 'static member class']))
    ]);
    // What `this` and `class` refer to in the member class's code is its own.
    const shadow = [...context.shadow, Class.THIS_NAME, Class.CLASS_NAME];
    // The member class's own constructor, method, and helper guards run as
    // the member class is made (after its own name is bound, before its
    // static initialization).
    const clsGuardCtx = {
      ...context,
      making: name,
      shadow: new Set([...shadow, cls.name])
    };
    const clsStaticGuardCtx = {
      ...context,
      making:  name,
      helpers: new Map([...context.helpers, ...own]),
      shadow:  new Set([...shadow, cls.name,
        ...cls.staticVars.map((/** @type {*} */ v) => v.name),
        ...cls.staticFuncs.map((/** @type {*} */ f) => f.name)])
    };
    const memberFnChecks = [
      {
        fn:     cls.instanceConstructor,
        fnPath: AstWalk.step(clsPath, 'instanceConstructor'),
        ctx:    clsGuardCtx
      },
      ...cls.instanceMethods.map((/** @type {*} */ fn,
          /** @type {number} */ i) => ({
        fn,
        fnPath: AstWalk.step(clsPath, 'instanceMethods', i),
        ctx:    clsGuardCtx
      })),
      ...cls.instanceFuncs.map((/** @type {*} */ fn,
          /** @type {number} */ i) => ({
        fn,
        fnPath: AstWalk.step(clsPath, 'instanceFuncs', i),
        ctx:    clsGuardCtx
      })),
      ...cls.staticMethods.map((/** @type {*} */ fn,
          /** @type {number} */ i) => ({
        fn,
        fnPath: AstWalk.step(clsPath, 'staticMethods', i),
        ctx:    clsStaticGuardCtx
      })),
      ...cls.staticFuncs.map((/** @type {*} */ fn,
          /** @type {number} */ i) => ({
        fn,
        fnPath: AstWalk.step(clsPath, 'staticFuncs', i),
        ctx:    clsStaticGuardCtx
      }))
    ];

    for (const { fn, fnPath, ctx } of memberFnChecks) {
      const guardFound = ClassChecks.#visitFunctionGuards(fn, fnPath,
        (ref, refPath, fallbackSpan) =>
          ClassChecks.#uses(ref, refPath, state, ctx,
            ref.span ?? fallbackSpan, true), here);

      if (guardFound !== null) {
        return guardFound;
      }
    }

    const inner   = {
      ...context,
      hasSuper: false,
      making:   name,
      helpers:  new Map([...context.helpers, ...own]),
      // Its static initialization is its own code, though it runs here, so its
      // members' names are its own, if of the wrong side.
      shadow:   new Set([...shadow,
        ...cls.instanceVars.map((/** @type {*} */ v) => v.name),
        ...cls.instanceFuncs.map((/** @type {*} */ f) => f.name),
        ...cls.staticVars.map((/** @type {*} */ v) => v.name)])
    };
    for (const [i, v] of cls.staticVars.entries()) {
      if (v.guard !== null) {
        const guardFound = ClassChecks.#uses(v.guard,
          AstWalk.step(clsPath, 'staticVars', i, 'guard'), state, inner,
          v.guard.span ?? v.span ?? here, true);

        if (guardFound !== null) {
          return guardFound;
        }
      }
    }

    const ctor    = cls.staticConstructor;
    const ctorAt  = AstWalk.step(clsPath, 'staticConstructor');
    const sFound  = ClassChecks.#uses(ctor.expr, AstWalk.step(ctorAt, 'expr'),
      state, inner, ctor.span ?? here, true);

    if (sFound !== null) {
      return sFound;
    }

    ClassChecks.#noteAssigned(state, name);
    return null;
  }

  /**
   * Analyzes the call of the superclass's construction, `super(<args>)`, as
   * a statement of a constructor's body: its arguments are used before it,
   * and it comes at most once on a path.
   *
   * @param {*} node The call, a `SuperConstruct`.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while
   *   only finding.
   * @param {AssignState} state What is assigned before it, updated to after.
   * @param {*} context The class's names, and the names hiding them.
   * @param {?FlanSpan} here Its span, or the nearest around.
   * @returns {?ClassProblem} The first rule broken, or `null` if none.
   */
  static #superConstruct(node, path, state, context, here) {
    /** @type {Array<[*, ?ReadonlyArray<string|number>]>} */
    const parts = [[node.args, AstWalk.step(path, 'args')]];

    if (node.keywords !== null) {
      parts.push([node.keywords, AstWalk.step(path, 'keywords')]);
    }

    for (const [part, at] of parts) {
      const found = ClassChecks.#uses(part, at, state, context, here, true);

      if (found !== null) {
        return found;
      }
    }

    if (state.maybe.has(ClassChecks.#SUPER_CALLED)) {
      return { message: 'Cannot call `super(...)` twice.', span: here, path };
    }

    ClassChecks.#noteAssigned(state, ClassChecks.#SUPER_CALLED);
    return null;
  }

  /**
   * Checks what part of a constructor uses, given what is assigned before
   * it: that it reads no instance variable not yet assigned; that it uses
   * no helper function or member class (whose code reads the instance
   * variables) until every instance variable is assigned; (if it may
   * not assign) that it assigns none; and that a `return` in it has no value.
   * Notes the state for a `return` in it, if any, which is the state before it,
   * since it assigns nothing which was not assigned by then. `this` and
   * `super.<name>` may be used anywhere: a use of the object before it is ready
   * is an error at run time (see the manual's classes page, "Readiness").
   *
   * @param {FlanNode} node The part.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while
   *   only finding.
   * @param {AssignState} state What is assigned before it.
   * @param {*} context The class's names, and the names hiding them.
   * @param {?FlanSpan} span The nearest span around.
   * @param {boolean} noAssigning Whether an assignment of an instance
   *   variable in it is a problem.
   * @returns {?ClassProblem} The first rule broken, or `null` if none.
   */
  static #uses(node, path, state, context, span, noAssigning) {
    const { ivars, helpers, isStatic, targetOf, hasSuper, exits } = context;
    const returns     = ClassChecks.#RETURN_BREAKER;
    const mayReturn   = (exits !== null) && !context.shadow.has(returns);
    const side        = isStatic ? 'static' : 'instance';
    const unassigned  = (/** @type {string} */ name, /** @type {*} */ n,
        /** @type {?FlanSpan} */ where,
        /** @type {?ReadonlyArray<string|number>} */ at) => ({
      message: `Cannot use ${side} variable \`${VarRef.referenceTextOf(name)}\` before it is `
        + 'assigned.',
      span: n.span ?? where,
      path: at
    });

    const found = ClassChecks.#walk(node, path, new Set(context.shadow), span,
      (n, at, s, where, isNested) => {
        const shadow = /** @type {NamesInScope} */ (s);

        if (mayReturn && !shadow.has(returns)) {
          const isCall = (n.kind === 'call') && (n.target.kind === 'varRef')
            && (n.target.name === returns);

          if (isCall && (n.name === Block.BREAK_METHOD)
              && (n.args?.length === 0) && (n.keywords === null)) {
            return AstWalk.SKIP;
          } else if (isCall
              || ((n.kind === 'varRef') && (n.name === returns))) {
            return {
              message: `Cannot return a value from a ${isStatic
                ? 'static block'
                : 'constructor'}.`,
              span: n.span ?? where,
              path: at
            };
          }
        }

        if ((n.kind === 'varSet') && noAssigning && ivars.has(n.name)
            && !shadow.has(n.name)
            && !(ivars.get(n.name).mutable && state.assigned.has(n.name)
              && ((ivars.get(n.name).guard === null)
                || state.guarded.has(n.name)))) {
          // A `let` once assigned (on every path so far) may be assigned
          // again anywhere; any first assignment is a statement's.
          return {
            message: `Cannot assign ${side} variable \`${VarRef.referenceTextOf(n.name)}\` here: `
              + (isStatic
                ? 'a static block assigns one only in a statement of its '
                  + 'body, or of a block of an `if` there.'
                : 'a constructor assigns one only in a statement of its '
                  + 'body, or of a block of an `if` there.'),
            span: n.span ?? where,
            path: at
          };
        } else if (hasSuper && (n.kind === 'superConstruct') && !isNested) {
          // Where its own checks do not see it, as a statement (see
          // `#superConstruct`).
          return {
            message: 'Cannot call `super(...)` here: a constructor calls it '
              + 'only in a statement of its body, or of a block of an `if` '
              + 'there.',
            span: n.span ?? where,
            path: at
          };
        } else if ((targetOf !== null) && (n.kind === 'staticRef')) {
          // A read through a reference to the class (`<class>.<name>`).
          return ((targetOf(n.target, shadow) !== null)
            && ivars.has(n.name) && !state.assigned.has(n.name))
            ? unassigned(n.name, n, where, at)
            : null;
        } else if ((n.kind !== 'varRef') || shadow.has(n.name)) {
          return null;
        }

        const name = n.name;

        if (helpers.has(name) || (name === context.making)) {
          // Its code reads the instance (or static) variables, which may not
          // be read before they are assigned.
          return context.all.every((/** @type {string} */ v) =>
            (v === context.making) || state.assigned.has(v))
            ? null
            : {
              message: `Cannot use ${helpers.get(name)
                ?? (isStatic ? 'static member class' : 'member class')} `
                + `\`${VarRef.referenceTextOf(name)}\` before every ${side} variable is assigned.`,
              span: n.span ?? where,
              path: at
            };
        } else if (ivars.has(name) && !state.assigned.has(name)) {
          return unassigned(name, n, where, at);
        }

        return null;
      });

    if (found === null) {
      ClassChecks.#noteExits(node, state, context);
    }

    return found;
  }

  /**
   * Notes the state at a `return` of a constructor, if a part of it which
   * assigns nothing has one.
   *
   * @param {FlanNode} node The part.
   * @param {AssignState} state What is assigned before it.
   * @param {*} context The class's names, and the names hiding them.
   */
  static #noteExits(node, state, context) {
    const { completion, exits } = context;

    if ((exits !== null)
        && completion.canEscapeTo(node, ClassChecks.#RETURN_BREAKER)) {
      exits.push(ClassChecks.#copy(state));
    }
  }

  /**
   * Finds the assignments of instance variables in a node, where nothing hides
   * the variable's name.
   *
   * @param {FlanNode} node The node.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while
   *   only finding.
   * @param {ReadonlyMap<string, *>} ivars The instance variables, by name.
   * @param {string} template The message, `%` standing for the name.
   * @param {NoteProblem} note Function called with each.
   * @param {ReadonlySet<FlanNode>} [only] The assignments to look among, if
   *   not all of them.
   * @returns {?ClassProblem} What `note` ended the walk with, or `null`.
   */
  static #assignmentIn(node, path, ivars, template, note, only = undefined) {
    return ClassChecks.#walk(node, path, new Set(), node.span ?? null,
      (n, at, s, where) =>
        ((n.kind === 'varSet') && ivars.has(n.name)
          && !(/** @type {NamesInScope} */ (s)).has(n.name)
          && (only?.has(n) ?? true))
          ? note({
            message: (ivars.get(n.name).memberClass
              ? template.replace('instance variable', 'member class')
              : template)
              .replace('%', () => VarRef.referenceTextOf(n.name)),
            span:    n.span ?? where,
            path:    at
          })
          : null);
  }

  /**
   * Finds the assignments, of any variables, which are in the own code of a
   * class's member classes: that which does not run as one is made, and so is
   * not the constructor's, though the constructor has it in it.
   *
   * @param {?FlanFunction} ctor The constructor, or the static constructor,
   *   which makes the member classes; or `null` for none.
   * @param {ReadonlyMap<string, ClassVar>} vars The variables which it
   *   assigns, by name.
   * @returns {Set<FlanNode>} The assignments.
   */
  static #memberCodeSets(ctor, vars) {
    /** @type {Set<FlanNode>} */
    const result = new Set();

    if ((ctor === null) || ![...vars.values()].some((v) => v.memberClass)) {
      return result;
    }

    const findIn = (/** @type {*} */ cls) =>
      AstWalk.firstOf(cls, null, null, null, (n) => {
        if ((n === cls.superclass) || (n === cls.staticConstructor)) {
          return AstWalk.SKIP;
        } else if (n.kind === 'varSet') {
          result.add(n);
        }

        return null;
      });

    AstWalk.firstOf(ctor, null, new Set(), null, (n, at_unused, shadow) => {
      if ((n.kind === 'varSet') && (n.expr.kind === 'class')
          && vars.get(n.name)?.memberClass && !shadow?.has(n.name)) {
        findIn(n.expr);
      }

      return null;
    });

    return result;
  }

  /**
   * Copies an assignment state.
   *
   * @param {AssignState} state The state.
   * @returns {AssignState} A copy.
   */
  static #copy(state) {
    return {
      assigned: new Set(state.assigned),
      maybe:    new Set(state.maybe),
      // Every path adds to the one set of what the text assigns.
      ever:     state.ever,
      // Guards are checked linearly in the declaration phase before any `if`,
      // so `guarded` never diverges across branches and can be shared.
      guarded:  state.guarded,
      done:     state.done
    };
  }

  /**
   * Walks a tree (see {@link AstWalk}).
   *
   * @param {FlanNode} node The node.
   * @param {?ReadonlyArray<string|number>} path Its path, or `null` while
   *   only finding.
   * @param {?NamesInScope} shadow The names declared around it, or `null`
   *   when they are not kept (outside a class's checks).
   * @param {?FlanSpan} outerSpan The nearest span around it.
   * @param {(node: *, path: ?ReadonlyArray<string|number>,
   *   shadow: ?NamesInScope, span: ?FlanSpan, isNested: boolean) =>
   *   ?(ClassProblem|symbol)} visit The visitor.
   * @returns {?ClassProblem} What the visitor found first, or `null`.
   */
  static #walk(node, path, shadow, outerSpan, visit) {
    return AstWalk.firstOf(node, path, shadow, outerSpan, visit);
  }

  /**
   * Gets the text of a `StaticRef`, as an error shows it: `<target>.<name>`.
   *
   * @param {*} node The node.
   * @returns {string} The text.
   */
  static #staticRefTextOf(node) {
    const { target } = node;
    const shown      = (target.kind === 'varRef')
      ? VarRef.referenceTextOf(target.name)
      : '...';

    return `${shown}.${IdentifierUtil.nameTextOf(node.name)}`;
  }

  /**
   * Gets the text of a class's reference to itself, as an error shows it:
   * `<target>.<name>`, the name without `get ` for a getter call, or
   * `<target>(*...)` for a message made at run time.
   *
   * @param {*} node The reference's node, a `Call`.
   * @param {import('#x/ClassRefs').ClassRef} ref The reference.
   * @returns {string} The text.
   */
  static #refTextOf(node, ref) {
    const target = VarRef.referenceTextOf(node.target.name);

    if (ref.kind !== 'method') {
      const member = /** @type {string} */ (ref.member);

      return `${target}.${IdentifierUtil.nameTextOf(member)}`;
    } else if (node.name === null) {
      return `${target}(*...)`;
    }

    // A getter's method, shown as its getter call is written.
    const prefix = ClassChecks.#GETTER_PREFIX;
    const name   = node.name.startsWith(prefix)
      ? node.name.slice(prefix.length)
      : node.name;

    return `${target}.${IdentifierUtil.nameTextOf(name)}`;
  }

  /**
   * Gets the message for a method whose name gives the kind of method it is, a
   * getter's (`get <name>`) or an operator's (`op <operator>`), if it breaks
   * that kind's rules: a getter declares no arguments; an operator's method is
   * one a class may define for its objects (not a class's own), declaring as
   * many positional arguments as its operator passes, where that is a fixed
   * number (`op +` and `op -`, both prefix and binary, one or none).
   *
   * A static method (one of the class's own) follows the same rules, but
   * for the class's own operators' methods: `op as from` is one a class may
   * define, and the others are among the methods every class has (which the
   * caller checks).
   *
   * @param {FlanFunction} method The method.
   * @param {boolean} isStatic Whether it is a static method.
   * @returns {?string} The message, or `null` if it breaks no such rule.
   */
  static #methodKindProblemOf(method, isStatic) {
    const name     = /** @type {string} */ (method.name);
    const argDecls = method.args;
    const what     = isStatic ? 'static method' : 'method';

    if (name.startsWith(ClassChecks.#GETTER_PREFIX)) {
      return (argDecls.length === 0)
        ? null
        : `Cannot define getter \`${IdentifierUtil.nameTextOf(name)}\` with arguments: a`
          + ' getter call passes none.';
    } else if (!name.startsWith(ClassChecks.#OPERATOR_PREFIX)) {
      return null;
    } else if (!isStatic && ClassChecks.#CLASS_SIDE_OPERATORS.has(name)) {
      return `Cannot define method \`${IdentifierUtil.nameTextOf(name)}\`: it is a class's own`
        + ' method, not an object\'s.';
    } else if (!ClassChecks.#OBJECT_OPERATORS.has(name)
        && !(isStatic && ClassChecks.#CLASS_OPERATORS.has(name))) {
      return isStatic
        ? `Cannot define static method \`${IdentifierUtil.nameTextOf(name)}\`: no operator a`
          + ' class may define for itself calls it.'
        : `Cannot define method \`${IdentifierUtil.nameTextOf(name)}\`: no operator a class`
          + ' may define for its objects calls it.';
    }

    const arity = ClassChecks.#OBJECT_OPERATORS.get(name)
      ?? ClassChecks.#CLASS_OPERATORS.get(name)
      ?? null;

    if (arity === null) {
      return null;
    }

    const { min, max } = /** @type {{ min: number, max: number }} */ (arity);
    const positional   = argDecls.every((a) =>
      (a.argKind === 'required') || (a.argKind === 'opt'));

    if (positional && (argDecls.length >= min) && (argDecls.length <= max)) {
      return null;
    }

    const count  = (/** @type {number} */ n) => (n === 0)
      ? 'none'
      : `${n} argument${(n === 1) ? '' : 's'}`;
    const passes = (min === max)
      ? count(min)
      : `${count(min)} or ${count(max)}`;
    const how    = (max === 0) ? '' : ', positionally';

    return `Cannot define ${what} \`${IdentifierUtil.nameTextOf(name)}\` with these arguments:`
      + ` its operator passes ${passes}${how}.`;
  }

  /**
   * Gets where a problem with one of a class's variables is located: at the
   * variable, if it has a span, and otherwise at the class.
   *
   * @param {Class} node The class.
   * @param {?ReadonlyArray<string|number>} path The class's path, or `null`
   *   while only finding.
   * @param {'instanceVars'|'staticVars'} field The field the variable is in.
   * @param {string} name The variable's name.
   * @returns {{ span: ?FlanSpan, path: ?ReadonlyArray<string|number> }} Its
   *   span and path.
   */
  static #varPlaceOf(node, path, field, name) {
    const index = node[field].findIndex((v) => (v.name === name));
    const found = node[field][index];

    return {
      span: found.span ?? node.span,
      path: AstWalk.step(path, field, index)
    };
  }

  /**
   * Gives what a class's instance variable is, in words, for a message: an
   * instance variable, or a member class (its slot).
   *
   * @param {ClassVar} v The variable.
   * @param {boolean} withArticle Whether to begin with `a` or `an`.
   * @returns {string} The words.
   */
  static #varWordOf(v, withArticle) {
    const [article, word] = v.memberClass
      ? ['a', 'member class']
      : ['an', 'instance variable'];

    return withArticle ? `${article} ${word}` : word;
  }

  /**
   * Gives what a class's helper member is, in words, for a message: a
   * helper function, or a member class.
   *
   * @param {*} member The member, a `Function` or a `Class`.
   * @returns {string} The words.
   */
  static #memberWordOf(member) {
    return (member.kind === 'class') ? 'member class' : 'helper function';
  }

  static {
    Object.freeze(this);
  }
}
