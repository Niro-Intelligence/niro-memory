/**
 * Drift marking. Runs from a git hook after a commit.
 *
 * It is allowed to do exactly one thing: mark. It never repairs and it never asks anybody
 * anything. The person who renamed a symbol did not sign up to maintain somebody else's
 * record, and interrupting them is how a tool gets uninstalled.
 *
 * Repair happens later, by whichever agent is next working in that file with the context
 * already loaded. See docs/design.md 8.1.
 */
import { execFileSync } from 'node:child_process';
import { FileStore } from '../store/fileStore.ts';
import { checkRecord, hasDrifted } from '../anchor/resolve.ts';
import { isGitRepo } from '../git.ts';

export interface DriftReport {
  checked: number;
  markedDrifted: number;
  clearedDrifted: number;
  stillDrifted: number;
  skipped: string[];
}

function changedInLastCommit(repoRoot: string): string[] | null {
  try {
    const out = execFileSync('git', ['diff', '--name-only', 'HEAD~1', 'HEAD'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.split('\n').map((l) => l.trim()).filter((l) => l.length > 0);
  } catch {
    // First commit, shallow clone, or no git. Fall back to checking everything.
    return null;
  }
}

export async function runDrift(
  repoRoot: string,
  storeRoot: string,
  options: { all?: boolean; now?: () => string } = {},
): Promise<DriftReport> {
  const store = new FileStore(storeRoot);
  const at = (options.now ?? (() => new Date().toISOString()))();
  const { records, unreadable } = await store.list();

  const touched = options.all === true || !isGitRepo(repoRoot) ? null : changedInLastCommit(repoRoot);
  const report: DriftReport = {
    checked: 0,
    markedDrifted: 0,
    clearedDrifted: 0,
    stillDrifted: 0,
    skipped: unreadable.map((u) => u.path),
  };

  for (const stored of records) {
    const record = stored.record;
    if (record.status === 'superseded' || record.status === 'retracted') continue;
    // Only look at records whose anchors touch something the commit changed.
    if (touched !== null && !record.anchors.some((a) => touched.includes(a.file))) continue;

    report.checked++;
    const drifted = hasDrifted(checkRecord(repoRoot, record));

    if (drifted && record.status !== 'drifted') {
      await store.write({
        ...record,
        status: 'drifted',
        revisions: [
          ...(record.revisions ?? []),
          { at, kind: 'status-change', by: 'automatic', from: record.status, to: 'drifted', note: 'anchors no longer resolve' },
        ],
      });
      report.markedDrifted++;
    } else if (!drifted && record.status === 'drifted') {
      // The anchors resolve again, usually because a change was reverted. Clearing the flag
      // is safe; it does not repair a symbol, it only stops claiming a problem that is gone.
      await store.write({
        ...record,
        status: 'active',
        revisions: [
          ...(record.revisions ?? []),
          { at, kind: 'status-change', by: 'automatic', from: 'drifted', to: 'active', note: 'anchors resolve again' },
        ],
      });
      report.clearedDrifted++;
    } else if (drifted) {
      report.stillDrifted++;
    }
  }
  return report;
}

export function formatDriftReport(report: DriftReport): string {
  const lines = [
    `checked ${report.checked} record(s)`,
    `  newly drifted:   ${report.markedDrifted}`,
    `  cleared:         ${report.clearedDrifted}`,
    `  still drifted:   ${report.stillDrifted}`,
  ];
  if (report.skipped.length > 0) lines.push(`  unreadable:      ${report.skipped.length}`);
  return lines.join('\n');
}
