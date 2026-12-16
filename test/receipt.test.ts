/**
 * Tests for: receipt (the one line the developer sees)
 * Type: Unit and integration
 * Covers:
 *   - a receipt on a successful write, and none on a rejection
 *   - a receipt on recall only when something notable was surfaced
 *   - the format, the length cap, and the off switch
 *   - no praise, no time claims
 * Known gaps:
 *   - cannot test that the agent actually reproduces the line. That depends on the model
 *     following the tool description, the same way Niro's receipt does
 * Added: 2026-08-16
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { RECEIPT_PREFIX, receipt, receiptsEnabled, shortSymbol, withReceipt } from '../src/receipt.ts';
import { FileStore } from '../src/store/fileStore.ts';
import { recordDecision } from '../src/tools/recordDecision.ts';
import { recall } from '../src/tools/recall.ts';
import { tempRepo, type TempRepo } from './helpers/tempRepo.ts';

const FILE = 'src/main/java/com/example/ParseCoordinator.java';
const SYMBOL = 'com.example.ParseCoordinator.parseChangedFiles(BuildContext)';
const BODY =
  'The second pass is not redundant. Checking out an older commit restores the original ' +
  'timestamp, so the gate never sees the file as changed.';

let repo: TempRepo;
let store: FileStore;
let head: string;

beforeEach(() => {
  repo = tempRepo('tiny-java');
  head = repo.commit('add parse coordinator');
  store = new FileStore(repo.storeRoot);
});
afterEach(() => repo.cleanup());

function lastLine(text: string): string {
  const lines = text.trimEnd().split('\n');
  return lines[lines.length - 1] ?? '';
}

test('receipt: a written record produces one line, and it is the last one', async () => {
  // Everything else this server says goes to the model. Without this line a person cannot
  // tell whether anything was recorded at all, and a tool that appears to do nothing gets
  // uninstalled even when it is working perfectly.
  const result = await recordDecision(
    store,
    {
      type: 'landmine',
      provenance: 'derived',
      anchors: [{ repo: 'fx', file: FILE, symbol: SYMBOL, kind: 'method' }],
      evidence: [{ kind: 'commit', ref: head }],
      body: BODY,
    },
    { repoRoot: repo.dir },
  );
  const line = lastLine(result.text);
  assert.ok(line.startsWith(RECEIPT_PREFIX), result.text);
  assert.match(line, /Recorded a landmine on ParseCoordinator\.parseChangedFiles/);
});

test('receipt: quoting the user is called out, because that is the strongest kind', async () => {
  const result = await recordDecision(
    store,
    {
      type: 'constraint',
      provenance: 'stated',
      quote: 'Do not widen the timestamp window, it re-parses everything.',
      anchors: [{ repo: 'fx', file: FILE, symbol: SYMBOL, kind: 'method' }],
      body:
        'The parse stage must stay under twenty milliseconds per file. Widening the window ' +
        're-parses the whole repository on a large checkout and breaks that budget entirely.',
    },
    { repoRoot: repo.dir },
  );
  assert.match(lastLine(result.text), /quoting you$/);
});

test('receipt: a rejected record produces no line at all', async () => {
  // Nothing happened, so there is nothing to tell anybody. A receipt here would report work
  // that was not done.
  const result = await recordDecision(
    store,
    { type: 'decision', provenance: 'inferred', anchors: [{ repo: 'fx', file: FILE }], body: 'Tidied up.' },
    { repoRoot: repo.dir },
  );
  assert.equal(result.ok, false);
  assert.ok(!result.text.includes(RECEIPT_PREFIX), result.text);
});

test('receipt: recall reports a landmine, because that is the moment worth knowing about', async () => {
  await recordDecision(
    store,
    {
      type: 'landmine',
      provenance: 'derived',
      anchors: [{ repo: 'fx', file: FILE, symbol: SYMBOL, kind: 'method' }],
      evidence: [{ kind: 'commit', ref: head }],
      body: BODY,
    },
    { repoRoot: repo.dir },
  );
  const result = await recall([{ store, repoRoot: repo.dir }], { file: FILE });
  assert.match(lastLine(result.text), /Surfaced a landmine/);
});

test('receipt: recall stays quiet about ordinary records', async () => {
  // Reading is not an event. A line on every lookup is noise, and noise is how a useful
  // signal gets ignored.
  await recordDecision(
    store,
    {
      type: 'decision',
      provenance: 'derived',
      anchors: [{ repo: 'fx', file: FILE, symbol: SYMBOL, kind: 'method' }],
      evidence: [{ kind: 'commit', ref: head }],
      body: `${BODY} Rejected: widening the window.`,
    },
    { repoRoot: repo.dir },
  );
  const result = await recall([{ store, repoRoot: repo.dir }], { file: FILE });
  assert.ok(!result.text.includes(RECEIPT_PREFIX), result.text);
});

test('receipt: nothing found means nothing is announced', async () => {
  const result = await recall([{ store, repoRoot: repo.dir }], { file: 'src/Unknown.java' });
  assert.ok(!result.text.includes(RECEIPT_PREFIX));
});

test('receipt: the line is capped so it stays one line in a terminal', () => {
  const line = receipt('x'.repeat(500));
  assert.ok(line.length <= 110, `${line.length} characters`);
  assert.ok(line.startsWith('[NIRO-MEMORY] '), line);
  assert.match(line, /\.\.\.$/);
});

test('receipt: it states a fact and never praises itself', () => {
  // The same discipline Niro uses. A boast sitting next to a measured number makes the
  // measured number look like marketing too.
  const line = receipt('Recorded a landmine on Payments.retryPayment, quoting you');
  assert.ok(!/\b(saved|valuable|powerful|quickly|invaluable|minutes|hours)\b/i.test(line), line);
});

test('receipt: it can be switched off', () => {
  assert.equal(receiptsEnabled({ NIRO_MEMORY_RECEIPTS: 'off' }), false);
  assert.equal(receiptsEnabled({ NIRO_MEMORY_RECEIPTS: 'false' }), false);
  assert.equal(receiptsEnabled({}), true);
});

test('receipt: long canonical names are shortened to something readable', () => {
  assert.equal(shortSymbol('com.nisquare.aio.pipeline.ParseCoordinator.parseChangedFiles'), 'ParseCoordinator.parseChangedFiles');
  assert.equal(shortSymbol('crate::module::Type::method'), 'Type.method');
  assert.equal(shortSymbol(undefined), null);
});

test('receipt: withReceipt leaves text alone when there is nothing to say', () => {
  assert.equal(withReceipt('body', null), 'body');
});
