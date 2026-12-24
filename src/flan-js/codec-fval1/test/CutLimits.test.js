import { CutLimits } from '@this/codec-fval1';
import { FlanArgError } from '@this/error';

describe('CutLimits', () => {
  test('has the limits it is given', () => {
    const limits = new CutLimits(1, 2, Infinity);

    expect(limits.maxDepth).toBe(1);
    expect(limits.maxItems).toBe(2);
    expect(limits.maxLength).toBe(Infinity);
    expect(limits.maxText).toBe(Infinity);
    expect(limits.maxLines).toBe(Infinity);
    expect(new CutLimits(1, 2, 3, 4).maxText).toBe(4);
    expect(new CutLimits(1, 2, 3, 4, 5).maxLines).toBe(5);
    expect(Object.isFrozen(limits)).toBe(true);
  });

  test.each([0, -1, 1.5, NaN, 2 ** 60, '1', null])('does not take %p as a limit', (bad) => {
    const limit = /** @type {*} */ (bad);

    expect(() => new CutLimits(limit, 1, 1)).toThrow(FlanArgError);
    expect(() => new CutLimits(1, limit, 1)).toThrow(FlanArgError);
    expect(() => new CutLimits(1, 1, limit)).toThrow(FlanArgError);
    expect(() => new CutLimits(1, 1, 1, limit)).toThrow(FlanArgError);
    expect(() => new CutLimits(1, 1, 1, 1, limit)).toThrow(FlanArgError);
  });

  test('is the same as another with each limit the same', () => {
    const limits = new CutLimits(1, 2, 3);

    expect(limits.sameAs(new CutLimits(1, 2, 3))).toBe(true);
    expect(limits.sameAs(new CutLimits(9, 2, 3))).toBe(false);
    expect(limits.sameAs(new CutLimits(1, 9, 3))).toBe(false);
    expect(limits.sameAs(new CutLimits(1, 2, 9))).toBe(false);
    expect(limits.sameAs(new CutLimits(1, 2, 3, 9))).toBe(false);
    expect(limits.sameAs(new CutLimits(1, 2, 3, Infinity, 9))).toBe(false);
    expect(CutLimits.NONE.sameAs(new CutLimits(Infinity, Infinity, Infinity)))
      .toBe(true);
  });
});
