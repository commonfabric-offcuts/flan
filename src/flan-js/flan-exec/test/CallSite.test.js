import { CallSite } from '#p/CallSite';

const SPAN = Object.freeze({ path: 'p', start: 1, length: 2 });

/**
 * Makes the frame which a site has for a built-in method.
 *
 * @param {string} name The method's name.
 * @returns {*} The frame.
 */
const frameOf = (name) =>
  ({ span: { path: 'core:base' }, name, builtIn: true });

describe('CallSite', () => {
  test('has what it was made with, and by default no built-ins', () => {
    const site = new CallSite(SPAN, 'map');

    expect(site.span).toBe(SPAN);
    expect(site.name).toBe('map');
    expect(site.builtIns).toEqual([]);
    expect(site.isOf(site)).toBe(true);
    expect(site.isOf(new CallSite(SPAN, 'map'))).toBe(false);
    expect(new CallSite(null).name).toBeNull();
  });

  test('`calledBack()` has the method\'s frame, once, and is of the same call', () => {
    const site = new CallSite(SPAN, 'map');
    const back = site.calledBack();

    expect(back.span).toBe(SPAN);
    expect(back.builtIns).toEqual([frameOf('map')]);
    expect(back.isOf(site)).toBe(true);
    expect(back.calledBack()).toBe(back);
  });

  test('`calledBack()` of a site which calls no method is the site', () => {
    const site = new CallSite(SPAN);

    expect(site.calledBack()).toBe(site);
  });

  test('`calledBackInCheck()` has a guard\'s frame before what made the call', () => {
    const site  = new CallSite(SPAN, 'map');
    const check = site.calledBack().calledBackInCheck();

    expect(site.calledBackInCheck().builtIns)
      .toEqual([frameOf('assertAccepts')]);
    expect(check.builtIns).toEqual([frameOf('assertAccepts'), frameOf('map')]);
    expect(check.calledBack()).toBe(check);
  });

  test('`isOutermost` is as it was made, and so for the calls a built-in makes', () => {
    const site = new CallSite(null, 'op ()', CallSite.NONE, null, true);

    expect(new CallSite(SPAN, 'map').isOutermost).toBe(false);
    expect(site.isOutermost).toBe(true);
    expect(site.calledBack().isOutermost).toBe(true);
    expect(site.calledBackInCheck().isOutermost).toBe(true);
  });

  test('`builtInFrame()` takes another source', () => {
    expect(CallSite.builtInFrame('modeOf', 'core:tty')).toEqual(
      { span: { path: 'core:tty' }, name: 'modeOf', builtIn: true });
  });
});
