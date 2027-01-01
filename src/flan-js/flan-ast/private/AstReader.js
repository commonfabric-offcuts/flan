import {
  FabricArray, FabricBoolean, FabricInt, FabricMessage, FabricPickle,
  FabricRecord, FabricString, FabricSymbol
} from '@this/data-model';
import { FlanArgError } from '@this/error';
import { IdentifierUtil, MessageText } from '@this/text-syntax';

import { AstPayload } from '#p/AstPayload';
import { AstWalk } from '#p/AstWalk';
import { FlanAstErrors } from '#p/FlanAstErrors';
import { VarIdUses } from '#p/VarIdUses';
import { Arg } from '#x/Arg';
import { Block } from '#x/Block';
import { Call } from '#x/Call';
import { Class } from '#x/Class';
import { ClassChecks } from '#x/ClassChecks';
import { ClassVar } from '#x/ClassVar';
import { FreeVariables } from '#x/FreeVariables';
import { Function } from '#x/Function';
import { GuardCheck } from '#x/GuardCheck';
import { If } from '#x/If';
import { IgnoredResults } from '#x/IgnoredResults';
import { Import } from '#x/Import';
import { Intrinsics } from '#x/Intrinsics';
import { IsVoid } from '#x/IsVoid';
import { Literal } from '#x/Literal';
import { Loop } from '#x/Loop';
import { LoopBreaks } from '#x/LoopBreaks';
import { Message } from '#x/Message';
import { ModuleExport } from '#x/ModuleExport';
import { OptionalGuard } from '#x/OptionalGuard';
import { OwnDeclarationUses } from '#x/OwnDeclarationUses';
import { Program } from '#x/Program';
import { Project } from '#x/Project';
import { StaticRef } from '#x/StaticRef';
import { Super } from '#x/Super';
import { SuperConstruct } from '#x/SuperConstruct';
import { Throw } from '#x/Throw';
import { Try } from '#x/Try';
import { UniversalPrelude } from '#x/UniversalPrelude';
import { UnusedBindings } from '#x/UnusedBindings';
import { VarDef } from '#x/VarDef';
import { VarId } from '#x/VarId';
import { VarRef } from '#x/VarRef';
import { VarSet } from '#x/VarSet';
import { VoidGuard } from '#x/VoidGuard';
import { VoidWrangler } from '#x/VoidWrangler';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */
/** @typedef {import('#x/Arg').ArgKind} ArgKind */
/** @typedef {import('#x/FreeVariables').FlanNode} FlanNode */

/**
 * @typedef {'any'|'expression'|'statement'|'varDef'|'varRef'|'resultGuard'
 *   |'checkGuard'|'helper'|'method'|'unnamedFunction'|'definition'|'import'
 *   |'moduleExport'|'program'|'arg'|'classVar'}
 *   Want
 * What may stand at a place in a tree: any node (at the root alone); an
 * expression; an expression or a `VarSet` (a block's statement); a
 * `VarDef`; a `VarRef` (an argument's guard, or the one in an
 * `OptionalGuard`); a `VarRef`, an `OptionalGuard`, or a `VoidGuard` (a
 * function's result guard); a `VarRef` or an `OptionalGuard` (a
 * `GuardCheck`'s guard); a `Function` with an `id` (a class's helper
 * function); one with a `name` (a class's method); one with neither (a
 * class's constructor); a `Function` or a `Class` with an `id` (a block's
 * `funcs`); an
 * `Import` (a program's `imports`); a `ModuleExport` (a program's
 * `moduleExports`); a `Program` (the root of a program to run); an `Arg` (a
 * function's `args`, a `Try`'s `catchArg`); or a `ClassVar` (a class's
 * `instanceVars` and `staticVars`).
 */

/**
 * The reading of a value as a Flan AST: what `FlanAst.fromValue()` does.
 * It checks a value tree against the manual's page on Flan AST types and
 * rebuilds it as typed nodes, depth first in each node's field order (the
 * order that page lists them), reporting the first problem found as a
 * `FlanAstError` whose message states where in the tree it is.
 */
