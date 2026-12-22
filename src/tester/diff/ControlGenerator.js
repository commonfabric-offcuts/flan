import { BaseGenerator } from './BaseGenerator.js';
import { ControlProgram } from './ControlProgram.js';
import { CorpusItem } from './CorpusItem.js';

/**
 * Generator of programs of nested control flow, each made by a
 * {@link ControlProgram}: named blocks and `break`, `while` with `break` and
 * `continue`, `try` with every way out of it, `throw`, exits, imports, and the
 * members of the `core:` sources.
 */
export class ControlGenerator extends BaseGenerator {
  /** Constructs an instance. */
  constructor() {
    super('control',
      'programs of nested blocks, loops, `try`s, `throw`s, and imports');
    Object.freeze(this);
  }

  //
  // Instance members
  //

  /** @override */
  _impl_fixed() {
    return ControlGenerator.#FIXED.map((text) =>
      this._prot_item('any', `${text}\n`, CorpusItem.PROGRAM_FORMAT));
  }

  /** @override */
  _impl_seeded(random) {
    return this._prot_item('any', new ControlProgram(random).text(),
      CorpusItem.PROGRAM_FORMAT);
  }

  //
  // Static members
  //

  /** @type {ReadonlyArray<string>} The fixed programs. */
  static #FIXED = Object.freeze([
    '=> block b { break b 1 }',
    '=> (block b { => breaker b }).break(1)',
    '=> try { throw #my.Oops@1 { x: 1 } } catch (e) { => [e.problem, e.stack, e.cause ?? @none] }',
    'try { throw #a@1 {} } finally { stdout.printStr("finally\\n") }',
    'try { throw #a@1 {} } catch (e) { throw { #b@1 {}, cause: e } }',
    'throw 1',
    'throw #core.problem.DivisionByZero@1 {}',
    'stdout.printStr("a"); intrinsics.exit.break(3)',
    'try { intrinsics.exit.break(3) } finally { stdout.printStr("finally\\n") }',
    'intrinsics.exit.break(256)',
    'break',
    'continue',
    'while (1) { break }',
    'import { nope } from core:dataFormats\n=> nope',
    'import { json } from core:nope\n=> json',
    'void; import { json } from core:dataFormats'
  ]);

  static {
    Object.freeze(this);
  }
}
