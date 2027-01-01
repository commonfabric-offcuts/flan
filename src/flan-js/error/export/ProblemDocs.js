import { ProblemCatalog } from '#x/ProblemCatalog';

/**
 * @typedef {{ doc: string, forms?: Array<Record<string, *>> }} ProblemDoc
 * A problem's documentation: a description of when it is raised, as
 * Markdown for the manual (its links relative to the manual's errors page),
 * and, for a problem whose message has more than one shape, the facts which
 * show each shape (see {@link ProblemDocs.templatesOf}).
 */

/**
 * The documentation of the problems in {@link ProblemCatalog}, from which the
 * site makes the entries of the manual's catalog of runtime errors, on the page
 * `docs/flan/errors.md` (by the tester's `site/ErrorCatalog.js`). The
 * docs lint checks the links and the examples in it. Nothing at run time loads
 * this module: the package's entry point does not export it.
 */
export class ProblemDocs {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {string} What begins a placeholder fact's text. */
  static #META_START = 'ZQ';

  /** @type {string} What ends a placeholder fact's text. */
  static #META_END = 'QZ';

  /** @type {ReadonlyMap<string, ProblemDoc>} The docs, by problem name. */
  static #DOCS = ProblemDocs.#makeDocs();

  /**
   * Gets a problem's description.
   *
   * @param {string} name The problem's name.
   * @returns {?string} The description, or `null` if there is none.
   */
  static docOf(name) {
    return ProblemDocs.#DOCS.get(name)?.doc ?? null;
  }

  /**
   * Gets the names of the problems documented here, in order by name.
   *
   * @returns {Array<string>} The names.
   */
  static names() {
    return [...ProblemDocs.#DOCS.keys()].sort();
  }

  /**
   * Gets a problem's message templates: its message rendered with a
   * placeholder, `<field>`, for each field, once for each of the problem's
   * forms (the facts which show a shape of its message, over the
   * placeholders), or once if it has none.
   *
   * @param {string} name The problem's name.
   * @returns {Array<string>} The templates, without duplicates.
   */
  static templatesOf(name) {
    const fields = ProblemCatalog.fieldsOf(name) ?? [];
    const meta   = (f) => ProblemDocs.#meta(f);

    /** @type {Record<string, *>} */
    const base = {};

    for (const { name: field, kind } of fields) {
      if ((kind === 'symbols') || (kind === 'strings')) {
        base[field] = [meta(field)];
      } else if (kind === 'boolean') {
        base[field] = false;
      } else {
        base[field] = meta(field);
      }
    }

    const forms  = ProblemDocs.#DOCS.get(name)?.forms ?? [{}];
    const result = [];
    const metaRx = new RegExp(
      `${ProblemDocs.#META_START}([A-Za-z0-9]+)${ProblemDocs.#META_END}`, 'gi');

    // A message may change a placeholder's case (a format's name is written
    // in capitals), so it is matched to its field without regard to case.
    const fieldOf = (text) => fields.find(
      (f) => f.name.toLowerCase() === text.toLowerCase())?.name ?? text;

    for (const form of forms) {
      const text = ProblemCatalog.templateTextOf(name, { ...base, ...form });

      if (text !== null) {
        result.push(text.replaceAll(metaRx, (whole_unused, f) => `<${fieldOf(f)}>`));
      }
    }

    return [...new Set(result)];
  }

  /**
   * Makes the placeholder fact for a field.
   *
   * @param {string} field The field's name.
   * @returns {string} The placeholder.
   */
  static #meta(field) {
    return `${ProblemDocs.#META_START}${field}${ProblemDocs.#META_END}`;
  }

  /**
   * Makes the docs.
   *
   * @returns {ReadonlyMap<string, ProblemDoc>} The docs, by problem name.
   */
  static #makeDocs() {
    const META = (f) => ProblemDocs.#meta(f);

