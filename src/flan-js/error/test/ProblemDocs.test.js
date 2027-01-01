import { ProblemCatalog } from '@this/error';

import { ProblemDocs } from '#x/ProblemDocs';

describe('ProblemDocs', () => {
  test('documents exactly the problems of the catalog', () => {
    expect(ProblemDocs.names()).toStrictEqual(ProblemCatalog.names());
  });

  test('gives every problem a description', () => {
    for (const name of ProblemDocs.names()) {
      expect(ProblemDocs.docOf(name)).toMatch(/\S/);
    }
  });

  test('has no description of an unknown problem', () => {
    expect(ProblemDocs.docOf('Nope')).toBeNull();
  });

  test('renders every template with no placeholder left over', () => {
    for (const name of ProblemDocs.names()) {
      const templates = ProblemDocs.templatesOf(name);

      expect(templates.length).toBeGreaterThan(0);

      for (const template of templates) {
        expect(template).not.toMatch(/ZQ|QZ/);
      }
    }
  });

  test('writes a placeholder for each field as `<field>`', () => {
    expect(ProblemDocs.templatesOf('SliceEndBeforeStart')).toStrictEqual(
      ['Slice end must not be less than its start (`<start>`); got `<end>`.']);
  });

  test('writes one template per form of a message', () => {
    expect(ProblemDocs.templatesOf('IoFailed')).toStrictEqual([
      'Cannot open file: <code>.', 'Cannot open file.',
      'Cannot get file status: <code>.', 'Cannot get file status.',
      'Cannot read from `<path>`: <code>.',
      'Cannot read from `<objectName>`: <code>.', 'Cannot read: <code>.',
      'Cannot read from `<path>`.', 'Cannot read from `<objectName>`.',
      'Cannot read.',
      'Cannot write to `<path>`: <code>.',
      'Cannot write to `<objectName>`: <code>.', 'Cannot write: <code>.',
      'Cannot write to `<path>`.', 'Cannot write to `<objectName>`.',
      'Cannot write.',
      'Cannot close `<path>`: <code>.',
      'Cannot close `<objectName>`: <code>.', 'Cannot close: <code>.',
      'Cannot close `<path>`.', 'Cannot close `<objectName>`.',
      'Cannot close.'
    ]);
  });

  test('matches a placeholder whose case the message changes', () => {
    expect(ProblemDocs.templatesOf('ClassNotWritable'))
      .toStrictEqual(
        ['Cannot write a value of class `<className>` as <formatName>.']);
  });
});
