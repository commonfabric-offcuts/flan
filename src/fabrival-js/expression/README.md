@this/expression
================

Flan: its parsed form, its parsing, and its evaluation. The three are kept
apart within the package, each part depending only on the ones before it:

* **The AST.** A parsed program or expression is a tree of nodes which are
  data and do nothing, each with a `kind` naming what it is and a static
  factory, `of()` (or, for an `Access`, one per form). `Program` is a parsed
  statement list, each statement an `Expression` or a `const` declaration (a
  `Declaration`, private, with a `name` and the `expression` whose value the
  name is bound to). An expression's `primary` is a `Variable` (a name the
  environment must bind, written as an identifier or as `#ident("<name>")`;
  its static `referenceTextOf()` gives that written form), a `Literal`
  (private; a value in Flan, which is FVAL1's plus the broad tag forms FVAL1
  cannot carry, with no format prefix), a `Construction` (private; a compound
  literal with expressions, `Part`s, at some of its positions, or with `void`
  entries, each a `VoidEntry`, or `Spread` entries), or a parenthesized
  expression; and what follows it is a getter call, a method call, a bracket
  form, or a call (each an `Access`, private, whose `form` says which); or the
  expression is a `void` wrangler (a `VoidWrangler`, private), two or more
  expressions with a `??` between each and the next. An argument that is
  anything but a literal is a `Part` (private) of the `Access`, as an
  expression in a construction is. `FreeVariables.of()` lists the names a
  program or expression refers to, which the environment it is evaluated in
  must bind: for a program, those a statement refers to with no declaration
  before it, scoping being lexical.
* **Parsing.** `FlanParser` parses Flan text, `parseProgram()` for a
  statement list and `parseExpression()` for one expression, by the private
  `LanguageParser`, which extends `LanguageValueParser` and builds every node
  through its factory. The syntax is the method call (`.name(args)`, with
  `name` an identifier or a string and each argument an expression) plus the
  forms defined by rewriting into it, each a call of its method: the getter
  call `a.name` is `a."get name"()`; `a[k]` is `a."op []"(k)`, its key read as
  the one argument of that method call; `f(x)` is `f."op ()"(x)`, the method
  an object which is a function has; and a prefix operator's form, such as
  `!a`, is a call of the method `op` and the operator, `(a)."op !"()`, which
  the parser makes as written out. The literals are read by
  `LanguageValueParser` (private), a subclass of `@this/fval-syntax`'s
  `BaseValueParser` that admits every tag the base reads but an unquoted
  instance tag that is a single identifier with no version, and fills its
  hooks for what Flan admits beyond FVAL1: it reads the expression at each
  value position (an element, a record value, a hole count) where the base
  reads no literal value, and what is applied to a literal value there, the
  part in a key or tag position, the `void` entry, and the spread entry, and
  makes a `Construction` of a literal with any of them. A literal with none is
  a value, as the base makes it. Its tokenizer is `StatementTokenizer`
  (private), `@this/fval-syntax`'s `ValueTokenizer` with Flan's `...`, `??`,
  `=`, comparison operators, and prefix operators (a `+` or `-` being one only
  where it is not directly before a number, whose sign it is otherwise), and a
  line mode, in which a line break outside every delimiter and comment ends
  the text, as it ends a statement of a list; the FVAL1 reader's tokenizer has
  none of those.
* **Evaluation.** `FlanRuntime` prepares a parsed program or expression for
  evaluation: `prepareProgram()` makes a `PreparedProgram`, whose
  `results(env)` evaluates the statements in order, yielding each
  expression's result (`null` for one which produces no value) and nothing for
  a declaration, whose name is bound for the statements after it by threading
  the environment from statement to statement; and `prepareExpression()`
  makes a `PreparedExpression`, whose `evaluate(env)` requires the expression
  to produce a value and whose `evaluateElseNull(env)` returns `null` for one
  which produces none, as the top level of a program allows. Preparing
  translates the AST, once, into internal objects which carry the behavior,
  one for each node: the private `Translator`, the one place which tells
  nodes apart by their `kind`, makes an `ExpressionExec` for an `Expression`,
  an `AccessExec` for an `Access`, and so on (all private), each evaluating its
  own part, polymorphically. `AccessExec` is where a method's name becomes the
  member of a value's model protocol that it calls. An `Environment` is an
  immutable set of bindings of names to values, with nothing of Flan's syntax
  in it. `Vat` makes the standard global environment (the bindings of the
  built-in objects, from `@this/std-core`'s `BuiltIns`, the streams `stdout`
  and `stderr` among them where its constructor is given their ports) and has
  the `IotaFactory` that gives the `iota`s made in it their sequence numbers.

## References

* The manual's `docs/manual/flan/README.md`: the expression syntax and
  evaluation rules this package implements.
* The manual's `docs/manual/runtime/README.md`: vats, the standard global
  environment, and identity-bearing objects, which `Vat` implements.