    /** @type {Array<[string, ProblemDoc]>} */
    const entries = [
      ['ArgCount', {
        doc:
          'A call of a '
          + '[function](../../src/flan-system/skeletons/core/base/Function.flan) '
          + 'with the wrong number of arguments. _name_ is the function\'s '
          + 'name, and the rest is as for a method: `` Function `f` takes 0 '
          + 'arguments; got 1. `` For a function with no name (one a function '
          + 'expression made without one), it is `Function takes ...`, with '
          + 'no name. For a function with a rest argument, called with fewer '
          + 'arguments than it requires, it is ``Function `<name>` takes at '
          + 'least <least> argument(s); got <actual>.`` For one with optional '
          + 'arguments and no rest argument, it is ``Function `<name>` takes '
          + '<least> or <most> arguments; got <actual>.`` when it declares '
          + 'one optional argument, and <code>... takes <i>least</i> through '
          + '<i>most</i> arguments ...</code> when it declares more, as `` '
          + 'Function `f` takes 1 through 3 arguments; got 4. ``',
        forms: [
          { max: null },
          { max: META('min') },
          { min: 1n, max: 2n },
          { min: 1n, max: 3n },
          { callee: 'function', max: META('min') }
        ]
      }],

      ['ArgHasHole', {
        doc:
          'An array argument with a hole where the method takes only '
          + 'elements, as the run an array\'s `.locateSeq()` and its kin look '
          + 'for: `[1, 2].locateSeq([1, hole])` is `` Argument 1 of '
          + '`.locateSeq()` must not have holes; index 1 is a hole. ``'
      }],

      ['ArgNegative', {
        doc:
          'A method argument which is a count, of an `int` less than 0. '
          + '_value_ is the argument in plain decimal: '
          + '`intrinsics.emptyArray(-1)` is `` Argument 1 of `.emptyArray()` '
          + 'must not be negative; got `-1`. ``'
      }],

      ['ArgNotWellFormed', {
        doc:
          'A method argument of the right class which is not well-formed as '
          + 'what the method takes, where what is wrong with it is a sentence '
          + 'of its own, _why_. The palettes and colors of '
          + '[`core:tty`](../../src/flan-system/core/tty.flan) are such '
          + 'arguments: `modeOf("nope")` is `` Argument 1 of `modeOf()` must '
          + 'be a color: Invalid color: `"nope"` is not a standard color name, '
          + 'an `xterm<N>` index, or an RGB value (`#` and three or six hex '
          + 'digits). ``, and `overlayPalette({}, { bogus: {} })` is `` '
          + 'Argument 2 of `overlayPalette()` must be a palette record: '
          + 'Unknown span kind: `bogus`. ``'
      }],

      ['ArgOutOfRange', {
        doc:
          'A method argument which is an `int` outside the range the method '
          + 'takes. _value_ is the argument in plain decimal: '
          + '`exit.break(256)`, whose status is from 0 to 255, is `` Argument '
          + '1 of `.break()` must be from 0 to 255; got `256`. ``, and so is a '
          + 'byte to search a `blob` for: `#0x[01].locate(256)` is `` Argument '
          + '1 of `.locate()` must be from 0 to 255; got `256`. ``'
      }],

      ['ArgWrongClass', {
        doc:
          'A method argument of a class the method does not take. _index_ '
          + 'is the argument\'s position, counting from 1. `.hash()` takes a '
          + '`Symbol`, so `.hash("fid1")` is `` Argument 1 of `.hash()` must '
          + 'be a `Symbol`; got a value of class `String`. `` An element of a '
          + 'string is a `Char`, so `"abc".startsWith("a")` is `` Argument 1 '
          + 'of `.startsWith()` must be a `Char`; got a value of class '
          + '`String`. `` (a string to look for goes to `.startsWithSeq()` and '
          + 'its kin). Where an argument may be of more than one class, _expected_ lists them, '
          + 'joined by `or`: a record key given to `.with()` is ``must be a '
          + '`Symbol` or a `String` ``. The stream a data format\'s `write` '
          + 'writes to is such an argument: `json.write(5, x)` is `` Argument '
          + '1 of `.write()` must be an `OutputStream`; got a value of class '
          + '`Int`. ``'
      }],

      ['ArgWrongValue', {
        doc:
          'A method argument of the right class which is not a value the '
          + 'method takes in that place. A built-in function\'s argument '
          + 'errors are worded the same way, the call written as the '
          + 'function\'s, <code><i>name</i>()</code>: a depth given to '
          + '`core:tty`\'s `resolvePalette()` must be one of three symbols, so '
          + '`resolvePalette({}, @none)` is `` Argument 2 of '
          + '`resolvePalette()` must be `@ansi16`, `@xterm256`, or `@rgb`; got '
          + '`@none`. `` An argument which a method or function is to call must '
          + 'be a [callable](../../src/flan-system/skeletons/core/base/Function.flan#callables): '
          + '`[1].forEach(5)` is `` Argument 1 of `.forEach()` must be a value '
          + 'which can be called; got a value of class `Int`. ``'
      }],

      ['ArgsHaveHole', {
        doc:
          'The arguments of a call with an argument spread, made into one '
          + 'array (see [Flan AST types]'
          + '(./ast/CallAst.md#calls-whose-message-is-made-at-run-time)), or a '
          + 'message\'s positional arguments, where that array has a hole, '
          + 'which no argument can be. _index_ is that of the '
          + 'array\'s first hole among all the arguments, in plain decimal: so '
          + '`it.f(...[1, hole * 3])` reports `Arguments must not have holes; '
          + 'index 1 is a hole.`, located at the arguments (here the spread\'s '
          + 'operand, `[1, hole * 3]`), and `it.f(0, ...[1, hole])` reports '
          + 'index 2, located at the argument list, `(0, ...[1, hole])`.'
      }],

      ['ArgsUnpaired', {
        doc:
          'A call of a method which takes its arguments in pairs, the '
          + 'intrinsics object\'s `.record()`, with an odd number of them: '
          + '`intrinsics.record(@a)` is `` Method `.record()` takes an even '
          + 'number of arguments; got 1. `` A method which also takes one '
          + 'argument alone, a record\'s or an array\'s `.with()`, says `takes '
          + 'one argument or an even number of them`, as `` Method `.with()` '
          + 'takes one argument or an even number of them; got 3. ``',
        forms: [{ single: false }, { single: true }]
      }],

      ['ArrayTooLong', {
        doc:
          'An array past the [limit](../limits.md#arrays-blobs-and-integers) '
          + 'on array length. _max_ is the limit.'
      }],

      ['AsTargetNotClass', {
        doc:
          'A coercion whose right-hand side is not a class: `5 as 7`, '
          + '`5 as @float`.'
      }],

      ['AsWrongResult', {
        doc:
          'A coercion whose converting method (a value\'s `op as`, a '
          + 'class\'s `op as from`) answered with a value not an instance of '
          + 'the target.'
      }],

      ['BlobTooLong', {
        doc:
          'A `blob` past the [limit](../limits.md#arrays-blobs-and-integers) '
          + 'on `blob` length. _max_ is the limit.'
      }],

      ['BorderWithoutWidth', {
        doc:
          'A `border` palette entry used without a print option `width` that '
          + 'is a number of columns.'
      }],

      ['BreakerFinished', {
        doc:
          'A call of a '
          + '[breaker](../../src/flan-system/skeletons/core/base/Breaker.flan)\'s '
          + 'method `break` once the `block` which made it has finished. Located at the call. '
          + 'The wording follows only the name the breaker is bound to: for '
          + '`return`\'s, ``Cannot return: its function call has finished.``; '
          + 'for `break`\'s and `continue`\'s, ``Cannot `break`: its loop has '
          + 'finished.`` and ``Cannot `continue`: its loop has finished.`` '
          + '(whatever loop form made them); and for the [exit '
          + 'breaker](../../src/flan-system/skeletons/core/base/Breaker.flan#the-exit-breaker)\'s, '
          + '`exit`, ``Cannot exit: the program has finished.``',
        forms: [
          { breakerName: 'break return' },
          { breakerName: 'break break' },
          { breakerName: 'break continue' },
          { breakerName: 'exit' },
          { breakerName: null }
        ]
      }],

      ['ClassLacksGetter', {
        doc:
          'A getter call on a value whose class has no getter of that _name_: '
          + 'the method <code>get <i>name</i></code> is not one of its '
          + 'methods, reported in words for a getter call. (There is no '
          + 'separate notion of a name being "not a getter at all": a getter '
          + 'exists only as a class\'s method, so `.bogus` and `.length` on an '
          + '`int` are the same error. The same method call written '
          + '<code>."get <i>name</i>"()</code> reports '
          + '[`ClassLacksMethod`](#classlacksmethod) instead.) In this and the '
          + 'method entries, _name_ is shown as [quoting in '
          + 'messages](#quoting-in-messages) states: as an identifier when it '
          + 'is one, and as a string literal otherwise, `."op []"`.'
      }],

      ['ClassLacksMethod', {
        doc:
          'A method call whose _name_ is not a method the value\'s class has. '
          + '(A method exists only as a class\'s method, under its whole name: '
          + 'a method call with the name from a getter call, such as '
          + '`.length()`, is this error, since the class\'s method is `get '
          + 'length`.)'
      }],

      ['ClassNotWritable', {
        doc:
          'Writing an [identity-bearing '
          + 'object](./values.md#identity-bearing-objects), which is '
          + 'not data. _className_ is `Iota` or the class of an object.'
      }],

      ['ColorUnknown', {
        doc:
          'An option naming a color which names none. _subject_ is what the '
          + 'options are of (see [the problems of options and '
          + 'I/O](#the-problems-of-options-and-io)).',
        forms: [{ subject: 'print' }]
      }],

      ['CodeNeeded', {
        doc:
          'A [vat](./vats.md) which has not been given all of the code that '
          + 'something takes: that of its program, for its `init()`; a module, '
          + 'for its [loader\'s '
          + '`exportsOf()`](../../src/flan-system/skeletons/core/base/Loader.flan#exportsof); '
          + 'or what an addition under way still needs, for a program to be added. '
          + '_name_ is that of the [module or '
          + 'directory](./vats.md#giving-a-vat-its-code) which is needed next, '
          + 'and _what_ is what is needed of it, `@kind` or `@module`, as the '
          + 'loader\'s methods return them. Both are absent where there is no '
          + 'program yet.',
        forms: [{ name: null, what: null }, {}]
      }],

      ['CodePointOutOfRange', {
        doc:
          'A `+` or a `-` of a '
          + '[`char`](../../src/flan-system/skeletons/core/base/Char.flan) and '
          + 'an `int` whose result would not be a code point. _value_ is the '
          + 'number which it would be.'
      }],

      ['CommandOptionNeedsValue', {
        doc:
          'A command-line option which takes a value, given none, or given an '
          + 'empty one which it does not take (see '
          + '[`core:options`](../../src/flan-system/core/options.flan#problems)). '
          + '_option_ is the option as the argument spells it; _needs_ is what '
          + 'it takes, as its description words it (`a path`).'
      }],

      ['CommandOptionNotAChoice', {
        doc:
          'A command-line option given a value which is not one of its '
          + '_choices_ (see '
          + '[`core:options`](../../src/flan-system/core/options.flan#problems)). '
          + '_value_ is the value given.',
        forms: [
          { choices: ['ZQchoiceQZ'] },
          { choices: ['ZQchoice1QZ', 'ZQchoice2QZ'] },
          { choices: ['ZQchoice1QZ', 'ZQchoice2QZ', 'ZQchoice3QZ'] }
        ]
      }],

      ['CommandOptionRepeated', {
        doc:
          'A command-line option given more than once, which its description '
          + 'does not allow (see '
          + '[`core:options`](../../src/flan-system/core/options.flan#problems)).'
      }],

      ['CommandOptionTakesNoValue', {
        doc:
          'A command-line option which takes no value, given one; or one '
          + 'whose value is optional, given a value which is not one of its '
          + '_choices_ (see '
          + '[`core:options`](../../src/flan-system/core/options.flan#problems)).',
        forms: [
          { choices: null },
          { choices: ['ZQchoiceQZ'] },
          { choices: ['ZQchoice1QZ', 'ZQchoice2QZ'] }
        ]
      }],

      ['CommandOptionUnknown', {
        doc:
          'A command-line option word which names no option (see '
          + '[`core:options`](../../src/flan-system/core/options.flan#problems)). '
          + '_arg_ is the word, value and all (`--bogus=1`), or, in a cluster '
          + 'of short options, the one unknown (`-x`).'
      }],

      ['CommandOptionsConflict', {
        doc:
          'Two command-line options given together which the description says '
          + 'conflict (see '
          + '[`core:options`](../../src/flan-system/core/options.flan#problems)), '
          + 'each named by its long name (`--write-to`), or its short name if '
          + 'it has no long one.'
      }],

      ['ComparedTooDeep', {
        doc:
          'A comparison, of either set, the method `op :==:`, `op :<=>:`, '
          + '`op ==`, or `op <=>`, or a method which compares values by '
          + 'equality, such as `.locate()` or `.with()`, on two values whose '
          + 'comparison goes more than 512 levels down, each array, record, '
          + 'pickle, and message a level (a message\'s arguments being an '
          + 'array and a record within it): a '
          + '[limit](../limits.md#nesting-depth) of the language. [Comparisons '
          + 'past the limit](./comparing.md#comparisons-past-the-limit) has which '
          + 'comparisons of deeper values go that far down.'
      }],

      ['ComparedClassesDiffer', {
        doc:
          'An [intra-type '
          + 'comparison](./comparing.md#the-intra-type-comparisons) '
          + '(`==`, `!=`, `<`, `<=`, `>`, `>=`, or `<=>`, which call the '
          + 'intrinsics object\'s methods of those names with `infix ` before '
          + 'them, or the method `op ==` or `op <=>` of a value) of two values '
          + 'of different types, the first value\'s (the method\'s '
          + 'receiver\'s) class named first: those compare only two values of '
          + 'one type. So `1 == 1.0` reports `` Cannot compare a value of '
          + 'class `Int` with one of class `Float`. `` Only the two values '
          + 'compared, or the values of two `quant`s of one unit, can be of '
          + 'different types this way: the parts of arrays, records, pickles, '
          + 'and messages are '
          + 'compared as the inter-type comparisons compare them, so `[1, "x"] '
          + '== [2, 5]` is `false`. (The inter-type comparisons compare values '
          + 'of any two types.) The method `op :<=>:` reports the same for an '
          + 'argument which is not of the receiver\'s type: `(1)."op '
          + ':<=>:"(1.)`. (The ordering comparisons order values of any two '
          + 'types.)'
      }],

      ['ComparedUnitsDiffer', {
        doc:
          'An intra-type comparison of two '
          + '[`quant`](../../src/flan-system/skeletons/core/base/Quant.flan)s '
          + 'whose units differ, the first '
          + 'value\'s unit named first. So `#quant(m: 1.0) == #quant(s: 1.0)` '
          + 'reports ``Cannot compare quants of different units: `m`, `s`.`` '
          + 'Two of one unit whose values are an `int` and a `float` report '
          + '[`ComparedClassesDiffer`](#comparedclassesdiffer) for those values.'
      }],

      ['DefinitionNotEvaluated', {
        doc:
          'A class statement\'s `extends` which uses the name of a function '
          + 'or class statement of its run which comes at or after it: a '
          + 'run\'s definitions are evaluated in order (see '
          + '[subclasses](./classes.md#subclasses)). _reference_ is the name '
          + 'as the message shows it.'
      }],

      ['DivisionByZero', {
        doc:
          'The arithmetic operator `/` or `%`, or the method `op /` or `op '
          + '%`, of an `int` with a divisor of zero: `1 / 0`.'
      }],

      ['EndedByController', {
        doc:
          'A [vat](./vats.md) ended by its controller: by a call of '
          + 'its `end()`, or because the vat which made it ended, or by an '
          + '[interactive session](../tools/flan.md#checkpoints), one of '
          + 'whose entries failed in the middle of a call of it. It is seen '
          + 'as a vat\'s `endReason`, and as the cause of a `VatEnded` '
          + 'error.'
      }],

      ['EndedByInterrupt', {
        doc:
          'A [vat](./vats.md) which `Ctrl-C` stopped in the middle of a call '
          + 'of it, its `init()` included, in an [interactive '
          + 'session](../tools/flan.md#checkpoints), the one place where a '
          + 'program outlives an interrupt. A vat which ends because the one '
          + 'which made it did has the problem '
          + '[`EndedByController`](#endedbycontroller) instead. It is seen as '
          + 'that one is.'
      }],

      ['EngineFailure', {
        doc:
          'An error the engine raised, not the language (in JS, a '
          + '`RangeError` such as a stack overflow), in the program of a '
          + '[vat](./vats.md): it ends that vat, no `catch` or '
          + '`finally` in it running on the way (see [errors which end the '
          + 'run](#errors-which-end-the-run)). It is seen as the cause of a '
          + '`VatEnded` error, in the vat that called it, where a `catch` can '
          + 'catch that error; '
          + '[`fvi`](../tools/fvi.md#errors-and-exit-status) and '
          + '[`flan`](../tools/flan.md#errors-and-exit-status) report it '
          + 'as the failure of the program they run, whether it arose in '
          + 'parsing the program, its arguments, or its input, in evaluating '
          + 'the program, or in writing its value or its AST. _kind_ is '
          + '`@stackOverflow` for a stack overflow (the program\'s recursion '
          + 'too deep, say), and `@other` for any other failure, whose '
          + '_message_ is the engine\'s own account of it. Unlike the other '
          + 'texts on this page, these are not part of the specification: no '
          + 'particular wording is promised, nor any detail of the problem, '
          + 'and either may differ between implementations, engines, and '
          + 'versions.',
        forms: [{ kind: 'stackOverflow' }, {}]
      }],

      ['Exited', {
        doc:
          'A [vat](./vats.md)\'s program calling `exit`, which ends '
          + 'that vat. It is seen only as the cause of a `VatEnded` error, '
          + 'in the vat that called it.'
      }],

      ['ExportNoModule', {
        doc:
          'An [export of a module](./imports.md#exporting-a-module) which '
          + 'cannot be: there is no such module in the one which exports it. '
          + 'It is found as code is [loaded](./imports.md#how-modules-are-loaded), '
          + 'before any of it is evaluated. _module_ is the module\'s whole '
          + 'name, and _why_ says why it cannot be. _span_ is that of the '
          + 'export in the program or module which has it.'
      }],

      ['FileOpenFailed', {
        doc:
          'A file the [file '
          + 'system](../../src/flan-system/skeletons/core/base/FileSystem.flan) '
          + 'cannot open. '
          + '_why_ is the host\'s error code (`ENOENT`, say), absent when the '
          + 'host gave none; it is `EILSEQ` for a path with an unpaired '
          + 'surrogate, `EINVAL` for any other with a NUL in it, `ENOENT` for '
          + 'an empty one, '
          + '`EACCES` for one past the limit of a [limited file '
          + 'system](../../src/flan-system/skeletons/core/base/FileSystem.flan#limited-file-systems), '
          + 'and `EROFS` for one to write by a file system which is '
          + 'read-only.',
        forms: [{}, { why: null }]
      }],

      ['FileStatFailed', {
        doc:
          'A path of which the [file '
          + 'system](../../src/flan-system/skeletons/core/base/FileSystem.flan) '
          + 'cannot tell what is there, or at which it finds no directory. '
          + '_why_ is as for [`FileOpenFailed`](#fileopenfailed).',
        forms: [{}, { why: null }]
      }],

      ['Fvj1PayloadInvalid', {
        doc:
          'Writing as FVJ1 a pickle whose tag is one of the [standard pickle '
          + 'tags](./standard-pickle-tags.md), and whose payload '
          + 'is not one the tag takes. _detail_ is the [payload '
          + 'problem](#payload-problems), as the message reads it.'
      }],

      ['Fvj1QuantUnitUnsupported', {
        doc:
          'Writing as FVJ1 a `quant` whose unit is not one of the standard '
          + 'quant units. _units_ lists those.',
        forms: [
          { units: ['epochNsec', 'epochDay', 'durationNsec', 'durationDay'] }
        ]
      }],

      ['Fvj1QuantValueNotInt', {
        doc:
          'Writing as FVJ1 a `quant` under one of the standard quant units '
          + 'whose value is a `float`.'
      }],

      ['Fvj1TagIsQuantForm', {
        doc:
          'Writing as FVJ1 a pickle whose tag is FVJ1\'s tag of one of the '
          + '[standard quant '
          + 'units](../../src/flan-system/skeletons/core/base/Quant.flan#overview-and-semantics) '
          + '(`EpochNsec@1`, `EpochDay@1`, `DurationNsec@1`, and '
          + '`DurationDay@1`), which reads back as a `quant`. _unit_ is the '
          + 'unit whose tag it is.'
      }],

      ['Fvj1TagIsStandardType', {
        doc:
          'Writing as FVJ1 a pickle whose tag is one of the standard types '
          + 'that stand for another type there (`BigInt@1`, `Bytes@1`, '
          + '`Hash@1`, `Message@1`, `SpecialNumber@1`, `Symbol@1`, and '
          + '`Undefined@1`), which read back as a value of that type.'
      }],

      ['GivenFunctionResult', {
        doc:
          'A result of the function given to a method or function (such as '
          + '`core:guards`\' `from()`), which is not what it needs of it. For '
          + 'a method, located at the method\'s call; for `from()`, located '
          + 'where the guard is used (at `.accepts()`, `.assertAccepts()`, or '
          + 'the guarded call, result guard, declaration, assignment, or guard '
          + 'check). '
          + '_what_ is `` `void` ``, ``a value of class `<class>` ``, or an '
          + 'out-of-range `int` in plain decimal. A '
          + 'string\'s and a `blob`\'s `.map()` need an element of their own: '
          + '`"ab".map(fn (-, -) => 1)` is `` The result of the function given '
          + 'to `.map()` must be a `Char`; got a value of '
          + 'class `Int`. ``, and `#0x[01].map(fn (-, -) => 256)` is `` The '
          + 'result of the function given to `.map()` must be an `int` from 0 '
          + 'to 255; got `256`. `` (A record\'s and an array\'s `.map()` take '
          + 'any result, `void` included.) A `.filter()` or `from()` predicate '
          + 'needs a `Boolean`: `[1].filter(fn (-, -) => 1)` is `` The result '
          + 'of the function given to `.filter()` must be a `Boolean`; got a '
          + 'value of class `Int`. ``',
        forms: [{}, { callee: 'function' }]
      }],

      ['HashAlgorithmUnknown', {
        doc:
          'The argument of `.hash()` is a symbol whose string names no '
          + 'algorithm Flan defines. _name_ is that string, not the symbol\'s '
          + 'syntax: `.hash(@md5)` reports `` Unknown hash algorithm: `md5`. '
          + '``'
      }],

      ['IndexNotInt', {
        doc:
          'A bracket form on an array, string, or `blob` whose key is not an '
          + '`int`.'
      }],

      ['ImportNoName', {
        doc:
          'An [import](./imports.md#imports) of a name its source does not '
          + 'bind, found when the program is prepared, before any of it is '
          + 'evaluated. _name_ is the source\'s binding\'s name, as the '
          + 'import writes it before any renaming. _span_, present where '
          + '[`vats.make()`](../../src/flan-system/skeletons/core/base/Vats.flan#make) '
          + 'raises it, is the import\'s span in the program the vat is made '
          + 'of.'
      }],

      ['ImportNoModule', {
        doc:
          'An [import](./imports.md#modules) from a module which cannot be '
          + 'loaded, such as one which is not there, or is private. It is '
          + 'found as code is [loaded](./imports.md#how-modules-are-loaded), '
          + 'before any of it is evaluated. _source_ is the source as the '
          + 'import writes it; _module_, the module\'s whole name, absent if '
          + 'the program can have no modules; and _why_ says why it cannot be. '
          + '_span_ is the import\'s, in the program or module which has it.',
        forms: [{}, { module: null }]
      }],

      ['ImportNoNamespaceName', {
        doc:
          'A reference to a namespace [import](./imports.md#imports)\'s '
          + 'binding of a name its source does not bind, found when the '
          + 'program is prepared, before any of it is evaluated. _reference_ '
          + 'is the reference, <code><i>namespace</i>.<i>name</i></code>, each '
          + 'part a string literal if it is not an identifier (see [quoting in '
          + 'messages](#quoting-in-messages)), and _name_ is the source\'s '
          + 'binding\'s name, as the reference writes it. Located at the first '
          + 'such reference. _span_, present where '
          + '[`vats.make()`](../../src/flan-system/skeletons/core/base/Vats.flan#make) '
          + 'raises it, is that reference\'s span in the program the vat is '
          + 'made of.'
      }],

      ['ImportNoSource', {
        doc:
          'An [import](./imports.md#imports) from a source which the context '
          + 'the program is prepared in does not offer (see [import '
          + 'sources](./imports.md)): one no context has, or one '
          + 'this one leaves out, such as `sys:` in a user program. '
          + '_span_, present where '
          + '[`vats.make()`](../../src/flan-system/skeletons/core/base/Vats.flan#make) '
          + 'raises it, is the import\'s span in the program the vat is made '
          + 'of.'
      }],

      ['IntTooLarge', {
        doc:
          'An arithmetic operator, or its method, whose result\'s magnitude '
          + 'has more bits than an `int` can (see '
          + '[limits](../limits.md#arrays-blobs-and-integers)), as a literal too '
          + 'large is a syntax error with the same text.'
      }],

      ['JsonFloatNotWritable', {
        doc:
          'Writing as JSON a float which is `nan`, `infinity`, or '
          + '`-infinity`, which JSON has no number for. _text_ is the float as '
          + 'Flan writes it.'
      }],

      ['JsonHolesNotWritable', {
        doc:
          'Writing as JSON an array with holes, which JSON has no form for.'
      }],

      ['KeywordMissing', {
        doc:
          'A call of a function without a required keyword argument the '
          + 'function declares (`Function requires ...` for a function with '
          + 'no name). Located at the call.',
        forms: [{}, { callee: 'function' }]
      }],

      ['KeywordUnknown', {
        doc:
          'A call with [keyword arguments](./functions.md#keyword-arguments) '
          + 'which its callee does not take: a '
          + '[function](../../src/flan-system/skeletons/core/base/Function.flan) '
          + 'a program makes, which does not declare them and has no keyword '
          + 'rest argument, or a built-in function or method (`op new` among '
          + 'them) which does not take them (`Function does not take ...` for a '
          + 'function with no name). _keys_ are every keyword of the call '
          + 'which the callee does not take, not only the first, in the order '
          + 'of a '
          + '[record](../../src/flan-system/skeletons/core/base/Record.flan#what-the-methods-share)\'s '
          + 'keys (that of their names\' code points), whatever order the '
          + 'call writes them in, and whether or not its message is [made at '
          + 'run time](./ast/CallAst.md#calls-whose-message-is-made-at-run-time): '
          + 'of a function `f` which takes none, `f(k: 1, j: 2)` and '
          + '`f(...[], k: 1, j: 2)` are each ``Function `f` does not take the '
          + 'keyword arguments `j` and `k`.``, and three keywords are listed as `` '
          + '`a`, `j`, and `k` ``. Located at the call.',
        forms: [{}, { callee: 'function' }, { keys: ['j', 'k'] }]
      }],

      ['MarkLimitExceeded', {
        doc:
          'A read of a '
          + '[`RewindableInputStream`](../../src/flan-system/skeletons/core/base/RewindableInputStream.flan) '
          + 'that would look past an active '
          + '[`StreamMark`](../../src/flan-system/skeletons/core/base/StreamMark.flan)\'s '
          + '`maxBytes` limit (_limit_). Live marks stay intact and rewindable.'
      }],

      ['MarkReleased', {
        doc:
          '[`.rewind()`](../../src/flan-system/skeletons/core/base/StreamMark.flan#rewind) '
          + 'on a '
          + '[`StreamMark`](../../src/flan-system/skeletons/core/base/StreamMark.flan) '
          + 'that has already been released or invalidated by rewinding to an '
          + 'earlier mark.'
      }],

      ['MethodNotOverridable', {
        doc:
          'A class which defines a method, or a static method (for which '
          + '_static_ is `true`), that a class over it (_superclassName_) '
          + 'declares [`final`](./classes.md#final-methods): found as the '
          + 'class is made. Located at the class.',
        forms: [{}, { static: true }]
      }],

      ['MethodResult', {
        doc:
          'A result of a protocol method (such as a custom guard\'s '
          + '`.accepts()` called by a built-in guard from '
          + '[`core:guards`](../../src/flan-system/skeletons/core/guards.flan)), '
          + 'which is not what the protocol requires. _actual_ is `` `void` `` '
          + 'or ``a value of class `<class>` ``. Located where the guard is '
          + 'used (at `.accepts()`, `.assertAccepts()`, or the guarded call, '
          + 'result guard, declaration, assignment, or guard check).'
      }],

      ['ModuleNotAddable', {
        doc:
          'Something given by name to a vat\'s '
          + '[loader](../../src/flan-system/skeletons/core/base/Loader.flan) '
          + 'which cannot be added, or not now: there is one of the name '
          + 'already, another is needed first, a module cannot have the name, or '
          + 'a module which is given again does not export the same modules as '
          + 'before. _name_ is the name, and _why_ says why it cannot be.'
      }],

      ['ModuleNotReady', {
        doc:
          'A module of a [vat](./vats.md)\'s whose exports are asked of its '
          + '[loader](../../src/flan-system/skeletons/core/base/Loader.flan#exportsof), '
          + 'and which cannot be evaluated: it, or one which it needs, failed '
          + 'as it was evaluated before, or is being evaluated now. _name_ is '
          + 'that one\'s.'
      }],

      ['MutableGuard', {
        doc:
          'A [guard](./guards.md#names-in-a-guard) whose name refers to a mutable '
          + '[`let`](./declarations.md#let-declarations-and-assignments) '
          + 'variable (in a block, at the top level, or as a class\'s '
          + 'instance or static variable). Found when the program is '
          + 'prepared, before any of it is evaluated. Located at the guard '
          + 'name. _span_, present where '
          + '[`vats.make()`](../../src/flan-system/skeletons/core/base/Vats.flan#make) '
          + 'raises it, is that reference\'s span in the program the vat is '
          + 'made of.'
      }],

      ['NegativeExponent', {
        doc:
          'The arithmetic operator `**`, or the method `op **`, of an `int` '
          + 'with a negative exponent, whose power an `int` cannot hold: `2 ** '
          + '-1`.'
      }],

      ['NotAClass', {
        doc:
          'A [`new`](./expressions.md#construction-new) of a value which is '
          + 'not a '
          + '[class](../../src/flan-system/skeletons/core/base/Class.flan), so '
          + 'has no method `op new`; an '
          + '[`instanceof`](./operators.md#the-instance-test-operator-instanceof) '
          + 'whose right-hand side is not one, so does not answer `op '
          + 'instanceof from`; or a class statement\'s '
          + '`extends` which gives no class (see '
          + '[subclasses](./classes.md#subclasses)): _operator_ is `new`, '
          + '`instanceof`, or `extends`. (The same method calls written `."op '
          + 'new"(...)` and `."op instanceof from"(...)` report this too.)'
      }],

      ['NotAccepted', {
        doc:
          'A guard\'s `assertAccepts()` given an item it does not accept (see '
          + '[classes](../../src/flan-system/skeletons/core/base/Class.flan#the-guard-protocol) '
          + 'and [guards](../../src/flan-system/skeletons/core/guards.flan)): '
          + '_guardName_ is the guard\'s name (for a class, the class\'s '
          + 'name; for an unnamed built-in guard with no `span:`, its neutral '
          + 'kind name); _span_, used when a built-in guard was given a '
          + '`span:` and no `name:`, is rendered in its without-text '
          + '[location '
          + 'form](../../src/flan-system/skeletons/core/errors.flan) '
          + '(`<path>@<start>+<length>`).',
        forms: [
          { span: null },
          { guardName: null, span: { path: META('span') } },
          { guardName: null, span: null }
        ]
      }],

      ['NotGrantedToModule', {
        doc:
          'A variable with no binding in scope, in a '
          + '[module](./imports.md#modules), where the program is granted '
          + 'something of the name: a module is granted nothing. Otherwise, it '
          + 'is as [`UnboundVariable`](#unboundvariable) is.'
      }],

      ['NotAVariable', {
        doc:
          'A [`VarSet`](./ast/VarSetAst.md) whose name is bound to a value (or '
          + 'to `void`), as a `const`, an argument, a catch name, a function\'s '
          + 'name, an import, or the environment (`stdout`, say) binds one, '
          + 'rather than to a '
          + '[`let`](./declarations.md#let-declarations-and-assignments)\'s '
          + 'variable. _reference_ is as for an unbound variable. An optional '
          + '`VarSet` whose expression produces `void`, '
          + 'assigned to a variable not declared optional, is ``Cannot use an '
          + 'expression which produces `void` as the value of a variable not '
          + 'declared with `?`.``'
      }],

      ['NotCallable', {
        doc:
          'A call of a value whose class cannot be called: the method `op ()` '
          + 'is not one of its methods, reported in words for a call. (The '
          + 'same method call written `."op ()"(...)` reports '
          + '[`ClassLacksMethod`](#classlacksmethod) instead.) An argument '
          + 'which a built-in method is to call, as `forEach` calls its '
          + 'function, is [`ArgWrongValue`](#argwrongvalue) if it cannot be '
          + 'called.'
      }],

      ['NotConstructable', {
        doc:
          'A `new` of a class which makes no instances that way (see '
          + '[construction](../../src/flan-system/skeletons/core/base/Class.flan#construction)): '
          + 'an abstract class (`Any`, `Value`, `Object`), a data type\'s '
          + 'class, a class of objects only the system makes, or a metaclass.'
      }],

      ['NotConvertible', {
        doc:
          'The [coercion operator](./operators.md#the-coercion-operator-as) '
          + '`as` (or the intrinsics object\'s method `infix as`), when '
          + 'neither the value\'s method `op as` nor the target class\'s '
          + 'method `op as from` converts the value; and a spread of a value '
          + 'which does not convert to an `array` (or, for a record or keyword '
          + 'spread, a `record`), located at the spread\'s expression (see '
          + '[spreads and `as`](./operators.md#spreads-and-as)). The form '
          + '[`#char(...)`](../../src/flan-system/skeletons/core/base/Char.flan#flan-syntax) '
          + 'converts its argument the same way. An example: ``Cannot '
          + 'convert a value of class `String` to class `Int`.``'
      }],

      ['NotConvertibleExactly', {
        doc:
          'A coercion between `int` and `float` which is not exact: a '
          + '`float` which is not integral, or is `nan` or an infinity, to '
          + '`int`; or an `int` which a `float` does not hold exactly, to '
          + '`float`. A coercion to `char`, by `as` or by the form '
          + '`#char(...)`, of an `int` which is not a code point, or of a '
          + '`string` or a `symbol` which is not one code point, is reported '
          + 'the same way. _why_ says what the value is: `` `1.5` is not '
          + 'integral ``, ``it is 2 code points, not one``. It has the word '
          + '`it` in place of an `int` which does not fit in 64 bits.'
      }],

      ['NotAChildVat', {
        doc:
          'A [vat](./vats.md)\'s `reap()` given a vat which is not '
          + 'one of its `children`: not made by it, or already reaped.'
      }],

      ['NotExtendable', {
        doc:
          'A class statement\'s `extends` which gives a class no class may '
          + 'extend (see [subclasses](./classes.md#subclasses)): one declared '
          + '`final`, a built-in class but `Object`, or a metaclass, which '
          + 'are final; or `Value`, `Any`, `DataFormat`, or `InputStream`, '
          + 'which are sealed (their subclasses are the built-in ones alone), '
          + 'for which _sealed_ is `true`.',
        forms: [{}, { sealed: true }]
      }],

      ['NotHashable', {
        doc:
          '`.hash()` on a value the algorithm is not defined for, as '
          + '`sha256` is defined only for `blob`, and `fid1` only for data: '
          + '_className_ is then the class of the [identity-bearing '
          + 'object](./values.md#identity-bearing-objects) the walk '
          + 'reached, which may be inside the value hashed.'
      }],

      ['NotIndexable', {
        doc:
          'A bracket form on a value whose class does not take one: the '
          + 'method `op []` is not one of its methods, reported in words for '
          + 'the bracket form. (The same method call written `."op []"(key)` '
          + 'reports [`ClassLacksMethod`](#classlacksmethod) instead.)'
      }],

      ['NotSliceable', {
        doc:
          'A [slice '
          + 'form](./expressions.md#getter-calls-method-calls-bracket-forms-and-calls), '
          + 'or a call of the method `op [..]` or `op [..!]`, on a value whose '
          + 'class has no such method (one which is not an array, a string, '
          + 'or a `blob`).'
      }],

      ['NotWellFormed', {
        doc:
          'A syntax error: of the program\'s own text, or raised by a data '
          + 'format a program calls. The message carries its own location. See '
          + '[syntax errors](#syntax-errors).',
        forms: [{}, { path: null }, { line: null }]
      }],

      ['ObjectLacksMethod', {
        doc:
          'When the receiver is an '
          + '[`object`](../../src/flan-system/skeletons/core/base/Object.flan), '
          + 'a method it lacks is reported of the object, by its name (where '
          + 'any other value\'s is reported of its class): `` Cannot get '
          + '`.<name>` of `<objectName>`: it has no such getter. ``, `` '
          + 'Cannot call `.<name>()` on `<objectName>`: it has no such '
          + 'method. ``, `` Cannot index `<objectName>`: it has no method `op '
          + '[]`. ``, and `` Cannot call `<objectName>`: it has no method `op '
          + '()`. `` (a call of an object which is not a function). An object '
          + 'with no name is not named: `` Cannot call an object which has no '
          + 'method `op ()`. ``, and likewise for the others.',
        forms: [
          { form: 'getter' },
          { form: 'method' },
          { form: 'bracket' },
          { form: 'call' },
          { form: 'slice' },
          { form: 'method', objectName: null }
        ]
      }],

      ['ObjectNotReady', {
        doc:
          'A use of an object of a user-defined class before it is '
          + '[ready](./initialization.md#readiness), before `new` returns it: '
          + 'a call of one of its methods (a getter included), or of '
          + '`super.<name>` on it. Or, with _static_ `true`, a use of a '
          + 'user-defined class before it is ready, before its static '
          + 'initialization is complete: a call of one of its static '
          + 'methods, or a read of its private static state from outside its '
          + 'own static code. An object or class whose initialization failed '
          + 'is never ready. Located at the use.',
        forms: [{}, { static: true }]
      }],

      ['OperandClassesDiffer', {
        doc:
          'An [arithmetic operator](./operators.md#arithmetic-operators) '
          + '(`+`, `-`, `*`, `/`, `%`, or `**`, which call the intrinsics '
          + 'object\'s methods of those names with `infix ` before them, and '
          + 'so the first operand\'s method `op +`, `op -`, `op *`, `op /`, '
          + '`op %`, or `op **`) of two values whose classes it does not '
          + 'combine, which are different ones, or are both `Char`. The first '
          + 'operand\'s class is named first: _verb_ is `add`, `subtract`, '
          + '`multiply`, `divide`, `take the remainder of`, or `exponentiate`. '
          + 'A [bitwise operator](./operators.md#bitwise-operators) (`<<`, '
          + '`>>`, `&`, `^`, or `|`) reports the same way, _verb_ being '
          + '`shift` (for `<<` and `>>`), `bitwise-and`, `bitwise-xor`, or '
          + '`bitwise-or`. So `1 + 1.5` reports ``Cannot add a value of class '
          + '`Int` and one of class `Float`.`` A first operand whose class has '
          + 'no such method reports the error of a method call of a method its '
          + 'class does not have: `"a" + 1` reports ``Cannot call `."op +"()` '
          + 'on a value of class `String`.``'
      }],

      ['OptionExcluded', {
        doc:
          'An option used with another it cannot be used with. _other_ is '
          + 'the other option as the message writes it (`layout: @compact`).',
        forms: [{ subject: 'print' }, { subject: 'keyword' }]
      }],

      ['OptionNegative', {
        doc:
          'An option which is a count, given an `int` less than 0.',
        forms: [{ subject: 'print' }, { subject: 'keyword' }]
      }],

      ['OptionNotForFormat', {
        doc:
          'An option which the format in use does not take.',
        forms: [{ subject: 'print' }, { subject: 'keyword' }]
      }],

      ['OptionNotWellFormed', {
        doc:
          'An option of the right class which is not well-formed as what it '
          + 'takes. _why_ is what is wrong: a sentence of its own, or, for a '
          + 'keyword argument, which has no _expected_, a clause such as ``it '
          + 'has no `sep`.``',
        forms: [{ subject: 'print' }, { subject: 'keyword', expected: null }]
      }],

      ['OptionUnknown', {
        doc:
          'Options with keys which are not options. _keys_ are every such '
          + 'key, in the order of a record\'s keys, as for '
          + '[`KeywordUnknown`](#keywordunknown).',
        forms: [
          { subject: 'print' }, { subject: 'keyword' },
          { subject: 'print', keys: ['j', 'k'] }
        ]
      }],

      ['OptionWrongClass', {
        doc:
          'An option of a class it does not take. _subject_ is what the '
          + 'options are of; _expected_ lists the classes the option takes.',
        forms: [{ subject: 'print' }, { subject: 'keyword' }]
      }],

      ['OptionWrongValue', {
        doc:
          'An option of the right class which is not a value it takes. '
          + '_expected_ and _actual_ are the phrases the message reads.',
        forms: [{ subject: 'print' }, { subject: 'keyword' }]
      }],

      ['PartWrongClass', {
        doc:
          'A part of a construct whose result is of a class it does not '
          + 'take. A call whose message is made at run time, and the '
          + '[method '
          + '`message`](../../src/flan-system/skeletons/core/base/Intrinsics.flan#message), '
          + 'report positional arguments which are not an `array` as '
          + '`Arguments`, and keyword arguments which are not a `record` as '
          + '`Keyword arguments`, at that expression (or the call); and an '
          + 'application of a message reports a message which is not a '
          + '`message` as `Message to apply`, at the message: `[1](*1)` '
          + 'reports `` Message to apply must be a `Message`; got a value of '
          + 'class `Int`. `` (A spread is not such a part: an argument spread, '
          + 'an array or record literal\'s spread, and a keyword spread '
          + 'convert a value of another class with the intrinsics object\'s '
          + '`infix as` first, so where `n` is `1`, `f(...n)`, `[...n]`, and '
          + '`{ ...n }` report the conversion\'s error, ``Cannot convert a value of class `Int` '
          + 'to class `Array`.`` or ``…to class `Record`.``, at the spread\'s '
          + 'expression; see [spreads and '
          + '`as`](./operators.md#spreads-and-as). Called directly, `concat` '
          + 'and `overlay` convert nothing: `[1].concat(2)` reports `` '
          + 'Argument 1 of `.concat()` must be an `Array`; got a value of '
          + 'class `Int`. `` An array or record literal\'s '
          + 'computed keys and hole counts are arguments of the methods the '
          + 'literal desugars to, whose own messages report them: `{ (n): 1 }` '
          + 'reports `` Argument 1 of `.record()` must be a `Symbol` or a '
          + '`String`; got a value of class `Int`. ``) The '
          + '[method '
          + '`pickleFrom`](../../src/flan-system/skeletons/core/base/Intrinsics.flan#picklefrom) '
          + 'reports a tag which is not a `symbol` the same way, as `Pickle '
          + 'tag`, at the call: `#(n)(2)` reports `` Pickle tag must be a '
          + '`Symbol`; got a value of class `Int`. `` So do the methods '
          + '[`quantFrom`](../../src/flan-system/skeletons/core/base/Intrinsics.flan#quantfrom), '
          + 'whose parts are `Quant unit` and `Quant value`, and '
          + '[`hashFrom`](../../src/flan-system/skeletons/core/base/Intrinsics.flan#hashfrom), '
          + 'whose parts are `Hash tag` and `Hash payload`. So does the [method '
          + '`message`](../../src/flan-system/skeletons/core/base/Intrinsics.flan#message) '
          + 'a name which is not a `symbol`, as `Message name`: `#.(n)()` '
          + 'reports `` Message name must be a `Symbol`; got a value of class '
          + '`Int`. `` A test which produces a value other than a `boolean` '
          + 'reports `A test`, at the test: `if (1) { => 2 }` reports `` A '
          + 'test must be a `Boolean`; got a value of class `Int`. `` The '
          + 'tests are that of an [`if`](./blocks.md#if), of a '
          + '[`while`](./blocks.md#while), and of the [conditional '
          + 'operator](./operators.md#the-conditional-operator), and each '
          + 'operand of `&&` and `||` (see [boolean '
          + 'operators](./operators.md#boolean-operators)), since each of '
          + 'these forms is an `if`.'
      }],

      ['PrintFormatUnknown', {
        doc:
          'A print format name which names none.'
      }],

      ['PrintLayoutUnknown', {
        doc:
          'A print layout name which names none.'
      }],

      ['ProgramAlreadyAdded', {
        doc:
          'A program given to the '
          + '[loader](../../src/flan-system/skeletons/core/base/Loader.flan) of a '
          + '[vat](./vats.md) which has one: a vat has one program. (While one '
          + 'is still being added, another is [`CodeNeeded`](#codeneeded).)'
      }],

      ['QuantUnitNotWritable', {
        doc:
          'Writing a `quant` whose unit the format cannot write (see [FVAL1 '
          + 'encoding errors](#fval1-encoding-errors)).'
      }],

      ['ReadFailed', {
        doc:
          'A tool\'s own input failing, which the tool names before the '
          + 'message (see [In `fvi`](#in-fvi)). _why_ is what went wrong.'
      }],

      ['ReadSplitUnknown', {
        doc:
          'A read split name which names none.'
      }],

      ['RecordKeyWrongClass', {
        doc:
          'A bracket form on a record whose key is neither a symbol nor a '
          + 'string. (A record\'s keys are symbols; a string names the key of '
          + 'the same name.)'
      }],

      ['SliceBoundNotInt', {
        doc:
          'A slice of an array, string, or `blob` whose start or end is not '
          + 'an `int`.'
      }],

      ['SliceEndBeforeStart', {
        doc:
          'A slice whose end is less than its start, with either separator '
          + '(so an inclusive slice is never empty, and an exclusive one is '
          + 'empty where the two are equal).'
      }],

      ['SliceStartNegative', {
        doc:
          'A slice whose start is less than `0`.'
      }],

      ['SplitSurrogatePairNotHashable', {
        doc:
          '`.hash()` with `fid1` of a string which has a [split surrogate '
          + 'pair](../../src/flan-system/skeletons/core/base/String.flan#split-surrogate-pairs), '
          + 'or of a value with such a string, or such a name (a record key, '
          + 'say), anywhere in it.'
      }],

      ['SplitSurrogatePairNotWritable', {
        doc:
          'Writing as JSON or FVJ1 a string which has a [split surrogate '
          + 'pair](../../src/flan-system/skeletons/core/base/String.flan#split-surrogate-pairs), '
          + 'or a value with such a string, or such a name (a record key, '
          + 'say), anywhere in it: the format would read its two halves as the '
          + 'pair.'
      }],

      ['StreamClosed', {
        doc:
          'A read of an input stream, a rewind of one to a '
          + '[`StreamMark`](../../src/flan-system/skeletons/core/base/StreamMark.flan#rewind), '
          + 'or a print or write to an output stream, where the stream is '
          + '[closed](../../src/flan-system/skeletons/core/base/OutputStream.flan#close): '
          + 'by the program, or by the evaluating context, as a tool closes '
          + 'stdin once it has read it itself (see [input '
          + 'streams](../../src/flan-system/skeletons/core/base/InputStream.flan)). '
          + 'Located at the method call.',
        forms: [
          { kind: 'input' },
          { kind: 'output' },
          { kind: 'input', objectName: null }
        ]
      }],

      ['StreamNotRewindable', {
        doc:
          'A [data '
          + 'format](../../src/flan-system/skeletons/core/dataFormats.flan) '
          + '`.reader()` given a plain '
          + '[`InputStream`](../../src/flan-system/skeletons/core/base/InputStream.flan) '
          + 'instead of a '
          + '[`RewindableInputStream`](../../src/flan-system/skeletons/core/base/RewindableInputStream.flan). '
          + 'Wrap the stream with `new RewindableInputStream(stream)`, or use '
          + '`.readToEnd()` to read the whole rest of the input. Located at '
          + 'the call.'
      }],

      ['StreamReadFailed', {
        doc:
          'A read from an [input '
          + 'stream](../../src/flan-system/skeletons/core/base/InputStream.flan) '
          + 'which failed in the host. _objectName_ is the stream\'s name, '
          + 'absent for one with none; _why_ is the host\'s error code.',
        forms: [{}, { objectName: null }]
      }],

      ['StreamReadStopped', {
        doc:
          'A read of a '
          + '[`FormatReader`](../../src/flan-system/skeletons/core/base/FormatReader.flan) '
          + 'or '
          + '[`RewindableInputStream`](../../src/flan-system/skeletons/core/base/RewindableInputStream.flan) '
          + 'which an [interactive '
          + 'session](../tools/flan.md#interactive-session) closed because an '
          + 'earlier read of it was stopped partway by a crash or `Ctrl-C`. '
          + 'It can only come up in an interactive session; the underlying '
          + 'stream (such as `stdin`) stays open, so making a new wrapper or '
          + 'reader over it works. _kind_ is `reader` or `stream`, and '
          + '_objectName_ is the underlying stream\'s name, absent for one '
          + 'with none. Located at the method call.',
        forms: [
          { kind: 'reader' },
          { kind: 'reader', objectName: null },
          { kind: 'stream' },
          { kind: 'stream', objectName: null }
        ]
      }],

      ['StreamWriteFailed', {
        doc:
          'A print or write to an output stream which failed where the output '
          + 'goes, as a write does to a full disk (see [writes which '
          + 'fail](../../src/flan-system/skeletons/core/base/OutputStream.flan#writes-which-fail)). '
          + '_objectName_ is the stream\'s name, absent for one with none; '
          + '_why_ is the host\'s error code. Located at the call which found '
          + 'it; one in writing out what a tool held back of `stdout` at the '
          + 'end of a run has no location. A write which finds that the '
          + 'reader of a tool\'s `stdout` or `stderr` has gone away is not '
          + 'this error: it ends the run.',
        forms: [{}, { objectName: null }]
      }],

      ['SuperLacksMethod', {
        doc:
          'A call on `super`, in a class\'s code (see '
          + '[subclasses](./classes.md#subclasses)), of a method the '
          + 'superclass has none of (`Object`, for a class with no '
          + '`extends`): _name_ is the method\'s, `get <name>` for a getter '
          + 'call.',
        forms: [{ name: 'get ZQnameQZ' }, {}]
      }],

      ['SymbolTooLong', {
        doc:
          'Making, at run time, a `symbol` whose string is longer than a '
          + 'symbol may be (see [limits](../limits.md)): converting a string '
          + 'with `as Symbol`, or giving a record key by a string, say. A '
          + 'literal or text that long is a syntax error with the same text.'
      }],

      ['TagNotWritable', {
        doc:
          'Writing a pickle or a hash whose tag the format cannot write: '
          + '_kind_ is `pickle` or `hash` (see [FVAL1 encoding '
          + 'errors](#fval1-encoding-errors) and [FVJ1 encoding '
          + 'errors](#fvj1-encoding-errors)).'
      }],

      ['TemplateHoleCount', {
        doc:
          'A call of the intrinsics object\'s method `interpolate` with a '
          + 'count of pieces (its first argument\'s elements) which is not one '
          + 'more than its count of holes (its other arguments), which no '
          + 'template makes. Its other '
          + 'arguments\' shapes are checked as any method\'s are, with '
          + '``Argument <index> of `.interpolate()` must be <what>; got <what '
          + 'it is>.``'
      }],

      ['TemplateKeywordUnknown', {
        doc:
          'A template hole given keyword arguments which its directive does '
          + 'not take; _directive_ is absent for a hole without one. _keys_ '
          + 'are every keyword of the hole which its directive does not take, '
          + 'in the order of a record\'s keys, as for '
          + '[`KeywordUnknown`](#keywordunknown). _templateHole_ is which of '
          + 'the template\'s holes it is, from 1, as it is for each problem '
          + 'which has it.',
        forms: [{}, { directive: null }, { keys: ['j', 'k'] }]
      }],

      ['TemplateMaxBelowMin', {
        doc:
          'A template hole whose `maxWidth` is less than its `minWidth`.'
      }],

      ['TemplateArrayHasHole', {
        doc:
          'A [template](./templates.md#rendering-an-array) hole with the '
          + 'keyword `array` whose value is an `array` with a hole; _hole_ is '
          + 'the index of the first.'
      }],

      ['TemplateArrayMapVoid', {
        doc:
          'A [template](./templates.md#rendering-an-array) hole with the '
          + 'keyword `array` whose `map` produced `void` for the element at '
          + '_index_.'
      }],

      ['TemplateArrayNotArray', {
        doc:
          'A [template](./templates.md#rendering-an-array) hole with the '
          + 'keyword `array` whose value is not an `array`.'
      }],

      ['TemplateEscapeNotWellFormed', {
        doc:
          'A [template](./templates.md)\'s literal piece (_piece_, from 0) '
          + 'whose backslash escapes are not a string\'s, so that the '
          + 'standard interpolator cannot cook it: only in an AST made '
          + 'otherwise than by parsing, since parsing reports such an escape '
          + 'as a syntax error. _why_ is what is wrong, as a string\'s '
          + 'syntax error says it.'
      }],

      ['TemplateQuoteNotString', {
        doc:
          'A template hole with the directive `quote` whose value is neither '
          + 'a `string` nor a `char`.'
      }],

      ['TemplateUnknownDirective', {
        doc:
          'A [template](./templates.md)\'s hole whose directive names none.'
      }],

      ['TextTooLong', {
        doc:
          'Text past this implementation\'s [limit](../limits.md) on text '
          + 'length. _max_ is the limit.'
      }],

      ['ThrowCauseNotError', {
        doc:
          'A braced `throw` whose keyword argument `cause` is not an `Error`. '
          + 'Located at the `throw`.'
      }],

      ['ThrowKeywordUnknown', {
        doc:
          'A `Throw` whose `keywords` record has keys other than `cause` and '
          + '`stack`, which only an AST built by other means than parsing can '
          + 'give it. _keys_ are every one of them, in the order of a '
          + 'record\'s keys, as for [`KeywordUnknown`](#keywordunknown). '
          + 'Located at the `throw`.',
        forms: [{}, { keys: ['j', 'k'] }]
      }],

      ['ThrowStackNotArray', {
        doc:
          'A braced `throw` whose keyword argument `stack` is not an '
          + '`array`. Located at the `throw`.'
      }],

      ['ThrowStackNotWellFormed', {
        doc:
          'A braced `throw` whose keyword argument `stack` is an `array` '
          + 'which is not one of stack frames, as an `Error`\'s '
          + '[`stack`](../../src/flan-system/skeletons/core/base/Error.flan#stack) '
          + 'is. _why_ is what is wrong, a '
          + 'clause. Located at the `throw`.'
      }],

      ['ThrowWrongValue', {
        doc:
          'A <code>throw <i>x</i></code> whose value is neither an `Error` '
          + 'nor a pickle (_braced_ `false`), located at the value; or a '
          + 'braced `throw` whose problem is not a pickle (an `Error` '
          + 'included; _braced_ `true`), located at the problem.',
        forms: [{ braced: false }, { braced: true }]
      }],

      ['UnboundVariable', {
        doc:
          'A variable with no binding in scope: no '
          + '[declaration](./declarations.md#const-declarations) of the name '
          + 'in a statement before the one it is in (or [function '
          + 'statement](./functions.md#function-statements) in the run it is '
          + 'in), and none in the environment, nor an import (the '
          + '[command-line '
          + 'prelude](./imports.md#the-command-line-prelude)\'s '
          + 'included, if the program has it). (`fvi` finds this before '
          + 'evaluating anything and reports it as a usage error instead, '
          + 'located where the variable first appears.) _reference_ is the '
          + 'variable\'s name, as a string literal if it is not an identifier '
          + 'or is a reserved word (see [quoting in '
          + 'messages](#quoting-in-messages)). For a few names, the '
          + 'message adds, before its period, what to do instead: for '
          + '`core`, ``; import what is used from a `core:` source, such as '
          + '`import { json } from core:dataFormats` ``; for `globals`, ``; '
          + 'use `args`, `argv`, or `env`, as the vat grants them ``; for '
          + '`iota`, ``; make an `iota` with `intrinsics.iota()` ``; and for '
          + '`exit`, ``; use the vat\'s own, '
          + '`intrinsics.exit` ``. (A name the vat grants, such as `stdout`, '
          + 'is never unbound: see [the '
          + 'grant](./grant.md#the-grant).) _span_, present where '
          + '[`vats.make()`](../../src/flan-system/skeletons/core/base/Vats.flan#make) '
          + 'raises it, is the variable\'s span in the program the vat is made '
          + 'of.'
      }],

      ['UnpairedSurrogateNotPrintable', {
        doc:
          'Printing a string which has an unpaired surrogate.'
      }],

      ['VariableNotAssigned', {
        doc:
          'A read of an instance variable or a static variable of a '
          + 'user-defined class before it is '
          + '[assigned](./initialization.md#uses-before-assignment), by code '
          + 'of a [member class](./classes.md#member-classes), or by a helper '
          + 'function which such code calls; with _static_ `true`, of a static '
          + 'one. Or, with _memberClass_ `true`, a use of a member class '
          + 'before it is made. With _assignment_ `true`, it is an assignment '
          + 'of the variable by such code. _reference_ is the variable\'s '
          + 'name, as for an unbound variable. Located at the read or the '
          + 'assignment.',
        forms: [
          {}, { static: true }, { memberClass: true },
          { memberClass: true, static: true }, { assignment: true },
          { assignment: true, static: true }
        ]
      }],

      ['VatBlocked', {
        doc:
          'A call of a [vat](./vats.md) which is itself waiting on a call of '
          + 'another: none of its code can run until that returns (see [runs '
          + 'are synchronous](./vats.md#runs-are-synchronous)).'
      }],

      ['VatEnded', {
        doc:
          'A call of a [vat](./vats.md) which has ended, or the '
          + 'call that ended it: its program called `exit`, or raised an '
          + 'error which ends the run, or the engine failed. The error\'s '
          + '`cause` is an `Error` of the problem which ended the vat (with '
          + 'the stack of the error which ended it, if one did), and '
          + '_reason_ is that problem\'s message.'
      }],

      ['VatAlreadyInitialized', {
        doc:
          'A [vat](./vats.md)\'s `init()` called again: a vat is '
          + 'initialized once.'
      }],

      ['VatInitFailed', {
        doc:
          'What ends a [vat](./vats.md) whose `init()` raised an '
          + 'error: its initialization did not complete, so it cannot run. The '
          + '`init()` raises the error itself; later calls of the vat raise '
          + '`VatEnded`.'
      }],

      ['VatNotEnded', {
        doc:
          'A [vat](./vats.md)\'s `reap()` given a child which has '
          + 'not ended: its controller ends it first (`end()`), so that ending '
          + 'and reaping stay two acts.'
      }],

      ['VatNotInitialized', {
        doc:
          'A call of a [vat](./vats.md)\'s [loader\'s '
          + '`exportsOf()`](../../src/flan-system/skeletons/core/base/Loader.flan#exportsof) '
          + 'before its `init()`.'
      }],

      ['VatNotMade', {
        doc:
          '[`vats.make()`](../../src/flan-system/skeletons/core/base/Vats.flan#make) '
          + 'given the path of a program, or of a project\'s directory, where '
          + 'something is wrong with the files. _why_ is what `flan` prints of '
          + 'the same thing, with the file and the lines, if it is in one. The '
          + 'cause is the error itself, if there is one, whose problem has '
          + 'the facts.'
      }],

      ['VoidResult', {
        doc:
          'A function with a [named result '
          + 'guard](./functions.md#named-result-guards) whose body produced '
          + '`void` at run time (for example, by falling off the end of a '
          + 'block, or via `=> ?x`, `return ?x`, or `=> void`). Where the parse sees a bare `return` or a block body '
          + 'with no `=>` result and no `return`, it is a syntax error '
          + 'instead unless the body plainly throws -- a `throw`, an unnamed '
          + 'block containing one, or an `if`/`else` or `try` each of whose '
          + 'ways throws, with other non-finishing bodies not exempt (see '
          + '[function errors](./functions.md#errors)).'
      }],

      ['VoidUsed', {
        doc:
          'An expression which [produces '
          + '`void`](./evaluation.md#producing-void) where a value is '
          + 'required. (The word `void` itself there is a [syntax '
          + 'error](#syntax-errors).) _use_ says what the value was for: `the receiver of a '
          + 'getter call` (or of `a method call`, `a bracket form`, `a slice '
          + 'form`, `a call`), a guard being `the receiver of a method call`, '
          + 'that of its `.assertAccepts()`; `a method argument`, `a call '
          + 'argument`, `a bracket key`, `a slice bound`, `a keyword argument` '
          + '(a plain one, `k: e`); `the receiver of an applied message` and '
          + '`a message to apply`, the target and the message of '
          + '<code><i>t</i>(&#42;<i>m</i>)</code> where _m_ is not a message '
          + 'written out (`t(*#.m(a))` being the same call as `t.m(a)`); `a '
          + 'message argument` and `a keyword argument`, an argument of a '
          + 'message written out, `#.m(e)` or `#.m(k: e)`; `the arguments of a '
          + 'call` and `the keyword arguments of a call` (or of `a method '
          + 'call`, and so on), the expressions of the arguments of a [call '
          + 'whose message is made at '
          + 'run time](./ast/CallAst.md#calls-whose-message-is-made-at-run-time), '
          + 'which produce `void` only in an AST made otherwise than by '
          + 'parsing (a parsed call\'s are an array\'s and a record\'s); ``the '
          + 'value of a `const` ``, ``the value of a `let` ``, `the value of '
          + 'an assignment`, `the value of an instance variable`, and `the '
          + 'value of a static variable` (by an initializer or an assignment), '
          + 'and ``the value of a variable not declared with `?` `` (by an '
          + 'optional [`VarSet`](./ast/VarSetAst.md) of a variable not '
          + 'declared optional, which only an AST made otherwise than by '
          + 'parsing has); ``the value of a `break` or `return` ``; `the '
          + 'result of this block` (a block\'s unmarked `=>`) and `the result '
          + 'of this function`; `a test` (of any of the forms listed under '
          + '[`PartWrongClass`](#partwrongclass)); ``the problem of a `throw` `` '
          + 'and ``the keyword arguments of a `throw` `` (the expression of a '
          + 'braced `throw`\'s keyword arguments, which produces `void` only '
          + 'in an AST made otherwise than by parsing); `a class\'s '
          + 'superclass`, the expression after `extends`; `the value which a '
          + 'guard checks`, the expression of a [guard '
          + 'check](./guards.md#guard-checks); and, from the '
          + 'library\'s `evaluate()`, `a result`. (The operands of a '
          + 'comparison operator, a pickle\'s tag and payload, an array '
          + 'literal\'s elements, spreads\' operands, and hole counts, and a '
          + 'record literal\'s computed keys and values and spreads\' operands '
          + 'are method arguments: see '
          + '[`intrinsics`](../../src/flan-system/skeletons/core/base/Intrinsics.flan), '
          + '[arrays](./ast/from-text.md#arrays), and '
          + '[records](./ast/from-text.md#records).) The form named is the one '
          + 'whose method the call calls, by the method\'s name (see [access '
          + 'forms](./desugaring.md#access-forms)), however the call is '
          + 'written: a call of `op []` is a bracket form, whose argument is a '
          + 'bracket key; of `op [..]` or `op [..!]`, a slice form, whose '
          + 'arguments are slice bounds; of `op ()`, a call, whose arguments '
          + 'are call arguments; of a getter\'s method (`get length`), a '
          + 'getter call; and of any other method, `op new` and an operator\'s '
          + 'among them, a method call. An argument of a getter\'s method or '
          + 'of `op new` is a method argument. So `("a"[5])."op []"(1)`, the '
          + 'same [`Call`](./ast/CallAst.md) as `("a"[5])[1]`, is about `the '
          + 'receiver of a bracket form`, `("a"[5])."get length"()` `the '
          + 'receiver of a getter call`, and `"abc"."op [..]"("a"[5], 1)` `a '
          + 'slice bound`. A method call or a call whose arguments are not '
          + 'plain (with an optional argument or a spread among its positional '
          + 'arguments, or an optional or computed keyword argument or a '
          + 'keyword spread) is [made at '
          + 'run time](./ast/CallAst.md#calls-whose-message-is-made-at-run-time), '
          + 'and a message whose arguments are not plain is a call of the '
          + 'intrinsics object\'s `message` (see [literals with expressions in '
          + 'them](./desugaring.md#literals-with-expressions-in-them)): either '
          + 'way, its positional arguments are an array literal\'s elements '
          + 'and its keyword arguments a record literal\'s values, so that '
          + 'each plain one of them is a method argument, as any such element '
          + 'or value is, whatever the form. So `f(1, ?void, void)`, `f(?1, '
          + 'void)`, and `f(...[1], void)` are each about `a method argument`, '
          + 'where `f(1, void)` is about `a call argument`; so are `f(k: '
          + '?void, j: void)`, where `f(j: void)` is about `a keyword '
          + 'argument`, `#.m(?void, void)`, where `#.m(void)` is about `a '
          + 'message argument`, and `"abc"."op []"(?void, void)`, where '
          + '`"abc"."op []"(void)` is about `a bracket key`; and so is '
          + '`f(...void)`, whose operand is the argument of the spread\'s '
          + 'conversion. (In these examples, `void` stands for any other '
          + 'expression which produces it.)'
      }],

      ['WidthUnknown', {
        doc:
          'An option naming a width which names none. _subject_ is what the '
          + 'options are of (see [the problems of options and '
          + 'I/O](#the-problems-of-options-and-io)).',
        forms: [{ subject: 'print' }]
      }],

      ['WrittenTooDeep', {
        doc:
          'Writing a value whose nesting is deeper than the '
          + '[limit](../limits.md#nesting-depth). _max_ is the limit.'
      }],

      ['WrittenTooLong', {
        doc:
          'Writing a value whose text would be longer than this '
          + 'implementation\'s [limit](../limits.md). _max_ is the limit.'
      }]
    ];

    return new Map(entries.map(([name, doc]) => [name, Object.freeze(doc)]));
  }

  static {
    Object.freeze(this);
  }
}
