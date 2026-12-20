import { RecordFields } from 'flan-tester/reference/RecordFields.js';

/**
 * Makes a field with no fields of its own.
 *
 * @param {string} key The key.
 * @param {string} type The type.
 * @returns {object} The field.
 */
const fieldOf = (key, type) => ({ key, type, fields: [] });

describe('constructor()', () => {
  test('takes the list which ends a description', () => {
    const list   = '* `a :: Int`: An a,\n  over lines.\n\n* `b :: X | @y`:\n  A b.';
    const fields = new RecordFields(`A. B.\n\n${list}`);

    expect(fields.description).toBe('A. B.');
    expect(fields.list).toBe(list);
    expect(fields.malformed).toStrictEqual([]);
    expect(fields.fields)
      .toStrictEqual([fieldOf('a', 'Int'), fieldOf('b', 'X | @y')]);
  });

  test('takes nested lists of fields, and leaves others as text', () => {
    const { fields, malformed } = new RecordFields(
      '* `a :: Record`: An a.\n  * `b :: Record`: A b:\n    * `c :: Int`: A c.\n'
      + '  * `d :: Int`: A d:\n    * One.\n    * Two.\n* `e :: Int`: An e.');

    expect(malformed).toStrictEqual([]);
    expect(fields).toStrictEqual([
      {
        key:    'a',
        type:   'Record',
        fields: [
          { key: 'b', type: 'Record', fields: [fieldOf('c', 'Int')] },
          fieldOf('d', 'Int')
        ]
      },
      fieldOf('e', 'Int')
    ]);
  });

  test.each([
    ['no list', 'A. B.'],
    ['a list which is not of fields', 'A.\n\n* `b`: A b.\n* C.'],
    ['a list of fields which does not end it', 'A.\n\n* `b :: Int`: A b.\n\nC.']
  ])('finds no fields in a description with %s', (what_unused, text) => {
    const fields = new RecordFields(text);

    expect(fields.description).toBe(text);
    expect(fields.list).toBe('');
    expect(fields.fields).toStrictEqual([]);
  });

  test('notes each item of a list of fields which is not one', () => {
    const { fields, malformed } = new RecordFields(
      '* `a`: An a.\n* `b :: Record`: A b.\n  * `c :: Int` A c.\n  * `d :: Int`: A d.');

    expect(malformed).toStrictEqual(['* `a`: An a.', '* `c :: Int` A c.']);
    expect(fields).toStrictEqual(
      [{ key: 'b', type: 'Record', fields: [fieldOf('d', 'Int')] }]);
  });
});
