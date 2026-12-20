/**
 * Benchmark cases for Flan expressions, reading a document as a program: a
 * list of statements, one expression per value, each ending with `;`, parsed
 * and then evaluated in the empty environment. `lang-literal-read` writes
 * each value as its literal, which is parsed once into the value (the fast
 * path: evaluating it does nothing more); `lang-computed-value-read` writes
 * each value as a computed value, with every array element and record value
 * parenthesized at every depth, which is built anew by each evaluation.
 * `scripts/dev-bench` times them over its documents; see
 * `src/tester/bench/`.
 *
 * Two call cases. `lang-identifier-parse` parses (without evaluating) a
 * program that is mostly identifiers: variables, getter calls, and method
 * calls, with names of a few lengths, up to the longest an identifier may
 * be. It reports nanoseconds per program parsed. `lang-access-eval` evaluates
 * (without parsing) an expression of bracket forms and method calls on a
 * variable, with literal keys and arguments, the common case, and with keys
 * and arguments computed from variables, in an environment binding them. It
 * reports nanoseconds per evaluation.
 *
 * `lang-class-eval` calls (without parsing) a function which makes a
 * call on an object of a class a program defines, or makes one: a method
 * of its own class, one it inherits, one which calls its superclass's with
 * `super.<name>`, and `new` of a class and of a class under another. It
 * reports nanoseconds per call of the function. `lang-class-let-eval` does
 * the same for a method which assigns a mutable (`let`) instance variable,
 * of a class in a program of its own, run after `lang-class-eval`'s cases so
 * that its class's shapes do not reach theirs (a program with more classes
 * slows their calls, by the engine's inline caches, not by more work).
 * `lang-class-member-eval` does the same, in a program of its own too, for
 * `new` of a class with a member class (which each object makes, once it
 * is made), and a method call on an object of a member class.
 *
 * `lang-fn-eval` calls (without parsing) a function which evaluates a
 * function expression, anonymous or named, which refers to its own name or
 * not, or calls `.map()` with an anonymous one: what evaluating an `fn`
 * costs, its own name bound or not. It reports nanoseconds per call.
 *
 * `lang-return-eval` calls (without parsing) a function which calls a
 * function, or a method, whose body ends either in `return` or in `=>`,
 * each in a program of its own: what a `return` costs against the body's
 * result. It reports nanoseconds per call.
 *
 * `lang-break-eval` does the same for escapes which are not in tail
 * position: a `while` ended by `break`, one stepped by `continue`, a
 * `return` from inside a `while`, a `return` from inside a `try` (with a
 * handler, and with `finally`), and one from inside a `try` which is a
 * declaration's value (where it is still an escape), each looping ten times
 * a call where it loops, in a program of its own. It reports nanoseconds
 * per call.
 *
 * `lang-arg-guard-eval` calls (without parsing) a function which calls a
 * function with no argument guards, with a class argument guard (`x :: Int`),
 * with an omitted optional guarded argument, or with a user-defined guard,
 * each in a program of its own. It reports nanoseconds per call.
 *
 * `lang-result-guard-eval` calls (without parsing) a function with no result
 * guard, with a class result guard (`:: Int`), with an optional one
 * (`:: ?Int`), or with a user-defined guard.
 *
 * `lang-const-guard-eval` calls (without parsing) a function whose body binds
 * a `const` with no guard, with a class guard (`const x :: Int = n`), with an
 * optional `void` or value (`const x :: ?Int = ...`), or with a user-defined
 * guard, each in a program of its own. It reports nanoseconds per call.
 *
 * `lang-const-member-guard-eval` compares constructing objects of classes
 * with unguarded, class-guarded, and custom-guarded `const` instance members
 * (both simple initializers and constructor arguments).
 */

import { Fval1Parser, Fval1Stringifier } from '@this/codec-fval1';
import {
  FabricArray, FabricClass, FabricRecord, FabricString
} from '@this/data-model';
import { ImportSources, Vat } from '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';

import { Environment } from '#p/Environment';

/** The vat this file's code is prepared in and evaluated in. */
const coreVat = new Vat(ImportSources.CORE);

/**
 * Writes a value as compact FVAL1.
 *
 * @param {*} value The value.
 * @returns {string} The text.
 */
function compactOf(value) {
  return Fval1Stringifier.stringify(value, Fval1Stringifier.COMPACT);
}

/**
 * Writes a value as a computed value: an array or a record with each element
 * or property value written this way in parentheses; anything else as
 * compact FVAL1.
 *
 * @param {*} value The value.
 * @returns {string} The text.
 */
