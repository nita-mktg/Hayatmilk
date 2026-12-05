// Génère des icônes PNG de substitution (fond uni + « K » en pixels) sans dépendance : node scripts/gen-icons.mjs
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';

const BG = [0x1f, 0x6f, 0x5c];
const FG = [0xff, 0xff, 0xff];

function crc32(buf) {
  let c, crc = ~0;
  for (const b of buf) {
    c = (crc ^ b) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return ~crc >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function inK(x, y, s) {
  // « K » dans une boîte centrée de 50 % du côté
  const u = (x / s - 0.25) / 0.5, v = (y / s - 0.25) / 0.5;
  if (u < 0 || u > 1 || v < 0 || v > 1) return false;
  const w = 0.16;
  if (u < w) return true;
  const d1 = Math.abs(v - (0.5 - (u - w) * (0.5 / (1 - w)) * 1)) ; // diagonale haute
  const d2 = Math.abs(v - (0.5 + (u - w) * (0.5 / (1 - w))));
  return d1 < 0.1 || d2 < 0.1;
}
function png(size) {
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const c = inK(x, y, size) ? FG : BG;
      raw.set(c, y * (size * 3 + 1) + 1 + x * 3);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
mkdirSync('public/icons', { recursive: true });
for (const s of [192, 512]) writeFileSync(`public/icons/icon-${s}.png`, png(s));
