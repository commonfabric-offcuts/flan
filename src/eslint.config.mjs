/**
 * Linter configuration for the JavaScript trees under `src/` (`fabrival-js` and
 * `fabrival-js-wasm`). Adapted from `lactoserv`'s `src/eslint.config.mjs`
 * (<https://github.com/danfuzz/lactoserv>, Dan Bornstein): most of the rule
 * settings below are its; the `local/*` rules are this project's own.
 *
 * Run via `scripts/dev-lint`, which installs ESLint into `out/lint/`, copies
 * this file next to it (so the imports below resolve), and runs it with `src/`
 * as the working directory. The `files` patterns below are therefore relative
 * to `src/`.
 */

import js from '@eslint/js';
import stylisticPlugin from '@stylistic/eslint-plugin';
import jestPlugin from 'eslint-plugin-jest';
import jsdocPlugin from 'eslint-plugin-jsdoc';
import globals from 'globals';

// "Stylistic" rules (indentation, semicolon hygiene, etc.).
const stylisticRules = {
  '@stylistic/arrow-parens': ['error', 'always'],
  '@stylistic/brace-style': [
    'error',
    '1tbs',
    {
      allowSingleLine: true
    }
  ],
  '@stylistic/comma-dangle': ['error', 'never'],
  '@stylistic/dot-location': ['error', 'property'],
  '@stylistic/eol-last': 'error',
  '@stylistic/generator-star-spacing': [
    'error',
    {
      before: false,
      after:  true,
      method: { before: true, after: false }
    }
  ],
  '@stylistic/indent': [
    'error',
    2,
    {
      FunctionDeclaration: { parameters: 2 },
      FunctionExpression:  { parameters: 2 },
      SwitchCase:          1,
      ignoredNodes:        ['TemplateLiteral *']
    }
  ],
  '@stylistic/indent-binary-ops': 'off',
  '@stylistic/key-spacing': [
    'error',
    {
      multiLine: {
        beforeColon: false,
        afterColon:  true,
        mode:        'minimum'
      },
      singleLine: {
        afterColon:  true,
        beforeColon: false,
        mode:        'strict'
      }
    }
  ],
  '@stylistic/keyword-spacing': 'error',
  '@stylistic/max-len': [
    'error',
    {
      code:                   80,
      comments:               80,
      ignoreRegExpLiterals:   true,
      ignoreStrings:          true,
      ignoreTemplateLiterals: true,
      ignoreUrls:             true,
      tabWidth:               8
    }
  ],
  '@stylistic/max-statements-per-line': 'off',
  '@stylistic/multiline-ternary': [
    'error',
    'always-multiline'
  ],
  '@stylistic/new-parens': 'error',
  '@stylistic/newline-per-chained-call': [
    'error',
    {
      ignoreChainWithDepth: 3
    }
  ],
  '@stylistic/no-extra-parens': 'off',
  '@stylistic/no-floating-decimal': 'error',
  '@stylistic/no-multi-spaces': 'off',
  '@stylistic/no-multiple-empty-lines': [
    'error',
    {
      max: 2,
      maxBOF: 0,
      maxEOF: 0
    }
  ],
  '@stylistic/no-trailing-spaces': 'error',
  '@stylistic/object-curly-spacing': ['error', 'always'],
  '@stylistic/operator-linebreak': 'off',
  '@stylistic/quotes': [
    'error',
    'single',
    {
      avoidEscape:           true,
      allowTemplateLiterals: 'always'
    }
  ],
  '@stylistic/semi': ['error', 'always'],
  '@stylistic/space-before-blocks': ['error', 'always'],
  '@stylistic/space-before-function-paren': [
    'error',
    {
      anonymous:  'always',
      named:      'never',
      asyncArrow: 'always'
    }
  ],
  '@stylistic/space-in-parens': 'off',
  '@stylistic/space-infix-ops': 'off',
  '@stylistic/spaced-comment': 'off',
  '@stylistic/yield-star-spacing': [
    'error',
    {
      before: false,
      after:  true
    }
  ]
};