function computedValueOf(value) {
  if (value instanceof FabricArray) {
    const elements = [];
    const items    = value.items();

    while (items.next()) {
      const count = items.holeCount;

      if (count === 0) {
        elements.push(`(${computedValueOf(items.element)})`);
      } else {
        elements.push((count === 1) ? 'hole' : `hole*${count}`);
      }
    }

    return `[${elements.join(',')}]`;
  } else if (value instanceof FabricRecord) {
    const properties = [];

    for (const [key, member] of value.entries()) {
      const keyText = compactOf(new FabricString(key));

      properties.push(`${keyText}:(${computedValueOf(member)})`);
    }

    return `{${properties.join(',')}}`;
  }

  return compactOf(value);
}

/**
 * Parses a list of statements (a block without braces) which are all
 * expressions.
 *
 * @param {string} text The statements.
 * @returns {Array<*>} The expressions.
 */
const expressionsOf = (text) =>
  /** @type {Array<*>} */ (FlanParser.parseBlock(text).statements);

/**
 * Parses a list of statements and evaluates each expression.
 *
 * @param {string} text The text.
 * @returns {number} How many expressions were evaluated.
 */
function readAll(text) {
  let count = 0;

  for (const expression of expressionsOf(text)) {
    coreVat.prepareExpression(expression).evaluate(coreVat.globalEnvironment);
    count++;
  }

  return count;
}

/**
 * Writes an identifier-dense program: a list of 100
 * expressions, each a variable followed by getter calls and method calls, every
 * name taken in turn from the given ones.
 *
 * @param {ReadonlyArray<string>} names The names, each an identifier.
 * @returns {string} The program.
 */
function identifierProgramOf(names) {
  const expressions = [];
  let   at          = 0;
  const next        = () => names[at++ % names.length];

  for (let i = 0; i < 100; i++) {
    expressions.push(`${next()}.${next()}.${next()}(1).${next()}`
      + `.${next()}("a", 2).${next()};`);
  }

  return expressions.join('\n');
}

/**
 * Makes `count` names of the given length, each an identifier.
 *
 * @param {number} count How many.
 * @param {number} length The length of each.
 * @returns {ReadonlyArray<string>} The names.
 */
function namesOf(count, length) {
  return Object.freeze(Array.from({ length: count }, (_unused, i) =>
    `${String.fromCharCode(97 + i)}${'propertyName1'.repeat(8)}`
      .slice(0, length)));
}

/**
 * Makes the program a `call` case evaluates once, for the function it then
 * calls: the setup, and then that function, whose body is the expression.
 * Not every expression uses every name the setup binds, and a name a
 * program never reads is an error, so the program's result reads them all
 * too, once, as the program is evaluated (not as the function is called).
 *
 * @param {string} setup The setup's statements.
 * @param {ReadonlyArray<string>} names The names the setup binds.
 * @param {string} text The expression.
 * @returns {string} The program.
 */
function programOf(setup, names, text) {
  return `${setup}\n=> [fn () => ${text}, ${names.join(', ')}][0]`;
}

/**
 * @type {ReadonlyArray<{ name: string, input: string }>} The programs
 *   `lang-identifier-parse` parses, each with its name for the report: names
 *   of one or two characters, of typical lengths, and of exactly the longest
 *   an identifier may be (100 characters).
 */
const IDENTIFIER_PROGRAMS = Object.freeze([
  {
    name:  'short',
    input: identifierProgramOf(['a', 'b', 'x', 'y', 'id', 'n', 'v'])
  },
  {
    name:  'typical',
    input: identifierProgramOf(['value', 'firstName', 'elements', 'length',
      'toString', 'propertyName', 'items', 'type', 'getElseNull'])
  },
  {
    name:  'long100',
    input: identifierProgramOf(namesOf(7, 100))
  }
].map((i) => Object.freeze(i)));

/**
 * @type {Environment} The environment `lang-access-eval` evaluates in.
 */
const STEP_ENVIRONMENT = coreVat.globalEnvironment
  .with('value', Fval1Parser.parseOne(
    '{ a: [{ b: [1, 2], c: "x" }], k: "a", n: 1 }'))
  .with('k', Fval1Parser.parseOne('"a"'))
  .with('i', Fval1Parser.parseOne('0'));

/**
 * @type {ReadonlyArray<{ name: string, input: string }>} The expressions
 *   `lang-access-eval` evaluates, each with its name for the report: literal
 *   keys in brackets, the same calls written as method calls with literal
 *   arguments, and keys computed from variables and from other expressions.
 */
