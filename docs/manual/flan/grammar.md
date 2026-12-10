Grammar
=======

The syntax, in the [notation](../formats/fval1/README.md#notation) of the
FVAL1 chapter. The AST that each form parses to is given on the
[Flan AST types](./ast.md#from-text-to-nodes) page. `identifier`, `string`,
`int`, and `value` are those of
FVAL1's [grammar](../formats/fval1/README.md#grammar), and `literal` is any
`value`, except that within it the productions below from `array` on are
Flan's own, in place of FVAL1's: `array`, an array's `element`, `hole`, and
`indexed` entry, a record's
`property`, `pickle`, `formPayload`, `hash`, and `quant`, and `tag`, which in
Flan is the tag of a pickle and of a hash and a `quant`'s unit, in place of
FVAL1's `typeTag` and `tag`. An `element`, a `hole`'s count, and a
`property`'s value take an `expression`, which the `,` or the closing bracket
after it ends; a `property`'s key and a `pickle`'s tag take a `part`, a
parenthesized expression; `property` also takes `"delete"` as its value, a
`delete` entry; `element` and `property` each also take a `spread`; and
`formPayload`, a pickle's payload, takes an `expression` between its
parentheses.

## Reserved words

A reserved word names nothing a program names with an identifier: no
variable, parameter, function, class, keyword, or block. Written where a
name is wanted, one is a syntax error (``Cannot declare `<word>`: it is a
reserved word.``, and the like); a name of any text at all, a reserved word
included, can still be written
[<code>#ident("<i>name</i>")</code>](./expressions.md#expressions). This table
is the one list of them; the implementation's list is checked against it.

| Kind | Words |
|---|---|
| Values | `true`, `false`, `null`, `undefined`, `infinity`, `nan`, `void`, `hole`, `delete` |
| Statements and keyword forms | `import`, `const`, `let`, `if`, `else`, `block`, `breaker`, `while`, `break`, `continue`, `fn`, `return` |
| Errors as values | `try`, `catch`, `finally`, `throw` |
| Construction and classes | `new`, `class`, `final`, `public`, `static`, `this`, `extends`, `super` |
| Operator words | `as`, `instanceof` |

## Productions

```
topLevelProgram ::= (import ";")* statement (";" statement)* ";"?
import         ::= "import" "{" binding ("," binding)* ","? "}" "from" source
                 | "import" identifier "from" source
binding        ::= identifier (":" identifier)?
source         ::= identifier ":" identifier?
statement      ::= declaration | assignment | functionStmt | classStmt
                 | expression | "?" operand
declaration    ::= ("const" | "let") "?"? variable "=" expression
                 | "let" "?" variable
assignment     ::= variable "=" (expression | "?" operand)
                 | variable compoundOp expression
compoundOp     ::= "+=" | "-=" | "*=" | "/=" | "%=" | "**=" | "<<=" | ">>="
                 | "&=" | "^=" | "|="
functionStmt   ::= "fn" identifier "(" params? ")" (block | "=>" result)
result         ::= expression | "?" operand
classStmt      ::= "final"? "class" identifier ("extends" postfixed)?
                   "{" (member (";" member)* ";"?)? "}"
classExpr      ::= "final"? "class" identifier? ("extends" postfixed)?
                   "{" (member (";" member)* ";"?)? "}"
member         ::= ("const" | "let") "?"? identifier ("=" expression)?
                 | "constructor" "(" params? ")" block
                 | "final"? "public" name "(" params? ")"
                   (block | "=>" result)
                 | "fn" identifier "(" params? ")" (block | "=>" result)
                 | "final"? "class" identifier ("extends" postfixed)?
                   "{" (member (";" member)* ";"?)? "}"
                 | "static" ("const" | "let") "?"? identifier
                   ("=" expression)?
                 | "static" "final"? "public" name "(" params? ")"
                   (block | "=>" result)
                 | "static" "fn" identifier "(" params? ")"
                   (block | "=>" result)
                 | "static" "final"? "class" identifier
                   ("extends" postfixed)? "{" (member (";" member)* ";"?)? "}"
                 | "static" block
expression     ::= operatorExpr | operatorExpr "?" expression ":" expression
                 | ifExpr | namedBlock | namedBreak | whileExpr | loopCall
                 | functionExpr | classExpr | tryExpr | throwExpr
operatorExpr   ::= operand | operand "??" operatorExpr | comparison | logical
                 | sum | bitwise | coercion | instanceTest
ifExpr         ::= "if" "(" expression ")" block ("else" (block | ifExpr))?
namedBlock     ::= "block" identifier block
namedBreak     ::= "break" identifier result?
whileExpr      ::= "while" "(" expression ")" block
loopCall       ::= "break" result? | "continue"
                 | "return" result?
functionExpr   ::= "fn" identifier? "(" params? ")" (block | "=>" result)
tryExpr        ::= "try" block ("catch" ("(" identifier ")")? block)?
                   ("finally" block)?
throwExpr      ::= "throw" (expression | "{" expression ("," keywordArg)* "}")
params         ::= positionals ("," keywordParam)* ("," keywordRest)?
                 | keywordParam ("," keywordParam)* ("," keywordRest)?
                 | keywordRest
keywordRest    ::= "..." ":" identifier
positionals    ::= param ("," param)* ("," "..." identifier)?
                 | "..." identifier
param          ::= "?"? identifier
keywordParam   ::= identifier ":" "?"? identifier
                 | ":" "?"? identifier
comparison     ::= operand comparisonOp operand
logical        ::= conjunct (("&&" | "||") conjunct)+
conjunct       ::= comparison | instanceTest | operand
comparisonOp   ::= ":==:" | ":!=:" | ":<:" | ":<=:" | ":>:" | ":>=:" | ":<=>:"
                 | "==" | "!=" | "<" | "<=" | ">" | ">=" | "<=>"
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
instanceTest   ::= operand "instanceof" operand
operand        ::= prefixOp operand | postfixed | postfixed "?"
prefixOp       ::= "!" | "~" | "+" | "-"
postfixed      ::= primary
                 | newExpr
                 | postfixed "." name
                 | postfixed "." name "(" arguments? ")"
                 | postfixed "[" key "]"
                 | postfixed "[" key? (".." | "..!") key "]"
                 | postfixed "[" key (".." | "..!") "]"
                 | postfixed "(" arguments? ")"
newExpr        ::= "new" (variable | namespaceRef | "(" expression ")")
                   "(" arguments? ")"
primary        ::= variable | namespaceRef | literal | template
                 | "(" expression ")" | block
                 | "breaker" identifier | "this" | sideRef | superRef
template       ::= "`" (templateText | templateHole)* "`"
                 | ticks ("$" "$"+)? lineBreak templateLine* indentation "-"? ticks
templateHole   ::= marker identifier? "{" (expression | "?" operand)
                   ("," keywordArg)* "}"
docComment     ::= dashes lineBreak docLine* indentation dashes
block          ::= "{" (statement ";")* ("=>" result ";"?)? "}"
variable       ::= identifier | "#" "ident" "(" string ")"
namespaceRef   ::= variable "." name
sideRef        ::= "class" "." name ("(" arguments? ")")?
superRef       ::= "super" "(" arguments? ")"
                 | "super" "." name ("(" arguments? ")")?
key            ::= expression
name           ::= identifier | string
arguments      ::= argument ("," argument)* ("," keywordArg)*
                 | keywordArg ("," keywordArg)*
argument       ::= expression | spread | "?" operand
keywordArg     ::= identifier ":" (expression | "?" operand)
                 | ":" "?"? identifier
                 | "..." ":" expression

part           ::= "(" expression ")"
spread         ::= "..." expression
array          ::= "[" "]" | "[" element ("," element)* ("," indexed)* "]"
                 | "[" indexed ("," indexed)* "]"
element        ::= expression | hole | spread | "?" operand
hole           ::= "hole" | "hole" "*" expression
indexed        ::= (int | part) ":" (expression | "hole" | "?" operand)
property       ::= (recordKey | part) ":" (expression | "delete" | "?" operand)
                 | spread
pickle       ::= "#" (tag   | part) formPayload
formPayload    ::= "(" expression ")" | array | record
hash           ::= "#" base "[" tag ":" byteDigits "]"
quant          ::= "#" "quant" "[" tag ":" number "]"
tag            ::= (component ".")* component ("@" version)? | string
```

What each form outside the core is defined as, the method or intrinsic it
calls, is on [desugaring](./desugaring.md).

An `expression` with a `?` is a
[conditional](./operators.md#the-conditional-operator), defined as an `if`,
whose test is
an `operatorExpr` and whose other two parts are `expression`s, which makes
it bind loosest and join from the right. An `operatorExpr` with a `??` is a
[`void` wrangler](./operators.md#the-void-wrangler), which is core syntax and
has no other
form. A `?` after a `postfixed` is the conditional's when the token after
it can begin an `operand`, and otherwise the presence test of
`postfixed "?"`; `??` is one token, so a test of a test is written with a
space or parentheses (`a? ?`, `(a?)?`). In each `"?" operand` (a
`statement`, a `result`, an `argument`, an `element`, or a `property`'s
value), the `operand` stands alone, so that a binary operator or a
conditional there needs parentheses; it is in a position which
[accepts `void`](./evaluation.md#producing-void), and which of `op []` and `op
?[]` a
`postfixed "[" key "]"` calls is as that section states. In a slice form,
each `key` ends at the `..`, `..!`, or `]` after it; `..` and `..!` are
each one token, and a number does not take a `.` which another `.`
directly follows (see [the slice
forms](./expressions.md#getter-calls-method-calls-bracket-forms-and-calls)).
A `comparison` has one
[comparison operator](./operators.md#comparison-operators), and none follows its
second
`operand` (but a [boolean operator](./operators.md#boolean-operators) may,
making the
comparison a `conjunct`). An `instanceTest` has one `instanceof`, and,
as for a `comparison`, no operator but a boolean one follows its second
`operand`. A `logical` has at least one `&&` or `||`, `&&`
binding tighter, each joining from the left; `&&` and `||` are each one
token. Each `comparisonOp` and `prefixOp` is one token, and a `!`
directly followed by `=` is the `comparisonOp` `!=`. A `sum` has at least
one [arithmetic operator](./operators.md#arithmetic-operators), whose operators
of one
level join from the left, but for `**`, which joins from the right; the
`postfixed` before a `**` is not a number written with a sign, and `**` is
one token. A `bitwise` has at least one
[bitwise operator](./operators.md#bitwise-operators) (so it is not a lone
`operand`),
each level joining from the left; `<<`, `>>`, `&`, `^`, and `|` are each
one token, the longest that matches (`&&` and `||` before `&` and `|`,
`<<` before `<=` and `<`, `>>` before `>=` and `>`, and a `compoundOp`
before the operator it begins with). A `coercion` has at
least one `as`, each joining from the left. A `coercion` and an
`instanceTest` are the [class-operand
cluster](./operators.md#operator-clusters)'s forms; `as` and `instanceof`
are reserved words, and no `operand`. A `+` or `-` directly
after the end of an `operand`
is the binary operator; otherwise, directly before a digit, a `.` and a
digit, or the word `infinity` or `nan`, it is the sign of a number, part of
its token, and not a `prefixOp`. A `key` ends at the `]`
after it, and each `argument` at the `,` or the `)` after it. Here `recordKey`,
`component`, `version`, `base`,
`byteDigits`, and `number` are FVAL1's, and so is `record`, made of the
`property` above. An `indexed` entry's `int` is an `int` literal that is not
negative. As in FVAL1, a pickle's tag, a
`base`, and the word `quant` immediately follow the `#`. A hole's count which
is an `int` literal by itself is a literal count. Which `literal`s are values
and which are
computed values is as the [expressions](./expressions.md#expressions) section
states.

A `template` is one form, its text read character by character as
[templates](./templates.md#templates) states, not as tokens: a `templateText` is
a run of
characters other than a `$` which begins a `templateHole` (one before a
`{`, or before an `identifier` and a `{`), with `$$` standing for one `$` (but
see `marker`),
and other than a backtick, a line break, and a control character other
than tab; a `marker` is `$`, or a multi-line template's declared hole
marker (its run of `$` after the opening `ticks`), with which `$$` stands
for itself and `$` before a `marker` is literal; `ticks` is a run of three
or more backticks, the opening and closing runs being of one length, the
opening run (and its marker) ending its line; a
`templateLine` is a content line, of `templateText` and `templateHole`s,
with its line break; and `indentation` is spaces and tabs. In a
`templateHole`, a line break is whitespace.

A `docComment` is one token, read character by character as
[doc comments](./doc-comments.md#doc-comments) states: `dashes` is a run of
three or more
`-`, the opening and closing runs being of one length, the opening run
ending its line; and a `docLine` is a content line, of any characters but a
line break and a control character other than tab, with its line break. A
`---` is always a `docComment`'s opening, never `prefixOp`s or a sign. A
`docComment` may stand before a `param`, a `keywordParam`, and a
`keywordRest`; at the top of a program, before a `declaration` and a
`functionStmt`; and first in a program, with a blank line after it. It
stands with nothing but whitespace between it and what follows it, and no
blank line but the one after a program's first.

In a `topLevelProgram` and in a `block`, a line break outside every unclosed
delimiter and every comment ends the statement it follows and stands for a
`;` (see [top-level programs](./programs.md#top-level-programs)); every other
line break is
whitespace. An `import` comes only at the top of a program: first in a
`topLevelProgram`, or first in a block without braces, as `flan` runs one
(see [imports](./imports.md#imports)), never in a `block`; `import` is a
reserved word. In a
`binding`, the `identifier` after the `:`, or the only one, is the name
bound, which is not a reserved word; so is a namespace import's
`identifier`, the namespace's name. A `namespaceRef` is a `variable` which
names a namespace import (one no declaration in a scope inside the
program's hides), and such a `variable` is only ever the start of a
`namespaceRef`: its `.` and `name` are part of the reference, and not a
`postfixed` form. A `source`'s `identifier`s and its `:` are written with
nothing between them, so that a `source` with no path ends at its `:`. A
`block`'s last statement may omit its `;`. Whether a `{`
begins a `block` or a `record` is as the [blocks](./blocks.md#blocks) section
states,
except in the [keyword forms](./blocks.md#keyword-forms) (an `ifExpr`, a
`namedBlock`, a `whileExpr`, a `functionExpr`), where each `{` begins a
`block`; the line breaks which end a statement end those forms too, so their
`{`s, a `functionExpr`'s `=>`, and an `else` are on the line of what comes
before them. Each keyword form (those four, a `namedBreak`, and a
`loopCall`) is a whole `expression`, not an `operand`: in parentheses, it is
a `primary`. A `break` followed by an `identifier` that names a
`namedBlock` around it (its `block`, or one further out, a `functionExpr`
in between included) is a `namedBreak`, and otherwise a `loopCall`. No
variable has the name of a `namedBlock` where both are in scope, so the
reading is never in doubt. The `expression` of a
`namedBreak` follows its `identifier` directly, and a `loopCall`'s follows
the word directly (so `break k (x)` and `break k -1` give a value to the
block `k`); a line break that ends a statement, or a `;`, `}`, `)`, `]`,
`,`, or `:` there, ends the form with none. The word `void`
there is an ordinary `expression`, which produces `void` (an error as a
value, unless marked with `?`). The `identifier` after `block`, a
`namedBreak`'s `break`, or `breaker` is not a reserved word. A `loopCall`
that is a `break` or `continue` is inside a `whileExpr`'s condition or
block (a `functionExpr` in between included), one that is a `return` is
inside a `functionExpr`'s body, and `continue` has no `expression`. A
`functionExpr`'s
`identifier`s (its name, parameters, and keywords) are not reserved words,
no two of its parameters bind the same name (a `keywordRest` included), no
two `keywordParam`s have the same keyword (the first `identifier`, or the only
one in the
shorthand), and its optional parameters (each a `param` with a `?`) come
after its required ones; the same goes for a
`functionStmt`, which is a statement that is a named `functionExpr` and
nothing else (with nothing after it in the statement, and not in
parentheses), and is that rather than an `expression`; and likewise a
`classStmt`, a statement that is a named `classExpr` and nothing else.
A `variable` which is an `identifier` is not the word `const`, `let`, `if`,
`else`, `block`, `breaker`, `while`, `break`, `continue`, `fn`, `return`,
`try`, `catch`, `finally`, `throw`, `new`, `class`, `final`, `public`,
`static`, `this`, `extends`, or `super`, nor a
word the value syntax reserves, in an expression and as a `declaration`'s
name alike. A `primary` which is `this` is in a `classStmt`'s
`constructor`, `public`, or `fn` member, or in any `static` member (a
`functionExpr` in between included), and nowhere else; so is a `superRef`,
whose `classStmt` has an `extends` (which of its code may make which
`superRef` is among the rules checked of the parsed `classStmt`). A
`classStmt`'s `extends` is followed by a `postfixed`, which its `{` ends.
A `static block`
member has no `return` in it (but in a `functionExpr` in it). A `sideRef`
is in a `classStmt`'s body, and a statement which begins with one is an expression
statement, not a `classStmt`; it is the getter call or, with arguments,
the method call that `postfixed "." name` (`"(" arguments? ")"`) is, and
no `=` follows it. Which of the class's code it may be in, and what its
`name` may reach (a method of the class object, or a static variable or
static helper function, of the nearest `classStmt` around it), are among
the rules checked of the parsed `classStmt`. A `classStmt` stands where a `functionStmt`
may; its `member`s are each on a line of their own or ended by a `;`
(their line breaks end them as a statement's do), at most one is a
`constructor`, and a `constructor` member is the word `constructor`
directly followed by its `(`, which is not otherwise a reserved word. The
rules of [classes](./classes.md) beyond these are checked of the parsed
`classStmt`. A `tryExpr` has a `catch`, a `finally`, or both. In a
`throwExpr`'s braced form, the `keywordArg`s are `cause` and `stack`, each at
most once, and no keyword spread.
In the other form of a `variable`, the `ident` directly follows the `#`.
A `statement` which begins with a `variable` followed by an `=` or a
`compoundOp` is an `assignment`; an `=` or a `compoundOp` anywhere else is
a syntax error. A `compoundOp` is one token.
