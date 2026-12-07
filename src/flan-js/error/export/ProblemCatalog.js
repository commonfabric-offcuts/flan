import { IdentifierUtil } from '@this/text-syntax';

/**
 * @typedef {{ name: string, facts: Readonly<Record<string, *>> }} Problem
 * A problem the system raises, as the errors catalog names it: its `name`,
 * the last part of its tag (`core.problem.<name>@1`), and its `facts`, the
 * fields of its payload, as plain JS values (see {@link FactKind}), a field
 * which is absent being `null` (or left out).
 */

/**
 * @typedef {'int'|'symbol'|'string'|'symbols'|'boolean'} FactKind
 * The kind of one field of a problem's payload, which says what Flan value
 * the field is and what plain JS value stands for it as a fact:
 *
 * * `int`: an `int`; as a fact, a `number` or `bigint`. A count, an index,
 *   a position, or a bound.
 * * `symbol`: a `symbol`; as a fact, its text. A name: of a type, a class,
 *   a method, a function, a key, an object, or a breaker; or a word from a
 *   small fixed set (`callee`'s `method` or `function`, say). A name is the
 *   bare name: a template which writes a method's or a getter's name after
 *   a `.` writes it as Flan does (`IdentifierUtil.nameTextOf()`), quoted if
 *   it is not an identifier (`."get length"`).
 * * `string`: a `string`; as a fact, its text. Words, a phrase which a
 *   message reads as is (what an argument must be, say), or a reference as
 *   a program writes it.
 * * `symbols`: an `array` of `symbol`s; as a fact, an array of their texts.
 *   A list of names (the types an argument may have, say).
 * * `boolean`: a `boolean`; as a fact, a `boolean`.
 */

/**
 * @typedef {{ name: string, kind: FactKind, optional: boolean }} FieldSpec
 * One field of a problem's payload: its name, its kind, and whether it may
 * be absent.
 */

/**
 * @typedef {{
 *   fields: ReadonlyArray<FieldSpec>,
 *   render: (facts: Readonly<Record<string, *>>) => string
 * }} Template
 * A problem's entry in the catalog: its payload's fields, in order, and the
 * function which renders its message from its facts (normalized, see
 * {@link ProblemCatalog.messageOf}).
 */

