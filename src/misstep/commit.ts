/**
 * Which commit a misstep was written against.
 *
 * The server runs in one folder, and the entry names a repository by `repo`. Those are often
 * not the same place: a session started in a monorepo parent records a misstep about one
 * service folder under it, and a session in one service records a misstep about a sibling.
 * So three places are looked at, and each counts only if git says it belongs to a repository
 * whose own name is `repo` (a worktree counts under its repository's name):
 *
 *   1. `<startDir>/<repo>`        a service folder under the session's folder
 *   2. `<startDir>/../<repo>`     a sibling of the session's folder
 *   3. `<startDir>` itself        the session is inside that repository
 *
 * Then:
 *   - matches from two different repositories that share the name (a nested repository, or a
 *     child and a sibling both called `lib`): no commit, the name alone cannot tell them apart;
 *   - several checkouts of the same repository (a worktree next to another): the session's own
 *     checkout if it is one of them, because that is the code it worked on, otherwise none;
 *   - exactly one checkout: its commit;
 *   - no repository named: no commit, because a later reader could not tell whose it is.
 *
 * A missing commit says "not known"; a commit from the wrong repository would say something
 * false, which is worse (design: degrade, never lose).
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { repoIdentity, type RepoIdentity } from '../git.ts';

export function commitForMisstep(startDir: string, repo: string | undefined): string | null {
  const name = repo?.trim();
  if (name === undefined || name.length === 0) return null;
  const matches = new Map<string, RepoIdentity>();
  let own: RepoIdentity | null = null;
  for (const candidate of [join(startDir, name), join(startDir, '..', name), startDir]) {
    if (!existsSync(candidate)) continue;
    const identity = repoIdentity(candidate);
    if (identity === null || identity.name !== name) continue;
    matches.set(identity.root, identity);
    if (candidate === startDir) own = identity;
  }
  const found = [...matches.values()];
  if (found.length === 0) return null;
  if (new Set(found.map((m) => m.commonDir)).size > 1) return null;
  if (found.length === 1) return found[0]?.commit ?? null;
  return own?.commit ?? null;
}
