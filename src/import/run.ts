/**
 * The bootstrap importer, deterministic tier.
 *
 * An empty store is useless for the first month, and the first month is when people give up
 * on it. Most projects adopting this already have years of history, and that history is the
 * only place the reasoning survives at all.
 *
 * Nothing here uses a model, a network call or a key. Everything it produces was measured
 * against three real repositories first, and the filters exist because the unfiltered
 * versions produced garbage.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { FileStore } from '../store/fileStore.ts';
import { prepareRecord, type PrepareInput } from '../record/prepare.ts';
import type { MemoryRecord } from '../record/types.ts';
import { loadHistory, summarise, type HistoryStats } from './history.ts';
import { findReverts } from './signals.ts';

/** Namespaced so a plugin field can never collide with a core one. */
export const IMPORT_KEY = 'com.niro.memory.import_key';

export interface ImportReport {
  repoRoot: string;
  history: HistoryStats;
  revertsFound: number;
  revertsSkippedAsBare: number;
  written: number;
  skippedAlreadyImported: number;
  rejected: Array<{ key: string; why: string }>;
  byType: Record<string, number>;
  dryRun: boolean;
}

function importKeyOf(record: MemoryRecord): string | null {
  const value = record.extra?.[IMPORT_KEY];
  return typeof value === 'string' ? value : null;
}

function revertInput(
  repoName: string,
  finding: { revert: { sha: string; date: string; subject: string; body: string }; original: { sha: string; subject: string } | null; files: string[] },
): { key: string; input: PrepareInput } {
  const { revert, original, files } = finding;
  const lines = [
    `Tried and backed out on ${revert.date}: ${revert.subject}`,
    '',
    revert.body.length > 0 ? revert.body : 'The revert commit gave no further explanation.',
  ];
  if (original !== null) {
    lines.push('', `The change that was undone: ${original.subject} (${original.sha.slice(0, 8)}).`);
  }
  lines.push(
    '',
    'Read this before attempting the same approach again. A revert is the only place a ' +
      'rejected alternative is usually written down, so treat it as a warning rather than as history.',
  );

  const evidence = [{ kind: 'commit' as const, ref: revert.sha }];
  if (original !== null) evidence.push({ kind: 'commit' as const, ref: original.sha });

  return {
    key: `revert:${revert.sha}`,
    input: {
      type: 'rejected-alternative',
      scope: files.length > 0 ? 'file' : 'repo',
      provenance: 'imported',
      anchors:
        files.length > 0
          ? files.slice(0, 6).map((file) => ({ repo: repoName, file, kind: 'file' as const }))
          : [{ repo: repoName, file: '.', kind: 'file' as const }],
      evidence,
      body: lines.join('\n'),
      extra: { [IMPORT_KEY]: `revert:${revert.sha}` },
    },
  };
}

export interface ImportOptions {
  dryRun?: boolean;
  /** How far back to read. Old commits describe code that has since been rewritten. */
  limit?: number;
  now?: () => string;
}

export async function runImport(
  repoRoot: string,
  storeRoot: string,
  options: ImportOptions = {},
): Promise<ImportReport> {
  const repoName = repoRoot.split('/').filter((p) => p.length > 0).pop() ?? 'repo';
  const store = new FileStore(storeRoot);
  const commits = loadHistory(repoRoot, options.limit);
  const fileExists = (path: string): boolean => existsSync(join(repoRoot, path));

  const reverts = findReverts(commits);

  const { records: existing } = await store.list();
  // Note the .record: list() returns stored entries, not bare records. Getting this wrong
  // meant no keys were collected at all, so every run would have doubled the store.
  const alreadyImported = new Set(
    existing.map((stored) => importKeyOf(stored.record)).filter((k): k is string => k !== null),
  );

  const report: ImportReport = {
    repoRoot,
    history: summarise(commits),
    revertsFound: reverts.length,
    revertsSkippedAsBare: 0,
    written: 0,
    skippedAlreadyImported: 0,
    rejected: [],
    byType: {},
    dryRun: options.dryRun === true,
  };

  // A revert whose message says nothing durable is not worth a record: "X was reverted" is
  // readable from git log, and this project records only what you cannot read off the code
  // and the history. The closing paragraph the generator adds would otherwise carry any
  // revert past a length-based bar, which is a quality check defeating itself.
  const substantiveReverts = reverts.filter(
    (finding) => finding.revert.body.trim().length > 0 || (finding.original?.body ?? '').trim().length > 0,
  );
  report.revertsSkippedAsBare = reverts.length - substantiveReverts.length;

  const candidates = [
    ...substantiveReverts.map((finding) =>
      revertInput(repoName, {
        revert: finding.revert,
        original: finding.original === null ? null : { sha: finding.original.sha, subject: finding.original.subject },
        files: finding.files.filter(fileExists),
      }),
    ),
  ];

  for (const candidate of candidates) {
    // Running twice must not double the store. The key is derived from the signal itself,
    // so it is stable across runs without needing anything remembered between them.
    if (alreadyImported.has(candidate.key)) {
      report.skippedAlreadyImported++;
      continue;
    }
    const prepared = prepareRecord(candidate.input, {
      repoRoot,
      ...(options.now === undefined ? {} : { now: options.now }),
    });
    if (!prepared.validation.ok) {
      // Usually a revert whose message said nothing durable. Refusing it is correct, and
      // counting it is what stops the refusal being invisible.
      report.rejected.push({
        key: candidate.key,
        why: prepared.validation.errors.map((e) => `${e.field}: ${e.message}`).join('; '),
      });
      continue;
    }
    report.byType[prepared.record.type] = (report.byType[prepared.record.type] ?? 0) + 1;
    report.written++;
    if (options.dryRun !== true) await store.write(prepared.record);
  }

  return report;
}

export function formatImportReport(report: ImportReport): string {
  const h = report.history;
  const lines = [
    report.dryRun ? 'DRY RUN, nothing was written.' : 'Import complete.',
    `  ${report.repoRoot}`,
    '',
    'history read:',
    `  ${h.total} commit(s): ${h.usable} usable, ${h.merges} merges, ${h.bots} bot or dependency, ${h.noBody} with no message body`,
    '',
    'signals:',
    `  reverts found       ${report.revertsFound}` +
      (report.revertsSkippedAsBare > 0 ? `  (${report.revertsSkippedAsBare} said nothing durable, skipped)` : ''),
    '',
    `records ${report.dryRun ? 'that would be written' : 'written'}: ${report.written}`,
  ];
  for (const [type, count] of Object.entries(report.byType).sort()) lines.push(`  ${String(count).padStart(4)}  ${type}`);
  if (report.skippedAlreadyImported > 0) {
    lines.push(`  ${String(report.skippedAlreadyImported).padStart(4)}  already imported, skipped`);
  }
  if (report.rejected.length > 0) {
    lines.push('', `${report.rejected.length} candidate(s) refused as too thin to be worth keeping:`);
    for (const item of report.rejected.slice(0, 5)) lines.push(`  - ${item.key}: ${item.why.slice(0, 100)}`);
    if (report.rejected.length > 5) lines.push(`  ...and ${report.rejected.length - 5} more`);
  }
  return lines.join('\n');
}