const ACCESS_EXPRESSIONS = Object.freeze([
  { name: 'literal-keys', input: 'value["a"][0]["b"][1]' },
  {
    name:  'literal-args',
    input: 'value."op []"("a")."op []"(0)."op []"("b")."op []"(1)'
  },
  { name: 'variable-keys', input: 'value[k][i]["b"][value["n"]]' }
].map((i) => Object.freeze(i)));

/**
 * @type {string} The classes and objects `lang-class-eval` uses: a class,
 * and a class under it which inherits a method, replaces one, and calls its
 * superclass's.
 */
const CLASSES = `
  class Base {
    const x
    constructor(x) {}
    public own() => x
    public shared() => x
  }

  class Sub extends Base {
    const y
    constructor(x, y) {
      super(x)
    }
    public own() => y
    public viaSuper() => super.own()
  }

  const base = new Base(1)
  const sub  = new Sub(1, 2)
`;

/**
 * @type {string} The class and object `lang-class-let-eval` uses: a class
 * with a mutable (`let`) instance variable, which a method assigns.
 */
const LET_CLASSES = `
  class Tally {
    let n = 0
    public bump() {
      n += 1
      return n
    }
  }

  const tally = new Tally()
`;

/**
 * @type {string} The classes `lang-class-static-eval` uses: a class with a
 * static variable, a static helper function, and a static method using
 * both, and a subclass, which has a part of the class of its own.
 */
const STATIC_CLASSES = `
  class Base {
    static const k = 1
    static fn twice(x) => x * 2
    static public get() => twice(k)
  }

  class Sub extends Base {}
`;

/**
 * @type {string} The classes and object `lang-class-member-eval` uses: a
 * class with a member class, whose code uses the outer object's instance
 * variable.
 */
const MEMBER_CLASSES = `
  class Outer {
    const n = 1
    class Inner {
      public get() => n
    }
    public make() => new Inner()
  }

  const outer = new Outer()
  const inner = outer.make()
`;

/**
 * @type {ReadonlyArray<{ name: string, input: string }>} The expressions
 *   `lang-class-eval` evaluates, each with its name for the report.
 */
const CLASS_EXPRESSIONS = Object.freeze([
  { name: 'own-method', input: 'base.own()' },
  { name: 'sub-own-method', input: 'sub.own()' },
  { name: 'inherited-method', input: 'sub.shared()' },
  { name: 'super-method', input: 'sub.viaSuper()' },
  { name: 'new', input: 'new Base(1)' },
  { name: 'new-sub', input: 'new Sub(1, 2)' }
].map((i) => Object.freeze(i)));

/**
 * @type {ReadonlyArray<{ name: string, input: string }>} The expressions
 *   `lang-fn-eval` evaluates, each with its name for the report.
 */
const FN_EXPRESSIONS = Object.freeze([
  { name: 'anonymous-fn', input: '(fn (x) => x)' },
  { name: 'named-fn', input: '(fn f(x) => x)' },
  {
    name:  'self-referring-fn',
    input: '(fn (-) => #ident("(anonymous)"))'
  },
  { name: 'map-anonymous-fn', input: 'xs.map(fn (x, -) => x)' }
].map((i) => Object.freeze(i)));

/**
 * @type {ReadonlyArray<{ name: string, input: string }>} The programs
 *   `lang-return-eval` evaluates, each with its name for the report: each
 *   defines what it calls, and ends in a function which makes the call.
 */
const RETURN_PROGRAMS = Object.freeze([
  {
    name:  'fn-return',
    input: 'fn f(n) { const m = n + 1; return m }\n=> fn () => f(1)'
  },
  {
    name:  'fn-result',
    input: 'fn f(n) { const m = n + 1; => m }\n=> fn () => f(1)'
  },
  {
    name:  'method-return',
    input: 'class C { public r(n) { const m = n + 1; return m } }\n'
      + 'const c = new C()\n=> fn () => c.r(1)'
  },
  {
    name:  'method-result',
    input: 'class C { public r(n) { const m = n + 1; => m } }\n'
      + 'const c = new C()\n=> fn () => c.r(1)'
  }
].map((i) => Object.freeze(i)));

/**
 * @type {ReadonlyArray<{ name: string, input: string }>} The programs which
 *   `lang-break-eval` evaluates, each with its name for the report: each
 *   defines what it calls, and ends in a function which makes the call.
 */
