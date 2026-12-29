import { FabricArray, FabricPickle, FabricRecord } from '@this/data-model';
import { FlanArgError, FlanInternalError } from '@this/error';

import { AstPayload } from '#p/AstPayload';
import { AstReader } from '#p/AstReader';
import { FlanAstErrors } from '#p/FlanAstErrors';
import { Arg } from '#x/Arg';
import { Block } from '#x/Block';
import { Call } from '#x/Call';
import { Class } from '#x/Class';
import { ClassVar } from '#x/ClassVar';
import { Function } from '#x/Function';
import { GuardCheck } from '#x/GuardCheck';
import { If } from '#x/If';
import { Import } from '#x/Import';
import { IsVoid } from '#x/IsVoid';
import { Literal } from '#x/Literal';
import { Loop } from '#x/Loop';
import { Message } from '#x/Message';
import { ModuleExport } from '#x/ModuleExport';
import { OptionalGuard } from '#x/OptionalGuard';
import { Program } from '#x/Program';
import { Project } from '#x/Project';
import { StaticRef } from '#x/StaticRef';
import { Super } from '#x/Super';
import { SuperConstruct } from '#x/SuperConstruct';
import { Throw } from '#x/Throw';
import { Try } from '#x/Try';
import { VarDef } from '#x/VarDef';
import { VarRef } from '#x/VarRef';
import { VarSet } from '#x/VarSet';
import { VoidGuard } from '#x/VoidGuard';
import { VoidWrangler } from '#x/VoidWrangler';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */
/** @typedef {import('#x/FreeVariables').FlanNode} FlanNode */
/** @typedef {import('#x/Function').Function} FlanFunction */

/**
 * Operations on Flan AST nodes as the values they are, per the manual's page
 * on Flan AST types: each node is a pickle whose tag is in the
 * {@link FlanAst.NAMESPACE} namespace.
 */
export class FlanAst {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * @type {ReadonlyArray<string>} The kinds of node which are expressions:
   * every kind but `varDef` and `varSet`.
   */
  static EXPRESSION_KINDS = AstPayload.EXPRESSION_KINDS;

  /** @type {string} The tag namespace of the Flan AST types. */
  static NAMESPACE = AstPayload.NAMESPACE;

  /**
   * Checks that a program other than a project file does not declare a project,
   * and does not export modules either, unless it is a module itself.
   *
   * @param {import('#x/Program').Program} program The program.
   * @param {import('#x/Project').NotInProject} where The kind of program.
   * @throws {import('@this/error').FlanAstError} Thrown if it does either.
   */
  static checkNoProject(program, where) {
    if (program.project !== null) {
      throw FlanAstErrors.project(FlanAstErrors.pathText(['project']),
        Project.notAllowedMessageOf(where));
    } else if ((program.moduleExports.length !== 0) && (where !== 'module')) {
      throw FlanAstErrors.project(FlanAstErrors.pathText(['moduleExports']),
        Project.moduleExportNotAllowedMessageOf(where));
    }
  }

  /**
   * Reads a value as an expression AST: as {@link FlanAst.fromValue} does,
   * with the further rule that the root must be an expression (not a
   * `VarDef`, a `VarSet`, an `Import`, nor a `Program`).
   *
   * @param {import('@this/data-model').BaseFabricValue} value The value.
   * @returns {FlanNode} The tree, as typed nodes; an expression node.
   * @throws {import('@this/error').FlanAstError} Thrown if the value is
   *   not a Flan AST, or its root is not an expression.
   */
  static expressionFromValue(value) {
    return AstReader.readExpression(value);
  }

  /**
   * Reads a value as a program's AST: as {@link FlanAst.fromValue} does,
   * with the further rule that the root must be a `Program`, as a program to
   * run must be.
   *
   * @param {import('@this/data-model').BaseFabricValue} value The value.
   * @returns {import('#x/Program').Program} The tree, as typed nodes.
   * @throws {import('@this/error').FlanAstError} Thrown if the value is
   *   not a Flan AST, or its root is not a `Program`.
   */
  static programFromValue(value) {
    return /** @type {import('#x/Program').Program} */ (
      AstReader.readProgram(value));
  }

