/**
 * Tests for: the optional pattern, graph_consulted and commit fields on a misstep, and the
 *            commit lookup behind them
 * Type: Unit and integration (real git repositories on disk)
 * Covers:
 *   - an entry with the new fields round trips through disk
 *   - an entry written before the fields existed reads and rewrites byte for byte unchanged
 *   - a pattern or graph answer outside the fixed lists is refused and nothing is written
 *   - the commit is found for a service under the session folder, for a sibling, and for the
 *     session's own repository
 *   - the commit is left out, never guessed, when the named repository cannot be found, when
 *     the name is a path, when the folder only lives inside another repository, when no
 *     repository is named, when two checkouts share the name, when GIT_* settings point
 *     elsewhere, and when the folder and the git folder disagree about the name
 *   - worktrees of a normal and of a bare repository, and submodules, are named correctly
 *   - a session inside a worktree records the worktree's commit
 *   - git is not asked for an entry that is refused
 * Known gaps:
 *   - whether an agent picks the right pattern is not testable here; part 2 hand-checks a
 *     sample of labels against the entries instead (in the study's measurement plan)
 *   - from a parent folder, work done in a worktree is attributed to the main checkout's commit;
 *     the lookup has no way to know which checkout the agent used
 *   - a repo field written as a path ("niro-mvp/ai-orchestrator", 48 of 504 real entries) never
 *     gets a commit, because only folder names are accepted
 *   - a worktree of a submodule is named after its own folder, so a misstep naming that folder
 *     gets its commit although no repository has that name (found in review, low severity)
 *   - the 40-character check on the commit is a safety net no test can trip: a repository with
 *     no commits already makes git fail before it
 * Added: 2026-10-14
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import '../helpers/tempRepo.ts';
import { MisstepStore, parseMisstep, serialiseMisstep } from '../../src/misstep/store.ts';
import { commitForMisstep } from '../../src/misstep/commit.ts';
import { recordMisstep, type MisstepInput } from '../../src/tools/recordMisstep.ts';

let dir: string;
let store: MisstepStore;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'niro-missteps-part2-'));
  store = new MisstepStore(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const INPUT: MisstepInput = {
  category: 'partial-read',
  context: 'In the example-billing service, deciding whether InvoiceWriter is the only writer to the invoices collection before changing its schema.',
  claim: 'InvoiceWriter.save is the only code that writes to the invoices collection, so the schema change is safe.',
  basis: 'A text search for "invoices" in the service folder found one insert, in InvoiceWriter.save.',
  reality: 'A nightly job in a second service writes to the same collection through a helper with a different name.',
  surfaced_by: 'tool-output',
  cost: 'hours',
  would_have_caught_it: 'Asking the code graph for every writer of the invoices collection across all services before the change.',
  evidence: ['2 writers across 2 services, the second in jobs/NightlyInvoiceSync.java'],
  repo: 'example-billing',
};

test('misstep fields: pattern, graph answer and commit are kept on disk and read back', async () => {
  // An agent retracts a claim that only one writer touches a collection. It labels how the claim
  // got through (a partial view taken as complete) and that it never asked the graph; the
  // server adds the commit. Part 2 counts mistakes by pattern and by whether the graph was
  // asked, so all three must survive the trip to disk.
  const result = await recordMisstep(
    store,
    { ...INPUT, pattern: 'partial-view-as-complete', graph_consulted: 'no' },
    { commit: () => '0123456789abcdef0123456789abcdef01234567' },
  );
  assert.equal(result.ok, true, result.text);
  const [only] = await store.list();
  assert.equal(only?.pattern, 'partial-view-as-complete');
  assert.equal(only?.graph_consulted, 'no');
  assert.equal(only?.commit, '0123456789abcdef0123456789abcdef01234567');
});

test('misstep fields: an entry written before the fields existed reads and rewrites unchanged', () => {
  // 499 missteps were on disk before these fields were added. Reading one and writing it back
  // must give exactly the same file, with no empty new keys, or every old entry would show up
  // as changed and the count before and after the change could not be compared.
  const old = [
    '---',
    'id: 01TESTOLDENTRY000000000000',
    'at: 2026-09-01T10:00:00.000Z',
    'category: partial-read',
    'surfaced_by: user-correction',
    'cost: minutes',
    'repo: example-billing',
    'files:',
    '  - src/InvoiceWriter.java',
    'tags:',
    '  - sample',
    '---',
    '',
    '## What was being built',
    '',
    'Context text.',
    '',
    '## Claim',
    '',
    'Claim text.',
    '',
    '## What made it look true',
    '',
    'Basis text.',
    '',
    '## What was actually the case',
    '',
    'Reality text.',
    '',
    '## What would have caught it earlier',
    '',
    'Check text.',
    '',
    '## Evidence',
    '',
    '- 1 of 2 writers found',
    '',
  ].join('\n');
  const parsed = parseMisstep(old);
  assert.equal(parsed.pattern, undefined);
  assert.equal(parsed.graph_consulted, undefined);
  assert.equal(parsed.commit, undefined);
  assert.equal(serialiseMisstep(parsed), old);
});

test('misstep fields: a pattern or graph answer outside the fixed lists is refused, and nothing is written', async () => {
  // Patterns are counted across entries. A made-up one ("misread the code") would be a pattern
  // of one that no report ever groups, so it is refused with the list instead of stored.
  const badPattern = await recordMisstep(store, { ...INPUT, pattern: 'misread-the-code' });
  assert.equal(badPattern.ok, false);
  assert.match(badPattern.text, /pattern: "misread-the-code" is not one of: plausible-explanation-as-fact/);
  const badGraph = await recordMisstep(store, { ...INPUT, graph_consulted: 'maybe' });
  assert.equal(badGraph.ok, false);
  assert.match(badGraph.text, /graph_consulted: must be one of yes, no, unavailable/);
  assert.equal(readdirSync(dir).length, 0);
});

test('misstep fields: no commit known means no commit key, not an empty one', async () => {
  // The server could not tell which repository the entry is about. The entry is still written
  // (degrade, never lose), just without a commit.
  const result = await recordMisstep(store, INPUT, { commit: () => null });
  assert.equal(result.ok, true, result.text);
  const [only] = await store.list();
  assert.equal(only?.commit, undefined);
  assert.doesNotMatch(serialiseMisstep(only!), /^commit:/m);
});

test('misstep fields: git is not asked at all for an entry that is then refused', async () => {
  // A vague entry is refused. Looking up its commit first would cost up to three git runs for
  // nothing, on every refused call (found in review on 2026-10-14).
  let asked = 0;
  const result = await recordMisstep(store, { ...INPUT, claim: 'It was wrong.' }, { commit: () => { asked++; return 'x'; } });
  assert.equal(result.ok, false);
  assert.equal(asked, 0);
});

// Real git repositories on disk, laid out like a monorepo checkout: a parent folder that is not
// a repository, holding service repositories side by side.
function gitIn(d: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: d, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

function makeRepo(d: string): string {
  mkdirSync(d, { recursive: true });
  gitIn(d, 'init', '-q', '-b', 'main');
  gitIn(d, 'config', 'user.email', 'test@example.invalid');
  gitIn(d, 'config', 'user.name', 'Test');
  writeFileSync(join(d, 'README.md'), `${d}\n`);
  gitIn(d, 'add', '-A');
  gitIn(d, 'commit', '-q', '-m', 'start');
  return gitIn(d, 'rev-parse', 'HEAD');
}

function workspace(): { parent: string; a: string; b: string; headA: string; headB: string } {
  const parent = mkdtempSync(join(tmpdir(), 'niro-commit-ws-'));
  const headA = makeRepo(join(parent, 'svc-a'));
  const headB = makeRepo(join(parent, 'svc-b'));
  mkdirSync(join(parent, 'svc-a', 'docs'), { recursive: true });
  return { parent, a: join(parent, 'svc-a'), b: join(parent, 'svc-b'), headA, headB };
}

test('misstep commit: found for a service under the session folder, a sibling, and from inside the repo', () => {
  // Four real places an agent records a misstep about svc-a from: a session opened in the
  // monorepo parent; a session in its sibling svc-b; a session in svc-a; a session in a
  // subfolder of svc-a. Each must record svc-a's commit, because that is the code it is about.
  const ws = workspace();
  try {
    assert.notEqual(ws.headA, ws.headB);
    assert.equal(commitForMisstep(ws.parent, 'svc-a'), ws.headA);
    assert.equal(commitForMisstep(ws.b, 'svc-a'), ws.headA);
    assert.equal(commitForMisstep(ws.a, 'svc-a'), ws.headA);
    assert.equal(commitForMisstep(join(ws.a, 'docs'), 'svc-a'), ws.headA);
  } finally {
    rmSync(ws.parent, { recursive: true, force: true });
  }
});

test('misstep commit: left out rather than guessed when the repository cannot be identified', () => {
  // The cases that must NOT produce a commit, because any commit returned would belong to a
  // different repository than the one the entry is about, or to nobody a reader could name: an
  // unknown service from inside svc-a, a name that is a path, a plain folder inside svc-a, a
  // folder that is no repository, and an entry that names no repository at all.
  const ws = workspace();
  try {
    assert.equal(commitForMisstep(ws.a, 'unknown-service'), null);
    assert.equal(commitForMisstep(ws.b, '../svc-a'), null);
    assert.equal(commitForMisstep(ws.b, 'svc-a/docs'), null);
    assert.equal(commitForMisstep(ws.a, 'docs'), null);
    assert.equal(commitForMisstep(ws.parent, 'svc-c'), null);
    assert.equal(commitForMisstep(ws.a, undefined), null);
    assert.equal(commitForMisstep(ws.a, '   '), null);
  } finally {
    rmSync(ws.parent, { recursive: true, force: true });
  }
});

test('misstep commit: two different checkouts with the same name give no commit', () => {
  // Found in review: with a child folder and a sibling both repositories called "lib", the
  // lookup used to return whichever it looked at first. Same for a repository "foo" with a
  // separate repository also called "foo" nested inside it. Neither can be told apart from the
  // name alone, so no commit is stored.
  const parent = mkdtempSync(join(tmpdir(), 'niro-commit-dup-'));
  try {
    makeRepo(join(parent, 'proj1'));
    makeRepo(join(parent, 'proj1', 'lib'));
    makeRepo(join(parent, 'lib'));
    assert.equal(commitForMisstep(join(parent, 'proj1'), 'lib'), null);
    makeRepo(join(parent, 'foo'));
    makeRepo(join(parent, 'foo', 'foo'));
    assert.equal(commitForMisstep(join(parent, 'foo'), 'foo'), null);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test('misstep commit: git settings in the environment cannot point the lookup at another repo', () => {
  // Found in review: GIT_DIR, GIT_COMMON_DIR and GIT_WORK_TREE each make git answer for some
  // other repository than the folder asked about. With GIT_DIR or GIT_COMMON_DIR pointing at
  // svc-b, a plain folder or the wrong repository got svc-b's identity; with GIT_WORK_TREE
  // pointing elsewhere, svc-b itself stopped being found. With all of them stripped, each lookup
  // answers for the folder it was asked about.
  const ws = workspace();
  const keys = ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE'] as const;
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    mkdirSync(join(ws.parent, 'svc-c'));
    process.env['GIT_DIR'] = join(ws.b, '.git');
    assert.equal(commitForMisstep(ws.parent, 'svc-c'), null);
    assert.equal(commitForMisstep(ws.parent, 'svc-a'), ws.headA);
    delete process.env['GIT_DIR'];
    process.env['GIT_COMMON_DIR'] = join(ws.a, '.git');
    assert.equal(commitForMisstep(ws.b, 'svc-a'), ws.headA);
    assert.equal(commitForMisstep(ws.parent, 'svc-b'), ws.headB);
    delete process.env['GIT_COMMON_DIR'];
    process.env['GIT_WORK_TREE'] = join(ws.parent, 'svc-c');
    assert.equal(commitForMisstep(ws.b, 'svc-b'), ws.headB);
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    rmSync(ws.parent, { recursive: true, force: true });
  }
});

test('misstep commit: worktrees of a bare repository are named after the repository', () => {
  // Found in review: with a bare repository svc-a.git and two worktrees svc-a and svc-a-feat, a
  // session in svc-a-feat naming "svc-a" got the OTHER worktree's commit, and "svc-a-feat" was
  // accepted as a repository name. Both worktrees belong to svc-a; a session inside one gets
  // that one's commit, even though its neighbour svc-a is also a checkout of svc-a.
  const parent = mkdtempSync(join(tmpdir(), 'niro-commit-bare-'));
  try {
    const seed = join(parent, 'seed');
    makeRepo(seed);
    gitIn(parent, 'clone', '-q', '--bare', seed, 'svc-a.git');
    const bare = join(parent, 'svc-a.git');
    gitIn(bare, 'worktree', 'add', '-q', join(parent, 'svc-a'), 'main');
    gitIn(bare, 'worktree', 'add', '-q', '-b', 'feat', join(parent, 'svc-a-feat'));
    const feat = join(parent, 'svc-a-feat');
    writeFileSync(join(feat, 'change.txt'), 'x\n');
    gitIn(feat, 'add', '-A');
    // The identity is given here: a bare clone's worktree does not inherit the seed's config,
    // and a CI machine has no global one. Found when CI first ran on 2026-12-16.
    gitIn(feat, '-c', 'user.email=test@example.invalid', '-c', 'user.name=Test', 'commit', '-q', '-m', 'on feat');
    const headFeat = gitIn(feat, 'rev-parse', 'HEAD');
    assert.equal(commitForMisstep(feat, 'svc-a'), headFeat);
    assert.equal(commitForMisstep(feat, 'svc-a-feat'), null);
    // From the parent, only the folder named svc-a is a candidate, as for a normal repository.
    assert.equal(commitForMisstep(parent, 'svc-a'), gitIn(join(parent, 'svc-a'), 'rev-parse', 'HEAD'));
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test('misstep commit: two checkouts of one repo, neither of them the session, give no commit', () => {
  // Found in review: the session is in a plain folder x. Below it is a worktree x/svc-a, beside
  // it the main checkout svc-a. Both are svc-a, but the session is in neither, so there is no
  // way to know which checkout the work was in. Picking one would be a guess.
  const parent = mkdtempSync(join(tmpdir(), 'niro-commit-two-'));
  try {
    makeRepo(join(parent, 'svc-a'));
    const x = join(parent, 'x');
    mkdirSync(x);
    gitIn(join(parent, 'svc-a'), 'worktree', 'add', '-q', '-b', 'feat', join(x, 'svc-a'));
    assert.equal(commitForMisstep(x, 'svc-a'), null);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test('misstep commit: layouts where the folder and the git folder disagree give no commit', () => {
  // A checkout in folder svc-a whose git folder lives at store/foo/.git (git init
  // --separate-git-dir) could be called either name; and worktrees around a ".bare" folder have
  // no folder named after the repository at all. Guessing would stamp a commit under a name
  // that is not the repository's, so both give none.
  const parent = mkdtempSync(join(tmpdir(), 'niro-commit-odd-'));
  try {
    const checkout = join(parent, 'svc-a');
    mkdirSync(checkout);
    mkdirSync(join(parent, 'store', 'foo'), { recursive: true });
    gitIn(checkout, 'init', '-q', '-b', 'main', '--separate-git-dir', join(parent, 'store', 'foo', '.git'));
    gitIn(checkout, 'config', 'user.email', 'test@example.invalid');
    gitIn(checkout, 'config', 'user.name', 'Test');
    writeFileSync(join(checkout, 'README.md'), 'a\n');
    gitIn(checkout, 'add', '-A');
    gitIn(checkout, 'commit', '-q', '-m', 'start');
    assert.equal(commitForMisstep(checkout, 'foo'), null);
    assert.equal(commitForMisstep(checkout, 'svc-a'), null);

    const proj = join(parent, 'proj');
    const seed = join(parent, 'seed');
    makeRepo(seed);
    mkdirSync(proj);
    gitIn(proj, 'clone', '-q', '--bare', seed, '.bare');
    gitIn(join(proj, '.bare'), 'worktree', 'add', '-q', join(proj, 'main'), 'main');
    assert.equal(commitForMisstep(proj, 'main'), null);
    assert.equal(commitForMisstep(join(proj, 'main'), 'proj'), null);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test('misstep commit: a submodule is found by its own folder name', () => {
  // A submodule's git folder lives inside its parent's (.git/modules/<path>), so its name comes
  // from its own checkout folder. A session inside the submodule "lib" gets lib's commit, and a
  // session in the parent naming "lib" finds it as the folder under the session.
  const parent = mkdtempSync(join(tmpdir(), 'niro-commit-sub-'));
  try {
    const libSource = join(parent, 'lib-source');
    makeRepo(libSource);
    const app = join(parent, 'app');
    makeRepo(app);
    gitIn(app, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', libSource, 'lib');
    const lib = join(app, 'lib');
    const headLib = gitIn(lib, 'rev-parse', 'HEAD');
    assert.equal(commitForMisstep(lib, 'lib'), headLib);
    assert.equal(commitForMisstep(app, 'lib'), headLib);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test('misstep commit: a session inside a worktree records the worktree\'s own commit', () => {
  // Worktrees are named <repo>-<branch>, so the folder name is not the repository name. A
  // session in temp-worktrees/svc-a-feat recording a misstep about svc-a must get the commit of
  // that worktree's branch, which is the code it actually worked on, not main's.
  const ws = workspace();
  try {
    const wt = join(ws.parent, 'tw', 'svc-a-feat');
    gitIn(ws.a, 'worktree', 'add', '-q', '-b', 'feat', wt);
    writeFileSync(join(wt, 'change.txt'), 'x\n');
    gitIn(wt, 'add', '-A');
    gitIn(wt, 'commit', '-q', '-m', 'on feat');
    const headFeat = gitIn(wt, 'rev-parse', 'HEAD');
    assert.notEqual(headFeat, ws.headA);
    assert.equal(commitForMisstep(wt, 'svc-a'), headFeat);
    // Known limit, recorded rather than hidden: from the parent folder the lookup can only find
    // the main checkout, and cannot know the work happened in the worktree.
    assert.equal(commitForMisstep(ws.parent, 'svc-a'), ws.headA);
  } finally {
    rmSync(ws.parent, { recursive: true, force: true });
  }
});