const BREAK_PROGRAMS = Object.freeze([
  {
    name:  'while-break',
    input: 'fn f(n) { let i = 0; while (true) { if (i >= n) { break }; '
      + 'i += 1 }; return i }\n=> fn () => f(10)'
  },
  {
    name:  'while-continue',
    input: 'fn f(n) { let i = 0; let s = 0; while (i < n) { i += 1; '
      + 'if (i > 5) { continue }; s += i }; return s }\n=> fn () => f(10)'
  },
  {
    name:  'while-return',
    input: 'fn f(n) { let i = 0; while (true) { if (i >= n) { return i }; '
      + 'i += 1 } }\n=> fn () => f(10)'
  },
  {
    name:  'try-return',
    input: 'fn f(n) { try { if (n > 0) { return n }; return 0 } '
      + 'catch { return 1 } }\n=> fn () => f(10)'
  },
  {
    name:  'try-finally-return',
    input: 'fn f(n) { let k = 0; try { if (n > 0) { return n }; '
      + 'return 0 } finally { k += 1 } }\n=> fn () => f(10)'
  },
  {
    name:  'decl-try-return',
    input: 'fn f(n) { const m = try { if (n > 0) { return n }; => 0 } '
      + 'catch { => 1 }; return m }\n=> fn () => f(10)'
  }
].map((i) => Object.freeze(i)));

/**
 * @type {ReadonlyArray<{ name: string, input: string }>} The programs which
 *   `lang-arg-guard-eval` evaluates, each with its name for the report:
 *   unguarded, class-guarded, omitted-optional guarded, and user-defined
 *   guard.
 */
const ARG_GUARD_PROGRAMS = Object.freeze([
  {
    name:  'unguarded',
    input: 'fn f(n) => n\n=> fn () => f(1)'
  },
  {
    name:  'class-guard',
    input: 'fn f(n :: Int) => n\n=> fn () => f(1)'
  },
  {
    name:  'opt-omitted',
    input: 'fn f(n, unused s :: ?String) => n\n=> fn () => f(1)'
  },
  {
    name:  'custom-guard',
    input: 'class PosGuard {\n'
      + '  public assertAccepts(x) { Int.assertAccepts(x) }\n}\n'
      + 'const Pos = new PosGuard()\nfn f(n :: Pos) => n\n=> fn () => f(1)'
  }
].map((i) => Object.freeze(i)));

/**
 * @type {ReadonlyArray<{ name: string, input: string }>} The programs which
 *   `lang-result-guard-eval` evaluates, each with its name for the report:
 *   unguarded (0-local and 1-local), class-guarded (0-local, 1-local, and
 *   with `return`), optional class guard (giving a value, and `void`), and
 *   user-defined guard.
 */
const RESULT_GUARD_PROGRAMS = Object.freeze([
  {
    name:  'unguarded-0',
    input: 'fn f() => 1\n=> fn () => f()'
  },
  {
    name:  'class-guard-0',
    input: 'fn f() :: Int => 1\n=> fn () => f()'
  },
  {
    name:  'unguarded-1',
    input: 'fn f(n) => n\n=> fn () => f(1)'
  },
  {
    name:  'class-guard-1',
    input: 'fn f(n) :: Int => n\n=> fn () => f(1)'
  },
  {
    name:  'class-guard-return',
    input: 'fn f(n) :: Int { return n }\n=> fn () => f(1)'
  },
  {
    name:  'optional-class-guard',
    input: 'fn f(n) :: ?Int => n\n=> fn () => f(1)'
  },
  {
    name:  'optional-class-guard-void',
    input: 'fn f(unused n) :: ?Int {}\n=> fn () => f(1) ?? 0'
  },
  {
    name:  'custom-guard',
    input: 'class PosGuard {\n'
      + '  public assertAccepts(x) { Int.assertAccepts(x) }\n}\n'
      + 'const Pos = new PosGuard()\nfn f(n) :: Pos => n\n=> fn () => f(1)'
  }
].map((i) => Object.freeze(i)));

/**
 * @type {ReadonlyArray<{ name: string, input: string }>} The programs which
 *   `lang-const-guard-eval` evaluates, each with its name for the report:
 *   unguarded `const`, class-guarded `const`, optional `const` with `void` or
 *   a value, and user-defined guard.
 */