  /**
   * Reads a value as a module's AST: as {@link FlanAst.programFromValue} does,
   * with the further rules that it declares no project, and that its body is a
   * block with no result at its top level, whether or not it has `exports`.
   *
   * @param {import('@this/data-model').BaseFabricValue} value The value.
   * @param {?string} [path] The path which every location in the module is to
   *   have, whatever the spans of the AST have, or `null` (the default) for
   *   that of the AST's own span, if that has one.
   * @returns {import('#x/Program').Program} The tree, as typed nodes.
   * @throws {import('@this/error').FlanAstError} Thrown if the value is
   *   not the AST of a module.
   */
  static moduleFromValue(value, path = null) {
    const program = FlanAst.programFromValue(value);

    FlanAst.checkNoProject(program, 'module');

    if (!(program.body instanceof Block)) {
      const { string: tag } = program.body.tag;

      // The type's name is what the tag has between the namespace and the
      // version.
      throw FlanAstErrors.moduleBody(FlanAstErrors.pathText(['body']),
        tag.slice(tag.lastIndexOf('.') + 1, tag.indexOf('@')));
    } else if (Program.hasTopResult(program.body)) {
      throw FlanAstErrors.moduleWithResult(FlanAstErrors.pathText([]));
    }

    return FlanAst.withOnePath(program, path);
  }

  /**
   * Reads a value as a Flan AST, per the manual's page on Flan AST types:
   * checks the value tree (pickles tagged in {@link FlanAst.NAMESPACE},
   * whose payloads are records of the types' fields) and rebuilds it as
   * typed nodes, equal to it as values. The first problem found, depth
   * first in each node's field order, is reported as a `FlanAstError` whose
   * message states where in the tree it is (``At `<path>`: ``, the path being
   * fields and array indexes from the root, e.g. `statements[1].args[0]`, or
   * `At the root: `).
   *
   * @param {import('@this/data-model').BaseFabricValue} value The value.
   * @returns {FlanNode} The tree, as typed nodes.
   * @throws {import('@this/error').FlanAstError} Thrown if the value is
   *   not a Flan AST.
   */
  static fromValue(value) {
    return AstReader.read(value);
  }

  /**
   * Tells whether something is an expression node: one which evaluates to a
   * value (or, for some, to `void`), of a kind
   * {@link FlanAst.EXPRESSION_KINDS} names.
   *
   * @param {*} node The thing.
   * @returns {boolean} Whether it is.
   */
  static isExpression(node) {
    return AstPayload.isExpression(node);
  }

  /**
   * Gets the span which locates a node of a tree: its own, or that of the
   * nearest node around it which has one, with any path which it inherits
   * filled in.
   *
   * @param {FlanNode} root The tree's root.
   * @param {FlanNode} node The node. One which is not in the tree, as one which
   *   `FreeVariables` makes for a name is not, is taken to be right inside the
   *   root.
   * @returns {?FlanSpan} The span, or `null` for none.
   */
  static nearestSpanOf(root, node) {
    return FlanAst.nearestSpanGetterOf(root)(node);
  }

  /**
   * Makes a function which gets the span which locates a node of a tree, as
   * {@link #nearestSpanOf} does. This is for the spans of many nodes: the
   * function walks the tree just once, when it is first called.
   *
   * @param {FlanNode} root The tree's root.
   * @returns {(node: FlanNode) => ?FlanSpan} The function.
   */
  static nearestSpanGetterOf(root) {
    /** @type {?ReadonlyMap<object, ?FlanSpan>} */
    let spans = null;

    return (node) => {
      spans ??= FlanAst.nearestSpansOf(root);

      return spans.has(node)
        ? /** @type {?FlanSpan} */ (spans.get(node))
        : FlanAst.#locatingSpanOf(node, spans.get(root) ?? null);
    };
  }

  /**
   * Gets the span which locates each node of a tree, as {@link #nearestSpanOf}
   * gets one. It is for the nodes which have no span of their own. A parse
   * makes few of those, so a caller calls this only once it has found one.
   *
   * @param {FlanNode} root The tree's root.
   * @returns {ReadonlyMap<object, ?FlanSpan>} The span of each node, or `null`
   *   where neither the node nor any around it has one.
   */
  static nearestSpansOf(root) {
    /** @type {Map<object, ?FlanSpan>} */
    const result = new Map();
    const add    = (/** @type {*} */ value,
        /** @type {?FlanSpan} */ around) => {
      if (value instanceof FabricPickle) {
        const node = /** @type {*} */ (value);
        const span = FlanAst.#locatingSpanOf(node, around);

        if (!result.has(node)) {
          result.set(node, span);
        }

        // An AST which a literal holds is data, and none of this tree.
        if (node.kind !== 'literal') {
          add(node.payload, span);
        }
      } else if (value instanceof FabricRecord) {
        for (const [, field] of value.entries()) {
          add(field, around);
        }
      } else if (value instanceof FabricArray) {
        const items = value.items();

        while (items.next()) {
          add(items.element, around);
        }
      }
    };

    add(root, null);

    return result;
  }

