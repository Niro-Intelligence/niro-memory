/**
 * ULID: a sortable, collision-free identifier.
 *
 * Written here rather than taken as a dependency. It is forty lines, and this project
 * keeps its dependency count near zero on purpose.
 *
 * 48 bits of millisecond timestamp then 80 bits of randomness, Crockford base32. Two
 * agents writing in the same millisecond in different worktrees will not collide, and
 * lexical sort is chronological.
 */
import { randomBytes } from 'node:crypto';

const ENCODING = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const TIME_CHARS = 10;
const RANDOM_CHARS = 16;
const RANDOM_BYTES = 10;

function encodeTime(ms: number): string {
  let out = '';
  let value = ms;
  for (let i = 0; i < TIME_CHARS; i++) {
    out = ENCODING[value % 32] + out;
    value = Math.floor(value / 32);
  }
  return out;
}

function encodeRandom(bytes: Uint8Array): string {
  let bits = 0;
  let acc = 0;
  let out = '';
  for (const byte of bytes) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ENCODING[(acc >>> bits) & 31];
    }
  }
  if (bits > 0) out += ENCODING[(acc << (5 - bits)) & 31];
  return out.slice(0, RANDOM_CHARS);
}

export function ulid(now: number = Date.now()): string {
  return encodeTime(now) + encodeRandom(randomBytes(RANDOM_BYTES));
}

const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export function isUlid(value: string): boolean {
  return ULID_RE.test(value);
}