const CONST_GUARD_PROGRAMS = Object.freeze([
  {
    name:  'unguarded',
    input: 'fn f(n) { const x = n; return x }\n=> fn () => f(1)'
  },
  {
    name:  'class-guard',
    input: 'fn f(n) { const x :: Int = n; return x }\n=> fn () => f(1)'
  },
  {
    name:  'opt-void',
    input: 'fn f() { const x :: ?Int = void; return x? }\n=> fn () => f()'
  },
  {
    name:  'opt-value',
    input: 'fn f(n) { const x :: ?Int = n; return x ?? 0 }\n=> fn () => f(1)'
  },
  {
    name:  'custom-guard',
    input: 'class PosGuard {\n'
      + '  public assertAccepts(x) { Int.assertAccepts(x) }\n}\n'
      + 'const Pos = new PosGuard()\nfn f(n) { const x :: Pos = n; return x }\n'
      + '=> fn () => f(1)'
  }
].map((i) => Object.freeze(i)));

/**
 * @type {ReadonlyArray<{ name: string, input: string }>} The programs which
 *   `lang-let-guard-eval` evaluates, each with its name for the report:
 *   unguarded versus class-guarded and custom-guarded assignments in a loop,
 *   both uncaptured and captured by a closure.
 */
const LET_GUARD_PROGRAMS = Object.freeze([
  {
    name:  'unguarded-loop',
    input: 'fn f(n) { let i = 0; let s = 0; while (i < n) { s += i; i += 1 }; '
      + 'return s }\n=> fn () => f(20)'
  },
  {
    name:  'class-guarded-loop',
    input: 'fn f(n) { let i :: Int = 0; let s :: Int = 0; while (i < n) { '
      + 's += i; i += 1 }; return s }\n=> fn () => f(20)'
  },
  {
    name:  'closure-unguarded',
    input: 'fn f(n) { let s = 0; const add = fn (k) { s += k }; let i = 0; '
      + 'while (i < n) { add(i); i += 1 }; return s }\n=> fn () => f(20)'
  },
  {
    name:  'closure-class-guarded',
    input: 'fn f(n) { let s :: Int = 0; const add = fn (k) { s += k }; '
      + 'let i :: Int = 0; while (i < n) { add(i); i += 1 }; return s }\n'
      + '=> fn () => f(20)'
  },
  {
    name:  'mixed-cells',
    input: 'fn f(n) { let u = 0; let t :: Int = 0; '
      + 'const step = fn (k) { u += k; t += k }; let i = 0; '
      + 'while (i < n) { step(i); i += 1 }; return u + t }\n'
      + '=> fn () => f(20)'
  },
  {
    name:  'mixed-unguarded-hot',
    input: 'fn f(n) { let t :: Int = 1; let u = 0; '
      + 'const add = fn (k) { u += k }; let i = 0; '
      + 'while (i < n) { add(i); i += 1 }; return u + t }\n'
      + '=> fn () => f(20)'
  },
  {
    name:  'custom-guarded-loop',
    input: 'class PosGuard {\n'
      + '  public assertAccepts(x) { Int.assertAccepts(x) }\n}\n'
      + 'const Pos = new PosGuard()\nfn f(n) { let i :: Pos = 0; '
      + 'let s :: Pos = 0; while (i < n) { s += i; i += 1 }; return s }\n'
      + '=> fn () => f(20)'
  }
].map((i) => Object.freeze(i)));

/**
 * @type {ReadonlyArray<{ name: string, input: string }>} The programs which
 *   `lang-const-member-guard-eval` evaluates, each with its name for the
 *   report: constructing objects with unguarded, class-guarded, and
 *   custom-guarded `const` instance members (initializer and constructor
 *   argument).
 */
const CONST_MEMBER_GUARD_PROGRAMS = Object.freeze([
  {
    name:  'init-unguarded',
    input: 'class C { const x = 1; public get() => x }\n=> fn () => new C()'
  },
  {
    name:  'init-class-guarded',
    input: 'class C { const x :: Int = 1; public get() => x }\n'
      + '=> fn () => new C()'
  },
  {
    name:  'init-custom-guarded',
    input: 'class PosGuard {\n'
      + '  public assertAccepts(x) { Int.assertAccepts(x) }\n}\n'
      + 'const Pos = new PosGuard()\n'
      + 'class C { const x :: Pos = 1; public get() => x }\n'
      + '=> fn () => new C()'
  },
  {
    name:  'ctor-arg-unguarded',
    input: 'class C { const x; constructor(x) {}; public get() => x }\n'
      + '=> fn () => new C(1)'
  },
  {
    name:  'ctor-arg-class-guarded',
    input: 'class C { const x :: Int; constructor(x) {}; public get() => x }\n'
      + '=> fn () => new C(1)'
  },
  {
    name:  'ctor-arg-custom-guarded',
    input: 'class PosGuard {\n'
      + '  public assertAccepts(x) { Int.assertAccepts(x) }\n}\n'
      + 'const Pos = new PosGuard()\n'
      + 'class C { const x :: Pos; constructor(x) {}; public get() => x }\n'
      + '=> fn () => new C(1)'
  },
  {
    name:  'ctor-body-unguarded',
    input: 'class C { const x; constructor(a) { x = a }; public get() => x }\n'
      + '=> fn () => new C(1)'
  },
  {
    name:  'ctor-body-class-guarded',
    input: 'class C { const x :: Int; constructor(a) { x = a }; '
      + 'public get() => x }\n=> fn () => new C(1)'
  }
].map((i) => Object.freeze(i)));

