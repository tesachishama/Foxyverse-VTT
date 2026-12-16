// The size of an image read from its first bytes, without decoding it (PNG, JPEG, WebP, GIF), and the size a map may have.
// Pure (no DOM): shared by the page (files picked before they are sent) and the server (images from a link, Universal VTT maps).
// A browser cannot open a very big image (27 648 × 19 200 px fails), and the error it gives says nothing: this says how big it is.

export const MAP_MAX_SIDE = 16384;           // pixels on one side (what browsers decode)
export const MAP_MAX_PIXELS = 268_435_456;   // 16384 × 16384, about 268 Mpx
export const MAP_ADVISED_SIDE = 8000;        // what to aim for

const u16be = (b, i) => (b[i] << 8) | b[i + 1];
const u32be = (b, i) => ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
const u16le = (b, i) => b[i] | (b[i + 1] << 8);
const u24le = (b, i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
const ascii = (b, i, n) => String.fromCharCode(...b.subarray(i, i + n));

/** bytes: a Uint8Array (or Buffer) with the start of the file. Returns { w, h, type } or null (not an image this knows, or cut too short). */
export function headerImageSize(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b.length >= 24 && b[0] === 0x89 && ascii(b, 1, 3) === 'PNG' && ascii(b, 12, 4) === 'IHDR') return { w: u32be(b, 16), h: u32be(b, 20), type: 'png' };
  if (b.length >= 10 && ascii(b, 0, 4) === 'GIF8') return { w: u16le(b, 6), h: u16le(b, 8), type: 'gif' };
  if (b.length >= 30 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') {
    const kind = ascii(b, 12, 4);
    if (kind === 'VP8 ') return { w: u16le(b, 26) & 0x3fff, h: u16le(b, 28) & 0x3fff, type: 'webp' };
    if (kind === 'VP8L') { const v = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24); return { w: (v & 0x3fff) + 1, h: ((v >>> 14) & 0x3fff) + 1, type: 'webp' }; }
    if (kind === 'VP8X') return { w: u24le(b, 24) + 1, h: u24le(b, 27) + 1, type: 'webp' };
    return null;
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1];
      if (m === 0xff) { i++; continue; }                       // padding
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; } // no length
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: u16be(b, i + 7), h: u16be(b, i + 5), type: 'jpg' };
      i += 2 + u16be(b, i + 2);
    }
    return null;
  }
  return null;
}

/** A map image too big for browsers: { w, h } (the size found), else null. */
export const mapTooBig = (w, h) => (w > MAP_MAX_SIDE || h > MAP_MAX_SIDE || w * h > MAP_MAX_PIXELS ? { w, h } : null);

/**
 * The part of an image that fills a square without stretching it (CSS "object-fit: cover", 0.6.4): its middle square, { sx, sy, sw, sh }
 * for canvas drawImage. An image with no size yet (an SVG without width and height) is taken whole.
 */
export function coverCrop(w, h) {
  if (!(w > 0) || !(h > 0)) return null;
  const s = Math.min(w, h);
  return { sx: (w - s) / 2, sy: (h - s) / 2, sw: s, sh: s };
}
