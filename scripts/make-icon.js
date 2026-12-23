const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const SIZES = [16, 24, 32, 48, 64, 128, 256];

function crc32(buf) {
  let c;
  const table = crc32.table || (crc32.table = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })());
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function roundRectSdf(x, y, cx, cy, hw, hh, r) {
  const qx = Math.abs(x - cx) - (hw - r);
  const qy = Math.abs(y - cy) - (hh - r);
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}

function offsetPolygonInward(verts, r) {
  const n = verts.length;
  let area = 0;
  const centroid = [0, 0];
  for (let i = 0; i < n; i++) {
    const [x1, y1] = verts[i];
    const [x2, y2] = verts[(i + 1) % n];
    area += x1 * y2 - x2 * y1;
    centroid[0] += x1 / n;
    centroid[1] += y1 / n;
  }
  const lines = [];
  for (let i = 0; i < n; i++) {
    const [x1, y1] = verts[i];
    const [x2, y2] = verts[(i + 1) % n];
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy) || 1;
    let nx = dy / len;
    let ny = -dx / len;
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    const toCenter = (centroid[0] - mx) * nx + (centroid[1] - my) * ny;
    if ((area > 0 && toCenter < 0) || (area < 0 && toCenter > 0)) {
      nx = -nx;
      ny = -ny;
    }
    lines.push({ px: x1 + nx * r, py: y1 + ny * r, dx, dy });
  }
  const inner = [];
  for (let i = 0; i < n; i++) {
    const a = lines[i];
    const b = lines[(i + 1) % n];
    const cross = a.dx * b.dy - a.dy * b.dx;
    const t = ((b.px - a.px) * b.dy - (b.py - a.py) * b.dx) / cross;
    inner.push([a.px + a.dx * t, a.py + a.dy * t]);
  }
  return inner;
}

function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy || 1;
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / len2, 0, 1);
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

function insideTriangle(px, py, tri) {
  const [ax, ay, bx, by, cx, cy] = tri;
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function makeRoundedTriangleTester(verts, radius) {
  const innerVerts = offsetPolygonInward(verts, radius);
  const inner = [
    innerVerts[0][0], innerVerts[0][1],
    innerVerts[1][0], innerVerts[1][1],
    innerVerts[2][0], innerVerts[2][1],
  ];
  return (x, y) => {
    if (insideTriangle(x, y, inner)) return true;
    for (let i = 0; i < 3; i++) {
      const a = innerVerts[i];
      const b = innerVerts[(i + 1) % 3];
      if (distToSegment(x, y, a[0], a[1], b[0], b[1]) <= radius) return true;
    }
    return false;
  };
}

function renderIcon(size) {
  const ss = size <= 32 ? 6 : 4;
  const out = Buffer.alloc(size * size * 4);
  const margin = 0.022;
  const radius = 0.24;
  const cx = 0.5;
  const cy = 0.5;
  const half = 0.5 - margin;

  const triVerts = [
    [0.365, 0.265],
    [0.752, 0.5],
    [0.365, 0.735],
  ];
  const triFill = makeRoundedTriangleTester(triVerts, 0.052);
  const triShadowOffset = 0.026;

  const stops = [
    [0.0, 77, 141, 255],
    [0.5, 110, 107, 255],
    [1.0, 164, 92, 255],
  ];
  const gradientAt = (t) => {
    const tt = clamp(t, 0, 1);
    for (let i = 0; i < stops.length - 1; i++) {
      const a = stops[i];
      const b = stops[i + 1];
      if (tt >= a[0] && tt <= b[0]) {
        const k = (tt - a[0]) / (b[0] - a[0] || 1);
        return [a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k, a[3] + (b[3] - a[3]) * k];
      }
    }
    return [stops[stops.length - 1][1], stops[stops.length - 1][2], stops[stops.length - 1][3]];
  };

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sa = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const x = (px + (sx + 0.5) / ss) / size;
          const y = (py + (sy + 0.5) / ss) / size;
          const sdf = roundRectSdf(x, y, cx, cy, half, half, radius);
          if (sdf > 0) continue;

          const t = clamp((x * 0.45 + y * 0.55 - 0.05) / 0.9, 0, 1);
          let [r, g, b] = gradientAt(t);

          const glow = clamp(1 - Math.hypot(x - 0.22, y - 0.14) / 0.62, 0, 1);
          const glowA = glow * glow * 0.28;
          r += (255 - r) * glowA;
          g += (255 - g) * glowA;
          b += (255 - b) * glowA;

          const depth = clamp(1 - Math.hypot(x - 0.88, y - 0.9) / 0.6, 0, 1);
          const shade = depth * 0.16;
          r *= 1 - shade;
          g *= 1 - shade;
          b *= 1 - shade;

          const edge = -sdf;
          if (edge > 0.008 && edge < 0.026) {
            const k = clamp(1 - Math.abs(edge - 0.017) / 0.009, 0, 1) * 0.22;
            r += (255 - r) * k;
            g += (255 - g) * k;
            b += (255 - b) * k;
          }

          if (triFill(x, y - triShadowOffset)) {
            r *= 0.68;
            g *= 0.68;
            b *= 0.74;
          }

          if (triFill(x, y)) {
            const wt = clamp((y - 0.25) / 0.5, 0, 1);
            r = 255;
            g = 255 - wt * 8;
            b = 255 - wt * 2;
          }

          sr += r;
          sg += g;
          sb += b;
          sa += 255;
        }
      }
      const total = ss * ss;
      const i = (py * size + px) * 4;
      if (sa === 0) continue;
      out[i] = Math.round(sr / total);
      out[i + 1] = Math.round(sg / total);
      out[i + 2] = Math.round(sb / total);
      out[i + 3] = Math.round(sa / total);
    }
  }
  return out;
}

