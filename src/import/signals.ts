/**
 * The signal worth mining from history.
 *
 * Reverts, and nothing else. Nothing here uses a model, a network call or a key.
 *
 * Co-change coupling used to live here and was removed: the same connections are derivable
 * from a code graph, so the records failed this project's own bar of recording only what you
 * cannot read off the code. See the rejected-alternative record in this repository's own
 * store, and docs/design.md 14.1.
 */
import type { Commit } from './history.ts';

const SOURCE_EXT = /\.(java|kt|ts|tsx|js|jsx|py|go|rs|rb|cs|c|h|cpp|scala|php|swift|sql|ya?ml|xml)$/i;

export interface RevertFinding {
  revert: Commit;
  /** The commit it undid, when the subject quotes it and that commit is in range. */
  original: Commit | null;
  files: string[];
}

const REVERT_SUBJECT = /^revert[( "]/i;
const QUOTED = /^revert\s+"(.+)"\s*$/i;

/**
 * Reverts are the only place in a repository where a rejected alternative is written down.
 * That record type is the hardest to obtain any other way, and history hands it over.
 *
 * Measured across three repositories: 6 in 619 commits, 5 in 150, 10 in 1750. Consistently
 * rare and consistently carrying a real reason, which is the shape worth keeping.
 */
export function findReverts(commits: Commit[]): RevertFinding[] {
  const bySubject = new Map<string, Commit>();
  for (const commit of commits) if (!bySubject.has(commit.subject)) bySubject.set(commit.subject, commit);

  const out: RevertFinding[] = [];
  for (const commit of commits) {
    if (!REVERT_SUBJECT.test(commit.subject)) continue;
    const quoted = QUOTED.exec(commit.subject.trim())?.[1];
    const original = quoted === undefined ? null : (bySubject.get(quoted) ?? null);
    const files = [...new Set([...commit.files, ...(original?.files ?? [])])].filter((f) => SOURCE_EXT.test(f));
    out.push({ revert: commit, original, files });
  }
  return out;
}
