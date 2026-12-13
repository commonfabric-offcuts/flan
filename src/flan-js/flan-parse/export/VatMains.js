import {
  FabricArray, FabricPickle, FabricRecord, FabricSymbol
} from '@this/data-model';
import { FlanAstError } from '@this/error';
import {
  Apply, Block, FlanAst, FreeVariables, Function as FunctionNode, Literal,
  Program, VarRef, VarSet, VoidWrangler
} from '@this/flan-ast';

import { FlanParser } from '#x/FlanParser';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */
/** @typedef {import('#x/FlanParser').FlanExpression} FlanExpression */

/**
 * @typedef {{ args: string, error: string, failed: string, first: string,
 *   item: string, next: string, queue: string, result: string, run: string,
 *   start: string, started: string, step: string, value: string }}
 *   StepperNames
 * The names a top-level program's init function binds (see
 * `VatMains.#stepperOf()`).
 */

/**
 * The desugaring of a program into the form a vat is made from (see the
 * manual's page on `vats`): a program whose body evaluates to the vat's
 * _init function_, which the vat's `init` calls, once, with the vat's
 * grant (or with nothing), and which gives the vat's _face_, what the
 * outside then calls. Making a vat evaluates that body once, which runs
 * none of the program's own code. There are three kinds:
 *
 * * A program which declares a function `main` at its top level: its init
 *   function evaluates the program's body (its top-level code, which defines
 *   `main` and does whatever else the program does first), then calls
 *   `main` with the init function's arguments (the grant), and gives what
 *   `main` gives as the face.
 * * A top-level program, as `fvi` runs one (its body a function of the emit
 *   function and, optionally, the value it runs against): its init function
 *   binds the program's free names from the grant (see {@link
 *   #withGrantOf}), and gives as the face a run function which is a state
 *   machine (see {@link #stepperOf}).
 * * Any other program: its init function binds the program's free names
 *   from the grant (see {@link #withGrantOf}), runs the program's body, and
 *   gives its result as the face.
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
   * @type {string} The name of the `iota` of a top-level program's emit
   * function (see {@link #fnOf}). Each of the state machine's other
   * functions has an unnamed one, so that a message about one (an `init`
   * given arguments, say) names none, as for an anonymous function.
   */
  static #EMIT_IOTA_NAME = 'emit';

  /**
   * @type {StepperNames} The names a top-level program's init function binds
   * (see {@link #stepperOf}), before any is made fresh: identifier-shaped,
   * since some are parameters, which text names only by an identifier.
   */
  static #STEPPER_NAMES = Object.freeze({
    args:    'vatArgs',
    error:   'vatError',
    failed:  'vatFailed',
    first:   'vatFirstStep',
    item:    'vatItem',
    next:    'vatNextStep',
    queue:   'vatResults',
    result:  'vatResult',
    run:     'vatRun',
    start:   'vatStart',
    started: 'vatStarted',
    step:    'vatStep',
    value:   'vatValue'
  });

  /**
   * @type {ReadonlyArray<Block>} The template of a top-level program's init
   * function (see {@link #stepperParsedOf}), with {@link #STEPPER_NAMES},
   * for a program which runs against no value and for one which runs
   * against a value: parsed once, as the module loads, so that making a vat
   * does not parse it again, nor under the limits in effect then.
   */
  static #STEPPER_PARSED = Object.freeze([false, true].map((hasItem) =>
    VatMains.#stepperParsedOf(VatMains.#STEPPER_NAMES, hasItem)));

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
      init = VatMains.#withGrantOf(program,
        VatMains.#stepperOf(/** @type {FunctionNode} */ (body), fresh),
        fresh);
    } else {
      const chain   = (body instanceof Block) ? VatMains.#chainOf(body) : [];
      const hasMain = VatMains.#declares(chain, VatMains.MAIN_NAME);

      init = hasMain
        ? VatMains.#mainInitOf(chain, fresh)
        : VatMains.#withGrantOf(program, body, fresh);
    }

    return Program.of([...program.imports], init, program.span, program.doc);
  }

  /**
   * Makes the init function of a program which declares `main`: of any
   * arguments (the grant), which it calls `main` with, after the program's
   * top-level code, giving what `main` gives.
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

    const args     = fresh('vat args');
    const keywords = fresh('vat keywords');

    // The body ends by calling `main`, and giving what it gives.
    const ending = Apply.of(VarRef.of(VatMains.MAIN_NAME, null), 'op ()',
      VarRef.of(args, null), null, VarRef.of(keywords, null));

    let body = VatMains.#withResult(innermost, ending);

    for (let i = chain.length - 2; i >= 0; i--) {
      body = VatMains.#withResult(chain[i], body);
    }

    /** @type {Array<*>} */
    const params =
      [{ kind: 'rest', name: args }, { kind: 'keywordRest', name: keywords }];

    return FunctionNode.of(null, params, body, null, null, true);
  }

  /**
   * Makes the init function of a program which takes its grant through its
   * free names (a top-level program, or a plain one): a function of the
   * grant, optionally (a record; none is an empty one), which calls a
   * function whose keyword parameters are the program's free names, in the
   * order they first appear, and whose keyword rest takes the grant's other
   * keys, with the grant's entries as its keyword arguments. So each free
   * name is bound to the grant's entry of that key, and one the grant lacks
   * is that call's missing keyword argument. Both functions are system-made
   * (see {@link #fnOf}).
   *
   * @param {Program} program The program, whose free names are bound.
   * @param {FlanExpression} inner What the function of the free names
   *   evaluates: the program's body, or its state machine's init.
   * @param {(base: string) => string} fresh Gives a fresh name for a base.
   * @returns {FlanExpression} The init function.
   */
  static #withGrantOf(program, inner, fresh) {
    const grant = fresh('vat grant');
    const rest  = fresh('vat rest');
    /** @type {Array<*>} */
    const params = FreeVariables.of(program).map(
      (name) => ({ kind: 'keyword', name, key: name }));

    params.push({ kind: 'keywordRest', name: rest });

    const call = Apply.of(VatMains.#fnOf(params, inner, null), 'op ()',
      Literal.of(new FabricArray([])), null,
      VoidWrangler.of([VarRef.of(grant, null),
        Literal.of(new FabricRecord([]))]));

    return VatMains.#fnOf([{ kind: 'opt', name: grant }], call, null);
  }

  /**
   * Makes what the init function of a top-level program evaluates (inside
   * the binding of its free names; see {@link #withGrantOf}): its run
   * function, which is a state machine over the program's statements, per
   * the manual's page on `vats`: given a value (if the program runs against
   * one), it starts a run of the program with that value bound, and gives
   * the run's first result; given nothing, it gives the current run's next
   * result. A run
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
   * @returns {Block} What the init function evaluates, which gives the run
   *   function.
   */
  static #stepperOf(topLevel, fresh) {
    const item = (topLevel.params.length === 2)
      ? topLevel.params[1].name
      : null;
    const names = Object.entries(VatMains.#STEPPER_NAMES)
      .map(([key, name]) => [key, name, fresh(name)]);
    /** @type {StepperNames} */
    const n     = /** @type {*} */ (Object.fromEntries(
      names.map(([key, , name]) => [key, name])));

    // The template, as parsed once with the base names, unless the program
    // uses one of them.
    const parsed = names.every(([, name, freshName]) => (name === freshName))
      ? VatMains.#STEPPER_PARSED[(item === null) ? 0 : 1]
      : VatMains.#stepperParsedOf(n, item !== null);

    const firstStep = VatMains.#fnOf([],
      VatMains.#stepsOf(/** @type {Block} */ (topLevel.expr), n.next),
      topLevel.span);
    const block = FlanAst.rewritten(parsed, (node, walk) => {
      if ((node.kind === 'varRef') && (node.name === n.first)) {
        return firstStep;
      } else if (node.kind === 'function') {
        // The run's start's parameter is the program's own name for the
        // value it runs against.
        const params = ((item !== null) && (node.params.length === 1)
            && (node.params[0].name === n.item))
          ? [{ ...node.params[0], name: item }]
          : node.params;

        return VatMains.#fnOf(params, /** @type {*} */ (walk(node.expr)),
          null, (params[0]?.name === n.value)
            ? VatMains.#EMIT_IOTA_NAME
            : null);
      }

      return null;
    });

    return block;
  }

  /**
   * Parses the template of a top-level program's init function (see {@link
   * #stepperOf}), with the given names, its spans dropped: where the run's
   * first step goes, the variable named `n.first`.
   *
   * @param {StepperNames} n The names.
   * @param {boolean} hasItem Whether the program runs against a value.
   * @returns {Block} The parsed template.
   */
  static #stepperParsedOf(n, hasItem) {
    return FlanAst.withoutSpans(
      FlanParser.parseBlock(VatMains.#stepperTextOf(n, hasItem)));
  }

  /**
   * Makes the text of the template of a top-level program's init function
   * (see {@link #stepperParsedOf}).
   *
   * @param {StepperNames} n The names.
   * @param {boolean} hasItem Whether the program runs against a value.
   * @returns {string} The text.
   */
  static #stepperTextOf(n, hasItem) {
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
      fn (${hasItem ? n.item : ''}) {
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

    return hasItem
      ? `
        const ${s} = ${startText}
        let ?${r}
        => fn (...${n.args}) {
          if (${id(n.args)}.length != 0) {
            ${r} = ${s}(...${id(n.args)})
          }
          => ?(if (${r}?) { => ?${r}() })
        }`
      : `
        const ${s} = ${startText}
        let ?${r}
        let ${id(n.started)} = false
        => fn (...${n.args}) {
          if ((${id(n.args)}.length != 0) || !${id(n.started)}) {
            ${id(n.started)} = true
            ${r} = ${s}(...${id(n.args)})
          }
          => ?(if (${r}?) { => ?${r}() })
        }`;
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

    const restStep = VatMains.#fnOf([],
      Block.of(VatMains.#stepStatementsOf(rest, result, next), null, null),
      null);

    return [first, VarSet.of(next, restStep)];
  }

  /**
   * Makes an anonymous function of a top-level program's state machine (see
   * {@link #stepperOf}), not one the program wrote: system-made, so that
   * each function it makes takes its `iota` from the vat's system-made
   * sequence, and none of the program's sequence numbers: the `iota`s and
   * objects the program makes are numbered as they are when it runs as
   * written (as `fvi` runs it).
   *
   * @param {ReadonlyArray<*>} params The parameters.
   * @param {FlanExpression} expr The expression a call evaluates.
   * @param {FunctionNode['span']} span The span, or `null` for none.
   * @param {?string} [iotaName] The name of the `iota`s the function makes:
   *   `null` (the default) for none, or {@link #EMIT_IOTA_NAME} for the emit
   *   function.
   * @returns {FunctionNode} The function.
   */
  static #fnOf(params, expr, span, iotaName = null) {
    return FunctionNode.asSystemMade(
      FunctionNode.of(null, params, expr, span, null, true), iotaName);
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
      [...block.vars], [...block.funcs], true);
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
      // By item, so that a long run of holes (in a literal) is one step.
      const items = value.items();

      while (items.next()) {
        const element = items.element;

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