  /**
   * Gets a program every location in which has the one path, whatever the spans
   * inside it have.
   *
   * @param {Program} program The program.
   * @param {?string} path The path, or `null` for that of the program's own
   *   span, or for none in any location if that has none.
   * @returns {Program} The program with the path.
   */
  static withOnePath(program, path) {
    const hasPathInside = [...FlanAst.nearestSpansOf(program).keys()].some(
      (/** @type {*} */ node) =>
        (node !== program) && (node.span?.path !== undefined));

    const result = hasPathInside ? FlanAst.#withoutPaths(program) : program;
    const whole  = path ?? program.span?.path ?? null;

    return (whole === null) ? result : FlanAst.withPath(result, whole);
  }

  /**
   * Gets a node with a `path` in its span: the same node, with its span's
   * `path` replaced by or set to the given one. For a node taken out of a
   * larger tree, whose span (or whose nodes' spans) left `path` to be
   * inherited from a node it is no longer inside.
   *
   * @template {FlanNode} T
   * @param {T} node The node.
   * @param {string} path The path.
   * @returns {T} The node with the path.
   */
  static withPath(node, path) {
    return FlanAst.withSpan(node, { ...node.span, path });
  }

  /**
   * Gets a program in which each span has a path, its own or one which it
   * inherits: the given one where there is none. A node with no span is left
   * without one.
   *
   * @param {Program} program The program.
   * @param {string} path The path.
   * @returns {Program} The program with the path.
   */
  static withPathWhereNone(program, path) {
    return FlanAst.rewritten(program, (node) => {
      const { span } = node;

      if (span === null) {
        return null;
      }

      // What is inside the node inherits its path.
      return (span.path === undefined) ? FlanAst.withPath(node, path) : node;
    });
  }

