/**
 * Delivers a text in small chunks of varying sizes (1 to 3 characters,
 * cycling), so that chunk boundaries fall inside tokens: a chunk source for
 * the unit tests of the readers, which take a text as a string or as an
 * iterator of chunks.
 *
 * @param {string} text The text.
 * @yields {string} The chunks.
 */
export function* chunkySource(text) {
  const sizes = [1, 3, 2, 1, 2, 3];
  let   at    = 0;
  let   n     = 0;

  while (at < text.length) {
    const size = sizes[n++ % sizes.length];
    yield text.slice(at, at + size);
    at += size;
  }
}
