import {
  FabricArray, FabricPickle, FabricRecord, FabricSymbol
} from '@this/data-model';
import { FlanAstError } from '@this/error';
import {
  Apply, Block, FlanAst, Function as FunctionNode, Program, VarRef, VarSet
} from '@this/flan-ast';

import { FlanParser } from '#x/FlanParser';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#x/FlanParser').FlanExpression} FlanExpression */

/**
 * The desugaring of a program into the form a vat is made from (see the
 * manual's page on `vats`): a program whose body evaluates to the vat's
 * _init function_, which the vat's `init` calls, once, and which gives the
 * vat's _run function_, which each `run` of the vat calls. Making a vat
 * evaluates that body once, which runs none of the program's own code. There
 * are three kinds:
 *
 * * A program which declares a function `main` at its top level: its init
 *   function evaluates the program's body (its top-level code, which defines
 *   `main` and does whatever else the program does first), then, if the
 *   program also declares a function `init` there, calls that with the init
 *   function's arguments, and gives `main` as the run function. Without an
 *   `init`, the init function takes no arguments.
 * * A top-level program, as `fvi` runs one (its body a function of the emit
 *   function and, optionally, the value it runs against): its run function
 *   is a state machine (see {@link #stepperOf}). Its init function takes no
 *   arguments.
 * * Any other program: its init function takes no arguments and does
 *   nothing more than give the run function, which runs the program's body
 *   and gives its result, each time it is called.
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
   * @type {string} The name of the function a program which declares `main`
   * may declare to receive what the vat's `init` is given.
   */
  static INIT_NAME = 'init';

  /**
   * Desugars a program into the form a vat is made from: one whose body
   * evaluates to the vat's init function.
   *
   * @param {Program} program The program.
   * @returns {Program} The desugared program.
   * @throws {FlanAstError} Thrown if the program declares `main` and also
   *   has a result of its own (`=>` at its top level), which nothing would
   *   use.
   */
  static programOf(program) {
    const body  = program.body;
    const used  = VatMains.#namesOf(program);
    const fresh = (/** @type {string} */ base) =>
      VatMains.#freshName(base, used);

    /** @type {FlanExpression} */
    let init;

    if (VatMains.#isTopLevel(body)) {
      init = VatMains.#stepperOf(/** @type {FunctionNode} */ (body), fresh);
    } else {
      const chain   = (body instanceof Block) ? VatMains.#chainOf(body) : [];
      const hasMain = VatMains.#declares(chain, VatMains.MAIN_NAME);

      init = hasMain
        ? VatMains.#mainInitOf(chain, fresh)
        : FunctionNode.of(null, [], FunctionNode.of(null, [], body, body.span),
          body.span);
    }

    return Program.of([...program.imports], init, program.span, program.doc);
  }

  /**
   * Makes the init function of a program which declares `main`: of no
   * arguments, or, if the program declares `init`, of the arguments `init`
   * is called with.
   *
   * @param {Array<Block>} chain The program's top-level blocks: its body,
   *   then each one's result while that is a block without a breaker (the
   *   nesting that text whose definitions follow statements is parsed as).
   * @param {(base: string) => string} fresh Gives a fresh name for a base.
   * @returns {FlanExpression} The init function.
   */
  static #mainInitOf(chain, fresh) {
    const innermost = /** @type {Block} */ (chain.at(-1));

    if (innermost.result !== null) {
      throw new FlanAstError(
        'A program which declares `main` has no result of its own.');
    }

    const hasInit = VatMains.#declares(chain, VatMains.INIT_NAME);
    const args     = fresh('vat args');
    const keywords = fresh('vat keywords');

    // The body ends by calling `init` (if declared) and giving `main`.
    const ending = hasInit
      ? Block.of([
        Apply.of(VarRef.of(VatMains.INIT_NAME, null), 'op ()',
          VarRef.of(args, null), null, VarRef.of(keywords, null))
      ], VarRef.of(VatMains.MAIN_NAME, null), null)
      : VarRef.of(VatMains.MAIN_NAME, null);

    let body = VatMains.#withResult(innermost, ending);

    for (let i = chain.length - 2; i >= 0; i--) {
      body = VatMains.#withResult(chain[i], body);
    }

    /** @type {Array<*>} */
    const params = hasInit
      ? [{ kind: 'rest', name: args }, { kind: 'keywordRest', name: keywords }]
      : [];

    return FunctionNode.of(null, params, body, null);
  }

  /**
   * Makes the init function of a top-level program, whose run function is a
   * state machine over the program's statements, per the manual's page on
   * `vats`: given a value (if the program runs against one), it starts a
   * run of the program with that value bound, and gives the run's first
   * result; given nothing, it gives the current run's next result. A run
   * steps through the program's statements in order, each expression
   * statement's result (unless `void`) and each call of the emit function
   * adding to the run's queue of results; it runs statements until the
   * queue has a result or the statements are done, and gives the queue's
   * first result, or `void` once the run is exhausted. An error in a
   * statement ends the run: the results queued before it are given first,
   * then the error is raised. A program which runs against no value has
   * one run, which the first call starts.
   *
   * Each step is a function of no arguments, closed over the scope the
   * statement has in the program (its declarations, the run's value, and
   * the emit function), which runs the statement and then, if more of the
   * program follows, stores the step for the rest.
   *
   * @param {FunctionNode} topLevel The program's body: a function of the
   *   emit function and, optionally, of the value it runs against.
   * @param {(base: string) => string} fresh Gives a fresh name for a base.
   * @returns {FlanExpression} The init function.
   */
  static #stepperOf(topLevel, fresh) {
    const item  = (topLevel.params.length === 2)
      ? topLevel.params[1].name
      : null;
    // Identifier-shaped names, since some are parameters, which text names
    // only by an identifier; fresh all the same.
    const n = {
      args:    fresh('vatArgs'),
      error:   fresh('vatError'),
      failed:  fresh('vatFailed'),
      first:   fresh('vatFirstStep'),
      item:    fresh('vatItem'),
      next:    fresh('vatNextStep'),
      queue:   fresh('vatResults'),
      result:  fresh('vatResult'),
      run:     fresh('vatRun'),
      start:   fresh('vatStart'),
      started: fresh('vatStarted'),
      step:    fresh('vatStep'),
      value:   fresh('vatValue')
    };
    const id = (/** @type {string} */ name) =>
      /^[a-zA-Z_][a-zA-Z_0-9]*$/.test(name)
        ? name
        : `#ident(${JSON.stringify(name)})`;
    const q  = id(n.queue);
    const nx = id(n.next);
    const f  = id(n.failed);

    // The start of a run: the run's state, its emit function, and its
    // stepper, which is the run function's result while the run lasts.
    const startText = `
      fn (${(item === null) ? '' : n.item}) {
        let ${q} = []
        let ?${nx}
        let ?${f}
        const ${id(FunctionNode.EMIT_NAME)} = fn (?${n.value}) {
          if (${id(n.value)}?) {
            ${q} = ${q}.append(${id(n.value)})
          }
        }
        ${nx} = ${id(n.first)}
        => fn () {
          while ((${q}.length == 0) && ${nx}? && !(${f}?)) {
            const ${id(n.step)} = ${nx}
            ${nx} = ?void
            try {
              ${id(n.step)}()
            } catch (${n.error}) {
              ${f} = ${id(n.error)}
            }
          }
          if (${q}.length != 0) {
            const ${id(n.result)} = ${q}[0]
            ${q} = ${q}[1..!${q}.length]
            return ${id(n.result)}
          }
          if (${f}?) {
            const ${id(n.error)} = ${f}
            ${f} = ?void
            throw ${id(n.error)}
          }
        }
      }`.trim();

    // The run function: a value starts a run; nothing gives the next result
    // (and, for a program which runs against no value, starts its one run
    // on the first call).
    const r = id(n.run);
    const s = id(n.start);
    const initText = (item === null)
      ? `
        const ${s} = ${startText}
        let ?${r}
        let ${id(n.started)} = false
        => fn (...${n.args}) {
          if ((${id(n.args)}.length != 0) || !${id(n.started)}) {
            ${id(n.started)} = true
            ${r} = ${s}(...${id(n.args)})
          }
          => if (${r}?) { => ?${r}() }
        }`
      : `
        const ${s} = ${startText}
        let ?${r}
        => fn (...${n.args}) {
          if (${id(n.args)}.length != 0) {
            ${r} = ${s}(...${id(n.args)})
          }
          => if (${r}?) { => ?${r}() }
        }`;

    const firstStep = FunctionNode.of(null, [],
      VatMains.#stepsOf(/** @type {Block} */ (topLevel.expr), n.next),
      topLevel.span);
    const parsed = FlanAst.withoutSpans(FlanParser.parseBlock(initText));
    const block  = FlanAst.rewritten(parsed, (node, walk) => {
      if ((node.kind === 'varRef') && (node.name === n.first)) {
        return firstStep;
      } else if ((item !== null) && (node.kind === 'function')
          && (node.params.length === 1) && (node.params[0].name === n.item)) {
        // The run's start, whose parameter is the program's own name for
        // the value it runs against.
        return FunctionNode.of(null, [{ ...node.params[0], name: item }],
          /** @type {*} */ (walk(node.expr)), null);
      }

      return null;
    });

    return FunctionNode.of(null, [], block, null);
  }

  /**
   * Makes the expression which runs a block of a top-level program as steps
   * (see {@link #stepperOf}): the block with the same definitions, running
   * its first statement, then storing (under the given name) the step which
   * runs the rest, as a function closed over the block's scope. The rest is
   * the block's other statements, then its result (a nested block of the
   * program, with the definitions that follow).
   *
   * @param {Block} block The block.
   * @param {string} next The name the next step is stored under.
   * @returns {Block} The expression.
   */
  static #stepsOf(block, next) {
    return Block.of(
      VatMains.#stepStatementsOf(block.statements, block.result, next),
      null, block.span, null, [...block.vars], [...block.funcs]);
  }

  /**
   * Makes the statements which run some of a block's statements as steps
   * (see {@link #stepsOf}).
   *
   * @param {ReadonlyArray<*>} statements The statements.
   * @param {?FlanExpression} result The block's result: a nested block of
   *   the program, or `null` for none.
   * @param {string} next The name the next step is stored under.
   * @returns {Array<*>} The statements.
   */
  static #stepStatementsOf(statements, result, next) {
    if (statements.length === 0) {
      return (result instanceof Block)
        ? [VatMains.#stepsOf(result, next)]
        : [];
    }

    const [first, ...rest] = statements;

    if ((rest.length === 0) && !(result instanceof Block)) {
      return [first];
    }

    const restStep = FunctionNode.of(null, [],
      Block.of(VatMains.#stepStatementsOf(rest, result, next), null, null),
      null);

    return [first, VarSet.of(next, restStep)];
  }

  /**
   * Tells whether a program's body is a top-level program's: a function of
   * the emit function and, optionally, the value it runs against.
   *
   * @param {FlanExpression} body The body.
   * @returns {boolean} Whether it is.
   */
  static #isTopLevel(body) {
    if (body.kind !== 'function') {
      return false;
    }

    const params = /** @type {FunctionNode} */ (body).params;

    return (params.length >= 1) && (params.length <= 2)
      && (params[0].name === FunctionNode.EMIT_NAME)
      && params.every((p) => p.kind === 'required')
      && (/** @type {FunctionNode} */ (body).expr instanceof Block);
  }

  /**
   * Tells whether a program declares a function of a given name at its top
   * level (in any of its top-level blocks).
   *
   * @param {Array<Block>} chain The program's top-level blocks.
   * @param {string} name The name.
   * @returns {boolean} Whether it does.
   */
  static #declares(chain, name) {
    return chain.some((b) => b.funcs.some(
      (f) => (f.kind === 'function') && (f.name === name)));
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
   * Gets a fresh name: the base, or the base and a number (after a space, for
   * a base with one), the first which is not among the given names.
   *
   * @param {string} base The base.
   * @param {Set<string>} used The names in use, to which this adds the
   *   result.
   * @returns {string} The name.
   */
  static #freshName(base, used) {
    // A base with a space takes a number after a space; an identifier-shaped
    // one, directly, so that it stays an identifier.
    const sep  = /\s/.test(base) ? ' ' : '';
    let   name = base;

    for (let n = 2; used.has(name); n++) {
      name = `${base}${sep}${n}`;
    }

    used.add(name);
    return name;
  }

  static {
    Object.freeze(this);
  }
}
