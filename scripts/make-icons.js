/**
 * Generator ikon PNG (180/192/512) untuk PWA & apple-touch-icon.
 * Menggambar ulang desain public/icon.svg ke raster memakai signed-distance field,
 * lalu encode PNG RGBA 8-bit tanpa dependensi eksternal.
 *
 * Jalankan: npm run icons
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT_DIR = path.join(__dirname, '..', 'public');
const TARGETS = [
  { size: 180, file: 'icon-180.png' },
  { size: 192, file: 'icon-192.png' },
  { size: 512, file: 'icon-512.png' }
];

// ---------- PNG encoder minimal ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
  return Buffer.concat([len, tag, data, crc]);
}

function encodePng(size, pixels) {
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0; // filter type 0 (None)
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

// ---------- SDF helpers (koordinat 512x512 seperti icon.svg) ----------
function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }

function roundRectSdf(x, y, x0, y0, w, h, r) {
  const qx = Math.abs(x - (x0 + w / 2)) - (w / 2 - r);
  const qy = Math.abs(y - (y0 + h / 2)) - (h / 2 - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function segDist(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const t = clamp01(((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy));
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

function hexToRgb(hex) {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

function mix(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function render(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const unit = 512 / size; // lebar 1 piksel dalam koordinat 512
  const bg = hexToRgb('#0F1319');
  const gradA = hexToRgb('#4A9EE8');
  const gradB = hexToRgb('#2A6AAA');
  const ring = hexToRgb('#4A9EE8');
  const envelope = hexToRgb('#E4EEF8');
  const flap = hexToRgb('#7EC8F0');
  const dot = hexToRgb('#3DCC8E');

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) * unit;
      const v = (y + 0.5) * unit;
      let r = bg[0];
      let g = bg[1];
      let b = bg[2];
      const apply = (col, cov) => {
        if (cov <= 0) return;
        r += (col[0] - r) * cov;
        g += (col[1] - g) * cov;
        b += (col[2] - b) * cov;
      };
      const strokeCov = (sd, halfW) => clamp01((halfW + unit / 2 - Math.abs(sd)) / unit);
      const fillCov = (sd) => clamp01((unit / 2 - sd) / unit);

      // 1) Kotak gradient lembut di dalam rounded rect (36..476)
      const boxSd = roundRectSdf(u, v, 36, 36, 440, 440, 92);
      if (boxSd < 1) {
        apply(mix(gradA, gradB, clamp01((u + v) / 1024)), fillCov(boxSd) * 0.16);
      }
      // 2) Ring biru
      apply(ring, strokeCov(boxSd, 4));
      // 3) Badan amplop
      apply(envelope, strokeCov(roundRectSdf(u, v, 112, 152, 288, 208, 28), 12));
      // 4) Lipatan amplop (polyline 112,168 -> 256,276 -> 400,168)
      const flapD = Math.min(segDist(u, v, 112, 168, 256, 276), segDist(u, v, 256, 276, 400, 168));
      apply(flap, strokeCov(flapD, 14));
      // 5) Titik status hijau
      apply(dot, fillCov(Math.hypot(u - 388, v - 148) - 24));

      const i = (y * size + x) * 4;
      pixels[i] = Math.max(0, Math.min(255, Math.round(r)));
      pixels[i + 1] = Math.max(0, Math.min(255, Math.round(g)));
      pixels[i + 2] = Math.max(0, Math.min(255, Math.round(b)));
      pixels[i + 3] = 255;
    }
  }
  return pixels;
}

for (const { size, file } of TARGETS) {
  const png = encodePng(size, render(size));
  fs.writeFileSync(path.join(OUT_DIR, file), png);
  console.log(`OK ${file} (${size}x${size}, ${png.length} bytes)`);
}
