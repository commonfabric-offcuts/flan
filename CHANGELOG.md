Changelog
==
## Unreleased

* **A vat's controller can see and end it**: `Vat` gains `.ended` (a
  `boolean`), `.endReason` (the problem which ended the vat, a pickle, or
  `void` while it runs), and `.end()`, which ends it from outside, with the
  new problem `core.problem.EndedByController@1`; it does nothing on a vat
  which has ended. However a vat ends, the vats it made end with it, at any
  depth, as well as its open files being closed.

* **`vats`, the capability to make vats** (bl-119, stage 1): `cap:`'s
  `vats` (granted by `flan`, not `fvi`) makes a vat of a program's AST with
  `vats.make(program, cap: { ... })`, its `cap:` granted from what the
  making program holds (data; the context's streams and `terminal`; and
  `exit`, `fileSystem`, and `vats`, of which it makes its own; never
  `iota`). Making it evaluates the program's top level once, giving its
  main function; a call of the vat, `vat(...)`, calls that, synchronously.
  A program which declares `fn main` has that called, its other top-level
  code run on the first call; any other has its body run by each call. Only
  data crosses (`NotCrossable`); an uncaught error in the vat is made again
  as an `Error` of the calling vat; one which ends the run there, an
  `exit`, or an engine failure ends the vat (`VatEnded`, with the cause
  `Exited` or `EngineFailure` or the ending problem). New classes `Vat` and
  `Vats` in `core:base`. `flanCode.parse` takes `form:` (`@program`,
  `@topLevel`, `@expression`) and `prelude:` (import statements). Manual:
  the new page `runtime/vats.md`.

* **A class's metaclass is a class of the kind a program defines**: the
  metaclass of a class a program defines has the class's static variables
  as its instance variables, its static methods as its methods, and its
  static constructor as its constructor, and the class is made as that
  metaclass's one object, by the same machinery as any object (its parts,
  methods, and readiness). What a program sees is unchanged; the new
  conformance file `userClasses-metaclassSurfaces.txt` pins it.

