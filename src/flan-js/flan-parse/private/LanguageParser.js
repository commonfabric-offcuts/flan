import {
  BaseFabricValue, FabricArray, FabricBoolean, FabricInt, FabricRecord,
  FabricString, FabricSymbol
} from '@this/data-model';
import { FlanSyntaxError } from '@this/error';
import {
  Arg, Block, Call, Class, ClassChecks, ClassRefs, ClassVar, FlanAst,
  FreeVariables, Function as FunctionNode, GuardCheck, If, Import, Intrinsics,
  IsVoid, Literal, Loop, MemberOrder, Message, ModuleExport, OptionalGuard,
  Program, Project, StaticRef, Super, SuperConstruct, Throw, Try,
  UniversalPrelude, UnusedBindings, VarDef, VarRef, VarSet, VoidGuard,
  VoidWrangler
} from '@this/flan-ast';
import { IdentifierUtil, ReservedWords } from '@this/text-syntax';

import { ArgRules } from '#p/ArgRules';
import { DocSection } from '#p/DocSection';
import { HoleArgRules } from '#p/HoleArgRules';
import { IndexedItem } from '#p/IndexedItem';
import { KeywordItem } from '#p/KeywordItem';
import { LanguageValueParser } from '#p/LanguageValueParser';
import { NodeBox } from '#p/NodeBox';
import { OpenDelimiters } from '#p/OpenDelimiters';
import { OptItem } from '#p/OptItem';
import { SpreadItem } from '#p/SpreadItem';
import { TemplateTokenizer } from '#p/TemplateTokenizer';
import { ThrowArgRules } from '#p/ThrowArgRules';

/** @typedef {import('@this/lexer').Token} Token */
/** @typedef {import('#p/SourceText').TextSpan} TextSpan */
/** @typedef {import('#p/WithoutItem').WithoutItem} WithoutItem */
/** @typedef {import('#p/DocCommentTokenizer').DocComment} DocComment */
/** @typedef {import('@this/flan-ast').Function} FlanFunction */
/**
 * @typedef {Parameters<typeof Project.notAllowedMessageOf>[0]} NotInProject
 *   A kind of program which cannot declare a project.
 */
/** @typedef {VarRef|OptionalGuard|VoidGuard} ResultGuard */
/**
 * @typedef {{ guard: ?VarRef, opt: boolean }} BindingGuard The guard of an
 *   argument or a declaration (`null` for none), and whether it may be bound
 *   to `void`.
 */
/**
 * @typedef {?ResultGuard['kind']|'constructor'|'staticBlock'} ResultKind
 *   The rule for what a function's body may give as its result: the kind of the
 *   function's result guard, or `null` for none; or `constructor` or
 *   `staticBlock`, for a class's constructor or static block, neither of which
 *   has a result guard. With a `varRef` (`:: Name`), the body must give a
 *   value. With a `voidGuard` (`:: void`), and in a constructor or static
 *   block, it must give none.
 */

/**
 * @typedef {{ used: boolean, resultKind: ResultKind }} ReturnUses
 *   Whether a function's body (or a static block) uses `return`, and the rule
 *   for what a `return` in it may give.
 */

/**
 * @typedef {Literal|VarRef|Call|Message|VoidWrangler|Intrinsics|Block|If
 *   |Loop|FlanFunction|Class|IsVoid|GuardCheck|Try|Throw|Super
 *   |SuperConstruct|StaticRef} FlanExpression
 * An expression node.
 */

/**
 * @typedef {FlanExpression|VarDef|VarSet|Class} FlanStatement A statement as
 * parsed: an expression (a function statement among them, a named `fn`
 * which {@link LanguageParser#isFunctionStatement} tells apart), a
 * declaration, an assignment, or a class statement.
 */

/**
 * @typedef {{ imports: Array<Import>, statements: Array<FlanStatement>,
 * exports: Array<string>, result: ?FlanExpression, resultOpt: boolean,
 * separated: boolean }} ParsedBody
 * What {@link LanguageParser#parseBlockBody} parses: the imports before the
 * statements (only at a program's top, which `FlanParser` makes the
 * program's), the statements, the names exported (only at a module's top;
 * see {@link LanguageParser#openModule}), the result (`null` if there is
 * none), whether the result is marked with `?` (`=> ?<operand>`), and
 * whether a `;` ended any of the statements or the result.
 */

/**
 * @typedef {{ node: FlanExpression, bare: boolean, start: ?number,
 * end: number }} ParsedExpression
 * What {@link LanguageParser#parseExpression} parses: the expression's node;
 * whether it is its `primary` as read, with nothing applied to it; and the
 * positions (as the stream counts them) where the expression's text starts
 * (`null` if not known) and ends.
 */

/**
 * @typedef {{ start: number, depth: number, assignments: Array<{
 * name: string, kind: ?string, depth: number, first: Token,
 * mark: ?Token }> }} ClassScope
 * The scope of a class's members, as its body is parsed: where the body
 * starts; how many scopes are around it; and the assignments in it which wait
 * for its end (see {@link LanguageParser#settleAssignments}), each with the
 * name it assigns, what declares it where it is written (as {@link
 * LanguageParser#declared} notes it) and the depth of the scope which does, and
 * its first token and the `?` after its `=`, if it has one.
 */

/**
 * Parser for Flan text: a top-level program or a block, and the statements
 * (expressions, declarations, and assignments) which are theirs, or one
 * expression alone. It is
 * Flan's value parser ({@link LanguageValueParser}), so that a literal can be
 * parsed as a value with the same tokenizer over the same stream, with Flan's
 * broad tag forms and its computed values; and it reads the expressions inside
 * a computed value, and those among arguments. An instance parses one text;
 * `FlanParser` is the entry point which makes one.
 */
export class LanguageParser extends LanguageValueParser {
  /**
   * @type {WeakSet<object>} The calls made for each `return`, `break`, and
   * `continue` with no value which a line break (or the end of the text) ended.
   */
  #lineEndedEscapes = new WeakSet();

  /**
   * @type {?TemplateTokenizer} Tokenizer for templates' literal text, made
   * for the first template read.
   */
  #templateTokenizer = null;

  /**
   * @type {Map<string, string>} The names declared so far by the statements
   * of the list or block being parsed (the innermost, for a block inside
   * another), or the arguments declared by the function whose `=>` body is
   * being parsed, each with what declares it: `const`, `let`, `let?` (a
   * `let ?`), `function` (a function statement, or a named function in its
   * own body), or `argument`.
   */
  #declared = new Map();

  /**
   * @type {?number} The position of the latest expression statement begun (see
   * {@link #checkStatementName}), or `null` for none.
   */
  #statementStart = null;

  /**
   * @type {?number} Where the run of function statements which the statements
   * just parsed end with starts, in the block being parsed; or `null` if they
   * end with none. The functions of a run are in scope in each other's code.
   */
  #runStart = null;

  /**
   * @type {Array<ClassScope>} The scopes of the members of the classes whose
   * bodies are being parsed, outermost first.
   */
  #classScopes = [];

  /**
   * @type {Array<{ error: FlanSyntaxError, classStart: ?number }>} The rules
   * found broken of those of a class which only its text can break, as the
   * nodes do not show it. The `classStart` is `null` until the class has been
   * parsed. See {@link #classProblems}.
   */
  #classProblems = [];

  /**
   * @type {Array<{ error: FlanSyntaxError, start: number }>} The uses of a
   * class's members before they are in scope, and where each is. See {@link
   * #classProblems}.
   */
  #orderProblems = [];

  /**
   * @type {Array<FlanSyntaxError>} The bindings found marked `unused` whose use
   * the nodes do not show as their own. See {@link #unusedProblems}.
   */
  #unusedProblems = [];

  /**
   * @type {?number} The position of the latest helper function or member class
   * begun in a class's body, likewise, or `null` for none.
   */
  #memberStart = null;

  /**
   * @type {Array<Map<string, string>>} The names declared by the scopes
   * around the one being parsed, outermost first, as {@link #declared} notes
   * them, so that an assignment can find what its name is (see
   * {@link #declarationOf}).
   */
  #outerScopes = [];

  /**
   * Whether an `import` may come next: from {@link #openImports} (which
   * the parse of a program calls first) until the program's first
   * statement which is not an import.
   *
   * @type {boolean}
   */
  #importsOpen = false;

  /**
   * Whether the declaration of a project may come next: from {@link
   * #openProject} until the program's first statement which is not one.
   *
   * @type {boolean}
   */
  #projectOpen = false;

  /**
   * The kind of program which the text is, if it is one which cannot declare a
   * project, or `null`; from {@link #openProject}.
   *
   * @type {?NotInProject}
   */
  #notInProject = null;

  /**
   * @type {boolean} Whether the text is a whole program's, and not a module's,
   * an entry's of a session, or a part of one.
   */
  #isProgram = false;

  /**
   * The project which the program declares, or `null` for none so far.
   *
   * @type {?Project}
   */
  #project = null;

  /**
   * The modules which the program exports, as far as the parse has read.
   *
   * @type {Array<ModuleExport>}
   */
  #moduleExports = [];

  /**
   * The span of the declaration of the project, or `null` for none so far.
   *
   * @type {?TextSpan}
   */
  #projectSpan = null;

  /**
   * Whether the text is a module's, whose top-level `const`, function, and
   * class statements may be exported, and which has no result; from {@link
   * #openModule}.
   *
   * @type {boolean}
   */
  #isModule = false;

  /**
   * The names the program binds inside its imports' scope, around its
   * statements (the value a top-level program runs against, `it` for
   * `fvi`), which an import may not bind, since they would hide it; from
   * {@link #openImports}.
   *
   * @type {ReadonlyArray<string>}
   */
  #boundInside = [];

  /**
   * The namespace imports in scope at the program's top (the program's own
   * and any it is given as a prelude; see {@link #openImports}), by name:
   * each one's source, and the bindings its references have made so far
   * (see {@link #namespaceRefOf}), in order of first reference.
   *
   * @type {Map<string, { source: string,
   *   bindings: Array<{ key: string, id: string }> }>}
   */
  #namespaces = new Map();

  /**
   * The names of the bindings which namespace references have made (see
   * {@link #namespaceRefOf}).
   *
   * @type {Set<string>}
   */
  #namespaceRefNames = new Set();

  /**
   * The last reference to a namespace's binding, if there is one: its node, and
   * the namespace's name and the binding's key.
   *
   * @type {?{ node: VarRef, namespace: string, key: string }}
   */
  #lastNamespaceRef = null;

  /**
   * The names which the binding of a namespace reference may not have, besides
   * those of others: those which are declared around the program, and those
   * which {@link #takenNamesElseNull} gave for an earlier parse of the text.
   *
   * @type {Set<string>}
   */
  #takenNames = new Set();

  /**
   * Where the last reference to each namespace starts, by the namespace's
   * name.
   *
   * @type {Map<string, number>}
   */
  #namespaceUses = new Map();

  /**
   * Whether the text is a prelude's, which has imports alone (see {@link
   * #openPrelude}).
   *
   * @type {boolean}
   */
  #isPrelude = false;

  /**
   * The declarations a prelude gives the program's top (see {@link
   * #openImports}), which the top's own scope starts with, so that the
   * program may not declare one of those names again.
   *
   * @type {Array<[string, string]>}
   */
  #preludeDeclared = [];

  /**
   * @type {WeakMap<Call, string>} The prefix operators' forms this parser
   * has made (see {@link #parsePrefixRest}) and not since put in
   * parentheses, each with its operator as written, so that
   * {@link #parseOperatorChain} can tell one which stands, with no
   * parentheses of its own, as an operand.
   */
  #prefixForms = new WeakMap();

  /**
   * @type {WeakMap<FlanExpression, Token>} Each form which ends the
   * expression it begins (an `if`, a `block`, a `while`, a `fn`, a `break`, a
   * `continue`, a `return`, a `throw`, or a `try`) parsed where it stands bare
   * (not in parentheses), with the token of its first word, already read.
   * Such a form is not an operand: nothing may follow it in the expression, and
   * no operator may take it as an operand, but in parentheses (see
   * {@link #parseOperand}). The token is kept rather than its word and
   * location, which an error works out from it only when one is made (see
   * {@link #bareWordOf}).
   */
  #bareForms = new WeakMap();

  /**
   * @type {WeakMap<FlanFunction|Class, { nameToken: Token, start: number,
   *   end: number }>}
   * Each named function and class this parser has made, with the token of
   * its name (from which a redeclaration's error works out the location,
   * only when one is made) and the positions (as the stream counts them)
   * where its text starts and ends, for when it turns out to be a function
   * or class statement (see {@link #statementOf}).
   */
  #namedFunctions = new WeakMap();

  /**
   * @type {WeakSet<FlanFunction|Class>} The function and class statements
   * this parser has parsed, which {@link #blockOf} makes a block's `funcs`.
   */
  #functionStatements = new WeakSet();

  /**
   * @type {Set<string>} The names the text has written as
   * `#ident("<name>")` so far: the only way a text can write a name the
   * parser makes up (each has a space in it), so the names a made-up one
   * avoids (see {@link #freshName}).
   */
  #identNames = new Set();

  /**
   * @type {number} How many forms which nest an expression of their own in
   * a list enclose the text being parsed: a block's body, a function's
   * body, the value of a `break` or a `return`, and a prefix operator's
   * operand. With {@link #statementNesting}, it tells an assignment
   * operator after an expression statement's own expression from one inside
   * an expression (see {@link #afterOperandError}).
   */
  #nesting = 0;

  /**
   * @type {number} The value of {@link #nesting} where the expression of
   * the expression statement being parsed is, or `-1` while none is.
   */
  #statementNesting = -1;

  /**
   * For each function (or static block) being parsed, innermost last,
   * whether its body (not counting the bodies of functions inside it) uses
   * `return`, and the kind of the function's result guard, if it has one. Empty
   * outside every function and static block, where a `return` is a syntax
   * error.
   *
   * @type {Array<ReturnUses>}
   */
  #returnUses = [];

  /**
   * The names of the `block`s around the point being parsed, outermost
   * first, across functions (a named `break` reaches out of a function).
   * A `break` followed by one of them breaks that block (see
   * {@link #parseLoopBreakRest}), and no variable in scope where one of them
   * is may have its name, nor a block the name of a variable in scope (see
   * {@link #checkNotBlockName}), so that the reading is never in doubt.
   *
   * @type {Array<string>}
   */
  #blockNames = [];

  /**
   * @type {boolean} Whether the text being parsed is in a class's body, where
   * `this`, `super`, and a class-side reference (`class.<name>`) may be
   * written. Which of the class's code may write `super(...)` or a class-side
   * reference, and what that may name, is `ClassChecks`'s.
   */
  #inClass = false;

  /**
   * Whether the doc comments' text is kept in the nodes made, as their `doc`
   * (see {@link #keepDocs}); either way, where each doc comment is is
   * checked.
   *
   * @type {boolean}
   */
  #keepDocs = false;

  /**
   * The text of the file's doc comment, a doc comment at the top of a
   * program with a blank line after it, or `null` for none (see
   * {@link #fileDoc}).
   *
   * @type {?string}
   */
  #fileDoc = null;

  /**
   * Whether nothing of a program's top has been read yet, so that a doc
   * comment there may be the file's.
   *
   * @type {boolean}
   */
  #atProgramStart = true;

  /**
   * Whether the text is an interactive REPL entry (see {@link #openRepl}),
   * where a plain top-level assignment `x = expr` to an undeclared name
   * declares `x` as a `let`.
   *
   * @type {boolean}
   */
  #replMode = false;

  // @defaultConstructor

  //
  // Instance members
  //

  /**
   * @returns {?string} The text of the file's doc comment, if the parse has
   * read one and the doc comments' text is kept (see {@link #keepDocs}), or
   * `null`.
   */
  get fileDoc() {
    return this.#keepDocs ? this.#fileDoc : null;
  }

