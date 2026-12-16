/**
 * Tests for: store/ulid
 * Type: Unit
 * Covers:
 *   - format, alphabet, sortability, uniqueness under load
 * Known gaps:
 *   - no test of the monotonic-within-millisecond guarantee, which this implementation
 *     does not make; uniqueness comes from 80 bits of randomness instead
 * Added: 2026-08-15
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isUlid, ulid } from '../../src/store/ulid.ts';

test('ulid: two agents writing in the same millisecond do not collide', () => {
  // Two different agents, two worktrees, one repository, both recording at once. If ids
  // collided, one record would silently overwrite the other, which is the exact data loss
  // one-file-per-record exists to prevent.
  const fixedTime = 1_760_000_000_000;
  const ids = new Set(Array.from({ length: 20_000 }, () => ulid(fixedTime)));
  assert.equal(ids.size, 20_000);
});

test('ulid: ids sort chronologically as plain strings', () => {
  // Directory listings and the generated index rely on lexical sort being time order, so
  // that reading records in filename order reads them in the order they were written.
  const early = ulid(1_000_000_000_000);
  const later = ulid(2_000_000_000_000);
  assert.ok(early < later, `${early} should sort before ${later}`);
});

test('ulid: is 26 characters of Crockford base32 with no ambiguous letters', () => {
  // Records are filenames a human may type or read aloud. Crockford base32 omits I, L, O
  // and U for exactly that reason.
  const id = ulid();
  assert.equal(id.length, 26);
  assert.match(id, /^[0-9A-HJKMNP-TV-Z]{26}$/);
  assert.equal(isUlid(id), true);
  assert.equal(isUlid('not-a-ulid'), false);
  assert.equal(isUlid('IIIIIIIIIIIIIIIIIIIIIIIIII'), false);
});
