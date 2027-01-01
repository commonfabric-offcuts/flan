Flan
====

Flan is the language that the [`flan` command](../tools/flan.md) runs, that
[`fvi`](../tools/fvi.md) evaluates against each value it reads, and that the
`flan` library evaluates for any context embedding it. A Flan **program** is
statements, evaluated in order: expressions, declarations (`const` and `let`),
assignments, and function and class statements, with blocks, `if`, named blocks,
`while`, and functions directing what is evaluated. An **expression** starts
from variables and literals and applies methods to their values: every getter
call, bracket form, call, and operator is a method call. Flan's values are those
of the [data model](./values.md), and Flan is a strict
superset of [FVAL1](../formats/fval1/README.md), in both its values and its
syntax: every FVAL1 value is an expression of Flan, which evaluates to that
value. Flan text is evaluated as a program, or else read as data: the [data
format](../../src/flan-system/skeletons/core/base/FlanCodeFormat.flan#reading-flan-code)
`flanCode` reads a program's text as its [AST](./ast/README.md), a value, as
`fvi`'s `--read-format=flan-code` does.

The part of an implementation that evaluates programs is the **language
runtime**. The runtime evaluates a program in an **environment**, a set of
bindings of names to values, which is how the program gets at what it
operates on: the context that invokes the runtime decides what the
environment binds, such as `fvi`'s binding of `it` to the value read.

These pages are the specification of Flan (see the [contents](#contents) below):
its programs and expressions, how it extends FVAL1, how programs are evaluated,
how they fail, and its grammar. What parsing a program produces is on the [Flan
AST types](./ast/README.md) page, and what each form is made of, the methods it
calls included, on the [desugaring](./desugaring.md) page. What Flan adds to the
syntax of each type is on that type's page, under "Flan syntax", with the
methods of its class: the page of the class in the
[reference](../../src/flan-system/skeletons/core/base.flan). What a value is,
and the types, are on the page on [values](./values.md), and the rules of the
methods which several types have are on the page on [shared
methods](./shared-methods.md). What a program works with comes from its
[imports](./imports.md) and from [what it is given](./grant.md), and it runs in
a [vat](./vats.md). How `fvi` evaluates a program against each value read is
described in the [`fvi` manual](../tools/fvi.md#expressions), and how `flan`
runs one in the [`flan` manual](../tools/flan.md). How to write Flan code, its
layout and naming, is on the [code style](./style.md) page.

## The motto

This project's motto, from the object-capability community, is **"Death before
confusion!"**: a computation that can no longer be sure of its own state stops,
rather than carrying on and acting on that uncertainty. Stopping is a failure
that can be seen and recovered from, from outside: by the caller, or by another
vat. Carrying on confused can quietly corrupt everything it touches afterward.

## Contents

The specification is in these pages, in this order:

* [Values](./values.md)
  * [Identity-bearing objects](./values.md#identity-bearing-objects)
  * [Types](./values.md#types)
  * [Common definitions](./values.md#common-definitions)
* [Comparing values](./comparing.md)
  * [The two ways to compare](./comparing.md#the-two-ways-to-compare)
  * [Equality](./comparing.md#equality)
  * [Order](./comparing.md#order)
  * [The intra-type comparisons](./comparing.md#the-intra-type-comparisons)
  * [What an operator does](./comparing.md#what-an-operator-does)
  * [Comparisons past the limit](./comparing.md#comparisons-past-the-limit)
* [Methods which types share](./shared-methods.md)
* [Standard pickle tags](./standard-pickle-tags.md)
* [Programs](./programs.md)
  * [Top-level programs](./programs.md#top-level-programs)
* [Imports](./imports.md)
  * [Sources](./imports.md#sources)
  * [Namespace imports](./imports.md#namespace-imports)
  * [Modules](./imports.md#modules)
  * [Projects](./imports.md#projects)
  * [The universal prelude](./imports.md#the-universal-prelude)
  * [The command-line prelude](./imports.md#the-command-line-prelude)
* [Declarations and assignments](./declarations.md)
  * [`const` declarations](./declarations.md#const-declarations)
  * [`let` declarations and
    assignments](./declarations.md#let-declarations-and-assignments)
* [Guards](./guards.md)
  * [Where a guard is written](./guards.md#where-a-guard-is-written)
  * [Guard checks](./guards.md#guard-checks)
  * [Names in a guard](./guards.md#names-in-a-guard)
  * [When a guard is evaluated](./guards.md#when-a-guard-is-evaluated)
  * [Where guards come from](./guards.md#where-guards-come-from)
  * [Guards and type predicates](./guards.md#guards-and-type-predicates)
  * [Guards and proof](./guards.md#guards-and-proof)
* [Blocks and control flow](./blocks.md)
  * [Blocks](./blocks.md#blocks)
  * [Keyword forms](./blocks.md#keyword-forms)
  * [`if`](./blocks.md#if)
  * [Named blocks and `break`](./blocks.md#named-blocks-and-break)
  * [`while`](./blocks.md#while)
* [Errors as values: `try` and `throw`](./try-and-throw.md)
* [Functions](./functions.md)
  * [Keyword arguments](./functions.md#keyword-arguments)
* [Classes](./classes.md)
  * [Class expressions](./classes.md#class-expressions)
  * [Instance variables](./classes.md#instance-variables)
  * [The constructor](./classes.md#the-constructor)
  * [Methods](./classes.md#methods)
  * [Helper functions](./classes.md#helper-functions)
  * [Static members](./classes.md#static-members)
  * [The class as an object](./classes.md#the-class-as-an-object)
* [Initialization](./initialization.md)
  * [Instance initialization](./initialization.md#instance-initialization)
  * [Class initialization](./initialization.md#class-initialization)
* [Doc comments](./doc-comments.md)
* [Expressions](./expressions.md)
  * [Getter calls, method calls, bracket forms, and
    calls](./expressions.md#getter-calls-method-calls-bracket-forms-and-calls)
  * [Construction: `new`](./expressions.md#construction-new)
  * [Examples](./expressions.md#examples)
* [Operators](./operators.md)
  * [The `void` wrangler](./operators.md#the-void-wrangler)
  * [The `?` operator](./operators.md#the--operator)
  * [Comparison operators](./operators.md#comparison-operators)
  * [Arithmetic operators](./operators.md#arithmetic-operators)
  * [Boolean operators](./operators.md#boolean-operators)
  * [The conditional operator](./operators.md#the-conditional-operator)
  * [Bitwise operators](./operators.md#bitwise-operators)
  * [The coercion operator `as`](./operators.md#the-coercion-operator-as)
  * [The instance-test operator
    `instanceof`](./operators.md#the-instance-test-operator-instanceof)
  * [Prefix operators](./operators.md#prefix-operators)
  * [Operator clusters](./operators.md#operator-clusters)
* [Templates](./templates.md)
* [How Flan extends FVAL1](./fval1-extensions.md)
* [Evaluation](./evaluation.md)
  * [Producing `void`](./evaluation.md#producing-void)
  * [Errors](./evaluation.md#errors)
* [What a program is given](./grant.md)
  * [The grant](./grant.md#the-grant)
  * [The built-in objects](./grant.md#the-built-in-objects)
  * [`args`, `argv`, and `env`](./grant.md#args-argv-and-env)
* [Vats](./vats.md)
  * [Making a vat](./vats.md#making-a-vat)
  * [What crosses](./vats.md#what-crosses)
  * [Determinism](./vats.md#determinism)
* [Grammar](./grammar.md)
  * [Reserved words](./grammar.md#reserved-words)
  * [Productions](./grammar.md#productions)

Beside the specification, these pages cover what Flan's programs are as
data, its error messages, how to write it, and how it differs from
JavaScript and TypeScript:

* [Flan AST types](./ast/README.md)
* [Desugaring](./desugaring.md)
* [Errors of the formats and Flan](./errors.md)
* [Flan code style](./style.md)
* [Differences from JavaScript and
  TypeScript](./differences-from-javascript.md)

## References

Flan takes design direction and inspiration from a number of languages, among
them CoffeeScript, Erlang, Haskell, Java, JavaScript, Perl, Python, Scheme,
Smalltalk, Swift, and TypeScript.

More than an inspiration, the [E language](http://www.erights.org/) and the
object-capability model it embodies, as set out in Mark S. Miller's PhD thesis,
[_Robust Composition: Towards a Unified Approach to Access Control and
Concurrency
Control_](https://papers.agoric.com/papers/robust-composition/abstract/) (Johns
Hopkins University, 2006), are the foundation of Flan and the runtime around it.
The [motto](#the-motto) comes from the same community: the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project's
[`1-fabric-values.md`](../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#extra-enumerable-properties)
credits it to Miller.

Flan is this project's own design; no outside specification applies beyond the
FVAL1 syntax of its literals. Its definition of forms as method calls, and two
of its operators, have precedents in other languages:

* Smalltalk-80, where an operator is a message sent to its left operand (a
  binary message, `origin + offset`), access is a message too (`frame center`,
  `list at: index put: element`), and control structures are messages whose
  receivers or arguments are blocks (`ifTrue:ifFalse:`, `whileTrue:`): the
  precedent for Flan's
  [transformations](./desugaring.md) of
  the getter call, the operator forms, and the prefix operators into method
  calls. See "The Smalltalk-80 System" (the Xerox Learning Research Group,
  _BYTE_ 6(8), August 1981, pages 36 and 46) and, on the principle, Daniel
  H. H. Ingalls's "Design Principles Behind Smalltalk" (the same issue, page
  286; [text](https://www.cs.virginia.edu/~evans/cs655/readings/smalltalk.html)),
  in the issue's [archive](https://archive.org/details/byte-magazine-1981-08).
  In Smalltalk the operator is itself the message's selector, where a Flan
  form is defined as a call of a method with a name of its own (`op []`,
  `get name`); and Flan's comparison operators are calls of functions of the
  intrinsics object, not of a method of an operand.
* ECMA-262 (ECMAScript), section 13.13,
  [Binary Logical Operators](https://tc39.es/ecma262/#sec-binary-logical-operators):
  the operator `??`, whose right operand is evaluated only when it is needed,
  and which the grammar keeps from being mixed with `&&` or `||` without
  parentheses. ECMAScript's `??` yields its right operand for `null` and
  `undefined`; a `void` wrangler yields its alternative only for `void`.
* Perl's [`<=>`](https://perldoc.perl.org/perlop#Equality-Operators)
  (`perlop`, "Equality Operators"): the spelling of the trinary and
  quaternary compare operators. Perl's `<=>` returns `undef` when an operand
  is a NaN, and `<`, `<=`, `>`, and `>=` are then false, as the quaternary
  compare produces `void` for an unordered pair.
* E's [`escape` expression](http://www.erights.org/elang/blocks/escapeExpr.html)
  (erights.org, "The 'escape' Expression"), <code>escape <i>hatch</i> {
  <i>body</i> }</code>: the form and meaning of Flan's [named
  blocks](./blocks.md#named-blocks-and-break). Each is a body with an
  escape-hatch function bound for it. A call of the function exits the body with
  a value, and otherwise the body completes normally. Exits such as `return`,
  `break`, and `continue` are all made from this one primitive. Flan's form is
  written <code>block <i>name</i> { ... }</code>. In E the hatch is the plain
  name, called as a function; in Flan it is invoked as <code>break <i>name</i>
  <i>value</i></code>, so that it does not look like a call, and <code>breaker
  <i>name</i></code> names it.
