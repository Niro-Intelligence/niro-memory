/**
 * Tests for: session (obligation reminders)
 * Type: Integration (real git working tree)
 * Covers:
 *   - a reminder only after the file actually changed
 *   - no reminder for merely looking
 *   - no reminder once a record is written
 *   - no reminder at all without git
 *   - one reminder per file per session
 * Known gaps:
 *   - session lifetime is the process, so nothing here tests behaviour across restarts
 * Added: 2026-08-16
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { Session } from '../src/session.ts';
import { tempRepo, type TempRepo } from './helpers/tempRepo.ts';

const FILE = 'src/main/java/com/example/ParseCoordinator.java';
let repo: TempRepo;

beforeEach(() => {
  repo = tempRepo('tiny-java');
  repo.commit('add parse coordinator');
});
afterEach(() => repo.cleanup());

test('session: looking at a file and changing nothing produces no reminder', () => {
  // The server cannot see edits, only its own tool calls. Reminding on a recall alone would
  // fire every time an agent merely read something, and a tool that nags gets switched off.
  const session = new Session();
  session.beginCall();
  session.noteRecall(repo.dir, [FILE]);
  session.beginCall();
  assert.equal(session.reminderFor(), null);
});

test('session: a file noticed on this very call is not reminded about yet', () => {
  // Firing on the same call that noticed the file is nagging before the agent has had any
  // chance to act on what it was just told.
  const session = new Session();
  session.beginCall();
  session.noteRecall(repo.dir, [FILE]);
  repo.write(FILE, 'package com.example;\npublic class ParseCoordinator { void changed() {} }\n');
  assert.equal(session.reminderFor(), null);
});

test('session: recording once does not buy silence for a later edit', () => {
  // The bug this replaced: once a file had been recorded in a session it could never remind
  // again, so an agent that recorded early and then kept editing was never nudged again.
  // A record covers the edit that came before it, not every edit that follows.
  const session = new Session();
  session.beginCall();
  session.noteRecall(repo.dir, [FILE]);
  session.noteRecord(repo.dir, [FILE], Date.now() - 60_000);
  session.beginCall();
  repo.write(FILE, 'package com.example;\npublic class ParseCoordinator { void changedAgain() {} }\n');
  const reminder = session.reminderFor();
  assert.ok(reminder !== null, 'a later edit should be a new obligation');
});

test('session: changing the file after asking about it produces a reminder', () => {
  // The real case: the agent asks what is known, edits the code, and moves on without
  // recording why. Most agents have no end-of-task hook, so this is the portable way to
  // catch it.
  const session = new Session();
  session.beginCall();
  session.noteRecall(repo.dir, [FILE]);
  repo.write(FILE, 'package com.example;\npublic class ParseCoordinator { void changed() {} }\n');
  session.beginCall();
  const reminder = session.reminderFor();
  assert.ok(reminder !== null);
  assert.match(reminder, /unrecorded/);
  assert.match(reminder, /ParseCoordinator\.java/);
});

test('session: recording something clears the obligation', () => {
  const session = new Session();
  session.beginCall();
  session.noteRecall(repo.dir, [FILE]);
  repo.write(FILE, 'package com.example;\npublic class ParseCoordinator { void changed() {} }\n');
  session.beginCall();
  // Stamped from the file's own modification time rather than the wall clock. The write and
  // the record happen microseconds apart, and filesystem timestamp granularity can otherwise
  // flip the comparison, which made this test intermittently red.
  session.noteRecord(repo.dir, [FILE], statSync(join(repo.dir, FILE)).mtimeMs + 1);
  assert.equal(session.reminderFor(), null);
});

test('session: the same file is only mentioned once', () => {
  // A nudge repeated on every call is noise, and noise is how a useful signal gets ignored.
  const session = new Session();
  session.beginCall();
  session.noteRecall(repo.dir, [FILE]);
  repo.write(FILE, 'package com.example;\npublic class ParseCoordinator { void changed() {} }\n');
  session.beginCall();
  assert.ok(session.reminderFor() !== null);
  assert.equal(session.reminderFor(), null);
});

test('session: without git there is no reminder at all', () => {
  // There is no way to tell looking from editing without a working tree to compare against,
  // and firing on a guess is worse than staying quiet.
  const plain = tempRepo('tiny-java', { git: false });
  try {
    const session = new Session();
    session.beginCall();
    session.noteRecall(plain.dir, [FILE]);
    plain.write(FILE, 'changed');
    session.beginCall();
    assert.equal(session.reminderFor(), null);
  } finally {
    plain.cleanup();
  }
});
