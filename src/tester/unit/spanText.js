/**
 * Runs a function which evaluates Flan source text, and rewrites a runtime
 * error from it which carries a span (see the manual's page on Flan AST
 * types) to say, in its message, what text the span covers: the message
 * becomes `` `<covered text>`: <catalog message> ``. An error of the same
 * class is thrown in its place, with the original as its `cause`. Other
 * errors, and errors with no span, are thrown as they are. This is for unit
 * tests that check where in a program an error arose, by its text.
 *
 * @template T
 * @param {*} source The source text the function evaluates; if it is not a
 *   string (a source given as chunks, say), errors are thrown as they are.
 * @param {() => T} fn The function.
 * @returns {T} What the function returns.
 */
export function spanText(source, fn) {
  try {
    return fn();
  } catch (e) {
    const error = /** @type {*} */ (e);
    const span  = error?.span;

    if ((typeof source !== 'string') || (span === null)
        || (span === undefined)
        || (typeof error.catalogMessage !== 'string')) {
      throw error;
    }

    const covered = [...source]
      .slice(span.start, span.start + span.length).join('');

    throw new error.constructor(`\`${covered}\`: ${error.catalogMessage}`,
      { cause: error });
  }
}

/**
 * Wraps a prepared expression or program (`FlanRuntime.prepareExpression()`
 * or `prepareStatementSequence()`) so that what evaluating it throws is
 * rewritten as {@link spanText} rewrites it.
 *
 * @template {object} T
 * @param {*} source The source text the expression or program was parsed
 *   from (see {@link spanText}).
 * @param {T} prepared The prepared expression or program.
 * @returns {T} The same methods (`evaluate()`, `evaluateElseNull()`, or
 *   `results()`), with errors rewritten.
 */
export function withSpanText(source, prepared) {
  const it = /** @type {*} */ (prepared);

  return /** @type {T} */ (Object.freeze({
    evaluate: (/** @type {*} */ env) =>
      spanText(source, () => it.evaluate(env)),
    evaluateElseNull: (/** @type {*} */ env) =>
      spanText(source, () => it.evaluateElseNull(env)),
    *results(/** @type {*} */ env) {
      const results = it.results(env);

      for (;;) {
        const { done, value } = spanText(source, () => results.next());

        if (done) {
          return;
        }

        yield value;
      }
    }
  }));
}
