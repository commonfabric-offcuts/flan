/**
 * Tests the facts of the built-in classes which the reference is made from and
 * checked against, the test tooling's `BuiltInClasses`, over the classes
 * themselves; and that a skeleton can declare every one of them.
 */

import * as dataModel from '@this/data-model';
import { TopLevelBlocks, UniversalPrelude } from '@this/flan-ast';
import '@this/flan-exec';
import { FlanParser } from '@this/flan-parse';
import * as stdBuiltins from '@this/std-builtins';
import * as stdCore from '@this/std-core';
import { BuiltInClasses } from 'flan-tester/reference/BuiltInClasses.js';
import { ModuleReader } from 'flan-tester/reference/ModuleReader.js';
import { SkeletonUtil } from 'flan-tester/reference/SkeletonUtil.js';

/** The record of `core:base`. */
const RECORD = /** @type {*} */ (stdBuiltins.CoreSources.recordElseNull(
  'base', stdCore.FabricIntrinsics.STANDARD));

/** The reader of the facts. */
const CLASSES = new BuiltInClasses({ ...dataModel, UniversalPrelude },
  [...RECORD.keys()].map((key) => RECORD.getElseNull(key)),
  [dataModel, stdBuiltins, stdCore].flatMap((m) => Object.values(m)));

/** The facts of every built-in class, by name. */
const FACTS = CLASSES.facts();

/** The names of every one. */
const NAMES = [...FACTS.keys()];

/**
 * Gets the facts of one class.
 *
 * @param {string} name Its name.
 * @returns {*} The facts.
 */
const factsOf = (name) => FACTS.get(name);

test('there are the facts of each class', () => {
  expect(NAMES.toSorted()).toStrictEqual([...RECORD.keys()].toSorted());
});

test('the facts say where a class is in the tree', () => {
  expect(factsOf('Any')).toMatchObject({
    superclassName: null, subclassNames: ['Iota', 'Object', 'Value'],
    isSealed: true, isFinal: false, isInPrelude: true
  });
  expect(factsOf('Object')).toMatchObject({ isSealed: false, isFinal: false });
  expect(factsOf('InputStream')).toMatchObject({
    superclassName: 'Object', subclassNames: ['RewindableInputStream'],
    isSealed: true, isFinal: false, isInPrelude: false
  });
  expect(factsOf('String')).toMatchObject(
    { superclassName: 'Value', isSealed: false, isFinal: true });
});

test('the facts say which classes `new` makes instances of', () => {
  expect(NAMES.filter((name) => factsOf(name).isConstructable).toSorted())
    .toStrictEqual(['Error', 'RewindableInputStream']);
});

test('a method is of the class which defines it first', () => {
  const { methods, inherited } = factsOf('RewindableInputStream');

  // It does `.close()` and the rest another way, which is no method of its own.
  expect([...methods.keys()].toSorted()).toStrictEqual(['get location', 'mark']);
  expect(inherited.map((i) => i.className))
    .toStrictEqual(['InputStream', 'Object', 'Any']);
  expect(inherited[0].methodNames).toContain('close');
  expect(inherited[1].methodNames).toStrictEqual(['get iota']);
});

test('a default is of each class which defines it anew', () => {
  const inheritedBy = (name) =>
    factsOf(name).inherited.flatMap((i) => i.methodNames);

  expect(factsOf('String').methods.has('op as')).toBe(true);
  expect(inheritedBy('String')).not.toContain('op as');
  expect(inheritedBy('Iota')).toContain('op as');
});

test('a method has the arguments which the runtime checks', () => {
  const shapeOf = (name, key) =>
    SkeletonUtil.argsWritten(factsOf(name).methods.get(key));

  expect(shapeOf('String', 'get length')).toBe('()');
  expect(shapeOf('String', 'op [..]')).toBe('(-, ?-)');
  expect(shapeOf('String', 'locate')).toBe('(-, from: ?-)');
  expect(shapeOf('Array', 'append')).toBe('(...-)');
  expect(shapeOf('Function', 'op ()')).toBe('(...-, ...: -)');
});

test.each`
  name          | methods
  ${'debug'}    | ${['write(-, -, incrementalWrites: ?-, indent: ?-, layout: ?-, palette: ?-, prefixed: ?-, width: ?-)']}
  ${'flanCode'} | ${['parse(-, form: ?-, itemName: ?-, path: ?-, prelude: ?-)', 'readToEnd(-)']}
  ${'json'}     | ${['parse(-, path: ?-)', 'readToEnd(-)', 'reader(-)', 'write(-, -, incrementalWrites: ?-, indent: ?-, layout: ?-, palette: ?-, prefixed: ?-, width: ?-)']}
  ${'string'}   | ${['parse(-, path: ?-)', 'readToEnd(-)', 'reader(-, split: ?-)']}
`('the data format `$name` has methods beyond those of `Pickle`', ({ name, methods }) => {
  const value = stdBuiltins.FabricDataFormats.forNameElseNull(name);
  const facts = /** @type {*} */ (CLASSES.valueElseNull(value));

  expect(facts.value).toBe(value);
  expect(facts.className).toBe('Pickle');
  expect([...facts.methods].map(([key, shape]) =>
    `${key}${SkeletonUtil.argsWritten(shape)}`).toSorted())
    .toStrictEqual(methods);

  const cls = facts.asClass('K');

  expect(cls).toMatchObject(
    { name: 'K', superclassName: 'Pickle', isFinal: true });
  expect(cls.inherited.map((i) => i.className)).toStrictEqual(['Pickle', 'Any']);
  expect(cls.inherited[0].methodNames).toContain('get tag');
});

test('a value whose methods are its class\'s has no facts', () => {
  for (const value of [
    dataModel.FabricInt.from(1), new dataModel.FabricRecord([]),
    stdCore.FabricIntrinsics.STANDARD
  ]) {
    expect(CLASSES.valueElseNull(value)).toBeNull();
  }
});

test.each(NAMES)('a skeleton can declare `%s`', (name) => {
  const facts   = factsOf(name);
  const body    = SkeletonUtil.BODY;
  const doc     = '---\nA doc.\n---\n';
  const memberDoc = '---\nA doc.\n\n```console\n$ x\n```\n---\n';
  const over    = facts.superclassName;
  const imports = ((over === null) || factsOf(over).isInPrelude)
    ? ''
    : `import { ${over} } from core:base\n\n`;
  const members = [...facts.methods].map(([key, shape]) =>
    `${memberDoc}public "${key}"${SkeletonUtil.argsWritten(shape)} :: void ${body}`);

  if (facts.isConstructable) {
    members.unshift(`${memberDoc}constructor() ${body}`);
  }

  const cls = new ModuleReader(
    { FabricFunction: dataModel.FabricFunction, FlanParser, TopLevelBlocks },
    {
      scheme:       'core',
      name:         'base',
      sourcePath:   `${name}.flan`,
      text:         `${imports}${doc}export ${facts.isFinal ? 'final ' : ''}class ${
        name}${(over === null) ? '' : ` extends ${over}`} {\n${
        members.join('\n\n')}\n}\n`,
      builtInClass: facts
    }).readClass();

  expect(cls.methods.length).toBe(facts.methods.size);
});