/**
 * @type {ReadonlyArray<{ name: string, input: string }>} The programs which
 *   `lang-closure-guard-eval` evaluates, each with its name for the report:
 *   making unguarded, constant-guarded, and dynamically guarded closures.
 */
const CLOSURE_GUARD_PROGRAMS = Object.freeze([
  {
    name:  'unguarded',
    input: '=> fn () => fn (x) => x'
  },
  {
    name:  'const-guard',
    input: '=> fn () => fn (x :: Int) :: Int => x'
  },
  {
    name:  'dynamic-arg-guard',
    input: 'const G = Int\n=> fn () => fn (x :: G) => x'
  },
  {
    name:  'dynamic-arg-result',
    input: 'const G = Int\n=> fn () => fn (x :: G) :: G => x'
  }
].map((i) => Object.freeze(i)));

/**
 * @type {ReadonlyArray<{ name: string, input: string }>} The programs which
 *   `lang-class-let-guard-eval` evaluates, each with its name for the report:
 *   unguarded versus class-guarded and custom-guarded `let` instance member
 *   assignments and object construction.
 */
const LET_MEMBER_GUARD_PROGRAMS = Object.freeze([
  {
    name:  'unguarded-bump',
    input: 'class Tally { let n = 0; public bump() { n += 1; return n } }\n'
      + 'const t = new Tally()\n=> fn () => t.bump()'
  },
  {
    name:  'class-guarded-bump',
    input: 'class Tally { let n :: Int = 0; public bump() { n += 1; '
      + 'return n } }\nconst t = new Tally()\n=> fn () => t.bump()'
  },
  {
    name:  'custom-guarded-bump',
    input: 'class PosGuard {\n'
      + '  public assertAccepts(x) { Int.assertAccepts(x) }\n}\n'
      + 'const Pos = new PosGuard()\n'
      + 'class Tally { let n :: Pos = 0; public bump() { n += 1; '
      + 'return n } }\nconst t = new Tally()\n=> fn () => t.bump()'
  },
  {
    name:  'new-unguarded',
    input: 'class Tally { let n = 0; public get() => n }\n'
      + '=> fn () => new Tally()'
  },
  {
    name:  'new-class-guarded',
    input: 'class Tally { let n :: Int = 0; public get() => n }\n'
      + '=> fn () => new Tally()'
  }
].map((i) => Object.freeze(i)));

/**
 * @type {ReadonlyArray<{ name: string, kind: string,
 *   write?: (value: *) => string, read?: (text: string) => number,
 *   inputs?: ReadonlyArray<{ name: string, input: string }>,
 *   callsPerRun?: number,
 *   run?: (text: string, count: number) => number }>} The cases: each a
 *   name, and for a reading case, the writing function that makes the text
 *   to read and the reading function; for the call case, the programs and
 *   the function that parses one of them the given number of times and sums
 *   the expression counts.
 */
