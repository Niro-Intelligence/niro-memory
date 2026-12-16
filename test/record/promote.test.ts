/**
 * Tests for: record/promote
 * Type: Unit
 * Covers:
 *   - the four provenance paths
 *   - demotion when no evidence verifies
 * Known gaps:
 *   - verification itself is tested in anchor/verify.test.ts; this only tests the decision
 * Added: 2026-08-15
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decidePromotion } from '../../src/record/promote.ts';

test('promote: something the user said goes to the shared tier', () => {
  // The user says "do not cache that, it broke ordering last time". That is human-grade
  // truth captured with zero interaction, and it is the most valuable thing the store holds.
  const d = decidePromotion({ provenance: 'stated', quote: 'do not cache that' });
  assert.equal(d.tier, 'shared');
  assert.equal(d.provenance, 'stated');
});

test('promote: a derived record with verified evidence goes to shared', () => {
  const d = decidePromotion({ provenance: 'derived', evidence: [{ kind: 'commit', ref: 'a1b2c3d', verified: true }] });
  assert.equal(d.tier, 'shared');
  assert.equal(d.provenance, 'derived');
});

test('promote: a derived record whose evidence does not verify is demoted, not rejected', () => {
  // An agent types a commit hash that does not exist and marks its own guess as derived.
  // Without this, any agent could promote speculation to the whole team by inventing a
  // reference. It is demoted rather than refused, because the reasoning may still be useful
  // to the person who wrote it.
  const d = decidePromotion({ provenance: 'derived', evidence: [{ kind: 'commit', ref: 'deadbeef', verified: false }] });
  assert.equal(d.tier, 'local');
  assert.equal(d.provenance, 'inferred');
  assert.match(d.demotedBecause ?? '', /verified/);
});

test('promote: a derived record with no evidence at all is demoted', () => {
  const d = decidePromotion({ provenance: 'derived' });
  assert.equal(d.tier, 'local');
  assert.equal(d.provenance, 'inferred');
});

test('promote: an imported record is shared but keeps its lower provenance', () => {
  // Bootstrapped from git history. Backed by a real commit, but nobody has confirmed the
  // reading. It goes to shared because a store only one person can see does not solve the
  // empty-store problem, and it ranks below derived so it cannot outrank a checked claim.
  const d = decidePromotion({ provenance: 'imported' });
  assert.equal(d.tier, 'shared');
  assert.equal(d.provenance, 'imported');
});

test('promote: a guess read off the code stays local', () => {
  const d = decidePromotion({ provenance: 'inferred' });
  assert.equal(d.tier, 'local');
});