// Semantic rules, non-project-specific.
const semanticRules = {
  'eqeqeq': 'error',
  'consistent-return': 'error',
  'no-alert': 'warn',
  'no-array-constructor': 'error',
  'no-console': 'error',
  'no-empty-function': 'error',
  'no-eval': 'error',
  'no-extend-native': 'error',
  'no-fallthrough': ['error', { commentPattern: 'fall ?through' }],
  'no-implied-eval': 'error',
  'no-nested-ternary': 'error',
  'no-new-func': 'error',
  'no-new-object': 'error',
  'no-regex-spaces': 'off',
  'no-self-assign': ['error', { props: true }],
  'no-shadow': 'error',
  'no-throw-literal': 'error',
  'no-undef': 'error',
  'no-unsafe-negation': 'error',
  'no-unused-vars': [
    'error',
    {
      vars: 'all',
      args: 'all',
      varsIgnorePattern: '_unused$',
      argsIgnorePattern: '_unused$'
    }
  ],
  'no-var': 'error',
  'object-shorthand': ['error', 'always'],
  'prefer-const': 'error',
  'prefer-rest-params': 'error',
  'prefer-spread': 'error',
  'preserve-caught-error': 'off',
  'symbol-description': 'error'
};

// Specific modules, globals, etc. that we don't want to use in this project.

const allNodeCoreModules = [
  'assert', 'async_hooks', 'buffer', 'child_process', 'cluster',
  'console', 'constants', 'crypto', 'dgram', 'diagnostics_channel',
  'dns', 'domain', 'events', 'fs', 'http', 'http2', 'https',
  'inspector', 'module', 'net', 'os', 'path', 'perf_hooks', 'process',
  'punycode', 'querystring', 'readline', 'repl', 'stream',
  'string_decoder', 'timers', 'tls', 'trace_events', 'tty', 'url',
  'util', 'v8', 'vm', 'wasi', 'worker_threads', 'zlib'
];
const bareCoreModuleRegex = `^(${allNodeCoreModules.join('|')})(/|$)`;

const disallowedFunctionality = {
  'no-restricted-imports': [
    'error',
    {
      patterns: [
        {
          regex:   bareCoreModuleRegex,
          message: 'Use `node:` prefix on core Node module imports.'
        }
      ]
    }
  ]
};

// The library (`lib/`) is runtime-neutral: it runs unchanged in Node and in a
// browser. See `docs/development/coding-guidelines/javascript.md`. Note: rule
// options replace rather than merge, so this repeats the bare-module pattern.
const libraryMessage = 'The library is runtime-neutral; Node modules belong in `bin/`.';
const disallowedFunctionalityLibrary = {
  'no-restricted-imports': [
    'error',
    {
      patterns: [
        { regex: '^node:',            message: libraryMessage },
        { regex: bareCoreModuleRegex, message: libraryMessage }
      ]
    }
  ]
};

// The `_model_*` members are the value model's accessor protocol (see the
// coding guidelines), whether written as a plain name (`x._model_length`) or
// as a computed string (`x['_model_[]']`). Only the expression evaluator reads
// them on a value other than `this`; that directory gets its own block below,
// without this selector.
const modelAccessSelector =
  ':not(AssignmentExpression) > MemberExpression[object.type!=ThisExpression][object.type!=Super]'
  + ':matches([computed=false][property.name=/^_model_/], [computed=true][property.value=/^_model_/])';
const modelAccessMessage = 'Only access `_model_*` (value model protocol) on `this`, except in the expression evaluator.';

const disallowedFunctionalityNonTesting = {
  'no-restricted-syntax': [
    'error',
    {
      selector: 'MemberExpression[property.name=/^_testing_/]',
      message:  'Only access `_testing_*` inside unit test files.'
    },
    {
      selector: 'ImportDeclaration[source.value=/^#tests\\u002f/]',
      message:  'Only import `#tests` modules inside other test-related files.'
    },
    {
      selector: ':not(AssignmentExpression) > MemberExpression[property.name=/^_prot_/][object.type!=ThisExpression]',
      message:  'Only access `_prot_*` (protected method) on `this`.'
    },
    {
      selector: ':not(AssignmentExpression) > MemberExpression[property.name=/^_impl_/][object.type!=ThisExpression][object.type!=Super]',
      message:  'Only access `_impl_*` (subclass-implementation method) on `this`.'
    },
    {
      selector: modelAccessSelector,
      message:  modelAccessMessage
    }
  ]
};

