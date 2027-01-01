import { IdentifierUtil, MessageText } from '@this/text-syntax';

import { SpanText } from '#x/SpanText';

/**
 * @typedef {{ name: string, facts: Readonly<Record<string, *>> }} Problem
 * A problem the system raises, as the errors catalog names it: its `name`,
 * the last part of its tag (`core.problem.<name>@1`), and its `facts`, the
 * fields of its payload, as plain JS values (see {@link FactKind}), a field
 * which is absent being `null` (or left out).
 */

/**
 * @typedef {(
 *   'int'|'symbol'|'string'|'symbols'|'strings'|'boolean'|'span'
 * )} FactKind
 * The kind of one field of a problem's payload, which determines what Flan
 * value the field is and what plain JS value stands for it as a fact:
 *
 * * `int`: an `int`; as a fact, a `number` or `bigint`. A count, an index,
 *   a position, or a bound.
 * * `symbol`: a `symbol`; as a fact, its text. A name: of a type, a class,
 *   a method, a function, a key, an object, or a breaker; or a word from a
 *   small fixed set (`callee`'s `method` or `function`, say). A name is the
 *   bare name. A template which writes one of a method, a getter, a class, a
 *   function, or the like writes it quoted if it is not an identifier: as Flan
 *   does after a `.` (`."get length"`, `IdentifierUtil.nameTextOf()`), or as a
 *   message does where the name stands by itself
 *   (`IdentifierUtil.loneNameTextOf()`). It writes any other name or word as a
 *   message shows a string (`MessageText.contentOf()`).
 * * `string`: a `string`; as a fact, its text. Words, a phrase which a
 *   message reads as is (what an argument must be, say), or a variable's
 *   name as a message shows it, each of which a template shows as it is but for
 *   the characters which are not graphic (`MessageText.visibleOf()`); or
 *   a text quoted as itself (a source, a command-line option), which it
 *   shows as a symbol's.
 * * `symbols`: an `array` of `symbol`s; as a fact, an array of their texts.
 *   A list of names (the types an argument may have, say), which a template
 *   joins into a phrase, so that its field is one which must not be empty
 *   (see {@link FieldSpec}).
 * * `strings`: an `array` of `string`s; as a fact, an array of their texts.
 *   A list of words as given (the values a command-line option takes,
 *   say), which a template joins into a phrase, so that its field is one
 *   which must not be empty.
 * * `boolean`: a `boolean`; as a fact, a `boolean`.
 * * `span`: a record of the shape of an AST node's span, `{ path?, start?,
 *   length? }`, as a stack frame's `span` is; as a fact, an object of those
 *   fields, each a `string` or a `number` (see `FlanRuntimeError`'s
 *   `ErrorSpan`). Where in a program's text a problem is, for a program
 *   other than the one the error is located in.
 */

/**
 * @typedef {{ name: string, kind: FactKind, opt: boolean, filled: boolean }}
 *   FieldSpec
 * One field of a problem's payload: its name, its kind, whether it may be
 * absent, and whether it must not be empty: a list, or a text which its
 * message shows as it is, outside backticks (a phrase, or a word the message
 * reads as is), where an empty one would leave a gap. (A name or a key which
 * a message quotes in backticks may be empty: ``` `` ``` is how a message
 * quotes the empty string.)
 */

/**
 * @typedef {{
 *   fields: ReadonlyArray<FieldSpec>,
 *   render: (facts: Readonly<Record<string, *>>) => ?string
 * }} Template
 * A problem's entry in the catalog: its payload's fields, in order, and the
 * function which renders its message from its facts (normalized, see
 * {@link ProblemCatalog.messageOf}), or gives `null` if the form of the
 * message which the facts choose shows one which is absent (a method's
 * `name`, which may be absent only for a function).
 */

/**
 * The catalog of the system's problems (see the manual's errors as values):
 * for each problem name, the fields of its payload, and the template which
 * renders a problem of that name, from its facts, as the message the errors
 * catalog gives. The wording of each converted message is only here: the
 * factory which raises a problem composes its message here, and `core:errors`'
 * `messageOf()` renders a problem value here too, so the two cannot differ.
 *
 * Every runtime error the system raises is converted, those past this
 * implementation's limits included, which end the run (see {@link
 * #endsRun}); the errors of `throw` and of the program's own syntax are
 * still composed by their factories.
 */
export class ProblemCatalog {
  // @defaultConstructor

  //
  // Static members
  //

  /** @type {string} The namespace of the system's problem tags. */
  static NAMESPACE = 'core.problem';

  /** @type {string} The version of the system's problem tags. */
  static VERSION = '1';

  /** @type {ReadonlyMap<string, Template>} The templates, by problem name. */
  static #TEMPLATES = ProblemCatalog.#makeTemplates();

  /**
   * @type {Set<string>} The problems whose messages carry their own
   * locations (see {@link #isSelfLocated}).
   */
  static #SELF_LOCATED = new Set(['NotWellFormed']);

