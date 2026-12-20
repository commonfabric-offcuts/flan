/**
 * Tests the checks and the reading of a class in a declaration skeleton for the
 * reference: the test tooling's `ClassSkeletonChecker` and
 * `ModuleReader.readClass()`, over this package's parser and its AST.
 */

import { FabricFunction } from '@this/data-model';
import { TopLevelBlocks } from '@this/flan-ast';
import { FlanParser } from '@this/flan-parse';
import { BuiltInClass } from 'flan-tester/reference/BuiltInClass.js';
import { ModuleReader } from 'flan-tester/reference/ModuleReader.js';
import { ReferenceProblems } from 'flan-tester/reference/ReferenceProblems.js';

/** The body of a skeleton's method. */
const BODY = '{ throw #core.DocSkeleton@1 {} }';

/** An example, which ends the description of each member. */
const EXAMPLE = '\n\n```console\n$ x\n```\n';

/** The arguments of a method which takes none. */
const NO_ARGS = Object.freeze({
  arity: 0, optCount: 0, hasRest: false, keywords: [], hasKeywordRest: false
});

/** A getter, which the class `C` has. */
const GETTER = `---\nAn x.${EXAMPLE}---\npublic "get x"() :: Int ${BODY}`;

/**
 * Makes the facts of a class `C`, which has the getter `x`.
 *
 * @param {object} [fields] The facts which differ.
 * @returns {BuiltInClass} The facts.
 */
function factsOf(fields = {}) {
  return new BuiltInClass({
    name:            'C',
    superclassName:  'Object',
    subclassNames:   [],
    isSealed:        false,
    isExtendable:    false,
    isConstructable: false,
    isInPrelude:     false,
    methods:         new Map([['get x', NO_ARGS]]),
    inherited:       [{ className: 'Any', methodNames: ['hash'] }],
    ...fields
  });
}

/**
 * Reads the skeleton of a class.
 *
 * @param {string} text Its text.
 * @param {BuiltInClass} builtInClass The class.
 * @returns {import('flan-tester/reference/ReferenceClass.js').ReferenceClass}
 *   The class, as read.
 */
function read(text, builtInClass) {
  return new ModuleReader({ FabricFunction, FlanParser, TopLevelBlocks }, {
    scheme:       'core',
    name:         'm',
    sourcePath:   'src/m/C.flan',
    text,
    builtInClass
  }).readClass();
}

/**
 * Writes the declaration of a class.
 *
 * @param {string} members Its members.
 * @param {string} [header] What is before them.
 * @returns {string} The text.
 */
function declared(members, header = 'final class C extends Object') {
  return `---\nA class.\n---\nexport ${header} {\n${members}\n}\n`;
}

/**
 * Gets the problems which a skeleton is reported with.
 *
 * @param {string} text Its text.
 * @param {BuiltInClass} [facts] The class.
 * @returns {ReadonlyArray<string>} The problems.
 */
function problemsOf(text, facts = factsOf()) {
  try {
    read(text, facts);
  } catch (e) {
    if (e instanceof ReferenceProblems) {
      return e.problems;
    }

    throw e;
  }

  return [];
}

test('a skeleton which declares what the class has is read', () => {
  const facts = factsOf({
    isConstructable: true,
    methods:         new Map([
      ['get x', NO_ARGS],
      ['f', { ...NO_ARGS, arity: 1, keywords: [{ key: 'k', opt: true }] }]
    ])
  });
  const cls   = read(`import { from } from core:guards
const Callable = from(fn (-) ${BODY})

${declared(`${GETTER}
---
Makes one.${EXAMPLE}
* args:
  * c: Another.
---
constructor(unused c :: C) ${BODY}

---
Does it.${EXAMPLE}
* args:
  * g: A g.
  * k: A k.
* returns: A thing.
---
public f(unused g :: Callable, unused :k :: ?Int) :: C ${BODY}`)}`, facts);

  expect(cls.doc).toBe('A class.');
  expect(cls.construct?.doc).toBe(`Makes one.${EXAMPLE}`.trimEnd());
  expect(cls.construct?.args[0].type).toBe('C');
  expect(cls.methods.map((m) => m.name)).toStrictEqual(['get x', 'f']);
  expect(cls.methods[1].args.map((a) => a.type))
    .toStrictEqual(['Callable', 'Int']);
  expect(cls.methods[1].resultType).toBe('C');
});

test('a class may have nothing of its own', () => {
  expect(problemsOf(declared(''), factsOf({ methods: new Map() })))
    .toStrictEqual([]);
});

test('the root has no `extends`', () => {
  const facts = factsOf({ superclassName: null, isSealed: true });

  expect(problemsOf(declared(GETTER, 'class C'), facts)).toStrictEqual([]);
  expect(problemsOf(declared(GETTER, 'class C extends Object'), facts))
    .toStrictEqual(['`core:m`: Cannot use `extends` for `C` in a skeleton: it '
      + 'has no superclass.']);
});