// Every library class freezes itself, in a `static { Object.freeze(this); }`
// block at the end of the class (see the coding guidelines). This flags any
// class body with no such block. Note: rule options replace rather than merge,
// so this repeats the non-testing restrictions.
const freezeBlockSelector =
  'ClassBody:not(:has(StaticBlock > ExpressionStatement > CallExpression'
  + '[callee.object.name="Object"][callee.property.name="freeze"] > ThisExpression))';
// The library reports every problem through its own error classes (see the
// coding guidelines, "Errors"): never a bare host error.
const hostErrorSelector = 'NewExpression[callee.name=/^(Error|TypeError|RangeError)$/]';

const disallowedSyntaxLibrary = {
  'no-restricted-syntax': [
    'error',
    ...disallowedFunctionalityNonTesting['no-restricted-syntax'].slice(1),
    {
      selector: freezeBlockSelector,
      message:  'Library classes must end with `static { Object.freeze(this); }`.'
    },
    {
      selector: hostErrorSelector,
      message:  'Throw a `Fabrival*Error` from `lib/error/` (via a factory), not a host error.'
    }
  ]
};

// `@this/data-model`'s `FabricArray` stores its elements in a JS array with
// holes, which may be billions of slots long, and is the only code that
// touches that storage (it is `#private`). In its file, none of the
// constructs that walk every index (and so cost per slot) or read a hole as
// `undefined`: array iteration and copying methods, `Array.from()`,
// `Object.entries()` and `Object.values()`, spread, `for...of`, `for...in`,
// and array destructuring. The storage is visited by index or through
// `Object.keys()`. See the class header.
const holeyArrayMethods =
  'at|concat|copyWithin|entries|every|fill|filter|find|findIndex|findLast'
  + '|findLastIndex|flat|flatMap|forEach|includes|indexOf|join|keys'
  + '|lastIndexOf|map|reduce|reduceRight|reverse|slice|some|sort|splice'
  + '|toReversed|toSorted|toSpliced|values|with';
const holeyArrayMessage = 'In `FabricArray`, visit storage by index or through `Object.keys()` only: this walks every index or reads holes as `undefined`.';
const holeyArraySyntax = [
  `CallExpression > MemberExpression.callee[object.name!=/^(Array|Object)$/][property.name=/^(${holeyArrayMethods})$/]`,
  'CallExpression > MemberExpression.callee[object.name="Array"][property.name="from"]',
  'CallExpression > MemberExpression.callee[object.name="Object"][property.name=/^(entries|values)$/]',
  'SpreadElement',
  'ForOfStatement',
  'ForInStatement',
  'ArrayPattern'
].map((selector) => ({ selector, message: holeyArrayMessage }));

// Handy links:
//
// * JSDoc plugin for ESLint: <https://github.com/gajus/eslint-plugin-jsdoc>
// * JSDoc: <https://jsdoc.app/>
// * The Closure type system:
//   <https://github.com/google/closure-compiler/wiki/Types-in-the-Closure-Type-System>
const jsdocRules = {
  // TypeScript's built-in utility and library types that the JSDoc uses; the
  // plugin does not know them on its own.
  'jsdoc/no-undefined-types': [
    'warn',
    {
      definedTypes: ['ReadonlyArray', 'ReadonlyMap', 'InstanceType', 'Iterator']
    }
  ],
  'jsdoc/no-multi-asterisks': [
    'error',
    {
      allowWhitespace: true
    }
  ],
  'jsdoc/require-jsdoc': [
    'warn',
    {
      require: {
        ArrowFunctionExpression: false,
        ClassDeclaration: true,
        ClassExpression: false,
        FunctionDeclaration: false,
        FunctionExpression: false,
        MethodDefinition: true
      }
    }
  ],
  'jsdoc/reject-any-type': [
    'off'
  ],
  'jsdoc/reject-function-type': [
    'off'
  ],
  'jsdoc/require-property': [
    'off'
  ],
  'jsdoc/tag-lines': [
    'warn',
    'any',
    {
      startLines: 1
    }
  ]
};