* **Escapes out of loops and `try`s throw nothing** (bl-148): a call of a
  block's breaker on a path to it through blocks, `if`s, loops, and
  `try`s only (`return` from inside a loop or a `try`, `break` and
  `continue`, a named block's `break` out of loops) is evaluated as a
  breaking value handed back up that path, not an escape thrown and
  caught; tail position also runs into a `try`'s body and handler. A
  `while` makes no breaker each time round unless something takes one as
  a value. A block whose breaker nothing can observe makes none, and now
  uses no `iota` sequence number: which numbers breakers take is not
  promised (`runtime/breaker.md`). `while` loops ended by `break` or
  stepped by `continue`, and `return` from inside one, cost about 0.4 of
  what they did (`lang-break-eval`); a `return` from inside a `try` that is
  a function's result 0.1 to 0.35. Results, `void`s, errors, and the order
  of `finally` expressions are unchanged.

* **A class is made as an object is, with a part of each class over it**:
  as the one instance of its metaclass, a class has a part of each class
  from the topmost one defined by a class statement down to its own, each
  holding that class's static variables, static helper functions, and static
  member classes. So a subclass has its own copies of the static variables
  of the classes over it (where JavaScript and Java share one variable),
  made by their static constructors, which run, from the topmost down, as
  the subclass is made, with `this` the subclass; the class is ready when
  the last returns. An inherited static method, and `super.<name>` in static
  code, run in the subclass's part, and a class-side reference reads the
  part of the class its code runs for (in the objects' code, the object's
  class). State for a whole hierarchy goes outside the class. A static
  member class is now made by the static constructor, in the text's order,
  under its rules (``Cannot use static variable `<name>` as static member
  class `<class>` is made: ...`` is gone); in the AST, it is a slot among
  `staticVars` marked `memberClass`, assigned by the static constructor, and
  `staticFuncs` holds functions only. Which class a `StaticRef` refers to is
  now decided by the class it resolves to, not by its name, so a class
  inside another with the same name reads its own state.

* **A symbol's string is at most 1024 code points**: a rule of the data
  model, so of Flan, FVAL1, FVJ1, JSON, and JSONC alike, meant to keep symbols
  to names and keys (arbitrary text belongs in strings). Code points are
  counted as a string's length is. A record key is a symbol, so it is held to
  the same limit: a longer JSON or FVJ1 object key is refused, though other
  implementations, `labs` among them, accept it. A literal, key, tag, or name
  past the limit is the syntax error
  ``\`symbol\` too long: more than 1024 code points.``; an FVJ1 `Symbol@1`
  state past it is a bad state; one made at run time (a record key given by a
  string) is the catchable `core.problem.SymbolTooLong@1 { max }`.
  `core:implementation`'s `limits` gains `symbolLength` (`1024`), and the FVJ1
  guarantee for a symbol's key is now also the format's limit.

* **Classes are ready once their static initialization completes**, as
  objects are once `new` returns them: until a class's static constructor
  (its static variables' initializers and static blocks) returns, a call of
  one of its static methods (`super.<name>` in its static code included),
  or a read of its private static state from outside its own static code
  (`class.x`, or the class's name, in its objects' code), is
  ``Cannot use class `<class>` before its initialization is complete.``,
  problem `core.problem.ObjectNotReady@1 { class, static? }` with `static`
  `true`, which ends the run. The methods every class has (`op new`, `op
  instanceof from`, `.name`, `.superclass`) and every value has work on a
  class which is not ready, so `new C()` in `C`'s static initialization
  still makes an object. A class whose static initialization throws is
  never ready; `.objectReady` says. `StaticVariableNotInitialized` is gone:
  the static code's own reads are checked by definite assignment, and every
  other early read ends the run. Static helper functions and static member
  classes may be used in static code only once every static variable is
  assigned (``Cannot use static helper function `<name>` before every
  static variable is assigned.``), and what runs as a static member class
  is made may use none of the class's static variables (``Cannot use
  static variable `<name>` as static member class `<class>` is made: it is
  made before the class's static variables are assigned.``).
* **A manual page on initialization**, `docs/manual/flan/initialization.md`,
  collects the rules for initializing objects and classes: the order of
  their pieces, definite assignment, what each piece may use, and
  readiness. The classes page summarizes them and links there.

* **The `int` limit is portable**: an integer's magnitude is held to 2^19
  bits (was 2^29), half the 2^20-bit bound on a `bigint` in SpiderMonkey
  (Firefox) and JavaScriptCore (Safari), so a value within the limits can be
  held in any major JavaScript engine. `core:implementation`'s
  `limits[@intBits]` is `524288`, and the FVJ1 guarantee for an integer's
  state is 2^16 bytes (2^19 bits; was 2^21 bytes). `limits.md` says the
  limits on values are chosen to be portable across V8, SpiderMonkey, and
  JavaScriptCore.

* **Objects are ready when `new` returns them**: a call of a method (a
  getter included) of an object of a user-defined class, or of
  `super.<name>` on it, before its construction is complete is
  ``Cannot use an object of class `<class>` before its construction is
  complete.``, problem `core.problem.ObjectNotReady@1 { class }`, which
  ends the run like the limit errors (no `catch`, no `finally`). An object
  whose construction fails is never ready. A new universal getter,
  `.objectReady`, says whether a value is ready. In exchange, a
  constructor (its initializers included) may use `this` and
  `super.<name>` anywhere, and a helper function or member class once every
  instance variable is assigned (``Cannot use helper function `<name>`
  before every instance variable is assigned.``); the errors
  ``Cannot use `this` in a constructor.``, ``Cannot use helper function
  `<name>` in a constructor.``, ``Cannot use `super.<name>` in a
  constructor.``, and ``Cannot use member class `<name>` in a
  constructor.`` are gone, and `this` outside a class's code is now
  ``Cannot use `this` outside a class's code.``. The section "Errors past
  the limits" of the errors page is now "Errors which end the run".

* **`final` methods**: a class's method declared `final public m(...)`
  (`static final public` for a static method) is one no class under it may
  define. A class which defines one is an error as the class is made,
  ``Cannot override final method `m` of class `A` in class `B`.``, problem
  `core.problem.MethodNotOverridable@1`. `final` comes after `static` and
  before `public` (`public final` and `final static` are syntax errors).
  In the AST, `Class` gains `finalMethods` and `staticFinalMethods`, the
  names so declared.

* **Member classes**: `class Inner { ... }` in a class's body is a member
  class, private to the class and made for each object by its constructor,
  among the instance variables' initializers in the text's order, before
  the `constructor`'s own body; its code has the object's instance
  variables and helper functions in scope, as a helper function's does.
  What runs as it is made (its superclass expression, which may name a
  member class made before it, and its static initialization) is under the
  constructor's rules. `static class Inner { ... }` is made with the
  class's static side. In the AST a member class is a slot among
  `instanceVars`, marked `memberClass`, which `instanceConstructor` assigns
  the `Class`; a static member class is a `Class` among `staticFuncs`. The
  class-member syntax errors list `class` and `final` among the members
  expected.

* **A `return` at the end of a function's body needs no escape** (bl-147):
  a call of a block's breaker in tail position (`return v` as the body's
  last statement, or at the end of each branch of an `if` there; `break k
  => v` at the end of `block k`) is evaluated as the block's result, and a
  function whose `return`s are all so, and which does not name its breaker,
  makes none. A function ending in `return` now costs about what one ending
  in `=>` does (`lang-return-eval`). Results, `void`s, errors, and `iota`
  numbering are unchanged.

* **Class statements are parsed as function statements are**: a statement
  is parsed as an expression, and one which is a named class and nothing
  else is a class statement. So `class C {} + 1` and `class C {}.name` are
  now ``Cannot use a `class` as an operand without parentheses.``, as for
  `fn` (the first was two statements, silently; the second ``Unexpected
  token `.`; expected an expression.``).

* **An anonymous function's body binds `(anonymous)`** to the function, as
  a named function's binds its name and an anonymous class's code binds
  `(anonymous)`: `#ident("(anonymous)")` reaches it. Evaluating an `fn` or
  a class expression binds its own name only where its code refers to it,
  a fact of its text; so a function which does not refer to itself (the
  common case) costs no more than before. In the AST passes (`AstWalk`,
  `FreeVariables`), a class's member functions, and a top-level program's
  function, bind no name of their own in their expressions (a method's name
  is no variable), as at run time; `Function` gains `ownName` and
  `bindsOwnName`.

* **Mutable (`let`) instance and static variables**: a class's body may
  declare `let x`, `let x = <expr>`, and `let ?x` (and `static let ...`),
  besides `const`. A `let` is assigned when the object (or the class) is
  made, by the same definite-assignment rules (at least once on every path;
  once assigned, again anywhere in the constructor's code), and after by the
  class's own code only: an instance `let` by its methods and helper
  functions, a `static let` by its static code, with `=`, the compound
  forms, and `= ?` for `let ?x`. `let ?x` without an initializer starts out
  holding `void`. Functions made in methods see the live variable. In the
  AST, the variable's record has `mutable: true`. Error wording: the class
  member lists now name `let`; an assignment of an instance variable in the
  class's static code is ``Cannot use instance variable `<name>` in the
  class's static code.`` (was ``Cannot assign to instance variable `<name>`
  outside the constructor.``), and the AST reader's list of a variable
  record's fields names `mutable`.

* **Class expressions**: `class <name>? extends <superclass>? { ... }`
  (and `final class ...`) where an operand is wanted makes a class where it
  stands, as `fn` makes a function: its `extends` evaluated then, its name
  bound in its own code only, outside any run. A class with no name is named
  `(anonymous)` (its metaclass `metaclass (anonymous)`), which its own code
  binds too (`#ident("(anonymous)")`); its `iota`s have no name, so its
  written forms show sequence numbers. A bare named class beginning a
  statement is a class statement, as before. In the AST, a `Class` may stand
  where an expression does, and its `name` is optional (required among a
  block's `funcs`, ``Expected a `Class` with a `name`; got one without.``).
  Error wording: `class` followed by something else is ``Unexpected token
  `<token>`; expected a class's name, `extends`, or `{`.``; ``Cannot use
  `final` except to begin a class statement.`` became the same `Unexpected
  token` error (``expected `class` ``); the AST reader's bare `class` is
  ``Cannot use `class` except to begin a class or `class.<name>`.``; and
  ``Cannot use `extends` except after `class` or a class's name.``
* **Functions have `.name`**: a function's name, as a `symbol`, or
  `@"(anonymous)"` for one with no name.

* **Class-side references to static state are explicit in the AST**: the
  parser, once a class's body is complete, writes a `class.x` or `C.x`
  which reaches the class's static variable or static helper function as a
  `core.flan.ast.StaticRef@1 { target, name }`, and a `class.h(...)` which
  calls a static helper function as the call of `op ()` on one; the
  translation no longer resolves calls on the class. A call on `class` or
  the class's name in an AST given as data is the call it says; a
  `StaticRef` there is checked as text is (``Cannot use `C.z`: class `C`
  has no static variable or static helper function `z`.``, ``Cannot use
  `C.g` as the class's static state: the class has a getter of that
  name.``, ``Cannot use `C.k` outside its class's body.``).

* **`super` has AST nodes of its own**: `super(<args>)` is a
  `core.flan.ast.SuperConstruct@1 { args, keywords? }`, with its arguments
  as an `Apply`'s, and the target of `super.<name>` and
  `super.<name>(<args>)` is a `core.flan.ast.Super@1`, in place of a `Call`
  or `Apply` of `op new` on, and calls on, a `VarRef` of `super` (which
  read like `new` of the superclass). Text programs behave as before; an AST
  given as data uses the new nodes, under the same rules of where each may
  stand.

* **A constructor's parameter named like an instance variable is explicit
  in the AST**: the parser renames it (`param x` for `x`, a keyword
  parameter keeping its keyword) and writes the assignment `x = <param>` at
  the start of the constructor's body, before the initializers; the
  translation no longer renames parameters, nor do the rules of classes
  treat one as an assignment. In an AST given as data, a constructor's
  parameter named like an instance variable is now ``Cannot declare `x` in
  the constructor: it is an instance variable's name.``, and an assignment
  with `?` (an optional parameter's) of a variable declared without `?` is
  ``Cannot assign with `?` to `x`: it is declared without `?`, so it may
  not hold `void`.``, as in text; ``Cannot bind instance variable `x` to an
  optional parameter: declare it `const ?x`.`` is now the parser's alone.
* **Names the parser makes up are ones the text does not write**: the
  renamed parameters, the rest parameters of a constructor the text does
  not have (`new args`, `new keywords`), and an optional argument's value
  (`opt value`) are each the base name, or, where the text writes that name
  as `#ident("...")` (the only way it can, each having a space), the base
  and a number (`new args 2`), so none hides or is hidden by a name of the
  text. The emit function's `emit result` is unchanged: reaching it as
  `#ident("emit result")` is documented.

* **The root class is `Any`, renamed from `Base`**: `Any.name` is `@Any`,
  its metaclass `metaclass Any`, and the universal prelude and `core:base`
  bind it as `Any` (the module `core:base` keeps its name). The name reads
  as a type, for the places types will be named explicitly, such as
  arguments' types. Its sequence number is unchanged (`-6`).
* **Every class has a superclass and both constructors**: a class with no
  `extends` is the same as one with `extends Object`, the parser writing
  the reference `Object` as its superclass (found as any name is: the
  universal prelude's `Object`, unless the program binds the name
  otherwise), so `super.<name>` and `super(...)` are allowed in it;
  ``Cannot use `super` in a class with no superclass.`` is gone. As the
  parser cannot know what a class inherits, a class-side reference to a
  name its body does not show is the call as written in every class, and
  ``Cannot use `<target>.<name>`: class `<class>` has no static method,
  static variable, or static helper function `<name>`.`` is gone: such a
  call which reaches no method is an error when it is made. A
  constructor which calls no `super(...)` calls `super()`, with no
  arguments, after the initializers (Java's rule), so a subclass's
  `constructor` need not write it; ``The constructor does not call
  `super(...)`.`` remains only for ASTs read as data. A class with no
  `constructor` has one which passes all of `new`'s arguments to
  `super(...)`. The parser writes these into the AST, which now always has
  `superclass`, `instanceConstructor` (calling `super(...)` exactly once on
  every path), and `staticConstructor` (with an empty body if there is
  nothing to run): all three fields are required in an AST read as data. `new` of a class with no
  `constructor`, given a keyword argument, now says ``Method `."op new"()`
  takes no keyword argument `<key>`.`` (it said ``... takes 0 arguments;
  got 0.``).
* **Sealed `Value` and `Base`**: `extends Value` and `extends Base` are
  refused with ``Cannot extend class `<class>`: it is sealed.``
  (`NotExtendable`, with `sealed` `true`), not "it is final".
* **No `this` in a constructor**: a constructor (its initializers, and the
  functions made in it, included) uses no `this`, helper function, or
  `super.<name>`, so no reference to an object exists until `new` gives it,
  and no method of it runs before its construction is done. It was allowed
  once every instance variable was assigned. The errors are now ``Cannot use
  `this` in a constructor.``, ``Cannot use helper function `<name>` in a
  constructor.``, and ``Cannot use `super.<name>` in a constructor.``; the
  ``... before every instance variable is assigned.`` ones are gone, and
  ``Cannot use `this` except in a class's methods, helper functions, and
  static members.`` no longer lists the constructor. Work which needs the
  whole object goes in a static method which calls `new`.
* **Subclasses**: `class <name> extends <superclass> { ... }`, where the
  superclass is an operand evaluated with the class statement (a class of
  the same run comes earlier in the text; using a later one's name is
  ``Cannot use `<name>` before its definition is evaluated.``). It is
  `Object` or a class statement's class which is not `final`; others are
  ``Cannot use `extends` with <value>: it is not a class.`` and ``Cannot
  extend class `<class>`: it is final.`` (every built-in class but `Object`
  is final, as is every metaclass). Everything not `public` stays private
  to its class, subclasses included. A subclass has its superclass's methods
  and static methods (with `this` the subclass), its own replacing those of
  the same name; the tables are flat, made once per class. `super(<args>)`
  in the constructor runs the superclass's construction on the same object,
  exactly once on every path, and `super.<name>` calls the superclass's
  method with `this` unchanged. Unlike JavaScript, a subclass's
  initializers, and its constructor's statements before `super(...)`, may
  assign its instance variables, since `new` makes the whole object
  first. A class with `extends` and no constructor runs its
  initializers, then `super(...)` with the arguments of `new`. `extends` and
  `super` are reserved words. New runtime problems: `DefinitionNotEvaluated`,
  `NotExtendable`, and `SuperLacksMethod`. In the AST, a `Class` has an
  optional `superclass` expression, and `super(<args>)` is a `Call` of `op
  new` on a `VarRef` of `super`. The host's rendering of an object of a
  subclass shows each class's instance variables, a name repeated under a
  subclass written with its class's name (`"A.x"`).
* **Static blocks**: a class's body may have static blocks, `static {
  <statements> }`, any number of them, which run once when the class is
  made, with `this` the class, in the order of the class's text together
  with the static variables' initializers, as JavaScript's class static
  blocks (ECMAScript 2022) do. A static variable may now be declared
  without an initializer (`static const k`), and is then assigned by the
  static blocks, `k = <expression>`, exactly once on every path, under the
  constructor's rules for instance variables. The error ``Cannot declare
  static variable `<name>` without an initializer.`` is gone; its
  replacements, and the new ones, are listed under classes' errors. A static
  variable read before it is assigned is now ``Cannot use static variable
  `<name>` before it is assigned.`` (it was ``... in an initializer before
  it has a value.``); an assignment of one outside a static block is
  ``Cannot assign to static variable `<name>` outside a static block.``.
  In the AST, a `Class` has a `staticConstructor`, a `Function` with no
  name and no parameters holding the static variables' initializers (each a
  `VarSet` of its variable) and the static blocks (each a `Block`), in
  order; `staticVars` records no longer have `expr`.
* **Instance variables' initializers are assignments in the constructor**,
  as static variables' are in the static constructor. In the AST, a
  `Class`'s `instanceConstructor` holds them: its body is a `Block` of a
  `VarSet` of each instance variable with an initializer, in the order of
  the declarations, whose `result` is the body of `constructor` (a class
  with initializers and no `constructor` has a constructor of them alone);
  `instanceVars` records no longer have `expr`, which the AST reader
  rejects. An initializer now runs after the constructor's parameters are
  bound. In the text, an initializer still uses only the instance variables
  whose initializers come before it: a use of one which a parameter assigns
  is ``Cannot use instance variable `<name>` in an initializer: only the
  constructor assigns it.`` (an AST read as data may have such a use). An
  initializer may not name a parameter which is not an instance variable
  (``Cannot use `<name>` in an instance variable's initializer: the
  constructor has a parameter of that name.``). With a `constructor`,
  `new` given the wrong number of arguments now fails before the
  initializers run. Errors which named initializers are now those of any
  assignment in the constructor: ``Cannot
  use `this` before every instance variable is assigned.`` (was ``... in an
  instance variable's initializer.``), ``Cannot use helper function
  `<name>` before every instance variable is assigned.`` (was ``... in an
  instance variable's initializer.``), ``Cannot use instance variable
  `<name>` before it is assigned.`` (was ``... in an initializer before it
  has a value.``), and ``Cannot assign instance variable `<name>` twice.``,
  for a parameter or an assignment of a variable with an initializer
  (``Cannot name constructor parameter `<name>` like an instance variable
  with an initializer.`` and ``Cannot assign instance variable `<name>`,
  which has an initializer.`` are gone). A constructor which assigns an
  instance variable on no path now gives ``Instance variable `<name>` has
  no initializer, and no constructor assigns it.``, at the class. An
  expression which produces `void` as the value of an instance or static
  variable, in an initializer or any assignment in the constructor or the
  static blocks, gives ``... as the value of an instance variable.`` (or
  ``static variable``), where an assignment in the constructor's body gave
  ``... as the value of an assignment.``
* **A `Class` node's constructor is its field `instanceConstructor`**: the
  field of the `core.flan.ast.Class@1` pickle holding the constructor's
  `Function` was `construct`, and is now `instanceConstructor`, paired with
  the other `instance*` fields, in `--debug-ast` output, ASTs read from
  data, and error paths (``At `body.funcs[0].instanceConstructor`:
  ...``).
* **A `Class` node's member fields name their side**: `vars`, `methods`, and
  `funcs` are now `instanceVars`, `instanceMethods`, and `instanceFuncs`, and
  `classVars` is now `staticVars`, beside `staticMethods` and `staticFuncs`,
  in `--debug-ast` output, ASTs read from data, and error paths. A `Block`'s
  `vars` and `funcs` are unchanged.
* **The class-operand cluster**: `as` and `instanceof`, the operators whose
  right operand is a class, are now one cluster of operators, and
  `instanceof` is no longer a comparison operator. What is legal is
  unchanged: a chain of `as` joins from the left; `instanceof` does not
  chain, and stands beside `as` only in parentheses
  (`(x as Int) instanceof Value`); and an `instanceof`, as a comparison, is
  an operand of `&&` and `||` as it stands. Two messages change:
  `instanceof` beside a comparison (`x instanceof C == true`) is now
  ``Cannot mix `instanceof` with `==` without parentheses.``, and a second
  `instanceof` (`x instanceof C instanceof D`) ``Cannot chain
  `instanceof`.``, each where it was ``Cannot chain comparison
  operators.``. Its conformance tests are in `flan/classOperand/`.
* **Class-side references resolve by the class's members**: `class.x` and
  `class.m(...)` are now a getter call and a method call on the class
  (the `Call` of `get x` or `m` on a `VarRef` of `class`), as `x.y` is on any
  value, which reach the class's private state where the class object has
  no such method: `class.x` calls the static getter `get x` if the class
  has one (or one every class has, `class.name`), and otherwise gives the
  static variable or static helper function `x`; `class.m(...)` calls the
  static method `m`, or otherwise the static helper function `m`; anything
  else is a syntax error. So `class.count` calls a `static public "get
  count"()`, which it was an error to write before. Inside a class's body,
  the class's own name, where it refers to the class, works the same way,
  in its static code too and in a class inside it (`Outer.count`), as Java
  lets a nested class reach its outer class's private statics; outside the
  body it is the ordinary getter call. A static variable named so in a static
  variable's initializer before it is initialized is a syntax error, as one
  named bare is. An assignment to `class.x` is ``Cannot assign to
  `class.x`.``; a `VarRef` named `class.<name>` is now an ordinary name.
* **One check for `break` and `continue`**: whether an unnamed `break` or
  `continue` has a `while` around it in its function is now checked of the
  parsed tree, by the same check (`LoopBreaks` in `flan-ast`) as an AST
  read from data, rather than by the parser as it reads. A syntax error
  later in the text is now reported first; `break (k)` gets the hint about
  breaking the block `k`, as `break k` does; a reference to a loop's
  breaker by name (`#ident("break break")`) is held to the same rule; and
  an AST read from data with one outside every loop is an error too.
* **`op !` in classes**: a class may define `op !`, which the prefix
  operator `!` calls, as it may `op ~`, `op +`, and `op -`; it takes no
  parameters.
* **Computed values**: the manual calls a literal with an expression, a
  spread, or a `void` entry in it a computed value (it was a construction),
  leaving "construction" to `new`; its conformance tests are in
  `flan/computedValues/`. The pages that list what calls the intrinsics
  object now all include `instanceof`, templates, and spreads.
* **Static members and metaclasses**: a class's body may hold static
  members, each after the word `static` (now reserved), which always comes
  first: static variables, `static const n = <expr>`, each with an
  initializer, run once in order when the class statement is evaluated
  (after its run's names are bound); static methods, `static public
  origin() => ...`, the class object's own methods, a quoted name included
  (`static public "op as from"(v)`); and static helper functions, `static
  fn h(...)`. In static code `this` is the class; it names the static
  variables and static helper functions bare, and names no instance
  variable or helper function, and an object's code names no static variable
  or static helper function. Every class, built-ins included, is the one
  instance of its own metaclass, `metaclass C` (`Int.class.name` is
  `@"metaclass Int"`), whose superclass is the metaclass of `C`'s
  superclass (`Class` for `Base`'s), and which is of the class `Class`: so
  `Class.class` is now `metaclass Class`, not `Class`. A static variable read
  before its initializer has run is a runtime error,
  `core.problem.StaticVariableNotInitialized@1 { class, name }`. In an
  object's code, a class-side reference, `class.<name>`, names a static
  variable, static helper function, or static method (`class.origin()`,
  bound to the class) of the class whose body it is in (the nearest,
  lexically, where `this.class` is the object's class), parsing to the
  `VarRef` of `class.<name>`; a static method is not named like a static
  helper function; it is a syntax error
  in static code, outside a class's body, or naming anything else, and
  `class` alone is no value. The `Class` AST node gains `staticVars`,
  `staticMethods`, and `staticFuncs`. A class
  statement's metaclass takes the `iota` sequence number after its class's.
* **Class getters and operators**: a class's public method may be named by
  a string literal, `public "get size"() => ...` or `public "op +"(other)
  => ...`, which gives a class getters (`p.size`) and the methods its
  objects' operators, bracket and slice forms, calls, and `as` call. A
  getter takes no parameters; an operator's method takes as many positional
  parameters as its operator passes, where that is fixed; a class's own
  methods (`op new`, `op instanceof from`, `op as from`), the methods every
  object has, and `op` names no operator calls are errors.
* **Reserved words**: one list (`ReservedWords` in `flan-parse`), shown as
  one table on the manual's grammar page and checked against it. `import`
  is now a reserved word: it names nothing, every statement beginning with
  it is an import, and elsewhere it is the misplaced-import error.
* **Prefix operators beside comparisons**: a prefix operator's form as the
  left operand of a comparison (`==`, `<`, `:==:`, `instanceof`, and the
  rest) or of `as` is now a syntax error, ``Cannot mix `!` with `==` without
  parentheses.``, as it was already before `??` and `instanceof`: `!a == b`
  is written `(!a) == b` or `!(a == b)`. Beside an arithmetic, bitwise, or
  boolean operator the form stands (`-a + b`), as does a number's sign
  (`-1 < 2`) and a presence test (`a? == b`).
* **Unnamed `break` and `continue` stop at a function**: an unnamed `break`
  or `continue` refers only to a `while` in its own function. In a function
  with no `while` of its own around it, it is a syntax error, ``Cannot use
  `break` here: no loop encloses it in this function.``, even when a
  `while` encloses the function (as in a `forEach` callback). A named
  `break` still reaches out of a function, so a block around the loop, or
  around its body, does what the unnamed one did. An AST read as data is
  checked for this as text is.
* **Classes**: a class statement, `class Point { ... }` (or `final class`),
  defines a class under `Object`, wherever a function statement may stand.
  Its members are `const` instance variables, each with an optional
  initializer; a `constructor(...)`, whose parameters named like instance
  variables are those variables, and which the parser checks assigns each
  of the others exactly once on every path, Java `final`-style; `public`
  methods; and `fn` helper functions, bound to each object. `new Point(...)`
  makes an object, compared by identity; its state is its own, read by its
  class's code by bare name. `this` is the object in the class's code. A
  program's `debug` writes one as `#object(Point)`; `flan --eval` and `fvi`
  show its state too, `#object(Point) { x: 3, y: 4 }`. The words `class`,
  `final`, `public`, and `this` are now reserved. The AST has a new node,
  `core.flan.ast.Class@1`, which an AST read as data is checked for as text
  is.
* **Every program has the universal prelude**: the classes `Base`, `Value`,
  `Object`, the data types' classes (`Array`, `Blob`, `Boolean`, `Float`,
  `Hash`, `Int`, `Null`, `Pickle`, `Quant`, `Record`, `String`, `Symbol`,
  `Undefined`), `Error`, and `Function`, imported from `core:base` without
  being written, however the program is given (a one-liner, a file, or an
  AST), so a program writes `x as Float` and `new Error(p)` with no import.
  Like the command-line prelude's, its imports are the program's own: a
  program which declares or imports one of the names again at its top gets
  the usual "declared twice" error, and the AST has the ones it uses.
* **Doc comments**: a run of three or more `-`, ending its line, opens a
  doc comment, laid out as a multi-line string is (dashes for the quotes),
  whose text is raw Markdown in spirit. One documents the file (first, with
  a blank line after), a file-level `const`, `let`, or function statement,
  or a parameter, directly following it; anywhere else is a syntax error.
  Its text is in the AST, as a `doc` field, only on request (the parse
  option `docs`, `flan --debug-ast=docs`). Since `---` always opens one,
  three minus signs are written with a space (`- --1`).
* **`as` takes a class, and only a class**: `x as Float`, a data type's
  class standing for its type, does every conversion `x as @float` did; a
  `symbol` target is now an error which names the class to write
  (`core.problem.AsSymbolTarget@1`). The spreads convert with the classes
  `Array` and `Record`. The messages name the target as a class
  (``…to class `Array`.``).
* **`x instanceof C` tests whether a value is an instance of a class**: a
  comparison operator, a call of the intrinsics object's
  `infix instanceof`, which calls the class's own method
  `op instanceof from` with the value. It replaces the classes' method
  `isInstance()`. `instanceof` is a reserved word.
* **`new <class>(<arguments>)` makes an instance of a class**: it is a call
  of the class's own method `op new` with the arguments. `Error` makes an
  error, `new Error(problem, cause: c, stack: s)`, its stack captured at the
  `new` unless given one, the same construction a `throw` of a pickle makes
  (so a braced `throw` is `throw new Error(...)`). Every other class makes no
  instance this way (`core.problem.NotConstructable@1`), and a `new` of a
  value which is not a class is an error too (`core.problem.NotAClass@1`).
  `new` is a reserved word.
* **The spaces per level of the indented layout are settable**: `fvi`'s
  `--write-format` takes the variant `indent=<n>` (1 through 16; 2 when not
  given), the first variant with a value, and a data format's `write` takes
  the keyword argument `indent:`, as does a template's data-format
  directive. It goes with the indented layout: with the compact one, or for
  FVJ1, it is an error.
* **The `instance` type is renamed `pickle`**: the type name and `.type`
  symbol (`@pickle`), the intrinsics' method `pickle` (which a tagged
  literal with an expression in it calls), the manual's pages
  (`data-model/pickle.md`, `data-model/standard-pickle-tags.md`), the
  messages, and the code (`FabricPickle`, `@this/standard-pickles`). Since
  values of different types are ordered by the names of their types,
  pickles now come after objects and before `quant`s in the order of all
  values. `object` keeps its name. The entries below use the new name
  throughout.
* **Renamed from Fabrival to Flan**, the language having become what the
  whole project is about: the project (`projects/flan`), the implementation
  trees (`src/flan-js`, `src/flan-js-wasm`, `src/flan-rust`), the library
  package (`@this/flan`, its class `Flan`), the Rust crates (`flan`,
  `flan-wasm`), and the error classes (`FlanError`, `FlanArgError`,
  `FlanAstError`, `FlanInternalError`, `FlanRuntimeError`,
  `FlanSyntaxError`). The `flan` command's package, which had the name
  `@this/flan`, is now `@this/flan-cmd` (its class `FlanCmd`). The entries
  below use the new names throughout.

## 0.1.0 (2026-10-31)

The first versioned release: the JavaScript reference implementation of the
`flan` library and the `fvi` CLI tool, with the manual as the authority
for everything below.

* **FVAL**, the Fabric Value syntax: every `FabricValue` type, including
  pickles `[: :]`, primitives `[= =]`, bytes and hashes `[# #]`, holes, and
  comments; the optional `fval1:` prefix; canonical simple-indented and
  compact output forms.
* **Formats**: FVJ1 (the Common Fabric JSON wire format), and JSON and JSONC
  in both directions, with `--write-format=<format>[:<variants>]`. Non-JSON
  types are refused rather than converted ("Death before confusion!").
* **Hashing**: `.hash` and `.hashUsing()`, with `fid1` built in and other
  algorithms registered through `Flan.init()`.
* **Expressions**: bracket, getter, and method steps over `value`, a literal,
  or a parenthesized expression; `;`-separated lists; `--read=nothing` for
  evaluating without input.
* **Terminal output**: colored output with light and dark default palettes,
  background detection, user palettes inline or from a file, width, right
  margin, border, and wrapping with a continuation marker; display width by
  grapheme cluster, with `.displayWidth` on strings.
* **Delivery**: `fvi` as a Node program and as a standalone binary; the
  library for Node and browsers.
* **Conformance suite**: 2327 cases in a shell-based format that any
  implementation can run, including the imported Common Fabric fixtures.
