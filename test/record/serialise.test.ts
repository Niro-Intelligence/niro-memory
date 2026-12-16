/**
 * Tests for: record/serialise
 * Type: Unit
 * Covers:
 *   - round trip through the on-disk format
 *   - a body containing a horizontal rule
 *   - both accepted evidence shapes on read, the compact one on write
 *   - stable field order
 *   - malformed input reported rather than silently accepted
 * Known gaps:
 *   - no test for very large bodies; the format has no size limit yet
 * Added: 2026-08-15
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RecordParseError, parseRecord, serialiseRecord } from '../../src/record/serialise.ts';
import { emptySignals, type MemoryRecord } from '../../src/record/types.ts';

const base: MemoryRecord = {
  id: '01JQ4F8ZK3RXQ2M7VYB1TNCEDA',
  type: 'landmine',
  scope: 'symbol',
  status: 'active',
  tier: 'shared',
  provenance: 'derived',
  anchors: [
    { repo: 'aio', file: 'src/A.java', kind: 'method', symbol: 'com.a.A.b(String)', symbol_key: 'com.a.A.b' },
  ],
  evidence: [{ kind: 'commit', ref: '7f2a91c', verified: true }],
  signals: emptySignals(),
  created: '2026-08-15T09:00:00.000Z',
  body: 'This guard is not redundant. It exists because a checkout restores the original timestamp.',
};

test('serialise: a record survives a trip to disk and back unchanged', () => {
  // A record written in March is read in September by a different agent. If any field is
  // lost or altered by the format itself, the contract that makes records portable is void.
  const parsed = parseRecord(serialiseRecord(base));
  assert.deepEqual(parsed, base);
});

test('serialise: a body containing --- is not mistaken for frontmatter', () => {
  // Somebody writes a horizontal rule, or quotes a diff, inside their explanation. Splitting
  // on the wrong delimiter would truncate the record and lose the reasoning silently.
  const withRule: MemoryRecord = { ...base, body: 'Before:\n\n---\n\nAfter: we keep the second pass.' };
  const parsed = parseRecord(serialiseRecord(withRule));
  assert.equal(parsed.body, withRule.body);
});

test('serialise: evidence written by hand in the compact form is understood', () => {
  // The design documents evidence as `- commit: 7f2a91c`, and a human repairing a record by
  // hand will write exactly that. Refusing to parse it would break the promise that these
  // files are editable.
  const text = [
    '---',
    'id: 01JQ4F8ZK3RXQ2M7VYB1TNCEDA',
    'type: decision',
    'scope: file',
    'status: active',
    'tier: shared',
    'provenance: derived',
    'created: 2026-08-15T09:00:00.000Z',
    'anchors:',
    '  - repo: aio',
    '    file: src/A.java',
    '    kind: file',
    'evidence:',
    '  - commit: 7f2a91c',
    '  - test: ATest#worksWhenReverted',
    'signals: { survival: 0, corroboration: 0, retrieval: 0, contradiction: 0 }',
    '---',
    '',
    'We poll because the vendor has no retry.',
    '',
  ].join('\n');
  const parsed = parseRecord(text);
  assert.equal(parsed.evidence?.length, 2);
  assert.deepEqual(parsed.evidence?.[0], { kind: 'commit', ref: '7f2a91c' });
  assert.deepEqual(parsed.evidence?.[1], { kind: 'test', ref: 'ATest#worksWhenReverted' });
});

test('serialise: field order is stable so diffs stay small', () => {
  // Records live in git and get reviewed in pull requests. If the serialiser reordered
  // fields, every unrelated edit would produce a noisy diff and reviewers would stop reading.
  const text = serialiseRecord(base);
  const keys = [...text.matchAll(/^(\w+):/gm)].map((m) => m[1]);
  assert.deepEqual(keys.slice(0, 8), [
    'id', 'type', 'scope', 'status', 'tier', 'provenance', 'created', 'anchors',
  ]);
});

test('serialise: a file with no frontmatter is reported, not guessed at', () => {
  // A stray Markdown file in the store directory must produce a clear error rather than a
  // half-populated record that later reads as truth.
  assert.throws(() => parseRecord('just some notes\n'), RecordParseError);
  assert.throws(() => parseRecord('---\nid: x\nno closing delimiter\n'), RecordParseError);
});

test('serialise: unknown fields are preserved rather than dropped', () => {
  // A newer version of the tool, or a plugin, may add fields. Silently discarding them on
  // read and write would corrupt records every time an older client touched them.
  const withExtra = { ...base, extra: { 'com.acme.ticket': 'ACME-42' } };
  const parsed = parseRecord(serialiseRecord(withExtra));
  assert.deepEqual(parsed.extra, { 'com.acme.ticket': 'ACME-42' });
});