// Local rule: `switch` case style. Every `case` (and `default`) body is a
// braced block, with exactly one blank line between consecutive case blocks;
// the one exception is a `switch` whose cases are all simple one-liners (one
// or two `return`/`throw`/`break`/`continue`/expression statements on the
// `case` line itself), which stay unbraced with no blank lines between. A
// label with no body, stacked before another label, belongs to that next
// case. See `docs/development/coding-guidelines/javascript.md`.
const ONE_LINER_TYPES = new Set([
  'ReturnStatement', 'ThrowStatement', 'BreakStatement', 'ContinueStatement',
  'ExpressionStatement'
]);

const switchCaseStyleRule = {
  meta: {
    type:   'layout',
    docs:   {
      description: 'Braced, blank-line-separated `case`s, or all one-liners.'
    },
    schema: []
  },
  create(context) {
    const { sourceCode } = context;

    const kindOf = (node) => {
      const { consequent } = node;

      if ((consequent.length === 1)
          && (consequent[0].type === 'BlockStatement')) {
        return 'block';
      }

      const sameLine = consequent.every((stmt) => (
        ONE_LINER_TYPES.has(stmt.type)
          && (stmt.loc.start.line === node.loc.start.line)
      ));

      return ((consequent.length >= 1) && (consequent.length <= 2) && sameLine)
        ? 'one-liner'
        : 'other';
    };

    // Counts the blank lines strictly between the end of one node and the
    // start of another.
    const blankLinesBetween = (before, after) => {
      const lines = sourceCode.lines.slice(
        before.loc.end.line, after.loc.start.line - 1);
      return lines.filter((line) => line.trim() === '').length;
    };

    return {
      SwitchStatement(node) {
        // Each `case` label on its own line, and no comment riding a `case`
        // line: a comment about a case goes on the line above it.
        for (const [i, c] of node.cases.entries()) {
          const prev = node.cases[i - 1];
          if (prev && (prev.loc.start.line === c.loc.start.line)) {
            context.report({ node: c, message: 'Each `case` on its own line.' });
          }
          const riding = sourceCode.getAllComments().some((comment) => (
            (comment.loc.start.line === c.loc.start.line)
              && (comment.loc.start.column > c.loc.start.column)
          ));
          if (riding) {
            context.report({
              node: c, message: 'A comment about a `case` goes above it.'
            });
          }
        }
        // Group stacked labels: a bodiless `case` joins the next one.
        const groups = [];
        let   group  = [];

        for (const c of node.cases) {
          group.push(c);
          if (c.consequent.length !== 0) {
            groups.push(group);
            group = [];
          }
        }

        if (group.length !== 0) {
          groups.push(group);
        }

        if (groups.length === 0) {
          return;
        }

        const kinds  = groups.map((g) => kindOf(g[g.length - 1]));
        const report = (g, message) => context.report({ node: g[0], message });
        const gap    = (i) => {
          const prev = groups[i - 1];
          return blankLinesBetween(prev[prev.length - 1], groups[i][0]);
        };

        if (kinds.every((k) => k === 'one-liner')) {
          for (let i = 1; i < groups.length; i++) {
            if (gap(i) !== 0) {
              report(groups[i], 'No blank lines between one-liner `case`s.');
              return;
            }
          }
          return;
        }

        for (const [i, g] of groups.entries()) {
          if (kinds[i] !== 'block') {
            report(g, 'Wrap this `case` body in braces; every `case` is braced unless all are one-liners.');
            return;
          } else if ((i > 0) && (gap(i) !== 1)) {
            report(g, 'Exactly one blank line between braced `case` blocks.');
            return;
          }
        }
      }
    };
  }
};

