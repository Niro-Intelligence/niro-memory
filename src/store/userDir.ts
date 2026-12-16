/**
 * The one directory outside every repository.
 *
 * Missteps, the store registry, per-session state, the read log and any retrieval cache live
 * here, because none of them belong to one repository and none of them may be committed.
 * Everything under it can be deleted and is rebuilt on demand, except two things: the
 * missteps, and `app/`, the copy of the package that hooks and client configs point at when
 * install ran through npx (src/cli/stableCopy.ts). Deleting `app/` breaks those until install
 * runs again. See docs/design.md 10.2.
 *
 * `NIRO_MEMORY_HOME` redirects it, which is how tests keep a developer's real state out of
 * the run.
 */
import { homedir } from 'node:os';
import { join } from 'node:path';

export function userDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env['NIRO_MEMORY_HOME'];
  if (override !== undefined && override.length > 0) return override;
  return join(homedir(), '.niro-memory');
}