describe('problems', () => {
  const construct = `---\nMakes one.${EXAMPLE}---\nconstructor() ${BODY}`;
  const g         = `---\nA g.${EXAMPLE}---\npublic g() :: void ${BODY}`;

  test.each([
    [
      'a class which is not declared', 'unused const X = Int', {},
      [
        'The skeleton must declare `C`, which is built in, and export it'
      ]
    ],
    [
      'something which is not a class', `---\nA c.\n---\nexport fn C() :: void ${BODY}`,
      {}, ['Cannot declare `C` in a skeleton except as a class']
    ],
    [
      'another superclass', declared(GETTER, 'final class C extends Value'), {},
      ['The skeleton must declare `C` with `extends Object`']
    ],
    [
      'a superclass which is left out', declared(GETTER, 'final class C'), {},
      ['The skeleton must declare `C` with `extends Object`']
    ],
    [
      'a `final` left out', declared(GETTER, 'class C extends Object'), {},
      ['The skeleton must declare `C` as `final`']
    ],
    [
      'a `final` on a sealed class', declared(GETTER), { isSealed: true },
      ['Cannot declare `C` as `final` in a skeleton: it is not']
    ],
    [
      'a constructor left out', declared(GETTER), { isConstructable: true },
      [
        'The skeleton must declare the constructor of `C`, which `new` makes '
          + 'instances of'
      ]
    ],
    [
      'a constructor there is none of', declared(`${construct}\n\n${GETTER}`), {},
      [
        'Cannot declare a constructor of `C` in a skeleton: `new` makes no '
          + 'instance of it'
      ]
    ],
    [
      'a constructor with another body',
      declared(`${construct.replace(BODY, '{}')}\n\n${GETTER}`),
      { isConstructable: true },
      [`The body of the constructor of \`C\` in a skeleton must be \`${BODY}\``]
    ],
    [
      'a method left out', declared(''), {},
      [
        'The skeleton must declare the method `get x` of `C`, which is built in'
      ]
    ],
    [
      'a method which is not there', declared(`${GETTER}\n\n${g}`), {},
      [
        'Cannot declare the method `g` of `C` in a skeleton: it is not built in'
      ]
    ],
    [
      'an inherited method',
      declared(`${GETTER}\n\n${g.replace('public g', 'public hash')}`), {},
      [
        'Cannot declare the method `hash` of `C` in a skeleton: it is '
          + 'inherited from `Any`'
      ]
    ],
    [
      'other arguments',
      declared(`${GETTER}\n\n${g.replace('()', '(-, ?-)')}`),
      {
        methods: new Map([
          ['get x', NO_ARGS], ['g', { ...NO_ARGS, hasRest: true }]
        ])
      },
      [
        'The skeleton declares the method `g` of `C` with the arguments '
          + '`(-, ?-)`; the built-in method takes `(...-)`'
      ]
    ],
    [
      'a method with another body', declared(GETTER.replace(BODY, '=> 1')), {},
      [
        `The body of the method \`get x\` of \`C\` in a skeleton must be \`${BODY}\``
      ]
    ],
    [
      'a static method',
      declared(`${GETTER}\n\nstatic ${g.slice(g.indexOf('public'))}`), {},
      [
        'Cannot have anything in `C` in a skeleton but its constructor and its '
          + 'methods, none of them `static` or `final`, as no built-in class has '
          + 'any other'
      ]
    ],
    [
      'a getter\'s result with a doc',
      declared(GETTER.replace(EXAMPLE, `${EXAMPLE}* returns: It.\n`)), {},
      [
        'Cannot have `* returns:` in the doc comment of the method `get x` of '
          + '`C`: a getter\'s doc comment is about its value'
      ]
    ],
    [
      'a getter\'s list of fields with another item',
      declared(GETTER.replace('An x.', 'An x.\n\n* `a :: Int`: An a.\n* More.')),
      {},
      [
        'The doc of the method `get x` of `C` has `` * More. `` in a list of '
          + 'fields, where each item must begin with the field\'s key and type'
      ]
    ],
    [
      'a method with no example', declared(GETTER.replace(EXAMPLE, '\n')), {},
      [
        'No example in the doc comment of the method `get x` of `C`: a '
          + '`console` block must end its description'
      ]
    ],
    [
      'a constructor whose example is not a command',
      declared(`${construct.replace('console', 'scala')}\n\n${GETTER}`),
      { isConstructable: true },
      [
        'No example in the doc comment of the constructor of `C`: a `console` '
          + 'block must end its description'
      ]
    ],
    [
      'a method with no doc', declared(GETTER.slice(GETTER.indexOf('public'))),
      {}, ['No doc comment on the method `get x` of `C`']
    ],
    [
      'a doc comment of the file', `---\nA file.\n---\n\n${declared(GETTER)}`, {},
      [
        'Cannot have a doc comment of the file in the skeleton of `C`, which '
          + 'the class\'s documents'
      ]
    ]
  ])('are reported for %s', (what_unused, text, fields, problems) => {
    expect(problemsOf(text, factsOf(fields)))
      .toStrictEqual(problems.map((problem) => `\`core:m\`: ${problem}.`));
  });
});