export class AstReader {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {ReadonlyMap<string, { kind: string, fields: ReadonlyArray<string>,
   *   required: ReadonlyArray<string> }>} The types, by name: each one's kind
   * (as its class's `kind` gives it), its fields in order (`span` aside),
   * and which of them are required.
   */
  static #TYPES = new Map([
    ['Arg',          AstReader.#type('arg',
      'id? kind key? guard? doc? unused?')],
    ['Block',        AstReader.#type('block',
      'breakerId? vars? funcs? statements result? resultOpt?')],
    ['Call',         AstReader.#type('call', 'target message')],
    ['ClassVar',     AstReader.#type('classVar',
      'id guard? opt? mutable? memberClass? unused? doc?')],
    ['Class',        AstReader.#type('class',
      'id? doc? final? superclass instanceVars? instanceConstructor '
      + 'instanceMethods? finalMethodNames? '
      + 'instanceFuncs? staticVars? staticConstructor staticMethods? '
      + 'staticFinalMethodNames? staticFuncs? unused?')],
    ['Function',     AstReader.#type('function',
      'id? name? args resultGuard? expr doc? resultDoc? resultOpt? unused?')],
    ['GuardCheck',   AstReader.#type('guardCheck', 'expr guard')],
    ['If',           AstReader.#type('if', 'test then else?')],
    ['Import',       AstReader.#type('import',
      'source namespace? bindings?')],
    ['Intrinsics',   AstReader.#type('intrinsics', '')],
    ['IsVoid',       AstReader.#type('isVoid', 'expr')],
    ['Literal',      AstReader.#type('literal', 'value')],
    ['Loop',         AstReader.#type('loop', 'expr')],
    ['Message',      AstReader.#type('message', 'name args keywords?')],
    ['ModuleExport', AstReader.#type('moduleExport', 'name')],
    ['OptionalGuard', AstReader.#type('optionalGuard', 'guard')],
    ['Program',      AstReader.#type('program',
      'project? imports? moduleExports? body exports? doc?')],
    ['StaticRef',    AstReader.#type('staticRef', 'target name')],
    ['Super',        AstReader.#type('super', '')],
    ['SuperConstruct', AstReader.#type('superConstruct', 'args keywords?')],
    ['Throw',        AstReader.#type('throw', 'problem keywords?')],
    ['Try',          AstReader.#type('try',
      'body catchArg? handler? finally?')],
    ['VarDef',       AstReader.#type('varDef',
      'id guard? expr mutable? opt? unused? doc?')],
    ['VarRef',       AstReader.#type('varRef', 'id')],
    ['VarSet',       AstReader.#type('varSet', 'id expr opt?')],
    ['VoidGuard',    AstReader.#type('voidGuard', '')],
    ['VoidWrangler', AstReader.#type('voidWrangler', 'operands')]
  ]);

  /**
   * @type {RegExp} A tag in the Flan AST types' namespace, with the type's
   * name and version.
   */
  static #TAG_REGEX = /^core[.]flan[.]ast[.]([^.@]*)@(.*)$/;

  /**
   * @type {ReadonlyMap<string, number>} The kinds of a function's argument
   * declarations, each with its rank in the order they must come in (the two
   * keyword kinds being of one rank). As `Function` has them.
   */
  static #KIND_RANKS = new Map([
    ['required', 0], ['opt', 1], ['rest', 2], ['keyword', 3],
    ['optKeyword', 3], ['keywordRest', 4]
  ]);

  /**
   * @type {Set<string>} The kinds of argument declaration of which there may
   * be at most one.
   */
  static #ONE_ONLY_KINDS = new Set(['rest', 'keywordRest']);

  /**
   * Reads a value as a Flan AST of any node type.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {FlanNode} The tree, as typed nodes.
   * @throws {import('@this/error').FlanAstError} Thrown if the value is
   *   not a Flan AST.
   */
  static read(value) {
    return AstReader.#read(value, 'any');
  }

  /**
   * Reads a value as a Flan AST whose root is an expression.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {FlanNode} The tree, as typed nodes.
   * @throws {import('@this/error').FlanAstError} Thrown if the value is
   *   not a Flan AST, or its root is not an expression.
   */
  static readExpression(value) {
    return AstReader.#read(value, 'expression');
  }

  /**
   * Reads a value as a Flan AST whose root is a `Program`.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {FlanNode} The tree, as typed nodes.
   * @throws {import('@this/error').FlanAstError} Thrown if the value is
   *   not a Flan AST, or its root is not a `Program`.
   */
  static readProgram(value) {
    return AstReader.#read(value, 'program');
  }

  /**
   * Reads a value as a Flan AST, and checks it whole. It reads first making
   * no paths for an error's sake; only if that reading fails does it read
   * again with paths, to say where (the second reading failing the same way,
   * in full).
   *
   * @param {BaseFabricValue} value The value.
   * @param {Want} want What the root may be.
   * @returns {FlanNode} The tree, as typed nodes.
   */
  static #read(value, want) {
    let root;

    try {
      root = AstReader.#node(value, null, want);
    } catch (e) {
      AstReader.#node(value, [], want);
      throw e;
    }

    return AstReader.#checked(root);
  }

  /**
   * Gets the names a program's body declares at the program's top: a
   * block's own declarations (its `vars` and `funcs`); and for a top-level
   * program's function, its arguments but for the emit function, which has no
   * name, and its body block's. Any other function's arguments and body are a
   * scope inside the program's.
   *
   * @param {FlanNode} body The program's body.
   * @returns {Array<string>} The names.
   */
  static #topNamesOf(body) {
    /** @type {Array<string>} */
    const result = [];
    let   block  = body;

    if ((body instanceof Function) && body.isTopLevelProgram) {
      for (const { id } of body.args) {
        if (typeof id === 'string') {
          result.push(id);
        }
      }
      block = body.expr;
    }

    if (block instanceof Block) {
      result.push(...block.vars.map((v) => v.id));
      result.push(...block.funcs.map((f) => /** @type {string} */ (f.id)));
    }

    return result;
  }

  /**
   * Checks a tree read whole, as a program's text is checked when parsed: that
   * every unnamed `break` and `continue` in it has a loop in its function to
   * refer to (see {@link LoopBreaks}), that it refers to their breakers, and to
   * a `return`'s, only as those do, and has an emit function only for a
   * top-level program (see {@link VarIdUses}), that no stated
   * result in it is unused (see {@link IgnoredResults}), that its classes keep
   * their rules (see {@link ClassChecks}), that no declaration in it uses its
   * own name in its expression (see {@link OwnDeclarationUses}), and that every
   * binding in it is used, or marked `unused` and not used (see {@link
   * UnusedBindings}).
   *
   * @param {FlanNode} root The tree's root.
   * @returns {FlanNode} The root.
   * @throws {import('@this/error').FlanAstError} Thrown if a check fails.
   */
  static #checked(root) {
    const loopProblem = LoopBreaks.firstOf(root);

    if (loopProblem !== null) {
      throw FlanAstErrors.loopBreak(FlanAstErrors.pathText(loopProblem.path),
        LoopBreaks.messageOf(loopProblem));
    }

    const idProblem = VarIdUses.firstOf(root);

    if (idProblem !== null) {
      throw FlanAstErrors.varIdUse(
        FlanAstErrors.pathText(idProblem.path), idProblem.message);
    }

    const found = IgnoredResults.firstOf(root);

    if (found !== null) {
      throw FlanAstErrors.resultNotUsed(FlanAstErrors.pathText(found.path),
        IgnoredResults.messageOf(found));
    }

    const classProblem = ClassChecks.firstOf(root);

    if (classProblem !== null) {
      throw FlanAstErrors.classRule(
        FlanAstErrors.pathText(classProblem.path), classProblem.message);
    }

    const ownUse = OwnDeclarationUses.firstOf(root);

    if (ownUse !== null) {
      throw FlanAstErrors.ownDeclarationUse(
        FlanAstErrors.pathText(ownUse.path),
        OwnDeclarationUses.messageOf(ownUse));
    }

    const unused = UnusedBindings.firstOf(root);

    if (unused !== null) {
      throw FlanAstErrors.unusedBinding(FlanAstErrors.pathText(unused.path),
        UnusedBindings.messageOf(unused));
    }

    return root;
  }

  /**
   * Checks that a field holds `true`, as a flag field must when present.
   *
   * @param {BaseFabricValue} value The field's value.
   * @param {?Array<string|number>} path Where.
   * @returns {boolean} `true`.
   */
  static #flag(value, path) {
    if (!((value instanceof FabricBoolean) && value.value)) {
      throw FlanAstErrors.fieldForm(FlanAstErrors.pathText(path),
        '`true` (or no such field)', AstReader.#got(value));
    }

    return true;
  }

  /**
   * Describes a value for a message.
   *
   * @param {BaseFabricValue} value The value.
   * @returns {string} The description.
   */
  static #got(value) {
    if (value instanceof FabricBoolean) {
      return `\`${value.value}\``;
    }

    return FlanAstErrors.describe(value);
  }

  /**
   * Gets the elements of an array field, which may have no holes.
   *
   * @param {BaseFabricValue} value The field's value.
   * @param {?Array<string|number>} path Where.
   * @param {string} expected What the field must be, as words.
   * @returns {Array<BaseFabricValue>} The elements.
   */
  static #elements(value, path, expected) {
    if (!(value instanceof FabricArray)) {
      throw FlanAstErrors.fieldForm(FlanAstErrors.pathText(path), expected,
        AstReader.#got(value));
    }

    /** @type {Array<BaseFabricValue>} */
    const result = [];
    const items  = value.items();

    while (items.next()) {
      if (items.holeCount !== 0) {
        throw FlanAstErrors.fieldForm(
          FlanAstErrors.pathText(AstReader.#step(path, result.length)),
          'an element (no hole)', 'a hole');
      }

      result.push(/** @type {BaseFabricValue} */ (items.element));
    }

    return result;
  }

  /**
   * Checks that a literal's value holds nothing which has identity: no
   * `object` and no `iota`, at any depth.
   *
   * @param {BaseFabricValue} value The value.
   * @param {?Array<string|number>} path Where.
   */
  static #checkLiteralValue(value, path) {
    const { typeName } = value;

    if ((typeName === 'object') || (typeName === 'iota')) {
      throw FlanAstErrors.literalHolds(
        FlanAstErrors.pathText(path), value.className);
    } else if (value instanceof FabricArray) {
      const items = value.items();
      let   at    = 0;

      while (items.next()) {
        if (items.holeCount === 0) {
          AstReader.#checkLiteralValue(
            /** @type {BaseFabricValue} */ (items.element),
            AstReader.#step(path, at));
          at++;
        } else {
          at += items.holeCount;
        }
      }
    } else if (value instanceof FabricRecord) {
      for (const [key, v] of value.entries()) {
        AstReader.#checkLiteralValue(v, AstReader.#step(path, key));
      }
    } else if (value instanceof FabricPickle) {
      AstReader.#checkLiteralValue(value.payload,
        AstReader.#step(path, 'payload'));
    } else if (value instanceof FabricMessage) {
      AstReader.#checkLiteralValue(value.args, AstReader.#step(path, 'args'));
      AstReader.#checkLiteralValue(value.keywords,
        AstReader.#step(path, 'keywords'));
    }
  }

  /**
   * Reads an `Import`'s `bindings`.
   *
   * @param {BaseFabricValue} value The field's value.
   * @param {?Array<string|number>} path Where.
   * @returns {Array<{ key: string, id: string }>} The bindings.
   */
  static #bindings(value, path) {
    const expected = 'a non-empty `array` of binding records';
    const elements = AstReader.#elements(value, path, expected);
    /** @type {Array<{ key: string, id: string }>} */
    const result   = [];
    const ids      = new Set();

    if (elements.length === 0) {
      throw FlanAstErrors.fieldForm(FlanAstErrors.pathText(path), expected,
        'an empty `array`');
    }

    for (let i = 0; i < elements.length; i++) {
      const here    = AstReader.#step(path, i);
      const element = elements[i];

      if (!(element instanceof FabricRecord)) {
        throw FlanAstErrors.fieldForm(FlanAstErrors.pathText(here),
          'a binding record `{ key, id }`', AstReader.#got(element));
      }

      for (const field of element.keys()) {
        if (!['key', 'id'].includes(field)) {
          throw FlanAstErrors.fieldForm(
            FlanAstErrors.pathText(AstReader.#step(here, field)),
            'no such field (a binding has `key` and `id`)',
            AstReader.#got(/** @type {*} */ (element.getElseNull(field))));
        }
      }

      const key = AstReader.#symbol(
        AstReader.#required(element, 'key', here, 'binding'),
        AstReader.#step(here, 'key'));
      const id  = AstReader.#symbol(
        AstReader.#required(element, 'id', here, 'binding'),
        AstReader.#step(here, 'id'));

      if (ids.has(id)) {
        throw FlanAstErrors.declaredTwice(FlanAstErrors.pathText(here), id);
      }

      ids.add(id);
      result.push({ key, id });
    }

    return result;
  }

  /**
   * Reads a class's `finalMethodNames` or `staticFinalMethodNames`: a non-empty
   * `array` of `symbol`s, no name twice, each the name of one of that side's
   * methods; or nothing.
   *
   * @param {?BaseFabricValue} value The field's value, or `null` for none.
   * @param {?Array<string|number>} path Where it is.
   * @param {ReadonlyArray<*>} methods The side's methods.
   * @returns {Array<string>} The names.
   */
  static #finalNames(value, path, methods) {
    if (value === null) {
      return [];
    }

    const methodNames = new Set(methods.map((m) => m.name));
    const what        = 'a non-empty `array` of `symbol`s, each the name of '
      + 'one of the class\'s methods of that side, no name twice '
      + '(or no such field)';

    const elements = AstReader.#elements(value, path, what);

    if (elements.length === 0) {
      throw FlanAstErrors.fieldForm(FlanAstErrors.pathText(path), what,
        'an empty `array`');
    }

    /** @type {Array<string>} */
    const names = [];

    for (const [i, item] of elements.entries()) {
      if (!(item instanceof FabricSymbol) || !methodNames.has(item.string)
          || names.includes(item.string)) {
        throw FlanAstErrors.fieldForm(
          FlanAstErrors.pathText(AstReader.#step(path, i)), what,
          AstReader.#got(item));
      }

      names.push(item.string);
    }

    return names;
  }

  /**
   * Reads a `Class`'s `instanceVars` or `staticVars`: `ClassVar`s. (A
   * variable's initializer is an assignment in its side's constructor, as is
   * a member class's making.)
   *
   * @param {BaseFabricValue} value The field's value.
   * @param {?Array<string|number>} path Where.
   * @param {boolean} [isClassSide] Whether these are static variables.
   * @returns {Array<ClassVar>} The variables.
   */
  static #classVars(value, path, isClassSide = false) {
    const what = isClassSide ? 'static variable' : 'instance variable';

    return AstReader.#nodes(value, path, 'classVar',
      `a non-empty \`array\` of \`ClassVar\`s (the ${what}s)`, true);
  }

  /**
   * Reads a `Function`'s `args`: `Arg`s, in the order of their kinds, no
   * id or keyword twice (a placeholder, with no id, any number of
   * times).
   *
   * @param {BaseFabricValue} value The field's value.
   * @param {?Array<string|number>} path Where.
   * @returns {Array<Arg>} The argument declarations.
   */
  static #args(value, path) {
    /** @type {Array<Arg>} */
    const result   = AstReader.#nodes(value, path, 'arg',
      'an `array` of `Arg`s', false);
    const ids      = new Set();
    const keys     = new Set();
    /** @type {?ArgKind} */
    let   prevKind = null;

    for (const [i, arg] of result.entries()) {
      const here = AstReader.#step(path, i);
      const kind = arg.argKind;

      if (prevKind !== null) {
        const ranks    = AstReader.#KIND_RANKS;
        const rank     = /** @type {number} */ (ranks.get(kind));
        const prevRank = /** @type {number} */ (ranks.get(prevKind));

        if ((rank < prevRank)
            || ((rank === prevRank) && AstReader.#ONE_ONLY_KINDS.has(kind))) {
          throw FlanAstErrors.argOrder(FlanAstErrors.pathText(here), kind,
            prevKind);
        }
      }

      if (arg.id !== null) {
        if (ids.has(arg.id)) {
          throw FlanAstErrors.declaredTwice(FlanAstErrors.pathText(here),
            arg.id);
        }

        ids.add(arg.id);
      }

      if (arg.key !== null) {
        if (keys.has(arg.key)) {
          throw FlanAstErrors.argKeyTwice(FlanAstErrors.pathText(here),
            arg.key);
        }

        keys.add(arg.key);
      }

      prevKind = kind;
    }

    return result;
  }

  /**
   * Reads a value as a node.
   *
   * @param {BaseFabricValue} value The value.
   * @param {?Array<string|number>} path Where.
   * @param {Want} want What may stand there.
   * @returns {FlanNode} The node.
   */
  static #node(value, path, want) {
    if (!(value instanceof FabricPickle)) {
      throw FlanAstErrors.notANode(FlanAstErrors.pathText(path),
        AstReader.#got(value));
    }

    const tag   = value.tag.string;
    const match = tag.match(AstReader.#TAG_REGEX);

    if (match === null) {
      throw FlanAstErrors.notANode(FlanAstErrors.pathText(path),
        `a pickle tagged \`${MessageText.contentOf(tag)}\``);
    }

    const [, typeName, version] = match;

    if (tag === VarId.TAG.string) {
      throw FlanAstErrors.notANode(FlanAstErrors.pathText(path), 'a `VarId`');
    }

    const type = (version === '1') ? AstReader.#TYPES.get(typeName) : null;

    if (!type) {
      throw FlanAstErrors.unknownType(FlanAstErrors.pathText(path), tag);
    }

    AstReader.#checkWant(want, type.kind, typeName, value, path);

    const { payload } = value;

    if (typeName === 'Intrinsics') {
      if (payload.typeName !== 'null') {
        throw FlanAstErrors.payloadForm(FlanAstErrors.pathText(path), typeName,
          '`null`',
          AstReader.#got(payload));
      }

      return Intrinsics.of();
    } else if (!(payload instanceof FabricRecord)) {
      throw FlanAstErrors.payloadForm(FlanAstErrors.pathText(path), typeName,
        'a `record`',
        AstReader.#got(payload));
    }

    for (const field of payload.keys()) {
      if ((field !== 'span') && !type.fields.includes(field)) {
        throw FlanAstErrors.unexpectedField(FlanAstErrors.pathText(path),
          typeName, field);
      }
    }

    for (const field of type.required) {
      if (payload.getElseNull(field) === null) {
        throw FlanAstErrors.missingField(FlanAstErrors.pathText(path),
          typeName, field);
      }
    }

    const fields = /** @type {FabricRecord} */ (payload);
    const get    = (/** @type {string} */ name) => fields.getElseNull(name);
    const at     = (/** @type {string} */ name) => AstReader.#step(path, name);
    const span   = AstReader.#span(get('span'), at('span'));

    try {
      return AstReader.#build(typeName, get, at, span);
    } catch (e) {
      // A rule the reading above did not check, which the node's own
      // constructor did: reported at the node, with the constructor's words.
      if (e instanceof FlanArgError) {
        throw FlanAstErrors.fieldForm(FlanAstErrors.pathText(path),
          `a valid \`${typeName}\``, `one where ${e.message}`);
      }
      throw e;
    }
  }

  /**
   * Checks that a guard, if it is a `VarRef`, refers to a variable which the
   * program names, and not to one which the language makes.
   *
   * @param {string} kind The node's kind.
   * @param {FabricPickle} value The node, as a value.
   * @param {?Array<string|number>} path Where, or `null` while only reading
   *   (see {@link #read}).
   */
  static #checkGuardName(kind, value, path) {
    const { payload } = value;
    const id          = ((kind === 'varRef') && (payload instanceof FabricRecord))
      ? payload.getElseNull('id')
      : null;

    if (id instanceof FabricPickle) {
      throw FlanAstErrors.fieldForm(
        FlanAstErrors.pathText(AstReader.#step(path, 'id')),
        'a `symbol` (a guard is a variable which a program names)',
        AstReader.#got(id));
    }
  }

  /**
   * Checks that a node which stands as an expression is not a class's method: a
   * `Function` with a `name`.
   *
   * @param {string} kind The node's kind.
   * @param {FabricPickle} value The node, as a value.
   * @param {?Array<string|number>} path Where, or `null` while only reading
   *   (see {@link #read}).
   */
  static #checkNotMethod(kind, value, path) {
    const { payload } = value;
    const name        = ((kind === 'function')
      && (payload instanceof FabricRecord))
      ? payload.getElseNull('name')
      : null;

    if (name !== null) {
      throw FlanAstErrors.fieldForm(
        FlanAstErrors.pathText(AstReader.#step(path, 'name')),
        'no `name` (only a class\'s method has one)', AstReader.#got(name));
    }
  }

  /**
   * Checks that a node's kind may stand where it is.
   *
   * @param {Want} want What may stand there.
   * @param {string} kind The node's kind.
   * @param {string} typeName The node's type.
   * @param {FabricPickle} value The node, as a value.
   * @param {?Array<string|number>} path Where, or `null` while only reading
   *   (see {@link #read}).
   */
  static #checkWant(want, kind, typeName, value, path) {
    const isExpression = AstPayload.EXPRESSION_KINDS.includes(kind);

    switch (want) {
      case 'expression': {
        if (!isExpression) {
          throw FlanAstErrors.wrongKind(FlanAstErrors.pathText(path),
            'an expression', typeName);
        }
        AstReader.#checkNotMethod(kind, value, path);
        break;
      }

      case 'statement': {
        if (!isExpression && (kind !== 'varSet')) {
          throw FlanAstErrors.wrongKind(FlanAstErrors.pathText(path),
            'an expression or a `VarSet`', typeName);
        }
        AstReader.#checkNotMethod(kind, value, path);
        break;
      }

      case 'varDef': {
        if (kind !== 'varDef') {
          throw FlanAstErrors.wrongKind(FlanAstErrors.pathText(path),
            'a `VarDef`', typeName);
        }
        break;
      }

      case 'varRef': {
        if (kind !== 'varRef') {
          throw FlanAstErrors.wrongKind(FlanAstErrors.pathText(path),
            'a `VarRef`', typeName);
        }
        AstReader.#checkGuardName(kind, value, path);
        break;
      }

      case 'resultGuard': {
        if (!Function.RESULT_GUARD_KINDS.includes(kind)) {
          throw FlanAstErrors.wrongKind(FlanAstErrors.pathText(path),
            'a `VarRef`, an `OptionalGuard`, or a `VoidGuard`', typeName);
        }
        AstReader.#checkGuardName(kind, value, path);
        break;
      }

      case 'checkGuard': {
        if (!GuardCheck.GUARD_KINDS.includes(kind)) {
          throw FlanAstErrors.wrongKind(FlanAstErrors.pathText(path),
            'a `VarRef` or an `OptionalGuard`', typeName);
        }
        AstReader.#checkGuardName(kind, value, path);
        break;
      }

      case 'arg': {
        if (kind !== 'arg') {
          throw FlanAstErrors.wrongKind(FlanAstErrors.pathText(path),
            'an `Arg`', typeName);
        }
        break;
      }

      case 'classVar': {
        if (kind !== 'classVar') {
          throw FlanAstErrors.wrongKind(FlanAstErrors.pathText(path),
            'a `ClassVar`', typeName);
        }
        break;
      }

      case 'import': {
        if (kind !== 'import') {
          throw FlanAstErrors.wrongKind(FlanAstErrors.pathText(path),
            'an `Import`', typeName);
        }
        break;
      }

      case 'moduleExport': {
        if (kind !== 'moduleExport') {
          throw FlanAstErrors.wrongKind(FlanAstErrors.pathText(path),
            'a `ModuleExport`', typeName);
        }
        break;
      }

      case 'program': {
        if (kind !== 'program') {
          throw FlanAstErrors.wrongKind(FlanAstErrors.pathText(path),
            'a `Program`', typeName);
        }
        break;
      }

      case 'unnamedFunction': {
        const payload = value.payload;

        if (kind !== 'function') {
          throw FlanAstErrors.wrongKind(FlanAstErrors.pathText(path),
            'a `Function`', typeName);
        } else if (payload instanceof FabricRecord) {
          for (const field of ['id', 'name']) {
            const got = payload.getElseNull(field);

            if (got !== null) {
              throw FlanAstErrors.fieldForm(
                FlanAstErrors.pathText(AstReader.#step(path, field)),
                `no \`${field}\` (a constructor has none)`,
                AstReader.#got(got));
            }
          }
        }
        break;
      }

      case 'definition': {
        if (kind === 'class') {
          const payload = value.payload;

          if ((payload instanceof FabricRecord)
              && (payload.getElseNull('id') === null)) {
            throw FlanAstErrors.classWithoutId(FlanAstErrors.pathText(path));
          }

          break;
        }

        // Otherwise, as a helper function, which has an id too.
        AstReader.#checkWant('helper', kind, typeName, value, path);
        break;
      }

      case 'helper':
      case 'method': {
        const payload = value.payload;
        const field   = (want === 'helper') ? 'id' : 'name';
        const shown   = (want === 'helper') ? 'an `id`' : 'a `name`';

        if (kind !== 'function') {
          throw FlanAstErrors.wrongKind(FlanAstErrors.pathText(path),
            `a \`Function\` with ${shown}`, typeName);
        } else if ((payload instanceof FabricRecord)
            && (payload.getElseNull(field) === null)) {
          throw FlanAstErrors.functionWithout(
            FlanAstErrors.pathText(path), shown);
        }
        break;
      }

      default: {
        // `any`: anything goes.
        break;
      }
    }
  }

  /**
   * Reads the fields of a node of a known type, and makes the node.
   *
   * @param {string} typeName The type.
   * @param {(name: string) => ?BaseFabricValue} get Gets a field.
   * @param {(name: string) => ?Array<string|number>} at Gets a field's path.
   * @param {?FlanSpan} span The span.
   * @returns {FlanNode} The node.
   */
  static #build(typeName, get, at, span) {
    const req = (/** @type {string} */ name) =>
      /** @type {BaseFabricValue} */ (get(name));
    const expr = (/** @type {string} */ name) =>
      /** @type {*} */ (AstReader.#node(req(name), at(name), 'expression'));
    const optExpr = (/** @type {string} */ name) =>
      (get(name) === null) ? null : expr(name);
    const flag = (/** @type {string} */ name) =>
      (get(name) === null) ? false : AstReader.#flag(req(name), at(name));
    const symbol = (/** @type {string} */ name) =>
      AstReader.#symbol(req(name), at(name));
    const doc = () =>
      (get('doc') === null) ? null : AstReader.#string(req('doc'), at('doc'));
    // A mark that something is unused, `field` (`unused`), which only a node
    // with an id to mark (`hasId`) may have.
    const unusedFlag = (/** @type {string} */ field, hasId = true) => {
      if (!flag(field)) {
        return false;
      } else if (!hasId) {
        throw FlanAstErrors.fieldForm(FlanAstErrors.pathText(at(field)),
          'no such field (only an `id` is marked unused)',
          AstReader.#got(req(field)));
      }

      return true;
    };

    switch (typeName) {
      case 'Block': {
        const breakerId  = (get('breakerId') === null)
          ? null
          : AstReader.#varId(req('breakerId'), at('breakerId'), 'a `VarId`',
            VarId.BREAKER_ROLES);
        const vars       = AstReader.#nodes(get('vars'), at('vars'), 'varDef',
          'a non-empty `array` of `VarDef`s (or no such field)', true);
        const funcs      = AstReader.#nodes(get('funcs'), at('funcs'),
          'definition',
          'a non-empty `array` of `Function`s and `Class`es, each with an '
          + '`id` (or no such field)', true);
        const ids        = new Set();
        const defs       = [
          ...vars.map((n, i) => [n.id, AstReader.#step(at('vars'), i)]),
          ...funcs.map((n, i) => [n.id, AstReader.#step(at('funcs'), i)])
        ];

        for (const [id, where] of defs) {
          if (ids.has(id)) {
            throw FlanAstErrors.declaredTwice(FlanAstErrors.pathText(where),
              id);
          }
          ids.add(id);
        }

        const statements = AstReader.#nodes(req('statements'),
          at('statements'), 'statement',
          'an `array` of expressions and `VarSet`s', false);
        const result     = optExpr('result');
        const resultOpt  = flag('resultOpt');

        if (resultOpt && (result === null)) {
          throw FlanAstErrors.fieldForm(FlanAstErrors.pathText(at('resultOpt')),
            'absent, in a block with no result', '`true`');
        }

        return Block.of(statements, result, span, breakerId, vars, funcs,
          resultOpt);
      }

      case 'Call': {
        return Call.ofMessage(expr('target'), expr('message'), span);
      }

      case 'Class': {
        const id        = (get('id') === null) ? null : symbol('id');
        const vars      = (get('instanceVars') === null)
          ? []
          : AstReader.#classVars(req('instanceVars'), at('instanceVars'));
        const ctor      = /** @type {*} */ (AstReader.#node(
          req('instanceConstructor'), at('instanceConstructor'),
          'unnamedFunction'));

        if (ctor.resultGuard !== null) {
          throw FlanAstErrors.fieldForm(
            FlanAstErrors.pathText(
              AstReader.#step(at('instanceConstructor'), 'resultGuard')),
            'no such field (a constructor has no result guard)',
            AstReader.#got(/** @type {*} */ (
              /** @type {*} */ (req('instanceConstructor'))
                .payload.getElseNull('resultGuard'))));
        }
        const methods   = AstReader.#nodes(get('instanceMethods'),
          at('instanceMethods'), 'method',
          'a non-empty `array` of `Function`s, each with a `name` (or no such '
          + 'field)', true);
        // A member class (not a static one) is a slot among `instanceVars`,
        // which the constructor assigns.
        const funcs     = AstReader.#nodes(get('instanceFuncs'),
          at('instanceFuncs'), 'helper',
          'a non-empty `array` of `Function`s, each with an `id` (or no such '
          + 'field)', true);
        const ids       = new Set();

        for (const [i, v] of vars.entries()) {
          if (ids.has(v.id)) {
            throw FlanAstErrors.declaredTwice(
              FlanAstErrors.pathText(AstReader.#step(at('instanceVars'), i)),
              v.id);
          }
          ids.add(v.id);
        }

        for (const [i, f] of funcs.entries()) {
          if (ids.has(f.id)) {
            throw FlanAstErrors.declaredTwice(
              FlanAstErrors.pathText(AstReader.#step(at('instanceFuncs'), i)),
              f.id);
          }
          ids.add(f.id);
        }

        const staticVars    = (get('staticVars') === null)
          ? []
          : AstReader.#classVars(req('staticVars'), at('staticVars'), true);
        const staticCtor    = /** @type {*} */ (AstReader.#node(
          req('staticConstructor'), at('staticConstructor'),
          'unnamedFunction'));

        if (staticCtor.args.length !== 0) {
          throw FlanAstErrors.fieldForm(
            FlanAstErrors.pathText(
              AstReader.#step(at('staticConstructor'), 'args')),
            'an empty `array` (a static constructor has no arguments)',
            AstReader.#got(/** @type {*} */ (
              /** @type {*} */ (req('staticConstructor'))
                .payload.getElseNull('args'))));
        } else if (staticCtor.resultGuard !== null) {
          throw FlanAstErrors.fieldForm(
            FlanAstErrors.pathText(
              AstReader.#step(at('staticConstructor'), 'resultGuard')),
            'no such field (a static constructor has no result guard)',
            AstReader.#got(/** @type {*} */ (
              /** @type {*} */ (req('staticConstructor'))
                .payload.getElseNull('resultGuard'))));
        }
        const staticMethods = AstReader.#nodes(get('staticMethods'),
          at('staticMethods'), 'method',
          'a non-empty `array` of `Function`s, each with a `name` (or no such '
          + 'field)', true);
        // A static member class is a slot among `staticVars`, which the
        // static constructor assigns.
        const staticFuncs   = AstReader.#nodes(get('staticFuncs'),
          at('staticFuncs'), 'helper',
          'a non-empty `array` of `Function`s, each with an `id` (or no such '
          + 'field)', true);
        const finals        = AstReader.#finalNames(get('finalMethodNames'),
          at('finalMethodNames'), methods);
        const staticFinals  = AstReader.#finalNames(
          get('staticFinalMethodNames'), at('staticFinalMethodNames'),
          staticMethods);

        // One namespace of bare names: the instance variables, the helper
        // functions, the static variables, and the static helper functions.
        for (const [field, list] of
          /** @type {Array<[string, ReadonlyArray<*>]>} */ (
            [['staticVars', staticVars], ['staticFuncs', staticFuncs]])) {
          for (const [i, d] of list.entries()) {
            if (ids.has(d.id)) {
              throw FlanAstErrors.declaredTwice(
                FlanAstErrors.pathText(AstReader.#step(at(field), i)),
                d.id);
            }
            ids.add(d.id);
          }
        }

        return Class.of(id, vars, ctor, /** @type {*} */ (methods),
          /** @type {*} */ (funcs), span, flag('final'), doc(),
          {
            staticVars,
            staticConstructor: staticCtor,
            staticMethods: /** @type {*} */ (staticMethods),
            staticFuncs:   /** @type {*} */ (staticFuncs),
            finalMethodNames:       finals,
            staticFinalMethodNames: staticFinals
          },
          expr('superclass'), unusedFlag('unused', id !== null));
      }

      case 'Function': {
        const id          = (get('id') === null) ? null : symbol('id');
        const name        = (get('name') === null) ? null : symbol('name');

        if ((id !== null) && (name !== null)) {
          throw FlanAstErrors.fieldForm(FlanAstErrors.pathText(at('name')),
            'no `name` (one with an `id` has none)',
            AstReader.#got(req('name')));
        }

        const args        = AstReader.#args(req('args'), at('args'));
        const resultGuard = (get('resultGuard') === null)
          ? null
          : /** @type {VarRef|OptionalGuard|VoidGuard} */ (AstReader.#node(
            req('resultGuard'), at('resultGuard'), 'resultGuard'));
        const body        = expr('expr');

        if ((resultGuard !== null) && (resultGuard.kind === 'voidGuard')) {
          AstReader.#checkVoidFunction(body, at('expr'));
        }

        const docText   = doc();
        const resultOpt = flag('resultOpt');

        if ((resultGuard !== null) && (resultGuard.kind === 'voidGuard')
            && !resultOpt) {
          throw FlanAstErrors.missingField(
            FlanAstErrors.pathText(AstReader.#parentOf(at('resultOpt'))),
            'Function', 'resultOpt');
        }

        const resultDoc = (get('resultDoc') === null)
          ? null
          : AstReader.#string(req('resultDoc'), at('resultDoc'));

        const unused = unusedFlag('unused', id !== null);

        return (name !== null)
          ? Function.methodOf(name, args, body, span, docText, resultOpt,
            resultGuard, resultDoc)
          : Function.of(id, args, body, span, docText, resultOpt, unused,
            resultGuard, resultDoc);
      }

      case 'Arg': {
        const kindValue = req('kind');
        const kind      = (kindValue instanceof FabricSymbol)
          ? kindValue.string
          : null;

        if ((kind === null) || !AstReader.#KIND_RANKS.has(kind)) {
          throw FlanAstErrors.fieldForm(FlanAstErrors.pathText(at('kind')),
            'one of `@required`, `@opt`, `@rest`, `@keyword`, `@optKeyword`, '
            + 'and `@keywordRest`', AstReader.#got(kindValue));
        }

        const isKeyword = (kind === 'keyword') || (kind === 'optKeyword');

        if (isKeyword && (get('key') === null)) {
          throw FlanAstErrors.missingField(
            FlanAstErrors.pathText(AstReader.#parentOf(at('key'))), 'Arg',
            'key');
        } else if (!isKeyword && (get('key') !== null)) {
          throw FlanAstErrors.fieldForm(FlanAstErrors.pathText(at('key')),
            'no `key` (only a keyword argument has one)',
            AstReader.#got(req('key')));
        }

        // An `Arg` with no id is a placeholder, which takes an argument
        // and binds nothing: none documented or marked unused (it may still
        // carry a `guard`).
        const name  = ((get('id') === null)
            || (get('id') instanceof FabricPickle))
          ? null
          : symbol('id');
        const id    = (get('id') instanceof FabricPickle)
          ? AstReader.#varId(req('id'), at('id'), 'a `symbol` or a `VarId`',
            [VarId.EMIT.role])
          : name;
        const guard = (get('guard') === null)
          ? null
          : /** @type {VarRef} */ (AstReader.#node(req('guard'), at('guard'),
            'varRef'));

        if ((id === null) && (get('doc') !== null)) {
          throw FlanAstErrors.fieldForm(FlanAstErrors.pathText(at('doc')),
            'no such field (only an `Arg` with an `id` has a doc comment)',
            AstReader.#got(req('doc')));
        }

        return Arg.of(id, /** @type {ArgKind} */ (kind), {
          key:    isKeyword ? symbol('key') : null,
          guard,
          doc:    doc(),
          unused: unusedFlag('unused', id !== null),
          span
        });
      }

      case 'ClassVar': {
        const id          = symbol('id');
        const guard       = (get('guard') === null)
          ? null
          : /** @type {VarRef} */ (AstReader.#node(req('guard'), at('guard'),
            'varRef'));
        const opt         = flag('opt');
        const mutable     = flag('mutable');
        const memberClass = flag('memberClass');

        if (memberClass && (opt || mutable)) {
          throw FlanAstErrors.fieldForm(
            FlanAstErrors.pathText(at('memberClass')),
            'no such field with `opt` or `mutable` (a member class\'s slot '
              + 'is neither)',
            AstReader.#got(req('memberClass')));
        } else if ((guard !== null) && memberClass) {
          throw FlanAstErrors.fieldForm(
            FlanAstErrors.pathText(at('guard')),
            'no such field (a member class\'s slot has no guard)',
            AstReader.#got(req('guard')));
        }

        return ClassVar.of(id, {
          guard, opt, mutable, memberClass,
          unused: flag('unused'), doc: doc(), span
        });
      }

      case 'GuardCheck': {
        const checked = expr('expr');
        const guard   = /** @type {VarRef|OptionalGuard} */ (AstReader.#node(
          req('guard'), at('guard'), 'checkGuard'));

        return GuardCheck.of(checked, guard, span);
      }

      case 'If': {
        const test       = expr('test');
        const thenBranch = expr('then');
        const elseBranch = optExpr('else');

        return If.of(test, thenBranch, elseBranch, span);
      }

      case 'Import': {
        const sourceValue = req('source');

        if ((sourceValue instanceof FabricString)
            && !Import.isSource(sourceValue.text)) {
          throw FlanAstErrors.fieldForm(
            FlanAstErrors.pathText(at('source')),
            'an import source, `<scheme>:<path>`',
            `\`${MessageText.contentOf(sourceValue.text)}\``);
        } else if (!(sourceValue instanceof FabricString)) {
          throw FlanAstErrors.fieldForm(
            FlanAstErrors.pathText(at('source')),
            'a `string` source, `<scheme>:<path>`',
            AstReader.#got(sourceValue));
        }

        const namespace = (get('namespace') === null)
          ? null
          : symbol('namespace');

        if ((namespace === null) && (get('bindings') === null)) {
          throw FlanAstErrors.missingField(
            FlanAstErrors.pathText(AstReader.#parentOf(at('bindings'))),
            'Import', 'bindings');
        }

        const bindings = (get('bindings') === null)
          ? []
          : AstReader.#bindings(req('bindings'), at('bindings'));

        return new Import(sourceValue.text, bindings, span, namespace);
      }

      case 'IsVoid': {
        return IsVoid.of(expr('expr'), span);
      }

      case 'StaticRef': {
        return StaticRef.of(expr('target'), symbol('name'), span);
      }

      case 'Super': {
        return Super.of(span);
      }

      case 'OptionalGuard': {
        return OptionalGuard.of(/** @type {VarRef} */ (AstReader.#node(
          req('guard'), at('guard'), 'varRef')), span);
      }

      case 'VoidGuard': {
        return VoidGuard.of(span);
      }

      case 'SuperConstruct': {
        return SuperConstruct.of(expr('args'), span, optExpr('keywords'));
      }

      case 'Throw': {
        const problem  = expr('problem');
        const keywords = optExpr('keywords');

        return Throw.of(problem, keywords, span);
      }

      case 'Try': {
        const body       = expr('body');
        const catchArg   = (get('catchArg') === null)
          ? null
          : /** @type {Arg} */ (AstReader.#node(req('catchArg'),
            at('catchArg'), 'arg'));
        const handler    = optExpr('handler');
        const finallyExpr = optExpr('finally');

        if ((catchArg !== null) && (catchArg.guard !== null)) {
          throw FlanAstErrors.fieldForm(
            FlanAstErrors.pathText(AstReader.#step(at('catchArg'), 'guard')),
            'no such field (a `catchArg` has no guard)',
            AstReader.#got(/** @type {*} */ (
              /** @type {*} */ (req('catchArg')).payload
                .getElseNull('guard'))));
        }

        if ((catchArg !== null)
            && ((catchArg.argKind !== 'required')
              || (catchArg.id === null) || (catchArg.doc !== null))) {
          throw FlanAstErrors.fieldForm(FlanAstErrors.pathText(at('catchArg')),
            'an `Arg` of kind `@required` with an `id` and no `doc`',
            `one of kind \`@${catchArg.argKind}\``
              + ((catchArg.id === null) ? ' with no `id`' : '')
              + ((catchArg.doc === null) ? '' : ' with a `doc`'));
        }

        if ((handler === null)
            && ((finallyExpr === null) || (catchArg !== null))) {
          // A `try` needs a handler or a `finally`, and a catch name needs a
          // handler to be bound in.
          throw FlanAstErrors.missingField(
            FlanAstErrors.pathText(AstReader.#parentOf(at('handler'))), 'Try',
            'handler');
        }

        return Try.of(body, catchArg, handler, finallyExpr, span);
      }

      case 'Program': {
        const project = (get('project') === null)
          ? null
          : AstReader.#project(req('project'), at('project'));
        const imports = AstReader.#nodes(get('imports'), at('imports'),
          'import', 'a non-empty `array` of `Import`s (or no such field)',
          true);
        const names   = new Set();

        for (const [i, node] of imports.entries()) {
          for (const name of Program.declaredNamesOf([node])) {
            if (names.has(name)) {
              throw FlanAstErrors.declaredTwice(
                FlanAstErrors.pathText(AstReader.#step(at('imports'), i)),
                name);
            }
            names.add(name);
          }
        }

        const moduleExports = AstReader.#nodes(get('moduleExports'),
          at('moduleExports'), 'moduleExport',
          'a non-empty `array` of `ModuleExport`s (or no such field)', true);
        const moduleNames   = new Set();

        for (const [i, { name }] of moduleExports.entries()) {
          if (moduleNames.has(name)) {
            throw FlanAstErrors.moduleExportTwice(
              FlanAstErrors.pathText(AstReader.#step(at('moduleExports'), i)),
              name);
          }
          moduleNames.add(name);
        }

        const body       = expr('body');
        const uses       = FreeVariables.usesOf(body);
        const free       = uses.names;
        const namespaces = new Set(imports.flatMap(
          (i) => (i.namespace === null) ? [] : [i.namespace]));

        // A namespace's name is not a value: nothing binds it, and a reference
        // to it in the body is an error, as it is in a program's text.
        if (namespaces.size !== 0) {
          const used = free.find((n) => namespaces.has(n));

          if (used !== undefined) {
            throw FlanAstErrors.namespaceAsValue(
              FlanAstErrors.pathText(at('body')), used);
          }
        }

        // `class` (as in `class.<name>`) is written only in a class's code
        // (inside which it is bound), as in a program's text.
        if (uses.usesClass) {
          throw FlanAstErrors.sideRefOutsideClass(
            FlanAstErrors.pathText(at('body')));
        }

        // So is `super` (as in `super(<args>)` and `super.<name>`).
        if (uses.usesSuper) {
          throw FlanAstErrors.superOutsideClass(
            FlanAstErrors.pathText(at('body')));
        }

        // A name the program declares at its top (its body's own, or the
        // arguments of a top-level program's function) may not be an
        // import's, its own or the universal prelude's, as in a program's
        // text: that is "declared twice", not a binding which hides the
        // import.
        for (const name of AstReader.#topNamesOf(body)) {
          if (names.has(name) || UniversalPrelude.has(name)) {
            throw FlanAstErrors.declaredTwice(
              FlanAstErrors.pathText(at('body')), name);
          }
        }

        // The universal prelude: of its names, those the body uses free and
        // the program's own imports do not declare, the reader supplies, as
        // a parse of the program's text would have. (A parse writes the
        // ones it uses into the AST, as imports like these.)
        const universal = UniversalPrelude.importsOfUsed(free, names);
        const exports   = AstReader.#exports(get('exports'), at('exports'),
          body);

        if ((project !== null) && (exports.length !== 0)) {
          throw FlanAstErrors.project(FlanAstErrors.pathText(at('project')),
            Project.notAllowedMessageOf('module'));
        }

        return Program.of([...universal, ...imports], body, span, doc(),
          exports, project, moduleExports);
      }

      case 'Literal': {
        const value = req('value');

        AstReader.#checkLiteralValue(value, at('value'));

        return Literal.of(value, span);
      }

      case 'ModuleExport': {
        const name = symbol('name');

        if (!IdentifierUtil.isIdentifier(name)) {
          throw FlanAstErrors.fieldForm(FlanAstErrors.pathText(at('name')),
            'a module\'s name, an identifier',
            `\`@${IdentifierUtil.nameTextOf(name)}\``);
        }

        return ModuleExport.of(name, span);
      }

      case 'Message': {
        const name     = symbol('name');
        const args     = AstReader.#nodes(req('args'), at('args'),
          'expression', 'an `array` of expressions', false);
        const keywords = (get('keywords') === null)
          ? null
          : /** @type {*} */ (AstReader.#keywords(req('keywords'),
            at('keywords')));

        return Message.of(name, args, span, keywords);
      }

      case 'Loop': {
        return Loop.of(expr('expr'), span);
      }

      case 'VarDef': {
        const id      = symbol('id');
        const guard   = (get('guard') === null)
          ? null
          : /** @type {VarRef} */ (AstReader.#node(req('guard'), at('guard'),
            'varRef'));
        const body    = expr('expr');
        const mutable = flag('mutable');
        const opt     = flag('opt');

        return VarDef.of(id, body, span, opt, mutable, doc(),
          unusedFlag('unused'), guard);
      }

      case 'VarRef': {
        const id = req('id');

        return VarRef.of((id instanceof FabricSymbol)
          ? id.string
          : AstReader.#varId(id, at('id'), 'a `symbol` or a `VarId`'), span);
      }

      case 'VarSet': {
        const id   = symbol('id');
        const body = expr('expr');
        const opt  = flag('opt');

        return VarSet.of(id, body, span, opt);
      }

      case 'VoidWrangler': {
        const operands = AstReader.#nodes(req('operands'), at('operands'),
          'expression', 'an `array` of expressions', false);

        if (operands.length < 2) {
          throw FlanAstErrors.tooFewOperands(
            FlanAstErrors.pathText(at('operands')), operands.length);
        }

        return VoidWrangler.of(operands, span);
      }

      default: {
        // Not reached: every type in `#TYPES` has a case.
        throw FlanAstErrors.unknownType(
          FlanAstErrors.pathText(AstReader.#parentOf(at(''))), typeName);
      }
    }
  }

  /**
   * Reads a `Program`'s `exports`, if it has the field: a non-empty `array`
   * of `symbol`s, each the name of a `const`, function, or class the body
   * defines at its top level, none twice (see `Program.exportProblemOf()`);
   * and the body, if there are any, has no result at its top level (see
   * `Program.hasTopResult()`).
   *
   * @param {?BaseFabricValue} value The field's value, or `null` if it has
   *   none.
   * @param {?Array<string|number>} path Where.
   * @param {FlanNode} body The program's body.
   * @returns {Array<string>} The names, none if there is no field.
   */
  static #exports(value, path, body) {
    if (value === null) {
      return [];
    }

    const elements = AstReader.#elements(value, path,
      'a non-empty `array` of `symbol`s (or no such field)');

    if (elements.length === 0) {
      throw FlanAstErrors.fieldForm(FlanAstErrors.pathText(path),
        'a non-empty `array` of `symbol`s (or no such field)',
        AstReader.#got(value));
    }

    const names   = elements.map((e, i) =>
      AstReader.#symbol(e, AstReader.#step(path, i)));
    const problem = Program.exportProblemOf(/** @type {*} */ (body), names);

    if (problem !== null) {
      throw FlanAstErrors.exportNotDefined(
        FlanAstErrors.pathText(AstReader.#step(path, problem.index)),
        problem.name, problem.problem);
    } else if (Program.hasTopResult(/** @type {*} */ (body))) {
      throw FlanAstErrors.moduleResult(
        FlanAstErrors.pathText(AstReader.#parentOf(path)));
    }

    return names;
  }

  /**
   * Reads a `Message`'s `keywords`: pairs of a keyword `symbol` and an
   * expression, no keyword twice.
   *
   * @param {BaseFabricValue} value The field's value.
   * @param {?Array<string|number>} path Where.
   * @returns {Array<string|FlanNode>} The pairs, keywords as strings.
   */
  static #keywords(value, path) {
    const elements = AstReader.#elements(value, path,
      'an `array` of keyword pairs');

    if ((elements.length === 0) || ((elements.length % 2) !== 0)) {
      throw FlanAstErrors.keywordsUnpaired(FlanAstErrors.pathText(path),
        elements.length);
    }

    /** @type {Array<string|FlanNode>} */
    const result = [];
    const keys   = new Set();

    for (let i = 0; i < elements.length; i += 2) {
      const key = AstReader.#symbol(elements[i], AstReader.#step(path, i));

      if (keys.has(key)) {
        throw FlanAstErrors.keywordTwice(
          FlanAstErrors.pathText(AstReader.#step(path, i)), key);
      }

      keys.add(key);
      result.push(key,
        AstReader.#node(elements[i + 1], AstReader.#step(path, i + 1),
          'expression'));
    }

    return result;
  }

  /**
   * Reads an array field of nodes.
   *
   * @param {?BaseFabricValue} value The field's value, or `null` if the field
   *   is absent (only for an optional one).
   * @param {?Array<string|number>} path Where.
   * @param {Want} want What each node may be.
   * @param {string} expected What the field must be, as words.
   * @param {boolean} nonEmpty Whether the field, if present, may not be
   *   empty (an optional field which is left out when there are none).
   * @returns {Array<*>} The nodes.
   */
  static #nodes(value, path, want, expected, nonEmpty) {
    if (value === null) {
      return [];
    }

    const elements = AstReader.#elements(value, path, expected);

    if (nonEmpty && (elements.length === 0)) {
      throw FlanAstErrors.fieldForm(FlanAstErrors.pathText(path), expected,
        'an empty `array`');
    }

    return elements.map((e, i) => AstReader.#node(e, AstReader.#step(path, i),
      want));
  }

  /**
   * Reads a `Program`'s `project`, the record of its declaration.
   *
   * @param {BaseFabricValue} value The field's value.
   * @param {?Array<string|number>} path Where.
   * @returns {Project} The project.
   */
  static #project(value, path) {
    if (!(value instanceof FabricRecord)) {
      throw FlanAstErrors.fieldForm(
        FlanAstErrors.pathText(path), 'a `record`', AstReader.#got(value));
    }

    const problem = Project.problemOf(value);

    if (problem !== null) {
      throw FlanAstErrors.project(FlanAstErrors.pathText(path), problem);
    }

    return Project.fromRecord(value);
  }

  /**
   * Gets a required field of an argument record.
   *
   * @param {FabricRecord} record The record.
   * @param {string} field The field.
   * @param {?Array<string|number>} path Where the record is.
   * @param {string} what What the record is, for the message.
   * @returns {BaseFabricValue} The field's value.
   */
  static #required(record, field, path, what) {
    const value = record.getElseNull(field);

    if (value === null) {
      throw FlanAstErrors.missingField(FlanAstErrors.pathText(path), what,
        field);
    }

    return value;
  }

  /**
   * Reads a node's `span`.
   *
   * @param {?BaseFabricValue} value The field's value, or `null` if absent.
   * @param {?Array<string|number>} path Where.
   * @returns {?FlanSpan} The span, or `null` for none.
   */
  static #span(value, path) {
    if (value === null) {
      return null;
    } else if (!(value instanceof FabricRecord)) {
      throw FlanAstErrors.fieldForm(FlanAstErrors.pathText(path),
        'a span record `{ path?, start?, length? }`', AstReader.#got(value));
    }

    /** @type {{ path?: string, start?: number, length?: number }} */
    const span = {};

    for (const [field, v] of value.entries()) {
      const here = AstReader.#step(path, field);

      if (field === 'path') {
        if (!(v instanceof FabricString)) {
          throw FlanAstErrors.fieldForm(FlanAstErrors.pathText(here),
            'a `string`', AstReader.#got(v));
        }
        span.path = v.text;
      } else if ((field === 'start') || (field === 'length')) {
        const n = (v instanceof FabricInt) ? v.value : null;

        if ((n === null) || (n < 0n)) {
          throw FlanAstErrors.fieldForm(FlanAstErrors.pathText(here),
            'a non-negative `int`', AstReader.#got(v));
        } else if (n > BigInt(Number.MAX_SAFE_INTEGER)) {
          throw FlanAstErrors.spanFieldTooLarge(FlanAstErrors.pathText(here),
            field, Number.MAX_SAFE_INTEGER);
        }
        span[field] = Number(n);
      } else {
        throw FlanAstErrors.unexpectedField(FlanAstErrors.pathText(path),
          'span', field);
      }
    }

    return span;
  }

  /**
   * Reads a `string` field.
   *
   * @param {BaseFabricValue} value The field's value.
   * @param {?Array<string|number>} path Where.
   * @returns {string} The string.
   */
  static #string(value, path) {
    if (!(value instanceof FabricString)) {
      throw FlanAstErrors.fieldForm(FlanAstErrors.pathText(path),
        'a `string`', AstReader.#got(value));
    }

    return value.text;
  }

  /**
   * Reads a `symbol` field.
   *
   * @param {BaseFabricValue} value The field's value.
   * @param {?Array<string|number>} path Where.
   * @returns {string} The symbol's string.
   */
  static #symbol(value, path) {
    if (!(value instanceof FabricSymbol)) {
      throw FlanAstErrors.fieldForm(FlanAstErrors.pathText(path),
        'a `symbol`', AstReader.#got(value));
    }

    return value.string;
  }

  /**
   * Makes a type's entry in {@link #TYPES}.
   *
   * @param {string} kind The kind.
   * @param {string} fields The fields, in order, separated by spaces, each
   *   optional one ending with `?`.
   * @returns {{ kind: string, fields: ReadonlyArray<string>,
   *   required: ReadonlyArray<string> }} The entry.
   */
  static #type(kind, fields) {
    const all = (fields === '') ? [] : fields.split(' ');

    return Object.freeze({
      kind,
      fields:   Object.freeze(all.map((f) => f.replace(/[?]$/, ''))),
      required: Object.freeze(all.filter((f) => !f.endsWith('?')))
    });
  }

  /**
   * Checks a `Function` whose `resultGuard` is `VoidGuard`: its body must be a
   * block with no result expression (directly, or inside the block which a
   * `return` ends), and no `return` in it may have a value.
   *
   * @param {FlanNode} body The function's `expr`.
   * @param {?ReadonlyArray<string|number>} path Where `body` is.
   */
  static #checkVoidFunction(body, path) {
    if (body.kind !== 'block') {
      throw FlanAstErrors.voidFunctionResult(FlanAstErrors.pathText(path));
    }

    if (body.breakerId === null) {
      if (body.result !== null) {
        throw FlanAstErrors.voidFunctionResult(
          FlanAstErrors.pathText(AstReader.#step(path, 'result')));
      }
      return;
    } else if (body.breakerId !== VarId.RETURN) {
      throw FlanAstErrors.voidFunctionResult(FlanAstErrors.pathText(path));
    }

    if (body.result !== null) {
      const resultPath = AstReader.#step(path, 'result');

      if ((body.result.kind !== 'block')
          || (body.result.breakerId !== null)) {
        throw FlanAstErrors.voidFunctionResult(
          FlanAstErrors.pathText(resultPath));
      } else if (body.result.result !== null) {
        throw FlanAstErrors.voidFunctionResult(
          FlanAstErrors.pathText(AstReader.#step(resultPath, 'result')));
      }
    }

    const isBareReturn = (/** @type {*} */ n) =>
      (n.name === Block.BREAK_METHOD) && (n.args?.length === 0)
        && (n.keywords === null);
    const bad          = AstWalk.firstOf(body, path, null, null, (n, where) => {
      if ((n.kind === 'block') && (n.breakerId === VarId.RETURN)
          && (n !== body)) {
        // That of a function inside, which has its own `return`s.
        return AstWalk.SKIP;
      }

      return ((n.kind === 'call') && (n.target.kind === 'varRef')
          && (n.target.id === VarId.RETURN) && !isBareReturn(n))
        ? { path: where }
        : null;
    });

    if (bad !== null) {
      throw FlanAstErrors.voidFunctionReturnValue(
        FlanAstErrors.pathText(bad.path));
    }
  }

  /**
   * Reads a `VarId`.
   *
   * @param {BaseFabricValue} value The value.
   * @param {?Array<string|number>} path Where.
   * @param {string} expected What may stand there, as words.
   * @param {ReadonlyArray<string>} [roles] The roles it may have; any, by
   *   default.
   * @returns {VarId} The id.
   */
  static #varId(value, path, expected, roles = VarId.ROLES) {
    if (!((value instanceof FabricPickle)
        && (value.tag.string === VarId.TAG.string))) {
      throw FlanAstErrors.fieldForm(FlanAstErrors.pathText(path), expected,
        AstReader.#got(value));
    }

    const { payload } = value;

    if (!(payload instanceof FabricRecord)) {
      throw FlanAstErrors.payloadForm(FlanAstErrors.pathText(path), 'VarId',
        'a `record`', AstReader.#got(payload));
    }

    for (const field of payload.keys()) {
      if (!['role', 'name'].includes(field)) {
        throw FlanAstErrors.unexpectedField(FlanAstErrors.pathText(path),
          'VarId', field);
      }
    }

    const roleAt    = AstReader.#step(path, 'role');
    const nameAt    = AstReader.#step(path, 'name');
    const roleValue = payload.getElseNull('role');
    const nameValue = payload.getElseNull('name');

    if (roleValue === null) {
      throw FlanAstErrors.missingField(FlanAstErrors.pathText(path), 'VarId',
        'role');
    }

    const role      = (roleValue instanceof FabricSymbol)
      ? roleValue.string
      : '';
    const isBreaker = (role === VarId.BREAKER_ROLE);
    const unnamed   = VarId.ofRoleElseNull(role);

    if (!roles.includes(role)) {
      throw FlanAstErrors.fieldForm(FlanAstErrors.pathText(roleAt),
        `one of ${roles.map((r) => `\`@${r}\``).join(', ')}`,
        AstReader.#got(roleValue));
    } else if (isBreaker && (nameValue === null)) {
      throw FlanAstErrors.missingField(FlanAstErrors.pathText(path), 'VarId',
        'name');
    } else if (!isBreaker && (nameValue !== null)) {
      throw FlanAstErrors.fieldForm(FlanAstErrors.pathText(nameAt),
        'no `name` (only a `@breaker` has one)', AstReader.#got(nameValue));
    }

    return unnamed
      ?? VarId.ofBreaker(AstReader.#symbol(
        /** @type {BaseFabricValue} */ (nameValue), nameAt));
  }

  /**
   * Gets the path of what a path is in (the path less its last step), when
   * saying where; while only reading (`path` is `null`), gives `null`.
   *
   * @param {?ReadonlyArray<string|number>} path The path.
   * @returns {?ReadonlyArray<string|number>} The path of what it is in, or
   *   `null`.
   */
  static #parentOf(path) {
    return (path === null) ? null : path.slice(0, -1);
  }

  /**
   * Extends a path by one step, when saying where; while only reading
   * (`path` is `null`), gives `null` and makes nothing.
   *
   * @param {?ReadonlyArray<string|number>} path The path.
   * @param {string|number} step The step.
   * @returns {?Array<string|number>} The extended path, or `null`.
   */
  static #step(path, step) {
    return (path === null) ? null : [...path, step];
  }

  static {
    Object.freeze(this);
  }
}
