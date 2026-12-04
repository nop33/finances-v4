#!/usr/bin/env node
import { deflateSync } from 'node:zlib';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const SVG_PATH = join(ROOT, '../ui/icon.svg');
const OUT_DIR = join(ROOT, '../ui/icons');

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}

function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const payload = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(payload));
  return Buffer.concat([len, payload, crc]);
}

function encodePng(size, rgba) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  for (let y = 0; y < size; y += 1) {
    const dest = y * (1 + size * 4);
    raw[dest] = 0;
    rgba.copy(raw, dest + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([PNG_SIG, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

function attrs(tag) {
  const out = {};
  for (const match of tag.matchAll(/([A-Za-z]+)="([^"]*)"/g)) {
    out[match[1]] = match[2];
  }
  return out;
}

function parseHex(color) {
  const hex = color.replace('#', '');
  if (hex.length !== 6) throw new Error(`unsupported colour ${color}`);
  return [Number.parseInt(hex.slice(0, 2), 16), Number.parseInt(hex.slice(2, 4), 16), Number.parseInt(hex.slice(4, 6), 16)];
}

function clamp01(n) {
  if (n <= 0) return 0;
  if (n >= 1) return 1;
  return n;
}

function coverage(dist) {
  return clamp01(0.5 - dist);
}

function roundedRectDist(px, py, x, y, w, h, r) {
  const cx = x + w / 2;
  const cy = y + h / 2;
  const hw = w / 2;
  const hh = h / 2;
  const radius = Math.min(r, hw, hh);
  const dx = Math.abs(px - cx) - (hw - radius);
  const dy = Math.abs(py - cy) - (hh - radius);
  const ox = Math.max(dx, 0);
  const oy = Math.max(dy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(dx, dy), 0) - radius;
}

function blend(px, src, alpha) {
  const a = clamp01(alpha);
  const inv = 1 - a;
  px[0] = src[0] * a + px[0] * inv;
  px[1] = src[1] * a + px[1] * inv;
  px[2] = src[2] * a + px[2] * inv;
  px[3] = 255;
}

function parseIcon(svg) {
  const view = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg);
  if (!view) throw new Error('icon.svg needs a 0 0 N N viewBox');
  const vb = Number(view[1]);
  const rects = [...svg.matchAll(/<rect\b([^>]*)\/?>/g)].map((m) => attrs(m[1]));
  const circles = [...svg.matchAll(/<circle\b([^>]*)\/?>/g)].map((m) => attrs(m[1]));
  if (rects.length < 2 || circles.length < 1) {
    throw new Error('icon.svg expected a background rect, a circle, and a bar rect');
  }
  const bg = parseHex(rects[0].fill);
  const disc = {
    cx: Number(circles[0].cx),
    cy: Number(circles[0].cy),
    r: Number(circles[0].r),
    fill: parseHex(circles[0].fill)
  };
  const bar = {
    x: Number(rects[1].x),
    y: Number(rects[1].y),
    w: Number(rects[1].width),
    h: Number(rects[1].height),
    r: Number(rects[1].rx ?? 0),
    fill: parseHex(rects[1].fill)
  };
  return { vb, bg, disc, bar };
}

function map(v, vb, size, scale) {
  return size / 2 + ((v - vb / 2) / vb) * size * scale;
}

function render(icon, size, scale) {
  const { vb, bg, disc, bar } = icon;
  const rgba = Buffer.alloc(size * size * 4);
  const cx = map(disc.cx, vb, size, scale);
  const cy = map(disc.cy, vb, size, scale);
  const radius = (disc.r / vb) * size * scale;
  const x = map(bar.x, vb, size, scale);
  const y = map(bar.y, vb, size, scale);
  const x1 = map(bar.x + bar.w, vb, size, scale);
  const y1 = map(bar.y + bar.h, vb, size, scale);
  const rr = (bar.r / vb) * size * scale;
  const pixel = [0, 0, 0, 255];
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      pixel[0] = bg[0];
      pixel[1] = bg[1];
      pixel[2] = bg[2];
      blend(pixel, disc.fill, coverage(Math.hypot(px + 0.5 - cx, py + 0.5 - cy) - radius));
      blend(pixel, bar.fill, coverage(roundedRectDist(px + 0.5, py + 0.5, x, y, x1 - x, y1 - y, rr)));
      const i = (py * size + px) * 4;
      rgba[i] = Math.round(pixel[0]);
      rgba[i + 1] = Math.round(pixel[1]);
      rgba[i + 2] = Math.round(pixel[2]);
      rgba[i + 3] = 255;
    }
  }
  return encodePng(size, rgba);
}

const icon = parseIcon(readFileSync(SVG_PATH, 'utf8'));
mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(join(OUT_DIR, 'icon-192.png'), render(icon, 192, 1));
writeFileSync(join(OUT_DIR, 'icon-512.png'), render(icon, 512, 1));
writeFileSync(join(OUT_DIR, 'icon-512-maskable.png'), render(icon, 512, 0.8));
writeFileSync(join(OUT_DIR, 'apple-touch-icon.png'), render(icon, 180, 1));
console.log(`wrote icons to ${OUT_DIR}`);
