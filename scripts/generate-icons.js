/**
 * generate-icons.js
 * Generates public/icons/icon-192.png and icon-512.png using only
 * Node.js built-in modules (zlib for DEFLATE, no external dependencies).
 *
 * Design: red (#FF0000) rounded-rect background with white "YT" pixel text.
 *
 * Usage:  node scripts/generate-icons.js
 */

import { deflateSync } from 'zlib';
import { writeFileSync, mkdirSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ICONS_DIR = join(__dirname, '../public/icons');

// ---------------------------------------------------------------------------
// 5×7 pixel-art glyphs for "Y" and "T"
// ---------------------------------------------------------------------------
const GLYPHS = {
  Y: [
    [1, 0, 0, 0, 1],
    [1, 0, 0, 0, 1],
    [0, 1, 0, 1, 0],
    [0, 0, 1, 0, 0],
    [0, 0, 1, 0, 0],
    [0, 0, 1, 0, 0],
    [0, 0, 1, 0, 0],
  ],
  T: [
    [1, 1, 1, 1, 1],
    [0, 0, 1, 0, 0],
    [0, 0, 1, 0, 0],
    [0, 0, 1, 0, 0],
    [0, 0, 1, 0, 0],
    [0, 0, 1, 0, 0],
    [0, 0, 1, 0, 0],
  ],
};

// ---------------------------------------------------------------------------
// Drawing helpers
// ---------------------------------------------------------------------------
function isInRoundedCorner(x, y, size, r) {
  const s = size - 1;
  if (x < r     && y < r     && Math.hypot(x - r,     y - r    ) > r) return true;
  if (x > s - r && y < r     && Math.hypot(x - (s-r), y - r    ) > r) return true;
  if (x < r     && y > s - r && Math.hypot(x - r,     y - (s-r)) > r) return true;
  if (x > s - r && y > s - r && Math.hypot(x - (s-r), y - (s-r)) > r) return true;
  return false;
}

function setPixel(data, size, x, y, r, g, b, a = 255) {
  if (x < 0 || x >= size || y < 0 || y >= size) return;
  const i = (y * size + x) * 4;
  data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a;
}

function drawGlyph(data, size, glyph, ox, oy, scale) {
  for (let gy = 0; gy < glyph.length; gy++) {
    for (let gx = 0; gx < glyph[gy].length; gx++) {
      if (!glyph[gy][gx]) continue;
      for (let py = 0; py < scale; py++) {
        for (let px = 0; px < scale; px++) {
          setPixel(data, size, ox + gx * scale + px, oy + gy * scale + py, 255, 255, 255);
        }
      }
    }
  }
}

function makePixels(size) {
  const data = new Uint8Array(size * size * 4);
  const radius = Math.round(size * 0.14);

  // Background: red with rounded corners (transparent in corners)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      if (isInRoundedCorner(x, y, size, radius)) {
        data[i + 3] = 0; // transparent
      } else {
        data[i] = 0xFF; data[i + 1] = 0x00; data[i + 2] = 0x00; data[i + 3] = 0xFF;
      }
    }
  }

  // "YT" text centred in the icon
  const scale  = Math.max(1, Math.floor(size / 16));
  const charW  = 5 * scale;
  const gap    = scale;
  const charH  = 7 * scale;
  const totalW = charW + gap + charW;
  const startX = Math.floor((size - totalW) / 2);
  const startY = Math.floor((size - charH)  / 2);

  drawGlyph(data, size, GLYPHS.Y, startX,            startY, scale);
  drawGlyph(data, size, GLYPHS.T, startX + charW + gap, startY, scale);

  return data;
}

// ---------------------------------------------------------------------------
// PNG encoder (built-in zlib only)
// ---------------------------------------------------------------------------
function u32be(n) {
  return Buffer.from([(n >>> 24) & 0xFF, (n >>> 16) & 0xFF, (n >>> 8) & 0xFF, n & 0xFF]);
}

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (const b of buf) {
    c ^= b;
    for (let i = 0; i < 8; i++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
  }
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function pngChunk(type, data) {
  const t = Buffer.from(type, 'ascii');
  return Buffer.concat([u32be(data.length), t, data, u32be(crc32(Buffer.concat([t, data])))]);
}

function encodePNG(pixels, size) {
  const sig  = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = pngChunk('IHDR', Buffer.concat([
    u32be(size), u32be(size),
    Buffer.from([8, 6, 0, 0, 0]), // 8-bpc RGBA, deflate, no filter, no interlace
  ]));

  // Add filter byte (0 = None) before each row
  const raw = Buffer.alloc(size * (1 + size * 4));
  for (let y = 0; y < size; y++) {
    raw[y * (1 + size * 4)] = 0;
    for (let x = 0; x < size * 4; x++) {
      raw[y * (1 + size * 4) + 1 + x] = pixels[y * size * 4 + x];
    }
  }
  const idat = pngChunk('IDAT', deflateSync(raw, { level: 9 }));
  const iend = pngChunk('IEND', Buffer.alloc(0));

  return Buffer.concat([sig, ihdr, idat, iend]);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
mkdirSync(ICONS_DIR, { recursive: true });

for (const size of [192, 512]) {
  const pixels = makePixels(size);
  const png    = encodePNG(pixels, size);
  const out    = join(ICONS_DIR, `icon-${size}.png`);
  writeFileSync(out, png);
  console.log(`Written ${out} (${png.length} bytes)`);
}
