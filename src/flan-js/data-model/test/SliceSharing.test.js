import { SliceSharing } from '#p/SliceSharing';

test('shares at least half, but nothing small', () => {
  const small = SliceSharing.SMALL;

  for (let stored = 0; stored < (small * 4); stored++) {
    for (let shown = 0; shown <= stored; shown++) {
      expect(SliceSharing.isShared(shown, stored))
        .toBe((shown > small) && (shown >= (stored / 2)));
    }
  }
});