function bmpEntry(size, rgba) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8);
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  header.writeUInt32LE(0, 16);
  const maskRow = ((size + 31) >> 5) * 4;
  const xorSize = size * size * 4;
  const andSize = maskRow * size;
  header.writeUInt32LE(xorSize + andSize, 20);

  const xor = Buffer.alloc(xorSize);
  const and = Buffer.alloc(andSize);
  for (let y = 0; y < size; y++) {
    const srcRow = size - 1 - y;
    for (let x = 0; x < size; x++) {
      const si = (srcRow * size + x) * 4;
      const di = (y * size + x) * 4;
      xor[di] = rgba[si + 2];
      xor[di + 1] = rgba[si + 1];
      xor[di + 2] = rgba[si];
      xor[di + 3] = rgba[si + 3];
      if (rgba[si + 3] === 0) {
        and[y * maskRow + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }
  return Buffer.concat([header, xor, and]);
}

function buildIco(images) {
  const dir = Buffer.alloc(6 + 16 * images.length);
  dir.writeUInt16LE(0, 0);
  dir.writeUInt16LE(1, 2);
  dir.writeUInt16LE(images.length, 4);
  let offset = dir.length;
  images.forEach((img, idx) => {
    const e = 6 + idx * 16;
    dir[e] = img.size >= 256 ? 0 : img.size;
    dir[e + 1] = img.size >= 256 ? 0 : img.size;
    dir[e + 2] = 0;
    dir[e + 3] = 0;
    dir.writeUInt16LE(1, e + 4);
    dir.writeUInt16LE(32, e + 6);
    dir.writeUInt32LE(img.data.length, e + 8);
    dir.writeUInt32LE(offset, e + 12);
    offset += img.data.length;
  });
  return Buffer.concat([dir, ...images.map((i) => i.data)]);
}

function main() {
  fs.mkdirSync(path.join(ROOT, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(ROOT, 'public'), { recursive: true });

  const images = SIZES.map((size) => {
    const rgba = renderIcon(size);
    if (size === 256) {
      fs.writeFileSync(path.join(ROOT, 'public', 'icon.png'), encodePng(size, size, rgba));
    }
    const data = size >= 256 ? encodePng(size, size, rgba) : bmpEntry(size, rgba);
    return { size, data };
  });

  const icoPath = path.join(ROOT, 'assets', 'icon.ico');
  fs.writeFileSync(icoPath, buildIco(images));
  console.log('icon generated:', icoPath, fs.statSync(icoPath).size, 'bytes');
  console.log('favicon generated:', path.join(ROOT, 'public', 'icon.png'));
}

main();
