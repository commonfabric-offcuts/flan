Grammar
=======

The syntax, in the [notation](../formats/fval1/README.md#notation) of the FVAL1
chapter. The AST that each form parses to is given on the [Flan AST
types](./ast/from-text.md) page. `identifier`,
[`string`](../../src/flan-system/skeletons/core/base/String.flan#flan-syntax),
[`int`](../../src/flan-system/skeletons/core/base/Int.flan#flan-syntax), and
`value` are those of FVAL1's [grammar](../formats/fval1/README.md#grammar), and
`literal` is any `value`, except that within it the productions below from
`array` on are Flan's own, in place of FVAL1's: `array`, an array's `element`,
`hole`, and `indexed` entry, a record's `property`, `pickle`, `formPayload`,
`message`, `hash`, `quant`, and `char`, and `tag`, which in Flan is the tag of a
pickle and of a hash and a `quant`'s unit, in place of FVAL1's `typeTag` and
`tag`. An `element`, a `hole`'s count, and a `property`'s value take an
`expression`, which the `,` or the closing bracket after it ends; a `property`'s
key and a `pickle`'s tag take a `part`, a parenthesized expression; `property`
also takes `"delete"` as its value, a `delete` entry; `element` and `property`
each also take a `spread`; and `formPayload`, a pickle's payload, takes an
`expression` between its parentheses.

What Flan adds to each type's literal, and what each of its positions takes, is
on the type's page, under "Flan syntax":
[`array`](../../src/flan-system/skeletons/core/base/Array.flan#flan-syntax),
[`blob`](../../src/flan-system/skeletons/core/base/Blob.flan#flan-syntax),
[`boolean`](../../src/flan-system/skeletons/core/base/Boolean.flan#flan-syntax),
[`char`](../../src/flan-system/skeletons/core/base/Char.flan#flan-syntax),
[`float`](../../src/flan-system/skeletons/core/base/Float.flan#flan-syntax),
[`hash`](../../src/flan-system/skeletons/core/base/Hash.flan#flan-syntax),
[`int`](../../src/flan-system/skeletons/core/base/Int.flan#flan-syntax),
[`message`](../../src/flan-system/skeletons/core/base/Message.flan#flan-syntax),
[`null`](../../src/flan-system/skeletons/core/base/Null.flan#flan-syntax),
[`pickle`](../../src/flan-system/skeletons/core/base/Pickle.flan#flan-syntax),
[`quant`](../../src/flan-system/skeletons/core/base/Quant.flan#flan-syntax),
[`record`](../../src/flan-system/skeletons/core/base/Record.flan#flan-syntax),
[`string`](../../src/flan-system/skeletons/core/base/String.flan#flan-syntax),
[`symbol`](../../src/flan-system/skeletons/core/base/Symbol.flan#flan-syntax),
and
[`undefined`](../../src/flan-system/skeletons/core/base/Undefined.flan#flan-syntax).

## Reserved words

A program cannot use a reserved word as the identifier which names a variable,
an argument, a function, a class, a block, or an import's binding, each of which
is a `name` (below). A reserved word where a `name` is required is a syntax
error (``Cannot declare `<word>`: it is a reserved word.`` where the name would
be declared, ``Cannot use `<word>` as a name: it is a reserved word.`` where it
would refer to something, and the like); a name of any text at all, a reserved
word included, can still be written
[<code>#ident("<i>name</i>")</code>](./expressions.md#expressions). A
`memberName`, which names a method or a keyword and not a variable, may be
a reserved word (`x.class`, `public if()`, `f(if: 1)`). This table is the
one list of them; the implementation's list is checked against it.

| Kind | Words |
|---|---|
| Values | `true`, `false`, `null`, `undefined`, `infinity`, `nan`, `void`, `hole`, `delete` |
| Statements and keyword forms | `project`, `import`, `export`, `module`, `unused`, `const`, `let`, `if`, `else`, `block`, `breaker`, `while`, `break`, `continue`, `fn`, `return` |
| Errors as values | `try`, `catch`, `finally`, `throw` |
| Construction and classes | `new`, `class`, `final`, `public`, `static`, `this`, `extends`, `super` |
| Operator words | `as`, `instanceof` |

## Productions

```
topLevelProgram ::= (import ";")* statement (";" statement)* ";"?
                 | (import (";" import)* ";"?)?
module         ::= (moduleHead ";")* moduleStmt (";" moduleStmt)* ";"?
                 | (moduleHead (";" moduleHead)* ";"?)?
moduleHead     ::= import | moduleExport
moduleExport   ::= "export" "module" identifier
moduleStmt     ::= statement
                 | "export" ("const" boundName "=" expression
                   | functionStmt | classStmt)
project        ::= "project" record
import         ::= "import" "{" binding ("," binding)* "}" "from" source
                 | "import" name "from" source
binding        ::= name | memberName ":" name
source         ::= identifier ":" (identifier ("." identifier)*)?
statement      ::= declaration | assignment | functionStmt | classStmt
                 | "unused" (declaration | functionStmt | classStmt)
                 | expression
declaration    ::= "const" boundName "=" expression
                 | "let" boundName "=" expression
                 | "let" ("?" name | name "::" "?" name)
assignment     ::= name "=" (expression | "?" operand)
                 | name compoundOp expression
compoundOp     ::= "+=" | "-=" | "*=" | "/=" | "%=" | "**=" | "<<=" | ">>="
                 | "&=" | "^=" | "|="
functionStmt   ::= "fn" name "(" argDecls? ")" resultGuard? (block | "=>" result)
result         ::= expression | "?" operand
classStmt      ::= "final"? "class" name ("extends" postfixed)?
                   "{" (member (";" member)* ";"?)? "}"
classExpr      ::= "final"? "class" name? ("extends" postfixed)?
                   "{" (member (";" member)* ";"?)? "}"
member         ::= "const" boundName ("=" expression)?
                 | "let" boundName ("=" expression)?
                 | "constructor" "(" argDecls? ")" block
                 | "final"? "public" memberName "(" argDecls? ")" resultGuard?
                   (block | "=>" result)
                 | "fn" name "(" argDecls? ")" resultGuard? (block | "=>" result)
                 | "final"? "class" name ("extends" postfixed)?
                   "{" (member (";" member)* ";"?)? "}"
                 | "static" "const" boundName ("=" expression)?
                 | "static" "let" boundName ("=" expression)?
                 | "static" "final"? "public" memberName "(" argDecls? ")"
                   resultGuard? (block | "=>" result)
                 | "static" "fn" name "(" argDecls? ")" resultGuard?
                   (block | "=>" result)
                 | "static" "final"? "class" name
                   ("extends" postfixed)? "{" (member (";" member)* ";"?)? "}"
                 | "static" block
                 | "unused" member
expression     ::= operatorExpr | operatorExpr "?" expression ":" expression
                 | guardCheck
                 | ifExpr | namedBlock | namedBreak | whileExpr | loopCall
                 | functionExpr | classExpr | tryExpr | throwExpr
operatorExpr   ::= operand | operand "??" operatorExpr | comparison | logical
                 | sum | bitwise | coercion
guardCheck     ::= postfixed guard
ifExpr         ::= "if" "(" expression ")" block ("else" (block | ifExpr))?
namedBlock     ::= "block" name block
namedBreak     ::= "break" name result?
whileExpr      ::= "while" "(" expression ")" block
loopCall       ::= "break" result? | "continue"
                 | "return" result?
functionExpr   ::= "fn" name? "(" argDecls? ")" resultGuard? (block | "=>" result)
tryExpr        ::= "try" block ("catch" ("(" "unused"? name ")")? block)?
                   ("finally" block)?
throwExpr      ::= "throw" (expression | "{" expression ("," keywordArg)* "}")
argDecls       ::= positionals ("," keywordArgDecl)* ("," keywordRestArgDecl)?
                 | keywordArgDecl ("," keywordArgDecl)*
                   ("," keywordRestArgDecl)?
                 | keywordRestArgDecl
keywordRestArgDecl ::= ("unused"? "..." ":" name | "..." ":" "-") restGuard?
positionals    ::= argDecl ("," argDecl)* ("," restArgDecl)?
                 | restArgDecl
restArgDecl    ::= ("unused"? "..." name | "..." "-") restGuard?
argDecl        ::= "unused"? boundName | boundNothing
keywordArgDecl ::= "unused"? memberName ":" boundName
                 | "unused"? ":" boundName
                 | memberName ":" boundNothing
boundName      ::= "?"? name | name guard
boundNothing   ::= "?"? "-" | "-" guard
guard          ::= "::" "?"? name
restGuard      ::= "::" name
resultGuard    ::= guard | "::" "void"
comparison     ::= operand comparisonOp operand
logical        ::= conjunct (("&&" | "||") conjunct)+
conjunct       ::= comparison | operand
comparisonOp   ::= ":==:" | ":!=:" | ":<:" | ":<=:" | ":>:" | ":>=:" | ":<=>:"
                 | "==" | "!=" | "<" | "<=" | ">" | ">=" | "<=>" | "instanceof"
sum            ::= product (("+" | "-") product)+ | product ("*" | "/" | "%") power
                 | postfixed "**" power
product        ::= power | product ("*" | "/" | "%") power
power          ::= operand | postfixed "**" power
bitwise        ::= bitOr
bitOr          ::= bitXor ("|" bitXor)*
bitXor         ::= bitAnd ("^" bitAnd)*
bitAnd         ::= shift ("&" shift)*
shift          ::= operand (("<<" | ">>") operand)*
coercion       ::= operand ("as" operand)+
operand        ::= prefixOp operand | postfixed | postfixed "?"
prefixOp       ::= "!" | "~" | "+" | "-"
postfixed      ::= primary
                 | newExpr
                 | postfixed "." memberName
                 | postfixed "." memberName "(" args? ")"
                 | postfixed "(" "*" expression ")"
                 | postfixed "[" key "]"
                 | postfixed "[" key? (".." | "..!") key "]"
                 | postfixed "[" key (".." | "..!") "]"
                 | postfixed "(" args? ")"
newExpr        ::= "new" (name | namespaceRef | "(" expression ")")
                   "(" args? ")"
primary        ::= name | namespaceRef | literal | template
                 | "(" expression ")" | block
                 | "breaker" name | "this" | sideRef | superRef
template       ::= "`" (templateText | templateHole)* "`"
                 | ticks ("$" "$"+)? lineBreak templateLine* indentation "-"? ticks
templateHole   ::= marker identifier? "{" (expression | "?" operand)
                   ("," keywordArg)* "}"
docComment     ::= dashes lineBreak docLine* indentation dashes
block          ::= "{" (statement ";")* ("=>" result ";"?)? "}"
name           ::= identifier | identForm
identForm      ::= "#" "ident" "(" string ")"
namespaceRef   ::= name "." memberName
sideRef        ::= "class" "." memberName ("(" args? ")")?
                 | "class" "(" "*" expression ")"
superRef       ::= "super" "(" args? ")"
                 | "super" "." memberName ("(" args? ")")?
key            ::= expression
memberName     ::= identifier | string
args           ::= arg ("," arg)* ("," keywordArg)*
                 | keywordArg ("," keywordArg)*
arg            ::= expression | spread | "?" operand
keywordArg     ::= (memberName | part) ":" (expression | "?" operand)
                 | ":" "?"? name
                 | "..." ":" expression

part           ::= "(" expression ")"
spread         ::= "..." expression
array          ::= "[" "]" | "[" element ("," element)* ("," indexed)* "]"
                 | "[" indexed ("," indexed)* "]"
element        ::= expression | hole | spread | "?" operand
hole           ::= "hole" | "hole" "*" expression
indexed        ::= (int | part) ":" (expression | "hole" | "?" operand)
property       ::= (recordKey | part) ":" (expression | "delete" | "?" operand)
                 | ":" "?"? name
                 | spread
pickle       ::= "#" (tag   | part) formPayload
formPayload    ::= "(" expression ")" | array | record
message        ::= "#." (memberName | part) "(" args? ")"
hash           ::= "#" base "[" tag ":" byteDigits "]"
                 | "#" "hash" "[" (tag | part) ":" expression "]"
quant          ::= "#" "quant" "(" (tag | part) ":" expression ")"
char           ::= "#" "char" "(" expression ")"
tag            ::= (component ".")* component ("@" version)? | string
```

What each form outside the core is defined as, the method or intrinsic it
calls, is on [desugaring](./desugaring.md).

An `expression` with a `?` is a
[conditional](./operators.md#the-conditional-operator), defined as an `if`,
whose test is an `operatorExpr` and whose other two parts are `expression`s,
which makes it bind loosest and join from the right. Neither of those two parts
can be a `guardCheck` without parentheses. A `guardCheck` is a whole
[`expression`](./operators.md#guard-checks-and-operators), and no `operand`. An
`operatorExpr` with a `??` is a [`void`
wrangler](./operators.md#the-void-wrangler), which is core syntax and has no
other form. A `?` after a `postfixed` is the conditional's when the token after
it can begin an `operand`, and otherwise the presence test of `postfixed "?"`;
`??` is one token, so a test of a test is written with a space or parentheses
(`a? ?`, `(a?)?`). An `operand` which begins with a `prefixOp` can't be the one
before a `comparisonOp`, an `as`, or a `??` without parentheses, and nor can a
presence test before a `??` (see [prefix
operators](./operators.md#prefix-operators) and [the `?`
operator](./operators.md#the--operator)). In each `"?" operand` (a `result`, an
`assignment`'s value, an `arg`, a `keywordArg`'s value, an `element`, an
`indexed` entry's value, a `property`'s value, or a `templateHole`'s), the
`operand` stands alone, so that a binary operator or a conditional there needs
parentheses; it is in a position which [accepts
`void`](./evaluation.md#producing-void). In a slice form, each
`key` ends at the `..`, `..!`, or `]` after it; `..` and `..!` are each one
token, and a number takes a `.` only where a digit directly follows it (see [the
slice
forms](./expressions.md#getter-calls-method-calls-bracket-forms-and-calls)). A
`comparison` has one [comparison operator](./operators.md#comparison-operators),
and none follows its second `operand` (but a [boolean
operator](./operators.md#boolean-operators) may, making the comparison a
`conjunct`); `instanceof` is one of the comparison operators. A `logical` has at
least one `&&` or `||`, `&&` binding tighter, each joining from the left; `&&`
and `||` are each one token. Each `comparisonOp` and `prefixOp` is one token,
and a `!` directly followed by `=` is the `comparisonOp` `!=`. A `sum` has at
least one [arithmetic operator](./operators.md#arithmetic-operators), whose
operators of one level join from the left, but for `**`, which joins from the
right; the `postfixed` before a `**` is not a number written with a sign, and
`**` is one token. A `bitwise` has at least one [bitwise
operator](./operators.md#bitwise-operators) (so it is not a lone `operand`),
each level joining from the left; `<<`, `>>`, `&`, `^`, and `|` are each one
token, the longest that matches (`&&` and `||` before `&` and `|`, `<<` before
`<=` and `<`, `>>` before `>=` and `>`, and a `compoundOp` before the operator
it begins with). A `coercion` has at least one `as`, each joining from the left.
`as` and `instanceof` are reserved words, and no `operand`. A `+` or `-`
directly after the end of an `operand` is the binary operator; otherwise,
directly before a digit or the word `infinity` or `nan`, it is the sign of a
number, part of its token, and not a `prefixOp`. A `key` ends at the `]` after
it, and each `arg` at the `,` or the `)` after it. A `*` after a call's `(`
begins the [application of a
message](../../src/flan-system/skeletons/core/base/Message.flan#applying-a-message),
whose message is the call's only argument; no other `args` (a method call's, a
`new`'s, a `superRef`'s, or a message's) take one. An `arg` which begins with a
`part` followed by a `:` is a `keywordArg`. Here `recordKey`, `component`,
`version`, `base`, and `byteDigits` are FVAL1's, and so is `record`, made of the
`property` above. An `indexed` entry's `int` is an `int` literal that is not
negative. As in FVAL1, a pickle's tag, a `base`, and the words `quant`, `hash`,
and `char` immediately follow the `#`. A hole's count which is an `int` literal
by itself is a literal count. A message's `.` immediately follows its `#`, and
its `memberName` or `part` the `.`; a `#` followed by `..` begins no message. A
message is never a value, but a computed value, whatever its arguments. Which
`literal`s are values and which are computed values is as the
[expressions](./expressions.md#expressions) section states.

A `guard` follows a name, a function's result, or an expression, and gives it a
[guard](./guards.md), which is a `name`, and never `void`. Its `?`, which
applies to the whole of the guard after it, [allows
`void`](./guards.md#guards-which-allow-void); so does the `?` of a `boundName`
or a `boundNothing` which has no `guard`. A `boundName` is what an
[argument](./functions.md#argument-guards), a
[`const`](./declarations.md#const-declarations) or
[`let`](./declarations.md#let-declarations-and-assignments) declaration, or a
[class member](./classes.md#instance-variables) (`const` or `let`, instance or
static) binds, and in all but an argument its `guard` is on the same line as the
name and any `=`. A `restGuard` is the `guard` of a rest argument, which is
never `void`. A `resultGuard` gives a function, method, or helper function its
[result guard](./functions.md#result-guards) (a `constructor` takes none; a `::
void` function takes a `block` body with no result expression and no `return`
with a value, not `=>`). `::` is one token, tried ahead of `:`.

A `template` is one form, its text read character by character as
[templates](./templates.md#templates) states, not as tokens: a `templateText` is
a run of
characters other than a `$` which begins a `templateHole` (one before a
`{`, or before an `identifier` and a `{`, the hole's directive), with `$$`
standing for one `$` (but see `marker`),
and other than a backtick, a line break, and a control character other
than tab; a `marker` is `$`, or a multi-line template's declared hole
marker (its run of `$` after the opening `ticks`), with which `$$` stands
for itself and `$` before a `marker` is literal; `ticks` is a run of three
or more backticks, the opening and closing runs being of one length, the
opening run (and its marker) ending its line; a
`templateLine` is a content line, of `templateText` and `templateHole`s,
with its line break; and `indentation` is spaces and tabs. In a
`templateHole`, a line break is whitespace. A directive is a plain
`identifier`, not a `name` or a `memberName`: it is one of a fixed set of
words, read character by character with the template's text, where a
`#` or a `"` after a `$` is literal text.

A `docComment` is one token, read character by character as
[doc comments](./doc-comments.md#doc-comments) states: `dashes` is a run of
three or more
`-`, the opening and closing runs being of one length, the opening run
ending its line; and a `docLine` is a content line, of any characters but a
line break and a control character other than tab, with its line break. A
`---` is always a `docComment`'s opening, never `prefixOp`s or a sign. A
`docComment` may stand before a `member`, but a `static block`; before a
statement which is a
`declaration`, a `functionStmt`, or a `classStmt`, `unused` or not, or a
`moduleStmt` with `export`, at the top of a program or in a `block`; and
first in a program, with a blank line after it. It
stands with nothing but whitespace between it and what follows it, and no
blank line but the one after a program's first. A function's doc comment
may end with its arguments' and result's section, which
[doc comments](./doc-comments.md#arguments-and-result) states, and which the
parse reads from the `docComment`'s text.

In a `topLevelProgram` and in a `block`, a line break outside every unclosed
delimiter and every comment ends the statement it follows and stands for a
`;` (see [top-level programs](./programs.md#top-level-programs)); every other
line break is
whitespace. An `import` comes only at the top of a program: first in a
`topLevelProgram`, or first in a block without braces, as `flan` runs one
(see [imports](./imports.md#imports)), never in a `block`; `import` is a
reserved word. A `project` comes only in such a block without braces, at most
once, before any `import`, and is ended as a `statement` is; its `record` is a
literal of a certain form (see [declaring a
project](./imports.md#declaring-a-project)); `project` is a reserved word. A
`module` is a [module's](./imports.md#modules) text, and the only place an
`export` comes before a statement, at its top level; `export` is a reserved
word. In a `binding`, the `name` is the name bound, and the `memberName` before
it, or with none the `name`'s text, is the key of the source's binding; a
namespace import's `name` is the namespace's name. A `namespaceRef` is a
`name` which names a namespace import (one no declaration in a scope inside
the program's hides), and such a `name` is only ever the start of a
`namespaceRef`: its `.` and `memberName` are part of the reference, and not
a `postfixed` form. A `source`'s `identifier`s, its `:`, and each `.` are written with
nothing between them, so that a `source` with no path ends at its `:`. A
`source` names a scheme and a module, not anything in scope, so its
`identifier`s are plain ones, which may be reserved words, with no `identForm`
or `string` in their place. One whose scheme is `project`, `module`, or `this`
has a path.
A `block`'s last statement may omit its `;`. Whether a `{` begins a `block` or a
`record` is as the [blocks](./blocks.md#blocks) section states, except in the
[keyword forms](./blocks.md#keyword-forms) (an `ifExpr`, a `namedBlock`,
a `whileExpr`, a `functionExpr`, a `tryExpr`), where each `{` begins a `block`,
and after `throw`, where a `{` begins the braced form; the line breaks which
end a statement end those forms too, so their `{`s, a `functionExpr`'s
`resultGuard` and `=>`, and an `else`, a `catch`, and a `finally` are on the
line of what comes before them. Each keyword form (those five, a `classExpr`, a
`throwExpr`, a `namedBreak`, and a `loopCall`) is a whole `expression`, not an
`operand`: in parentheses, it is a `primary`. A
`break` followed by a `name` that names a `namedBlock` around it (its
`block`, or one further out, a `functionExpr`
in between included) is a `namedBreak`, and otherwise a `loopCall`. No
variable has the name of a `namedBlock` where both are in scope, so the
reading is never in doubt. The `expression` of a
`namedBreak` follows its `name` directly, and a `loopCall`'s follows
the word directly (so `break k (x)` and `break k -1` give a value to the
block `k`); a line break that ends a statement, or a `;`, `}`, `)`, `]`,
`,`, or `:` there, ends the form with none. The word `void`
there is an ordinary `expression`, which produces `void` (an error as a
value, unless marked with `?`). A `loopCall`
that is a `break` or `continue` is inside a `whileExpr`'s condition or
block, with no `functionExpr` in between (its scope stops at a function's
boundary), and `continue` has no `expression`. One that is a `return` is inside
the body of a `functionExpr`, a `constructor`, or a `static block`; if the
innermost of those around it is a `constructor` or a `static block`, the
`return` has no `expression`. No two of a `functionExpr`'s argument
declarations bind the same name (a `keywordRestArgDecl` included), no two of
its `keywordArgDecl`s have the same keyword (the `memberName`, or the `name` in
the shorthand), and its optional arguments (each an `argDecl` with a `?`) come
after its required ones; the same goes for a
`functionStmt`, which is a statement that is a named `functionExpr` and
nothing else (with nothing after it in the statement, and not in
parentheses), and is that rather than an `expression`; and likewise a
`classStmt`, a statement that is a named `classExpr` and nothing else.
Every position that declares a name or refers to one by itself takes a
`name`, and every position that names a method or a keyword takes a
`memberName`; no position takes a bare `identifier` in their place, but a
`source` and a `templateHole`'s directive (see each). A `name` which is an
`identifier` is not a [reserved word](#reserved-words), wherever it is.
A `primary` which is `this` is in a `classStmt`'s
`constructor`, `public`, or `fn` member, or in any `static` member (a
`functionExpr` in between included), and nowhere else; so is a `superRef`,
whose `classStmt` has an `extends` (which of its code may make which
`superRef` is among the rules checked of the parsed `classStmt`). A
`classStmt`'s `extends` is followed by a `postfixed`, which its `{` ends.
The `block` of a `constructor` or of a `static block` member ends with no `=>`.
A `sideRef` is in a `classStmt`'s body, and a statement which begins with one is
an expression statement, not a `classStmt`; it is the getter call or, with arguments,
the method call that `postfixed "." memberName` (`"(" args? ")"`)
is, and no `=` follows it. Which of the class's code it may be in, and what
its `memberName` may reach (a method of the class object, or a static variable or
static helper function, of the nearest `classStmt` around it), are among
the rules checked of the parsed `classStmt`. A `classStmt` stands where a `functionStmt`
may; its `member`s are each on a line of their own or ended by a `;`
(their line breaks end them as a statement's do, a member whose body is a
`block` included, so a `member` after a `}` on the same line, with no `;`,
is a syntax error), at most one is a `constructor`, at most one is a
`static block`, and a `constructor` member is the word `constructor`
directly followed by its `(`, which is not otherwise a reserved word. A
`member` after `unused` is a variable, a helper function (`fn`), or a
member class, `static` or not (see [unused
bindings](./declarations.md#unused-bindings)). The rules of
[classes](./classes.md) beyond these are checked of the parsed
`classStmt`. A `tryExpr` has a `catch`, a `finally`, or both. In a
`throwExpr`'s braced form, the `keywordArg`s are `cause` and `stack`, each at
most once, with no computed keyword (`part`) and no keyword spread.
In an `identForm`, the `ident` directly follows the `#`, and the
`string`'s text is the name, which may be any text, a reserved word
included.
A `statement` which begins with a `name` followed by an `=` or a
`compoundOp` is an `assignment`; an `=` or a `compoundOp` anywhere else is
a syntax error. A `compoundOp` is one token.

A `moduleExport` comes only among the `import`s, in any order with them, of a
`module` or of such a block without braces as a `project` does (see [exporting a
module](./imports.md#exporting-a-module)). It is ended as a `statement` is. Its
`identifier` may be a reserved word, as a `source`'s may. `module` is a reserved
word.