  /**
   * The rules found broken of those of a class which only the class's text can
   * break. These rules are of a whole parsed class, as `ClassChecks`'s are, and
   * so are for whoever parses the text to look at once it has no other syntax
   * error. First come the uses of a member before it is in scope, in the order
   * of the text. Their `misreadClass` is `null`. Then come those about what a
   * class's initializers name, given its constructor's arguments, and which
   * variables those assign. The tree of a class with one of these is not what
   * its text was meant to be, and `misreadClass` is where that class starts.
   *
   * @type {ReadonlyArray<{ error: FlanSyntaxError, misreadClass: ?number }>}
   */
  get classProblems() {
    return [
      ...this.#orderProblems.sort((a, b) => a.start - b.start)
        .map(({ error }) => ({ error, misreadClass: null })),
      ...this.#classProblems.map(({ error, classStart }) =>
        ({ error, misreadClass: classStart }))
    ];
  }

  /**
   * @returns {ReadonlyArray<ModuleExport>} The modules which the program
   * exports, in order, as far as the parse has read.
   */
  get moduleExports() {
    return this.#moduleExports;
  }

  /**
   * @returns {?Project} The project which the program declares, as far as the
   * parse has read, or `null` for none.
   */
  get project() {
    return this.#project;
  }

  /**
   * @returns {?TextSpan} The span of the declaration of the project, or `null`
   * for none.
   */
  get projectSpan() {
    return this.#projectSpan;
  }

  /**
   * The constructors' arguments which are marked `unused` but assign an
   * instance variable, each as a syntax error at it. As `UnusedBindings`'s are,
   * this rule is for whoever parses the text to look at once it has no other
   * syntax error.
   *
   * @type {ReadonlyArray<FlanSyntaxError>}
   */
  get unusedProblems() {
    return this.#unusedProblems;
  }

  /**
   * Notes that the doc comments' text is to be kept in the nodes made: the
   * file's (see {@link #fileDoc}), a declaration's, and an argument's (from
   * its function's; see {@link #parseFunctionRest}), as their `doc`, and a
   * function's `* returns:` as its `resultDoc`. Without this, where each doc
   * comment is, and a function's section of arguments and result, are still
   * checked, but the text is not kept.
   */
  keepDocs() {
    this.#keepDocs = true;
  }

  /**
   * Gets the location of the name which a declaration of the text declares, as
   * a syntax error found after the parse is located: a declaration's node has
   * no span for its name, so this reads the start of the declaration again.
   *
   * @param {TextSpan} span The declaration's span: a `const` or `let`
   *   declaration's, a function or class statement's, or an argument's.
   * @returns {{ path: ?string, line: ?number, column: ?number,
   *   valueIndex: ?number }} The location.
   */
  locationOfDeclaredName(span) {
    const { position, text } = this._prot_textFrom(span);
    const reader             = new LanguageParser(text);

    return this._prot_stream.locationAt(
      position + reader.#nextDeclaredNamePosition());
  }

  /**
   * Gets the location of a name which an import of the text binds, likewise.
   *
   * @param {TextSpan} span The import's span.
   * @param {string} name The name, that of a binding or of the namespace.
   * @returns {{ path: ?string, line: ?number, column: ?number,
   *   valueIndex: ?number }} The location.
   */
  locationOfImportedName(span, name) {
    const { position, text } = this._prot_textFrom(span);
    const reader             = new LanguageParser(text);

    return this._prot_stream.locationAt(
      position + reader.#nextImportedNamePosition(name));
  }

  /**
   * Parses one statement of a list: a `const` declaration, if the statement
   * begins with that word, and otherwise an expression, through the `;`,
   * line break, or end of text that ends it, which is left unconsumed. An
   * expression which is a named `fn` and nothing else is a function
   * statement, which defines its name (see {@link #statementOf}); {@link
   * #blockOf} and {@link #topLevelProgramOf} give each statement its place.
   * An `import` is one too, at a program's top before its other statements
   * (see {@link #openImports}), which a program's parse sets apart. Where
   * the text ends instead, at a program's start or after the file's doc
   * comment, there is no statement.
   *
   * @returns {?(FlanStatement|Import)} The statement, or `null` if the text
   *   ends where it would begin.
   */
  parseStatement() {
    if (this._prot_peek().kind === 'end') {
      return null;
    }

    this._prot_endAtLineBreaks();

    // We read the statement's first token once, and hand an expression's
    // `primary` on, so that telling a declaration from an expression
    // costs an expression nothing.
    let first = this._prot_next();
    let docToken = null;

    if (first.kind === 'docComment') {
      if (this.#docBeforeStatement(first, this.#outerScopes.length === 0)) {
        // The file's doc comment: the statement is what follows it.
        this.skipToStatement();
        return this.parseStatement();
      }

      docToken = first;
      first    = this.#nextAfterDoc(docToken);
    }

    this.#atProgramStart = false;

    if (this.#isImportStart(first)) {
      if (docToken !== null) {
        throw FlanSyntaxError.docCommentNotExpected(docToken.location);
      } else if (!this.#importsOpen || (this.#outerScopes.length !== 0)) {
        throw FlanSyntaxError.importNotAtTop(first.location);
      }

      return this.#parseImportRest(first);
    } else if (this.#isProjectStart(first)) {
      throw (docToken === null)
        ? this.#projectNotAllowed(first, this.#outerScopes.length === 0)
        : FlanSyntaxError.docCommentNotExpected(docToken.location);
    } else if (this.#isModuleExportStart(first)) {
      throw (docToken === null)
        ? this.#moduleExportNotAllowed(first, this.#outerScopes.length === 0)
        : FlanSyntaxError.docCommentNotExpected(docToken.location);
    }

    this.#importsOpen = false;

    if (LanguageParser.#isExportWord(first)) {
      throw this.#exportNotAllowed(first, this.#outerScopes.length === 0);
    }

    const marked = LanguageParser.#isUnusedWord(first) ? first : null;

    if (marked !== null) {
      first = this._prot_next();
    }

    let statement;

    if (LanguageParser.#isDeclarationWord(first)) {
      statement =
        this.#parseDeclaration(first, null, this.#docTextOf(docToken));
    } else if (first.isPunctuation(LanguageParser.#RESULT_ARROW)) {
      throw FlanSyntaxError.resultOutsideBlock(first.location);
    } else {
      statement = this.#documented(
        this.#parseExpressionStatement(first, null, docToken), docToken);
    }

    return (marked === null)
      ? statement
      : this.#markedUnused(statement, marked);
  }

  /**
   * Makes the block for statements parsed one by one, as {@link
   * #parseBlockBody} gives them, with the given result, span, and breaker,
   * per the manual's page on Flan AST types: its leading `const` and `let`
   * declarations are its `vars`, the function statements right after them its
   * `funcs`, and the statements after those its `statements`. At the first
   * declaration after a statement, or `const` or `let` after a function
   * statement, a block nested in it begins, which has the rest (and the
   * result), and so on: the nesting gives each definition the scope it has
   * in the text. The nested block is as the text is: with a result, it is
   * the result of the block it is nested in, which takes the result's
   * `resultOpt`; without one, it is that block's last statement, so that no
   * result is made which the text does not state. A nested block's span
   * runs from its first definition to the end of the whole block's.
   *
   * @param {Array<FlanStatement>} statements The statements, as parsed.
   * @param {?FlanExpression} result The result, or `null` for none.
   * @param {?TextSpan} span The whole block's span, or `null` for none.
   * @param {?string} [breakerName] The name the whole block's breaker is
   *   bound to, or `null` (the default) for none.
   * @param {boolean} [resultOpt] Whether the result may produce `void`
   *   (default `false`), as written; a block made around a nested one
   *   which has the result has it too.
   * @param {?Set<Block>} [outBlocks] When non-null, every synthesized `Block`
   *   created by this call (and its nested blocks) is added to this set.
   * @returns {Block} The block.
   */
  blockOf(statements, result, span, breakerName = null, resultOpt = false,
      outBlocks = null) {
    /** @type {Array<VarDef>} */
    const vars  = [];
    /** @type {Array<FlanFunction>} */
    const funcs = [];
    /** @type {Array<FlanExpression|VarSet>} */
    const body  = [];

    for (let at = 0; at < statements.length; at++) {
      const statement = statements[at];
      const isVar     = (statement.kind === 'varDef');
      const isFunc    = !isVar && this.isFunctionStatement(statement);

      if ((isVar && ((funcs.length !== 0) || (body.length !== 0)))
          || (isFunc && (body.length !== 0))) {
        const rest     = statements.slice(at);
        const restSpan = LanguageParser.#restSpanOf(statement, span);
        const inner    = this.blockOf(
          rest, result, restSpan, null, resultOpt, outBlocks);
        const block    = (result === null)
          ? Block.of([...body, inner], null, span, breakerName, vars, funcs)
          : Block.of(body, inner, span, breakerName, vars, funcs, resultOpt);

        outBlocks?.add(block);
        return block;
      } else if (isVar) {
        vars.push(/** @type {VarDef} */ (statement));
      } else if (isFunc) {
        funcs.push(/** @type {FlanFunction} */ (statement));
      } else {
        body.push(/** @type {FlanExpression|VarSet} */ (statement));
      }
    }

    const block = Block.of(body, result, span, breakerName, vars, funcs,
      resultOpt && (result !== null));

    outBlocks?.add(block);
    return block;
  }

  /**
   * Notes that the text is an interactive REPL entry (after {@link
   * #openImports}): a plain top-level assignment `x = expr` to an undeclared
   * name declares `x` as a `let`, and `priorBindings` seeds the top-level
   * declared names from earlier entries in the session.
   *
   * @param {ReadonlyMap<string, string>} priorBindings The prior session's
   *   declared bindings, by name and kind (`const`, `let`, `let?`, `function`,
   *   `class`, `import`, or `namespace`).
   */
  openRepl(priorBindings) {
    this.#replMode = true;

    for (const [name, kind] of priorBindings) {
      this.#takenNames.add(name);

      if (!this.#declared.has(name)) {
        this.#preludeDeclared.push([name, kind]);
        this.#declared.set(name, kind);
      }
    }
  }

  /**
   * Notes that the text is a module's (after {@link #openImports}, as for
   * any program): its top-level `const`, function, and class statements may
   * be written with `export`, which {@link #parseBlockBody} gives the names
   * of, and its top level may have no `=>` statement, since a module gives
   * what it exports.
   */
  openModule() {
    this.#isModule = true;
  }

  /**
   * Notes that the text is a program, whose top may begin with imports: the
   * parse of a program (`FlanParser`'s) calls this first. Without it, an
   * `import` anywhere is a syntax error. A prelude, if given, is imports the
   * program has without writing them (a command-line program's), declared
   * at its top before anything it writes, as its own imports are: so the
   * program may not declare their names again, and may refer to their
   * namespaces' bindings (see {@link #importsWithRefs}). So is the universal
   * prelude's `intrinsics`, which is not an import (see `UniversalPrelude`).
   *
   * @param {ReadonlyArray<string>} [boundInside] The names the program binds
   *   inside its imports' scope, around its statements, which an import may
   *   not bind (none, by default).
   * @param {ReadonlyArray<Import>} [prelude] The imports of the prelude, in
   *   order (none, by default).
   * @param {ReadonlyArray<string>} [without] The names which the universal
   *   prelude is to lack, `intrinsics` if it is among them (none, by default).
   * @param {Iterable<string>} [taken] Names which the binding of a namespace
   *   reference is not to have: what {@link #takenNamesElseNull} gave for an
   *   earlier parse of the text (none, by default).
   */
  openImports(boundInside = [], prelude = [], without = [], taken = []) {
    const intrinsics = UniversalPrelude.INTRINSICS_NAME;

    this.#importsOpen = true;
    this.#boundInside = boundInside;

    if (!without.includes(intrinsics)) {
      this.#preludeDeclared.push(
        [intrinsics, LanguageParser.#IMPORT_DECLARATION]);
    }

    for (const node of prelude) {
      if (node.namespace === null) {
        for (const { id: name } of node.bindings) {
          this.#preludeDeclared.push(
            [name, LanguageParser.#IMPORT_DECLARATION]);
        }
      } else {
        this.#namespaces.set(node.namespace,
          { source: node.source, bindings: [] });
        this.#preludeDeclared.push(
          [node.namespace, LanguageParser.#NAMESPACE_DECLARATION]);
      }
    }

    for (const [name, kind] of this.#preludeDeclared) {
      this.#declared.set(name, kind);
      this.#takenNames.add(name);
    }

    for (const name of [...boundInside, ...taken]) {
      this.#takenNames.add(name);
    }
  }

  /**
   * Notes that the text is a whole program, whose top may begin with the
   * declaration of its project (see {@link #project}), and which may export
   * modules, or that it is one which cannot declare a project. Of those, only a
   * module can export modules. Without this, a `project` or an `export module`
   * anywhere is a syntax error.
   *
   * @param {?NotInProject} notInProject The kind of program, if it is one which
   *   cannot declare a project, or `null` if it can.
   */
  openProject(notInProject) {
    this.#projectOpen  = (notInProject === null);
    this.#notInProject = notInProject;
    this.#isProgram    = !['module', 'session'].includes(notInProject ?? '');
  }

  /**
   * Notes that the text is a prelude's (after {@link #openImports}), which has
   * import statements only: any other statement is a syntax error.
   */
  openPrelude() {
    this.#isPrelude = true;
  }

  /**
   * Gets the names which the binding of a namespace reference may not have, if
   * one has such a name: then the text, which is parsed by now, or has an
   * error, is to be parsed again, with these to avoid (see {@link
   * #openImports}). Besides those which were known before the parse, they are
   * the names which the text writes as `#ident(...)`, wherever it does, and
   * those which are made of such a name: that of a named block's breaker, and
   * of a renamed constructor argument. No other name could be the same, as an
   * identifier has no `.` in it.
   *
   * @returns {?ReadonlySet<string>} The names, or `null` if no binding has one.
   */
  takenNamesElseNull() {
    if (this.#namespaceRefNames.size === 0) {
      return null;
    }

    const written = [...this.#identNames].flatMap((name) => [
      name, Block.breakerNameOf(name), `${LanguageParser.#ARG_PREFIX}${name}`
    ]);

    return written.some((name) => this.#namespaceRefNames.has(name))
      ? new Set([...this.#takenNames, ...written])
      : null;
  }

  /**
   * Gets a program's imports, as the program's parse gives them, with each
   * namespace import made whole: with the bindings its references made (see
   * {@link #namespaceRefOf}), which are known only once the whole program
   * is parsed.
   *
   * @param {ReadonlyArray<Import>} imports The imports, the prelude's (see
   *   {@link #openImports}) and the program's own, in order.
   * @returns {Array<Import>} The imports, each namespace import with its
   *   bindings.
   */
  importsWithRefs(imports) {
    return imports.map((node) => {
      const found = (node.namespace === null)
        ? undefined
        : this.#namespaces.get(node.namespace);

      return (found === undefined)
        ? node
        : Import.namespaceOf(node.source, /** @type {string} */ (
          node.namespace), found.bindings, node.span);
    });
  }

  /**
   * Tells whether a statement as parsed (see {@link #parseBlockBody}) is a
   * function statement: a named `fn` standing alone, which defines its name.
   *
   * @param {FlanStatement} statement The statement.
   * @returns {boolean} Whether it is.
   */
  isFunctionStatement(statement) {
    return ((statement.kind === 'function') || (statement.kind === 'class'))
      && this.#functionStatements.has(statement);
  }

  /**
   * Makes the function a top-level program is, per the manual's page on
   * programs, from its statements as parsed one by one
   * ({@link #parseStatement}): a function whose arguments are the function to
   * call with each result to emit (bound under `Function.EMIT_NAME`), and then,
   * if there is one, the value the program runs against (bound under the given
   * name, `it` for `fvi`); and whose body is the block of the statements (see
   * {@link #blockOf}), each expression statement `<expr>` made the call of the
   * emit function with the optional argument `?<expr>`: so a result is emitted,
   * and one which produces `void` is not. Definitions and assignments emit
   * nothing. Each node made for a statement has the statement's span; the
   * function and its block have the given one.
   *
   * A declaration of the form's prelude, if there is one, comes first in the
   * block. If the statements' own block declares the same name, then that block
   * is nested whole in one of the prelude's declaration, so that a reference
   * before the program's declaration is to the prelude's.
   *
   * @param {Array<FlanStatement>} statements The statements, as parsed.
   * @param {?TextSpan} span The program's span, or `null` for none.
   * @param {?string} itemName The name of the argument for the value the
   *   program runs against, or `null` for none.
   * @param {?VarDef} [prelude] The declaration of the form's prelude, or
   *   `null` (the default) if the program uses none.
   * @returns {FlanFunction} The function.
   */
  topLevelProgramOf(statements, span, itemName, prelude = null) {
    const emit = FunctionNode.EMIT_NAME;
    const body = statements.map((statement) => {
      if ((statement.kind === 'varDef') || (statement.kind === 'varSet')
          || this.isFunctionStatement(statement)) {
        return statement;
      }

      const itemSpan = /** @type {?TextSpan} */ (statement.span);

      return Call.applyOf(VarRef.of(emit, itemSpan), Call.CALL_METHOD,
        this.#optArrayOf(new OptItem(
          /** @type {FlanExpression} */ (statement), itemSpan)),
        itemSpan);
    });

    const argDecls = [Arg.of(emit, 'required')];

    if (itemName !== null) {
      argDecls.push(Arg.of(itemName, 'required'));
    }

    let block = this.blockOf(body, null, span);

    if (prelude !== null) {
      const { id } = prelude;
      const isNested =
        [...block.vars, ...block.funcs].some((d) => d.id === id);

      block = isNested
        ? Block.of([block], null, span, null, [prelude])
        : this.blockOf([prelude, ...body], null, span);
    }

    return FunctionNode.of(null, argDecls, block, span, null, true);
  }

  /**
   * Parses one expression: through the end of the text; or, when in a
   * list, through the `;`, line break, or end of text that ends it; or,
   * when inside a delimiter, through the closing delimiter that ends it
   * (the `)` of a parenthesized expression, the `]` of a bracket form's
   * key), or the `,` or the closing delimiter that ends it where a `,` ends
   * one too (among the entries of a compound literal, as an array element,
   * a record value, a hole count, or a spread's operand; and among a
   * method call's or a call's arguments). What ends it (the `;`, the line
   * break, the `,`, or the closing delimiter) is left unconsumed.
   *
   * An expression is one operand ({@link #parseOperand}), or two or more
   * with a binary operator between each and the next
   * ({@link #parseOperatorChain}); and either of those may be the test of a
   * conditional, `<test> ? <then> : <else>` ({@link #parseConditionalRest}),
   * which binds loosest of all. Or it is one operand and the guard which checks
   * its value, `<operand> :: <guard>` ({@link #parseGuardCheckRest}), and
   * nothing more.
   *
   * In a list, the tokenizer is in line mode (see `StatementTokenizer`)
   * wherever the expression is outside every delimiter, so that a line break
   * there (one outside a comment) reads as the end of the text: after a
   * complete expression it ends the expression, and anywhere else the
   * expression is incomplete, the error for the end of the text. Inside a
   * delimiter, and in an expression that is not in a list, a line break is
   * whitespace.
   *
   * @param {boolean} inList Whether the expression is one of a list, which
   *   a `;` or a line break may end.
   * @param {?string} [closer] What closing delimiter ends the expression
   *   (and makes the end of the text an error): `)` inside parentheses or
   *   an argument list, `]` inside a bracket form, and among the entries of
   *   a compound literal, the closing bracket of the literal (`]` or `}`);
   *   or `null` if none does.
   * @param {boolean} [commaEnds] Whether a `,` ends the expression too, as
   *   it does among the entries of a compound literal and among a method
   *   call's or a call's arguments.
   * @param {?FlanExpression} [givenPrimary] The `primary` of the
   *   expression (of its first operand), if it has been read already, in
   *   which case what follows it is read from the next token.
   * @param {?number} [givenStart] The position of the given `primary`'s
   *   first token, if there is one.
   * @param {boolean} [isPart] Whether the expression is part of a conditional,
   *   so that a form which stands bare (see {@link #bareForms}) may not begin
   *   it, and it may not be a guard check.
   * @returns {ParsedExpression} The expression's node, and where its text
   *   starts and ends; see {@link #expressionOf}.
   */
  parseExpression(inList, closer = null, commaEnds = false,
      givenPrimary = null, givenStart = null, isPart = false) {
    const operand = this.#parseOperand(
      inList, closer, commaEnds, givenPrimary, givenStart, isPart);
    const test    = (operand.operator === null)
      ? operand
      : this.#parseOperatorChain(operand, inList, closer, commaEnds, isPart);

    return this.#parseConditionalRest(test, inList, closer, commaEnds);
  }

  /**
   * Gets the `return` or `break` which an unreachable statement may have been
   * meant as the value of: the one before it, if that has no value because a
   * line break ended it, and the statement is an expression.
   *
   * @param {{ before: *, isExpression: boolean }} unreachable The
   *   unreachable statement, as `Completion` finds it.
   * @returns {?string} The `return` or `break`, as written, or `null` if there
   *   is no such one.
   */
  valueFormBefore(unreachable) {
    const { before, isExpression } = unreachable;

    if (!isExpression || !this.#lineEndedEscapes.has(before)) {
      return null;
    }

    const { id: name } = /** @type {*} */ (before).target;

    switch (name) {
      case Block.breakerNameOf(FunctionNode.RETURN_KEYWORD): {
        return FunctionNode.RETURN_KEYWORD;
      }

      case Block.breakerNameOf(Loop.BREAK_KEYWORD): {
        return Loop.BREAK_KEYWORD;
      }

      case Block.breakerNameOf(Loop.CONTINUE_KEYWORD): {
        return null;
      }

      default: {
        const plainName = name.slice(Block.breakerNameOf('').length);

        return `${Loop.BREAK_KEYWORD} ${VarRef.referenceTextOf(plainName)}`;
      }
    }
  }

  /**
   * Gets the expression node for what {@link #parseExpression} returned.
   *
   * @param {ParsedExpression} parsed What was parsed.
   * @returns {FlanExpression} The expression's node.
   */
  expressionOf(parsed) {
    return parsed.node;
  }

  /**
   * Consumes what ends a statement in a list, a `;` or a line break, and
   * the whitespace and comments after it, telling whether another
   * statement follows: `false` at the end of the text (with or without a
   * trailing `;`), `true` when more text follows.
   *
   * @returns {boolean} Whether another statement follows.
   */
  consumeSeparator() {
    this._prot_consumePunctuation(';');
    this.skipToStatement();

    return this._prot_peek().kind !== 'end';
  }

  /**
   * Skips the whitespace and comments before a statement of a list, line
   * breaks included, which there end nothing.
   */
  skipToStatement() {
    this._prot_skipWhitespace();
  }

  /**
   * Parses the inside of a block, per the manual's page on blocks: its
   * statements, each an expression or a `const` declaration, ended as a list's
   * are (by a `;` or a line break outside every delimiter), and optionally a
   * final `=>` statement, whose expression is the block's result; then the
   * closing delimiter, which is consumed, or the end of the text, for a block
   * without braces. A block is a scope of its own: the names it declares are
   * noted apart from those of any block around it, so that it may declare a
   * name one around it declares, and may declare a name only once itself. At a
   * module's top (see {@link #openModule}), a `const`, function, or class
   * statement may be written with `export` first, and there is no `=>`
   * statement. The modules which a program exports are in {@link
   * #moduleExports}, and not in the result.
   *
   * @param {?string} closer The closing delimiter, `}`, or `null` for a
   *   block without braces, which the end of the text ends.
   * @param {ResultKind} [resultKind] For a function's body block or a static
   *   block, the rule for what it may give, which may forbid a `=>` statement
   *   at the top of the block, or one of `void`; or `null` (the default) for no
   *   such rule.
   * @returns {ParsedBody} The statements, the result, and whether a `;`
   *   ended any statement.
   */
  parseBlockBody(closer, resultKind = null) {
    const outerRunStart = this.#runStart;

    this.#outerScopes.push(this.#declared);
    this.#declared = new Map();
    this.#runStart = null;
    this.#nesting++;

    // A program's top: a block without braces, around which there is none.
    const atTop = (closer === null) && (this.#outerScopes.length === 1);

    if (atTop) {
      for (const [name, kind] of this.#preludeDeclared) {
        this.#declared.set(name, kind);
      }
    }

    try {
      /** @type {Array<Import>} */
      const imports    = [];
      /** @type {Array<FlanStatement>} */
      const statements = [];
      /** @type {Array<string>} */
      const exports    = [];
      let   result     = null;
      let   resultOpt  = false;
      let   separated  = false;

      for (;;) {
        this._prot_skipWhitespace();

        const next = this._prot_peek();

        if ((closer !== null) && next.isPunctuation(closer)) {
          this._prot_next();
          break;
        } else if (next.kind === 'end') {
          if (closer !== null) {
            throw this._prot_mismatch(next, `\`${closer}\``);
          }
          break;
        }

        this._prot_endAtLineBreaks();

        let first    = this._prot_next();
        let docToken = null;

        if (first.kind === 'docComment') {
          if (this.#docBeforeStatement(first, atTop)) {
            // The file's doc comment.
            continue;
          }

          docToken = first;
          first    = this.#nextAfterDoc(docToken);

          if (this.#isImportStart(first)
              || this.#isProjectStart(first)
              || this.#isModuleExportStart(first)
              || first.isPunctuation(LanguageParser.#RESULT_ARROW)
              || first.isPunctuation('?')) {
            throw FlanSyntaxError.docCommentNotExpected(docToken.location);
          }
        }

        if (atTop) {
          this.#atProgramStart = false;
        }

        if (this.#isProjectStart(first)) {
          // As with an import's, its `;` is not counted in `separated`.
          this.#parseProjectRest(first, atTop);
          this._prot_consumePunctuation(';');
          continue;
        } else if (atTop) {
          this.#projectOpen = false;
        }

        if (this.#isImportStart(first)) {
          if (!(atTop && this.#importsOpen)) {
            throw FlanSyntaxError.importNotAtTop(first.location);
          }

          // An import's `;` is not counted in `separated`, which tells
          // whether the statements after the imports were separated.
          imports.push(this.#parseImportRest(first));
          this._prot_consumePunctuation(';');
          continue;
        } else if (this.#isModuleExportStart(first)) {
          this.#moduleExports.push(this.#parseModuleExportRest(first, atTop));
          this._prot_consumePunctuation(';');
          continue;
        } else if (atTop) {
          if (this.#isPrelude) {
            throw FlanSyntaxError.preludeNotImports(first.location);
          }

          this.#importsOpen = false;
        }

        const exported = LanguageParser.#isExportWord(first) ? first : null;

        if (exported !== null) {
          if (!(atTop && this.#isModule)) {
            throw this.#exportNotAllowed(exported, atTop);
          }

          first = this._prot_next();
        }

        const marked = LanguageParser.#isUnusedWord(first) ? first : null;

        if (marked !== null) {
          first = this._prot_next();
        }

        if (first.isPunctuation(LanguageParser.#RESULT_ARROW)) {
          if (marked !== null) {
            throw FlanSyntaxError.unusedNotDefinition(marked.location);
          } else if (atTop && this.#isModule) {
            throw FlanSyntaxError.moduleResult(first.location);
          } else if (resultKind === 'voidGuard') {
            throw FlanSyntaxError.resultInVoidFunction(first.location);
          } else if (resultKind === 'constructor') {
            throw FlanSyntaxError.resultInConstructor(first.location);
          } else if (resultKind === 'staticBlock') {
            throw FlanSyntaxError.resultInStaticBlock(first.location);
          }

          this._prot_endAtLineBreaks();
          this._prot_tokenizer.atEnd();
          resultOpt = (this._prot_consumePunctuation('?') !== null);
          result    = resultOpt
            ? this.#parseMarkedResult(true, closer, false)
            : this.expressionOf(this.parseExpression(true, closer));
          LanguageParser.#checkResultValue(resultKind, result, first);
          separated =
            (this._prot_consumePunctuation(';') !== null) || separated;
          this._prot_skipWhitespace();

          const after = this._prot_next();

          const ended = (closer === null)
            ? (after.kind === 'end')
            : after.isPunctuation(closer);

          if (ended) {
            break;
          } else if (after.kind === 'end') {
            throw this._prot_mismatch(after, `\`${closer}\``);
          }

          throw FlanSyntaxError.resultNotLast(after.location);
        }

        if (LanguageParser.#isDeclarationWord(first)) {
          statements.push(this.#parseDeclaration(first, closer,
            this.#docTextOf(docToken)));
        } else {
          statements.push(this.#documented(
            this.#parseExpressionStatement(first, closer, docToken),
            docToken));
        }

        if (marked !== null) {
          statements.push(this.#markedUnused(
            /** @type {FlanStatement} */ (statements.pop()), marked));
        }

        if (exported !== null) {
          exports.push(this.#exportedNameOf(
            /** @type {FlanStatement} */ (statements.at(-1)), exported));
        }

        if (this.isFunctionStatement(
          /** @type {FlanStatement} */ (statements.at(-1)))) {
          this.#runStart ??= first.position;
        } else {
          this.#runStart = null;
        }

        separated = (this._prot_consumePunctuation(';') !== null) || separated;
      }

      return { imports, statements, exports, result, resultOpt, separated };
    } finally {
      this.#nesting--;
      this.#runStart = outerRunStart;
      this.#declared = /** @type {Map<string, string>} */ (
        this.#outerScopes.pop());
    }
  }

  /**
   * Checks that nothing but another indexed entry follows an indexed entry. An
   * item which begins with a parenthesis may be one, its index in the
   * parentheses, which {@link #_impl_checkItemEnd} settles.
   *
   * @override
   */
  _impl_checkItemStart(items, token) {
    if (!(items.at(-1) instanceof IndexedItem) || token.isPunctuation('(')) {
      return;
    }

    let what = 'an element';

    if (token.isPunctuation('...') || token.isPunctuation('?')) {
      what = 'a spread';
    } else if (!LanguageParser.#startsOperand(token)
        || this.#isBeforeColon(token)) {
      // Text which begins no item, or another indexed entry's index.
      return;
    } else if ((token.kind === 'word') && (token.text === 'hole')) {
      what = 'a run of holes';
    }

    throw FlanSyntaxError.afterIndexedEntry(what, token.location);
  }

  /** @override */
  _impl_checkItemEnd(items, token) {
    if (token.isPunctuation('(') && (items.at(-1) instanceof IndexedItem)
        && !this._prot_peek().isPunctuation(':')) {
      throw FlanSyntaxError.afterIndexedEntry('an element', token.location);
    }
  }

  /**
   * Parses the expression inside parentheses, after the `(`, up to the
   * `)`, which is left unconsumed. The parentheses are syntax only: the
   * result is the inner expression's node, whose span is its own text. A
   * prefix operator's form inside them is no longer one standing bare (see
   * {@link #parseOperatorChain}).
   *
   * @override
   * @returns {FlanExpression} The expression.
   */
  _impl_parseExpression() {
    const node = this.expressionOf(this.parseExpression(false, ')'));

    this.#prefixForms.delete(/** @type {*} */ (node));
    this.#bareForms.delete(node);

    return node;
  }

  /**
   * Parses one expression between brackets, up to the `]` that ends it, which
   * is left unconsumed, as in a bracket form.
   *
   * @override
   * @returns {FlanExpression} The expression.
   */
  _impl_parseBracketExpression() {
    return this.#parseBracketPart();
  }

  /**
   * Parses an expression among the entries of a compound literal, up to the
   * `,` or the closing bracket that ends it, which is left unconsumed.
   *
   * @override
   * @param {string} closer The closing bracket of the literal: `]` or `}`.
   * @param {?FlanExpression} [givenPrimary] The `primary`, if it has been
   *   read already.
   * @param {?number} [givenStart] The position of its first token, if so.
   * @returns {FlanExpression} The expression.
   */
  _impl_parseEntryExpression(closer, givenPrimary = null, givenStart = null) {
    return this.expressionOf(
      this.parseExpression(false, closer, true, givenPrimary, givenStart));
  }

  /**
   * Tells whether the `{` just read begins a block rather than a record, by
   * what follows it, per the manual's page on blocks ("Block or record"): a
   * record if the `{` is followed by a `}` (the empty record), a `...`, a `:`
   * (which begins a shorthand entry), a key and a `:`, a parenthesized
   * expression and a `:`, or an identifier and a `,` or a `}`; a block
   * otherwise. The key is read as a record's is, in a tag's place. Consumes
   * nothing (see {@link #_prot_lookAhead}): a block's first token is then read
   * as an ordinary one, whatever followed it (`{ x.y + 1 }` begins with `x`,
   * `.`, and `y`), and a sign after a line break which ends its first statement
   * as a number's, and a record's key is read in a tag's place again.
   *
   * @override
   * @returns {boolean} `true` iff a block follows.
   */
  _impl_blockAhead() {
    return this._prot_lookAhead(() => {
      try {
        const first = this._prot_nextInTagPlace();

        if (first.isPunctuation('}') || first.isPunctuation('...')
            || first.isPunctuation(':')) {
          return false;
        } else if (first.isPunctuation('(')) {
          return !this.#colonAfterParentheses();
        }

        switch (first.kind) {
          case 'word': {
            const next = this._prot_next();

            return !(next.isPunctuation(':')
              || (LanguageParser.#isIdentifier(first)
                && !LanguageParser.#isReservedWord(first.text)
                && (next.isPunctuation(',') || next.isPunctuation('}'))));
          }

          case 'number':
          case 'string': {
            return !this._prot_next().isPunctuation(':');
          }

          default: {
            return true;
          }
        }
      } catch (e) {
        // Text that does not tokenize: whichever it is, parsing it reports
        // the error, and a block's parse is the general one.
        if (e instanceof FlanSyntaxError) {
          return true;
        }
        throw e;
      }
    });
  }

  /**
   * Parses the rest of a block, after its `{`: its statements and result,
   * through its `}` (see {@link #parseBlockBody}). What follows the `}` is
   * read as what preceded the `{` was, as to line breaks (see
   * `StatementTokenizer`).
   *
   * @override
   * @param {Token} open The `{`.
   * @param {ResultKind} [resultKind] The rule for what the block may give, for
   *   a function's body or a static block (see {@link #parseBlockBody}).
   * @returns {Block} The block.
   */
  _impl_parseBlockRest(open, resultKind = null) {
    const lineMode = this._prot_saveLineMode();
    const { statements, result, resultOpt } = this.parseBlockBody('}',
      resultKind);

    this._prot_restoreLineMode(lineMode, open.position);

    const node = this.blockOf(statements, result, this.#spanOf(open.position),
      null, resultOpt);


    return node;
  }

  /**
   * Parses an optional element, after its `?`, as a spread entry of the
   * array which holds its operand's value or is empty (see {@link
   * #optArrayOf}); and otherwise a spread entry as the base class does.
   *
   * @override
   * @param {Token} token The token.
   * @param {string} type The type of the literal: `array` or `record`.
   * @returns {?SpreadItem} The spread entry, or `null` if the token begins
   *   none.
   */
  _impl_parseSpread(token, type) {
    if ((type === 'array') && token.isPunctuation('?')) {
      const item = this.#parseOptItem(token, ']');

      return new SpreadItem(this.#optArrayOf(item), item.span);
    }

    return super._impl_parseSpread(token, type);
  }

  /**
   * Parses an optional record entry's value, `?` and one operand, as an
   * {@link OptItem}, which the record's desugaring turns into a call of
   * `with` of its own (see {@link #_impl_optCallOf}); and
   * otherwise what the base class parses at a value position.
   *
   * @override
   * @param {Token} token The token.
   * @param {string} position The position: `element`, `recordValue`, or
   *   `holeCount`.
   * @returns {?(NodeBox|OptItem)} What is there, or `null` if the
   *   token begins nothing there.
   */
  _impl_parseAtValuePosition(token, position) {
    if ((position === 'recordValue') && token.isPunctuation('?')) {
      return this.#parseOptItem(token, '}');
    }

    return super._impl_parseAtValuePosition(token, position);
  }

  /**
   * Parses a record's shorthand entry, if the token is a `:`: `:<name>` or
   * `:?<name>`, for `<name>: <name>` and `<name>: ?<name>`, as a keyword
   * argument's shorthand is (see {@link #keywordArgFrom}).
   *
   * @override
   * @param {Token} token The token.
   * @returns {?[string, (NodeBox|OptItem)]} The entry, or `null` if the
   *   token is not a `:`.
   */
  _impl_parseShorthandEntry(token) {
    if (!token.isPunctuation(':')) {
      return null;
    }

    const mark      = this._prot_consumePunctuation('?');
    const nameToken = this._prot_next();
    const name      = this.#nameFrom(nameToken, false);
    const varRef    = this.#referenceOf(name, nameToken.position, nameToken,
      true);
    const value     = (mark === null)
      ? new NodeBox(varRef)
      : new OptItem(varRef, this.#spanOf(mark.position));

    return [name, value];
  }

  /**
   * Gets the syntax error of a record entry which is a name alone, `{ a }`,
   * or `{ a, b }`: its form is reserved, and the error points to `:a`, the
   * shorthand which stands for `a: a`. Any other key which no `:` follows is
   * the general mismatch.
   *
   * @override
   * @param {Token} key The key's token.
   * @param {Token} next The token after it.
   * @returns {?FlanSyntaxError} The error, or `null` for the general one.
   */
  _impl_entryWithoutColon(key, next) {
    return ((next.isPunctuation(',') || next.isPunctuation('}'))
        && LanguageParser.#isIdentifier(key)
        && !LanguageParser.#isReservedWord(key.text))
      ? FlanSyntaxError.recordNameAlone(key.text, key.location)
      : null;
  }

  /**
   * Makes the call of a method with arguments among which is an optional one,
   * `?` and an operand: a call whose message's arguments omit each
   * optional argument whose operand produces `void`, as a call written with
   * such arguments is (see {@link #argsNodeOf}). An optional entry of a
   * record or an array literal is such a call of `with`, with the entry's key
   * or index and its value; so the key is evaluated before the value, as in
   * any entry.
   *
   * @override
   * @param {FlanExpression} target The call's target.
   * @param {string} name The method's name.
   * @param {Array<FlanExpression|OptItem>} args The arguments.
   * @param {?TextSpan} argsSpan The arguments' span: the entry's.
   * @param {?TextSpan} span The call's span.
   * @returns {FlanExpression} The call.
   */
  _impl_optCallOf(target, name, args, argsSpan, span) {
    /** @type {Array<?TextSpan>} */
    const spans = args.map((arg) =>
      /** @type {?TextSpan} */ (arg.span ?? argsSpan));

    return Call.applyOf(target, name,
      this.#argsNodeOf(args, spans, argsSpan), span);
  }

  /**
   * Parses the value of an array literal's indexed entry, after its `:`: an
   * optional value, `?` and one operand (see {@link #parseMarkedOperand}), or
   * what the base class parses there.
   *
   * @override
   * @returns {FlanExpression|OptItem|WithoutItem} The value.
   */
  _impl_parseIndexedValue() {
    const token = this._prot_peek();

    if (token.isPunctuation('?')) {
      this._prot_next();
      return this.#parseOptItem(token, ']');
    }

    return super._impl_parseIndexedValue();
  }

  /**
   * Checks a doc comment read where a statement begins, and tells whether
   * it is the file's: one at the very top of a program (or of a block
   * without braces read alone), with a blank line after it, whose text this
   * notes (see {@link #fileDoc}). Any other, at a file-level statement or
   * at one in a block, must be attached to it (see {@link
   * #checkDocAttachment}); the statement after it must then be a
   * declaration or a function or class statement, which its caller checks
   * (see {@link #documented}).
   *
   * @param {Token} token The doc comment.
   * @param {boolean} fileLevel Whether the statement is at the top of a
   *   program (or a block without braces read alone).
   * @returns {boolean} Whether it is the file's doc comment.
   * @throws {FlanSyntaxError} Thrown if a doc comment may not be there.
   */
  #docBeforeStatement(token, fileLevel) {
    const doc = /** @type {DocComment} */ (token.value);

    if (fileLevel && this.#atProgramStart && doc.blankLineAfter
        && !doc.endAfter) {
      this.#atProgramStart = false;
      this.#fileDoc        = doc.text;
      return true;
    }

    LanguageParser.#checkDocAttachment(token);

    return false;
  }

  /**
   * Gets the text of a doc comment, to keep in a node, if the doc comments'
   * text is kept (see {@link #keepDocs}).
   *
   * @param {?Token} token The doc comment, or `null` for none.
   * @returns {?string} Its text, or `null` if there is none or it is not
   *   kept.
   */
  #docTextOf(token) {
    return ((token === null) || !this.#keepDocs)
      ? null
      : /** @type {DocComment} */ (token.value).text;
  }

  /**
   * Checks that a statement's doc comment, if it has one, documents a
   * function or class statement (a declaration takes its own; see
   * {@link #parseDeclaration}), which has the doc comment's text already, if
   * it is kept (see {@link #keepDocs}).
   *
   * @param {FlanStatement} statement The statement, as parsed.
   * @param {?Token} docToken The doc comment before it, or `null` for none.
   * @returns {FlanStatement} The statement.
   * @throws {FlanSyntaxError} Thrown if there is a doc comment and the
   *   statement is not a function statement.
   */
  #documented(statement, docToken) {
    if (docToken === null) {
      return statement;
    } else if (!this.isFunctionStatement(statement)) {
      throw FlanSyntaxError.docCommentNotExpected(docToken.location);
    }

    // The statement has its doc comment's text already (see
    // `#parseExpressionStatement`).
    return statement;
  }

  /**
   * Reads the `* args:` and `* returns:` section of a function's doc comment,
   * if it has one, and checks its form (see `DocSection`), whether or not
   * the doc comments' text is kept.
   *
   * @param {?Token} docToken The doc comment, or `null` for none.
   * @returns {?DocSection} The section, or `null` if there is none.
   * @throws {FlanSyntaxError} Thrown if the section is ill-formed.
   */
  #docSectionOf(docToken) {
    return (docToken === null)
      ? null
      : DocSection.fromText(/** @type {DocComment} */ (docToken.value).text,
        (line, column) => this.#docLocationAt(docToken, line, column));
  }

  /**
   * Gets the location of a place in a doc comment's text, for a syntax error
   * (see `DocSection`): by the text read again from the doc comment's
   * opening run, where the stream keeps it; and otherwise (reading with
   * minimal errors, which locate nothing by line and column) the doc
   * comment's own.
   *
   * @param {Token} docToken The doc comment.
   * @param {number} line The line in its text, counted from 0.
   * @param {number} column The column in that line, counted from 0.
   * @returns {object} The location.
   */
  #docLocationAt(docToken, line, column) {
    const stream = this._prot_stream;
    const start  = docToken.position;
    const source = stream.retainedTextFrom(start);

    if (source === null) {
      return stream.locationAt(start);
    }

    // The source's line of the text's line, past the opening run's line,
    // which begins with the doc comment's indentation and then has the
    // text's line.
    const breaks = /\r\n|\r|\n/g;

    for (let at = 0; at <= line; at++) {
      breaks.exec(source);
    }

    const lineEnd  = breaks.exec(source)?.index ?? source.length;
    const textLine = /** @type {DocComment} */ (docToken.value).text
      .split('\n')[line];

    return stream.locationAt(
      start + lineEnd - textLine.length + column);
  }

  /**
   * Reads the start of a declaration, an argument's included, through the
   * token its name starts with.
   *
   * @returns {number} The position of that token.
   */
  #nextDeclaredNamePosition() {
    for (;;) {
      const token = this._prot_next();

      // What comes before the name is the keywords, marks, and, for a keyword
      // argument, the key and its `:`.
      if (!LanguageParser.#DECLARATION_STARTS.includes(token.text)
          && !this._prot_peek().isPunctuation(':')) {
        return token.position;
      }
    }
  }

  /**
   * Reads the import which comes next, which has been parsed without an error
   * before, up to a name which it binds, and gets where the name starts.
   *
   * @param {string} name The name, that of a binding or of the namespace.
   * @returns {number} Where its text starts.
   */
  #nextImportedNamePosition(name) {
    // The word `import`.
    this._prot_next();

    if (this._prot_consumePunctuation('{') === null) {
      return this._prot_next().position;
    }

    for (;;) {
      const binding = this.#parseImportBinding();

      if (binding.name === name) {
        return binding.nameToken.position;
      }

      this._prot_expectPunctuation(',');
    }
  }

  /**
   * Reads the token a doc comment documents, the first of the statement
   * after it, past the line break between them.
   *
   * @param {Token} docToken The doc comment, just read.
   * @returns {Token} The statement's first token.
   * @throws {FlanSyntaxError} Thrown if what follows it is not something a doc
   *   comment documents: another doc comment.
   */
  #nextAfterDoc(docToken) {
    this._prot_skipWhitespace();
    this._prot_endAtLineBreaks();

    const result = this._prot_next();

    if (result.kind === 'docComment') {
      throw FlanSyntaxError.docCommentNoTarget(docToken.location);
    }

    return result;
  }

  /**
   * Checks that a name being declared is not used above as a namespace, in
   * the code which the declaration is in scope in: that of the functions
   * before it in its run, or of the class it is a member of. There, the name
   * would be the declared one's, which was not known when the reference was
   * read.
   *
   * @param {string} name The name.
   * @param {Token} nameToken The name's token.
   * @param {?number} start Where that code starts, or `null` if there is
   *   none.
   * @throws {FlanSyntaxError} Thrown if it is so used.
   */
  #checkNotNamespace(name, nameToken, start) {
    const use = this.#namespaceUses.get(name);

    if ((start !== null) && (use !== undefined) && (use >= start)) {
      throw FlanSyntaxError.declaredNamespace(
        VarRef.variableTextOf(name), nameToken.location);
    }
  }

  /**
   * Checks the name of a function or a class, just read, if it is that of a
   * statement, or of a member of a class: the list, or the class's body, must
   * not have declared it already, nor used it as a namespace where it is in
   * scope (see {@link #checkNotNamespace}).
   *
   * @param {Token} first The first word of the function or class.
   * @param {string} name The name.
   * @param {Token} nameToken The name's token.
   * @throws {FlanSyntaxError} Thrown if it breaks either rule.
   */
  #checkStatementName(first, name, nameToken) {
    const isMember = (first.position === this.#memberStart);

    if (!(isMember || (first.position === this.#statementStart))) {
      return;
    } else if (this.#declared.has(name)) {
      throw FlanSyntaxError.redeclaration(VarRef.variableTextOf(name),
        (isMember ? first : nameToken).location);
    }

    this.#checkNotNamespace(name, nameToken, isMember
      ? /** @type {ClassScope} */ (this.#classScopes.at(-1)).start
      : this.#runStart);
  }

  /**
   * Gets the statement an expression parsed as one is: a function or class
   * statement, if the expression is a named `fn` or class and nothing else
   * (not in parentheses), which defines its name in the list or block (so
   * that its name must be one the list has not declared already), and
   * otherwise the expression.
   *
   * @param {FlanExpression} node The expression.
   * @returns {FlanExpression} The statement: the same node, noted as a
   *   function or class statement if it is one.
   */
  #statementOf(node) {
    if (((node.kind !== 'function') && (node.kind !== 'class'))
        || !this.#bareForms.has(node)) {
      return node;
    }

    const named = this.#namedFunctions.get(node);

    if (named === undefined) {
      return node;
    }

    // That the name is not declared already was checked when it was read (see
    // `#checkStatementName()`).
    const name = /** @type {string} */ (node.id);

    this.#declared.set(name, (node.kind === 'class')
      ? LanguageParser.#CLASS_DECLARATION
      : LanguageParser.#FUNCTION_DECLARATION);
    this.#functionStatements.add(node);

    return node;
  }

  /**
   * Parses an import, after its `import`: `{ <name>, <key>: <name>, ... }
   * from <scheme>:<path>` (each `<name>` a `name`, see {@link #nameFrom},
   * and each `<key>` a `memberName`, see {@link #memberNameFrom}), through
   * its source, at the top of a program (see
   * {@link #openImports}). Each name is declared, as a `const` would declare
   * it, from the statement after the import on. The source is tokens with
   * nothing between them (see {@link #parseImportSource}), so that `core:` at
   * the end of a line is a source with no path, and the line after it a
   * statement of its own.
   * What follows the source must end the statement: a `;`, a line break, or
   * the end of the text.
   *
   * @param {Token} keyword The `import`.
   * @returns {Import} The import.
   */
  #parseImportRest(keyword) {
    if (!this._prot_peek().isPunctuation('{')) {
      return this.#parseNamespaceImportRest(keyword);
    }

    const open     = this._prot_expectPunctuation('{');
    const lineMode = this._prot_saveLineMode();
    /** @type {Array<{ key: string, id: string }>} */
    const bindings = [];
    /** @type {Array<[string, Token]>} */
    const declared = [];

    for (;;) {
      const { key, name, nameToken } = this.#parseImportBinding();

      if (this.#declared.has(name)
          || this.#boundInside.includes(name)
          || declared.some(([n]) => n === name)) {
        throw FlanSyntaxError.redeclaration(
          VarRef.variableTextOf(name), nameToken.location);
      }

      bindings.push({ key, id: name });
      declared.push([name, nameToken]);

      const after = this._prot_next();

      if (after.isPunctuation('}')) {
        break;
      } else if (!after.isPunctuation(',')) {
        throw this._prot_mismatch(after, '`,` or `}`');
      }

      // Whitespace skipped first, so that a long run of it is not held.
      this._prot_skipWhitespace();
      this._prot_afterComma(after, this._prot_peek(), '}');
    }

    this._prot_restoreLineMode(lineMode, open.position);

    const from = this._prot_next();

    if ((from.kind !== 'word') || (from.text !== Import.FROM_KEYWORD)) {
      throw this._prot_mismatch(from, `\`${Import.FROM_KEYWORD}\``);
    }

    const source = this.#parseImportSource();
    const end    = this._prot_peek();

    if ((end.kind !== 'end') && !end.isPunctuation(';')) {
      throw this._prot_mismatch(end, 'end of statement');
    }

    // The names are in scope from the statement after this one.
    for (const [name] of declared) {
      this.#declared.set(name, LanguageParser.#IMPORT_DECLARATION);
    }

    return Import.of(source, bindings, this.#spanOf(keyword.position));
  }

  /**
   * Parses one binding of an import: `<key>: <name>`, or `<name>` alone, whose
   * key is the name's text.
   *
   * @returns {{ key: string, name: string, nameToken: Token }} The binding's
   *   key and name, and the first token of the name.
   */
  #parseImportBinding() {
    const keyToken = this._prot_next();
    let nameToken  = keyToken;
    let key        = null;

    if (((keyToken.kind === 'word') || (keyToken.kind === 'string'))
        && this._prot_peek().isPunctuation(':')) {
      key = this.#memberNameFrom(keyToken);
      this._prot_next();
      nameToken = this._prot_next();
    }

    const name = this.#nameFrom(nameToken);

    return { key: key ?? name, name, nameToken };
  }

  /**
   * Parses a namespace import, after its `import`: `<namespace> from
   * <scheme>:<path>`, through its source, as {@link #parseImportRest} parses
   * an import of names. The namespace's name is declared, from the
   * statement after the import on, as a namespace: a reference to it is
   * `<namespace>.<name>`, and the name alone is not a value (see {@link
   * #namespaceRefOf}). The import's bindings are those its references make,
   * which it gets once the whole program is parsed (see {@link
   * #importsWithRefs}).
   *
   * @param {Token} keyword The `import`.
   * @returns {Import} The import, with no bindings yet.
   */
  #parseNamespaceImportRest(keyword) {
    const nameToken = this._prot_next();
    const name      = this.#nameFrom(nameToken);

    if (this.#declared.has(name) || this.#boundInside.includes(name)) {
      throw FlanSyntaxError.redeclaration(
        VarRef.variableTextOf(name), nameToken.location);
    }

    const from = this._prot_next();

    if ((from.kind !== 'word') || (from.text !== Import.FROM_KEYWORD)) {
      throw this._prot_mismatch(from, `\`${Import.FROM_KEYWORD}\``);
    }

    const source = this.#parseImportSource();
    const end    = this._prot_peek();

    if ((end.kind !== 'end') && !end.isPunctuation(';')) {
      throw this._prot_mismatch(end, 'end of statement');
    }

    this.#declared.set(name, LanguageParser.#NAMESPACE_DECLARATION);
    this.#namespaces.set(name, { source, bindings: [] });

    return Import.namespaceOf(source, name, [],
      this.#spanOf(keyword.position));
  }

  /**
   * Makes the reference for a name written in a program, at a `primary` or
   * as a keyword argument's or a record entry's shorthand: the variable it
   * names; or, for the
   * name of a namespace import in scope (one no declaration nearer hides),
   * the binding its `.<name>`, which must come next, names (see {@link
   * #namespaceRefOf}). Anywhere else, a namespace's name is a syntax error,
   * since a namespace is not a value; so it always is in a shorthand, which has
   * only a name.
   *
   * @param {string} name The name.
   * @param {number} position Where its text starts.
   * @param {Token} token The token it starts with, whose location an error
   *   gives (found only then, since finding it costs).
   * @param {boolean} [isShorthand] Whether it is a shorthand's (`false` by
   *   default).
   * @returns {VarRef} The reference.
   */
  #referenceOf(name, position, token, isShorthand = false) {
    // Most names are not a namespace's, which one lookup tells, before the
    // walk of the scopes which tells whether a nearer declaration hides one.
    if (!this.#namespaces.has(name)
        || (this.#declarationOf(name)
          !== LanguageParser.#NAMESPACE_DECLARATION)) {
      return VarRef.of(name, this.#spanOf(position));
    } else if (isShorthand || !this._prot_peek().isPunctuation('.')) {
      throw LanguageParser.#namespaceAsValue(name, token);
    }

    this._prot_next();
    this.#namespaceUses.set(name, position);

    return this.#namespaceRefOf(name, this.#parseMemberName(), position);
  }

  /**
   * Makes the reference `<namespace>.<key>` is: a reference to a binding of
   * the namespace's import, of the key, which the import gets once the whole
   * program is parsed (see {@link #importsWithRefs}). Each key is bound once,
   * however many references there are to it. The binding's name is
   * `<namespace>.<key>`, or if that is taken, that and a number
   * (`<namespace>.<key> 2`), the first which is not.
   *
   * @param {string} namespace The namespace's name.
   * @param {string} key The key.
   * @param {number} position Where the reference's text starts.
   * @returns {VarRef} The reference.
   */
  #namespaceRefOf(namespace, key, position) {
    /** @type {{ bindings: Array<{ key: string, id: string }> }} */
    const found = /** @type {*} */ (this.#namespaces.get(namespace));
    let   name  = found.bindings.find((b) => b.key === key)?.id;

    if (name === undefined) {
      name = LanguageParser.#freshName(`${namespace}.${key}`, {
        has: (n) => this.#takenNames.has(n) || this.#namespaceRefNames.has(n)
      });
      found.bindings.push({ key, id: name });
      this.#namespaceRefNames.add(name);
    }

    const node = VarRef.of(name, this.#spanOf(position));

    this.#lastNamespaceRef = { node, namespace, key };

    return node;
  }

  /**
   * Parses an import's source, after its `from`: `<scheme>:<path>`, tokens with
   * nothing between them, the scheme an identifier, and the path identifiers
   * joined by `.`, or nothing. A scheme of a program's own modules (see
   * `Import.isModuleScheme()`) must have a path.
   *
   * @returns {string} The source.
   */
  #parseImportSource() {
    const what   = 'an import source, `<scheme>:<path>`';
    const scheme = this._prot_next();

    if ((scheme.kind !== 'word') || !LanguageParser.#isIdentifier(scheme)) {
      throw this._prot_mismatch(scheme, what);
    }

    const colon = this._prot_peek();

    if (!colon.isPunctuation(':')
        || (colon.position !== (scheme.position + scheme.text.length))) {
      throw this._prot_mismatch(colon, '`:` right after the scheme');
    }

    this._prot_next();

    const path = this._prot_peek();

    if ((path.kind !== 'word') || (path.position !== (colon.position + 1))) {
      if (Import.isModuleScheme(scheme.text)) {
        throw FlanSyntaxError.importNoModuleName(scheme.text, scheme.location);
      }

      return `${scheme.text}:`;
    } else if (!LanguageParser.#isIdentifier(path)) {
      throw this._prot_mismatch(path, what);
    }

    this._prot_next();

    let source = `${scheme.text}:${path.text}`;
    let end    = path.position + path.text.length;

    for (;;) {
      const dot = this._prot_peek();

      if (dot.isPunctuation('/') && (dot.position === end)) {
        throw FlanSyntaxError.importSlash(dot.location);
      } else if (!dot.isPunctuation('.') || (dot.position !== end)) {
        return source;
      }

      this._prot_next();

      const part = this._prot_peek();

      if ((part.kind !== 'word') || (part.position !== (end + 1))
          || !LanguageParser.#isIdentifier(part)) {
        throw this._prot_mismatch(part, 'an identifier right after the `.`');
      }

      this._prot_next();
      source = `${source}.${part.text}`;
      end    = part.position + part.text.length;
    }
  }

  /**
   * Parses the declaration of a program's project, after its `project`: its
   * record, `{ suffixes: <record> }`, a literal; and notes the project (see
   * {@link #project}). It must come before the program's imports, at most once,
   * and in a program which can declare a project (see {@link #openProject}).
   * What follows the record must end the statement.
   *
   * @param {Token} keyword The `project`.
   * @param {boolean} atTop Whether it begins a statement of a program's top.
   */
  #parseProjectRest(keyword, atTop) {
    if (!(atTop && this.#projectOpen) || (this.#project !== null)) {
      throw this.#projectNotAllowed(keyword, atTop);
    }

    const open     = this._prot_expectPunctuation('{');
    const lineMode = this._prot_saveLineMode();
    const value    = /** @type {BaseFabricValue|NodeBox} */ (
      this._prot_valueFrom(open));
    const node     = (value instanceof NodeBox) ? value.node : null;
    const record   = (node instanceof Literal) ? node.value : value;

    if (!(record instanceof FabricRecord)) {
      // The wrong keys come first, if the text shows what every key is.
      const keys    = this._prot_lastRecordKeysElseNull();
      const problem = (keys === null) ? null : Project.keyProblemOf(keys);

      throw (problem === null)
        ? FlanSyntaxError.projectNotLiteral(open.location)
        : FlanSyntaxError.projectProblem(problem, open.location);
    }

    const problem = Project.problemOf(record);

    if (problem !== null) {
      throw FlanSyntaxError.projectProblem(problem, open.location);
    }

    this._prot_restoreLineMode(lineMode, open.position);

    const end = this._prot_peek();

    if ((end.kind !== 'end') && !end.isPunctuation(';')) {
      throw this._prot_mismatch(end, 'end of statement');
    }

    this.#project     = Project.fromRecord(record);
    this.#projectSpan = this.#spanOf(keyword.position);
  }

  /**
   * Parses the export of a module, after its `export`: the word `module`, and
   * the module's name, an identifier, which may be a reserved word, as a part
   * of an import's source may. It must come among the program's imports, in a
   * program which can export a module (see {@link #openProject}). What follows
   * the name must end the statement.
   *
   * @param {Token} keyword The `export`.
   * @param {boolean} atTop Whether it begins a statement of a program's top.
   * @returns {ModuleExport} The export.
   */
  #parseModuleExportRest(keyword, atTop) {
    if (!(atTop && this.#importsOpen) || this.#isPrelude
        || ((this.#notInProject ?? 'module') !== 'module')) {
      throw this.#moduleExportNotAllowed(keyword, atTop);
    }

    this._prot_next();

    const name = this._prot_next();

    if ((name.kind !== 'word') || !LanguageParser.#isIdentifier(name)) {
      throw this._prot_mismatch(name, 'a module\'s name');
    }

    const end = this._prot_peek();

    if (end.isPunctuation('.')) {
      throw FlanSyntaxError.moduleExportDot(end.location);
    } else if ((end.kind !== 'end') && !end.isPunctuation(';')) {
      throw this._prot_mismatch(end, 'end of statement');
    } else if (this.#moduleExports.some((e) => e.name === name.text)) {
      throw FlanSyntaxError.moduleExportTwice(name.text, name.location);
    }

    return ModuleExport.of(name.text, this.#spanOf(keyword.position));
  }

  /**
   * Makes the error for an `export module` where it may not be.
   *
   * @param {Token} keyword The `export`.
   * @param {boolean} atTop Whether it begins a statement of a program's top.
   * @returns {FlanSyntaxError} The error.
   */
  #moduleExportNotAllowed(keyword, atTop) {
    const where = this.#notInProject;

    if (atTop && this.#isPrelude) {
      return FlanSyntaxError.preludeNotImports(keyword.location);
    } else if (atTop && (where !== null) && (where !== 'module')) {
      return FlanSyntaxError.projectProblem(
        Project.moduleExportNotAllowedMessageOf(where), keyword.location);
    }

    return FlanSyntaxError.moduleExportNotAtTop(keyword.location);
  }

  /**
   * Tells whether the next token is of some kind. Text that does not tokenize
   * is not of any kind.
   *
   * @param {(token: Token) => boolean} isIt Function which tells, of the token.
   * @returns {boolean} Whether it is.
   */
  #isAhead(isIt) {
    return this._prot_lookAhead(() => {
      try {
        return isIt(this._prot_next());
      } catch (e) {
        if (e instanceof FlanSyntaxError) {
          return false;
        }
        throw e;
      }
    });
  }

  /**
   * Makes the error for a `project` where the declaration of a project may not
   * be.
   *
   * @param {Token} keyword The `project`.
   * @param {boolean} atTop Whether it begins a statement of a program's top.
   * @returns {FlanSyntaxError} The error.
   */
  #projectNotAllowed(keyword, atTop) {
    if (atTop && this.#isPrelude) {
      return FlanSyntaxError.preludeNotImports(keyword.location);
    } else if (atTop && (this.#notInProject !== null)) {
      return FlanSyntaxError.projectProblem(
        Project.notAllowedMessageOf(this.#notInProject), keyword.location);
    } else if (atTop && (this.#project !== null)) {
      return FlanSyntaxError.projectTwice(keyword.location);
    }

    return FlanSyntaxError.projectNotAtTop(keyword.location);
  }

  /**
   * Tells whether a token, just read, begins the declaration of a project,
   * whether or not one may be there: the word `project`, with a `{` after it.
   * Without that, it is a reserved word where a variable is meant.
   *
   * @param {Token} token The token.
   * @returns {boolean} Whether it does.
   */
  #isProjectStart(token) {
    return (token.kind === 'word') && (token.text === Project.KEYWORD)
      && this.#isAhead((next) => next.isPunctuation('{'));
  }

  /**
   * Tells whether a statement's first token, just read, begins an import:
   * the word `import`, a reserved word, which nothing else begins with.
   *
   * @param {Token} first The token.
   * @returns {boolean} Whether it begins an import.
   */
  #isImportStart(first) {
    return (first.kind === 'word') && (first.text === Import.KEYWORD);
  }

  /**
   * Tells whether a token, just read, begins the export of a module, whether or
   * not one may be there: the word `export`, with the word `module` after it.
   *
   * @param {Token} token The token.
   * @returns {boolean} Whether it does.
   */
  #isModuleExportStart(token) {
    return LanguageParser.#isExportWord(token)
      && this.#isAhead((next) =>
        (next.kind === 'word') && (next.text === ModuleExport.KEYWORD));
  }

  /**
   * Tells whether a statement's first token, just read, begins a class: the
   * word `final`, or the word `class` but for a class-side reference,
   * `class.<name>` or `class(*<message>)`.
   *
   * @param {Token} first The token.
   * @returns {boolean} Whether it begins a class.
   */
  #isClassStart(first) {
    if (first.kind !== 'word') {
      return false;
    }

    return (first.text === Class.FINAL_KEYWORD)
      || ((first.text === Class.KEYWORD) && !this.#isSideRefAhead());
  }

  /**
   * Tells whether what follows the word `class`, just read, makes it a
   * class-side reference, and not the start of a class.
   *
   * @returns {boolean} Whether it does.
   */
  #isSideRefAhead() {
    const next = this._prot_peek();

    return next.isPunctuation('.') || next.isPunctuation('(');
  }

  /**
   * Marks a statement written with `unused` before it as unused: a
   * declaration, a function statement, or a class statement, made anew
   * with its `unused` (see `UnusedBindings`).
   *
   * @param {FlanStatement} statement The statement.
   * @param {Token} marked The word `unused`.
   * @returns {FlanStatement} The statement, marked.
   * @throws {FlanSyntaxError} Thrown if the statement is not a definition.
   */
  #markedUnused(statement, marked) {
    if (statement.kind === 'varDef') {
      return FlanAst.withUnused(/** @type {VarDef} */ (statement));
    } else if (!this.isFunctionStatement(statement)) {
      throw FlanSyntaxError.unusedNotDefinition(marked.location);
    }

    const result = FlanAst.withUnused(/** @type {*} */ (statement));

    this.#functionStatements.add(result);

    return result;
  }

  /**
   * Makes the error for an `export` where nothing may be exported.
   *
   * @param {Token} exported The word `export`.
   * @param {boolean} atTop Whether it begins a statement of a program's top.
   * @returns {FlanSyntaxError} The error.
   */
  #exportNotAllowed(exported, atTop) {
    return (atTop && this.#isProgram)
      ? FlanSyntaxError.exportInProgram(exported.location)
      : FlanSyntaxError.exportNotInModule(exported.location);
  }

  /**
   * Gets the name an exported statement exports: a `const` declaration's,
   * or a function or class statement's.
   *
   * @param {FlanStatement} statement The statement, written after `export`.
   * @param {Token} exported The word `export`.
   * @returns {string} The name.
   * @throws {FlanSyntaxError} Thrown if the statement is a `let`, is an
   *   optional declaration, or is not a declaration, a function statement, or a
   *   class statement.
   */
  #exportedNameOf(statement, exported) {
    if (statement.kind === 'varDef') {
      const { id, mutable, opt } = /** @type {VarDef} */ (statement);

      if (mutable) {
        throw FlanSyntaxError.exportLet(exported.location);
      } else if (opt) {
        throw FlanSyntaxError.exportOptional(exported.location);
      }

      return id;
    } else if (this.isFunctionStatement(statement)) {
      return /** @type {string} */ (/** @type {*} */ (statement).id);
    }

    throw FlanSyntaxError.exportNotDefinition(exported.location);
  }

  /**
   * Parses the rest of a declaration, after the word `const` or `let`: the
   * name, an `=`, and the expression whose value the name is bound to,
   * through what ends the statement, which is left unconsumed. The name is
   * an identifier which is not a reserved word, or any name at all written
   * as `#ident("<name>")`, and one which the list has not declared already.
   * A `?`, before the name or, where there is a guard, before that, makes the
   * declaration optional: the name is bound to `void` where the expression
   * produces `void` (see `VarDef`). A `let` declares a variable, which an
   * assignment may change; an optional one may omit the `=` and expression,
   * and its variable starts out holding `void`.
   *
   * @param {Token} keyword The `const` or `let`.
   * @param {?string} closer The closing delimiter of the block the
   *   declaration is in, `}`, or `null` for none.
   * @param {?string} [doc] The text of its doc comment, to keep in the
   *   node, or `null` (the default) for none.
   * @returns {VarDef} The declaration.
   */
  #parseDeclaration(keyword, closer, doc = null) {
    const mutable = (keyword.text === VarDef.LET_KEYWORD);

    this._prot_endAtLineBreaks();

    const nameMark  = this._prot_consumePunctuation('?');
    const nameToken = this._prot_next();
    const name      = this.#nameFrom(nameToken);

    if (this.#declared.has(name)) {
      throw FlanSyntaxError.redeclaration(
        VarRef.variableTextOf(name), nameToken.location);
    }

    this.#checkNotBlockName(name, nameToken.location);

    const { guard, opt } = this.#parseDeclGuard(nameMark);

    let kind = VarDef.KEYWORD;

    if (mutable) {
      kind = opt
        ? LanguageParser.#LET_OPT_DECLARATION
        : VarDef.LET_KEYWORD;
    }

    if (mutable && !this._prot_peek().isPunctuation('=')) {
      if (!opt) {
        throw FlanSyntaxError.letWithoutValue(
          VarRef.variableTextOf(name),
          VarRef.referenceTextOf(name),
          (guard === null) ? null : VarRef.referenceTextOf(guard.id),
          nameToken.location);
      }

      // `let ?<name>` (or `let <name> :: ?<guard>`) alone: the variable
      // starts out holding `void`, as the expression `void` (the empty block)
      // produces. There is no expression whose end would be checked.
      const span  = this.#spanOf(keyword.position);
      const after = this._prot_peek();

      if ((after.kind !== 'end') && !after.isPunctuation(';')
          && !((closer !== null) && after.isPunctuation(closer))) {
        throw this._prot_mismatch(after, (closer === null)
          ? 'end of statement'
          : `end of statement or \`${closer}\``);
      }

      this.#declared.set(name, kind);

      return VarDef.of(
        name, Block.of([], null, span), span, true, true, doc, false, guard);
    }

    this._prot_expectPunctuation('=');

    // We skip to the expression's first token, stopping at a line break as
    // the tokenizer does before a token (see `#parseOperatorChain()`).
    this._prot_endAtLineBreaks();
    this._prot_tokenizer.atEnd();

    const parsed = this.parseExpression(true, closer);

    // The name is in scope from the statement after this one, so we note
    // it only now.
    this.#declared.set(name, kind);

    const expr = this.expressionOf(parsed);

    return VarDef.of(name, expr,
      this.#spanOf(keyword.position), opt, mutable, doc, false, guard);
  }

  /**
   * Parses an expression statement, from its first token (already read),
   * through what ends it, which is left unconsumed; or an assignment, if the
   * statement is a variable's name (an identifier, or the form
   * `#ident("<name>")`) followed by an `=` or a compound assignment operator
   * (such as `+=`). An expression which is a named `fn` or class and
   * nothing else is a function or class statement (see {@link
   * #statementOf}).
   *
   * @param {Token} first The statement's first token.
   * @param {?string} closer The closing delimiter of the block the
   *   statement is in, `}`, or `null` for none.
   * @param {?Token} [docToken] The doc comment before the statement, or
   *   `null` (the default) for none: a class or function beginning the
   *   statement takes it (see {@link #parseFunctionRest}), which
   *   {@link #documented} lets stand only for a class or function
   *   statement.
   * @returns {FlanStatement} The statement.
   */
  #parseExpressionStatement(first, closer, docToken = null) {
    this.#noteSigned(first);
    this.#statementStart = first.position;

    const primary = this.#isClassStart(first)
      ? this.#parseClassRest(first, this.#docTextOf(docToken))
      : this.#primaryFrom(first, closer, true, false, docToken);

    if ((primary.kind === 'varRef') && !first.isPunctuation('(')
        && LanguageParser.#isAssignmentOperator(this._prot_peek())) {
      return this.#parseAssignmentRest(
        /** @type {VarRef} */ (primary), first, closer);
    }

    const outerNesting = this.#statementNesting;

    this.#statementNesting = this.#nesting;

    const parsed =
      this.parseExpression(true, closer, false, primary, first.position);

    this.#statementNesting = outerNesting;

    return /** @type {FlanStatement} */ (
      this.#statementOf(this.expressionOf(parsed)));
  }

  /**
   * Parses the rest of an assignment, after its variable's name, from the
   * `=`: the expression whose value is assigned, or `?` and one operand
   * (whose value may be `void`), through what ends the statement, which is
   * left unconsumed. Or, from a compound assignment operator (an arithmetic
   * or bitwise operator followed by `=`, such as `+=`), the expression whose
   * value is the operator's right operand, with the variable's value as its
   * left: `x += e` is `x = x + (e)`, the variable read once, as an
   * assignment of the operator's call, so that the operator's `void` rules
   * apply (the variable's value and the expression's each must be a value).
   * The name must be that of a variable (a `let`'s) in scope where the
   * assignment is, as declared by a statement before it in its scope or one
   * around it; or of an instance or static variable of a class it is in the
   * body of, before it or after (which `ClassChecks` says where may be
   * assigned); and for `?`, of one of those which may hold `void` (one a
   * `let ?` declares, say). Any other name is a syntax error: a `const`, an
   * argument, a function's name, or a name no `let` declares (as a name bound
   * by the environment is not). In a class's body, a name which nothing in
   * the body so far declares may yet be a member's, so that the check waits
   * for the body's end (see {@link #settleAssignments}); but no
   * member's name begins with a reserved word (`this`, `breaker x`).
   *
   * @param {VarRef} target The variable's reference, as parsed.
   * @param {Token} first The statement's first token.
   * @param {?string} closer The closing delimiter of the block the
   *   statement is in, `}`, or `null` for none.
   * @returns {VarSet|VarDef} The assignment, or the implicit `let`
   *   declaration in REPL mode.
   */
  #parseAssignmentRest(target, first, closer) {
    const lastRef = this.#lastNamespaceRef;

    if ((lastRef !== null) && (lastRef.node === target)) {
      // A namespace's binding, which is an import's, and may not be assigned.
      const { namespace, key } = lastRef;

      const shown =
        `${VarRef.variableTextOf(namespace)}.${IdentifierUtil.nameTextOf(key)}`;

      throw FlanSyntaxError.notAssignable(shown, 'import', first.location);
    }

    const name    = target.id;
    const kind    = this.#declarationOf(name);
    const depth   = this.#depthOf(name);
    const inClass = this.#classScopes.at(-1);
    const waits   = (inClass !== undefined) && (depth < inClass.depth)
      && !LanguageParser.#isReservedWord(first.text);

    // At a REPL entry's top level, plain `x = expr` on an undeclared name
    // declares `x` as a `let`.
    if (this.#replMode && (this.#outerScopes.length === 1) && (kind === null)
        && this._prot_peek().isPunctuation('=')) {
      return this.#parseImplicitLetRest(name, first, closer);
    }

    if (!waits) {
      LanguageParser.#checkAssignable(name, kind, first, null);
    }

    const operator = this._prot_next().text;

    // We skip to the expression's first token, stopping at a line break as
    // the tokenizer does before a token (see `#parseOperatorChain()`).
    this._prot_endAtLineBreaks();
    this._prot_tokenizer.atEnd();

    const mark = (operator === '=')
      ? this._prot_consumePunctuation('?')
      : null;

    if (waits) {
      inClass.assignments.push({ name, kind, depth, first, mark });
    } else {
      LanguageParser.#checkAssignable(name, kind, first, mark);
    }

    if (operator !== '=') {
      const method = /** @type {string} */ (
        LanguageParser.#COMPOUND_ASSIGNMENTS.get(operator));
      const expr   = this.expressionOf(this.parseExpression(true, closer));
      const span   = this.#spanOf(first.position);
      const call   = Call.of(Intrinsics.of(), method, [target, expr], span);

      return VarSet.of(name, call, span, false);
    }

    const expr = (mark === null)
      ? this.expressionOf(this.parseExpression(true, closer))
      : this.#parseMarkedResult(true, closer, false);

    return VarSet.of(name, expr, this.#spanOf(first.position), mark !== null);
  }

  /**
   * Checks the assignments in a class's body which waited for its end, as
   * every member's name is in scope in all of the body's code: each whose
   * name a member has is that member's. Another waits further if it is in the
   * body of a class around this one, whose member it may be; or else is of
   * what was in scope where it is written.
   *
   * @param {ClassScope} scope The class's scope, whose names are those {@link
   *   #declared} has.
   * @throws {FlanSyntaxError} Thrown if one breaks a rule.
   */
  #settleAssignments(scope) {
    const around = this.#classScopes.at(-2);

    for (const assignment of scope.assignments) {
      const { name, kind, depth, first, mark } = assignment;
      const member = this.#declared.get(name);

      if (member !== undefined) {
        LanguageParser.#checkAssignable(name, member, first, mark);
      } else if ((around !== undefined) && (depth < around.depth)) {
        around.assignments.push(assignment);
      } else {
        LanguageParser.#checkAssignable(name, kind, first, mark);
      }
    }
  }

  /**
   * Gets how deep the scope is which declares a name where the text being
   * parsed is: how many scopes are around the nearest one which declares it.
   *
   * @param {string} name The name.
   * @returns {number} The depth, or `-1` if no scope declares the name.
   */
  #depthOf(name) {
    return this.#declared.has(name)
      ? this.#outerScopes.length
      : this.#outerScopes.findLastIndex((scope) => scope.has(name));
  }

  /**
   * Gets what declares a name where the text being parsed is: the nearest
   * declaration of it, in the scope being parsed or the nearest one around
   * it which declares it, as {@link #declared} notes it, or `null` if no
   * declaration in the text so far is in scope (the name may yet be bound
   * by the environment the text is evaluated in).
   *
   * @param {string} name The name.
   * @returns {?string} What declares it, or `null` for nothing.
   */
  #declarationOf(name) {
    const here = this.#declared.get(name);

    if (here !== undefined) {
      return here;
    }

    for (let i = this.#outerScopes.length - 1; i >= 0; i--) {
      const found = this.#outerScopes[i].get(name);

      if (found !== undefined) {
        return found;
      }
    }

    return null;
  }

  /**
   * Parses the rest of a REPL top-level assignment `x = expr` on an undeclared
   * name, treating it as `let x = expr`.
   *
   * @param {string} name The variable's name.
   * @param {Token} first The name's first token.
   * @param {?string} closer The closing delimiter of the block (`null`).
   * @returns {VarDef} The mutable declaration.
   */
  #parseImplicitLetRest(name, first, closer) {
    this.#checkNotBlockName(name, first.location);
    this._prot_next();
    this._prot_endAtLineBreaks();
    this._prot_tokenizer.atEnd();

    const expr = this.expressionOf(this.parseExpression(true, closer));

    this.#declared.set(name, VarDef.LET_KEYWORD);

    return VarDef.of(name, expr, this.#spanOf(first.position), false, true);
  }

  /**
   * Parses one operand, which is to say an expression with no binary
   * operator of its own (one inside its parentheses, or inside an
   * argument, is not its own): a `primary` and the getter calls, method
   * calls, bracket forms, and calls which follow it, and the presence test
   * `?` which may end them (see {@link #presenceTestAhead}); or a prefix
   * operator and its operand, which {@link #primaryFrom} reads whole, as the
   * `primary` of an operand which nothing follows. It ends where the
   * expression does (see {@link #parseExpression}), or at a binary
   * operator, which is left unconsumed like what ends the expression.
   *
   * @param {boolean} inList Whether the expression is one of a list.
   * @param {?string} closer What closing delimiter ends the expression.
   * @param {boolean} commaEnds Whether a `,` ends the expression too.
   * @param {?FlanExpression} [givenPrimary] The `primary`, if it has been
   *   read already.
   * @param {?number} [givenStart] The position of the given `primary`'s first
   *   token, if there is one.
   * @param {boolean} [isPart] Whether the operand is part of a larger
   *   expression, as the default has it, so that a form which stands bare (see
   *   {@link #bareForms}) may not begin it.
   * @returns {ParsedExpression & { operator: ?string }} The operand's node,
   *   where its text starts and ends, and the binary operator the operand
   *   ended at, or `null` if it ended with the expression. (An operand whose
   *   text begins with a sign or a prefix operator has its start noted in
   *   `_prot_signedStarts`, for a base of `**`; noting it there rather than
   *   returning it keeps this method's frame, which recurs for each level of
   *   nested parentheses, as small as it was.)
   */
  #parseOperand(inList, closer, commaEnds, givenPrimary = null,
      givenStart = null, isPart = true) {
    if (inList) {
      this._prot_endAtLineBreaks();
    }

    let node  = givenPrimary;
    let start = givenStart;

    if (node === null) {
      const token = this._prot_next();

      if (isPart) {
        this.#checkNotBareForm(token);
      }

      start = token.position;
      this.#noteSigned(token);
      node  = this.#primaryFrom(token, closer, inList, commaEnds);
    }

    // Each form which follows is a call of a method of the value before it
    // (see `Call`), whose text is all of the operand's so far.
    let bare = true;

    for (;;) {
      if (inList) {
        this._prot_endAtLineBreaks();
      }

      // The operand so far ends here, with its last token. What ends it is
      // left unread, so that the operand's text and the stream end there,
      // before any whitespace and comments after it.
      const end  = this._prot_stream.position;
      const next = this._prot_peek();

      if (this.#endsExpression(next, inList, closer, commaEnds)
          || (next.isPunctuation('?') && !this.#presenceTestAhead())) {
        // A `?` which begins no presence test is a conditional's, which
        // `parseExpression()` reads.
        return { node, bare, operator: null, start, end };
      } else if (this.#bareForms.has(node) && (next.kind !== 'malformed')) {
        throw this.#errorAfterBareForm(node, next);
      } else if (LanguageParser.#isBinaryOperator(next)) {
        return { node, bare, operator: next.text, start, end };
      }

      const token = this._prot_next();
      let   name;
      let   args;

      /** @type {Array<?TextSpan>} */
      let   argSpans  = [];
      let   argsStart = null;

      if (token.isPunctuation('[')) {
        ({ name, args } = this.#parseBracketRest());
      } else if (token.isPunctuation('.')) {
        const written = this.#parseMemberName();
        const open    = this._prot_consumePunctuation('(');

        if (open !== null) {
          this.#checkNotApplied();
          name      = written;
          argsStart = open.position;
          ({ args, spans: argSpans } = this.#parseArgs());
        } else {
          name = `${Call.GETTER_PREFIX}${written}`;
          args = [];
        }
      } else if (token.isPunctuation('(')
          && this._prot_peek().isPunctuation('*')) {
        // The application of a message, `(*<message>)`.
        node = Call.ofMessage(node, this.#parseAppliedMessage(),
          this.#spanOf(start));
        bare = false;
        continue;
      } else if (token.isPunctuation('(')) {
        name      = Call.CALL_METHOD;
        argsStart = token.position;
        ({ args, spans: argSpans } = this.#parseArgs());
      } else if (token.isPunctuation('?')) {
        // The presence test, `x?` (see `#presenceTestAhead()`), which ends
        // the operand's postfix forms.
        const span = this.#spanOf(start);
        const form = Call.of(IsVoid.of(node, span),
          LanguageParser.#PRESENCE_METHOD, [], span);

        this.#prefixForms.set(form, '?');

        if (inList) {
          this._prot_endAtLineBreaks();
        }

        const after = this._prot_peek();

        if (after.isPunctuation('.') || after.isPunctuation('[')
            || after.isPunctuation('(')) {
          throw FlanSyntaxError.afterPresenceTest(
            after.text, after.location);
        }

        node = form;
        bare = false;
        continue;
      } else {
        throw LanguageParser.#afterOperandError(token, inList, closer,
          commaEnds, inList && (this.#nesting === this.#statementNesting));
      }

      node = this.#callNodeOf(node, name, args, argSpans, argsStart, start);
      bare = false;
    }
  }

  /**
   * Indicates whether a token, after a complete operand, ends the expression
   * (see {@link #parseExpression}).
   *
   * @param {Token} next The token, not yet consumed.
   * @param {boolean} inList Whether the expression is one of a list.
   * @param {?string} closer What closing delimiter ends the expression.
   * @param {boolean} commaEnds Whether a `,` ends the expression too.
   * @returns {boolean} `true` iff so.
   * @throws {FlanSyntaxError} Thrown if it is the end of the text, with the
   *   delimiter which must end the expression missing.
   */
  #endsExpression(next, inList, closer, commaEnds) {
    if (next.kind === 'end') {
      // In a list (a block's statements among them), the end token is also a
      // line break's, which ends the statement; the block finds a true end of
      // the text missing its `}`.
      if ((closer !== null) && !inList) {
        throw this._prot_mismatch(next,
          LanguageParser.#expressionEnds(closer, commaEnds));
      }

      return true;
    }

    return (inList && next.isPunctuation(';'))
      || ((closer !== null) && next.isPunctuation(closer))
      || ((closer === ']') && LanguageParser.#isSliceToken(next))
      || (commaEnds && next.isPunctuation(','));
  }

  /**
   * Makes the node for a call of a method on a target, from its arguments
   * as written (see {@link #parseArgs}): a `Call` whose message is a
   * `Message` node if its shape is known as written, and otherwise one whose
   * message is a call of the intrinsics object's method `message` (see
   * `Call.applyOf()`).
   *
   * @param {FlanExpression} target The target.
   * @param {string} name The method's name.
   * @param {Array<FlanExpression|SpreadItem|OptItem|KeywordItem>} args The
   *   arguments, as written.
   * @param {Array<?TextSpan>} argSpans The arguments' spans.
   * @param {?number} argsStart Where the argument list starts, or `null` if
   *   it has none (a getter call or the bracket form).
   * @param {?number} start Where the call's text starts.
   * @returns {Call} The node.
   */
  #callNodeOf(target, name, args, argSpans, argsStart, start) {
    // Keyword arguments come after all the positional ones. A call whose
    // shape is known as written has a `Message` node, with its keyword
    // arguments as pairs; any other has a message made at run time, whose
    // arguments and keyword arguments are each one expression.
    const keywords   = /** @type {Array<KeywordItem>} */ (
      args.filter((arg) => (arg instanceof KeywordItem)));
    const count      = args.length - keywords.length;
    const positional = args.slice(0, count);

    if (LanguageParser.#isStaticShape(args)) {
      return Call.of(target, name, /** @type {*} */ (positional),
        this.#spanOf(start), LanguageParser.#keywordPairsOf(keywords));
    }

    const argsSpan = this.#spanOf(argsStart);

    if (keywords.length !== 0) {
      return Call.applyOf(target, name,
        (count === 0)
          ? Literal.of(new FabricArray([]), argsSpan)
          : this.#argsNodeOf(
            /** @type {Array<FlanExpression|SpreadItem|OptItem>} */
            (positional), argSpans.slice(0, count), argsSpan),
        this.#spanOf(start),
        this.#keywordsNodeOf(keywords, argsSpan));
    }

    // With no keyword arguments, the arguments are all positional.
    return Call.applyOf(target, name,
      this.#argsNodeOf(
        /** @type {Array<FlanExpression|SpreadItem|OptItem>} */ (args),
        argSpans, argsSpan),
      this.#spanOf(start));
  }

  /**
   * Parses the rest of an expression whose first operand ended at a binary
   * operator: the operator, another operand, and so on to the end of the
   * expression. Binary operators come in clusters (see
   * {@link #BINARY_OPERATORS}), and every operator of an expression must be
   * of the first one's cluster: an expression which mixes clusters is a
   * syntax error, and the operands of one cluster's operators are joined to
   * those of another's only by parentheses. (An operand is read with no
   * operator in it, never by reading an expression, so that no operator
   * can come to bind tighter than another by how this is written.)
   *
   * A chain of `??` is a `void` wrangler ({@link VoidWrangler}); a chain of
   * boolean operators, with comparisons as their operands, or one
   * comparison alone, makes calls and `if`s by their precedence
   * ({@link #parseLogical}); and a chain of arithmetic operators, or of
   * bitwise ones, or of `as`, makes calls by their precedence
   * ({@link #parseLeveled}). The conjuncts, the comparison operators
   * (`instanceof` among them), are the operators which may stand in another
   * cluster's chain: their forms are operands of `&&` and `||` without
   * parentheses, as {@link #BINARY_OPERATORS} marks them (see
   * {@link #isConjunct}).
   *
   * A prefix operator's form is not in any cluster, and may be an operand of a
   * comparison without parentheses. Before a `??`, though, it must be in
   * parentheses: `!a ?? b` would be `(!a) ?? b`, whose alternative is never
   * used (the form produces a value or fails), where `!(a ?? b)` is what was
   * most likely meant. So we take it as mixing the two operators.
   *
   * The `::` of a guard check is taken for a binary operator of a cluster by
   * itself ({@link #parseGuardCheckRest}), so that it mixes with no other.
   *
   * @param {ParsedExpression & { operator: ?string }} first The first
   *   operand, as {@link #parseOperand} returned it, with its operator.
   * @param {boolean} inList Whether the expression is one of a list.
   * @param {?string} closer What closing delimiter ends the expression.
   * @param {boolean} commaEnds Whether a `,` ends the expression too.
   * @param {boolean} isPart Whether the expression is part of a conditional.
   * @returns {ParsedExpression} What the operators make, a `void` wrangler
   *   or the call of the comparison's intrinsic, and where the text of all
   *   of it starts and ends.
   */
  #parseOperatorChain(first, inList, closer, commaEnds, isPart) {
    const operator = /** @type {string} */ (first.operator);

    if (LanguageParser.#isConjunct(operator)) {
      return this.#parseLogical(first, inList, closer, commaEnds);
    }

    switch (LanguageParser.#BINARY_OPERATORS.get(operator)?.cluster) {
      case 'boolean': {
        return this.#parseLogical(first, inList, closer, commaEnds);
      }

      case 'arithmetic':
      case 'bitwise':
      case 'coercion': {
        return this.#parseLeveled(first, inList, closer, commaEnds);
      }

      case 'guardCheck': {
        return this.#parseGuardCheckRest(
          first, inList, closer, commaEnds, isPart);
      }
    }

    const operands = [this.expressionOf(first)];
    let   end      = first.end;

    for (let operand = first; operand.operator !== null; /*empty*/) {
      const token    = this._prot_next();
      const prefixOp =
        this.#prefixForms.get(/** @type {*} */ (operand.node));

      if (operand.operator !== operator) {
        throw FlanSyntaxError.mixedOperators(
          operator, operand.operator, token.location);
      } else if (prefixOp !== undefined) {
        throw FlanSyntaxError.mixedOperators(
          prefixOp, operator, token.location);
      }

      this.#skipToOperand(inList);

      operand = this.#parseOperand(inList, closer, commaEnds);

      operands.push(this.expressionOf(operand));
      end = operand.end;
    }

    const { start } = first;

    return {
      node:  VoidWrangler.of(operands, this.#spanOf(start, end)),
      bare: false,
      start,
      end
    };
  }

  /**
   * Checks that an operand which is the left operand of a comparison or of
   * `as` is not a prefix operator's form without parentheses (`!a == b`,
   * `-x as Int`), which is a mixing of the two operators, as with `??`. A
   * presence test (`a? == b`) is not a prefix operator, and stands.
   *
   * @param {ParsedExpression & { operator: ?string }} operand The left
   *   operand, with the operator after it.
   * @param {object} location Where the operator is.
   */
  #checkNoPrefixLeft(operand, location) {
    const prefixOp = this.#prefixForms.get(/** @type {*} */ (operand.node));

    // A presence test (`a?`, marked `?` here, as before a `??`) is written
    // after its operand, so `a? == b` reads only as `(a?) == b`.
    if ((prefixOp !== undefined) && (prefixOp !== '?')) {
      throw FlanSyntaxError.mixedOperators(
        prefixOp, /** @type {string} */ (operand.operator), location);
    }
  }

  /**
   * Parses the rest of a guard check, `<operand> :: <guard>`, from its `::`:
   * the guard, a bare `name` with a `?` before it if the operand may produce
   * `void`, and then nothing more of the expression. What the operand and the
   * guard each are would be in doubt beside any operator, since a guard may
   * come to have operators of its own; so a guard check has none, neither
   * before its `::` nor after its guard, but in parentheses. That goes for a
   * prefix operator, a presence test, a conditional which it would be one of
   * the three parts of, and a second `::`, too.
   *
   * @param {ParsedExpression & { operator: ?string }} first The operand, as
   *   {@link #parseOperand} returned it.
   * @param {boolean} inList Whether the expression is one of a list.
   * @param {?string} closer What closing delimiter ends the expression.
   * @param {boolean} commaEnds Whether a `,` ends the expression too.
   * @param {boolean} isPart Whether the expression is part of a conditional.
   * @returns {ParsedExpression} The guard check, and where its text starts and
   *   ends.
   */
  #parseGuardCheckRest(first, inList, closer, commaEnds, isPart) {
    const operator = GuardCheck.OPERATOR;
    const token    = this._prot_next();
    const before   = this.#prefixForms.get(/** @type {*} */ (first.node))
      ?? (isPart ? '?' : null);

    if (before !== null) {
      throw FlanSyntaxError.mixedOperators(before, operator, token.location);
    }

    const mark = this.#parseGuardMark(inList);
    const word = this._prot_peek();

    if (LanguageParser.#isVoidWord(word)) {
      throw FlanSyntaxError.voidCheckGuard(word.location);
    }

    const { start } = first;
    const guard     = this.#parseMarkedGuard(mark);
    const end       = this._prot_stream.position;
    const node      =
      GuardCheck.of(this.expressionOf(first), guard, this.#spanOf(start, end));

    if (inList) {
      this._prot_endAtLineBreaks();
    }

    const next = this._prot_peek();

    if (this.#endsExpression(next, inList, closer, commaEnds)) {
      return { node, bare: false, start, end };
    } else if (next.isPunctuation('?')
        || LanguageParser.#isBinaryOperator(next)) {
      throw FlanSyntaxError.mixedOperators(operator, next.text, next.location);
    }

    // Reading the token is what throws if it is not a well-formed one.
    throw LanguageParser.#afterOperandError(this._prot_next(), inList, closer,
      commaEnds, inList && (this.#nesting === this.#statementNesting), false);
  }

  /**
   * Parses the rest of an expression whose first operand ended at a
   * conjunct (a comparison operator or `instanceof`, see
   * {@link #isConjunct}) or a boolean operator: the operators and operands
   * that follow, each operator a conjunct or one of `&&` and `||`, joined
   * by precedence: conjuncts binding tightest, then `&&`, then `||`, the
   * last two from the left. Two conjuncts with only an operand between
   * them are a syntax error: a chain, of two comparisons (`a == b == c`) or
   * two `instanceof`s, or else a mix of the two clusters (`x instanceof C
   * == true`). An operator of another cluster (`as` included) is a syntax
   * error too.
   *
   * A comparison or `instanceof` makes a call of the intrinsics object's
   * method the operator names, which is how the manual defines the form:
   * `a :==: b` is `intrinsics."infix :==:"(a, b)`, but with the intrinsics
   * object itself as the target (an `Intrinsics` node), not a variable.
   * `&&` and `||` make `If`s, which both evaluate only what they need and
   * require a `boolean` on each side: `a && b` is `if (a) { if (b) { true }
   * else { false } } else { false }`, and `a || b` is `if (a) { true } else
   * { if (b) { true } else { false } }`. Each node's span covers its two
   * operands and the operator.
   *
   * @param {ParsedExpression & { operator: ?string }} first The first
   *   operand, as {@link #parseOperand} returned it, with its operator.
   * @param {boolean} inList Whether the expression is one of a list.
   * @param {?string} closer What closing delimiter ends the expression.
   * @param {boolean} commaEnds Whether a `,` ends the expression too.
   * @returns {ParsedExpression} What the operators make, and where the text
   *   of all of it starts and ends.
   */
  #parseLogical(first, inList, closer, commaEnds) {
    const operators = LanguageParser.#BINARY_OPERATORS;
    const firstOp   = /** @type {string} */ (first.operator);

    /** @type {Array<{ node: FlanExpression, start: ?number, end: number }>} */
    const operands = [
      { node: this.expressionOf(first), start: first.start, end: first.end }
    ];
    /** @type {Array<string>} */
    const ops      = [];

    for (let operand = first; operand.operator !== null; /*empty*/) {
      const { location } = this._prot_next();
      const operator     = operand.operator;
      const conjunct     = LanguageParser.#isConjunct(operator);
      const previous     = (ops.length === 0) ? null : ops[ops.length - 1];

      if (!conjunct && (operators.get(operator)?.cluster !== 'boolean')) {
        throw FlanSyntaxError.mixedOperators(firstOp, operator, location);
      } else if (conjunct && LanguageParser.#isConjunct(previous)) {
        // Two comparisons with only an operand between them: a chain.
        throw FlanSyntaxError.chainedComparisons(location);
      } else if (conjunct) {
        // A prefix operator's form as the left operand of a comparison must
        // be in parentheses: `!a == b` would be `(!a) == b`, and `!x
        // instanceof C` `(!x) instanceof C`, where `!(a == b)` is as likely
        // meant. So we take it as mixing the two operators, as `??` does.
        this.#checkNoPrefixLeft(operand, location);
      }

      ops.push(operand.operator);
      this.#skipToOperand(inList);

      operand = this.#parseOperand(inList, closer, commaEnds);

      operands.push(
        { node: this.expressionOf(operand), start: operand.start,
          end: operand.end });
    }

    const trueNode  = Literal.of(FabricBoolean.TRUE);
    const falseNode = Literal.of(FabricBoolean.FALSE);

    // Makes the node for an operator and its two operands.
    const nodeOf = (operator, left, right, span) => {
      switch (operator) {
        case '&&': {
          return If.of(left.node,
            If.of(right.node, trueNode, falseNode, span), falseNode, span);
        }

        case '||': {
          return If.of(left.node, trueNode,
            If.of(right.node, trueNode, falseNode, span), span);
        }

        default: {
          const methodName =
            /** @type {string} */ (LanguageParser.#methodOf(operator));

          return Call.of(Intrinsics.of(), methodName,
            [left.node, right.node], span);
        }
      }
    };

    // Joins the operands around the operators that `matches` accepts, from
    // the left.
    const join = (matches) => {
      LanguageParser.#joinAround(operands, ops, matches, false,
        (op, left, right) => {
          const span = this.#spanOf(left.start, right.end);

          return {
            node:  nodeOf(op, left, right, span),
            start: left.start,
            end:   right.end
          };
        });
    };

    join((op) => LanguageParser.#isConjunct(op));
    join((op) => op === '&&');
    join((op) => op === '||');

    const [{ node, start, end }] = operands;

    return { node, bare: false, start, end };
  }

  /**
   * Parses the rest of an expression whose first operand ended at an
   * arithmetic or bitwise operator, or `as`: the operators and operands that
   * follow, all of them of that operator's cluster (for `as`, all of them
   * `as`, an `instanceof` standing beside it only in parentheses), joined by
   * precedence and, within a level, from the left, but for `**`, which joins
   * from the right (`a ** b ** c` is `a ** (b ** c)`). Arithmetic: `**`
   * binds tighter than `*` and `/`, which bind tighter than `+` and `-`.
   * Bitwise, as in JS: `<<` and `>>` bind tighter than `&`, which binds
   * tighter than `^`, which binds tighter than `|`. `as` joins from the
   * left. A base of `**` whose text begins with a sign or a prefix operator
   * (`-2 ** 2`, `-a ** 2`) is a syntax error, as it would read as the
   * negation of the power but be the power of the negation; it goes in
   * parentheses. Each operator makes a call
   * of the intrinsics object's method it names, as for a comparison (see
   * {@link #parseLogical}): `a + b` is `intrinsics."infix +"(a, b)`, with
   * an `Intrinsics` node as the target. An operator of another cluster is a
   * syntax error. Each call's span covers its two operands and the operator.
   *
   * @param {ParsedExpression & { operator: ?string }} first The first
   *   operand, as {@link #parseOperand} returned it, with its operator.
   * @param {boolean} inList Whether the expression is one of a list.
   * @param {?string} closer What closing delimiter ends the expression.
   * @param {boolean} commaEnds Whether a `,` ends the expression too.
   * @returns {ParsedExpression} The calls, and where the text of all of it
   *   starts and ends.
   */
  #parseLeveled(first, inList, closer, commaEnds) {
    const operators = LanguageParser.#BINARY_OPERATORS;
    const cluster   =
      operators.get(/** @type {string} */ (first.operator))?.cluster;

    const signedStarts = this._prot_signedStarts;

    /**
     * @type {Array<{ node: FlanExpression, start: ?number, end: number,
     *   signed: boolean }>}
     */
    const operands  = [{
      node:   this.expressionOf(first),
      start:  first.start,
      end:    first.end,
      signed: (first.start !== null) && signedStarts.has(first.start)
    }];
    /** @type {Array<string>} */
    const ops       = [];

    for (let operand = first; operand.operator !== null; /*empty*/) {
      const token = this._prot_next();
      const info  = operators.get(operand.operator);

      if ((info?.cluster !== cluster) || (info?.level === undefined)) {
        throw FlanSyntaxError.mixedOperators(
          /** @type {string} */ (first.operator), operand.operator,
          token.location);
      } else if (cluster === 'coercion') {
        // As for a comparison (see `#parseLogical`): `!x as C` would be
        // `(!x) as C`. An arithmetic operand may be signed (`-a + b`).
        this.#checkNoPrefixLeft(operand, token.location);
      }

      if ((operand.operator === LanguageParser.#POWER_OPERATOR)
          && /** @type {*} */ (operands.at(-1)).signed) {
        throw FlanSyntaxError.signedPowerBase(token.location);
      }

      ops.push(operand.operator);
      this.#skipToOperand(inList);

      operand = this.#parseOperand(inList, closer, commaEnds);

      operands.push({
        node:   this.expressionOf(operand),
        start:  operand.start,
        end:    operand.end,
        signed: (operand.start !== null)
          && signedStarts.has(operand.start)
      });
    }

    // Joins the operands around the operators of one level, from the left,
    // or for an operator that joins from the right (`**`), from the right.
    const join = (level) => {
      const atLevel   = (op) => operators.get(op)?.level === level;
      const fromRight = ops.some((op) =>
        atLevel(op) && (operators.get(op)?.fromRight === true));

      LanguageParser.#joinAround(operands, ops, atLevel, fromRight,
        (op, left, right) => ({
          node: Call.of(Intrinsics.of(),
            /** @type {*} */ (operators.get(op)).methodName,
            [left.node, right.node], this.#spanOf(left.start, right.end)),
          start:  left.start,
          end:    right.end,
          signed: left.signed
        }));
    };

    for (let level = 4; level >= 1; level--) {
      join(level);
    }

    const [{ node, start, end }] = operands;

    return { node, bare: false, start, end };
  }

  /**
   * Indicates whether a `:` follows, outside any parentheses, brackets, or
   * braces, before what ends the expression (the end, a `;`, a closing
   * delimiter with no opener read, or a `,` where a `,` ends it): whether a
   * conditional whose `?` was just read has its `:`. If the text ends inside a
   * delimiter, that is taken as a `:` to come, leaving the error, if any, to
   * the parse proper. It may be a line break which ends it (in a list of
   * statements, where only the parser's handling of the delimiter would carry
   * on past it), or a closer of something further out, such as the `}` of the
   * hole which this is in. Reads ahead and rewinds; consumes nothing.
   *
   * @param {boolean} commaEnds Whether a `,` ends the expression.
   * @returns {boolean} `true` iff so.
   */
  #colonAhead(commaEnds) {
    return this._prot_lookAhead(() => {
      const open = new OpenDelimiters();

      for (;;) {
        const token = this.#nextPastTemplate();

        if (token === null) {
          return true;
        } else if (token.kind === 'end') {
          return open.isAnyOpen;
        } else if (!open.isAnyOpen) {
          if (token.isPunctuation(':')) {
            return true;
          } else if (token.isCloser() || token.isPunctuation(';')
              || (commaEnds && token.isPunctuation(','))) {
            return false;
          }
        }

        if (!open.take(token)) {
          return true;
        }
      }
    });
  }

  /**
   * Indicates whether the `?` which is the next token, after an operand, is
   * the presence test `x?` rather than the start of a conditional: it is the
   * test unless the token after it can begin an operand (see
   * {@link #startsOperand}), as a conditional's `then` part must. So `x ? 1 :
   * 2` and `x ? -1 : 1` are conditionals, and `x? && y`, `x? == true`, and
   * `x? ? 1 : 2` begin with a test. In a list, where a line break ends a
   * statement, a `?` at the end of a line is a test. (So is one before a
   * `:`, as in `a ? b? : c`.) Reads ahead and rewinds; consumes nothing.
   *
   * @returns {boolean} `true` iff the `?` is a presence test.
   */
  #presenceTestAhead() {
    return this._prot_lookAhead(() => {
      this._prot_next();
      return !LanguageParser.#startsOperand(this._prot_next());
    });
  }

  /**
   * Parses the rest of a conditional, `<test> ? <then> : <else>`, if a `?`
   * follows the expression read so far, which is its test; otherwise returns
   * that expression as it is. The conditional is an `If` of the three,
   * which evaluates only the branch the test chooses, and requires a
   * `boolean` test. It binds loosest of all: the test is a whole expression
   * of operators (`a + b > c ? d : e`, `a ?? b ? c : d`); the `then` part is
   * a whole expression, conditionals included, ended by the `:`; and the
   * `else` part is a whole expression too, so that conditionals join from
   * the right (`a ? b : c ? d : e` is `a ? b : (c ? d : e)`). As an operand
   * of an operator, a conditional goes in parentheses. A keyword form (an
   * `if`, say) can't be any of its three parts except in parentheses, as it
   * can't be an operator's operand. The node's span covers all three parts.
   *
   * @param {ParsedExpression} test The expression read so far.
   * @param {boolean} inList Whether the expression is one of a list.
   * @param {?string} closer What closing delimiter ends the expression.
   * @param {boolean} commaEnds Whether a `,` ends the expression too.
   * @returns {ParsedExpression} The conditional, or `test` if no `?`
   *   follows it.
   */
  #parseConditionalRest(test, inList, closer, commaEnds) {
    if (inList) {
      this._prot_endAtLineBreaks();
    }

    if (this._prot_consumePunctuation('?') === null) {
      return test;
    }

    this.#checkNotBare(test.node);
    this.#skipToOperand(inList);

    const first = this._prot_peek();

    if ((first.isPunctuation('[') || first.isPunctuation('('))
        && !this.#colonAhead(commaEnds)) {
      // A `[` or `(` right after the `?` begins the `then` part, but with no
      // `:` to follow, `x?[k]` or `x?(a)` was surely meant as a postfix form
      // on a presence test, which needs parentheses.
      throw FlanSyntaxError.afterPresenceTest(first.text, first.location);
    }

    const thenPart =
      this.parseExpression(inList, ':', commaEnds, null, null, true);

    if (inList) {
      this._prot_endAtLineBreaks();
    }

    const colon = this._prot_next();

    if (!colon.isPunctuation(':')) {
      throw this._prot_mismatch(colon, '`:`');
    }

    this.#skipToOperand(inList);

    const elsePart =
      this.parseExpression(inList, closer, commaEnds, null, null, true);

    const { start } = test;
    const { end }   = elsePart;

    const node = If.of(test.node, thenPart.node, elsePart.node,
      this.#spanOf(start, end));


    return { node, bare: false, start, end };
  }

  /**
   * Skips to the first token of an operand which follows a binary operator,
   * as the tokenizer does before a token (its `atEnd()` does just that),
   * which in a list stops at a line break, where the text ends and the
   * expression is incomplete.
   *
   * @param {boolean} inList Whether the expression is one of a list.
   */
  #skipToOperand(inList) {
    if (inList) {
      this._prot_endAtLineBreaks();
    }
    this._prot_tokenizer.atEnd();
  }

  /**
   * Indicates whether a `:` follows a token which is a whole value, as one does
   * an indexed entry's index.
   *
   * @param {Token} token The token, which was just read, and which is the
   *   stream's latest again after this.
   * @returns {boolean} `true` iff so.
   */
  #isBeforeColon(token) {
    if ((token.kind === 'punctuation') || (token.kind === 'templateOpen')) {
      return false;
    }

    // Looking ahead makes the token after this one the stream's latest, where
    // reading an expression which begins with this one starts from it again.
    this._prot_stream.resetToken();

    const result = this._prot_lookAhead(() => {
      this._prot_next();
      return this._prot_peek().isPunctuation(':');
    });

    this._prot_next();

    return result;
  }

  /**
   * Throws if a token begins a form which stands bare (see {@link #bareForms}),
   * as an operand of another expression: such a form is an operand only in
   * parentheses.
   *
   * @param {Token} token The operand's first token, just read.
   */
  #checkNotBareForm(token) {
    if ((token.kind !== 'word')
        || !LanguageParser.#BARE_FORM_WORDS.has(token.text)
        || ((token.text === Class.KEYWORD) && !this.#isClassStart(token))) {
      return;
    }

    throw FlanSyntaxError.formNotOperand(token.text, token.location);
  }

  /**
   * Throws if a node is a form which stands bare (see {@link #bareForms}), as
   * the operand of an operator: such a form is an operand only in
   * parentheses.
   *
   * @param {FlanExpression} node The operand's node.
   */
  #checkNotBare(node) {
    const keyword = this.#bareForms.get(node);

    if (keyword !== undefined) {
      throw FlanSyntaxError.formNotOperand(
        this.#bareWordOf(node), keyword.location);
    }
  }

  /**
   * Makes the error for a form which stands bare (see {@link #bareForms}), not
   * in parentheses, with a token after it which does not end the expression.
   * After an `if`, a `while`, or a `try`, a word which goes on with an `if` or
   * a `try` is meant to do so, where this one can't be gone on with. Anything
   * else would make the form an operand.
   *
   * @param {FlanExpression} node The form's node.
   * @param {Token} next The token after it.
   * @returns {FlanSyntaxError} The error.
   */
  #errorAfterBareForm(node, next) {
    const word = this.#bareWordOf(node);

    if ((next.kind === 'word')
        && LanguageParser.#CONTINUABLE_WORDS.has(word)) {
      switch (next.text) {
        case If.ELSE_KEYWORD: {
          return FlanSyntaxError.elseWithoutIf(next.location);
        }

        case Try.CATCH_KEYWORD:
        case Try.FINALLY_KEYWORD: {
          return FlanSyntaxError.catchWithoutTry(next.text, next.location);
        }
      }
    }

    return FlanSyntaxError.formNotOperand(word, next.location);
  }

  /**
   * Gets the first word of a form which stands bare (see {@link #bareForms}),
   * for an error which names it: its first token's text, but `fn` for a
   * function (a class's method is begun by another word). Called only when
   * such an error is being made.
   *
   * @param {FlanExpression} node The form's node.
   * @returns {string} The word.
   */
  #bareWordOf(node) {
    return (node.kind === 'function')
      ? FunctionNode.KEYWORD
      : /** @type {Token} */ (this.#bareForms.get(node)).text;
  }

  /**
   * Parses the rest of a `block`, after the word `block`, per the manual's page
   * on blocks: the name, then a block on the same line (where a line break ends
   * a statement), making a block with a breaker, bound under the name
   * `break <name>`. As for `if`, a `{` there begins a block, never a record.
   * The block is marked as standing bare, which parentheses around it undo (see
   * {@link #bareForms}).
   *
   * @param {Token} keyword The word `block`, just read.
   * @param {boolean} inList Whether the form is in a list.
   * @returns {Block} The block, with its breaker.
   */
  #parseNamedBlockRest(keyword, inList) {
    const nameToken = this._prot_next();
    const plainName = this.#nameFrom(nameToken);
    const name      = Block.breakerNameOf(plainName);

    if (this.#isVariableInScope(plainName)) {
      throw FlanSyntaxError.blockNameClash(
        VarRef.variableTextOf(plainName), nameToken.location);
    }

    if (inList) {
      this._prot_endAtLineBreaks();
    }

    const open = this._prot_expectPunctuation('{');

    this.#blockNames.push(plainName);

    let body;

    try {
      body = this._impl_parseBlockRest(open);
    } finally {
      this.#blockNames.pop();
    }

    const node = Block.of([...body.statements], body.result,
      this.#spanOf(keyword.position), name, [...body.vars], [...body.funcs],
      body.resultOpt);

    this.#bareForms.set(node, keyword);

    return node;
  }

  /**
   * Parses the rest of a named `break`, after the word `break`, per the
   * manual's page on blocks: the name of a `block` around it (which
   * {@link #blockNameAhead} has found to follow), then the value it gives, if
   * any, as for an unnamed `break` (see {@link #breakValueAfter}): none if what
   * follows ends the form, and otherwise an expression, which must produce a
   * value, or one operand marked with `?`. The invocation is a call of the
   * method `break` of the breaker bound under `break <name>`, and is marked as
   * standing bare, which parentheses around it undo (see {@link #bareForms}).
   *
   * @param {Token} keyword The word `break`, just read.
   * @param {boolean} inList Whether the form is in a list, where a line
   *   break ends it.
   * @param {?string} closer What closing delimiter ends the expression.
   * @param {boolean} commaEnds Whether a `,` ends the expression too.
   * @returns {Call} The invocation.
   */
  #parseNamedBreakRest(keyword, inList, closer, commaEnds) {
    const plainName  = this.#nameFrom(this._prot_next(), false);
    const name       = Block.breakerNameOf(plainName);
    const targetSpan = this.#spanOf(keyword.position);

    const value = this.#breakValueAfter(
      `${Loop.BREAK_KEYWORD} ${VarRef.referenceTextOf(plainName)}`,
      inList, closer, commaEnds);

    const node = this.#breakerInvocation(VarRef.of(name, targetSpan), value,
      this.#spanOf(keyword.position));

    this.#bareForms.set(node, keyword);

    return node;
  }

  /**
   * Indicates whether the name of a `block` around the point being parsed
   * follows, after the word `break` (see {@link #blockNames}). Consumes
   * nothing.
   *
   * @param {boolean} inList Whether the form is in a list, where a line
   *   break ends it.
   * @returns {boolean} `true` iff so.
   */
  #blockNameAhead(inList) {
    if (this.#blockNames.length === 0) {
      return false;
    }

    if (inList) {
      this._prot_endAtLineBreaks();
    }

    const name = this.#nameAheadElseNull();

    return (name !== null) && this.#blockNames.includes(name);
  }

  /**
   * Indicates whether a variable of a name is in scope at the point being
   * parsed: declared in the scope being parsed or one around it, or bound
   * by the program inside its imports' scope.
   *
   * @param {string} name The name.
   * @returns {boolean} `true` iff so.
   */
  #isVariableInScope(name) {
    return this.#declared.has(name)
      || this.#outerScopes.some((scope) => scope.has(name))
      || this.#boundInside.includes(name);
  }

  /**
   * Checks that a name being declared as a variable is not that of a
   * `block` around the declaration (see {@link #blockNames}).
   *
   * @param {string} name The name.
   * @param {object} location Where it is written, for the error.
   */
  #checkNotBlockName(name, location) {
    if (this.#blockNames.includes(name)) {
      throw FlanSyntaxError.blockNameClash(
        VarRef.variableTextOf(name), location);
    }
  }

  /**
   * Parses the value an escaping form gives (`break <value>`, `break <name>
   * <value>`, `return <value>`), if one follows: none if what follows ends
   * the form (the end of the text, a line break where one ends a statement,
   * or `;`, `}`, `)`, `]`, `,`, or `:`), one operand marked with `?` (see
   * {@link #parseMarkedResult}), which gives the value it produces or none
   * if it produces `void`, and otherwise a whole expression. A `=>` there is
   * a syntax error, the value following the keyword (or a named `break`'s
   * name) directly.
   *
   * @param {string} form The form as written, for the error.
   * @param {boolean} inList Whether the form is in a list, where a line
   *   break ends it.
   * @param {?string} closer What closing delimiter ends the expression.
   * @param {boolean} commaEnds Whether a `,` ends the expression too.
   * @param {?(() => ?FlanSyntaxError)} [refusal] What makes the error for a
   *   value, or `null` if there may be one; or `null` (the default) for a form
   *   which may always have one.
   * @returns {?(FlanExpression|OptItem)} The value's expression, the
   *   marked one as an optional item, or `null` for none.
   */
  #breakValueAfter(form, inList, closer, commaEnds, refusal = null) {
    if (inList) {
      this._prot_endAtLineBreaks();
    }

    const next = this._prot_peek();

    const marked  = next.isPunctuation('?');
    const isArrow = next.isPunctuation(LanguageParser.#RESULT_ARROW);

    if (!marked && !isArrow && LanguageParser.#endsEscapeForm(next)) {
      return null;
    }

    const error = refusal?.() ?? null;

    if (error !== null) {
      this.#checkValueBegun(next);
      throw error;
    } else if (isArrow) {
      throw FlanSyntaxError.escapeValueArrow(form, next.location);
    }

    this.#nesting++;

    const value = marked
      ? this.#parseMarkedValue(inList, closer, commaEnds)
      : this.expressionOf(this.parseExpression(inList, closer, commaEnds));

    this.#nesting--;

    return value;
  }

  /**
   * Checks that the next token, where an escaping form takes no value, begins
   * one, if it's malformed: a string which does not end does, say. A comment
   * or a doc comment which does not end does not, nor does a character which
   * begins no token.
   *
   * @param {Token} next The next token.
   * @throws {FlanSyntaxError} Thrown if it does not: the token's own error.
   */
  #checkValueBegun(next) {
    if (next.kind !== 'malformed') {
      return;
    }

    const stream = this._prot_stream;
    const begins = this._prot_lookAhead(() => {
      // Skips to the token. If there is none, this throws the error.
      this._prot_tokenizer.atEnd();

      return LanguageParser.#MALFORMED_VALUE_START_REGEX.test(stream.peek())
        && !stream.startsWith('---');
    });

    if (!begins) {
      throw next.value;
    }
  }

  /**
   * Parses the value of an escaping form marked with a prefix `?`, starting
   * at the `?` (see {@link #parseMarkedResult}), as an optional item.
   *
   * @param {boolean} inList Whether the form is in a list.
   * @param {?string} closer What closing delimiter ends the expression.
   * @param {boolean} commaEnds Whether a `,` ends the expression too.
   * @returns {OptItem} The item, with the span from its `?`.
   */
  #parseMarkedValue(inList, closer, commaEnds) {
    const mark = this._prot_next();
    const node = this.#parseMarkedResult(inList, closer, commaEnds);

    return new OptItem(node, this.#spanOf(mark.position));
  }

  /**
   * Makes the invocation of a breaker by an escaping form: a call of its
   * method `break` with the value as its argument, or with none; or, for a
   * value marked with `?`, a call whose message's arguments are those of an
   * optional argument (see {@link #argsNodeOf}), so that the breaker
   * gets the value, or no argument where it produces `void`.
   *
   * @param {VarRef} target The reference to the breaker.
   * @param {?(FlanExpression|OptItem)} value The value, or `null` for
   *   none.
   * @param {?TextSpan} span The form's span.
   * @returns {Call} The invocation.
   */
  #breakerInvocation(target, value, span) {
    if (value instanceof OptItem) {
      return Call.applyOf(target, Block.BREAK_METHOD,
        this.#argsNodeOf([value], [value.span], value.span), span);
    }

    const node = Call.of(target, Block.BREAK_METHOD,
      (value === null) ? [] : [value], span);

    if ((value === null) && (this._prot_peek().kind === 'end')) {
      this.#lineEndedEscapes.add(node);
    }

    return node;
  }

  /**
   * Parses the rest of `breaker <name>`, after the word `breaker`: a
   * reference to the breaker bound under the name `break <name>`.
   *
   * @param {Token} keyword The word `breaker`, just read.
   * @returns {VarRef} The reference.
   */
  #parseBreakerRest(keyword) {
    const name =
      Block.breakerNameOf(this.#nameFrom(this._prot_next(), false));

    return VarRef.of(name, this.#spanOf(keyword.position));
  }

  /**
   * Parses the rest of a function, after the word `fn`, per the manual's page
   * on functions: an optional name, the argument declarations in parentheses
   * (each an identifier for a required argument, `?` and an identifier for an
   * optional one, which follows the required ones, or `...` and an identifier
   * for the rest argument, which is last; and in place of the identifier, the
   * placeholder `-`, which binds nothing), and then either a block or `=>` and
   * an expression, on the same line as the `)` where a line break ends a
   * statement. A `{` there begins a block, never a record. The function is
   * marked as standing bare, which parentheses around it undo (see
   * {@link #bareForms}).
   *
   * @param {Token} keyword The word `fn`, just read.
   * @param {boolean} inList Whether the function is in a list, where a line
   *   break ends it.
   * @param {?string} closer What closing delimiter ends the expression, for
   *   an expression after `=>`.
   * @param {boolean} commaEnds Whether a `,` ends the expression too, for an
   *   expression after `=>`.
   * @param {boolean} [bindsName] Whether a named function's name is bound in
   *   its body (`true`, the default): not a method's, whose name is not a
   *   variable.
   * @param {?{ name: string, token: Token }} [memberName] A public method's
   *   name, already read (see {@link #memberNameFrom}), with its token; or
   *   `null` (the default) to read an optional `name` here (see
   *   {@link #nameFrom}).
   * @param {?Token} [docToken] The function's doc comment, or `null` (the
   *   default) for none. Its section of arguments and result (see
   *   `DocSection`), if it has one, is checked in the text's order: its form
   *   first, its `* args:` once the argument list is read, and its
   *   `* returns:` as soon as what the function produces is known (for a
   *   constructor, after its argument list; for a function with the result
   *   guard `:: void`, after that; otherwise after its body). If the doc
   *   comments' text is kept (see {@link #keepDocs}), the function's `doc` is
   *   its text before the section, its `resultDoc` that of its `* returns:`,
   *   and each argument's `doc` that of its entry.
   * @returns {FunctionNode} The function.
   */
  #parseFunctionRest(keyword, inList, closer, commaEnds, bindsName = true,
      memberName = null, docToken = null) {
    const section       = this.#docSectionOf(docToken);
    const isConstructor = (keyword.text === Class.CONSTRUCTOR_WORD);
    let name          = null;
    /** @type {?Token} */
    let funcNameToken = null;

    if (memberName !== null) {
      ({ name, token: funcNameToken } = memberName);
    } else if (this.#nameAheadElseNull() !== null) {
      funcNameToken = this._prot_next();
      name          = this.#bindingNameOf(funcNameToken);
      this.#checkStatementName(keyword, name, funcNameToken);
    }

    this._prot_expectPunctuation('(');

    /** @type {Array<Arg>} */
    const argDecls       = [];
    const names          = new Set();
    const keys           = new Set();
    let   hadOpt         = false;
    let   hadRest        = false;
    let   hadKeywordRest = false;

    for (;;) {
      let token = this._prot_next();

      // An argument declaration's mark of being unused, if it has one, which
      // a placeholder may not have. (An argument's doc comment's text is its
      // entry in its function's; see `#parseFunctionRest()`.)
      /** @type {{ unused?: boolean }} */
      let markOf = {};
      /** @type {?Token} */
      let mark   = null;

      if (token.kind === 'docComment') {
        throw FlanSyntaxError.docCommentNotExpected(token.location);
      }

      if (token.isPunctuation(')')) {
        break;
      } else if (hadKeywordRest) {
        // The keyword rest argument is the last one.
        throw this._prot_mismatch(token, '`)`');
      }

      // An argument marked unused, `unused <arg>`, of any form.
      if (LanguageParser.#isUnusedWord(token)) {
        markOf = { unused: true };
        mark   = token;
        token  = this._prot_next();
      }

      if (token.isPunctuation('...') && this._prot_peek().isPunctuation(':')) {
        // The keyword rest argument, `...: <name>`, or `...: -`.
        this._prot_next();

        const nameToken = this._prot_next();
        const restName  = this.#argNameOf(nameToken, mark);

        LanguageParser.#declareArg(restName, nameToken, names);

        const { guard } = this.#parseArgGuard(null, true);
        const restSpan  = this.#spanOf(token.position);

        argDecls.push(Arg.of(restName, 'keywordRest',
          { ...markOf, guard, span: restSpan }));
        hadKeywordRest = true;

        const after = this._prot_next();

        if (after.isPunctuation(')')) {
          break;
        } else if (!after.isPunctuation(',')) {
          throw this._prot_mismatch(after, '`,` or `)`');
        }

        // Whitespace skipped first, so that a long run of it is not held.
        this._prot_skipWhitespace();
        this._prot_afterComma(after, this._prot_peek(), ')');

        continue;
      }

      const keywordArgDecl =
        this.#keywordArgDeclFrom(token, mark, keys, names);

      if (keywordArgDecl !== null) {
        const { key, name: binding, nameMark } = keywordArgDecl;
        const { guard, opt } = this.#parseArgGuard(nameMark, false);
        const argSpan        = this.#spanOf(token.position);

        argDecls.push(Arg.of(binding, opt ? 'optKeyword' : 'keyword',
          { ...markOf, key, guard, span: argSpan }));

        const after = this._prot_next();

        if (after.isPunctuation(')')) {
          break;
        } else if (!after.isPunctuation(',')) {
          throw this._prot_mismatch(after, '`,` or `)`');
        }

        // Whitespace skipped first, so that a long run of it is not held.
        this._prot_skipWhitespace();
        this._prot_afterComma(after, this._prot_peek(), ')');

        continue;
      }

      if (hadRest) {
        // Only keyword arguments may follow the rest argument.
        throw this._prot_mismatch(token, 'a keyword argument or `)`');
      }

      const isRest   = token.isPunctuation('...');
      const nameMark = token.isPunctuation('?') ? token : null;
      const argStart = token.position;

      if (isRest || (nameMark !== null)) {
        token = this._prot_next();
      }

      const argName = this.#argNameOf(token, mark);

      if (keys.size !== 0) {
        throw FlanSyntaxError.positionalArgAfterKeyword(
          LanguageParser.#argTextOf(argName), token.location);
      }

      LanguageParser.#declareArg(argName, token, names);

      const { guard, opt } = this.#parseArgGuard(nameMark, isRest);
      const argSpan        = this.#spanOf(argStart);
      /** @type {'required'|'opt'|'rest'} */
      let   kind = 'required';

      if (isRest) {
        kind    = 'rest';
        hadRest = true;
      } else if (opt) {
        kind   = 'opt';
        hadOpt = true;
      } else if (hadOpt) {
        throw FlanSyntaxError.requiredAfterOpt(
          LanguageParser.#argTextOf(argName), token.location);
      }

      argDecls.push(Arg.of(argName, kind,
        { ...markOf, guard, span: argSpan }));

      const after = this._prot_next();

      if (after.isPunctuation(')')) {
        break;
      } else if (!after.isPunctuation(',')) {
        throw this._prot_mismatch(after, '`,` or `)`');
      }

      // Whitespace skipped first, so that a long run of it is not held.
      this._prot_skipWhitespace();
      this._prot_afterComma(after, this._prot_peek(), ')');
    }

    const argDocs = (section === null) ? null : section.checkArgs(argDecls);

    if (isConstructor) {
      section?.checkReturns('constructor');
    }

    if (inList) {
      // A result guard (if any) and the body must begin on the line of the `)`.
      this._prot_endAtLineBreaks();
    }

    /** @type {?ResultGuard} */
    let   resultGuard = null;
    const guardColon  = this._prot_consumePunctuation('::');

    if (guardColon !== null) {
      if (isConstructor) {
        throw FlanSyntaxError.resultGuardOnConstructor(guardColon.location);
      }

      resultGuard = this.#parseResultGuard(inList);

      if (inList) {
        this._prot_endAtLineBreaks();
      }
    }

    /** @type {ResultKind} */
    const resultKind   = isConstructor
      ? 'constructor'
      : (resultGuard?.kind ?? null);
    const isVoidResult = (resultKind === 'voidGuard');

    if (isVoidResult) {
      section?.checkReturns('voidResultGuard');
    }

    const token = this._prot_next();
    let   expr;

    let usesReturn;

    this.#returnUses.push({ used: false, resultKind });

    // The declared arguments (but for a placeholder, which binds nothing),
    // and the function's own name, if it has one and binds it, are in scope in
    // the body (and none of them is a variable an assignment may change).
    this.#outerScopes.push(this.#declared);
    this.#declared = new Map(argDecls.flatMap((a) => ((a.id === null)
      ? []
      : [[a.id, LanguageParser.#ARG_DECLARATION]])));

    if (bindsName && (name !== null) && !this.#declared.has(name)) {
      this.#declared.set(name, LanguageParser.#FUNCTION_DECLARATION);
    }

    this.#nesting++;

    // The block of a function determines whether it may produce `void`. For one
    // with `=>`, a `?` before its result does.
    let resultOpt = true;

    try {
      if (token.isPunctuation('{')) {
        expr = this._impl_parseBlockRest(token, resultKind);
      } else if (token.isPunctuation(LanguageParser.#RESULT_ARROW)) {
        if (isVoidResult) {
          throw FlanSyntaxError.resultInVoidFunction(token.location);
        } else if (isConstructor) {
          throw FlanSyntaxError.constructorArrow(token.location);
        }

        if (inList) {
          this._prot_endAtLineBreaks();
        }

        resultOpt = (this._prot_consumePunctuation('?') !== null);
        expr      = resultOpt
          ? this.#parseMarkedResult(inList, closer, commaEnds)
          : this.expressionOf(this.parseExpression(inList, closer, commaEnds));
        LanguageParser.#checkResultValue(resultKind, expr, token);
      } else {
        throw this._prot_mismatch(token, '`{` or `=>`');
      }
    } finally {
      this.#nesting--;
      usesReturn =
        /** @type {ReturnUses} */ (this.#returnUses.pop()).used;
      this.#declared = /** @type {Map<string, string>} */ (
        this.#outerScopes.pop());
    }

    // With an `OptionalGuard`, the function is declared to give a value or
    // `void`, so its body may have no result, and its doc comment may say
    // what the function returns.
    if ((resultKind !== 'optionalGuard')
        && ((resultKind === 'varRef') || (section !== null))) {
      const voidReason =
        LanguageParser.#voidBodyReasonOf(token, expr, usesReturn);

      if ((resultKind === 'varRef') && (voidReason === 'noResult')) {
        throw FlanSyntaxError.noResultWithResultGuard(token.location);
      }

      section?.checkReturns(voidReason);
    }

    if (usesReturn) {
      // The body uses `return`: it is evaluated within a block which binds
      // the breaker `return` invokes. A body which does not use it has no
      // such block, and so no breaker made for each call.
      expr = LanguageParser.#returnBlockOf(expr);
    }

    if (inList) {
      this._prot_endAtLineBreaks();
    }

    // The doc comment's text, if it is kept, split by its section.
    /** @type {?string} */
    let doc       = null;
    /** @type {?string} */
    let resultDoc = null;
    let args      = argDecls;

    if ((docToken !== null) && this.#keepDocs) {
      doc       = (section === null)
        ? /** @type {DocComment} */ (docToken.value).text
        : section.prose;
      resultDoc = section?.returns ?? null;
      args      = (argDocs === null)
        ? argDecls
        : argDecls.map((a, at) => ((argDocs[at] === null)
          ? a
          : Arg.of(a.id, a.argKind, {
            key: a.key, guard: a.guard, doc: argDocs[at], unused: a.unused,
            span: a.span
          })));
    }

    const span = this.#spanOf(keyword.position);
    const node = (memberName !== null)
      ? FunctionNode.methodOf(memberName.name, args, expr, span, doc,
        resultOpt, resultGuard, resultDoc)
      : FunctionNode.of(name, args, expr, span, doc, resultOpt, false,
        resultGuard, resultDoc);

    this.#bareForms.set(node, keyword);

    if (name !== null) {
      this.#namedFunctions.set(node, {
        nameToken: /** @type {Token} */ (funcNameToken),
        start: keyword.position,
        end:   this._prot_stream.position
      });
    }

    return node;
  }

  /**
   * Parses a class statement, from its first word (`class`, or `final` and then
   * `class`), per the manual's page on Flan classes: the class's name, then its
   * body in braces, whose members are each on a line of its own (or ended by a
   * `;`): an instance variable, `const <name>` or `const ?<name>`, or a mutable
   * one, `let <name>` or `let ?<name>`, with an optional initializer `= <expr>`
   * (a `let ?<name>` without one has the initializer `void`, as a local `let ?`
   * does); the constructor, `constructor(<args>) <body>`, at most one; a
   * public method, `public <name>(<args>) <body>`; and a helper function, `fn
   * <name>(<args>) <body>`; and the static members, each after the word
   * `static`: a static variable, `static const <name>` or `static let <name>`
   * (and with `?`), with an optional initializer; a static method; a static
   * helper function; and at most one static block, `static { <statements> }`.
   * Each member but the static block may have a doc comment. The class's
   * name is declared as a function statement's is (in the statement's own
   * run, so the run may refer to it); the instance variables,
   * helper functions, static variables, and static helper functions are
   * declared in the class's body, for the members after them; `this` may be
   * used in all of the class's code but its instance variables' initializers.
   *
   * The instance variables' initializers, each an assignment of its
   * variable, in the order the text declares the variables, come first in
   * the class's constructor, before the body of its `constructor`, if it has
   * one (whose arguments stay the constructor's); a class with initializers
   * and no `constructor` has a constructor of them alone. The static
   * variables' initializers and static member classes (in text order),
   * followed by the static block if it has one, make the class's static
   * constructor: each initializer an assignment of its variable, and the
   * static block the block it is.
   * What the parser checks of a class beyond its syntax (that the
   * constructor assigns each instance variable exactly once, and the static
   * constructor each static variable, and the rest) is `ClassChecks`'s,
   * which a parse runs on the whole tree.
   *
   * A class is parsed as an expression, wherever it is, as an `fn` is: its
   * name is optional, and is declared around the class's code, as a
   * function's is in its body; the class is marked as standing bare, which
   * parentheses around it undo (see {@link #bareForms}). A named class that
   * is a statement and nothing else is a class statement, whose name is
   * then declared in the statement's list too (see {@link #statementOf}).
   *
   * @param {Token} first The class's first word (`class` or `final`), just
   *   read.
   * @param {?string} doc The text of the doc comment before it, or `null`:
   *   only a class beginning a statement has one (see {@link
   *   #parseExpressionStatement}).
   * @param {boolean} [inList] Whether the class is in a list (`true` by
   *   default), where a line break ends it before its `{`.
   * @returns {Class} The class.
   */
  #parseClassRest(first, doc, inList = true) {
    const lineMode = this._prot_saveLineMode();
    let   isFinal  = false;

    if (first.text === Class.FINAL_KEYWORD) {
      isFinal = true;

      if (inList) {
        this._prot_endAtLineBreaks();
      }

      const keyword = this._prot_next();

      if ((keyword.kind !== 'word') || (keyword.text !== Class.KEYWORD)) {
        throw this._prot_mismatch(keyword, '`class`');
      }
    }

    if (inList) {
      this._prot_endAtLineBreaks();
    }

    const peeked = this._prot_peek();
    /** @type {?string} */
    let   name   = null;
    /** @type {?Token} */
    let   nameTokenSeen = null;

    if (!(peeked.isPunctuation('{')
        || ((peeked.kind === 'word')
          && (peeked.text === Class.EXTENDS_KEYWORD)))) {
      const nameToken = this._prot_next();

      if (!(nameToken.kind === 'word') && !(nameToken.isPunctuation('#')
          && this._prot_wordFormAhead(VarRef.FORM_WORD))) {
        throw this._prot_mismatch(nameToken,
          'a class\'s name, `extends`, or `{`');
      }

      name          = this.#bindingNameOf(nameToken);
      nameTokenSeen = nameToken;
      this.#checkStatementName(first, name, nameToken);
    }

    if (inList) {
      this._prot_endAtLineBreaks();
    }

    // With no `extends`, the superclass is a reference to `Object`, bound
    // as any name is.
    const superclass = this.#parseExtendsElseNull(inList)
      ?? VarRef.of(LanguageParser.#OBJECT_NAME, null);

    const open = this._prot_expectPunctuation('{');

    /** @type {Array<*>} */
    const vars       = [];
    /** @type {Array<*>} */
    const varInit    = [];
    /** @type {?number} */
    let   varFrom    = null;
    /** @type {*} */
    let   varSpan    = null;
    /** @type {Array<FlanFunction>} */
    const methods    = [];
    /** @type {Array<FlanFunction>} */
    const funcs      = [];
    /** @type {Array<*>} */
    const staticVars = [];
    /** @type {Array<*>} */
    const staticInit = [];
    /** @type {?number} */
    let   staticFrom = null;
    /** @type {*} */
    let   staticSpan = null;
    /** @type {?FlanExpression} */
    let   staticBlock     = null;
    /** @type {*} */
    let   staticBlockSpan = null;
    /** @type {Array<FlanFunction>} */
    const staticMeth = [];
    /** @type {Array<FlanFunction>} */
    const staticFns  = [];
    /** @type {Array<string>} */
    const finals        = [];
    /** @type {Array<string>} */
    const staticFin     = [];
    /** @type {Set<string>} */
    const implicitInits = new Set();
    /** @type {?FlanFunction} */
    let   construct     = null;
    const outerClass = this.#inClass;
    // A member class (not a static one) is a slot of each object, which the
    // constructor assigns the class, made in the text's order among the
    // instance variables' initializers.
    // Whether the member being parsed is marked unused (`unused <member>`),
    // which its variable, or its member class's slot, carries.
    let memberUnused = false;
    const unusedOf   = () => (memberUnused ? { unused: true } : {});
    const addMemberClass = (/** @type {Class} */ cls,
        /** @type {number} */ position) => {
      const memberName = /** @type {string} */ (cls.id);

      vars.push({
        id: memberName, memberClass: true, ...unusedOf(),
        span: this.#spanOf(position)
      });
      varFrom ??= position;
      varInit.push(VarSet.of(memberName, cls, this.#spanOf(position), false));
      varSpan = this.#spanOf(varFrom);
    };
    // A static member class is a slot of the class (of each class's part of
    // it, as for a static variable), which the static constructor assigns
    // the class, made in the text's order among the static variables'
    // initializers, before the static block.
    const addStaticMemberClass = (/** @type {Class} */ cls,
        /** @type {number} */ position) => {
      const memberName = /** @type {string} */ (cls.id);

      staticVars.push({
        id: memberName, memberClass: true, ...unusedOf(),
        span: this.#spanOf(position)
      });
      staticFrom ??= position;
      staticInit.push(VarSet.of(memberName, cls, this.#spanOf(position),
        false));
      staticSpan = this.#spanOf(staticFrom);
    };

    // The class's own name, if it has one, is declared around its code, in a
    // scope of its own, so that a member may still have its name. (A class
    // statement's is declared in its list too, once the statement is known to
    // be one; see `#statementOf`.)
    this.#outerScopes.push(this.#declared);
    this.#declared = new Map((name === null)
      ? []
      : [[name, LanguageParser.#CLASS_DECLARATION]]);

    this.#outerScopes.push(this.#declared);
    this.#declared = new Map();
    this.#inClass  = true;
    this.#nesting++;

    /** @type {ClassScope} */
    const scope = {
      start:       open.position,
      depth:       this.#outerScopes.length,
      assignments: []
    };

    this.#classScopes.push(scope);

    try {
      for (;;) {
        this._prot_skipWhitespace();
        this._prot_endAtLineBreaks();

        let token    = this._prot_next();
        let docToken = null;

        if (token.isPunctuation('}')) {
          break;
        } else if (token.kind === 'docComment') {
          LanguageParser.#checkDocAttachment(token);
          docToken = token;
          token    = this.#nextAfterDoc(docToken);
        }

        const memberDoc = this.#docTextOf(docToken);
        const marked    = LanguageParser.#isUnusedWord(token) ? token : null;

        memberUnused = (marked !== null);

        if (memberUnused) {
          token = this._prot_next();
        }

        const word = (token.kind === 'word') ? token.text : null;
        // A helper function, marked unused if it is so written.
        const helper = (/** @type {FlanFunction} */ f) =>
          (memberUnused ? FlanAst.withUnused(f) : f);
        // No member but a variable, a helper function, or a member class
        // may be marked unused.
        const unmarked = () => {
          if (marked !== null) {
            throw FlanSyntaxError.unusedNotDefinition(marked.location);
          }
        };

        if ((word === VarDef.KEYWORD) || (word === VarDef.LET_KEYWORD)) {
          const v = {
            ...this.#parseInstanceVarRest(memberDoc, false, word),
            ...unusedOf(),
            span: this.#spanOf(token.position)
          };

          if (v.expr === undefined) {
            vars.push(v);
          } else {
            const { expr, implicitInit, ...rest } = v;

            vars.push(rest);

            if (implicitInit) {
              implicitInits.add(v.id);
            }

            varFrom ??= token.position;
            varInit.push(VarSet.of(v.id, expr,
              this.#spanOf(token.position), v.opt ?? false));
            varSpan = this.#spanOf(varFrom);
          }
        } else if (word === Class.STATIC_KEYWORD) {
          this._prot_endAtLineBreaks();

          const next     = this._prot_next();
          const nextWord = (next.kind === 'word') ? next.text : null;

          if ((nextWord === VarDef.KEYWORD)
              || (nextWord === VarDef.LET_KEYWORD)) {
            const v = {
              ...this.#parseInstanceVarRest(memberDoc, true, nextWord),
              ...unusedOf(),
              span: this.#spanOf(token.position)
            };

            if (v.expr === undefined) {
              staticVars.push(v);
            } else {
              const { expr, ...rest } = v;

              staticVars.push(rest);
              staticFrom ??= token.position;
              staticInit.push(VarSet.of(v.id, expr,
                this.#spanOf(token.position), v.opt ?? false));
              staticSpan = this.#spanOf(staticFrom);
            }
          } else if (next.isPunctuation('{')) {
            unmarked();

            if (docToken !== null) {
              throw FlanSyntaxError.docCommentNotExpected(docToken.location);
            } else if (staticBlock !== null) {
              throw FlanSyntaxError.staticBlockTwice(token.location);
            }

            staticBlock     = this.#parseStaticBlockRest(next);
            staticBlockSpan = this.#spanOf(token.position);
          } else if (nextWord === Class.PUBLIC_KEYWORD) {
            unmarked();
            staticMeth.push(this.#parseMemberRest(next, docToken, false));
          } else if (nextWord === FunctionNode.KEYWORD) {
            staticFns.push(
              helper(this.#parseMemberRest(next, docToken, true)));
          } else if (nextWord === Class.KEYWORD) {
            addStaticMemberClass(this.#parseMemberClassRest(next, memberDoc),
              token.position);
          } else if (nextWord === Class.FINAL_KEYWORD) {
            this.#parseFinalMemberRest(next, docToken, unmarked, staticMeth,
              (cls) => addStaticMemberClass(cls, token.position), staticFin);
          } else {
            throw this._prot_mismatch(next,
              'a static member (`const`, `let`, `public`, `fn`, `class`, '
              + '`final`, or `{`) after `static`');
          }
        } else if ((word === Class.CONSTRUCTOR_WORD)
            && this._prot_peek().isPunctuation('(')) {
          unmarked();

          if (construct !== null) {
            throw FlanSyntaxError.constructorTwice(token.location);
          }

          construct = this.#parseMemberRest(token, docToken, false);
        } else if (word === Class.PUBLIC_KEYWORD) {
          unmarked();
          methods.push(this.#parseMemberRest(token, docToken, false));
        } else if (word === FunctionNode.KEYWORD) {
          funcs.push(helper(this.#parseMemberRest(token, docToken, true)));
        } else if (word === Class.KEYWORD) {
          addMemberClass(this.#parseMemberClassRest(token, memberDoc),
            token.position);
        } else if (word === Class.FINAL_KEYWORD) {
          this.#parseFinalMemberRest(token, docToken, unmarked, methods,
            (cls) => addMemberClass(cls, token.position), finals);
        } else {
          throw this._prot_mismatch(token,
            'a class member (`const`, `let`, `constructor`, `public`, `fn`, '
            + '`class`, `final`, or `static`) or `}`');
        }

        // A member ends as a statement does: at a `;`, a line break, or the
        // body's `}`. Most members' last part (an expression) is read so
        // that nothing else may follow it; this is for a member whose body
        // is a block, and for an instance variable with no initializer.
        this._prot_endAtLineBreaks();

        const after = this._prot_peek();

        if (after.isPunctuation(';')) {
          this._prot_next();
        } else if ((after.kind !== 'end') && !after.isPunctuation('}')) {
          throw this._prot_mismatch(after, 'end of statement or `}`');
        }
      }

      this.#settleAssignments(scope);
    } finally {
      this.#nesting--;
      this.#classScopes.pop();
      this.#inClass  = outerClass;
      this.#declared = /** @type {Map<string, string>} */ (
        this.#outerScopes.pop());
      this.#declared = /** @type {Map<string, string>} */ (
        this.#outerScopes.pop());
    }

    this._prot_restoreLineMode(lineMode, open.position);

    if ((implicitInits.size !== 0) && (construct !== null)) {
      const argNames = new Set(construct.args.flatMap((a) =>
        (a.id === null) ? [] : [a.id]));
      const filtered = varInit.filter((st) =>
        !(implicitInits.has(st.id) && argNames.has(st.id)));

      if (filtered.length !== varInit.length) {
        varInit.length = 0;
        varInit.push(...filtered);

        if (filtered.length === 0) {
          varSpan = null;
        } else {
          const firstInit = filtered[0].span;
          const lastInit  = filtered[filtered.length - 1].span;

          if ((firstInit !== null) && (lastInit !== null)) {
            varSpan = {
              path:   firstInit.path,
              start:  firstInit.start,
              length: (lastInit.start + lastInit.length) - firstInit.start
            };
          }
        }
      }
    }

    if (((varInit.length !== 0) || vars.some((v) => (v.guard !== undefined)))
        && (construct !== null)) {
      this.#checkInitializerNames(varInit, construct, vars);
    }

    const classSpan    = this.#spanOf(first.position);
    const instanceCtor = this.#instanceConstructorOf(construct, vars,
      varInit, varSpan, classSpan);

    // Those of any class inside this one have theirs already.
    for (const problem of this.#classProblems) {
      problem.classStart ??= classSpan?.start ?? null;
    }

    const staticCtor   = LanguageParser.#staticConstructorOf(
      staticBlock, staticBlockSpan, staticInit, staticSpan);
    const classVarOf   = (/** @type {*} */ v) => ClassVar.of(v.id, v);
    const parsed       = Class.of(name, vars.map(classVarOf), instanceCtor,
      methods, funcs, classSpan, isFinal, doc,
      {
        staticVars:        staticVars.map(classVarOf),
        staticConstructor: staticCtor,
        staticMethods:     staticMeth,
        staticFuncs:       staticFns,
        finalMethodNames:       finals,
        staticFinalMethodNames: staticFin
      },
      superclass);

    this.#checkMemberOrder(parsed, { construct, varInit },
      { staticBlock, staticBlockSpan, staticInit });

    const node         = LanguageParser.#withStateRefs(parsed);

    // Marked as standing bare, as an `fn` is: a class statement if it is
    // named and nothing else, and otherwise an operand only in parentheses.
    this.#bareForms.set(node, first);

    if (nameTokenSeen !== null) {
      this.#namedFunctions.set(node, {
        nameToken: nameTokenSeen,
        start:     first.position,
        end:       this._prot_stream.position
      });
    }

    return node;
  }

  /**
   * Makes a class's constructor (its `instanceConstructor`), which every
   * class has, and which calls the superclass's construction, `super(...)`,
   * exactly once on every path: the assignments its arguments named like
   * instance variables make, then its instance variables' initializers
   * (each an assignment), then the `constructor` the class's text has, if
   * any. An argument named like an instance variable is renamed (see {@link
   * #ARG_PREFIX} and {@link #freshName}), and the variable is assigned
   * from it first thing; so the AST shows the assignment, and the argument
   * is an ordinary one, which the assignment reads (and so which cannot be
   * marked `unused`). Where the text has no `constructor`, the constructor
   * takes any arguments, and passes them all to `super(...)` after the
   * initializers; where the text's `constructor` calls no `super(...)`,
   * `super()` (with no arguments) is called after the initializers, before
   * its body.
   *
   * @param {?FlanFunction} construct The `constructor` the text has, or
   *   `null` if none.
   * @param {ReadonlyArray<*>} vars The instance variables, all of them.
   * @param {Array<*>} varInit The initializers, each an assignment.
   * @param {*} varSpan The span of the initializers, if any.
   * @param {*} classSpan The span of the class statement.
   * @returns {FlanFunction} The constructor.
   * @throws {FlanSyntaxError} Thrown if an argument named like an instance
   *   variable cannot bind it: it is optional and the variable is not, or
   *   it is marked `unused`.
   */
  #instanceConstructorOf(construct, vars, varInit, varSpan, classSpan) {
    const inits    = (/** @type {Array<*>} */ sets, /** @type {*} */ body,
        /** @type {*} */ span, resultOpt = true) =>
      (((sets.length === 0) && (varInit.length === 0))
        ? body
        : Block.of([...sets, ...varInit], body, span, null, [], [],
          resultOpt));

    if (construct === null) {
      const argsName     = LanguageParser.#freshName(
        LanguageParser.#PASS_ARGS_NAME, this.#identNames);
      const keywordsName = LanguageParser.#freshName(
        LanguageParser.#PASS_KEYWORDS_NAME, this.#identNames);
      const pass         = SuperConstruct.of(VarRef.of(argsName, null), null,
        VarRef.of(keywordsName, null));
      const body         = Block.of([pass], null, null);

      return FunctionNode.of(null,
        [Arg.of(argsName, 'rest'), Arg.of(keywordsName, 'keywordRest')],
        inits([], body, varSpan ?? classSpan), classSpan, null, true);
    }

    // An argument can't assign a member class's slot.
    const ivars      = new Map(vars.filter((v) => !v.memberClass)
      .map((v) => [v.id, v]));
    const initByName = new Map(varInit.map((st) => [st.id, st]));
    /** @type {Array<VarSet>} */
    const sets     = [];
    const argDecls = construct.args.map((a) => {
      if (a.id === null) {
        // A placeholder, which binds nothing.
        return a;
      }

      const v = ivars.get(a.id);

      if (v === undefined) {
        return a;
      }

      const opt = (a.argKind === 'opt') || (a.argKind === 'optKeyword');

      if (opt && !v.opt) {
        const kw      = v.mutable ? VarDef.LET_KEYWORD : VarDef.KEYWORD;
        const ref     = VarRef.referenceTextOf(a.id);
        const optForm = (v.guard === undefined)
          ? `?${ref}`
          : `${ref} :: ?${VarRef.referenceTextOf(v.guard.id)}`;

        this.#noteClassProblem(`Cannot bind instance variable `
          + `\`${VarRef.variableTextOf(a.id)}\` to an optional argument: declare it `
          + `\`${kw} ${optForm}\`.`, a.span ?? construct.span);
      } else if (a.unused) {
        // The assignment of the variable reads the argument.
        this.#unusedProblems.push(FlanSyntaxError.unusedBinding(
          UnusedBindings.messageOf({
            kind: 'markedUsed', what: 'argument', name: a.id, path: [],
            span: null
          }),
          this.locationOfSpan(/** @type {*} */ (a.span ?? construct.span))));
      } else if (v.mutable && initByName.has(a.id)) {
        const init = /** @type {VarSet} */ (initByName.get(a.id));

        this.#noteClassProblem(
          `Cannot assign instance variable \`${VarRef.variableTextOf(a.id)}\` twice.`,
          init.span ?? construct.span);
      }

      const renamed = LanguageParser.#freshName(
        `${LanguageParser.#ARG_PREFIX}${a.id}`, this.#identNames);

      sets.push(VarSet.of(a.id, VarRef.of(renamed, null), null, opt));

      return Arg.of(renamed, a.argKind,
        { key: a.key, guard: a.guard, doc: a.doc, span: a.span });
    });

    // Whether the constructor's own expression may produce `void` is checked
    // by whatever is made around it first, so that an error is located at
    // the expression: the block calling the superclass's constructor, the
    // block of initializers, or else the constructor function itself.
    const { expr, resultOpt } = construct;
    const body = ClassChecks.callsSuper(construct)
      ? expr
      : Block.of(
        [SuperConstruct.of(Literal.of(new FabricArray([]), null))],
        expr, construct.span, null, [], [], resultOpt);
    const full = inits(sets, body, construct.span,
      (body === expr) ? resultOpt : true);

    return FunctionNode.of(null, argDecls, full, construct.span,
      construct.doc, (full === expr) ? resultOpt : true);
  }

  /**
   * Parses the class which a `new` or an `extends` is of: a name (a variable's,
   * or a namespace's binding, `ns.name`) or an expression in parentheses.
   * Anything else, such as a member chain, is written in parentheses.
   *
   * @returns {?FlanExpression} The expression whose value is the class, or
   *   `null` if what is next, which has then been read, begins neither.
   */
  #parseClassOperandElseNull() {
    const token = this._prot_next();

    if (((token.kind === 'word') && LanguageParser.#isIdentifier(token)
          && !LanguageParser.#isReservedWord(token.text)
          && (this._prot_consumeFormatPrefix(token) === null))
        || (token.isPunctuation('#')
          && this._prot_wordFormAhead(VarRef.FORM_WORD))) {
      return this.#referenceOf(
        this.#nameFrom(token, false), token.position, token);
    } else if (token.isPunctuation('(')) {
      const result = this._impl_parseExpression();

      this._prot_expectPunctuation(')');
      this._prot_resumeAtLineBreaks(token.position);

      return result;
    }

    return null;
  }

  /**
   * Parses a class statement's superclass, if it has one: `extends` and a class
   * (see {@link #parseClassOperandElseNull}), which the class's `{` follows.
   * Evaluating it is part of evaluating the class statement.
   *
   * @param {boolean} inList Whether the class is in a list, where a line break
   *   ends it before its `{`.
   * @returns {?FlanExpression} The superclass expression, or `null` if the
   *   class has none.
   */
  #parseExtendsElseNull(inList) {
    const next = this._prot_peek();

    if ((next.kind !== 'word') || (next.text !== Class.EXTENDS_KEYWORD)) {
      return null;
    }

    this._prot_next();

    const superclass = this.#parseClassOperandElseNull();

    if (superclass === null) {
      throw FlanSyntaxError.extendsNoClass(next.location);
    }

    if (inList) {
      this._prot_endAtLineBreaks();
    }

    const after = this._prot_peek();

    if (after.isPunctuation('.') || after.isPunctuation('[')
        || after.isPunctuation('(') || after.isPunctuation('?')
        || LanguageParser.#isBinaryOperator(after)) {
      throw FlanSyntaxError.extendsClassForm(next.location);
    }

    return superclass;
  }

  /**
   * Parses the rest of a message, after its `#`, with the stream right
   * after it: the `.`, then its name, a `memberName` (see
   * {@link #memberNameFrom}) written right after the `.`, or an expression
   * in parentheses, `#.(<expression>)`, whose value is the name; then its
   * arguments, as a call's are written, keyword ones (computed ones
   * included), spreads, and optional ones among them (see
   * {@link #parseArgs}). A message is the call of the intrinsics object's
   * method `message` with its name, its positional arguments' expression,
   * and, if it has keyword arguments, their expression, as a call with a
   * spread among its arguments has them (see {@link #argsNodeOf} and
   * {@link #keywordsNodeOf}): an array and a record. Its span covers it
   * from its `#` through its `)`.
   *
   * @param {Token} hash The `#`, just read.
   * @param {boolean} inList Whether the message is in an expression of a list,
   *   which a line break ends, before the message's arguments too.
   * @returns {Call|Message} The node.
   */
  #parseMessageRest(hash, inList) {
    const start = hash.position;

    this._prot_stream.advance(1); // The `.`.

    const next = this._prot_peek();

    // An `end` token before the end of the text is a line break's.
    if ((next.position !== (start + 2))
        || ((next.kind === 'end') && !this._prot_stream.atEnd)) {
      throw FlanSyntaxError.expected(
        'a message name', this._prot_stream.locationAt(start + 2));
    }

    const first = this._prot_next();
    let   name;
    let   written = null;

    if (first.isPunctuation('(')) {
      name = this._impl_parseExpression();
      this._prot_expectPunctuation(')');

      if (inList) {
        this._prot_endAtLineBreaks();
      }
    } else {
      written = this.#memberNameFrom(first);
      name    = Literal.of(new FabricSymbol(written),
        this.#spanOf(first.position));
    }

    const open             = this._prot_expectPunctuation('(');
    const { args, spans }  =
      this.#parseArgs(')', new ArgRules(), name);
    const keywords         = /** @type {Array<KeywordItem>} */ (
      args.filter((arg) => (arg instanceof KeywordItem)));
    const count            = args.length - keywords.length;

    if ((written !== null) && LanguageParser.#isStaticShape(args)) {
      return Message.of(written, /** @type {*} */ (args.slice(0, count)),
        this.#spanOf(start), LanguageParser.#keywordPairsOf(keywords));
    }

    const argsSpan         = this.#spanOf(open.position);
    const callArgs         = [
      name,
      (count === 0)
        ? Literal.of(new FabricArray([]), argsSpan)
        : this.#argsNodeOf(
          /** @type {Array<FlanExpression|SpreadItem|OptItem>} */
          (args.slice(0, count)), spans.slice(0, count), argsSpan)
    ];

    if (keywords.length !== 0) {
      callArgs.push(this.#keywordsNodeOf(keywords, argsSpan));
    }

    return Call.of(Intrinsics.of(), LanguageParser.#MESSAGE_METHOD, callArgs,
      this.#spanOf(start));
  }

  /**
   * Parses the rest of a use of `super`, after the word: `super(<args>)`,
   * the call of the superclass's construction (a `SuperConstruct`), or
   * `super.<name>` and `super.<name>(<args>)`, a getter call or a method
   * call on a `Super`, the superclass's method (with `this` unchanged).
   * Only a class's code may write it. Which of that code may make which call is
   * `ClassChecks`'s.
   *
   * @param {Token} keyword The word `super`, just read.
   * @returns {Call|SuperConstruct} The call.
   */
  #parseSuperRest(keyword) {
    if (!this.#inClass) {
      throw FlanSyntaxError.superOutsideClass(keyword.location);
    }

    const start  = keyword.position;
    const target = Super.of(this.#spanOf(start));
    const call   = this._prot_consumePunctuation('(');

    if (call !== null) {
      if (this._prot_peek().isPunctuation('*')) {
        throw FlanSyntaxError.superApplied(keyword.location);
      }

      const { args, spans } = this.#parseArgs();
      const keywords        = /** @type {Array<KeywordItem>} */ (
        args.filter((arg) => (arg instanceof KeywordItem)));
      const count           = args.length - keywords.length;
      const argsSpan        = this.#spanOf(call.position);

      // Its arguments and keyword arguments are each one expression, as those
      // of a message made at run time are.
      return SuperConstruct.of(
        (count === 0)
          ? Literal.of(new FabricArray([]), argsSpan)
          : this.#argsNodeOf(
            /** @type {Array<FlanExpression|SpreadItem|OptItem>} */
            (args.slice(0, count)), spans.slice(0, count), argsSpan),
        this.#spanOf(start),
        (keywords.length === 0)
          ? null
          : this.#keywordsNodeOf(keywords, argsSpan));
    } else if (this._prot_consumePunctuation('.') === null) {
      throw FlanSyntaxError.superBare(keyword.location);
    }

    const written = this.#parseMemberName();
    const open    = this._prot_consumePunctuation('(');

    if (open !== null) {
      this.#checkNotApplied();

      const { args, spans } = this.#parseArgs();

      return this.#callNodeOf(target, written, args, spans, open.position,
        start);
    } else if (LanguageParser.#isAssignmentOperator(this._prot_peek())) {
      throw FlanSyntaxError.sideRefAssigned(
        `${Class.SUPER_KEYWORD}.${IdentifierUtil.nameTextOf(written)}`,
        keyword.location);
    }

    return this.#callNodeOf(target, `${Call.GETTER_PREFIX}${written}`, [], [],
      null, start);
  }

  /**
   * Notes a rule of a class's which is found broken as the class is parsed.
   *
   * @param {string} message What is wrong.
   * @param {?object} span Where it is.
   */
  #noteClassProblem(message, span) {
    this.#classProblems.push({
      error: FlanSyntaxError.classRule(message,
        this.locationOfSpan(/** @type {*} */ (span))),
      classStart: null
    });
  }

  /**
   * Checks that a class's code uses each of its members where it is in scope
   * (see `MemberOrder`), and notes each use which is too early (see {@link
   * #classProblems}).
   *
   * @param {Class} node The class, before its references to itself are
   *   resolved.
   * @param {{ construct: ?FlanFunction, varInit: ReadonlyArray<VarSet> }} own
   *   What the text has for the objects' constructor: its `constructor`, if
   *   any, and the initializers, as assignments, with the making of the member
   *   classes among them.
   * @param {{ staticBlock: ?FlanExpression, staticBlockSpan: ?TextSpan,
   *   staticInit: ReadonlyArray<VarSet> }} ofStatic What it has for the static
   *   one: its static block and the span of that, if any, and the same of the
   *   static initializers.
   */
  #checkMemberOrder(node, { construct, varInit },
      { staticBlock, staticBlockSpan, staticInit }) {
    const partsOf = (/** @type {boolean} */ isStatic,
        /** @type {ReadonlyArray<*>} */ vars,
        /** @type {ReadonlyArray<*>} */ others) => [
      ...vars.filter(({ guard }) => guard !== null)
        .map(({ guard, span }) =>
          ({ isStatic, node: guard, start: span.start })),
      ...others.map((part) =>
        ({ isStatic, node: part, start: part.span.start }))
    ];

    const parts = [
      ...partsOf(false, node.instanceVars,
        [...varInit, ...node.instanceMethods, ...node.instanceFuncs,
          ...((construct === null) ? [] : [construct])]),
      ...partsOf(true, node.staticVars,
        [...staticInit, ...node.staticMethods, ...node.staticFuncs])
    ];

    if (staticBlock !== null) {
      parts.push({
        isStatic: true,
        node:     staticBlock,
        start:    /** @type {*} */ (staticBlockSpan).start
      });
    }

    for (const { message, span }
      of MemberOrder.problemsOf(node, parts, construct)) {
      this.#orderProblems.push({
        error: FlanSyntaxError.classRule(message,
          this.locationOfSpan(/** @type {*} */ (span))),
        start: /** @type {number} */ (span.start)
      });
    }
  }

  /**
   * Checks the names an instance variable's initializer uses which are
   * arguments declared by the class's `constructor`. The initializers are
   * the first statements of the constructor's body, so in the AST such a
   * name means the argument, or the instance variable the argument assigns;
   * in the text, neither is what the name means where the initializer is
   * written.
   *
   * * An argument which is not an instance variable may not be used: the
   *   name would mean the argument, not what it means where the initializer
   *   is written.
   * * An instance variable which the constructor assigns may not be used: in
   *   the text, an initializer uses only the instance variables whose
   *   initializers come before it. (For an instance variable which the
   *   constructor's body assigns, `ClassChecks` finds the error, a use before
   *   it is assigned. One which an argument assigns is assigned before the
   *   initializers run, so only this check, on the text, finds that error.)
   *
   * A member class (not a static one) is made among the initializers, by an
   * assignment of its slot, so the same holds of it: no name in its code may
   * be such an argument, and no name in the code which runs as it is made
   * (its superclass expression and its static constructor) may be such an
   * instance variable. (The rest of its code runs only once the object is
   * made.)
   *
   * The uses found against these rules are noted (see {@link #classProblems}).
   *
   * @param {ReadonlyArray<VarSet>} inits The initializers, as assignments.
   * @param {FlanFunction} construct The `constructor`, as parsed.
   * @param {ReadonlyArray<*>} vars The instance variables and member
   *   classes' slots, all of them.
   */
  #checkInitializerNames(inits, construct, vars) {
    const initNames = new Set(inits.map((v) => v.id));
    const ivarNames = new Set(vars.filter((v) => !v.memberClass)
      .map((v) => v.id));
    // `ClassChecks` finds the error of an argument named like an instance
    // variable with an initializer (an assignment of it twice).
    const argDecls  = new Set(construct.args
      .flatMap((a) => (((a.id === null) || initNames.has(a.id))
        ? []
        : [a.id])));

    if (argDecls.size === 0) {
      return;
    }

    for (const v of vars) {
      if ((v.guard !== undefined) && argDecls.has(v.guard.id)) {
        const name  = v.guard.id;
        const shown = VarRef.variableTextOf(name);

        this.#noteClassProblem(
          ivarNames.has(name)
            ? `Cannot use instance variable \`${shown}\` in a guard: `
              + 'only the constructor assigns it.'
            : `Cannot use \`${shown}\` in a guard: the constructor `
              + 'declares an argument of that name.',
          v.guard.span ?? v.span);
      }
    }

    for (const init of inits) {
      const expr     = /** @type {*} */ (init.expr);
      const isMember = (expr.kind === 'class');
      const fail     = (/** @type {*} */ ref,
          /** @type {string} */ message) => {
        this.#noteClassProblem(message, ref.span ?? init.span);
      };

      for (const ref of FreeVariables.occurrencesOf(expr)) {
        const name = ref.id;

        if (!argDecls.has(name)) {
          continue;
        } else if (!ivarNames.has(name)) {
          fail(ref, `Cannot use \`${VarRef.variableTextOf(name)}\` in `
            + (isMember
              ? `member class \`${VarRef.variableTextOf(init.id)}\``
              : 'an instance variable\'s initializer')
            + ': the constructor declares an argument of that name.');
        } else if (!isMember) {
          fail(ref, `Cannot use instance variable \`${VarRef.variableTextOf(name)}\` in an `
            + 'initializer: only the constructor assigns it.');
        }
      }

      if (isMember) {
        // What runs as the member class is made, in which its own static
        // members' names (for static parts) and its own name are its own.
        const own = new Set([
          ...expr.staticVars.map((/** @type {*} */ v) => v.id),
          ...expr.staticFuncs.map((/** @type {*} */ f) => f.id)
        ]);
        const fnGuardRefsOf = (/** @type {ReadonlyArray<*>} */ fns) =>
          fns.flatMap((f) => [
            ...f.args.flatMap((/** @type {*} */ a) =>
              (a.guard === null) ? [] : [a.guard]),
            ...((f.resultGuardRef === null) ? [] : [f.resultGuardRef])
          ]);

        for (const ref of fnGuardRefsOf([expr.instanceConstructor,
          ...expr.instanceMethods, ...expr.instanceFuncs])) {
          if (argDecls.has(ref.id) && ivarNames.has(ref.id)
              && (ref.id !== expr.id)) {
            fail(ref, `Cannot use instance variable \`${VarRef.variableTextOf(ref.id)}\` as `
              + `member class \`${VarRef.variableTextOf(init.id)}\` is made: only the `
              + 'constructor assigns it.');
          }
        }

        const staticGuardRefs = [
          ...expr.staticVars.flatMap((/** @type {*} */ v) =>
            (v.guard === null) ? [] : [v.guard]),
          ...fnGuardRefsOf([...expr.staticMethods, ...expr.staticFuncs])
        ];

        for (const part of [expr.superclass, expr.staticConstructor,
          ...staticGuardRefs]) {
          for (const ref of FreeVariables.occurrencesOf(part)) {
            if (argDecls.has(ref.id) && ivarNames.has(ref.id)
                && !own.has(ref.id) && (ref.id !== expr.id)) {
              fail(ref, `Cannot use instance variable \`${VarRef.variableTextOf(ref.id)}\``
                + ` as member class \`${VarRef.variableTextOf(init.id)}\` is made: only the `
                + 'constructor assigns it.');
            }
          }
        }
      }
    }
  }

  /**
   * Parses an instance variable of a class's body, after its `const`:
   * its name, with a `?` before it if it may hold `void`; or its name and its
   * guard, with the `?` before the guard; and then an optional initializer,
   * `= <expr>`; or a static variable, after its `static const`, the same. Its
   * name is declared for the members after it.
   *
   * @param {?string} doc The text of its doc comment, or `null`.
   * @param {boolean} isStaticVar Whether it is a static variable.
   * @param {string} word The word which declares it, `const` or `let`.
   * @returns {{ id: string, opt?: boolean, mutable?: boolean,
   *   doc?: string, expr?: FlanExpression, implicitInit?: boolean }} The
   *   variable, as the fields of its `ClassVar` (but its span), with its
   *   initializer, if it has one.
   */
  #parseInstanceVarRest(doc, isStaticVar, word) {
    this._prot_endAtLineBreaks();

    const mutable   = (word === VarDef.LET_KEYWORD);
    const nameMark  = this._prot_consumePunctuation('?');
    const nameToken = this._prot_next();

    this.#checkStaticNotAfter(word, nameToken);

    const name      = this.#bindingNameOf(nameToken);

    if (this.#declared.has(name)) {
      throw FlanSyntaxError.redeclaration(
        VarRef.variableTextOf(name), nameToken.location);
    }

    this.#checkNotNamespace(name, nameToken,
      /** @type {ClassScope} */ (this.#classScopes.at(-1)).start);

    const { guard, opt } = this.#parseDeclGuard(nameMark);

    /** @type {*} */
    const result = { id: name };

    if (opt) {
      result.opt = true;
    }

    if (mutable) {
      result.mutable = true;
    }

    if (guard !== null) {
      result.guard = guard;
    }

    if (this._prot_consumePunctuation('=') !== null) {
      this._prot_endAtLineBreaks();
      this._prot_tokenizer.atEnd();

      result.expr = this.expressionOf(this.parseExpression(true, '}'));
    } else if (mutable && opt) {
      // `let ?<name>` (or `let <name> :: ?<guard>`) alone: the variable
      // starts out holding `void`, as a local one does, by an initializer of
      // the expression `void` (the empty block), unless a constructor argument
      // binds it.
      result.expr = Block.of([], null, null);

      if (!isStaticVar) {
        result.implicitInit = true;
      }
    }

    if (doc !== null) {
      result.doc = doc;
    }

    let kind = opt
      ? LanguageParser.#INSTANCE_OPT_DECLARATION
      : LanguageParser.#INSTANCE_DECLARATION;

    if (isStaticVar) {
      kind = opt
        ? LanguageParser.#STATIC_OPT_DECLARATION
        : LanguageParser.#STATIC_VAR_DECLARATION;
    }

    this.#declared.set(name, kind);

    return result;
  }

  /**
   * Parses a member of a class's body which is code: the constructor (from
   * the word `constructor`), a public method (from `public`, then its name,
   * a `memberName`, as a method call names a method (see
   * {@link #memberNameFrom}): `public "get size"()` defines the getter
   * `size`, and `public "op +"(x)` the method the operator `+` calls), or a
   * helper function (from `fn`, then its name, a `name`, see
   * {@link #nameFrom}); then its argument declarations and
   * its body, as a function's are. `this` may be used in its body. A helper
   * function's name is declared for the members after it.
   *
   * @param {Token} keyword The member's first word, just read.
   * @param {?Token} docToken Its doc comment, or `null` for none (see
   *   {@link #parseFunctionRest}).
   * @param {boolean} isHelper Whether it is a helper function.
   * @returns {FlanFunction} The member, as a function: named for a method or
   *   a helper function, unnamed for the constructor.
   */
  #parseMemberRest(keyword, docToken, isHelper) {
    const isConstructor = (keyword.text === Class.CONSTRUCTOR_WORD);
    /** @type {?{ name: string, token: Token }} */
    let   memberName    = null;

    if (!isConstructor) {
      this._prot_endAtLineBreaks();

      const next = this._prot_peek();

      this.#checkStaticNotAfter(keyword.text, next);

      if ((next.kind === 'word') && (next.text === Class.FINAL_KEYWORD)) {
        throw FlanSyntaxError.finalNotBefore(keyword.text, next.location);
      }

      if (!isHelper) {
        // A public method's name, a `memberName`.
        const token = this._prot_next();

        memberName = { name: this.#memberNameFrom(token), token };
      } else if (this.#nameAheadElseNull() === null) {
        throw this._prot_mismatch(next, 'an identifier');
      }
    }

    this.#memberStart = keyword.position;

    const func = this.#parseFunctionRest(keyword, true, '}', false, isHelper,
      memberName, docToken);
    const name = func.id;

    if (isHelper) {
      this.#declared.set(/** @type {string} */ (name),
        LanguageParser.#FUNCTION_DECLARATION);
    }

    return func;
  }

  /**
   * Parses a member class of a class's body (`class <name> ...`, or `final
   * class <name> ...`, after `static` for a static one), after its first
   * word: a class, as a class expression is parsed, which must be named, and
   * whose name is declared in the class's body, as a helper function's is.
   *
   * @param {Token} keyword The member's first word (`class` or `final`),
   *   just read.
   * @param {?string} doc The text of the doc comment before the member, or
   *   `null` for none.
   * @returns {Class} The member class.
   */
  #parseMemberClassRest(keyword, doc) {
    this._prot_endAtLineBreaks();

    this.#checkStaticNotAfter(keyword.text, this._prot_peek());

    this.#memberStart = keyword.position;

    // Its superclass expression is the outer class's code (the constructor's,
    // or the static code's, for a static member class).
    const node = this.#parseClassRest(keyword, doc);
    const name = node.id;

    if (name === null) {
      throw FlanSyntaxError.classRule(
        'Cannot declare a member class without a name.', keyword.location);
    }

    this.#declared.set(name, LanguageParser.#CLASS_DECLARATION);

    return node;
  }

  /**
   * Parses a class member which begins with `final`, after the word: a
   * method declared `final` (`final public ...`), whose name is noted in
   * the given list of `final` methods, or a member class declared `final`
   * (`final class ...`). `final` comes after `static` and before `public`
   * or `class`.
   *
   * @param {Token} keyword The word `final`, just read.
   * @param {?Token} docToken The doc comment before the member, or `null`
   *   for none.
   * @param {() => void} checkUnmarked What checks that the member is not marked
   *   `unused`, as a method may not be.
   * @param {Array<FlanFunction>} methods The side's methods, to add to.
   * @param {(cls: Class) => void} addClass What adds a member class to the
   *   side's members.
   * @param {Array<string>} finals The names of the side's `final` methods,
   *   to add to.
   */
  #parseFinalMemberRest(keyword, docToken, checkUnmarked, methods, addClass,
      finals) {
    this._prot_endAtLineBreaks();

    const next     = this._prot_peek();
    const nextWord = (next.kind === 'word') ? next.text : null;

    this.#checkStaticNotAfter(keyword.text, next);

    if (nextWord === Class.KEYWORD) {
      addClass(this.#parseMemberClassRest(keyword,
        this.#docTextOf(docToken)));
    } else if (nextWord === Class.PUBLIC_KEYWORD) {
      checkUnmarked();

      const method =
        this.#parseMemberRest(this._prot_next(), docToken, false);

      const name = /** @type {string} */ (method.name);

      methods.push(method);

      // `ClassChecks` finds the error of a second method of the name.
      if (!finals.includes(name)) {
        finals.push(name);
      }
    } else {
      throw this._prot_mismatch(next, '`public` or `class` after `final`');
    }
  }

  /**
   * Parses a static block of a class's body, after its `static` and its
   * `{`: statements, as a block's, through the `}`, in which `this` (the
   * class) may be used. As in a constructor's body, a `return` in it has no
   * value, and it has no `=>` statement.
   *
   * @param {Token} open The `{`, just read.
   * @returns {FlanExpression} The block, in the one which its `return`s end if
   *   it has any.
   */
  #parseStaticBlockRest(open) {
    /** @type {ReturnUses} */
    const uses = { used: false, resultKind: 'staticBlock' };

    this.#returnUses.push(uses);

    try {
      const block = this._impl_parseBlockRest(open, uses.resultKind);

      return uses.used ? LanguageParser.#returnBlockOf(block) : block;
    } finally {
      this.#returnUses.pop();
    }
  }

  /**
   * Checks that the word `static` does not follow another word which begins
   * a class member: `static`, when there, comes first (`static const`, not
   * `const static`).
   *
   * @param {string} word The member's first word.
   * @param {Token} next The token after it.
   */
  #checkStaticNotAfter(word, next) {
    if ((next.kind === 'word') && (next.text === Class.STATIC_KEYWORD)) {
      throw FlanSyntaxError.staticNotFirst(word, next.location);
    }
  }

  /**
   * Parses the rest of a class-side reference, after the word `class`,
   * which a `.` or a `(` follows: `class.<name>` or `class.<name>(<args>)`,
   * a getter call or a method call (as on any value), or
   * `class(*<message>)`, the application of a message, whose target is
   * `class`, the class whose body it is in (the nearest). What the call
   * reaches, of the class object's methods or of the class's private state,
   * is resolved from the class's body (see `ClassRefs`), which this need
   * not have seen all of yet. Outside every class's body it is a syntax
   * error, and so is an assignment to one; inside one, which of the class's
   * code may make one, and what it may name, is `ClassChecks`'s (an object's
   * code, and what the class has).
   *
   * @param {Token} keyword The word `class`, just read.
   * @returns {Call} The call.
   */
  #parseSideRefRest(keyword) {
    if (!this.#inClass) {
      throw FlanSyntaxError.sideRefOutsideClass(keyword.location);
    }

    const start  = keyword.position;
    const target = VarRef.of(Class.CLASS_NAME, this.#spanOf(start));

    if (this._prot_next().isPunctuation('(')) {
      // The application of a message to the class, `class(*<message>)`.
      const star = this._prot_peek();

      if (!star.isPunctuation('*')) {
        throw this._prot_mismatch(star, '`*`');
      }

      return Call.ofMessage(target, this.#parseAppliedMessage(),
        this.#spanOf(start));
    }

    const written = this.#parseMemberName();
    const open    = this._prot_consumePunctuation('(');

    if (open !== null) {
      this.#checkNotApplied();

      const { args, spans } = this.#parseArgs();

      return this.#callNodeOf(target, written, args, spans, open.position,
        start);
    }

    const after = this._prot_peek();

    if (LanguageParser.#isAssignmentOperator(after)) {
      throw FlanSyntaxError.sideRefAssigned(
        `${Class.KEYWORD}.${IdentifierUtil.nameTextOf(written)}`,
        keyword.location);
    }

    return this.#callNodeOf(target, `${Call.GETTER_PREFIX}${written}`, [], [],
      null, start);
  }

  /**
   * Parses a keyword argument declaration, if the given token begins one:
   * `<key>:` (the key a `memberName`, see {@link #memberNameFrom}) and then
   * the name it binds (or the placeholder `-`, which binds nothing), or `?`
   * and the name (or `-`) for an optional one with no guard (where the `:` may
   * be written right after the key, where it tokenizes as a format prefix
   * would); or one of the shorthands `:<name>` and `:?<name>`, for
   * `<name>: <name>` and `<name>: ?<name>`. Its guard, if it has one, is left
   * unread. If the token begins none, nothing more is read.
   *
   * @param {Token} token The argument declaration's first token, just read.
   * @param {?Token} mark The argument declaration's mark of being unused, or
   *   `null` for none.
   * @param {Set<string>} keys The keywords declared so far, to which this one
   *   is added.
   * @param {Set<string>} names The names declared so far, to which this one is
   *   added.
   * @returns {?{ key: string, name: ?string, nameMark: ?Token }} The keyword
   *   argument declaration up to its guard, if it has one (with the `?` before
   *   its name, or `null` for none; its name `null` for a placeholder), or
   *   `null` if the token begins none.
   * @throws {FlanSyntaxError} Thrown if the keyword or the name is declared
   *   already.
   */
  #keywordArgDeclFrom(token, mark, keys, names) {
    const checkKey = (k) => {
      if (keys.has(k)) {
        throw FlanSyntaxError.keywordArgDeclTwice(k, token.location);
      }
    };
    let   key      = null;

    if (!token.isPunctuation(':')) {
      if ((token.kind !== 'word') && (token.kind !== 'string')) {
        return null;
      } else if ((token.kind === 'string')
          || (this._prot_consumeFormatPrefix(token) === null)) {
        if (!this._prot_peek().isPunctuation(':')) {
          return null;
        }

        this._prot_next();
      }

      key = this.#memberNameFrom(token);
      checkKey(key);
    }

    const nameMark  = this._prot_consumePunctuation('?');
    const nameToken = this._prot_next();
    // A shorthand's name is its key, so it has no placeholder.
    const name      = (key === null)
      ? this.#bindingNameOf(nameToken)
      : this.#argNameOf(nameToken, mark);

    if (key === null) {
      key = /** @type {string} */ (name);
      checkKey(key);
    }

    keys.add(key);
    LanguageParser.#declareArg(name, nameToken, names);

    return { key, name, nameMark };
  }

  /**
   * Gets the name a declaration binds as a variable (a function's, a
   * class's, an argument's, a catch name, or a class's member's), whose
   * first token has just been read, as {@link #nameFrom} does, checking too
   * that it is not the name of a `block` around it (see
   * {@link #checkNotBlockName}).
   *
   * @param {Token} token The name's first token.
   * @returns {string} The name.
   */
  #bindingNameOf(token) {
    const name = this.#nameFrom(token);

    this.#checkNotBlockName(name, token.location);

    return name;
  }

  /**
   * Gets the name an argument declaration binds, whose token has just been
   * read, as {@link #bindingNameOf} does; or `null` for the placeholder `-`,
   * which binds nothing, and so is not marked unused.
   *
   * @param {Token} token The name's first token.
   * @param {?Token} mark The argument declaration's mark of being unused,
   *   the word `unused`, or `null` for none.
   * @returns {?string} The name, or `null` for the placeholder.
   * @throws {FlanSyntaxError} Thrown if the placeholder is marked.
   */
  #argNameOf(token, mark) {
    if (!token.isPunctuation(Arg.PLACEHOLDER)) {
      return this.#bindingNameOf(token);
    } else if (mark !== null) {
      throw FlanSyntaxError.placeholderArgMarked(mark.location);
    }

    return null;
  }

  /**
   * Parses the guard of an argument declaration, if it has one, `:: <guard>`
   * or `:: ?<guard>` (see {@link #parseBindingGuard}).
   *
   * @param {?Token} nameMark The `?` before the argument's name, or `null` for
   *   none.
   * @param {boolean} isRest Whether it is a rest argument, positional or
   *   keyword, which is never `void`.
   * @returns {BindingGuard} The guard, if any, and whether the argument is
   *   optional.
   */
  #parseArgGuard(nameMark, isRest) {
    return this.#parseBindingGuard(
      nameMark, isRest ? 'restArgument' : 'argument');
  }

  /**
   * Parses the guard of a declaration (a `const` or `let`, or a class's
   * instance or static variable), if it has one, `:: <guard>` or
   * `:: ?<guard>` (see {@link #parseBindingGuard}), which a line break ends.
   *
   * @param {?Token} nameMark The `?` before the declared name, or `null` for
   *   none.
   * @returns {BindingGuard} The guard, if any, and whether the name may be
   *   bound to `void`.
   */
  #parseDeclGuard(nameMark) {
    this._prot_endAtLineBreaks();

    const result = this.#parseBindingGuard(nameMark, 'declaration');

    this._prot_endAtLineBreaks();

    return result;
  }

  /**
   * Parses what may follow a name being bound, its guard, if `::` is next: a
   * bare `name` (see {@link #parseGuardName}), with a `?` before it if `void`
   * may be bound instead. Where there is no guard, and only there, that `?` is
   * before the name being bound instead.
   *
   * @param {?Token} nameMark The `?` before the name being bound, or `null`
   *   for none.
   * @param {'argument'|'restArgument'|'declaration'} binder What binds the
   *   name.
   * @returns {BindingGuard} The guard, if any, and whether `void` may be
   *   bound.
   */
  #parseBindingGuard(nameMark, binder) {
    if (this._prot_consumePunctuation('::') === null) {
      return { guard: null, opt: (nameMark !== null) };
    }

    const isDecl = (binder === 'declaration');

    if (nameMark !== null) {
      throw isDecl
        ? FlanSyntaxError.optNameInGuardedDecl(nameMark.location)
        : FlanSyntaxError.optNameInGuardedArg(nameMark.location);
    }

    const mark = this.#parseGuardMark(isDecl);

    if ((mark !== null) && (binder === 'restArgument')) {
      throw FlanSyntaxError.optRestArgGuard(mark.location);
    }

    const next = this._prot_peek();

    if (LanguageParser.#isVoidWord(next)) {
      throw isDecl
        ? FlanSyntaxError.voidDeclGuard(mark !== null, next.location)
        : FlanSyntaxError.voidArgGuard(mark !== null, next.location);
    }

    return { guard: this.#parseGuardName(), opt: (mark !== null) };
  }

  /**
   * Parses the `?` which may begin what follows the `::` of a guard, an
   * argument's, a declaration's, or a function's result's. It applies to all
   * of the guard after it.
   *
   * @param {boolean} inList Whether what has the guard is in a list, where a
   *   line break ends it.
   * @returns {?Token} The `?`, or `null` for none.
   */
  #parseGuardMark(inList) {
    if (inList) {
      this._prot_endAtLineBreaks();
    }

    const mark = this._prot_consumePunctuation('?');

    if ((mark !== null) && inList) {
      this._prot_endAtLineBreaks();
    }

    return mark;
  }

  /**
   * Parses the bare `name` of a guard (after `::` has been consumed), as a
   * `VarRef` spanning the name.
   *
   * @returns {VarRef} The guard reference.
   */
  #parseGuardName() {
    const token = this._prot_next();
    const name  = this.#nameFrom(token, false);

    if (this.#namespaces.has(name)
        && (this.#declarationOf(name)
          === LanguageParser.#NAMESPACE_DECLARATION)
        && !this._prot_peek().isPunctuation('.')) {
      throw LanguageParser.#namespaceAsValue(name, token);
    }

    return VarRef.of(name, this.#spanOf(token.position));
  }

  /**
   * Parses a function's result guard, after its `::`: `void`, or a bare `name`
   * (see {@link #parseGuardName}), with a `?` before it if the function may
   * also produce `void`.
   *
   * @param {boolean} inList Whether the function is in a list, where a line
   *   break ends it.
   * @returns {ResultGuard} The result guard.
   */
  #parseResultGuard(inList) {
    const mark = this.#parseGuardMark(inList);
    const next = this._prot_peek();

    if (LanguageParser.#isVoidWord(next)) {
      if (mark !== null) {
        throw FlanSyntaxError.optVoidResultGuard(next.location);
      }

      this._prot_next();

      return VoidGuard.of(this.#spanOf(next.position));
    }

    return this.#parseMarkedGuard(mark);
  }

  /**
   * Parses the bare `name` of a guard (see {@link #parseGuardName}) which may
   * have had a `?` before it, as a node which records whether it did.
   *
   * @param {?Token} mark The `?`, just read, or `null` for none.
   * @returns {VarRef|OptionalGuard} The guard.
   */
  #parseMarkedGuard(mark) {
    const guard = this.#parseGuardName();

    return (mark === null)
      ? guard
      : OptionalGuard.of(guard, this.#spanOf(mark.position));
  }

  /**
   * Parses the rest of an `if`, after the word `if`, per the manual's page on
   * blocks: the test in parentheses, then a block, then, if the word `else`
   * follows on the same line, either another block or another `if`. After
   * `if (...)` and after `else`, a `{` begins a block, never a record. The `if`
   * is marked as standing bare, which parentheses around it undo (see
   * {@link #bareForms}).
   *
   * @param {Token} keyword The word `if`, just read.
   * @param {boolean} inList Whether the `if` is in a list, where a line
   *   break ends it: so an `else` must follow its `}` on the same line.
   * @returns {If} The `if`.
   */
  #parseIfRest(keyword, inList) {
    this._prot_expectPunctuation('(');

    const test = this._impl_parseExpression();

    this._prot_expectPunctuation(')');

    if (inList) {
      // The block's `{` must be on the line of the `)`.
      this._prot_endAtLineBreaks();
    }

    const thenBranch =
      this._impl_parseBlockRest(this._prot_expectPunctuation('{'));
    let elseBranch = null;

    if (inList) {
      this._prot_endAtLineBreaks();
    }

    const next = this._prot_peek();

    if ((next.kind === 'word') && (next.text === If.ELSE_KEYWORD)) {
      this._prot_next();

      const token = this._prot_next();

      if ((token.kind === 'word') && (token.text === If.KEYWORD)) {
        elseBranch = this.#parseIfRest(token, inList);
        this.#bareForms.delete(elseBranch);
      } else if (token.isPunctuation('{')) {
        elseBranch = this._impl_parseBlockRest(token);
      } else {
        throw this._prot_mismatch(token, '`{` or `if`');
      }
    }

    const node = If.of(test, thenBranch, elseBranch,
      this.#spanOf(keyword.position));

    this.#bareForms.set(node, keyword);

    return node;
  }

  /**
   * Parses the rest of a `while`, after the word `while`, per the manual's page
   * on blocks: the condition in parentheses, then a block. As for `if`, a `{`
   * there begins a block, never a record. The `while` is made of other nodes:
   *
   * ```
   * block break { Loop { block continue {
   *   if (<cond>) <block> else { break break } } } }
   * ```
   *
   * so that `break` and `continue` in it are invocations of the breakers it
   * binds (see {@link #parseLoopBreakRest}). The outer block is marked as
   * standing bare, which parentheses around it undo (see
   * {@link #bareForms}).
   *
   * @param {Token} keyword The word `while`, just read.
   * @param {boolean} inList Whether the `while` is in a list.
   * @returns {Block} The `while`, as the outer block with a breaker.
   */
  #parseWhileRest(keyword, inList) {
    const breakName    = Block.breakerNameOf(Loop.BREAK_KEYWORD);
    const continueName = Block.breakerNameOf(Loop.CONTINUE_KEYWORD);

    this._prot_expectPunctuation('(');

    const cond = this._impl_parseExpression();

    this._prot_expectPunctuation(')');

    if (inList) {
      // The block's `{` must be on the line of the `)`.
      this._prot_endAtLineBreaks();
    }

    const body = this._impl_parseBlockRest(this._prot_expectPunctuation('{'));

    if (inList) {
      this._prot_endAtLineBreaks();
    }

    const span    = this.#spanOf(keyword.position);
    const exitEsc = Call.of(VarRef.of(breakName), Block.BREAK_METHOD, []);
    const test    = If.of(cond, body, exitEsc, span);
    const loop    = Loop.of(Block.of([test], null, span, continueName), span);
    const node    = Block.of([loop], null, span, breakName);

    this.#bareForms.set(node, keyword);

    return node;
  }

  /**
   * Parses the rest of a `break` or `continue`, after the word, per the
   * manual's page on blocks: a named `break` (see {@link #parseNamedBreakRest})
   * if the name of a `block` around it follows a `break`, and otherwise an
   * invocation of the breaker the innermost enclosing `while` binds under
   * `break break` or `break continue`. Such a `break` may be followed by the
   * expression whose value it gives; a `continue` takes none. Either is marked
   * as standing bare (see {@link #bareForms}). Whether a `while` around it in
   * its function binds the breaker is checked of the whole tree, once it is
   * parsed (see `@this/flan-ast`'s `LoopBreaks`).
   *
   * @param {Token} keyword The word `break` or `continue`, just read.
   * @param {boolean} inList Whether the form is in a list, where a line
   *   break ends it.
   * @param {?string} closer What closing delimiter ends the expression.
   * @param {boolean} commaEnds Whether a `,` ends the expression too.
   * @returns {Call} The invocation.
   */
  #parseLoopBreakRest(keyword, inList, closer, commaEnds) {
    const word = keyword.text;

    if ((word === Loop.BREAK_KEYWORD) && this.#blockNameAhead(inList)) {
      return this.#parseNamedBreakRest(keyword, inList, closer, commaEnds);
    }

    const targetSpan = this.#spanOf(keyword.position);
    /** @type {?(FlanExpression|OptItem)} */
    let   value      = null;

    if (word === Loop.CONTINUE_KEYWORD) {
      if (inList) {
        this._prot_endAtLineBreaks();
      }

      const next = this._prot_peek();

      if (!LanguageParser.#endsEscapeForm(next)) {
        this.#checkValueBegun(next);
        throw FlanSyntaxError.continueWithValue(next.location);
      }
    } else {
      value = this.#breakValueAfter(word, inList, closer, commaEnds);
    }

    const node = this.#breakerInvocation(
      VarRef.of(Block.breakerNameOf(word), targetSpan), value,
      this.#spanOf(keyword.position));

    this.#bareForms.set(node, keyword);

    return node;
  }

  /**
   * Parses the rest of a `return`, after the word, per the manual's page on
   * functions: an invocation of the breaker the innermost function around it
   * binds under `break return`, with the value which follows it, if any (as for
   * `break`). It is a syntax error with no function around it, and is marked as
   * standing bare (see {@link #bareForms}).
   *
   * @param {Token} keyword The word `return`, just read.
   * @param {boolean} inList Whether the form is in a list, where a line
   *   break ends it.
   * @param {?string} closer What closing delimiter ends the expression.
   * @param {boolean} commaEnds Whether a `,` ends the expression too.
   * @returns {Call} The invocation.
   */
  #parseReturnRest(keyword, inList, closer, commaEnds) {
    const word = keyword.text;
    const uses = this.#returnUses;

    if (uses.length === 0) {
      throw FlanSyntaxError.returnOutsideFunction(keyword.location);
    }

    const entry = uses[uses.length - 1];

    entry.used = true;

    const targetSpan = this.#spanOf(keyword.position);
    const value      = this.#breakValueAfter(word, inList, closer, commaEnds,
      () => LanguageParser.#returnValueError(entry.resultKind, keyword));

    if (entry.resultKind === 'varRef') {
      const expr = /** @type {?FlanExpression} */ (
        (value instanceof OptItem) ? value.expression : value);

      if ((expr === null) || LanguageParser.#isVoid(expr)) {
        throw FlanSyntaxError.bareReturnWithResultGuard(keyword.location);
      }
    }

    const node = this.#breakerInvocation(
      VarRef.of(Block.breakerNameOf(word), targetSpan), value,
      this.#spanOf(keyword.position));

    this.#bareForms.set(node, keyword);

    return node;
  }

  /**
   * Parses the rest of a `new`, after the word, per the manual's page on
   * expressions ("Construction: `new`"): `new <class>(<args>)`, which is a call
   * of the class's method `op new` with the arguments (see `Call.NEW_METHOD`).
   * The class is a name (a variable's, or a namespace's binding, `ns.name`) or
   * a parenthesized expression; anything else, such as a member chain, is
   * written in parentheses. The argument list is required, and takes what any
   * call's does. What follows the `)` goes on with the call's value, as after
   * any call: `new X(a).y` is `(new X(a)).y`.
   *
   * @param {Token} keyword The word `new`, just read.
   * @returns {Call} The call of `op new`.
   */
  #parseNewRest(keyword) {
    const target = this.#parseClassOperandElseNull();

    if (target === null) {
      throw FlanSyntaxError.newNoClass(keyword.location);
    }

    const open = this._prot_consumePunctuation('(');

    if (open === null) {
      const next = this._prot_peek();

      throw (next.isPunctuation('.') || next.isPunctuation('['))
        ? FlanSyntaxError.newClassForm(keyword.location)
        : FlanSyntaxError.newNoArgs(keyword.location);
    }

    const { args, spans } = this.#parseArgs();

    return this.#callNodeOf(target, Call.NEW_METHOD, args, spans,
      open.position, keyword.position);
  }

  /**
   * Parses the rest of a `throw`, after the word, per the manual's page on
   * `try` and `throw`. After `throw`, a `{` always begins the braced form,
   * `throw { <problem>, cause: <c>, stack: <s> }`: its problem first, an
   * expression, and then the keyword arguments `cause` and `stack`, each at
   * most once, in either order and in any form a call's keyword arguments take.
   * Otherwise, the value which follows, a whole expression, is what is thrown.
   * The braced form's keyword arguments are the node's `keywords`, the
   * expression a record literal of them is (empty if there are none, which
   * marks the node as the braced form). The `throw` is marked as standing bare
   * (see {@link #bareForms}).
   *
   * @param {Token} keyword The word `throw`, just read.
   * @param {boolean} inList Whether the form is in a list, where a line
   *   break ends it.
   * @param {?string} closer What closing delimiter ends the expression.
   * @param {boolean} commaEnds Whether a `,` ends the expression too.
   * @returns {Throw} The `throw`.
   */
  #parseThrowRest(keyword, inList, closer, commaEnds) {
    if (inList) {
      this._prot_endAtLineBreaks();
    }

    const next = this._prot_peek();
    let   node;

    if (next.isPunctuation('{')) {
      this._prot_next();

      const lineMode = this._prot_suspendLineMode();
      const args     = this.#parseThrowArgs(keyword);

      this._prot_unsuspendLineMode(lineMode);

      // The rules hold the arguments to the problem, and then keyword ones.
      const problem  = args[0];
      const keywords = /** @type {Array<KeywordItem>} */ (args.slice(1));

      const span = this.#spanOf(keyword.position);

      node = Throw.of(/** @type {*} */ (problem),
        (keywords.length === 0)
          ? Literal.of(new FabricRecord([]), span)
          : this.#keywordsNodeOf(keywords, span),
        span);
    } else {
      if (LanguageParser.#endsEscapeForm(next)) {
        throw FlanSyntaxError.throwNoValue(keyword.location);
      }

      this.#nesting++;

      const value =
        this.expressionOf(this.parseExpression(inList, closer, commaEnds));

      this.#nesting--;

      node = Throw.of(value, null, this.#spanOf(keyword.position));
    }

    this.#bareForms.set(node, keyword);

    return node;
  }

  /**
   * Parses the arguments of a braced `throw`, after its `{`, through its `}`.
   *
   * @param {Token} keyword The word `throw`.
   * @returns {Array<*>} The arguments: the problem's expression, and then
   *   {@link KeywordItem}s.
   * @throws {FlanSyntaxError} Thrown for an argument which a `throw` does not
   *   take, even if there is another error after it (see `ThrowArgRules`).
   */
  #parseThrowArgs(keyword) {
    const rules = new ThrowArgRules(keyword);

    try {
      const { args } = this.#parseArgs('}', rules);

      rules.end();
      return args;
    } catch (e) {
      throw (e instanceof FlanSyntaxError) ? (rules.keywordError ?? e) : e;
    }
  }

  /**
   * Parses the rest of a `try`, after the word, per the manual's page on `try`
   * and `throw`: a block, then, if the word `catch` follows on the same line,
   * the handler (the catch name in parentheses, if any, then a block, in which
   * the name is in scope, as a declared argument is in a function's body),
   * then, if the word `finally` follows on the same line, the `finally` block.
   * At least one of the two must follow. As after `if`, a `{` there begins a
   * block, never a record. The `try` is marked as standing bare (see
   * {@link #bareForms}) and as passing its result through, as an `if` is.
   *
   * @param {Token} keyword The word `try`, just read.
   * @param {boolean} inList Whether the `try` is in a list, where a line
   *   break ends it.
   * @returns {Try} The `try`.
   */
  #parseTryRest(keyword, inList) {
    if (inList) {
      this._prot_endAtLineBreaks();
    }

    const body = this._impl_parseBlockRest(this._prot_expectPunctuation('{'));
    /** @type {?Arg} */
    let   catchArg    = null;
    let   handler     = null;
    let   finallyExpr = null;
    const wordAhead   = (/** @type {string} */ word) => {
      if (inList) {
        this._prot_endAtLineBreaks();
      }

      const next = this._prot_peek();

      return (next.kind === 'word') && (next.text === word);
    };

    if (wordAhead(Try.CATCH_KEYWORD)) {
      this._prot_next();

      if (this._prot_consumePunctuation('(') !== null) {
        let nameToken = this._prot_next();
        let unused    = false;

        // A catch name marked unused, `catch (unused <name>)`.
        if (LanguageParser.#isUnusedWord(nameToken)) {
          unused    = true;
          nameToken = this._prot_next();
        }

        catchArg = Arg.of(this.#bindingNameOf(nameToken), 'required',
          { unused, span: this.#spanOf(nameToken.position) });
        this._prot_expectPunctuation(')');

        if (inList) {
          // The block's `{` must be on the line of the `)`.
          this._prot_endAtLineBreaks();
        }
      }

      const open = this._prot_expectPunctuation('{');

      if (catchArg === null) {
        handler = this._impl_parseBlockRest(open);
      } else {
        const catchName = /** @type {string} */ (catchArg.id);

        // The catch name is in scope in the handler (and is not a variable
        // which an assignment may change).
        this.#outerScopes.push(this.#declared);
        this.#declared = new Map(
          [[catchName, LanguageParser.#CATCH_DECLARATION]]);

        try {
          handler = this._impl_parseBlockRest(open);
        } finally {
          this.#declared = /** @type {Map<string, string>} */ (
            this.#outerScopes.pop());
        }
      }
    }

    if (wordAhead(Try.FINALLY_KEYWORD)) {
      this._prot_next();
      finallyExpr =
        this._impl_parseBlockRest(this._prot_expectPunctuation('{'));
    }

    if ((handler === null) && (finallyExpr === null)) {
      throw FlanSyntaxError.tryWithoutCatch(keyword.location);
    }

    const node = Try.of(body, catchArg, handler, finallyExpr,
      this.#spanOf(keyword.position));

    this.#bareForms.set(node, keyword);

    return node;
  }

  /**
   * Parses a `memberName` (see the manual's grammar), as
   * {@link #memberNameFrom} does, from the next token.
   *
   * @returns {string} The name.
   */
  #parseMemberName() {
    return this.#memberNameFrom(this._prot_next());
  }

  /**
   * Gets a `memberName` (see the manual's grammar), whose token has just
   * been read: an identifier, a reserved word included, or a string literal
   * (the usual escape hatch for a name that is not an identifier, as with
   * quoted record keys, tags, and symbols), whose text is the name. Every
   * position that names a member or a keyword, and not a variable, reads its
   * name here: after a `.` (and after `class.` and `super.`), a public
   * method's name, the key of a keyword argument (passed or declared), and
   * the key of an import's binding. No such name is a
   * variable, so a reserved word is allowed there.
   *
   * @param {Token} token The token.
   * @returns {string} The name.
   */
  #memberNameFrom(token) {
    switch (token.kind) {
      case 'word': {
        if (!LanguageParser.#isIdentifier(token)) {
          throw FlanSyntaxError.notIdentifier(token.text, token.location);
        }
        return token.text;
      }

      case 'string': {
        return LanguageParser.#nameText(token);
      }

      default: {
        throw this._prot_mismatch(token, 'an identifier or a string');
      }
    }
  }

  /**
   * Gets a `name` (see the manual's grammar), whose first token has just
   * been read: an identifier which is not a reserved word, or
   * `#ident("<name>")`, which may be any name, a reserved word included.
   * Every position that declares a variable, a function, a class, an argument,
   * a catch name, a block's name, or an import's binding, or that refers to one
   * by its name alone (a variable reference, `new`'s class, a keyword or record
   * entry shorthand, a named `break`, `breaker`), reads its name here, and
   * nowhere else.
   *
   * @param {Token} token The name's first token.
   * @param {boolean} [isDeclaration] Whether this position declares a name
   *   (`true`, the default) or refers to one (`false`), for reserved-word
   *   error wording.
   * @returns {string} The name.
   */
  #nameFrom(token, isDeclaration = true) {
    if (token.isPunctuation('#')
        && this._prot_wordFormAhead(VarRef.FORM_WORD)) {
      return this.#parseIdentFormRest();
    } else if (token.kind !== 'word') {
      throw this._prot_mismatch(token, 'an identifier');
    } else if (LanguageParser.#isReservedWord(token.text)) {
      throw isDeclaration
        ? FlanSyntaxError.reservedName(token.text, token.location)
        : FlanSyntaxError.reservedNameUse(token.text, token.location);
    } else if (!LanguageParser.#isIdentifier(token)) {
      throw FlanSyntaxError.notIdentifier(token.text, token.location);
    }

    return token.text;
  }

  /**
   * Gets the name that the next tokens write, if they begin a `name` (see
   * {@link #nameFrom}): the word, or the name a `#ident("<name>")` gives.
   * Checks nothing else about it, and consumes nothing. If anything is wrong
   * after a `#ident`, even text that does not tokenize, then it is not a name.
   * The caller's error is at the `#`, which comes first.
   *
   * @returns {?string} The name, or `null` if what follows begins none.
   */
  #nameAheadElseNull() {
    return this._prot_lookAhead(() => {
      const token = this._prot_next();

      if (token.kind === 'word') {
        return token.text;
      } else if (!token.isPunctuation('#')
          || !this._prot_wordFormAhead(VarRef.FORM_WORD)) {
        return null;
      }

      try {
        this._prot_stream.advance(VarRef.FORM_WORD.length);

        if (!this._prot_next().isPunctuation('(')) {
          return null;
        }

        const nameToken = this._prot_next();

        return ((nameToken.kind === 'string')
            && this._prot_next().isPunctuation(')'))
          ? /** @type {string} */ (nameToken.value)
          : null;
      } catch (e) {
        if (e instanceof FlanSyntaxError) {
          return null;
        }
        throw e;
      }
    });
  }

  /**
   * Parses the rest of a prefix operator's form, after the operator: its
   * operand, read as {@link #parseOperand} reads one (so a `primary` and
   * everything which follows it, or another prefix operator's form), up to
   * what ends the expression or a binary operator, which is left
   * unconsumed. The form is defined as a call, with no arguments, of the
   * method the operator names, on the operand: `!a` is `(a)."op !"()`, and
   * it is exactly that which we return, a `Call`, which nothing more follows
   * in the operand the form begins. So a prefix operator applies to the
   * operand after it with all that follows it there, and binds tighter than
   * any binary operator.
   *
   * The call's span covers the operator and its operand.
   *
   * @param {Token} operator The operator's token, just read.
   * @param {boolean} inList Whether the expression is one of a list.
   * @param {?string} closer What closing delimiter ends the expression.
   * @param {boolean} commaEnds Whether a `,` ends the expression too.
   * @returns {Call} The method call on the operand.
   */
  #parsePrefixRest(operator, inList, closer, commaEnds) {
    this.#nesting++;

    const operand = this.#parseOperand(inList, closer, commaEnds);

    this.#nesting--;

    const methodName =
      /** @type {string} */
      (LanguageParser.#PREFIX_OPERATORS.get(operator.text));
    const span       = this.#spanOf(operator.position, operand.end);
    const form       =
      Call.of(this.expressionOf(operand), methodName, [], span);

    this.#prefixForms.set(form, operator.text);

    return form;
  }

  /**
   * Parses the rest of a name of the form `#ident("<name>")`, after its
   * `#`, with the form's word next in the stream: the word, then a string
   * literal in parentheses, whose content is the name. The string is a
   * literal and nothing else: what is between the parentheses is not an
   * expression. Only {@link #nameFrom} calls this.
   *
   * @returns {string} The name.
   */
  #parseIdentFormRest() {
    this._prot_stream.advance(VarRef.FORM_WORD.length);

    const open      = this._prot_expectPunctuation('(');
    const nameToken = this._prot_next();

    if (nameToken.kind !== 'string') {
      throw this._prot_mismatch(nameToken, 'a string');
    }

    this._prot_expectPunctuation(')');
    this._prot_resumeAtLineBreaks(open.position);

    const name = LanguageParser.#nameText(nameToken);

    this.#identNames.add(name);

    return name;
  }

  /**
   * Parses the `primary` of an expression whose first token has been read.
   *
   * @param {Token} token The first token.
   * @param {?string} closer What closing delimiter ends the expression, as
   *   {@link #parseExpression} takes it. A closing delimiter where the
   *   expression would begin is unmatched if the expression is inside no
   *   delimiter.
   * @param {boolean} inList Whether the expression is one of a list, for a
   *   prefix operator's operand.
   * @param {boolean} commaEnds Whether a `,` ends the expression too, for a
   *   prefix operator's operand.
   * @param {?Token} [docToken] The doc comment before a statement this
   *   `primary` begins, for a function to take (see
   *   {@link #parseFunctionRest}), or `null` (the default) for none.
   * @returns {FlanExpression} The `primary`.
   */
  #primaryFrom(token, closer, inList, commaEnds, docToken = null) {
    const what = 'an expression';

    switch (token.kind) {
      case 'end': {
        throw this._prot_mismatch(token, what);
      }

      case 'templateOpen': {
        return this.#parseTemplateRest(token);
      }

      case 'word': {
        const prefix = this._prot_consumeFormatPrefix(token);

        if ((prefix !== null) && (closer === ']') && commaEnds) {
          // In an array literal, `<word>:` (which tokenizes as a format
          // prefix) is an indexed entry with an identifier for its index.
          throw FlanSyntaxError.indexedEntryIndex(token.location);
        } else if (prefix !== null) {
          throw FlanSyntaxError.formatPrefixInExpression(
            prefix, token.location);
        } else if ((token.text === VarDef.KEYWORD)
            || (token.text === VarDef.LET_KEYWORD)) {
          throw FlanSyntaxError.constNotStatement(
            token.text, token.location);
        } else if (token.text === If.KEYWORD) {
          return this.#parseIfRest(token, inList);
        } else if (token.text === If.ELSE_KEYWORD) {
          throw FlanSyntaxError.elseWithoutIf(token.location);
        } else if (token.text === Block.KEYWORD) {
          return this.#parseNamedBlockRest(token, inList);
        } else if (token.text === Block.BREAKER_KEYWORD) {
          return this.#parseBreakerRest(token);
        } else if (token.text === Loop.WHILE_KEYWORD) {
          return this.#parseWhileRest(token, inList);
        } else if (token.text === FunctionNode.KEYWORD) {
          return this.#parseFunctionRest(token, inList, closer, commaEnds,
            true, null, docToken);
        } else if ((token.text === Loop.BREAK_KEYWORD)
            || (token.text === Loop.CONTINUE_KEYWORD)) {
          return this.#parseLoopBreakRest(token, inList, closer, commaEnds);
        } else if (token.text === FunctionNode.RETURN_KEYWORD) {
          return this.#parseReturnRest(token, inList, closer, commaEnds);
        } else if (token.text === Try.KEYWORD) {
          return this.#parseTryRest(token, inList);
        } else if ((token.text === Try.CATCH_KEYWORD)
            || (token.text === Try.FINALLY_KEYWORD)) {
          throw FlanSyntaxError.catchWithoutTry(token.text, token.location);
        } else if (token.text === Throw.KEYWORD) {
          return this.#parseThrowRest(token, inList, closer, commaEnds);
        } else if (token.text === Call.NEW_KEYWORD) {
          return this.#parseNewRest(token);
        } else if (token.text === Import.KEYWORD) {
          // An import begins a statement at a program's top; anywhere an
          // operand is expected, it is misplaced.
          throw FlanSyntaxError.importNotAtTop(token.location);
        } else if (this.#isProjectStart(token)) {
          // So is the declaration of a project.
          throw FlanSyntaxError.projectNotAtTop(token.location);
        } else if (token.text === Class.THIS_KEYWORD) {
          if (!this.#inClass) {
            throw FlanSyntaxError.thisNotAllowed(token.location);
          }

          return VarRef.of(Class.THIS_NAME, this.#spanOf(token.position));
        } else if (token.text === Class.SUPER_KEYWORD) {
          return this.#parseSuperRest(token);
        } else if ((token.text === Class.KEYWORD) && this.#isSideRefAhead()) {
          return this.#parseSideRefRest(token);
        } else if ((token.text === Class.KEYWORD)
            || (token.text === Class.FINAL_KEYWORD)) {
          return this.#parseClassRest(token, null, inList);
        } else if ((token.text === Class.PUBLIC_KEYWORD)
            || (token.text === Class.STATIC_KEYWORD)
            || (token.text === Class.EXTENDS_KEYWORD)) {
          throw FlanSyntaxError.classWordMisplaced(token.text, token.location);
        } else if (token.text === LanguageParser.#VOID_WORD) {
          // `void` as an expression produces `void`: the empty block.
          return Block.of([], null, this.#spanOf(token.position));
        } else if (LanguageValueParser.RESERVED_WORDS.includes(token.text)
            || Intrinsics.WORD_OPERATORS.includes(token.text)) {
          // A word the value syntax reads (`true` and the rest), or one of
          // the operators written as words (`as`, `instanceof`), which are not
          // operands.
          break;
        }

        // A variable. A reserved word which no case above handles (`unused`,
        // `export`) causes the error for a reference to a reserved word.
        return this.#referenceOf(
          this.#nameFrom(token, false), token.position, token);
      }

      case 'punctuation': {
        if (token.isPunctuation('(')) {
          const inner = this._impl_parseExpression();

          this._prot_expectPunctuation(')');
          return inner;
        } else if (token.isPunctuation('#')
            && this._prot_wordFormAhead(VarRef.FORM_WORD)) {
          return this.#referenceOf(
            this.#nameFrom(token, false), token.position, token);
        } else if (token.isPunctuation('#')
            && LanguageValueParser.messageAhead(this._prot_stream)) {
          return this.#parseMessageRest(token, inList);
        } else if (LanguageParser.#PREFIX_OPERATORS.has(token.text)) {
          return this.#parsePrefixRest(token, inList, closer, commaEnds);
        } else if (token.isPunctuation('{') && this._impl_blockAhead()) {
          return this._impl_parseBlockRest(token);
        } else if (!LanguageParser.#VALUE_OPENERS.includes(token.text)) {
          throw ((closer === null) && token.isCloser())
            ? FlanSyntaxError.unmatchedCloser(
              token.text, token.location)
            : this._prot_mismatch(token, what);
        }

        break;
      }
    }

    // This grammar's value parser yields values and (boxed) nodes: the calls
    // that arrays, records, and pickles with expressions in them desugar
    // to (or a literal, for one whose expressions are all literals); a value
    // is a literal.
    const value = /** @type {BaseFabricValue|NodeBox} */ (
      this._prot_valueFrom(token));
    const span  = this.#spanOf(token.position);

    if (value instanceof NodeBox) {
      const node = /** @type {Call|Literal} */ (value.node);

      return FlanAst.withSpan(node, span);
    }

    return Literal.of(value, span);
  }

  /**
   * Reads past a parenthesized expression whose `(` was just read, to the
   * `)` that matches it, and tells whether a `:` follows. Reads tokens only;
   * the caller resets the stream.
   *
   * @returns {boolean} `true` iff a `:` follows the matching `)`. It is `false`
   *   if the text ends before there is one, as it does at a closer of anything
   *   else.
   */
  #colonAfterParentheses() {
    const open = new OpenDelimiters(')');

    while (open.isAnyOpen) {
      const token = this.#nextPastTemplate();

      if ((token === null) || (token.kind === 'end') || !open.take(token)) {
        return false;
      }
    }

    return this._prot_next().isPunctuation(':');
  }

  /**
   * Reads the next token, for a lookahead which scans tokens (see
   * {@link #colonAhead}): a template's opening token, the template having
   * been read past whole, its text and its holes, so that what the scan
   * reads next is what follows the template.
   *
   * @returns {?Token} The token, or `null` if it opens a template and one of
   *   its holes ends inside a delimiter.
   */
  #nextPastTemplate() {
    const token = this._prot_next();

    return ((token.kind !== 'templateOpen') || this.#skipTemplateRest(token))
      ? token
      : null;
  }

  /**
   * Reads past the rest of a template, after its opening token, for a
   * lookahead (see {@link #nextPastTemplate}): its text, and each hole's
   * tokens through the `}` which closes it.
   *
   * @param {Token} token The `templateOpen` token, just read.
   * @returns {boolean} `false` if a hole ends inside a delimiter, at the end of
   *   the text or at a closer which does not close the innermost one, so that
   *   this stopped there, or `true` if it read past the template.
   */
  #skipTemplateRest(token) {
    const opener = /** @type {import('#p/TemplateTokenizer').TemplateOpener} */
      (token.value);

    if (opener.empty) {
      return true;
    }

    this.#templateTokenizer ??= new TemplateTokenizer(this._prot_stream);

    const tokenizer = this.#templateTokenizer;
    const state     = TemplateTokenizer.stateOf(opener);

    while (tokenizer.readPiece(state).close === null) {
      const lineMode = this._prot_suspendLineMode();
      const open     = new OpenDelimiters('}');

      while (open.isAnyOpen) {
        const inner = this.#nextPastTemplate();

        if ((inner === null) || (inner.kind === 'end') || !open.take(inner)) {
          return false;
        }
      }

      this._prot_unsuspendLineMode(lineMode);
    }

    this._prot_noteOperandEnd();
    return true;
  }

  /**
   * Parses the rest of a template, after its opening token: its literal text
   * (see {@link TemplateTokenizer}) and its holes, through its close. A
   * template is a call of the intrinsics object's method `interpolate`
   * with an array of its literal pieces (a `string` before each hole, and
   * one after the last) and then the record of each hole (see
   * {@link #parseTemplateHole}), with the template's span.
   *
   * @param {Token} token The `templateOpen` token, just read.
   * @returns {Call} The call.
   */
  #parseTemplateRest(token) {
    const opener = /** @type {import('#p/TemplateTokenizer').TemplateOpener} */
      (token.value);
    const pieces = [];
    const holes  = [];

    if (opener.empty) {
      pieces.push('');
    } else {
      this.#templateTokenizer ??= new TemplateTokenizer(this._prot_stream);

      const tokenizer = this.#templateTokenizer;
      const state     = TemplateTokenizer.stateOf(opener);

      for (;;) {
        const piece = tokenizer.readPiece(state);

        pieces.push(piece.text);

        if (piece.close !== null) {
          if (opener.multiLine) {
            tokenizer.finishMultiLine(pieces, state, piece.close);
          }

          break;
        }

        holes.push(this.#parseTemplateHole(
          /** @type {{ name: ?string, start: number }} */ (piece.hole)));
      }
    }

    this._prot_noteOperandEnd();

    const piecesArray =
      new FabricArray(pieces.map((text) => new FabricString(text)));

    return Call.of(Intrinsics.of(), Intrinsics.INTERPOLATE_METHOD,
      [Literal.of(piecesArray), ...holes], this.#spanOf(token.position));
  }

  /**
   * Parses a template hole's contents, after its `{`, through its `}`: its
   * value, an expression, or `?` and one operand (that it may be `void`);
   * then any keyword arguments, in every form a call's take. The hole is
   * what a record literal desugars to whose `value` is the value, whose
   * `name` is the directive name as a symbol, and whose `keywords` is a
   * record of the keyword arguments, without `name` if the hole has no
   * directive name and
   * without `keywords` if it has no keyword arguments; an optional value is
   * an optional entry, which leaves `value` out where it produces `void`.
   * The record has the hole's span, from its marker through its `}`. Inside
   * the hole, a line break is whitespace.
   *
   * @param {{ name: ?string, start: number }} hole The hole's directive name
   *   (or `null`) and the position of its marker.
   * @returns {FlanExpression} The hole's record.
   */
  #parseTemplateHole(hole) {
    const lineMode = this._prot_suspendLineMode();
    const rules    =
      new HoleArgRules(() => this._prot_stream.locationAt(hole.start));
    const { args } = this.#parseArgs('}', rules);

    this._prot_unsuspendLineMode(lineMode);
    rules.end();

    // The rules hold the arguments to one value, and then keyword arguments.
    const span     = this.#spanOf(hole.start);
    const value    = /** @type {FlanExpression|OptItem} */ (args[0]);
    const keywords = /** @type {Array<KeywordItem>} */ (args.slice(1));
    const end = this._prot_stream.position;

    /** @type {Array<[string, *]>} */
    const parts = [[LanguageParser.#HOLE_VALUE,
      (value instanceof OptItem) ? value : new NodeBox(value)]];

    if (hole.name !== null) {
      parts.push([LanguageParser.#HOLE_NAME, new FabricSymbol(hole.name)]);
    }

    if (keywords.length !== 0) {
      parts.push([LanguageParser.#HOLE_KEYWORDS,
        new NodeBox(this.#keywordsNodeOf(keywords, span))]);
    }

    const positions = parts.flatMap(() => [hole.start, end]);

    return this._prot_recordNodeOf(parts,
      { items: positions, keys: positions }, span);
  }

  /**
   * Parses one argument, through what ends it: an expression, then the `,`
   * or the closing delimiter after it, which is consumed. Among a method
   * call's or a call's arguments (where a `,` ends one), an argument may also
   * be a spread ({@link SpreadItem}), `...` and an expression, an optional
   * argument ({@link OptItem}), `?` and one operand (see
   * {@link #parseMarkedOperand}), or a keyword argument ({@link KeywordItem}),
   * its keyword a name, or computed, a parenthesized expression which a `:`
   * follows (no expression goes on from a parenthesized one with a `:`); in
   * a bracket form, a `...` is a syntax error of its own.
   *
   * @param {Array<FlanExpression|SpreadItem|OptItem|KeywordItem>} args
   *   The arguments so far, to which this one is added.
   * @param {Array<?TextSpan>} spans The arguments' spans so far, as written
   *   (a parenthesized expression's with its parentheses), to which this
   *   one's is added.
   * @param {string} closer The closing delimiter of the argument list or
   *   the bracket form: `)` or `]`.
   * @param {ArgRules} rules What the argument list allows, which is told of the
   *   argument as soon as it is known what kind it is.
   * @returns {boolean} Whether the closing delimiter ended it (rather than
   *   a `,`).
   */
  #parseArgInto(args, spans, closer, rules) {
    this._prot_skipWhitespace();

    const token = this._prot_next();

    if (token.isPunctuation('...')) {
      if (this._prot_peek().isPunctuation(':')) {
        // A keyword spread, `...: <expression>`.
        rules.keywordAt(null, token);
        this._prot_next();

        const valueStart = this._prot_stream.position;
        const value      = this.expressionOf(
          this.parseExpression(false, closer, true));
        const valueEnd   = this._prot_stream.position;

        args.push(new KeywordItem(null, value, {
          keyStart: token.position, keyEnd: valueStart, valueStart, valueEnd
        }));
        spans.push(this.#spanOf(token.position, valueEnd));

        // The expression ended at a `,` or the closing delimiter.
        return this.#argEnded(closer);
      }

      rules.positionalAt('spread', token);

      const parsed     = this.parseExpression(false, closer, true);
      const operand    = this.expressionOf(parsed);
      const spreadSpan = this.#spanOf(token.position);

      args.push(new SpreadItem(
        this._prot_spreadOf(operand, 'array', spreadSpan),
        spreadSpan, operand));
      spans.push(spreadSpan);

      // The expression ended at a `,` or the closing delimiter.
      return this.#argEnded(closer);
    } else if (token.isPunctuation('*')) {
      // An applied message is a call's only argument, which the call's own
      // parse takes before its arguments are parsed.
      throw FlanSyntaxError.appliedNotAlone(token.location);
    } else if (token.isPunctuation('?')) {
      rules.positionalAt('optional', token);

      const item = this.#parseOptItem(token, closer);

      args.push(item);
      spans.push(item.span);

      // The operand ended at a `,` or the closing delimiter.
      return this.#argEnded(closer);
    }

    const keyword = this.#keywordArgFrom(token, closer, rules);

    if (keyword !== null) {
      const { keyStart, valueEnd } = keyword.positions;

      args.push(keyword);
      spans.push(this.#spanOf(keyStart, valueEnd));

      // The value ended at a `,` or the closing delimiter.
      return this.#argEnded(closer);
    } else if (!token.isPunctuation('(')
        && LanguageParser.#startsOperand(token)) {
      rules.positionalAt('value', token);
    }

    const primary = this.#primaryFrom(token, closer, false, true);

    if (token.isPunctuation('(')) {
      // What is in the parentheses is a computed keyword if a `:` follows,
      // `(<expression>): ...`: no expression goes on from a parenthesized one
      // with a `:`.
      if (!this._prot_peek().isPunctuation(':')) {
        rules.positionalAt('value', token);
      } else {
        rules.keywordAt(null, token);

        const item = this.#keywordArgRest(
          null, token.position, this._prot_stream.position, closer, primary);
        const { keyStart, valueEnd } = item.positions;

        args.push(item);
        spans.push(this.#spanOf(keyStart, valueEnd));

        // The value ended at a `,` or the closing delimiter.
        return this.#argEnded(closer);
      }
    }

    if (primary.kind === 'literal') {
      // A literal: if what ends the argument follows it, the literal is the
      // argument, with nothing more to read. It ends with its last token,
      // before any whitespace and comments after it.
      const end  = this._prot_stream.position;
      const next = this._prot_next();

      if (next.isPunctuation(closer)) {
        args.push(primary);
        spans.push(this.#spanOf(token.position, end));
        return true;
      } else if (next.isPunctuation(',')) {
        args.push(primary);
        spans.push(this.#spanOf(token.position, end));
        // Whitespace skipped first, so that a long run of it is not held.
        this._prot_skipWhitespace();
        this._prot_afterComma(next, this._prot_peek(), closer);
        return false;
      }

      // More of the expression follows, which the expression grammar reads
      // from that token.
      this._prot_stream.resetToken();
    }

    this.#noteSigned(token);

    const parsed = this.parseExpression(
      false, closer, true, primary, token.position);

    args.push(this.expressionOf(parsed));
    spans.push(this.#spanOf(token.position));

    // The expression ended at a `,` or the closing delimiter.
    return this.#argEnded(closer);
  }

  /**
   * Reads the token which ends an argument, a `,` or the closing delimiter,
   * and tells which: after a `,`, the closing delimiter is a syntax error
   * (see `_prot_afterComma()`).
   *
   * @param {string} closer The closing delimiter of the argument list.
   * @returns {boolean} `true` iff the token is the closing delimiter.
   */
  #argEnded(closer) {
    const separator = this._prot_next();

    if (separator.isPunctuation(closer)) {
      return true;
    }

    // Whitespace skipped first, so that a long run of it is not held.
    this._prot_skipWhitespace();
    this._prot_afterComma(separator, this._prot_peek(), closer);

    return false;
  }

  /**
   * Parses a keyword argument, if the given token begins one: `<name>:`, the
   * name a `memberName` (see {@link #memberNameFrom}), whether or not the
   * `:` is written right after the name (where it tokenizes as a format
   * prefix would), and then the value, an expression,
   * or `?` and one operand (see {@link #parseMarkedOperand}); or one of the
   * shorthands `:<name>` and `:?<name>`, for `<name>: <name>` and `<name>:
   * ?<name>`. The value is read up to the `,` or the closing delimiter which
   * ends it, which is left unconsumed; a shorthand is the name alone, so
   * that one of them must follow its name, as one follows the name in a
   * record's shorthand entry. If the token begins no keyword argument,
   * nothing more is read.
   *
   * @param {Token} token The argument's first token, just read.
   * @param {string} closer The closing delimiter of the argument list.
   * @param {ArgRules} rules The rules for what the argument list allows, to
   *   which this passes the keyword once that is read.
   * @returns {?KeywordItem} The keyword argument, or `null` if the token
   *   begins none.
   * @throws {FlanSyntaxError} Thrown if the list does not allow it, or if
   *   anything but a `,` or the closing delimiter follows a shorthand's name.
   */
  #keywordArgFrom(token, closer, rules) {
    const keyStart = token.position;

    if (token.isPunctuation(':')) {
      // A shorthand, `:<name>` or `:?<name>`.
      const mark      = this._prot_consumePunctuation('?');
      const nameToken = this._prot_next();
      const name      = this.#nameFrom(nameToken, false);

      rules.keywordAt(name, token);

      const keyEnd    = this._prot_stream.position;
      const varRef    =
        this.#referenceOf(name, nameToken.position, nameToken, true);
      const value     = (mark === null)
        ? varRef
        : new OptItem(varRef, this.#spanOf(mark.position));
      const next      = this._prot_peek();

      if (!(next.isPunctuation(',') || next.isPunctuation(closer))) {
        throw this._prot_mismatch(next,
          LanguageParser.#expressionEnds(closer, true));
      }

      return new KeywordItem(name, value,
        { keyStart, keyEnd, valueStart: keyStart, valueEnd: keyEnd });
    } else if ((token.kind !== 'word') && (token.kind !== 'string')) {
      return null;
    }

    if ((token.kind === 'string')
        || (this._prot_consumeFormatPrefix(token) === null)) {
      // The `:` written apart from the name, if it is there at all.
      if (!this._prot_peek().isPunctuation(':')) {
        return null;
      }

      this._prot_next();
    }

    const key = this.#memberNameFrom(token);

    rules.keywordAt(key, token);

    return this.#keywordArgRest(key, keyStart,
      token.position + token.text.length, closer);
  }

  /**
   * Parses the rest of a keyword argument, after its keyword (written as a
   * name, or computed) and the `:` after it: the value, an expression, or
   * `?` and one operand (see {@link #parseMarkedOperand}), read up to the
   * `,` or the closing delimiter which ends it, which is left unconsumed. For
   * a computed keyword, the `:` is consumed here.
   *
   * @param {?string} key The keyword, or `null` for a computed one.
   * @param {number} keyStart Where the keyword is written.
   * @param {number} keyEnd Where the keyword's text ends.
   * @param {string} closer The closing delimiter of the argument list.
   * @param {?FlanExpression} [computedKey] The computed keyword's
   *   expression, or `null` (the default) for a keyword written as a name.
   * @returns {KeywordItem} The keyword argument.
   */
  #keywordArgRest(key, keyStart, keyEnd, closer, computedKey = null) {
    if (computedKey !== null) {
      this._prot_next(); // The `:`.
    }

    this._prot_skipWhitespace();

    const valueStart = this._prot_stream.position;
    const marker     = this._prot_consumePunctuation('?');
    let   value;

    if (marker !== null) {
      value = this.#parseOptItem(marker, closer);
    } else {
      value = this.expressionOf(this.parseExpression(false, closer, true));
    }

    return new KeywordItem(key, value,
      { keyStart, keyEnd, valueStart, valueEnd: this._prot_stream.position },
      computedKey);
  }

  /**
   * Gets the keyword arguments' expression of a call with keyword arguments,
   * the expression a record literal with those entries desugars to (see
   * `_prot_recordNodeOf()`): an optional keyword argument is an optional
   * entry, which the record leaves out where its operand produces `void`.
   *
   * @param {Array<KeywordItem>} items The keyword arguments.
   * @param {?TextSpan} span The argument list's span.
   * @returns {FlanExpression} The keyword arguments' expression.
   */
  #keywordsNodeOf(items, span) {
    /** @type {Array<[string, *]>} */
    const parts = [];
    const keys  = [];
    const values = [];

    for (const item of items) {
      const { keyStart, keyEnd, valueStart, valueEnd } = item.positions;
      const { computedKey, key, value } = item;

      if (computedKey !== null) {
        // A computed keyword: the record's entry of a computed key.
        parts.push(/** @type {*} */ ([new NodeBox(computedKey),
          (value instanceof OptItem) ? value : new NodeBox(value)]));
        keys.push(keyStart, keyEnd);
        values.push(valueStart, valueEnd);
        continue;
      } else if (key === null) {
        // A keyword spread: the record's entries, overlaid as a record
        // literal's spread is, its value converted to a record as a record
        // spread's is.
        const spreadSpan = this.#spanOf(keyStart, valueEnd);

        parts.push(/** @type {*} */ (new SpreadItem(
          this._prot_spreadOf(
            /** @type {FlanExpression} */ (value), 'record', spreadSpan),
          spreadSpan)));
        continue;
      }

      parts.push([key,
        (value instanceof OptItem) ? value : new NodeBox(value)]);
      keys.push(keyStart, keyEnd);
      values.push(valueStart, valueEnd);
    }

    return this._prot_recordNodeOf(parts, { items: values, keys }, span);
  }

  /**
   * Gets the arguments' expression of a call with a spread or an optional
   * argument among its arguments, whose message is made at run time: the one
   * spread's operand, if the arguments are just that spread, and otherwise the
   * expression an array literal with the same items desugars to (see
   * `_prot_arrayNodeOf()`), with the argument list's span. An optional argument
   * is, as an item, the spread of an array which holds its operand's value or
   * is empty (see {@link #optArrayOf}).
   *
   * @param {Array<FlanExpression|SpreadItem|OptItem>} args The
   *   arguments.
   * @param {Array<?TextSpan>} spans The arguments' spans, as written.
   * @param {?TextSpan} span The argument list's span, from its `(` through
   *   its `)`.
   * @returns {FlanExpression} The arguments' expression.
   */
  #argsNodeOf(args, spans, span) {
    const items = args.map((arg) => {
      if (arg instanceof OptItem) {
        return new SpreadItem(this.#optArrayOf(arg), arg.span);
      }

      return (arg instanceof SpreadItem) ? arg : new NodeBox(arg);
    });

    if ((items.length === 1) && (items[0] instanceof SpreadItem)) {
      return /** @type {FlanExpression} */ (items[0].expression);
    }

    return this._prot_arrayNodeOf(items, spans, span);
  }

  /**
   * Gets the expression an optional argument or array element desugars to:
   * an array of its operand's value, or an empty array if the operand
   * produces `void`, evaluating the operand once. That is a block which binds
   * the operand's value, which may be `void`, with an optional declaration
   * (see `VarDef`) of a name the text does not write (`opt value`, see
   * {@link #freshName}), and produces `[]` or
   * `[<name>]` by an `If` on an `IsVoid` of it:
   *
   * ```
   * Block { vars: [VarDef { name: "opt value", expr: <operand>,
   *   opt: true }], statements: [], result: If { test: IsVoid { expr:
   *   VarRef { name: "opt value" } }, then: Literal [], else: <array of
   *   the VarRef> } }
   * ```
   *
   * Each node has the span of the item, from its `?`.
   *
   * @param {OptItem} item The optional argument or element.
   * @returns {FlanExpression} The expression.
   */
  #optArrayOf(item) {
    const { span } = item;
    const name     =
      LanguageParser.#freshName(LanguageParser.#OPT_VALUE_NAME,
        this.#identNames);

    return Block.of(
      [],
      If.of(
        IsVoid.of(VarRef.of(name, span), span),
        Literal.of(new FabricArray([]), span),
        this._prot_arrayNodeOf(
          [new NodeBox(VarRef.of(name, span))], [span], span),
        span),
      span, null,
      [VarDef.of(name, /** @type {*} */ (item.expression), span, true)]);
  }

  /**
   * Checks that a method call's arguments, about to be parsed, do not begin
   * with `*`: a message is applied to a value (`(<target>.<name>)(*<message>)`
   * to a getter's), not in a method call.
   *
   * @throws {FlanSyntaxError} Thrown if they do.
   */
  #checkNotApplied() {
    const next = this._prot_peek();

    if (next.isPunctuation('*')) {
      throw FlanSyntaxError.appliedInMethodCall(next.location);
    }
  }

  /**
   * Parses the message of an application, `<target>(*<message>)`, after the
   * `(`, with the `*` next: the `*`, the message (an expression), and the
   * `)`, the message being the call's only argument.
   *
   * @returns {FlanExpression} The message's node, as a call takes it (see
   *   {@link #unspanned}).
   * @throws {FlanSyntaxError} Thrown if anything but the `)` follows the
   *   message.
   */
  #parseAppliedMessage() {
    const star    = this._prot_next();
    const message = this.expressionOf(this.parseExpression(false, ')', true));

    if (!this._prot_next().isPunctuation(')')) {
      // What ended the message was a `,`.
      throw FlanSyntaxError.appliedNotAlone(star.location);
    }

    return LanguageParser.#unspanned(message);
  }

  /**
   * Parses a method call's or a call's argument list, after the `(`, through
   * the `)`; or a template hole's contents, after its `{`, through its `}`.
   * Each argument is an expression or a spread (see {@link #parseArgInto}),
   * which a `,` or the closing delimiter ends.
   *
   * @param {string} [closer] The closing delimiter: `)` (the default), or
   *   `}` for a template hole or a braced `throw`.
   * @param {ArgRules} [rules] What the list allows; by default, what a call's
   *   does.
   * @param {?FlanExpression} [messageName] The expression of a message's name,
   *   if it is a message's.
   * @returns {{ args: Array<FlanExpression|SpreadItem|OptItem|KeywordItem>,
   *   spans: Array<?TextSpan> }} The arguments, and their spans as written.
   */
  #parseArgs(closer = ')', rules = new ArgRules(), messageName = null) {
    const args  = [];
    const spans = [];

    if (this._prot_consumePunctuation(closer) === null) {
      while (!this.#parseArgInto(args, spans, closer, rules)) {
        // @emptyBlock
      }
    }

    this._prot_checkArgs(args, messageName);

    return { args, spans };
  }

  /**
   * Parses an expression marked with a prefix `?` at the start of a
   * result (`=> ?<expr>`, a function's `=> ?<expr>`, `return ?<expr>`,
   * `break ?<expr>`, `break <name> => ?<expr>`), after the `?`: one
   * operand, as for any operand marked with `?` (see {@link
   * #parseMarkedOperand}), in a position which accepts `void`. What ends
   * it is left unconsumed.
   *
   * @param {boolean} inList Whether the expression is one of a list.
   * @param {?string} closer What closing delimiter ends the expression.
   * @param {boolean} commaEnds Whether a `,` ends the expression too.
   * @returns {FlanExpression} The operand's node.
   */
  #parseMarkedResult(inList, closer, commaEnds) {
    this.#skipToOperand(inList);

    const operand = this.#parseOperand(inList, closer, commaEnds);

    if (inList) {
      this._prot_endAtLineBreaks();
    }

    const next = this._prot_peek();

    if ((operand.operator !== null) || next.isPunctuation('?')) {
      throw FlanSyntaxError.compoundMarkedOperand(
        next.text, next.location);
    }

    return this.expressionOf(operand);
  }

  /**
   * Parses an operand marked with a prefix `?` (that the operand may be
   * `void`), after the `?`, up to the delimiter which ends it, which is left
   * unconsumed: the operand must be one, with no binary operator or
   * conditional of its own (`f(?(a ?? b))`, not `f(?a ?? b)`), so that what
   * the mark applies to is plain. The operand is in a position which
   * accepts `void`.
   *
   * @param {string} closer The closing delimiter: `)`, `]`, or `}`.
   * @param {boolean} commaEnds Whether a `,` ends the operand too.
   * @returns {FlanExpression} The operand's node.
   */
  #parseMarkedOperand(closer, commaEnds) {
    this._prot_skipWhitespace();

    const operand = this.#parseOperand(false, closer, commaEnds);

    const next = this._prot_peek();

    if (next.isPunctuation(closer) || (commaEnds && next.isPunctuation(','))) {
      return this.expressionOf(operand);
    } else if ((operand.operator !== null) || next.isPunctuation('?')) {
      throw FlanSyntaxError.compoundMarkedOperand(
        next.text, next.location);
    }

    throw this._prot_mismatch(next,
      commaEnds ? `\`,\` or \`${closer}\`` : `\`${closer}\``);
  }

  /**
   * Parses an optional item, after its `?`: one operand (see
   * {@link #parseMarkedOperand}), up to the `,` or the closing delimiter
   * which ends it, which is left unconsumed.
   *
   * @param {Token} token The `?`.
   * @param {string} closer The closing delimiter.
   * @returns {OptItem} The item, with the span from its `?`.
   */
  #parseOptItem(token, closer) {
    const node = this.#parseMarkedOperand(closer, true);

    return new OptItem(node, this.#spanOf(token.position));
  }

  /**
   * Parses the rest of a bracket form or a slice form, after the `[`,
   * through the `]`. A bracket form (`[<key>]`) calls `op []` with the key.
   * A slice form (`[<start>..<end>]` or `[<start>..!<end>]`) calls
   * `op [..]` or `op [..!]` with the start and the end; with no end
   * (`[<start>..]`), with the start alone; and with no start (`[..<end>]`),
   * with `0` and the end. A slice with neither is a syntax error. The key,
   * the start, and the end are each an expression, which a `..` or `..!`
   * ends as well as the `]` (see {@link #parseOperand}).
   *
   * @returns {{ name: string, args: Array<FlanExpression> }} The method's
   *   name and its arguments.
   */
  #parseBracketRest() {
    const first = this._prot_peek();

    if (first.isPunctuation('...')) {
      // A bracket form holds one expression.
      throw FlanSyntaxError.spreadInBracketForm(first.location);
    } else if (LanguageParser.#isSliceToken(first)) {
      // A slice with no start, which is `0`.
      this._prot_next();

      const name = LanguageParser.#sliceMethodOf(first);

      if (this._prot_peek().isPunctuation(']')) {
        throw FlanSyntaxError.sliceWithoutBounds(
          first.text, first.location);
      }

      const end = this.#parseBracketPart();

      this.#expectBracketEnd();

      return {
        name,
        args: [Literal.of(LanguageParser.#ZERO, null), end]
      };
    }

    const start = this.#parseBracketPart();
    const after = this._prot_next();

    if (after.isPunctuation(']')) {
      return { name: Call.BRACKET_METHOD, args: [start] };
    }

    // `parseOperand()` ends an expression in a bracket form only at a `]`
    // or a `..` or `..!`.
    const name = LanguageParser.#sliceMethodOf(after);

    if (this._prot_peek().isPunctuation(']')) {
      // A slice with no end, which runs to the end of the value.
      this._prot_next();
      return { name, args: [start] };
    }

    const end = this.#parseBracketPart();

    this.#expectBracketEnd();

    return { name, args: [start, end] };
  }

  /**
   * Parses one expression of a bracket form or a slice form (its key, its
   * start, or its end), up to but not including what ends it: a `]`, `..`,
   * or `..!`. A literal followed directly by one of those is taken as is,
   * without the expression grammar.
   *
   * @returns {FlanExpression} The expression.
   */
  #parseBracketPart() {
    this._prot_skipWhitespace();

    const token   = this._prot_next();
    const primary = this.#primaryFrom(token, ']', false, false);

    if (primary.kind === 'literal') {
      const next = this._prot_peek();

      if (next.isPunctuation(']') || LanguageParser.#isSliceToken(next)) {
        return primary;
      }
    }

    this.#noteSigned(token);

    return this.expressionOf(
      this.parseExpression(false, ']', false, primary, token.position));
  }

  /**
   * Consumes the `]` which ends a slice form, after its end.
   *
   * @throws {FlanSyntaxError} Thrown if what follows is not a `]` (such
   *   as a second `..`).
   */
  #expectBracketEnd() {
    const token = this._prot_next();

    if (!token.isPunctuation(']')) {
      throw this._prot_mismatch(token, '`]`');
    }
  }

  /**
   * Gets the span of the source text from a position to another, less any
   * whitespace around it, or `null` if there is no start.
   *
   * @param {?number} start The start, as the stream counts position, or
   *   `null` if it is not known.
   * @param {number} [end] The end (exclusive), likewise; the stream's
   *   current position by default.
   * @returns {?TextSpan} The span, or `null` for none.
   */
  #spanOf(start, end = this._prot_stream.position) {
    return (start === null) ? null : this._prot_spanOf(start, end);
  }

  /**
   * Notes in `_prot_signedStarts` the start of an operand whose first token
   * begins it with a sign or a prefix operator (see {@link #isSignedStart}).
   *
   * @param {Token} token The operand's first token.
   */
  #noteSigned(token) {
    if (LanguageParser.#isSignedStart(token)) {
      this._prot_signedStarts.add(token.position);
    }
  }

  //
  // Static members
  //

  /**
   * @type {ReadonlyMap<string, { cluster: string, methodName: ?string,
   *   level?: number, fromRight?: boolean, conjunct?: boolean }>}
   * The binary operators: for each, the cluster it belongs to, the name of the
   * intrinsics object's method it calls, or `null` if it is not defined as a
   * call, and for an arithmetic or bitwise operator, and `as`, its precedence
   * level within its cluster (the higher binding tighter) and whether it
   * joins from the right (`**` alone), and whether it is a **conjunct**: an
   * operator whose form may be an operand of `&&` and `||` without parentheses
   * (each comparison operator, and `instanceof`). An expression has operators
   * of one cluster only (see {@link #parseOperatorChain}), but that a conjunct
   * may be an operand's operator in a boolean chain (see {@link #isConjunct}).
   * The clusters are the `void` wrangler, which is `??` alone; the comparison
   * operators, `instanceof` among them; the boolean operators `&&` and `||`,
   * which make `If`s; the arithmetic operators; the bitwise operators; the
   * coercion operator `as` alone; and the `::` of a guard check alone, which is
   * not an operator, but is read as one. Each comparison, arithmetic, bitwise,
   * and coercion operator is defined as a call of the intrinsics object's
   * method named `infix ` and then the operator.
   */
  static #BINARY_OPERATORS = new Map([
    [VoidWrangler.OPERATOR, { cluster: 'voidWrangler', methodName: null }],
    [':==:',                { cluster: 'comparison', methodName: 'infix :==:',
      conjunct: true }],
    [':!=:',                { cluster: 'comparison', methodName: 'infix :!=:',
      conjunct: true }],
    [':<:',                 { cluster: 'comparison', methodName: 'infix :<:',
      conjunct: true }],
    [':<=:',                { cluster: 'comparison', methodName: 'infix :<=:',
      conjunct: true }],
    [':>:',                 { cluster: 'comparison', methodName: 'infix :>:',
      conjunct: true }],
    [':>=:',                { cluster: 'comparison', methodName: 'infix :>=:',
      conjunct: true }],
    [':<=>:',               { cluster: 'comparison', methodName: 'infix :<=>:',
      conjunct: true }],
    ['==',                  { cluster: 'comparison', methodName: 'infix ==',
      conjunct: true }],
    ['!=',                  { cluster: 'comparison', methodName: 'infix !=',
      conjunct: true }],
    ['<',                   { cluster: 'comparison', methodName: 'infix <',
      conjunct: true }],
    ['<=',                  { cluster: 'comparison', methodName: 'infix <=',
      conjunct: true }],
    ['>',                   { cluster: 'comparison', methodName: 'infix >',
      conjunct: true }],
    ['>=',                  { cluster: 'comparison', methodName: 'infix >=',
      conjunct: true }],
    ['<=>',                 { cluster: 'comparison', methodName: 'infix <=>',
      conjunct: true }],
    [Intrinsics.INSTANCEOF_KEYWORD,
      { cluster: 'comparison', methodName: Intrinsics.INSTANCEOF_METHOD,
        conjunct: true }],
    ['&&',                  { cluster: 'boolean', methodName: null }],
    ['||',                  { cluster: 'boolean', methodName: null }],
    ['+',          { cluster: 'arithmetic', methodName: 'infix +', level: 1 }],
    ['-',          { cluster: 'arithmetic', methodName: 'infix -', level: 1 }],
    ['*',          { cluster: 'arithmetic', methodName: 'infix *', level: 2 }],
    ['/',          { cluster: 'arithmetic', methodName: 'infix /', level: 2 }],
    ['%',          { cluster: 'arithmetic', methodName: 'infix %', level: 2 }],
    ['**',         { cluster: 'arithmetic', methodName: 'infix **', level: 3,
      fromRight: true }],
    ['<<',         { cluster: 'bitwise', methodName: 'infix <<', level: 4 }],
    ['>>',         { cluster: 'bitwise', methodName: 'infix >>', level: 4 }],
    ['&',          { cluster: 'bitwise', methodName: 'infix &', level: 3 }],
    ['^',          { cluster: 'bitwise', methodName: 'infix ^', level: 2 }],
    ['|',          { cluster: 'bitwise', methodName: 'infix |', level: 1 }],
    [Intrinsics.AS_KEYWORD,
      { cluster: 'coercion', methodName: Intrinsics.AS_METHOD, level: 1 }],
    [GuardCheck.OPERATOR,   { cluster: 'guardCheck', methodName: null }]
  ]);

  /**
   * @type {ReadonlyMap<string, string>} The compound assignment operators,
   * each an arithmetic or bitwise operator followed by `=` (such as `+=`):
   * for each, the name of the intrinsics object's method its operator calls.
   */
  static #COMPOUND_ASSIGNMENTS = new Map(
    [...LanguageParser.#BINARY_OPERATORS]
      .filter(([, { cluster }]) =>
        (cluster === 'arithmetic') || (cluster === 'bitwise'))
      .map(([operator, { methodName }]) =>
        [`${operator}=`, /** @type {string} */ (methodName)]));

  /**
   * @type {FabricInt} The start of a slice form written with none
   * (`x[..<end>]`): `0`.
   */
  static #ZERO = FabricInt.from(0);

  /**
   * @type {string} What declares a name, as {@link #declared} notes it, for
   * a function statement, or a named function in its own body.
   */
  static #FUNCTION_DECLARATION = 'function';

  /**
   * @type {string} What {@link #declared} notes for a class statement's
   * name.
   */
  static #CLASS_DECLARATION = 'class';

  /**
   * @type {string} What {@link #declared} notes for an instance variable,
   * one which may not hold `void`.
   */
  static #INSTANCE_DECLARATION = 'instance';

  /**
   * @type {string} What {@link #declared} notes for an instance variable
   * which may hold `void` (`const ?x`).
   */
  static #INSTANCE_OPT_DECLARATION = 'instance?';

  /**
   * @type {string} What {@link #declared} notes for a static variable
   * (`static const`).
   */
  static #STATIC_VAR_DECLARATION = 'staticVar';

  /**
   * @type {string} What {@link #declared} notes for a static variable which
   * may hold `void` (`static const ?x`).
   */
  static #STATIC_OPT_DECLARATION = 'staticVar?';

  /**
   * @type {string} What declares a name, as {@link #declared} notes it, for
   * a `let ?`, whose variable may hold `void`.
   */
  static #LET_OPT_DECLARATION = 'let?';

  /**
   * @type {string} What declares a name, as {@link #declared} notes it, for
   * an import's binding.
   */
  static #IMPORT_DECLARATION = 'import';

  /**
   * @type {string} What declares a name, as {@link #declared} notes it, for
   * a namespace import's namespace.
   */
  static #NAMESPACE_DECLARATION = 'namespace';

  /**
   * @type {string} What declares a name, as {@link #declared} notes it, for
   * a function's argument.
   */
  static #ARG_DECLARATION = 'argument';

  /**
   * @type {string} What declares a name, as {@link #declared} notes it, for
   * a `catch` handler's catch name.
   */
  static #CATCH_DECLARATION = 'catch';

  /**
   * @type {ReadonlyMap<?string, string>} For each kind of declaration
   * which declares no variable (and for none, `null`), the kind of name it
   * is, as `FlanSyntaxError.notAssignable()` takes it.
   */
  static #NOT_ASSIGNABLE = new Map([
    [VarDef.KEYWORD,                          'const'],
    [LanguageParser.#FUNCTION_DECLARATION,    'function'],
    [LanguageParser.#CLASS_DECLARATION,       'class'],
    [LanguageParser.#IMPORT_DECLARATION,      'import'],
    [LanguageParser.#NAMESPACE_DECLARATION,   'import'],
    [LanguageParser.#ARG_DECLARATION,         'argument'],
    [LanguageParser.#CATCH_DECLARATION,       'catch name'],
    [null,                                    'undeclared']
  ]);

  /**
   * @type {Set<string>} The first words of the forms which stand bare
   * (see {@link #bareForms}).
   */
  static #BARE_FORM_WORDS = Object.freeze(new Set([
    Block.KEYWORD, Class.FINAL_KEYWORD, Class.KEYWORD, FunctionNode.KEYWORD,
    FunctionNode.RETURN_KEYWORD, If.KEYWORD, Loop.BREAK_KEYWORD,
    Loop.CONTINUE_KEYWORD, Loop.WHILE_KEYWORD, Throw.KEYWORD, Try.KEYWORD
  ]));

  /**
   * @type {Set<string>} The first words of the forms which an `else`, a
   * `catch`, or a `finally` directly after is taken as meant to go on with.
   */
  static #CONTINUABLE_WORDS = Object.freeze(new Set([
    If.KEYWORD, Loop.WHILE_KEYWORD, Try.KEYWORD
  ]));

  /**
   * @type {ReadonlyMap<string, string>} The prefix operators: for each, the
   * name of the method it calls on its operand, which is `op ` and then the
   * operator (see {@link #parsePrefixRest}).
   */
  static #PREFIX_OPERATORS = new Map([
    ['!', 'op !'],
    ['~', 'op ~'],
    ['+', 'op +'],
    ['-', 'op -']
  ]);

  /**
   * @type {ReadonlyArray<string>} The tokens which come before the name in a
   * declaration, an argument's included (see {@link
   * #nextDeclaredNamePosition}).
   */
  static #DECLARATION_STARTS = Object.freeze([
    VarDef.KEYWORD, VarDef.LET_KEYWORD, FunctionNode.KEYWORD,
    Class.FINAL_KEYWORD, Class.KEYWORD, '?', '...', ':'
  ]);

  /**
   * @type {string} The intrinsics object's method which a message calls
   * (see {@link #parseMessageRest}).
   */
  static #MESSAGE_METHOD = 'message';

  /**
   * @type {string} The method which the presence test `x?` calls on an
   * `IsVoid` of its operand (see {@link #parseOperand}).
   */
  static #PRESENCE_METHOD = 'op !';

  /**
   * @type {string} The base of the name an optional argument's or
   * element's value is bound to in the block it desugars to (see {@link
   * #optArrayOf}), made into a name the text does not write (see {@link
   * #freshName}). (An optional entry of a literal is an optional argument of
   * a call of `with`.)
   */
  static #OPT_VALUE_NAME = 'opt value';

  /**
   * @type {string} The base of the name of the rest argument of the
   * constructor the parser makes for a class whose text has no `constructor`
   * (see {@link #instanceConstructorOf}), made into a name the class's text
   * does not use (see {@link #freshName}).
   */
  static #PASS_ARGS_NAME = 'new args';

  /**
   * @type {string} The prefix of the base of the name a constructor's
   * argument named like an instance variable is renamed to (see {@link
   * #instanceConstructorOf}), made into a name the class's text does not use
   * (see {@link #freshName}).
   */
  static #ARG_PREFIX = 'arg ';

  /**
   * @type {string} The base of the name of the keyword rest argument of the
   * constructor the parser makes for a class whose text has no
   * `constructor`, as {@link #PASS_ARGS_NAME}.
   */
  static #PASS_KEYWORDS_NAME = 'new keywords';

  /**
   * @type {string} The name a class with no `extends` has as its superclass
   * expression, a reference to it.
   */
  static #OBJECT_NAME = 'Object';

  /** @type {string} The key of a template hole's record for its keywords. */
  static #HOLE_KEYWORDS = 'keywords';

  /** @type {string} The key of a template hole's record for its name. */
  static #HOLE_NAME = 'name';

  /** @type {string} The key of a template hole's record for its value. */
  static #HOLE_VALUE = 'value';

  /** @type {string} The token which begins a block's result. */
  static #RESULT_ARROW = '=>';

  /**
   * @type {ReadonlyArray<string>} The punctuation which, right after an
   * escaping form's keyword (and name), ends it with `void`.
   */
  static #VALUE_ENDERS = Object.freeze([';', '}', ')', ']', ',', ':']);

  /**
   * @type {ReadonlyArray<string>} The punctuation tokens that open a
   * value.
   */
  static #VALUE_OPENERS = Object.freeze(['[', '{', '#']);

  /**
   * @type {RegExp} Matcher for the first character of a malformed token which
   * begins a value. A `---`, which begins a doc comment, is told apart from a
   * sign.
   */
  static #MALFORMED_VALUE_START_REGEX = /^["`@0-9+-]$/;

  /**
   * @type {string} The word which, as an expression, produces `void`. At
   * an array element or a record entry's value, the value syntax reads it
   * first, as a hole or as the entry's absence.
   */
  static #VOID_WORD = 'void';

  /**
   * @type {string} The power operator, which joins from the right, and whose
   * base must not begin with a sign (see {@link #parseLeveled}).
   */
  static #POWER_OPERATOR = '**';

  /**
   * Makes the block which the body of a function (or a static block) is in
   * where it uses `return`: one which binds the breaker that `return` invokes,
   * with the body as its result.
   *
   * @param {FlanExpression} body The body.
   * @returns {Block} The block.
   */
  static #returnBlockOf(body) {
    return Block.of([], body, body.span,
      Block.breakerNameOf(FunctionNode.RETURN_KEYWORD), [], [], true);
  }

  /**
   * Makes the error for a `return` with a value, where there may be none.
   *
   * @param {ResultKind} resultKind The rule for what the function may give.
   * @param {Token} keyword The word `return`.
   * @returns {?FlanSyntaxError} The error, or `null` where there may be a
   *   value.
   */
  static #returnValueError(resultKind, keyword) {
    switch (resultKind) {
      case 'constructor': {
        return FlanSyntaxError.returnValueInConstructor(keyword.location);
      }

      case 'staticBlock': {
        return FlanSyntaxError.returnValueInStaticBlock(keyword.location);
      }

      case 'voidGuard': {
        return FlanSyntaxError.returnValueInVoidFunction(keyword.location);
      }

      default: {
        return null;
      }
    }
  }

  /**
   * Tells why a function's body always produces `void`, if the parse can
   * tell that it does: it is a block with no `=>` result and no `return`,
   * which does not plainly throw (see {@link #alwaysExits}), or it is `void`
   * (a block with no result and no breaker, so that no `break` out of it
   * gives a value). A function with such a body may have no `* returns:` in
   * its doc comment (see `DocSection`), and with one of the first kind, no
   * named result guard, unless the guard lets it produce `void` (an
   * `OptionalGuard`).
   *
   * @param {Token} token The body's first token: its `{`, or the `=>`.
   * @param {FlanExpression} expr The body, as parsed.
   * @param {boolean} usesReturn Whether the body uses `return`.
   * @returns {?('noResult'|'voidBody')} Why, or `null` if the parse cannot
   *   tell.
   */
  static #voidBodyReasonOf(token, expr, usesReturn) {
    if (expr.kind !== 'block') {
      return null;
    }

    const block = /** @type {Block} */ (expr);

    if (token.isPunctuation('{')) {
      return ((block.result === null) && !usesReturn
          && !LanguageParser.#alwaysExits(block))
        ? 'noResult'
        : null;
    }

    return ((block.result === null) && (block.breakerName === null))
      ? 'voidBody'
      : null;
  }

  /**
   * Checks an assignment, given what declares the name it assigns.
   *
   * @param {string} name The name.
   * @param {?string} kind What declares it, as {@link #declared} notes it, or
   *   `null` for nothing.
   * @param {Token} first The assignment's first token.
   * @param {?Token} mark The `?` after its `=`, or `null` for none.
   * @throws {FlanSyntaxError} Thrown if the name is not a variable's, or if the
   *   assignment is of what may be `void` and the variable may not hold it.
   */
  static #checkAssignable(name, kind, first, mark) {
    const notAssignable = LanguageParser.#NOT_ASSIGNABLE.get(kind);

    if (notAssignable !== undefined) {
      // A `const` is shown as the text which declares it begins.
      const shown = (kind === VarDef.KEYWORD)
        ? VarRef.referenceTextOf(name)
        : VarRef.variableTextOf(name);

      throw FlanSyntaxError.notAssignable(shown, notAssignable, first.location);
    } else if ((mark !== null)
        && (kind !== LanguageParser.#LET_OPT_DECLARATION)
        && (kind !== LanguageParser.#INSTANCE_OPT_DECLARATION)
        && (kind !== LanguageParser.#STATIC_OPT_DECLARATION)) {
      throw FlanSyntaxError.notOptVariable(VarRef.variableTextOf(name),
        mark.location);
    }
  }

  /**
   * Checks a function's `=>` result, of its body or at the top of its body
   * block, given the function's result guard: if the guard requires every call
   * to give a value, the result may not be `void`.
   *
   * @param {ResultKind} resultKind The rule for what the function may give.
   * @param {FlanExpression} result The result.
   * @param {Token} arrow The `=>`.
   * @throws {FlanSyntaxError} Thrown if the result cannot meet the guard.
   */
  static #checkResultValue(resultKind, result, arrow) {
    if ((resultKind === 'varRef') && LanguageParser.#isVoid(result)) {
      throw FlanSyntaxError.voidResultWithResultGuard(arrow.location);
    }
  }

  /**
   * Checks that a doc comment is attached to what follows it, the thing it
   * documents: nothing between them but whitespace, with no blank line, and
   * something after it.
   *
   * @param {Token} token The doc comment.
   * @throws {FlanSyntaxError} Thrown if it is not attached.
   */
  static #checkDocAttachment(token) {
    const doc = /** @type {DocComment} */ (token.value);

    if (doc.endAfter) {
      throw FlanSyntaxError.docCommentNoTarget(token.location);
    } else if (doc.blankLineAfter) {
      throw FlanSyntaxError.docCommentBlankLine(token.location);
    } else if (doc.commentAfter) {
      throw FlanSyntaxError.docCommentInterrupted(token.location);
    }
  }

  /**
   * Gets the span of a nested block made by {@link #blockOf}: from the start
   * of its first statement to the end of the block it is nested in.
   *
   * @param {FlanStatement} first Its first statement.
   * @param {?TextSpan} outer The span of the block it is nested in, or
   *   `null` for none.
   * @returns {?TextSpan} The span, or `null` if either has none.
   */
  static #restSpanOf(first, outer) {
    const start = first.span?.start;

    if ((outer === null) || (start === undefined)
        || (outer.start === undefined) || (outer.length === undefined)) {
      return null;
    }

    return { start, length: (outer.start + outer.length) - start };
  }

  /**
   * Indicates whether a token, the first of an operand, begins it with a sign
   * or a prefix operator: a prefix operator, or a number written with a
   * sign.
   *
   * @param {Token} token The token.
   * @returns {boolean} `true` iff so.
   */
  static #isSignedStart(token) {
    return (token.kind === 'punctuation')
      ? LanguageParser.#PREFIX_OPERATORS.has(token.text)
      : ((token.kind === 'number') && /^[+-]/.test(token.text));
  }

  /**
   * Indicates whether a token, right after an escaping form's keyword (and
   * name), ends the form with `void`: the end (of the text, or a line
   * break which ends a statement), one of {@link #VALUE_ENDERS}, or what
   * can only follow an operand (a `.`, or a binary operator which is not
   * also a prefix operator), so that the error there is that the form is not an
   * operand. (A `?` there begins a value marked with `?`; see {@link
   * #breakValueAfter}.)
   *
   * @param {Token} token The token.
   * @returns {boolean} `true` iff so.
   */
  static #endsEscapeForm(token) {
    return (token.kind === 'end')
      || LanguageParser.#VALUE_ENDERS.some((p) => token.isPunctuation(p))
      || token.isPunctuation('.')
      || (LanguageParser.#isBinaryOperator(token)
        && !LanguageParser.#PREFIX_OPERATORS.has(token.text));
  }

  /**
   * Indicates whether a token can begin an operand: a word, a number, a
   * string, a symbol, an opening delimiter, a `#`, or a prefix operator.
   *
   * @param {Token} token The token.
   * @returns {boolean} `true` iff so.
   */
  static #startsOperand(token) {
    switch (token.kind) {
      case 'docComment':
      case 'end': {
        return false;
      }

      case 'punctuation': {
        return token.isPunctuation('(')
          || LanguageParser.#VALUE_OPENERS.includes(token.text)
          || LanguageParser.#PREFIX_OPERATORS.has(token.text);
      }

      case 'word': {
        // The binary operators written as words (`as`, `instanceof`) cannot
        // begin an operand.
        return !Intrinsics.WORD_OPERATORS.includes(token.text);
      }

      default: {
        return true;
      }
    }
  }

  /**
   * Indicates whether a token is an assignment's operator: `=`, or a
   * compound assignment operator (such as `+=`).
   *
   * @param {Token} token The token.
   * @returns {boolean} `true` iff so.
   */
  static #isAssignmentOperator(token) {
    return (token.kind === 'punctuation')
      && ((token.text === '=')
        || LanguageParser.#COMPOUND_ASSIGNMENTS.has(token.text));
  }

  /**
   * Indicates whether a token is a binary operator.
   *
   * @param {Token} token The token.
   * @returns {boolean} `true` iff so.
   */
  static #isBinaryOperator(token) {
    switch (token.kind) {
      case 'punctuation': {
        return LanguageParser.#BINARY_OPERATORS.has(token.text);
      }

      case 'word': {
        // The binary operators written as words, `as` and `instanceof`.
        return Intrinsics.WORD_OPERATORS.includes(token.text);
      }

      default: {
        return false;
      }
    }
  }

  /**
   * Gets the name of the intrinsics object's method a binary operator calls.
   *
   * @param {string} operator The operator.
   * @returns {?string} The name, or `null` if the operator is not defined
   *   as a call.
   */
  static #methodOf(operator) {
    return LanguageParser.#BINARY_OPERATORS.get(operator)?.methodName ?? null;
  }

  /**
   * Indicates whether a binary operator is a conjunct, whose form may be an
   * operand of `&&` and `||` without parentheses, as {@link #BINARY_OPERATORS}
   * marks it: each comparison operator, `instanceof` among them.
   *
   * @param {?string} operator The operator, or `null` for none.
   * @returns {boolean} `true` iff so.
   */
  static #isConjunct(operator) {
    return LanguageParser.#BINARY_OPERATORS.get(
      /** @type {string} */ (operator))?.conjunct === true;
  }

  /**
   * Joins the operands of a chain around each of its operators which
   * `matches` accepts, in place, in one pass: from the left, or with
   * `fromRight`, from the right. Each such operator and the operands on
   * either side of it become one operand, which `make` makes of them, so
   * that a run of them makes a tree which leans to the side it is joined
   * from; the other operators and operands stay as they are, in order. It
   * takes time in proportion to the length of the chain.
   *
   * @template T
   * @param {Array<T>} operands The operands, one more than the operators.
   * @param {Array<string>} ops The operators, each between two operands.
   * @param {(op: string) => boolean} matches Which operators to join around.
   * @param {boolean} fromRight Whether to join from the right.
   * @param {(op: string, left: T, right: T) => T} make Makes the operand
   *   of an operator and its two operands.
   */
  static #joinAround(operands, ops, matches, fromRight, make) {
    if (fromRight) {
      // The operands from `at` on, and the operators from `opAt` on, are
      // those kept so far; `operands[at]` is the right operand of the next
      // join.
      let at   = operands.length - 1;
      let opAt = ops.length;

      for (let i = ops.length - 1; i >= 0; i--) {
        if (matches(ops[i])) {
          operands[at] = make(ops[i], operands[i], operands[at]);
        } else {
          opAt--;
          at--;
          ops[opAt]    = ops[i];
          operands[at] = operands[i];
        }
      }

      operands.splice(0, at);
      ops.splice(0, opAt);
    } else {
      // The operands through `at`, and the first `opCount` operators, are
      // those kept so far; `operands[at]` is the left operand of the next
      // join.
      let at      = 0;
      let opCount = 0;

      for (let i = 0; i < ops.length; i++) {
        if (matches(ops[i])) {
          operands[at] = make(ops[i], operands[at], operands[i + 1]);
        } else {
          ops[opCount] = ops[i];
          opCount++;
          at++;
          operands[at] = operands[i + 1];
        }
      }

      operands.length = at + 1;
      ops.length      = opCount;
    }
  }

  /**
   * Indicates whether a token is a declaration's first word, `const` or
   * `let`.
   *
   * @param {Token} token The token.
   * @returns {boolean} Whether it is.
   */
  static #isDeclarationWord(token) {
    return (token.kind === 'word')
      && ((token.text === VarDef.KEYWORD)
        || (token.text === VarDef.LET_KEYWORD));
  }

  /**
   * Indicates whether an expression is `void`, in parentheses or not, which
   * plainly gives no value.
   *
   * @param {FlanExpression} node The expression.
   * @returns {boolean} Whether it is.
   */
  static #isVoid(node) {
    return (node.kind === 'block') && (node.breakerName === null)
      && (node.vars.length === 0) && (node.funcs.length === 0)
      && (node.statements.length === 0) && (node.result === null);
  }

  /**
   * Indicates whether a token is the word `unused`, which marks a
   * definition (or a declared argument, or a catch name) as unused on
   * purpose.
   *
   * @param {Token} token The token.
   * @returns {boolean} Whether it is.
   */
  static #isUnusedWord(token) {
    return (token.kind === 'word') && (token.text === VarDef.UNUSED_KEYWORD);
  }

  /**
   * Indicates whether a token is the word `export`, which begins an
   * exported statement in a module.
   *
   * @param {Token} token The token.
   * @returns {boolean} Whether it is.
   */
  static #isExportWord(token) {
    return (token.kind === 'word') && (token.text === Program.EXPORT_KEYWORD);
  }

  /**
   * Indicates whether a `word` token's text is an identifier. A token the
   * tokenizer flags (`Token`'s `isIdentifier`, which the value tokenizer sets
   * on every word that is one) is taken without testing its text again; for
   * any other, we test its text (`@this/util`'s `IdentifierUtil`), since a
   * `false` flag means only that the tokenizer did not flag it.
   *
   * @param {Token} token The token.
   * @returns {boolean} `true` iff the token's text is an identifier.
   */
  static #isIdentifier(token) {
    return token.isIdentifier || IdentifierUtil.isIdentifier(token.text);
  }

  /**
   * Indicates whether a token is the word `void`.
   *
   * @param {Token} token The token.
   * @returns {boolean} Whether it is.
   */
  static #isVoidWord(token) {
    return (token.kind === 'word') && (token.text === LanguageParser.#VOID_WORD);
  }

  /**
   * Indicates whether a word is reserved, and so cannot be a variable's
   * name (see {@link ReservedWords}).
   *
   * @param {string} word The word.
   * @returns {boolean} `true` iff it is reserved.
   */
  static #isReservedWord(word) {
    return ReservedWords.has(word);
  }

  /**
   * Makes the error for a token which follows a complete operand and which
   * neither goes on with the expression nor ends it. The message states the
   * mistake in terms of where the expression is, and never lists the forms
   * which could have gone on with it: a closing delimiter with nothing open; a
   * token inside a delimiter, where the delimiter's own ways to go on are a
   * short closed choice; a token after a statement of a list, where an
   * expression operator or the end of the statement is all that could follow;
   * and a token after the one expression which was expected. An assignment
   * operator (`=`, `+=`, and the like) is either an attempt to assign to an
   * expression statement's own expression (`x.y = 1`) or an assignment inside
   * an expression (`if (x = 1)`).
   *
   * @param {Token} token The token.
   * @param {boolean} inList Whether the expression is one of a list.
   * @param {?string} closer What closing delimiter ends the expression, as
   *   {@link #parseExpression} takes it.
   * @param {boolean} commaEnds Whether a `,` ends the expression too.
   * @param {boolean} statementTop Whether the operand ends an expression
   *   statement's own expression so far (outside every delimiter and every
   *   form which nests an expression of its own), where an assignment
   *   operator is an attempt to assign to that expression rather than an
   *   assignment inside an expression.
   * @param {boolean} [mayGoOn] Whether an operator could follow the operand, as
   *   the default has it; `false` after a guard check's guard.
   * @returns {FlanSyntaxError} The error, ready to throw.
   */
  static #afterOperandError(token, inList, closer, commaEnds, statementTop,
      mayGoOn = true) {
    const { text, location } = token;

    if (token.kind === 'docComment') {
      return FlanSyntaxError.docCommentNotExpected(location);
    } else if (LanguageParser.#isAssignmentOperator(token)) {
      return statementTop
        ? FlanSyntaxError.assignmentToExpression(location)
        : FlanSyntaxError.assignmentInExpression(text, location);
    } else if (token.isPunctuation(':') && (closer === ']') && commaEnds) {
      // An array literal's element followed by a `:`: an indexed entry whose
      // index is neither an `int` literal nor in parentheses.
      return FlanSyntaxError.indexedEntryIndex(location);
    } else if ((closer !== null) && inList) {
      return FlanSyntaxError.unexpectedToken(text,
        mayGoOn
          ? `an expression operator, end of statement, or \`${closer}\``
          : `end of statement or \`${closer}\``,
        location);
    } else if (closer !== null) {
      return FlanSyntaxError.unexpectedToken(
        text, LanguageParser.#expressionEnds(closer, commaEnds), location);
    } else if (token.isCloser()) {
      return FlanSyntaxError.unmatchedCloser(text, location);
    } else if (inList) {
      return FlanSyntaxError.unexpectedToken(text,
        mayGoOn
          ? 'an expression operator or end of statement'
          : 'end of statement',
        location);
    } else {
      return FlanSyntaxError.unexpectedTokenAfter(
        text, 'the expression', location);
    }
  }

  /**
   * Indicates whether a token separates a slice form's start from its end:
   * `..` or `..!`.
   *
   * @param {Token} token The token.
   * @returns {boolean} `true` iff so.
   */
  static #isSliceToken(token) {
    return token.isPunctuation('..') || token.isPunctuation('..!');
  }

  /**
   * Gets the slice method a slice form's separator calls: `op [..]` for
   * `..`, and `op [..!]` for `..!`.
   *
   * @param {Token} token The separator.
   * @returns {string} The method's name.
   */
  static #sliceMethodOf(token) {
    return token.isPunctuation('..')
      ? Call.SLICE_METHOD
      : Call.EXCLUSIVE_SLICE_METHOD;
  }

  /**
   * Describes what ends an expression inside a delimiter, for error
   * messages: the delimiter's closer, and a `,` where one separates.
   *
   * @param {string} closer What closing delimiter ends the expression, as
   *   {@link #parseExpression} takes it.
   * @param {boolean} commaEnds Whether a `,` ends the expression too.
   * @returns {string} The description.
   */
  static #expressionEnds(closer, commaEnds) {
    return commaEnds ? `\`,\` or \`${closer}\`` : `\`${closer}\``;
  }


  /**
   * Adds the name of an argument declaration, just read, to those of the
   * argument list.
   *
   * @param {?string} name The name, or `null` for a placeholder.
   * @param {Token} token The name's token.
   * @param {Set<string>} names The names so far.
   * @throws {FlanSyntaxError} Thrown if the name is among them.
   */
  static #declareArg(name, token, names) {
    if (name === null) {
      return;
    } else if (names.has(name)) {
      throw FlanSyntaxError.redeclaration(
        VarRef.variableTextOf(name), token.location);
    }

    names.add(name);
  }

  /**
   * Gets a declared argument as its errors show it: the name it binds, or `-`
   * for a placeholder. Called only when such an error is being made.
   *
   * @param {?string} name The name, or `null` for a placeholder.
   * @returns {string} The text.
   */
  static #argTextOf(name) {
    return (name === null) ? Arg.PLACEHOLDER : VarRef.variableTextOf(name);
  }

  /**
   * Makes the error of a namespace's name used as a value.
   *
   * @param {string} name The name.
   * @param {Token} token The token it starts with.
   * @returns {FlanSyntaxError} The error.
   */
  static #namespaceAsValue(name, token) {
    return FlanSyntaxError.namespaceAsValue(VarRef.variableTextOf(name),
      VarRef.referenceTextOf(name), token.location);
  }

  /**
   * Makes up a name for a node the parser writes in (a renamed constructor
   * argument, a constructor's rest arguments, an optional argument's value):
   * the given
   * base, or the base and a number (`new args 2`), the first which is not
   * among the names the text writes as `#ident("<name>")`. Every made-up
   * name has a space in it, so no identifier is one, and `#ident(...)` is
   * the only way a text could name one; avoiding those names, the made-up
   * one neither hides nor is hidden by one the text has.
   *
   * @param {string} base The base.
   * @param {{ has: (name: string) => boolean }} used The names not to make,
   *   such as the set of those written as `#ident(...)`.
   * @returns {string} The name.
   */
  static #freshName(base, used) {
    let name = base;

    for (let i = 2; used.has(name); i++) {
      name = `${base} ${i}`;
    }

    return name;
  }

  /**
   * Makes a class's static constructor (its `staticConstructor`), which every
   * class has: its static variables' initializers and static member classes
   * (each an assignment), in the order of the class's text, followed by its
   * static block (`static { ... }`), if it has one. When it has neither, the
   * body is an empty block; when it has only initializers, the body is a block
   * of them; when it has a static block (with or without initializers), the
   * body is a block whose `statements` are the initializers (empty if none)
   * and whose `result` is the static block (with `resultOpt` set).
   *
   * @param {?FlanExpression} staticBlock The static block, or `null` if none.
   * @param {*} staticBlockSpan The span of `static { ... }`, or `null`.
   * @param {Array<*>} staticInit The initializers and static member
   *   classes, each an assignment.
   * @param {*} staticSpan The span of `staticInit`, if any.
   * @returns {FlanFunction} The static constructor.
   */
  static #staticConstructorOf(staticBlock, staticBlockSpan, staticInit,
      staticSpan) {
    if (staticBlock === null) {
      const span = (staticInit.length === 0) ? null : staticSpan;

      return FunctionNode.of(null, [], Block.of(staticInit, null, span), span,
        null, true);
    }

    const expr = Block.of(staticInit, staticBlock, staticBlockSpan, null, [],
      [], true);

    return FunctionNode.of(null, [], expr, staticBlockSpan, null, true);
  }

  /**
   * Makes a class statement's references to the class which reach its
   * private state explicit, now that its body is complete (a getter which
   * wins over a static variable of the same name may come later in it): as
   * `ClassRefs` resolves them, a getter call `class.x` or `C.x` which reaches
   * the static variable or static helper function `x` is a `StaticRef` of
   * it, and a method call `class.h(...)` which reaches the static helper
   * function `h` is the call of `op ()` on a `StaticRef` of it. This
   * includes the references a class inside it makes by its name.
   *
   * @param {Class} node The class statement, as parsed.
   * @returns {Class} The class statement, with the references made
   *   explicit, or the same one if it has none.
   */
  static #withStateRefs(node) {
    const refs = ClassRefs.stateRefsOf(node);

    if (refs.size === 0) {
      return node;
    }

    return FlanAst.rewritten(node, (n, walk) => {
      const ref = refs.get(n);

      if (ref === undefined) {
        return null;
      }

      const call   = /** @type {*} */ (n);
      const target = /** @type {FlanExpression} */ (walk(call.target));

      if (ref.kind !== 'helperCall') {
        return StaticRef.of(target, /** @type {string} */ (ref.member),
          call.span);
      }

      // The function, spanning the reference to the class, called.
      const func = StaticRef.of(target, /** @type {string} */ (ref.member),
        call.target.span);

      if (call.staticMessage !== null) {
        return Call.of(func, Call.CALL_METHOD,
          call.args.map((/** @type {*} */ a) => walk(a)), call.span,
          (call.keywords === null)
            ? null
            : call.keywords.map((/** @type {*} */ k, /** @type {number} */ i) =>
              (((i % 2) === 0) ? k : walk(k))));
      }

      // The call of the intrinsic `message` with the helper's name, as its
      // name is fixed: the same call, of `op ()`.
      const [, args, keywords] = call.message.args;

      return Call.applyOf(func, Call.CALL_METHOD,
        /** @type {*} */ (walk(args)), call.span,
        (keywords === undefined) ? null : /** @type {*} */ (walk(keywords)));
    });
  }

  /**
   * Indicates whether arguments as written (see {@link #parseArgs}) have a
   * shape known as written: no spread, optional argument, optional keyword
   * argument, computed keyword, or keyword spread. A call or a message of
   * such arguments has a {@link Message} node; any other's shape is decided
   * only at run time.
   *
   * @param {Array<FlanExpression|SpreadItem|OptItem|KeywordItem>} args The
   *   arguments.
   * @returns {boolean} Whether their shape is known as written.
   */
  static #isStaticShape(args) {
    return args.every((arg) => (arg instanceof KeywordItem)
      ? ((arg.key !== null) && !(arg.value instanceof OptItem))
      : !((arg instanceof SpreadItem) || (arg instanceof OptItem)));
  }

  /**
   * Gets the keyword arguments of a shape known as written (see
   * {@link #isStaticShape}) as a {@link Message} node takes them: pairs of a
   * keyword and its expression.
   *
   * @param {Array<KeywordItem>} keywords The keyword arguments.
   * @returns {?Array<string|FlanExpression>} The pairs, or `null` for none.
   */
  static #keywordPairsOf(keywords) {
    return (keywords.length === 0)
      ? null
      : keywords.flatMap((kw) => [
        /** @type {string} */ (kw.key),
        /** @type {FlanExpression} */ (kw.value)
      ]);
  }

  /**
   * Gets the node of a message to apply, as a call's: a {@link Message} node
   * with no span of its own, as a call form's message has (so that
   * `<target>(*#.<name>(...))` is the node `<target>.<name>(...)` is), and any
   * other expression as it is.
   *
   * @param {FlanExpression} node The message's node.
   * @returns {FlanExpression} The node to apply.
   */
  static #unspanned(node) {
    return (node instanceof Message)
      ? Message.of(node.name, [...node.args], null,
        (node.keywords === null) ? null : [...node.keywords])
      : node;
  }

  /**
   * Gets the name a string literal gives (after a `.`, in `#ident(...)`, or
   * as a method's quoted name), if it is within a symbol's limit, a name
   * being a symbol (`FabricSymbol.MAX_LENGTH`).
   *
   * @param {Token} token The string literal's token.
   * @returns {string} The name.
   */
  static #nameText(token) {
    const name = /** @type {string} */ (token.value);

    if (FabricSymbol.isTooLong(name)) {
      throw FlanSyntaxError.symbolTooLong(
        FabricSymbol.MAX_LENGTH, token.location);
    }

    return name;
  }

  /**
   * Whether an expression plainly throws without completing normally: a
   * `throw`, an unnamed block (one with no `breakerName`) that plainly
   * throws in one of its `vars`, `statements`, or `result`, an `if`/`else`
   * both of whose branches plainly throw, or a `try` whose `finally` plainly
   * throws or whose `body` (and `handler`, if present) plainly throws. A
   * named block (or loop, which desugars to one) is not counted, since a
   * `break` can leave it early.
   *
   * @param {FlanExpression} node The expression.
   * @returns {boolean} `true` if `node` plainly throws.
   */
  static #alwaysExits(node) {
    switch (node.kind) {
      case 'throw': {
        return true;
      }

      case 'block': {
        if (node.breakerName !== null) {
          return false;
        }

        return node.vars.some((v) => LanguageParser.#alwaysExits(v.expr))
          || node.statements.some((s) => LanguageParser.#alwaysExits(
            (s.kind === 'varSet') ? s.expr : s))
          || ((node.result !== null)
            && LanguageParser.#alwaysExits(node.result));
      }

      case 'if': {
        return (node.else !== null)
          && LanguageParser.#alwaysExits(node.then)
          && LanguageParser.#alwaysExits(node.else);
      }

      case 'try': {
        if ((node.finally !== null)
            && LanguageParser.#alwaysExits(node.finally)) {
          return true;
        }

        return (node.handler === null)
          ? LanguageParser.#alwaysExits(node.body)
          : (LanguageParser.#alwaysExits(node.body)
            && LanguageParser.#alwaysExits(node.handler));
      }

      default: {
        return false;
      }
    }
  }

  static {
    Object.freeze(this);
  }
}