  /**
   * Gets a node with a different span of its own: the same node, its fields
   * and the nodes inside it unchanged, with the given span in place of its
   * own.
   *
   * @template {FlanNode} T
   * @param {T} node The node.
   * @param {?FlanSpan} span The span, or `null` for none.
   * @returns {T} The node with the span.
   */
  static withSpan(node, span) {
    return /** @type {T} */ (FlanAst.#rebuild(node, (n) => n, span));
  }

  /**
   * Gets a node without its span, nor any span in the nodes inside it: what
   * two parses of equal texts from different sources, or at different
   * places in one, have in common.
   *
   * @template {FlanNode} T
   * @param {T} node The node.
   * @returns {T} The same node with no spans: an equal one where it had
   *   none.
   */
  static withoutSpans(node) {
    return /** @type {T} */ (FlanAst.#withoutSpans(node));
  }

  /**
   * Makes a tree like a given one, with some of its nodes replaced: depth
   * first, each node is given to `replace`, which gives its replacement (it
   * may call the walk itself, given as its second argument, on the nodes
   * inside the one it replaces), or `null` to keep the node, with the nodes
   * inside it walked the same way. Each node is made anew (keeping its span),
   * so use this only where something is to be replaced.
   *
   * @template {FlanNode} T
   * @param {T} node The tree's root.
   * @param {(node: FlanNode, walk: (node: FlanNode) => FlanNode)
   *   => ?FlanNode} replace Gives a node's replacement, or `null`.
   * @returns {T} The new tree.
   */
  static rewritten(node, replace) {
    const walk = (/** @type {FlanNode} */ n) =>
      replace(n, walk) ?? FlanAst.#rebuild(n, walk, n.span ?? null);

    return /** @type {T} */ (walk(node));
  }

  /**
   * Makes a definition like a given one, marked unused (its name bound and,
   * on purpose, never used; see `UnusedBindings`): a `VarDef`, a named
   * `Function`, or a named `Class`, the same in all else, the nodes inside
   * it the same nodes.
   *
   * @template {VarDef|FlanFunction|Class} T
   * @param {T} node The definition.
   * @returns {T} The definition, marked unused.
   */
  static withUnused(node) {
    const n = /** @type {*} */ (node);

    switch (n.kind) {
      case 'varDef': {
        return /** @type {T} */ (VarDef.of(n.name, n.expr, n.span, n.opt,
          n.mutable, n.doc, true, n.guard));
      }

      case 'function': {
        return /** @type {T} */ (Function.of(n.name, n.args, n.expr,
          n.span, n.doc, n.resultOpt, true, n.resultGuard, n.resultDoc));
      }

      case 'class': {
        return /** @type {T} */ (Class.of(n.name, n.instanceVars,
          n.instanceConstructor, [...n.instanceMethods],
          [...n.instanceFuncs], n.span, n.isFinal, n.doc,
          {
            staticVars:         n.staticVars,
            staticConstructor:  n.staticConstructor,
            staticMethods:      [...n.staticMethods],
            staticFuncs:        [...n.staticFuncs],
            finalMethodNames:       n.finalMethodNames,
            staticFinalMethodNames: n.staticFinalMethodNames
          },
          n.superclass, true));
      }

      default: {
        throw FlanArgError.mustBe('node', 'VarDef, Function, or Class');
      }
    }
  }

  /**
   * Gets the span which locates a node, given that of the node around it.
   *
   * @param {FlanNode} node The node.
   * @param {?FlanSpan} around The span which locates the node around it, with
   *   its path filled in, or `null` for none.
   * @returns {?FlanSpan} The span, with its path filled in, or `null` for none.
   */
  static #locatingSpanOf(node, around) {
    const span = node.span ?? null;
    const path = around?.path;

    if (span === null) {
      return around;
    }

    return ((span.path !== undefined) || (path === undefined))
      ? span
      : Object.freeze({ ...span, path });
  }

  /**
   * Makes a node like a given one, with the nodes inside it mapped by a
   * function and with a given span of its own.
   *
   * @param {FlanNode} node The node.
   * @param {(node: FlanNode) => FlanNode} map The mapping of the nodes
   *   directly inside it.
   * @param {?FlanSpan} span The span for the new node, or `null` for none.
   * @returns {FlanNode} The new node.
   */
  static #rebuild(node, map, span) {
    const mapAll =
      (/** @type {ReadonlyArray<*>} */ list) => list.map((n) => map(n));

    switch (node.kind) {
      case 'block': {
        return Block.of(/** @type {*} */ (mapAll(node.statements)),
          (node.result === null) ? null : /** @type {*} */ (map(node.result)),
          span, node.breakerName, /** @type {*} */ (mapAll(node.vars)),
          /** @type {*} */ (mapAll(node.funcs)), node.resultOpt);
      }

      case 'call': {
        return Call.ofMessage(/** @type {*} */ (map(node.target)),
          /** @type {*} */ (map(node.message)), span);
      }

      case 'class': {
        return Class.of(node.name,
          /** @type {*} */ (mapAll(node.instanceVars)),
          /** @type {*} */ (map(node.instanceConstructor)),
          /** @type {*} */ (mapAll(node.instanceMethods)),
          /** @type {*} */ (mapAll(node.instanceFuncs)),
          span, node.isFinal, node.doc,
          {
            staticVars:        /** @type {*} */ (mapAll(node.staticVars)),
            staticConstructor: /** @type {*} */ (map(node.staticConstructor)),
            staticMethods:     /** @type {*} */ (mapAll(node.staticMethods)),
            staticFuncs:       /** @type {*} */ (mapAll(node.staticFuncs)),
            finalMethodNames:       node.finalMethodNames,
            staticFinalMethodNames: node.staticFinalMethodNames
          },
          /** @type {*} */ (map(node.superclass)), node.unused);
      }

      case 'function': {
        return Function.of(node.name,
          /** @type {*} */ (mapAll(node.args)),
          /** @type {*} */ (map(node.expr)), span, node.doc, node.resultOpt,
          node.unused,
          (node.resultGuard === null)
            ? null
            : /** @type {*} */ (map(node.resultGuard)),
          node.resultDoc);
      }

      case 'guardCheck': {
        return GuardCheck.of(/** @type {*} */ (map(node.expr)),
          /** @type {*} */ (map(node.guard)), span);
      }

      case 'if': {
        return If.of(/** @type {*} */ (map(node.test)),
          /** @type {*} */ (map(node.then)),
          (node.else === null) ? null : /** @type {*} */ (map(node.else)),
          span);
      }

      case 'isVoid': {
        return IsVoid.of(/** @type {*} */ (map(node.expr)), span);
      }

      case 'throw': {
        return Throw.of(/** @type {*} */ (map(node.problem)),
          (node.keywords === null)
            ? null
            : /** @type {*} */ (map(node.keywords)),
          span);
      }

      case 'try': {
        return Try.of(/** @type {*} */ (map(node.body)),
          (node.catchArg === null)
            ? null
            : /** @type {*} */ (map(node.catchArg)),
          (node.handler === null) ? null : /** @type {*} */ (map(node.handler)),
          (node.finally === null) ? null : /** @type {*} */ (map(node.finally)),
          span);
      }

      case 'message': {
        const { keywords } = node;

        return Message.of(node.name, /** @type {*} */ (mapAll(node.args)),
          span,
          (keywords === null)
            ? null
            : keywords.map((k, i) => ((i % 2) === 0)
              ? k
              : /** @type {*} */ (map(/** @type {*} */ (k)))));
      }

      case 'loop': {
        return Loop.of(/** @type {*} */ (map(node.expr)), span);
      }

      case 'arg': {
        return Arg.of(node.name, node.argKind, {
          key:    node.key,
          guard:  (node.guard === null)
            ? null
            : /** @type {*} */ (map(node.guard)),
          doc:    node.doc,
          unused: node.unused,
          span
        });
      }

      case 'classVar': {
        return ClassVar.of(node.name, {
          guard:       (node.guard === null)
            ? null
            : /** @type {*} */ (map(node.guard)),
          opt:         node.opt,
          mutable:     node.mutable,
          memberClass: node.memberClass,
          unused:      node.unused,
          doc:         node.doc,
          span
        });
      }

      case 'varDef': {
        return VarDef.of(node.name, /** @type {*} */ (map(node.expr)),
          span, node.opt, node.mutable, node.doc, node.unused,
          (node.guard === null) ? null : /** @type {*} */ (map(node.guard)));
      }

      case 'varSet': {
        return VarSet.of(node.name, /** @type {*} */ (map(node.expr)),
          span, node.opt);
      }

      case 'import': {
        return new Import(node.source, [...node.bindings], span,
          node.namespace);
      }

      case 'optionalGuard': {
        return OptionalGuard.of(/** @type {*} */ (map(node.guard)), span);
      }

      case 'program': {
        return Program.of(/** @type {*} */ (mapAll(node.imports)),
          /** @type {*} */ (map(node.body)), span, node.doc,
          [...node.exports], node.project,
          /** @type {*} */ (mapAll(node.moduleExports)));
      }

      case 'moduleExport': {
        return ModuleExport.of(node.name, span);
      }

      case 'intrinsics': {
        return node;
      }

      case 'literal': {
        return Literal.of(node.value, span);
      }

      case 'staticRef': {
        return StaticRef.of(/** @type {*} */ (map(node.target)), node.name,
          span);
      }

      case 'super': {
        return Super.of(span);
      }

      case 'superConstruct': {
        return SuperConstruct.of(/** @type {*} */ (map(node.args)), span,
          (node.keywords === null)
            ? null
            : /** @type {*} */ (map(node.keywords)));
      }

      case 'varRef': {
        return VarRef.of(node.name, span);
      }

      case 'voidGuard': {
        return VoidGuard.of(span);
      }

      case 'voidWrangler': {
        return VoidWrangler.of(
          /** @type {*} */ (mapAll(node.operands)), span);
      }

      default: {
        throw FlanInternalError.unexpectedNodeKind(
          /** @type {*} */ (node).kind);
      }
    }
  }

  /**
   * Does the work of {@link #withoutSpans}.
   *
   * @param {FlanNode} node The node.
   * @returns {FlanNode} The node with no spans.
   */
  static #withoutSpans(node) {
    return FlanAst.#rebuild(node, FlanAst.#withoutSpans, null);
  }

  /**
   * Gets a node with no path in its span, nor in any span of the nodes inside
   * it.
   *
   * @template {FlanNode} T
   * @param {T} node The node.
   * @returns {T} The node with no paths.
   */
  static #withoutPaths(node) {
    const { path: path_unused, ...rest } = node.span ?? {};

    return /** @type {T} */ (FlanAst.#rebuild(
      node, FlanAst.#withoutPaths, (node.span === null) ? null : rest));
  }

  static {
    Object.freeze(this);
  }
}
