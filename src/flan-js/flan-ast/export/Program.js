import { FabricPickle } from '@this/data-model';
import { FlanArgError } from '@this/error';

import { AstPayload } from '#p/AstPayload';
import { OwnlessFunctions } from '#p/OwnlessFunctions';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */

/** @typedef {import('#x/Call').FlanExpression} FlanExpression */
/** @typedef {import('#x/Import').Import} Import */

/**
 * A program, per the manual's Flan page: what a parse of a whole program
 * gives, the root of its tree and never inside one. It has the program's
 * imports, and its body, the expression the program evaluates: the block a
 * `flan` program is (or, for `flan --eval`, possibly a lone expression),
 * or the function a top-level program, as `fvi` runs one, is. The imports
 * bind their names around the body, each as a `const` would, `const <name>
 * = <source>[@<key>]`, found once, when the program is prepared; the body
 * is a scope inside theirs. Which sources there are, and what each binds,
 * is up to whatever prepares the program; a source or a key it does not
 * have is an error then, before anything is evaluated. A program is not an
 * expression: nothing evaluates to one. Make one with {@link Program.of}.
 *
 * A program may carry its file's doc comment's text, its `doc` (see the
 * manual's Flan page), which the parser keeps only when asked to.
 *
 * As a value, it is the pickle `core.flan.ast.Program@1 { imports, body,
 * doc? }`, `imports` only if not empty and `doc`, a `string`, only if it has
 * one (see the manual's page on Flan AST types).
 */
export class Program extends FabricPickle {
  /** @type {?FlanSpan} The span, or `null` for none. */
  #span;

  /** @type {ReadonlyArray<Import>} The imports, in order. */
  #imports;

  /** @type {FlanExpression} The body. */
  #body;

  /** @type {?string} The doc comment's text, or `null` for none. */
  #doc;

  /**
   * Constructs an instance. Use {@link Program.of} (or `FlanParser`) rather
   * than calling this directly.
   *
   * @param {Array<Import>} imports The imports, in order, possibly none. No
   *   name may be bound by two of them.
   * @param {FlanExpression} body The body, an expression.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {?string} [doc] The file's doc comment's text, or `null` (the
   *   default) for none.
   */
  constructor(imports, body, span = null, doc = null) {
    if (!Array.isArray(imports)
        || !imports.every((i) => i?.kind === 'import')) {
      throw FlanArgError.mustBe('imports', 'Array<Import>');
    } else if (!AstPayload.isExpression(body)) {
      throw FlanArgError.mustBe('body', AstPayload.EXPRESSION_TYPES);
    } else if ((doc !== null) && (typeof doc !== 'string')) {
      throw FlanArgError.mustBe('doc', 'string|null');
    }

    const names = new Set();

    for (const name of Program.declaredNamesOf(imports)) {
      if (names.has(name)) {
        throw FlanArgError.mustBe('imports',
          'without two declarations of one name');
      }
      names.add(name);
    }

    const theImports = Object.freeze([...imports]);
    const theSpan    = AstPayload.spanOf(span);

    /** @type {Array<[string, *]>} */
    const fields = [];

    if (theImports.length !== 0) {
      fields.push(['imports', AstPayload.array(theImports)]);
    }

    fields.push(['body', body]);

    if (doc !== null) {
      fields.push(['doc', AstPayload.string(doc)]);
    }

    super(Program.TAG, AstPayload.payload(fields, theSpan));

    this.#imports = theImports;
    this.#body    = body;
    this.#doc     = doc;
    this.#span    = theSpan;

    if (body.kind === 'function') {
      // A top-level program's function, whose parameters its run binds,
      // binds no name of its own.
      OwnlessFunctions.note(/** @type {*} */ (body));
    }
  }

  //
  // Instance members
  //

  /** @returns {FlanExpression} The body. */
  get body() {
    return this.#body;
  }

  /** @returns {?string} The file's doc comment's text, or `null` for none. */
  get doc() {
    return this.#doc;
  }

  /** @returns {ReadonlyArray<Import>} The imports, in order. */
  get imports() {
    return this.#imports;
  }

  /**
   * @returns {ReadonlyArray<string>} The names the imports bind, in order.
   * A namespace import's name is not among them, since nothing binds it (each
   * of its references is a binding of its own).
   */
  get importedNames() {
    return this.#imports.flatMap((i) => i.bindings.map((b) => b.name));
  }

  /** @returns {'program'} The kind of node this is. */
  get kind() {
    return 'program';
  }

  /** @returns {?FlanSpan} The span, or `null` for none. */
  get span() {
    return this.#span;
  }

  //
  // Static members
  //

  /** @type {import('@this/data-model').FabricSymbol} The tag. */
  static TAG = AstPayload.tag('Program');

  /**
   * Gets every name some imports declare: each name a binding binds, and
   * each namespace import's name.
   *
   * @param {ReadonlyArray<Import>} imports The imports.
   * @returns {Array<string>} The names, in order.
   */
  static declaredNamesOf(imports) {
    return imports.flatMap((i) => [
      ...((i.namespace === null) ? [] : [i.namespace]),
      ...i.bindings.map((b) => b.name)
    ]);
  }

  /**
   * Makes a pickle.
   *
   * @param {Array<Import>} imports The imports, in order, possibly none.
   * @param {FlanExpression} body The body, an expression.
   * @param {?FlanSpan} [span] The span, or `null` (the default) for none.
   * @param {?string} [doc] The file's doc comment's text, or `null` (the
   *   default) for none.
   * @returns {Program} The instance.
   */
  static of(imports, body, span = null, doc = null) {
    return new Program(imports, body, span, doc);
  }

  static {
    Object.freeze(this);
  }
}