// `@this/data-model`'s `FabricBytes` has two methods that skip a copy on a
// promise their caller makes: `dangerouslyBorrowBytes()` lends out a value's
// storage to a caller that only reads it, and `dangerouslyAdoptBytes()` takes
// over an array its caller never uses again. Each is allowed only in the files
// listed for it here; a new use is a deliberate act: add the file, with a
// comment at the use saying what keeps it safe. Paths are relative to `src/`,
// and apply in each JS tree. Any other `dangerously*` member is reported until
// it is listed.
const dangerousCallFiles = {
  // Each only reads the storage, during the call: the hashers (the `fid1`
  // sink's `appendBytes()`, which copies it or hands it to the hasher's
  // `update()`; and the `sha256` digest), the writers' encoders (`Hex` and
  // `Base64Url`), and the method's own tests.
  dangerouslyBorrowBytes: [
    'codec-fval1/export/Fval1Stringifier.js',
    'codec-fvj1/export/Fvj1Stringifier.js',
    'hash-fid1/private/ByteSink.js',
    'hash-sha256/export/HashSha256.js',
    'data-model/test/FabricBytes.test.js',
    'hash-fid1/test/ByteSink.test.js'
  ],

  // Each hands over an array it decoded into and uses no further: the FVAL1
  // hash-form payloads and the FVJ1 base64url states; and the method's own
  // tests.
  dangerouslyAdoptBytes: [
    'codec-fvj1/private/Fvj1Decoder.js',
    'parser/export/BaseValueParser.js',
    'data-model/test/FabricBytes.test.js'
  ]
};

const dangerousCallsRule = {
  meta: {
    type:   'problem',
    schema: []
  },
  create(context) {
    const path = context.filename.replaceAll('\\', '/');
    const allowedHere = (name) => (dangerousCallFiles[name] ?? []).some(
      (file) => jsTrees.some((tree) => path.endsWith(`/${tree}/${file}`)));

    return {
      MemberExpression(node) {
        const name = (node.property.type === 'Identifier')
          ? node.property.name
          : node.property.value;

        if ((typeof name === 'string') && /^dangerously[A-Z]/.test(name)
            && !allowedHere(name)) {
          context.report({
            node,
            message: `\`${name}()\` skips a copy of a \`bytes\` value's storage, `
              + 'on a promise its caller must keep (see `FabricBytes`); a new '
              + 'use must be added deliberately to `dangerousCallFiles` in '
              + '`src/eslint.config.mjs`.'
          });
        }
      }
    };
  }
};

const localPlugin = {
  rules: {
    'dangerous-calls':   dangerousCallsRule,
    'switch-case-style': switchCaseStyleRule
  }
};

// The JS trees, each a directory of `@this/*` packages, and the layout within
// each package: `export/` and `private/` (runtime-neutral library code) with an
// `index.js` entry point, `bin/` (CLI entry points, Node), `test/` (Jest-style
// unit tests), and `bench/` (benchmark cases, runtime-neutral like the library
// files they exercise). `tester/` is test tooling, not a product tree; it is
// covered separately below, though its own `test/` is treated like any other.
const jsTrees = ['fabrival-js', 'fabrival-js-wasm'];
const inTrees = (pattern) => jsTrees.map((tree) => `${tree}/${pattern}`);