/**
 * The catalog of the system's problems (see the manual's errors as values):
 * for each problem name, the fields of its payload, and the template which
 * renders a problem of that name, from its facts, as the message the errors
 * catalog gives. It is the one place each converted message's wording lives:
 * the factory which raises a problem composes its message here, and
 * `core:errors`' `messageOf()` renders a problem value here too, so the two
 * cannot differ.
 *
 * The errors of values and calls are converted, as is `IndexOutOfRange`;
 * the others are still composed by their factories.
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
   * Gets the hint an unbound variable's message gives for a name which was
   * once bound in every program's global environment, and is now imported:
   * how to import it, to add to the message just before its final period.
   *
   * @param {string} name The name.
   * @returns {string} The hint, beginning with `; `, or `''` for a name
   *   which is not one of those.
   */
  static importHintOf(name) {
    switch (name) {
      case 'args':
      case 'argv':
      case 'env':
      case 'exit':
      case 'fileSystem':
      case 'iota':
      case 'stderr':
      case 'stdin':
      case 'stdout':
      case 'terminal': {
        return `; import it with \`import { ${name} } from cap:\``;
      }

      case 'intrinsics': {
        return '; import it with `import { intrinsics } from core:intrinsics`';
      }

      case 'core': {
        return '; import what is used from a `core:` source, such as'
          + ' `import { json } from core:dataFormats`';
      }

      case 'globals': {
        return '; import `args`, `argv`, or `env` from `cap:`';
      }

      default: {
        return '';
      }
    }
  }

  /**
   * Renders a problem's message, by its name and facts. The facts are
   * normalized first, by the kinds of the problem's fields: an `int` fact is
   * made a `bigint`, a `symbols` fact an array of strings, and an absent one
   * `null`.
   *
   * @param {string} name The problem's name.
   * @param {Readonly<Record<string, *>>} facts The facts, which must have
   *   every field the problem's payload requires.
   * @returns {?string} The message, or `null` if the catalog has no problem
   *   of the name.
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
      } else if (kind === 'symbols') {
        normal[field] = [...fact].map((s) => String(s));
      } else {
        normal[field] = fact;
      }
    }

    return template.render(Object.freeze(normal));
  }

  /**
   * Gets the name of a system problem from its tag: the part between the
   * namespace and the version, if the tag is the system's and the catalog
   * has it.
   *
   * @param {string} tag The tag, as its text (`core.problem.<name>@1`).
   * @returns {?string} The name, or `null` if it is no catalogued problem's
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
      ? `\`${facts.name}()\``
      : `\`.${IdentifierUtil.nameTextOf(facts.name)}()\``;
  }

  /**
   * Makes a field's spec.
   *
   * @param {string} spec The field, as `<name>:<kind>`, with a `?` after the
   *   name if the field may be absent (`name?:symbol`).
   * @returns {FieldSpec} The spec.
   */
  static #fieldOf(spec) {
    const [rawName, kind] = spec.split(':');
    const optional        = rawName.endsWith('?');
    const name            = optional ? rawName.slice(0, -1) : rawName;

    return Object.freeze({
      name, kind: /** @type {FactKind} */ (kind), optional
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
    const subject = (f) => ProblemCatalog.#subjectOf(f);
    const types   = (names) => names.map((t) => `\`${t}\``).join(' or ');
    const noun    = (n) => (n === 1n) ? 'argument' : 'arguments';

    // Every argument problem's fields begin with these: the call, and which
    // of its arguments the problem is about.
    const argFields = 'callee:symbol name:symbol index:int';

    /** @type {Array<[string, string, (f: *) => string]>} */
    const entries = [
      ['ArgCount', 'callee:symbol name?:symbol least:int most?:int actual:int',
        (f) => {
          if (f.most === null) {
            return `${subject(f)} takes at least ${f.least} ${noun(f.least)};`
              + ` got ${f.actual}.`;
          } else if (f.most === f.least) {
            return `${subject(f)} takes ${f.least} ${noun(f.least)}; got`
              + ` ${f.actual}.`;
          } else {
            const range = (f.most === (f.least + 1n))
              ? `${f.least} or ${f.most}`
              : `${f.least} through ${f.most}`;

            return `${subject(f)} takes ${range} arguments; got ${f.actual}.`;
          }
        }],

      ['ArgHasHole', `${argFields} hole:int`,
        (f) => `Argument ${f.index} of ${call(f)} must not have holes; index`
          + ` ${f.hole} is a hole.`],

      ['ArgNegative', `${argFields} value:int`,
        (f) => `Argument ${f.index} of ${call(f)} must not be negative; got`
          + ` \`${f.value}\`.`],

      ['ArgNotWellFormed', `${argFields} expected:string why:string`,
        (f) => `Argument ${f.index} of ${call(f)} must be ${f.expected}:`
          + ` ${f.why}`],

      ['ArgOutOfRange', `${argFields} least:int most:int value:int`,
        (f) => `Argument ${f.index} of ${call(f)} must be from ${f.least} to`
          + ` ${f.most}; got \`${f.value}\`.`],

      ['ArgWrongClass',
        `${argFields} class:symbol gotType:symbol gotClass?:symbol`,
        (f) => {
          const got = (f.gotClass === null)
            ? `a value of type \`${f.gotType}\``
            : `an object of class \`${f.gotClass}\``;

          return `Argument ${f.index} of ${call(f)} must be an object of`
            + ` class \`${f.class}\`; got ${got}.`;
        }],

      ['ArgWrongType', `${argFields} expected:symbols got:symbol`,
        (f) => `Argument ${f.index} of ${call(f)} must be a value of type`
          + ` ${types(f.expected)}; got \`${f.got}\`.`],

      ['ArgWrongValue', `${argFields} expected:string got:string`,
        (f) => `Argument ${f.index} of ${call(f)} must be ${f.expected}; got`
          + ` ${f.got}.`],

      ['ArgsHaveHole', 'index:int',
        (f) => `Arguments must not have holes; index ${f.index} is a hole.`],

      ['ArgsUnpaired', 'callee:symbol name:symbol actual:int single:boolean',
        (f) => {
          const takes = f.single
            ? 'one argument or an even number of them'
            : 'an even number of arguments';

          return `${subject(f)} takes ${takes}; got ${f.actual}.`;
        }],

      ['BreakerFinished', 'breaker?:symbol',
        (f) => {
          switch (f.breaker) {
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

      ['GivenFunctionResult', 'method:symbol expected:string got:string',
        (f) => 'The result of the function given to'
          + ` \`.${method(f.method)}()\` must be ${f.expected}; got`
          + ` ${f.got}.`],

      ['IndexIsHole', 'index:int',
        (f) => `Cannot get index ${f.index}: it is a hole.`],

      ['IndexNotInt', 'type:symbol',
        (f) => `Index must be an \`int\`; got a value of type \`${f.type}\`.`],

      ['IndexOutOfRange', 'index:int length:int',
        (f) => `Index ${f.index} out of range (length ${f.length}).`],

      ['KeywordMissing', 'callee:symbol name?:symbol key:symbol',
        (f) => `${subject(f)} requires the keyword argument \`${f.key}\`.`],

      ['KeywordUnknown', 'callee:symbol name?:symbol key:symbol',
        (f) => `${subject(f)} takes no keyword argument \`${f.key}\`.`],

      ['NoSuchKey', 'key:symbol',
        (f) => `No such key: \`${f.key}\`.`],

      ['NotAVariable', 'reference:string',
        (f) => `Cannot assign to \`${f.reference}\`: it is not a \`let\``
          + ' variable.'],

      ['NotCallable', 'type:symbol',
        (f) => `Cannot call a value of type \`${f.type}\`.`],

      ['NotIndexable', 'type:symbol',
        (f) => `Cannot index a value of type \`${f.type}\`.`],

      ['NotSliceable', 'type:symbol',
        (f) => `Cannot slice a value of type \`${f.type}\`.`],

      ['ObjectLacksMethod', 'form:symbol object?:symbol name?:symbol',
        (f) => {
          // With a name: the object, and then what it lacks. With none: "an
          // object which" lacks it.
          const [object, lacks] = (f.object === null)
            ? ['an object', ' which has']
            : [`\`${f.object}\``, ': it has'];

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
                + ` \`${f.name}\`.`;
            }

            default: {
              return `Cannot call \`.${method(f.name)}()\` on ${object}${lacks}`
                + ' no such method.';
            }
          }
        }],

      ['PartWrongType', 'part:string expected:symbols got:symbol',
        (f) => {
          const part = f.part[0].toUpperCase() + f.part.slice(1);

          return `${part} must be a value of type ${types(f.expected)}; got`
            + ` \`${f.got}\`.`;
        }],

      ['RecordKeyWrongType', 'type:symbol',
        (f) => 'Record key must be a `symbol` or `string`; got a value of'
          + ` type \`${f.type}\`.`],

      ['SliceBoundNotInt', 'bound:symbol type:symbol',
        (f) => `Slice ${f.bound} must be an \`int\`; got a value of type`
          + ` \`${f.type}\`.`],

      ['SliceEndBeforeStart', 'start:int end:int',
        (f) => `Slice end must not be less than its start (\`${f.start}\`);`
          + ` got \`${f.end}\`.`],

      ['SliceStartNegative', 'start:int',
        (f) => `Slice start must not be negative; got \`${f.start}\`.`],

      ['TypeLacksGetter', 'name:symbol type:symbol',
        (f) => `Cannot get \`.${method(f.name)}\` of a value of type`
          + ` \`${f.type}\`.`],

      ['TypeLacksMethod', 'name:symbol type:symbol',
        (f) => `Cannot call \`.${method(f.name)}()\` on a value of type`
          + ` \`${f.type}\`.`],

      ['UnboundVariable', 'reference:string',
        (f) => `Unbound variable: \`${f.reference}\``
          + `${ProblemCatalog.importHintOf(f.reference)}.`],

      ['VoidUsed', 'use:string',
        (f) => `Cannot use an expression which produces \`void\` as`
          + ` ${f.use}.`]
    ];

    return new Map(entries.map(([name, fields, render]) => [
      name,
      Object.freeze({
        fields: Object.freeze(
          fields.split(' ').map((s) => ProblemCatalog.#fieldOf(s))),
        render
      })
    ]));
  }

  /**
   * Words the subject of a message about a call as a whole (its count of
   * arguments, say): ``Method `.<name>()` `` for a method; ``Function
   * `<name>` `` for a function with a name, and `Function` for one without.
   *
   * @param {Readonly<Record<string, *>>} facts The facts, with `callee` and
   *   `name`.
   * @returns {string} The words.
   */
  static #subjectOf(facts) {
    if (facts.callee === 'function') {
      return (facts.name === null) ? 'Function' : `Function \`${facts.name}\``;
    }

    return `Method \`.${IdentifierUtil.nameTextOf(facts.name)}()\``;
  }

  static {
    Object.freeze(this);
  }
}
