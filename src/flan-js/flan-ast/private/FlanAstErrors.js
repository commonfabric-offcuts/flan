import { FlanAstError } from '@this/error';
import { IdentifierUtil, MessageText } from '@this/text-syntax';

import { VarRef } from '#x/VarRef';

/**
 * The factories of `FlanAstError`, one per situation, as the manual's
 * errors page catalogs them (its section "Flan AST errors"). Each takes the
 * path of the problem in the tree, as {@link FlanAstErrors.pathText} makes
 * it, and composes a message beginning ``At `<path>`: `` (or
 * `At the root: `). They live here, beside the code which finds the problems,
 * rather than on the error class. Each shows what its message quotes as the
 * manual's errors page states ("Quoting in messages"): a variable's name as a
 * reference to it is written (`VarRef.variableTextOf()`), and a key, a
 * keyword, a tag, or a class's name as a message shows a string
 * (`MessageText.contentOf()`).
 */
export class FlanAstErrors {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * A node definition which repeats a name its scope already has: a
   * `Block`'s `vars` and `funcs`, or a `Function`'s argument declarations.
   *
   * @param {string} path Where.
   * @param {string} name The name.
   * @returns {FlanAstError} The error.
   */
  static declaredTwice(path, name) {
    return FlanAstErrors.#error(path,
      `Cannot declare \`${VarRef.variableTextOf(name)}\` twice.`);
  }

  /**
   * A `Program`'s export which is not a `const`, function, or class its body
   * defines at its top level, or one exported twice.
   *
   * @param {string} path Where: the export.
   * @param {string} name The name.
   * @param {string} problem What is wrong, as `Program.exportProblemOf()`
   *   says it.
   * @returns {FlanAstError} The error.
   */
  static exportNotDefined(path, name, problem) {
    return FlanAstErrors.#error(path,
      `Cannot export \`${VarRef.variableTextOf(name)}\`: it ${problem}.`);
  }

  /**
   * A module which a `Program`'s `moduleExports` have twice.
   *
   * @param {string} path Where: the second.
   * @param {string} name The module's name.
   * @returns {FlanAstError} The error.
   */
  static moduleExportTwice(path, name) {
    return FlanAstErrors.#error(
      path, `Cannot export the module \`${name}\` twice.`);
  }

  /**
   * A `Program` with `exports`, a module's, whose body has a result at its
   * top level: a module gives what it exports.
   *
   * @param {string} path Where: the program.
   * @returns {FlanAstError} The error.
   */
  static moduleResult(path) {
    return FlanAstErrors.#error(path,
      'A `Program` with `exports` has no result at its top level.');
  }

  /**
   * A module's `Program` whose body is not a block.
   *
   * @param {string} path Where: the body.
   * @param {string} type The body's type.
   * @returns {FlanAstError} The error.
   */
  static moduleBody(path, type) {
    return FlanAstErrors.wrongKind(
      path, 'a module\'s `body` to be a `Block`', type);
  }

  /**
   * A module's `Program` whose body has a result at its top level, with or
   * without `exports`.
   *
   * @param {string} path Where: the program.
   * @returns {FlanAstError} The error.
   */
  static moduleWithResult(path) {
    return FlanAstErrors.#error(path,
      'A module has no result at its top level.');
  }

  /**
   * A `Function` whose `resultGuard` is `VoidGuard` and whose body gives a
   * result expression.
   *
   * @param {string} path Where: the body or its result.
   * @returns {FlanAstError} The error.
   */
  static voidFunctionResult(path) {
    return FlanAstErrors.#error(path, 'Cannot give a result in this function.');
  }

  /**
   * A `Function` whose `resultGuard` is `VoidGuard` and whose body returns a
   * value.
   *
   * @param {string} path Where: the `return`, a call.
   * @returns {FlanAstError} The error.
   */
  static voidFunctionReturnValue(path) {
    return FlanAstErrors.#error(path,
      'Cannot return a value from this function.');
  }

  /**
   * A use of a name in its own `VarDef`'s `expr`, as the analysis
   * `OwnDeclarationUses` finds it (which composes the message), as the
   * parser reports it of the text.
   *
   * @param {string} path Where: the use.
   * @param {string} message The message, as `OwnDeclarationUses.messageOf()`
   *   composes it.
   * @returns {FlanAstError} The error.
   */
  static ownDeclarationUse(path, message) {
    return FlanAstErrors.#error(path, message);
  }

  /**
   * A binding never used and not marked `unused`, or one marked so which is
   * used, as the analysis `UnusedBindings` finds it (which composes the
   * message).
   *
   * @param {string} path Where: the binding's definition.
   * @param {string} message The message, as `UnusedBindings.messageOf()`
   *   composes it.
   * @returns {FlanAstError} The error.
   */
  static unusedBinding(path, message) {
    return FlanAstErrors.#error(path, message);
  }

  /**
   * A stated result which is not used, as the analysis `IgnoredResults` finds
   * it (which composes the message, by the construct).
   *
   * @param {string} path Where: the result's node.
   * @param {string} message The message, as `IgnoredResults.messageOf()`
   *   composes it.
   * @returns {FlanAstError} The error.
   */
  static resultNotUsed(path, message) {
    return FlanAstErrors.#error(path, message);
  }

  /**
   * A rule of a class statement broken (see `ClassChecks`), as the parser
   * reports it of a class's text.
   *
   * @param {string} path Where.
   * @param {string} message What, as `ClassChecks` words it.
   * @returns {FlanAstError} The error.
   */
  static classRule(path, message) {
    return FlanAstErrors.#error(path, message);
  }

  /**
   * An unnamed `break` or `continue` (a reference to a loop's breaker) which
   * no loop in its own function encloses (see `LoopBreaks`), as the parser
   * reports it of the text.
   *
   * @param {string} path Where: the reference.
   * @param {string} message What, as `LoopBreaks` words it.
   * @returns {FlanAstError} The error.
   */
  static loopBreak(path, message) {
    return FlanAstErrors.#error(path, message);
  }

  /**
   * A reference to the breaker of a `return`, a `break`, or a `continue` which
   * the text of none has (see `EscapeTargets`).
   *
   * @param {string} path Where: the reference.
   * @param {string} message What, as `EscapeTargets` words it.
   * @returns {FlanAstError} The error.
   */
  static escapeTarget(path, message) {
    return FlanAstErrors.#error(path, message);
  }

  /**
   * A reference, in a `Program`'s body, to the name of one of its namespace
   * imports, which is not a value: nothing binds it.
   *
   * @param {string} path Where: the body.
   * @param {string} name The namespace's name.
   * @returns {FlanAstError} The error.
   */
  static namespaceAsValue(path, name) {
    return FlanAstErrors.#error(path,
      `Cannot use namespace \`${VarRef.variableTextOf(name)}\` as a value; `
        + `name one of its bindings, \`${VarRef.referenceTextOf(name)}.<name>\`.`);
  }

  /**
   * A `Program`'s `project` whose record has a problem, or which the program
   * cannot have.
   *
   * @param {string} path Where: the field.
   * @param {string} message The message, as `Project` composes it.
   * @returns {FlanAstError} The error.
   */
  static project(path, message) {
    return FlanAstErrors.#error(path, message);
  }

  /**
   * A reference to `class` (the target of `class.<name>`), in a `Program`'s
   * body, outside every class, where there is no class for it to refer to.
   *
   * @param {string} path Where: the body.
   * @returns {FlanAstError} The error.
   */
  static sideRefOutsideClass(path) {
    return FlanAstErrors.#error(path,
      'Cannot use `class.<name>` outside a class\'s body.');
  }

  /**
   * The word `super` (as in `super(<args>)` or `super.<name>`) outside every
   * class's body, which only a class's code may write.
   *
   * @param {string} path Where: the program's body.
   * @returns {FlanAstError} The error.
   */
  static superOutsideClass(path) {
    return FlanAstErrors.#error(path,
      'Cannot use `super` outside a class\'s body.');
  }

  /**
   * A field whose value is not of the form its node requires.
   *
   * @param {string} path Where: the field.
   * @param {string} expected What it must be, as words.
   * @param {string} got What it is, as {@link FlanAstErrors.describe} says.
   * @returns {FlanAstError} The error.
   */
  static fieldForm(path, expected, got) {
    return FlanAstErrors.#error(path, `Expected ${expected}; got ${got}.`);
  }

  /**
   * A `Message` whose `keywords` gives one keyword twice.
   *
   * @param {string} path Where: the second.
   * @param {string} key The keyword.
   * @returns {FlanAstError} The error.
   */
  static keywordTwice(path, key) {
    return FlanAstErrors.#error(path,
      `Cannot give the keyword argument \`${IdentifierUtil.loneNameTextOf(key)}\` twice.`);
  }

  /**
   * A `Message` whose `keywords` is not pairs.
   *
   * @param {string} path Where: the field.
   * @param {number} length The count of its elements.
   * @returns {FlanAstError} The error.
   */
  static keywordsUnpaired(path, length) {
    return FlanAstErrors.#error(path,
      'Expected keyword pairs (an even number of elements); got '
      + `${length}.`);
  }

  /**
   * A `Literal` holding a value which no literal may: an `object` or an
   * `iota`, which have identity, and so are never data written as itself.
   *
   * @param {string} path Where: the `value` field, or the value inside it.
   * @param {string} className The name of the value's class.
   * @returns {FlanAstError} The error.
   */
  static literalHolds(path, className) {
    return FlanAstErrors.#error(path,
      `A \`Literal\` cannot hold a value of class \`${IdentifierUtil.loneNameTextOf(className)}\`.`);
  }

  /**
   * A node without a field its type requires.
   *
   * @param {string} path Where: the node.
   * @param {string} type The node's type.
   * @param {string} field The field.
   * @returns {FlanAstError} The error.
   */
  static missingField(path, type, field) {
    return FlanAstErrors.#error(path,
      `Missing field \`${field}\` of ${FlanAstErrors.#aType(type)}.`);
  }

  /**
   * A value where a node must be, which is not a node of the Flan AST types.
   *
   * @param {string} path Where.
   * @param {string} got What it is, as {@link FlanAstErrors.describe} says.
   * @returns {FlanAstError} The error.
   */
  static notANode(path, got) {
    return FlanAstErrors.#error(path,
      `Expected a Flan AST node; got ${got}.`);
  }

  /**
   * A `Function`'s argument declaration of a kind which may not come after
   * the one before it.
   *
   * @param {string} path Where: the argument declaration.
   * @param {string} kind Its kind.
   * @param {string} prevKind The kind of the one before it.
   * @returns {FlanAstError} The error.
   */
  static argOrder(path, kind, prevKind) {
    return FlanAstErrors.#error(path,
      `Cannot put an argument of kind \`@${kind}\` after one of kind `
      + `\`@${prevKind}\`.`);
  }

  /**
   * A `Function` declaring two keyword arguments of one keyword.
   *
   * @param {string} path Where: the second.
   * @param {string} key The keyword.
   * @returns {FlanAstError} The error.
   */
  static argKeyTwice(path, key) {
    return FlanAstErrors.#error(path,
      `Cannot declare the keyword argument \`${IdentifierUtil.loneNameTextOf(key)}\` twice.`);
  }

  /**
   * A node whose payload is not of the form its type requires: a `record`,
   * or for an `Intrinsics`, `null`.
   *
   * @param {string} path Where: the node.
   * @param {string} type The node's type.
   * @param {string} expected What the payload must be, as words.
   * @param {string} got What it is, as {@link FlanAstErrors.describe} says.
   * @returns {FlanAstError} The error.
   */
  static payloadForm(path, type, expected, got) {
    return FlanAstErrors.#error(path,
      `Expected the payload of ${FlanAstErrors.#aType(type)} to be `
      + `${expected}; got ${got}.`);
  }

  /**
   * A span's `start` or `length` larger than a span's counts may be.
   *
   * @param {string} path Where: the field.
   * @param {string} field The field's name.
   * @param {number} max The largest a span's count may be.
   * @returns {FlanAstError} The error.
   */
  static spanFieldTooLarge(path, field, max) {
    return FlanAstErrors.#error(path,
      `\`${field}\` too large: more than ${max}.`);
  }

  /**
   * A `VoidWrangler` with fewer than two operands.
   *
   * @param {string} path Where: the field.
   * @param {number} count The count of operands.
   * @returns {FlanAstError} The error.
   */
  static tooFewOperands(path, count) {
    return FlanAstErrors.#error(path,
      `Expected at least two operands; got ${count}.`);
  }

  /**
   * A node with a field its type does not have.
   *
   * @param {string} path Where: the node.
   * @param {string} type The node's type, or `span` for a span.
   * @param {string} field The field.
   * @returns {FlanAstError} The error.
   */
  static unexpectedField(path, type, field) {
    const where = (type === 'span') ? 'a span' : FlanAstErrors.#aType(type);

    return FlanAstErrors.#error(path,
      `Unexpected field \`${MessageText.contentOf(field)}\` in ${where}.`);
  }

  /**
   * A pickle tagged in the Flan AST types' namespace whose tag names no
   * type of theirs (or another version of one).
   *
   * @param {string} path Where.
   * @param {string} tag The tag.
   * @returns {FlanAstError} The error.
   */
  static unknownType(path, tag) {
    return FlanAstErrors.#error(path,
      `Unknown Flan AST type \`${MessageText.contentOf(tag)}\`.`);
  }

  /**
   * A `Function` without an `id` where each must have one, as among a `Block`'s
   * `funcs`; or without a `name`, as each of a class's methods has.
   *
   * @param {string} path Where.
   * @param {string} what What it is without: ``an `id` `` or ``a `name` ``.
   * @returns {FlanAstError} The error.
   */
  static functionWithout(path, what) {
    return FlanAstErrors.#error(path,
      `Expected a \`Function\` with ${what}; got one without.`);
  }

  /**
   * A class with no `id` among a block's `funcs`, where each is a class
   * statement, which a name defines.
   *
   * @param {string} path Where.
   * @returns {FlanAstError} The error.
   */
  static classWithoutId(path) {
    return FlanAstErrors.#error(path,
      'Expected a `Class` with an `id`; got one without.');
  }

  /**
   * A node of a type which may not stand where it is: a declaration where an
   * expression must be, for instance.
   *
   * @param {string} path Where.
   * @param {string} expected What may stand there, as words.
   * @param {string} type The node's type.
   * @returns {FlanAstError} The error.
   */
  static wrongKind(path, expected, type) {
    return FlanAstErrors.#error(path,
      `Expected ${expected}; got ${FlanAstErrors.#aType(type)}.`);
  }

  /**
   * Describes a value for a message: what it is, as it reads after "got".
   *
   * @param {*} value The value.
   * @returns {string} The description.
   */
  static describe(value) {
    return `a value of class \`${IdentifierUtil.loneNameTextOf(value.className)}\``;
  }

  /**
   * Makes the text of a path in a tree, as a message cites it: the fields
   * from the root, each as a string's content, joined by `.`, an array's index
   * as `[<index>]` (`statements[1].args[0]`), in backticks; or `the root` for
   * the root.
   *
   * @param {?ReadonlyArray<string|number>} steps The steps from the root: a
   *   field's name, or an array index; or `null` for a reading which keeps
   *   no paths (whose error is never shown: the reading is done again with
   *   paths, to say where), which gives a placeholder.
   * @returns {string} The text.
   */
  static pathText(steps) {
    if (steps === null) {
      return '(somewhere)';
    } else if (steps.length === 0) {
      return 'the root';
    }

    let text = '';

    for (const step of steps) {
      if (typeof step === 'number') {
        text += `[${step}]`;
      } else {
        const field = MessageText.contentOf(step);
        text += (text === '') ? field : `.${field}`;
      }
    }

    return `\`${text}\``;
  }

  /**
   * Gives a type's name in backticks with its article: ``an `If` `` or
   * ``a `Call` ``.
   *
   * @param {string} type The type's name.
   * @returns {string} The text.
   */
  static #aType(type) {
    return `${/^[AEIOU]/.test(type) ? 'an' : 'a'} \`${type}\``;
  }

  /**
   * Makes an error with a message for a place in the tree.
   *
   * @param {string} path Where, as {@link FlanAstErrors.pathText} makes it.
   * @param {string} message The message after the place.
   * @returns {FlanAstError} The error.
   */
  static #error(path, message) {
    return new FlanAstError(`At ${path}: ${message}`);
  }

  static {
    Object.freeze(this);
  }
}
