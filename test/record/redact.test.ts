/**
 * Tests for: record/redact
 * Type: Unit
 * Covers:
 *   - each default pattern
 *   - assignments keep the key and lose only the value
 *   - clean text is returned unchanged
 * Known gaps:
 *   - only proves the patterns we thought of still fire. It cannot prove nothing leaks,
 *     so this is regression protection rather than a guarantee
 * Added: 2026-08-15
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redact } from '../../src/record/redact.ts';

// All values below are invented for this test and are not real credentials.
const CASES: Array<[string, string]> = [
  ['github-token', 'the value was ghp_AAAABBBBCCCCDDDDEEEEFFFF and it leaked'],
  ['aws-access-key', 'key AKIAIOSFODNN7EXAMPLE was rotated'],
  ['openai-key', 'we used sk-AAAABBBBCCCCDDDDEEEEFFFFGGGG in the old config'],
  ['slack-token', 'posted with xoxb-1111111111-AAAAAAAAAAA'],
  ['jwt', 'header was eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NX0.AAAAAAAAAAAAAAAAAAAA'],
  ['bearer', 'sent Bearer AAAABBBBCCCCDDDDEEEEFFFFGGGGHHHH to the service'],
];

for (const [name, text] of CASES) {
  test(`redact: removes a ${name} before anything reaches disk`, () => {
    // An agent quotes a config line or a log entry while explaining a decision. Records are
    // committed to the repository, so a secret in the prose becomes a secret in git history.
    // Redaction runs on the write path, before the file is opened, never as a later sweep.
    const result = redact(text);
    assert.ok(result.hits.length > 0, `${name} was not detected`);
    assert.ok(!/AAAAB|AKIAIOSFODNN7EXAMPLE|eyJhbGciOiJIUzI1NiJ9/.test(result.text), result.text);
  });
}

test('redact: an assignment keeps the key so the sentence still reads', () => {
  // Losing the whole line would destroy the explanation. Knowing WHICH setting held the
  // secret is often the point of the record.
  const result = redact('we set api_key=abcd1234efgh5678 in the deploy script');
  assert.match(result.text, /api_key=\[redacted\]/);
  assert.ok(!result.text.includes('abcd1234efgh5678'));
});

test('redact: a private key block is removed entirely', () => {
  const text = '-----BEGIN RSA PRIVATE KEY-----\nAAAABBBBCCCC\n-----END RSA PRIVATE KEY-----';
  const result = redact(text);
  assert.ok(!result.text.includes('AAAABBBBCCCC'));
});

test('redact: ordinary prose is returned untouched', () => {
  // A redactor that mangles normal explanations is worse than none, because people would
  // stop recording anything. This is the false-positive guard.
  const clean =
    'The second pass exists because a checkout restores the original timestamp, so the ' +
    'gate never sees the file as changed. Rejected: widening the window.';
  const result = redact(clean);
  assert.equal(result.text, clean);
  assert.equal(result.hits.length, 0);
});
