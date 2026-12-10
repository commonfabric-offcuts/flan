import {
  FabricArray, FabricBoolean, FabricPickle, FabricRecord, FabricSymbol
} from '@this/data-model';
import { FlanAstError } from '@this/error';
import {
  Apply, Block, Call, Function as FunctionNode, If, Literal, Program, VarDef,
  VarRef, VarSet
} from '@this/flan-ast';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#x/FlanParser').FlanExpression} FlanExpression */

/**
 * The desugaring of a program into the form a vat is made from (see the
 * manual's page on `vats`): a program whose body evaluates to the vat's main
 * function, which a call of the vat calls. Making a vat evaluates that body
 * once; it runs none of the program's own code.
 *
 * * A program which declares a function `main` at its top level has that
 *   called: the main function, on its first call, evaluates the program's
 *   body (its top-level code, which defines `main` and does whatever else
 *   the program does first), and then, on that call and every later one,
 *   calls `main` with the arguments it is given. The body's definitions, and
 *   `main`'s closure over them, are made once, on the first call.
 * * Any other program has its body run by each call of the main function,
 *   which takes no arguments, and gives the body's result.
 *
 * Desugared as `Program` nodes, so that what a vat runs is an explicit AST.
 * The names the desugaring adds are not any name the program uses, however
 * written (a name with a space in it can be written with `#ident("...")`):
 * each is a base name, or the base and a number if the program uses the
 * base.
 */
export class VatMains {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {string} The name of the function a program's main is. */
  static MAIN_NAME = 'main';

  /**
   * Desugars a program into the form a vat is made from: one whose body
   * evaluates to the vat's main function.
   *
   * @param {Program} program The program.
   * @returns {Program} The desugared program.
   * @throws {FlanAstError} Thrown if the program declares `main` and also
   *   has a result of its own (`=>` at its top level), which nothing would
   *   use.
   */
  static programOf(program) {
    const body  = program.body;
    const chain = (body instanceof Block) ? VatMains.#chainOf(body) : [];
    const hasMain = chain.some((b) => b.funcs.some(
      (f) => (f.kind === 'function') && (f.name === VatMains.MAIN_NAME)));
    const used  = VatMains.#namesOf(program);
    const fresh = (/** @type {string} */ base) =>
      VatMains.#freshName(base, used);

    const main = hasMain
      ? VatMains.#mainOf(chain, fresh)
      : FunctionNode.of(null, [], body, body.span);

    return Program.of([...program.imports],
      Block.of([], main, program.span), program.span, program.doc);
  }

  /**
   * Makes the main function of a program which declares `main`.
   *
   * @param {Array<Block>} chain The program's top-level blocks: its body,
   *   then each one's result while that is a block without a breaker (the
   *   nesting that text whose definitions follow statements is parsed as).
   * @param {(base: string) => string} fresh Gives a fresh name for a base.
   * @returns {FlanExpression} The main function's expression: a block
   *   holding the state it needs and evaluating to the function.
   */
  static #mainOf(chain, fresh) {
    const innermost = /** @type {Block} */ (chain.at(-1));

    if (innermost.result !== null) {
      throw new FlanAstError(
        'A program which declares `main` has no result of its own.');
    }

    // The body, ending with `main`'s value, as the innermost block's result.
    let body = VatMains.#withResult(innermost,
      VarRef.of(VatMains.MAIN_NAME, null));

    for (let i = chain.length - 2; i >= 0; i--) {
      body = VatMains.#withResult(chain[i], body);
    }

    const started  = fresh('vat started');
    const mainVar  = fresh('vat main');
    const args     = fresh('vat args');
    const keywords = fresh('vat keywords');

    // On the first call: `<mainVar> = (fn () { <body> => main })();
    // <started> = true`.
    const first = Block.of([
      VarSet.of(mainVar,
        Call.of(FunctionNode.of(null, [], body, null), 'op ()', [], null)),
      VarSet.of(started, Literal.of(FabricBoolean.TRUE))
    ], null, null);

    // Every call: the first-call setup if not started, then
    // `<mainVar>(...<args>, ...<keywords>)`.
    const call = Block.of(
      [If.of(VarRef.of(started, null), Block.of([], null, null), first)],
      Apply.of(VarRef.of(mainVar, null), 'op ()', VarRef.of(args, null),
        null, VarRef.of(keywords, null)),
      null);

    const fn = FunctionNode.of(null,
      [{ kind: 'rest', name: args }, { kind: 'keywordRest', name: keywords }],
      call, null);

    return Block.of([], fn, null, null, [
      VarDef.of(started, Literal.of(FabricBoolean.FALSE), null, false, true),
      VarDef.of(mainVar, Block.of([], null, null), null, true, true)
    ]);
  }

  /**
   * Gets the top-level blocks of a program's body: the body, then each
   * block's result while that is a block without a breaker.
   *
   * @param {Block} body The body.
   * @returns {Array<Block>} The blocks, outermost first.
   */
  static #chainOf(body) {
    const result = [body];
    let   block  = body;

    while ((block.result instanceof Block) && (block.result.breaker === null)) {
      block = block.result;
      result.push(block);
    }

    return result;
  }

  /**
   * Makes a block like a given one, with another result.
   *
   * @param {Block} block The block.
   * @param {FlanExpression} result The result.
   * @returns {Block} The new block.
   */
  static #withResult(block, result) {
    return Block.of([...block.statements], result, block.span, block.breaker,
      [...block.vars], [...block.funcs]);
  }

  /**
   * Gets every name a program's AST holds anywhere: every symbol in it, as
   * its node values' payloads hold names as symbols (and some symbols which
   * are not names, which is no harm here).
   *
   * @param {BaseFabricValue} value The program, or a part of it.
   * @param {Set<string>} [names] The names so far.
   * @returns {Set<string>} The names.
   */
  static #namesOf(value, names = new Set()) {
    if (value instanceof FabricSymbol) {
      names.add(value.string);
    } else if (value instanceof FabricPickle) {
      VatMains.#namesOf(value.payload, names);
    } else if (value instanceof FabricRecord) {
      for (const [key, v] of value.entries()) {
        names.add(key);
        VatMains.#namesOf(v, names);
      }
    } else if (value instanceof FabricArray) {
      for (let i = 0; i < value.length; i++) {
        const element = value.getElseNull(i);

        if (element !== null) {
          VatMains.#namesOf(element, names);
        }
      }
    }

    return names;
  }

  /**
   * Gets a fresh name: the base, or the base and a number, the first which
   * is not among the given names.
   *
   * @param {string} base The base.
   * @param {Set<string>} used The names in use, to which this adds the
   *   result.
   * @returns {string} The name.
   */
  static #freshName(base, used) {
    let name = base;

    for (let n = 2; used.has(name); n++) {
      name = `${base} ${n}`;
    }

    used.add(name);
    return name;
  }

  static {
    Object.freeze(this);
  }
}
