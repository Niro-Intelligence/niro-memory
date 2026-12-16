/**
 * Obligations: the portable way to make capture happen.
 *
 * The design originally leaned on a stop hook, which most agents do not have. So the server
 * keeps track itself. When an agent asks what is known about a file, that is noted. If the
 * file then changes and no record follows, a later tool call carries a reminder.
 *
 * Three things stop this becoming noise, and all three matter:
 *
 *  - It asks git whether the file really changed. The server sees its own tool calls and
 *    nothing else, so without that check it would fire every time an agent merely looked.
 *  - It compares the file's modification time against when a record was last written for it.
 *    Recording once does not buy silence forever; a later edit is a new obligation.
 *  - It never fires on the same call that noticed the file, and never twice for one file.
 *
 * A session is the lifetime of this process. One client, one process, one session, which
 * needs no cooperation from the client at all. See docs/design.md 12.3.
 */
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { isGitRepo, modifiedFiles } from './git.ts';

/** One agent can work across several repositories from a parent folder, so a file on its
 *  own is not a unique key. Every entry is scoped to the repository that owns it. */
function key(repoRoot: string, file: string): string {
  return `${repoRoot}\u0000${file}`;
}

export class Session {
  private calls = 0;
  private readonly recalledAtCall = new Map<string, number>();
  private readonly recordedAt = new Map<string, number>();
  private readonly reminded = new Set<string>();
  /** Ids already put in front of this session by retrieval by objective. Once each. */
  private readonly shownIds = new Set<string>();

  /** Called at the start of every tool invocation. */
  beginCall(): void {
    this.calls++;
  }

  noteRecall(repoRoot: string, files: string[]): void {
    for (const file of files) {
      const k = key(repoRoot, file);
      if (!this.recalledAtCall.has(k)) this.recalledAtCall.set(k, this.calls);
    }
  }

  noteRecord(repoRoot: string, files: string[], at: number = Date.now()): void {
    for (const file of files) {
      const k = key(repoRoot, file);
      this.recordedAt.set(k, at);
      this.reminded.delete(k);
    }
  }

  /**
   * Files this session asked about, that have since changed, with no record covering the
   * change. Returns nothing outside a git repository: there is no way to tell looking from
   * editing without a working tree, and firing on a guess is worse than staying quiet.
   */
  outstanding(): Array<{ repoRoot: string; file: string }> {
    const byRepo = new Map<string, string[]>();
    for (const [k, call] of this.recalledAtCall) {
      if (call >= this.calls) continue;
      const [repoRoot = '', file = ''] = k.split('\u0000');
      byRepo.set(repoRoot, [...(byRepo.get(repoRoot) ?? []), file]);
    }

    const out: Array<{ repoRoot: string; file: string }> = [];
    for (const [repoRoot, candidates] of byRepo) {
      if (candidates.length === 0 || !isGitRepo(repoRoot)) continue;
      for (const file of modifiedFiles(repoRoot, candidates)) {
        if (!candidates.includes(file)) continue;
        const recorded = this.recordedAt.get(key(repoRoot, file));
        if (recorded !== undefined) {
          try {
            // A record was written for this file, but it has been touched again since.
            // That later edit is its own obligation.
            if (statSync(join(repoRoot, file)).mtimeMs <= recorded) continue;
          } catch {
            continue;
          }
        }
        out.push({ repoRoot, file });
      }
    }
    return out;
  }

  alreadyShown(id: string): boolean {
    return this.shownIds.has(id);
  }

  markShown(ids: Iterable<string>): void {
    for (const id of ids) this.shownIds.add(id);
  }

  /** One reminder per file per session. Repeating it turns a nudge into noise. */
  reminderFor(): string | null {
    const outstanding = this.outstanding().filter((e) => !this.reminded.has(key(e.repoRoot, e.file)));
    if (outstanding.length === 0) return null;
    for (const entry of outstanding) this.reminded.add(key(entry.repoRoot, entry.file));
    const list = outstanding.slice(0, 3).map((e) => e.file).join(', ');
    const more = outstanding.length > 3 ? ` and ${outstanding.length - 3} more` : '';
    return (
      `unrecorded: you asked about ${list}${more}, and ${
        outstanding.length === 1 ? 'it has' : 'they have'
      } since changed with no record covering the change. ` +
      'If a decision was made there, record it now while the reasoning is still in context.'
    );
  }
}