  /**
   * @type {Set<string>} The problems which end the run: past one of this
   * implementation's limits, or the use of an object whose construction has
   * not completed, or of a class's variable which is not assigned (see
   * {@link #endsRun}).
   */
  static #ENDS_RUN = new Set([
    'ArrayTooLong', 'BlobTooLong', 'ComparedTooDeep', 'IntTooLarge',
    'ObjectNotReady', 'TextTooLong', 'ThrowCauseNotError',
    'ThrowKeywordUnknown', 'ThrowStackNotArray', 'ThrowStackNotWellFormed',
    'ThrowWrongValue', 'VariableNotAssigned', 'WrittenTooDeep',
    'WrittenTooLong'
  ]);

  /**
   * @type {Set<string>} The problems which are about how a call was made (see
   * {@link #isOfCall}).
   */
  static #OF_CALL = new Set([
    'ArgCount', 'ArgsUnpaired', 'KeywordMissing', 'KeywordUnknown'
  ]);

  /**
   * Gets the fields of a problem's payload, in order, by its name.
   *
   * @param {string} name The problem's name.
   * @returns {?ReadonlyArray<FieldSpec>} The fields, or `null` if the
   *   catalog has no problem of the name.
   */
  static fieldsOf(name) {
    return ProblemCatalog.#TEMPLATES.get(name)?.fields ?? null;
  }

  /**
   * Gets the names of the problems in the catalog, in order by name. For
   * tooling, such as what makes the manual's catalog of runtime errors.
   *
   * @returns {Array<string>} The names.
   */
  static names() {
    return [...ProblemCatalog.#TEMPLATES.keys()].sort();
  }

  /**
   * Renders a problem's message template from facts as given, without
   * normalizing them, so that text may stand for any fact. For tooling,
   * such as what makes the manual's catalog of runtime errors, which renders a
   * template with a placeholder for each field; {@link #messageOf} renders a
   * problem.
   *
   * @param {string} name The problem's name.
   * @param {Readonly<Record<string, *>>} facts The facts.
   * @returns {?string} The text, or `null` if the catalog has no problem of
   *   the name, or the facts lack one which the message shows.
   */
  static templateTextOf(name, facts) {
    return ProblemCatalog.#TEMPLATES.get(name)?.render(facts) ?? null;
  }

  /**
   * Gets the hint an unbound variable's message gives for one of the few
   * names which a program might be written to use as if it had them: what to
   * use instead, to add to the message just before its final period.
   *
   * @param {string} name The name.
   * @returns {string} The hint, beginning with `; `, or `''` for a name
   *   which is not one of those.
   */
  static unboundHintOf(name) {
    switch (name) {
      case 'iota': {
        return '; make an `iota` with `intrinsics.iota()`';
      }

      case 'exit': {
        return '; use the vat\'s own, `intrinsics.exit`';
      }

      case 'core': {
        return '; import what is used from a `core:` source, such as'
          + ' `import { json } from core:dataFormats`';
      }

      case 'globals': {
        return '; use `args`, `argv`, or `env`, as the vat grants them';
      }

      default: {
        return '';
      }
    }
  }

  /**
   * Renders a problem's message, by its name and facts. The facts are
   * normalized first, by the kinds of the problem's fields: an `int` fact is
   * made a `bigint`, a `symbols` or `strings` fact an array of strings, and
   * an absent one
   * `null`.
   *
   * @param {string} name The problem's name.
   * @param {Readonly<Record<string, *>>} facts The facts, which must have
   *   every field the problem's payload requires, each of its kind, and none
   *   empty which must not be (see {@link FieldSpec}).
   * @returns {?string} The message, or `null` if the catalog has no problem
   *   of the name, or the facts lack an optional one which the form of the
   *   message they choose shows.
   */
  static messageOf(name, facts) {
    const template = ProblemCatalog.#TEMPLATES.get(name);

    if (template === undefined) {
      return null;
    }

    /** @type {Record<string, *>} */
    const normal = {};

    for (const { name: field, kind } of template.fields) {
      const fact = facts[field];

      if ((fact === null) || (fact === undefined)) {
        normal[field] = null;
      } else if (kind === 'int') {
        normal[field] = BigInt(fact);
      } else if ((kind === 'symbols') || (kind === 'strings')) {
        normal[field] = [...fact].map((s) => String(s));
      } else {
        normal[field] = fact;
      }
    }

    return template.render(Object.freeze(normal));
  }

  /**
   * Indicates whether a problem ends the run: it is that a value or text is
   * past one of this implementation's limits, which is outside the contract, or
   * that an object was used before its construction completed, which no use
   * site should have to defend against; so a `try` in the vat which raised it
   * does not catch it (see the manual's errors as values, "What can be
   * caught").
   *
   * @param {string} name The problem's name.
   * @returns {boolean} `true` if it does.
   */
  static endsRun(name) {
    return ProblemCatalog.#ENDS_RUN.has(name);
  }

  /**
   * Indicates whether a problem is about how a call was made: how many
   * arguments it gave, or which keywords. Such an error is the caller's own,
   * whatever checks for it: the call itself, or what it calls.
   *
   * @param {string} name The problem's name.
   * @returns {boolean} `true` if it is.
   */
  static isOfCall(name) {
    return ProblemCatalog.#OF_CALL.has(name);
  }

  /**
   * Indicates whether a problem's message carries its own location, as a
   * syntax error's does (the line and column in the text it is about), so
   * that an error with the problem is reported by its message alone, not at
   * a place in the program.
   *
   * @param {string} name The problem's name.
   * @returns {boolean} `true` if it does.
   */
  static isSelfLocated(name) {
    return ProblemCatalog.#SELF_LOCATED.has(name);
  }

  /**
   * Gets the name of a system problem from its tag: the part between the
   * namespace and the version, if the tag is the system's and the catalog
   * has it.
   *
   * @param {string} tag The tag, as its text (`core.problem.<name>@1`).
   * @returns {?string} The name, or `null` if it is not a catalogued problem's
   *   tag.
   */
  static nameOfTag(tag) {
    const prefix = `${ProblemCatalog.NAMESPACE}.`;
    const suffix = `@${ProblemCatalog.VERSION}`;

    if (!tag.startsWith(prefix) || !tag.endsWith(suffix)) {
      return null;
    }

    const name = tag.slice(prefix.length, -suffix.length);

    return ProblemCatalog.#TEMPLATES.has(name) ? name : null;
  }

  /**
   * Gets the tag of a system problem, as its text, by its name.
   *
   * @param {string} name The problem's name.
   * @returns {string} The tag.
   */
  static tagOf(name) {
    return `${ProblemCatalog.NAMESPACE}.${name}@${ProblemCatalog.VERSION}`;
  }

  /**
   * Words a call of a method or a function, as an argument's message names
   * it: ``` `.<name>()` ``` for a method, ``` `<name>()` ``` for a function.
   *
   * @param {Readonly<Record<string, *>>} facts The facts, with `callee` and
   *   `name`.
   * @returns {string} The words.
   */
  static #callOf(facts) {
    return (facts.callee === 'function')
      ? `\`${IdentifierUtil.loneNameTextOf(facts.name)}()\``
      : `\`.${IdentifierUtil.nameTextOf(facts.name)}()\``;
  }

  /**
   * Makes a field's spec.
   *
   * @param {string} spec The field, as `<name>:<kind>`, with a `?` after the
   *   name if the field may be absent (`name?:symbol`), and a `+` after the
   *   kind if its fact must not be empty (`why:string+`).
   * @returns {FieldSpec} The spec.
   */
  static #fieldOf(spec) {
    const [rawName, rawKind] = spec.split(':');
    const opt                = rawName.endsWith('?');
    const filled             = rawKind.endsWith('+');
    const name               = opt ? rawName.slice(0, -1) : rawName;
    const kind               = filled ? rawKind.slice(0, -1) : rawKind;

    return Object.freeze({
      name, kind: /** @type {FactKind} */ (kind), opt, filled
    });
  }

  /**
   * Makes the templates.
   *
   * @returns {ReadonlyMap<string, Template>} The templates, by problem name.
   */
  static #makeTemplates() {
    const call    = (f) => ProblemCatalog.#callOf(f);
    const method  = (n) => IdentifierUtil.nameTextOf(n);
    const lone    = (n) => IdentifierUtil.loneNameTextOf(n);

    // A key or a word, shown as a message shows a string (`text`);
    // and a phrase, or a variable's name already so shown, shown as it is
    // but for the characters which are not graphic (`shown`).
    const text    = (s) => MessageText.contentOf(s);
    const shown   = (s) => MessageText.visibleOf(s);

    // A message changes the case of only ASCII letters, so that no message
    // depends on Unicode's data: a text in capitals (`upper`), and a text which
    // begins a message, its first character capitalized if it is a lower-case
    // ASCII letter (`capital`).
    const upper   = (s) => s.replace(/[a-z]+/g, (run) => run.toUpperCase());
    const capital = (s) => s.replace(/^[a-z]/, (c) => c.toUpperCase());

    // A value a message names but does not show, by its class.
    const value  = (f) => `a value of class \`${lone(f.className)}\``;

    // A class named with its article, as a message names a value of it
    // (`an \`Int\``); and a list of them, joined as a sentence does, by `or`.
    const aClass  = (c) => `${/^[AEIOU]/.test(c) ? 'an' : 'a'} \`${lone(c)}\``;
    const classes = (names) => {
      const all  = names.map((c) => aClass(c));
      const last = all.slice(-2).join((all.length > 2) ? ', or ' : ' or ');

      return [...all.slice(0, -2), last].join(', ');
    };
    const subject = (f) => ProblemCatalog.#subjectOf(f);
    const noun    = (n) => (n === 1n) ? 'argument' : 'arguments';

    // A list of words in backticks, joined as a sentence lists them, with
    // the given word before the last (`a`, `b`, or `c`).
    const wordList = (words, last) => MessageText.listOf(words, last);

    // The same for names of keyword arguments.
    const loneList = (names, last) =>
      MessageText.listOfShown(names.map((n) => lone(n)), last);

    // The word for one of a list's items, made plural for a list of more
    // than one: `keyword argument` for one, `keyword arguments` for two.
    const plural = (word, items) => `${word}${(items.length === 1) ? '' : 's'}`;

    // The words for the option in a message about one: its start
    // (`Print option`), its noun (`print option`), and the word for what the
    // options are of (`print `), by the problem's `subject`.
    const optStart = (f) => ProblemCatalog.#optionStart(f.subject);
    const optNoun  = (f) => ProblemCatalog.#optionNoun(f.subject);
    const optWord  = (f) => ProblemCatalog.#subjectWord(f.subject);

    // An option's key, and a list of them, which are the names of keyword
    // arguments where the options are those.
    const optKey  = (f) => (f.subject === 'keyword') ? lone(f.key) : text(f.key);
    const optKeys = (f) => (f.subject === 'keyword')
      ? loneList(f.keys, 'and')
      : wordList(f.keys, 'and');

    // Which of a template's holes a message is about, as its start.
    const hole = (f) => `Template hole ${f.templateHole}:`;

    // A data format's name as a message writes it (`FVAL1`, `JSON`).
    const fmt = (f) => text(upper(f.formatName));

    // Every argument problem's fields begin with these: the call, and which
    // of its arguments the problem is about.
    const argFields = 'callee:symbol name:symbol index:int';

    /** @type {Array<[string, string, (f: *) => ?string]>} */
    const entries = [
      ['ArgCount', 'callee:symbol name?:symbol min:int max?:int actual:int',
        (f) => {
          if (subject(f) === null) {
            return null;
          } else if (f.max === null) {
            return `${subject(f)} takes at least ${f.min} ${noun(f.min)};`
              + ` got ${f.actual}.`;
          } else if (f.max === f.min) {
            return `${subject(f)} takes ${f.min} ${noun(f.min)}; got`
              + ` ${f.actual}.`;
          } else {
            const range = (f.max === (f.min + 1n))
              ? `${f.min} or ${f.max}`
              : `${f.min} through ${f.max}`;

            return `${subject(f)} takes ${range} arguments; got ${f.actual}.`;
          }
        }],

      ['ArgHasHole', `${argFields} hole:int`,
        (f) => `Argument ${f.index} of ${call(f)} must not have holes; index`
          + ` ${f.hole} is a hole.`],

      ['ArgNegative', `${argFields} value:int`,
        (f) => `Argument ${f.index} of ${call(f)} must not be negative; got`
          + ` \`${f.value}\`.`],

      ['ArgNotWellFormed', `${argFields} expected:string+ why:string+`,
        (f) => `Argument ${f.index} of ${call(f)} must be ${shown(f.expected)}:`
          + ` ${shown(f.why)}`],

      ['ArgOutOfRange', `${argFields} min:int max:int value:int`,
        (f) => `Argument ${f.index} of ${call(f)} must be from ${f.min} to`
          + ` ${f.max}; got \`${f.value}\`.`],

      ['ArgWrongClass', `${argFields} expected:symbols+ className:symbol`,
        (f) => `Argument ${f.index} of ${call(f)} must be`
          + ` ${classes(f.expected)}; got ${value(f)}.`],

      ['ArgWrongValue', `${argFields} expected:string+ actual:string+`,
        (f) => `Argument ${f.index} of ${call(f)} must be ${shown(f.expected)};`
          + ` got ${shown(f.actual)}.`],

      ['ArgsHaveHole', 'index:int',
        (f) => `Arguments must not have holes; index ${f.index} is a hole.`],

      ['ArgsUnpaired', 'callee:symbol name:symbol actual:int single:boolean',
        (f) => {
          const takes = f.single
            ? 'one argument or an even number of them'
            : 'an even number of arguments';

          return `${subject(f)} takes ${takes}; got ${f.actual}.`;
        }],

      ['ArrayTooLong', 'max:int',
        (f) => `Array too long: more than ${f.max} elements.`],

      ['AsTargetNotClass', 'className:symbol',
        (f) => `The target of an \`as\` must be a class; got ${value(f)}.`],

      ['AsWrongResult',
        'methodName:symbol toClassName:symbol className:symbol',
        (f) => `The method \`${lone(f.methodName)}\` converting to class`
          + ` \`${lone(f.toClassName)}\` produced ${value(f)}.`],

      ['BlobTooLong', 'max:int',
        (f) => `Blob too long: more than ${f.max} bytes.`],

      ['BorderWithoutWidth', '',
        () => 'Cannot use a `border` palette entry without a print option'
          + ' `width` of a number of columns.'],

      ['BreakerFinished', 'breakerName?:symbol',
        (f) => {
          switch (f.breakerName) {
            case 'break return': {
              return 'Cannot return: its function call has finished.';
            }

            case 'break break': {
              return 'Cannot `break`: its loop has finished.';
            }

            case 'break continue': {
              return 'Cannot `continue`: its loop has finished.';
            }

            case 'exit': {
              return 'Cannot exit: the program has finished.';
            }

            default: {
              return 'Cannot `break`: its block has finished.';
            }
          }
        }],

      ['ObjectNotReady', 'className:symbol static?:boolean',
        (f) => (f.static === true)
          ? `Cannot use class \`${lone(f.className)}\` before its`
            + ' initialization is complete.'
          : `Cannot use an object of class \`${lone(f.className)}\` before`
            + ' its construction is complete.'],

      ['ClassLacksGetter', 'name:symbol className:symbol',
        (f) => `Cannot get \`.${method(f.name)}\` of ${value(f)}.`],

      ['ClassLacksMethod', 'name:symbol className:symbol',
        (f) => `Cannot call \`.${method(f.name)}()\` on ${value(f)}.`],

      ['ClassNotWritable', 'formatName:symbol+ className:symbol',
        (f) => `Cannot write ${value(f)} as ${fmt(f)}.`],

      // What a vat's program, or whatever else needs it, does not have yet.
      // With no name, it is the program.
      ['CodeNeeded', 'name?:string what?:symbol',
        (f) => (f.name === null)
          ? 'The vat has no program yet.'
          : `The vat still needs \`${text(f.name)}\`.`],

      ['CodePointOutOfRange', 'value:int',
        (f) => `Code point out of range: \`${f.value}\`.`],

      ['ColorUnknown', 'subject:symbol+ name:symbol',
        (f) => `Unknown ${optWord(f)}color: \`${text(f.name)}\`.`],

      ['CommandOptionNeedsValue', 'option:string needs:string+',
        (f) => `\`${text(f.option)}\` needs ${shown(f.needs)}.`],

      ['CommandOptionNotAChoice',
        'option:string value:string choices:strings+',
        (f) => `\`${text(f.option)}\` takes ${wordList(f.choices, 'or')}.`],

      ['CommandOptionRepeated', 'option:string',
        (f) => `Cannot repeat \`${text(f.option)}\`.`],

      ['CommandOptionTakesNoValue', 'option:string choices?:strings+',
        (f) => {
          if (f.choices === null) {
            return `\`${text(f.option)}\` takes no value.`;
          }

          // "No value" is listed first, then the choices: `, or `a`` for
          // one choice, `, `a`, or `b`` for two.
          const quoted = f.choices.map((c) => `\`${text(c)}\``);
          const before = quoted.slice(0, -1).map((q) => ` ${q},`).join('');

          return `\`${text(f.option)}\` takes no value,${before} or`
            + ` ${quoted.at(-1)}.`;
        }],

      ['CommandOptionUnknown', 'arg:string+',
        (f) => `Unknown option: ${text(f.arg)}`],

      ['CommandOptionsConflict', 'option1:string option2:string',
        (f) => `Cannot combine \`${text(f.option1)}\` with`
          + ` \`${text(f.option2)}\`.`],

      ['ComparedClassesDiffer',
        'firstClassName:symbol secondClassName:symbol',
        (f) => 'Cannot compare a value of class'
          + ` \`${lone(f.firstClassName)}\` with one of class`
          + ` \`${lone(f.secondClassName)}\`.`],

      ['ComparedTooDeep', 'max:int',
        (f) => 'Cannot compare the values: nesting too deep: more than'
          + ` ${f.max} levels.`],

      ['ComparedUnitsDiffer', 'first:symbol second:symbol',
        (f) => 'Cannot compare quants of different units:'
          + ` \`${text(f.first)}\`, \`${text(f.second)}\`.`],

      ['DefinitionNotEvaluated', 'reference:string',
        (f) => `Cannot use \`${shown(f.reference)}\` before its definition is`
          + ' evaluated.'],

      ['DivisionByZero', '',
        () => 'Division by zero.'],

      // A vat's controller ending it (`vat.end()`, or the controller's own
      // ending): what ends that vat.
      ['EndedByController', '',
        () => 'The vat was ended by its controller.'],

      // A `Ctrl-C` in an interactive session, in the middle of a call of the
      // vat: what ends that vat.
      ['EndedByInterrupt', '',
        () => 'The vat was ended by an interrupt.'],

      // An error the engine raised, not the language: what ends the vat it
      // arose in, as seen by the vat that called it.
      // `kind` is `stackOverflow`, with nothing more, or `other`, with the
      // engine's own `message`.
      ['EngineFailure', 'kind:symbol message?:string+',
        (f) => {
          if (f.kind === 'stackOverflow') {
            return 'The engine failed: the stack overflowed.';
          }

          return (f.message === null)
            ? 'The engine failed.'
            : `The engine failed: ${shown(f.message)}.`;
        }],

      // A vat's program calling `exit`: what ends that vat, as seen by the
      // vat that called it.
      ['Exited', 'status:int',
        (f) => `The vat's program called \`exit\` with status ${f.status}.`],

      // As for `ImportNoModule`.
      ['ExportNoModule', 'module:string why:string+ span?:span',
        (f) => `Cannot export the module \`project:${text(f.module)}\`:`
          + ` ${shown(f.why)}`],

      ['Fvj1PayloadInvalid', 'tag:symbol detail:string+',
        (f) => `Cannot write a pickle tagged \`${text(f.tag)}\` as FVJ1:`
          + ` ${shown(f.detail)}`],

      ['Fvj1QuantUnitUnsupported', 'unit:symbol units:symbols+',
        (f) => `Cannot write a \`quant\` with the unit \`${text(f.unit)}\``
          + ` as FVJ1: FVJ1 has a form only for ${wordList(f.units, 'and')}.`],

      ['Fvj1QuantValueNotInt', 'unit:symbol className:symbol',
        (f) => `Cannot write a \`quant\` with the unit \`${text(f.unit)}\` as`
          + ` FVJ1: expected an \`Int\`; got ${value(f)}.`],

      ['Fvj1TagIsQuantForm', 'tag:symbol unit:symbol',
        (f) => `Cannot write a pickle tagged \`${text(f.tag)}\` as FVJ1: the`
          + ` tag is FVJ1's form of a \`quant\`, written`
          + ` \`#quant(${text(f.unit)}: <int>)\`.`],

      ['Fvj1TagIsStandardType', 'tag:symbol',
        (f) => `Cannot write a pickle tagged \`${text(f.tag)}\` as FVJ1: the`
          + ' tag conflicts with an FVJ1 standard type.'],

      ['GivenFunctionResult',
        'callee:symbol name:symbol expected:string+ actual:string+',
        (f) => `The result of the function given to ${call(f)} must be`
          + ` ${shown(f.expected)}; got ${shown(f.actual)}.`],

      ['HashAlgorithmUnknown', 'algorithm:symbol',
        (f) => `Unknown hash algorithm: \`${text(f.algorithm)}\`.`],

      // The imports of what is not there, found when a program is prepared.
      // `span` is the import's (or the reference's) span, where the program
      // which has it is not the one the error is reported in: that of a vat
      // being made.
      ['ImportNoName', 'name:symbol source:string span?:span',
        (f) => `Cannot import \`${lone(f.name)}\` from \`${text(f.source)}\`:`
          + ` it has no \`${lone(f.name)}\`.`],

      // The module which the import is from can't be loaded. `module` is its
      // whole name, if that is settled.
      ['ImportNoModule',
        'source:string module?:string why:string+ span?:span',
        (f) => {
          const whole = (f.module === null) ? f.source : `project:${f.module}`;

          return `Cannot import from \`${text(f.source)}\`${
            (whole === f.source) ? '' : ` (\`${text(whole)}\`)`}: ${
            shown(f.why)}`;
        }],

      ['ImportNoNamespaceName',
        'reference:string name:symbol source:string span?:span',
        (f) => `Cannot import \`${shown(f.reference)}\`:`
          + ` \`${text(f.source)}\` has no \`${lone(f.name)}\`.`],

      ['ImportNoSource', 'source:string span?:span',
        (f) => `Cannot import from \`${text(f.source)}\`: no such source.`],

      ['IntTooLarge', 'max:int',
        (f) => `\`int\` too large: more than ${f.max} bits.`],

      ['IndexNotInt', 'className:symbol',
        (f) => `Index must be an \`Int\`; got ${value(f)}.`],

      // `operation` is `open`, `stat`, `read`, `write`, or `close`. What one of
      // the last three was on is a file, by its `path`, or a stream, by its
      // `objectName`; or neither, where what shows the message names it.
      ['IoFailed',
        'operation:symbol code?:symbol+ path?:string objectName?:symbol',
        (f) => {
          const name = f.path ?? f.objectName;
          const of   = (/** @type {string} */ word) =>
            ((name === null) ? '' : `${word} \`${text(name)}\``);
          const what = new Map([
            ['close', () => `close${of('')}`],
            ['open', () => 'open file'],
            ['read', () => `read${of(' from')}`],
            ['stat', () => 'get file status'],
            ['write', () => `write${of(' to')}`]
          ]).get(f.operation)
            ?? (() => `do the operation \`${text(f.operation)}\`${of(' on')}`);

          return (f.code === null)
            ? `Cannot ${what()}.`
            : `Cannot ${what()}: ${shown(f.code)}.`;
        }],

      ['JsonFloatNotWritable', 'text:string',
        (f) => `Cannot write the float \`${shown(f.text)}\` as JSON.`],

      ['JsonHolesNotWritable', '',
        () => 'Cannot write an array with holes as JSON.'],

      ['KeywordMissing', 'callee:symbol name?:symbol key:symbol',
        (f) => (subject(f) === null)
          ? null
          : `${subject(f)} requires the keyword argument`
            + ` \`${lone(f.key)}\`.`],

      ['KeywordUnknown', 'callee:symbol name?:symbol keys:symbols+',
        (f) => (subject(f) === null)
          ? null
          : `${subject(f)} does not take the`
            + ` ${plural('keyword argument', f.keys)}`
            + ` ${loneList(f.keys, 'and')}.`],

      ['MarkLimitExceeded', 'limit:int',
        (f) => `Cannot read past a mark's limit of ${f.limit} `
          + `${(f.limit === 1n) ? 'byte' : 'bytes'}.`],

      ['MarkReleased', '',
        () => 'Cannot rewind to a released mark.'],

      ['ModuleNotAddable', 'name:string why:string+',
        (f) => `Cannot add \`${text(f.name)}\`: ${shown(f.why)}`],

      ['ModuleNotReady', 'name:string',
        (f) => `The module \`${text(f.name)}\` is not ready: its evaluation has`
          + ' failed, or is not finished.'],

      ['MutableGuard', 'reference:string span?:span',
        (f) => `Cannot use \`${shown(f.reference)}\` as a guard: it is a`
          + ' `let` variable.'],

      ['NegativeExponent', 'exponent:int',
        (f) => `Exponent must not be negative; got \`${f.exponent}\`.`],

      ['NotGrantedToModule', 'reference:string span?:span',
        (f) => `Unbound variable: \`${shown(f.reference)}\`; a module is`
          + ' granted nothing.'],

      ['NotAVariable', 'reference:string',
        (f) => `Cannot assign to \`${shown(f.reference)}\`: it is not a \`let\``
          + ' variable.'],

      ['NotAClass', 'className:symbol operator:symbol',
        (f) => `Cannot use \`${text(f.operator)}\` with ${value(f)}: it is`
          + ' not a class.'],

      ['NotAccepted', 'guardName?:symbol className:symbol span?:span',
        (f) => {
          if (f.guardName !== null) {
            return `The value must be accepted by \`${lone(f.guardName)}\`;`
              + ` got ${value(f)}.`;
          }

          const where = (f.span === null)
            ? null
            : SpanText.locationOf(null, null, f.span);

          return ((where === null) || (where === ''))
            ? `The value must be accepted by the guard; got ${value(f)}.`
            : `The value must be accepted by the guard made at \`${where}\`;`
              + ` got ${value(f)}.`;
        }],

      ['NotCallable', 'className:symbol',
        (f) => `Cannot call ${value(f)}.`],

      ['NotConstructable', 'className:symbol',
        (f) => `Cannot make an instance of class \`${lone(f.className)}\``
          + ' with `new`.'],

      ['NotConvertible', 'className:symbol toClassName:symbol',
        (f) => `Cannot convert ${value(f)} to class`
          + ` \`${lone(f.toClassName)}\`.`],

      ['NotConvertibleExactly',
        'className:symbol toClassName:symbol why:string+',
        (f) => `Cannot convert ${value(f)} to class`
          + ` \`${lone(f.toClassName)}\`: ${shown(f.why)}.`],

      ['MethodNotOverridable',
        'className:symbol name:symbol superclassName:symbol static?:boolean',
        (f) => `Cannot override final ${(f.static === true) ? 'static ' : ''}`
          + `method \`${lone(f.name)}\` of class`
          + ` \`${lone(f.superclassName)}\` in class \`${lone(f.className)}\`.`],

      ['MethodResult', 'methodName:symbol expected:string+ actual:string+',
        (f) => `The result of \`.${method(f.methodName)}()\` must be`
          + ` ${shown(f.expected)}; got ${shown(f.actual)}.`],

      ['NotAChildVat', '',
        () => 'Cannot reap a vat which is not one of this vat\'s children.'],

      ['NotExtendable', 'className:symbol sealed?:boolean',
        (f) => `Cannot extend class \`${lone(f.className)}\`: it is `
          + `${(f.sealed === true) ? 'sealed' : 'final'}.`],

      ['NotHashable', 'className:symbol algorithm:symbol',
        (f) => `Cannot hash ${value(f)} with`
          + ` \`${text(f.algorithm)}\`.`],

      ['NotIndexable', 'className:symbol',
        (f) => `Cannot index ${value(f)}.`],

      ['NotSliceable', 'className:symbol',
        (f) => `Cannot slice ${value(f)}.`],

      // A syntax error a data format raised: its message carries its own
      // location in the text (see `FlanSyntaxError`), so the message is
      // the one the syntax error has.
      ['NotWellFormed',
        'formatName?:symbol message:string+ path?:string line?:int column?:int',
        (f) => {
          if (f.line === null) {
            return shown(f.message);
          } else if (f.column === null) {
            return null;
          }

          return `${(f.path === null) ? '' : `${shown(f.path)}:`}${f.line}:`
            + `${f.column}: ${shown(f.message)}`;
        }],

      ['ObjectLacksMethod', 'form:symbol objectName?:symbol name?:symbol',
        (f) => {
          // With a name: the object, and then what it lacks. With none: "an
          // object which" lacks it.
          const [object, lacks] = (f.objectName === null)
            ? ['an object', ' which has']
            : [`\`${lone(f.objectName)}\``, ': it has'];

          // Every form but those of `op []` and `op ()` names the method.
          if ((f.name === null) && (f.form !== 'bracket')
              && (f.form !== 'call')) {
            return null;
          }

          switch (f.form) {
            case 'getter': {
              return `Cannot get \`.${method(f.name)}\` of ${object}${lacks} no`
                + ' such getter.';
            }

            case 'bracket': {
              return `Cannot index ${object}${lacks} no method \`op []\`.`;
            }

            case 'call': {
              return `Cannot call ${object}${lacks} no method \`op ()\`.`;
            }

            case 'slice': {
              return `Cannot slice ${object}${lacks} no method`
                + ` \`${text(f.name)}\`.`;
            }

            default: {
              return `Cannot call \`.${method(f.name)}()\` on ${object}${lacks}`
                + ' no such method.';
            }
          }
        }],

      ['OperandClassesDiffer',
        'verb:string+ firstClassName:symbol secondClassName:symbol',
        (f) => `Cannot ${shown(f.verb)} a value of class`
          + ` \`${lone(f.firstClassName)}\` and one of class`
          + ` \`${lone(f.secondClassName)}\`.`],

      ['OptionExcluded', 'subject:symbol+ key:symbol other:string',
        (f) => `Cannot use the ${optNoun(f)} \`${optKey(f)}\` with`
          + ` \`${shown(f.other)}\`.`],

      ['OptionNegative', 'subject:symbol+ key:symbol value:int',
        (f) => `${optStart(f)} \`${optKey(f)}\` must not be negative; got`
          + ` \`${f.value}\`.`],

      ['OptionNotForFormat', 'subject:symbol+ key:symbol formatName:symbol',
        (f) => `Cannot use the ${optNoun(f)} \`${optKey(f)}\` with the`
          + ` format \`${text(f.formatName)}\`.`],

      ['OptionNotWellFormed',
        'subject:symbol+ key:symbol expected?:string+ why:string+',
        (f) => (f.expected === null)
          ? `Cannot use ${optNoun(f)} \`${optKey(f)}\`: ${shown(f.why)}`
          : `${optStart(f)} \`${optKey(f)}\` must be`
            + ` ${shown(f.expected)}: ${shown(f.why)}`],

      ['OptionUnknown', 'subject:symbol+ keys:symbols+',
        (f) => `Unknown ${plural(optNoun(f), f.keys)}:`
          + ` ${optKeys(f)}.`],

      ['OptionWrongClass',
        'subject:symbol+ key:symbol expected:symbols+ className:symbol',
        (f) => `${optStart(f)} \`${optKey(f)}\` must be`
          + ` ${classes(f.expected)}; got ${value(f)}.`],

      ['OptionWrongValue',
        'subject:symbol+ key:symbol expected:string+ actual:string+',
        (f) => `${optStart(f)} \`${optKey(f)}\` must be`
          + ` ${shown(f.expected)}; got ${shown(f.actual)}.`],

      ['PartWrongClass', 'part:string+ expected:symbols+ className:symbol',
        (f) => `${shown(capital(f.part))} must be ${classes(f.expected)};`
          + ` got ${value(f)}.`],

      ['PrintFormatUnknown', 'name:symbol',
        (f) => `Unknown print format: \`${text(f.name)}\`.`],

      ['PrintLayoutUnknown', 'name:symbol',
        (f) => `Unknown print layout: \`${text(f.name)}\`.`],

      ['ProgramAlreadyAdded', '',
        () => 'Cannot add a program to a vat which has one.'],

      ['QuantUnitNotWritable', 'formatName:symbol+ unit:symbol',
        (f) => `Cannot write the quant unit \`${text(f.unit)}\` as`
          + ` ${fmt(f)}.`],

      ['ReadSplitUnknown', 'name:symbol',
        (f) => `Unknown read split: \`${text(f.name)}\`.`],

      ['RecordKeyWrongClass', 'className:symbol',
        (f) => 'Record key must be a `Symbol` or a `String`; got'
          + ` ${value(f)}.`],

      ['SliceBoundNotInt', 'bound:symbol+ className:symbol',
        (f) => `Slice ${text(f.bound)} must be an \`Int\`; got ${value(f)}.`],

      ['SliceEndBeforeStart', 'start:int end:int',
        (f) => `Slice end must not be less than its start (\`${f.start}\`);`
          + ` got \`${f.end}\`.`],

      ['SliceStartNegative', 'start:int',
        (f) => `Slice start must not be negative; got \`${f.start}\`.`],

      ['SplitSurrogatePairNotHashable', 'algorithm:symbol',
        (f) => 'Cannot hash a string with a split surrogate pair with'
          + ` \`${text(f.algorithm)}\`.`],

      ['SplitSurrogatePairNotWritable', 'formatName:symbol+',
        (f) => 'Cannot write a string with a split surrogate pair as'
          + ` ${fmt(f)}.`],

      ['StreamClosed', 'objectName?:symbol kind:symbol',
        (f) => {
          const input  = (f.kind === 'input');
          const kind   = input ? 'an input stream' : 'an output stream';
          const stream = (f.objectName === null)
            ? kind
            : `\`${text(f.objectName)}\``;

          return `Cannot ${input ? 'read from' : 'write to'} ${stream}: it is`
            + ' closed.';
        }],

      ['StreamNotRewindable', '',
        () => 'Method `.reader()` needs a `RewindableInputStream`: wrap the '
          + 'stream with `new RewindableInputStream(stream)`, or use '
          + '`.readToEnd()`.'],

      ['StreamReadStopped', 'objectName?:symbol kind:symbol',
        (f) => {
          const what = (f.kind === 'reader')
            ? 'this reader'
            : 'this rewindable stream';
          const target = (f.objectName === null)
            ? what
            : `${what} of \`${text(f.objectName)}\``;

          return `Cannot read from ${target}: a read of it was stopped.`
            + ' Make a new one.';
        }],

      ['SuperLacksMethod', 'className:symbol name:symbol',
        (f) => {
          // As a getter call or a method call writes the name.
          const called = f.name.startsWith('get ')
            ? method(f.name.slice(4))
            : `${method(f.name)}()`;

          return `Cannot call \`super.${called}\`: class`
            + ` \`${lone(f.className)}\` has no such method.`;
        }],

      ['SymbolTooLong', 'max:int',
        (f) => `\`symbol\` too long: more than ${f.max} code points.`],

      ['TagNotWritable', 'formatName:symbol+ kind:symbol+ tag:symbol',
        (f) => `Cannot write the ${text(f.kind)} tag \`${text(f.tag)}\` as`
          + ` ${fmt(f)}.`],

      ['TemplateHoleCount', 'pieces:int holes:int',
        (f) => 'Method `.interpolate()` needs one more piece than holes; got'
          + ` ${f.pieces} and ${f.holes}.`],

      ['TemplateArrayHasHole', 'templateHole:int hole:int',
        (f) => `${hole(f)} keyword \`array\` needs an \`array\` with no holes;`
          + ` index ${f.hole} is a hole.`],

      ['TemplateArrayMapVoid', 'templateHole:int index:int',
        (f) => `${hole(f)} keyword \`array\`'s \`map\` must give a value; got`
          + ` \`void\` for index ${f.index}.`],

      ['TemplateArrayNotArray', 'templateHole:int className:symbol',
        (f) => `${hole(f)} keyword \`array\` needs an \`Array\`; got`
          + ` ${value(f)}.`],

      ['TemplateEscapeNotWellFormed', 'piece:int why:string+',
        (f) => `Template piece ${f.piece} has an invalid escape:`
          + ` ${shown(f.why)}`],

      ['TemplateKeywordUnknown',
        'templateHole:int directive?:symbol keys:symbols+',
        (f) => {
          const what = (f.directive === null)
            ? 'a hole without a directive'
            : `directive \`${text(f.directive)}\``;

          return `${hole(f)} ${what} does not take the`
            + ` ${plural('keyword argument', f.keys)}`
            + ` ${loneList(f.keys, 'and')}.`;
        }],

      ['TemplateMaxBelowMin', 'templateHole:int min:int max:int',
        (f) => `${hole(f)} keyword argument \`maxWidth\` must not be less than`
          + ` \`minWidth\` (\`${f.min}\`); got \`${f.max}\`.`],

      ['TemplateQuoteNotString', 'templateHole:int className:symbol',
        (f) => `${hole(f)} directive \`quote\` needs a \`String\` or a \`Char\`;`
          + ` got ${value(f)}.`],

      ['TemplateUnknownDirective', 'templateHole:int directive:symbol',
        (f) => `${hole(f)} unknown directive \`${text(f.directive)}\`.`],

      ['TextTooLong', 'max:int',
        (f) => `Text too long: more than ${f.max} UTF-16 code units.`],

      ['ThrowCauseNotError', 'className:symbol',
        (f) => `The \`cause\` of a \`throw\` must be an \`Error\`; got`
          + ` ${value(f)}.`],

      ['ThrowKeywordUnknown', 'keys:symbols+',
        (f) => `Cannot use ${plural('keyword', f.keys)}`
          + ` ${loneList(f.keys, 'and')} in a \`throw\`: it takes only`
          + ' `cause` and `stack`.'],

      ['ThrowStackNotArray', 'className:symbol',
        (f) => `The \`stack\` of a \`throw\` must be an \`Array\`; got`
          + ` ${value(f)}.`],

      ['ThrowStackNotWellFormed', 'why:string+',
        (f) => `Cannot use the \`stack\` of a \`throw\`: ${shown(f.why)}`],

      ['ThrowWrongValue', 'className:symbol braced:boolean',
        (f) => `Cannot throw ${value(f)}: ` + (f.braced
          ? 'the problem of a braced `throw` must be a pickle.'
          : 'a `throw` takes an `Error` or a pickle.')],

      // `span` is as for the imports' problems.
      ['UnboundVariable', 'reference:string span?:span',
        (f) => `Unbound variable: \`${shown(f.reference)}\``
          + `${ProblemCatalog.unboundHintOf(f.reference)}.`],

      ['UnpairedSurrogateNotPrintable', '',
        () => 'Cannot print a string with an unpaired surrogate.'],

      ['VariableNotAssigned',
        'reference:string assignment?:boolean memberClass?:boolean'
          + ' static?:boolean',
        (f) => {
          const isClass = f.memberClass === true;
          const side    = (f.static === true) ? 'static' : 'instance';
          const word    = isClass
            ? `${(f.static === true) ? 'static ' : ''}member class`
            : `${side} variable`;

          if (f.assignment === true) {
            return `Cannot assign ${word} \`${shown(f.reference)}\` before it`
              + ' is initialized.';
          }

          return `Cannot use ${word} \`${shown(f.reference)}\` before it is`
            + ` ${isClass ? 'made' : 'assigned'}.`;
        }],

      ['VatBlocked', '',
        () => 'Cannot call into a vat which is waiting on a call of its own.'],

      ['VatEnded', 'reason:string+',
        (f) => `The vat has ended: ${shown(f.reason)}`],

      ['VatAlreadyInitialized', '',
        () => 'Cannot initialize a vat twice.'],

      // A vat whose initialization raised an error: what ends it.
      ['VatInitFailed', '',
        () => 'The vat\'s initialization did not complete.'],

      ['VatNotEnded', '',
        () => 'Cannot reap a vat which has not ended.'],

      ['VatNotInitialized', '',
        () => 'The vat has not been initialized.'],

      ['VatNotMade', 'path:string why:string+',
        (f) => `Cannot make a vat of \`${text(f.path)}\`: ${shown(f.why)}`],

      ['VoidResult', '',
        () => 'Cannot return `void` from this function.'],

      ['VoidUsed', 'use:string+',
        (f) => `Cannot use an expression which produces \`void\` as`
          + ` ${shown(f.use)}.`],

      ['WidthUnknown', 'subject:symbol+ name:symbol',
        (f) => `Unknown ${optWord(f)}width: \`${text(f.name)}\`.`],

      ['WrittenTooDeep', 'max:int',
        (f) => 'Cannot write the value: nesting too deep: more than'
          + ` ${f.max} levels.`],

      ['WrittenTooLong', 'max:int',
        (f) => 'Cannot write the value: its text would be more than'
          + ` ${f.max} UTF-16 code units.`]
    ];

    return new Map(entries.map(([name, fields, render]) => [
      name,
      Object.freeze({
        fields: Object.freeze(fields.split(' ')
          .filter((s) => s !== '')
          .map((s) => ProblemCatalog.#fieldOf(s))),
        render
      })
    ]));
  }

  /**
   * Gets the start of a message about one option of an options record:
   * `Print option` for print options, `Keyword argument` for a method's
   * keyword arguments; for another subject, `The <subject> option`, the
   * subject being a name which is written as it is.
   *
   * @param {string} subject What the options are of.
   * @returns {string} The start of the message.
   */
  static #optionStart(subject) {
    switch (subject) {
      case 'keyword': {
        return 'Keyword argument';
      }

      case 'print': {
        return 'Print option';
      }

      default: {
        return `The ${MessageText.contentOf(subject)} option`;
      }
    }
  }

  /**
   * Gets what an option is called, after "the", for what the options are of
   * (see a problem's `subject`): `keyword argument` for
   * a method's keyword arguments, and otherwise `<subject> option`.
   *
   * @param {string} subject What the options are of.
   * @returns {string} The noun phrase.
   */
  static #optionNoun(subject) {
    return (subject === 'keyword')
      ? 'keyword argument'
      : `${MessageText.contentOf(subject)} option`;
  }

  /**
   * Gets the word naming what the options are of, as it reads before a noun
   * such as "color", with a space after it; or nothing for a method's keyword
   * arguments, which are not named so.
   *
   * @param {string} subject What the options are of.
   * @returns {string} The word and a space, or the empty string.
   */
  static #subjectWord(subject) {
    return (subject === 'keyword')
      ? ''
      : `${MessageText.contentOf(subject)} `;
  }

  /**
   * Words the subject of a message about a call as a whole (its count of
   * arguments, say): ``Method `.<name>()` `` for a method; ``Function
   * `<name>` `` for a function with a name, and `Function` for one without.
   *
   * @param {Readonly<Record<string, *>>} facts The facts, with `callee` and
   *   `name`.
   * @returns {?string} The words, or `null` for a method with no `name`,
   *   which a method always has.
   */
  static #subjectOf(facts) {
    if (facts.callee === 'function') {
      return (facts.name === null)
        ? 'Function'
        : `Function \`${IdentifierUtil.loneNameTextOf(facts.name)}\``;
    }

    return (facts.name === null)
      ? null
      : `Method \`.${IdentifierUtil.nameTextOf(facts.name)}()\``;
  }

  static {
    Object.freeze(this);
  }
}
