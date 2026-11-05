import { TagSyntax } from '@this/util';

describe('isTag()', () => {
  test.each`
    text                      | expected
    ${'fid1'}                 | ${true}
    ${'sha256'}               | ${true}
    ${'quote'}                | ${true}
    ${'widget'}               | ${true}
    ${'Bytes@1'}              | ${true}
    ${'Donut@2'}              | ${true}
    ${'x@10'}                 | ${true}
    ${'a.Widget@2'}           | ${true}
    ${'com.example.Widget@2'} | ${true}
    ${'A.b.c@1'}              | ${true}
    ${'a.widget@99'}          | ${true}
    ${'a'.repeat(300)}        | ${true}
    ${''}                     | ${false}
    ${'core.Globals'}         | ${false}
    ${'a.b'}                  | ${false}
    ${'Donut@0'}              | ${false}
    ${'Donut@01'}             | ${false}
    ${'Donut@'}               | ${false}
    ${'Donut@x'}              | ${false}
    ${'@1'}                   | ${false}
    ${'1a'}                   | ${false}
    ${'a.1b@1'}               | ${false}
    ${'a..b@1'}               | ${false}
    ${'.a@1'}                 | ${false}
    ${'a.@1'}                 | ${false}
    ${'a@1.b@1'}              | ${false}
    ${'x-y'}                  | ${false}
    ${'Odd Tag'}              | ${false}
    ${'a_b'}                  | ${false}
    ${'é'}                    | ${false}
    ${'a\n'}                  | ${false}
  `('returns $expected for $text', ({ text, expected }) => {
    expect(TagSyntax.isTag(text)).toBe(expected);
  });
});