export default [
  // Overall config.
  js.configs.recommended,
  jsdocPlugin.configs['flat/recommended'],
  stylisticPlugin.configs['disable-legacy'],
  stylisticPlugin.configs['recommended'],
  {
    ignores: ['fabrival-rust/**', '**/node_modules/**']
  },
  {
    languageOptions: {
      ecmaVersion: 2026,
      globals:     globals.builtin
    },
    plugins: {
      'jsdoc':      jsdocPlugin,
      '@stylistic': stylisticPlugin,
      'local':      localPlugin
    },
    rules: {
      ...stylisticRules,
      ...semanticRules,
      ...disallowedFunctionality,
      ...jsdocRules,
      'local/dangerous-calls':   'error',
      'local/switch-case-style': 'error'
    },
    settings: {
      jsdoc: {
        // Type syntax inside braces is TypeScript's (`typeof X`,
        // `ReadonlyArray<T>`, `import('...').T`), which is what
        // `scripts/dev-typecheck` checks against.
        mode: 'typescript'
      }
    }
  },

  // Library files (each package's `export/`, `private/`, and `index.js`):
  // ECMAScript built-ins only, and self-freezing classes.
  {
    files: [
      ...inTrees('*/export/**/*.{js,mjs,cjs}'),
      ...inTrees('*/private/**/*.{js,mjs,cjs}'),
      ...inTrees('*/index.js')
    ],
    rules: {
      ...disallowedFunctionalityNonTesting,
      ...disallowedFunctionalityLibrary,
      ...disallowedSyntaxLibrary
    }
  },

  // The CLI's conversation with the terminal, `@this/fvi`'s
  // `TerminalQuery`: the one file outside `bin/` that touches Node modules,
  // kept out of `bin/` so that it is a class of its own beside the pure
  // `TerminalReply` and `ColorMode` (see the coding guidelines, "Runtime
  // neutrality"). It may import the filesystem and tty modules and nothing
  // else from Node.
  {
    files: inTrees('fvi/private/TerminalQuery.js'),
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { regex: '^node:(?!(fs|tty)$)', message: libraryMessage },
            { regex: bareCoreModuleRegex, message: libraryMessage }
          ]
        }
      ]
    }
  },

  // The expression evaluator: the one place that reads `_model_*` members on
  // arbitrary values. Same rules as the library block, minus that selector.
  {
    files: [...inTrees('expression/export/**/*.{js,mjs,cjs}'), ...inTrees('expression/private/**/*.{js,mjs,cjs}')],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...disallowedSyntaxLibrary['no-restricted-syntax'].slice(1).filter((r) => r.selector !== modelAccessSelector)
      ]
    }
  },

  // `FabricArray`, whose storage is an array with holes: the library rules
  // plus the holey-array ones above.
  {
    files: inTrees('data-model/export/FabricArray.js'),
    rules: {
      'no-restricted-syntax': [
        ...disallowedSyntaxLibrary['no-restricted-syntax'],
        ...holeyArraySyntax
      ]
    }
  },

  // Benchmark cases (each package's `bench/`): data and writing functions that
  // the runner in `tester/bench/` times. Runtime-neutral, like the library
  // files they exercise, and held to the non-testing rules.
  {
    files: inTrees('*/bench/**/*.bench.{js,mjs,cjs}'),
    rules: {
      ...disallowedFunctionalityNonTesting,
      ...disallowedFunctionalityLibrary
    }
  },

  // CLI and other Node-hosted files. A CLI writes to the console, so that is
  // allowed here.
  {
    files: inTrees('*/bin/**/*.{js,mjs,cjs}'),
    languageOptions: {
      globals: {
        ...globals.node,
        // Defined at bundle time by the standalone build
        // (`src/tester/build/build-sea.js`); undefined otherwise.
        FVI_VERSION: 'readonly'
      }
    },
    rules: {
      ...disallowedFunctionalityNonTesting,
      'no-console': 'off'
    }
  },

  // Config files.
  {
    files: ['**/*.config.{js,mjs,cjs}'],
    languageOptions: {
      globals: globals.node
    },
    rules: {
      '@stylistic/max-len': [
        'error',
        {
          ...stylisticRules['@stylistic/max-len'][1],
          comments: 80
        }
      ]
    }
  },

  // Test tooling: Node scripts, plus the browser harness.
  {
    files: ['tester/**/*.{js,mjs,cjs}'],
    languageOptions: {
      globals: globals.node
    },
    rules: {
      'no-console': 'off'
    }
  },
  {
    files: ['tester/browser/shim.js'],
    languageOptions: {
      globals: globals.browser
    }
  },

  // Testing files.
  {
    files: [
      ...inTrees('*/test/**/*.test.{js,mjs,cjs}'),
      'tester/test/**/*.test.{js,mjs,cjs}'
    ],
    ...jestPlugin.configs['flat/recommended'],
    plugins: {
      jest: jestPlugin
    },
    languageOptions: {
      globals: globals.jest
    },
    rules: {
      'jsdoc/require-jsdoc':    'off',
      'jest/no-disabled-tests': 'error',
      'jest/no-focused-tests':  'error', // That is, no `.only...`.

      // Long test names (on `test(...)` and `describe(...)` lines) are a
      // sanctioned exception to the line length limit, like long strings.
      '@stylistic/max-len': [
        'error',
        {
          ...stylisticRules['@stylistic/max-len'][1],
          ignorePattern: '^\\s*(test|describe|it)(\\.each)?\\('
        }
      ]
    }
  }
];