export const CASES = Object.freeze([
  {
    name:  'lang-literal-read',
    kind:  'read',
    write: (v) => `${compactOf(v)};`,
    read:  (text) => readAll(text)
  },
  {
    name:  'lang-computed-value-read',
    kind:  'read',
    write: (v) => `${computedValueOf(v)};`,
    read:  (text) => readAll(text)
  },
  {
    name:        'lang-identifier-parse',
    kind:        'call',
    callsPerRun: 10,
    inputs:      IDENTIFIER_PROGRAMS,
    run:         (text, count) => {
      let result = 0;
      for (let i = 0; i < count; i++) {
        result += expressionsOf(text).length;
      }
      return result;
    }
  },
  {
    name:   'lang-access-eval',
    kind:   'call',
    inputs: ACCESS_EXPRESSIONS,
    run:    (text, count) => {
      const expression =
        coreVat.prepareExpression(FlanParser.parseExpression(text));
      let   result     = 0;

      for (let i = 0; i < count; i++) {
        result += expression.evaluate(STEP_ENVIRONMENT).typeName.length;
      }
      return result;
    }
  },
  {
    name:   'lang-class-eval',
    kind:   'call',
    inputs: CLASS_EXPRESSIONS,
    run:    (text, count) => {
      const vat  = new Vat(ImportSources.CORE);
      // `Object`, which a class with no `extends` refers to, bound as a
      // program's universal prelude binds it.
      const env  = vat.globalEnvironment.with('Object', FabricClass.OBJECT);
      const func = /** @type {*} */ (vat.prepareExpression(
        FlanParser.parseBlock(programOf(CLASSES, ['base', 'sub'], text)))
        .evaluate(env));
      let   result = 0;

      for (let i = 0; i < count; i++) {
        result += func.call([], null).typeName.length;
      }
      return result;
    }
  },
  {
    name:   'lang-fn-eval',
    kind:   'call',
    inputs: FN_EXPRESSIONS,
    run:    (text, count) => {
      const vat  = new Vat(ImportSources.CORE);
      const func = /** @type {*} */ (vat.prepareExpression(
        FlanParser.parseBlock(
          programOf('const xs = [1, 2, 3]', ['xs'], text)))
        .evaluate(vat.globalEnvironment));
      let   result = 0;

      for (let i = 0; i < count; i++) {
        result += func.call([], null).typeName.length;
      }
      return result;
    }
  },
  {
    name:   'lang-class-let-eval',
    kind:   'call',
    inputs: Object.freeze([
      Object.freeze({ name: 'let-assigning-method', input: 'tally.bump()' })
    ]),
    run:    (text, count) => {
      const vat  = new Vat(ImportSources.CORE);
      // `Object`, as for `lang-class-eval`.
      const env  = vat.globalEnvironment.with('Object', FabricClass.OBJECT);
      const func = /** @type {*} */ (vat.prepareExpression(
        FlanParser.parseBlock(programOf(LET_CLASSES, ['tally'], text)))
        .evaluate(env));
      let   result = 0;

      for (let i = 0; i < count; i++) {
        result += func.call([], null).typeName.length;
      }
      return result;
    }
  },
  {
    name:   'lang-class-static-eval',
    kind:   'call',
    inputs: Object.freeze([
      Object.freeze({ name: 'static-own', input: 'Base.get()' }),
      Object.freeze({ name: 'static-inherited', input: 'Sub.get()' }),
      Object.freeze({ name: 'subclass-made', input: '(class extends Base {})' })
    ]),
    run:    (text, count) => {
      const vat  = new Vat(ImportSources.CORE);
      // `Object`, as for `lang-class-eval`.
      const env  = vat.globalEnvironment.with('Object', FabricClass.OBJECT);
      const func = /** @type {*} */ (vat.prepareExpression(
        FlanParser.parseBlock(programOf(STATIC_CLASSES, ['Sub'], text)))
        .evaluate(env));
      let   result = 0;

      for (let i = 0; i < count; i++) {
        result += func.call([], null).typeName.length;
      }
      return result;
    }
  },
  {
    name:   'lang-class-member-eval',
    kind:   'call',
    inputs: Object.freeze([
      Object.freeze({ name: 'new-with-member-class', input: 'new Outer()' }),
      Object.freeze({ name: 'member-class-method', input: 'inner.get()' })
    ]),
    run:    (text, count) => {
      const vat  = new Vat(ImportSources.CORE);
      // `Object`, as for `lang-class-eval`.
      const env  = vat.globalEnvironment.with('Object', FabricClass.OBJECT);
      const func = /** @type {*} */ (vat.prepareExpression(
        FlanParser.parseBlock(programOf(MEMBER_CLASSES, ['inner'], text)))
        .evaluate(env));
      let   result = 0;

      for (let i = 0; i < count; i++) {
        result += func.call([], null).typeName.length;
      }
      return result;
    }
  },
  {
    name:   'lang-return-eval',
    kind:   'call',
    inputs: RETURN_PROGRAMS,
    run:    (text, count) => {
      const vat  = new Vat(ImportSources.CORE);
      // `Object`, as for `lang-class-eval`.
      const env  = vat.globalEnvironment.with('Object', FabricClass.OBJECT);
      const func = /** @type {*} */ (vat.prepareExpression(
        FlanParser.parseBlock(text)).evaluate(env));
      let   result = 0;

      for (let i = 0; i < count; i++) {
        result += func.call([], null).typeName.length;
      }
      return result;
    }
  },
  {
    name:   'lang-break-eval',
    kind:   'call',
    inputs: BREAK_PROGRAMS,
    run:    (text, count) => {
      const vat  = new Vat(ImportSources.CORE);
      // `Object`, as for `lang-class-eval`.
      const env  = vat.globalEnvironment.with('Object', FabricClass.OBJECT);
      const func = /** @type {*} */ (vat.prepareExpression(
        FlanParser.parseBlock(text)).evaluate(env));
      let   result = 0;

      for (let i = 0; i < count; i++) {
        result += func.call([], null).typeName.length;
      }
      return result;
    }
  },
  {
    name:   'lang-arg-guard-eval',
    kind:   'call',
    inputs: ARG_GUARD_PROGRAMS,
    run:    (text, count) => {
      const vat  = new Vat(ImportSources.CORE);
      const func = /** @type {*} */ (vat.prepareProgram(
        FlanParser.parseProgram(text)).evaluate(vat.globalEnvironment));
      let   result = 0;

      for (let i = 0; i < count; i++) {
        result += func.call([], null).typeName.length;
      }
      return result;
    }
  },
  {
    name:   'lang-result-guard-eval',
    kind:   'call',
    inputs: RESULT_GUARD_PROGRAMS,
    run:    (text, count) => {
      const vat  = new Vat(ImportSources.CORE);
      const func = /** @type {*} */ (vat.prepareProgram(
        FlanParser.parseProgram(text)).evaluate(vat.globalEnvironment));
      let   result = 0;

      for (let i = 0; i < count; i++) {
        result += func.call([], null).typeName.length;
      }
      return result;
    }
  },
  {
    name:   'lang-const-guard-eval',
    kind:   'call',
    inputs: CONST_GUARD_PROGRAMS,
    run:    (text, count) => {
      const vat  = new Vat(ImportSources.CORE);
      const func = /** @type {*} */ (vat.prepareProgram(
        FlanParser.parseProgram(text)).evaluate(vat.globalEnvironment));
      let   result = 0;

      for (let i = 0; i < count; i++) {
        result += func.call([], null).typeName.length;
      }
      return result;
    }
  },
  {
    name:   'lang-let-guard-eval',
    kind:   'call',
    inputs: LET_GUARD_PROGRAMS,
    run:    (text, count) => {
      const vat  = new Vat(ImportSources.CORE);
      const func = /** @type {*} */ (vat.prepareProgram(
        FlanParser.parseProgram(text)).evaluate(vat.globalEnvironment));
      let   result = 0;

      for (let i = 0; i < count; i++) {
        result += func.call([], null).typeName.length;
      }
      return result;
    }
  },
  {
    name:   'lang-const-member-guard-eval',
    kind:   'call',
    inputs: CONST_MEMBER_GUARD_PROGRAMS,
    run:    (text, count) => {
      const vat  = new Vat(ImportSources.CORE);
      const func = /** @type {*} */ (vat.prepareProgram(
        FlanParser.parseProgram(text)).evaluate(vat.globalEnvironment));
      let   result = 0;

      for (let i = 0; i < count; i++) {
        result += func.call([], null).typeName.length;
      }
      return result;
    }
  },
  {
    name:   'lang-closure-guard-eval',
    kind:   'call',
    inputs: CLOSURE_GUARD_PROGRAMS,
    run:    (text, count) => {
      const vat  = new Vat(ImportSources.CORE);
      const func = /** @type {*} */ (vat.prepareProgram(
        FlanParser.parseProgram(text)).evaluate(vat.globalEnvironment));
      let   result = 0;

      for (let i = 0; i < count; i++) {
        result += func.call([], null).typeName.length;
      }
      return result;
    }
  },
  {
    name:   'lang-class-let-guard-eval',
    kind:   'call',
    inputs: LET_MEMBER_GUARD_PROGRAMS,
    run:    (text, count) => {
      const vat  = new Vat(ImportSources.CORE);
      const func = /** @type {*} */ (vat.prepareProgram(
        FlanParser.parseProgram(text)).evaluate(vat.globalEnvironment));
      let   result = 0;

      for (let i = 0; i < count; i++) {
        result += func.call([], null).typeName.length;
      }
      return result;
    }
  }
].map((c) => Object.freeze(c)));
