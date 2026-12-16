/**
 * Write-time verification.
 *
 * An agent will sometimes write a method name it misremembered. Catching that now costs one
 * file read. Catching it in six months costs a record nobody can trust. So the check happens
 * on write, never on read. See docs/design.md 7.4.
 *
 * What this can and cannot do: it catches a name that appears nowhere in the claimed file.
 * It does not prove the name is right, because a common leaf such as `run` will match
 * something almost anywhere. It is a guard against invention, not a proof of correctness.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import type { Anchor, Evidence } from '../record/types.ts';
import { leafOf } from '../record/normalise.ts';
import { commitExists } from '../git.ts';

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'target', 'vendor', '.venv']);
const TEST_PATH = /(^|[\\/])(tests?|__tests__|spec|specs)([\\/]|$)|\.(test|spec)\.|(Test|Tests|IT|Spec)\.\w+$/;
const MAX_FILES_SCANNED = 5000;

export type AnchorVerification =
  | { verified: true }
  | { verified: false; reason: 'file-missing' | 'symbol-not-found' | 'unreadable' };

/** Word-boundary search for the final identifier inside the claimed file. */
export function verifyAnchor(repoRoot: string, anchor: Anchor): AnchorVerification {
  const path = join(repoRoot, anchor.file);
  if (!existsSync(path)) return { verified: false, reason: 'file-missing' };
  if (anchor.symbol === undefined) return { verified: true };

  let contents: string;
  try {
    contents = readFileSync(path, 'utf8');
  } catch {
    return { verified: false, reason: 'unreadable' };
  }
  const leaf = leafOf(anchor.symbol_key ?? anchor.symbol);
  if (leaf.length === 0) return { verified: false, reason: 'symbol-not-found' };
  const found = new RegExp(`(^|[^\\w$])${escapeRegExp(leaf)}([^\\w$]|$)`).test(contents);
  return found ? { verified: true } : { verified: false, reason: 'symbol-not-found' };
}

/**
 * Downgrades an anchor whose symbol could not be found, rather than rejecting the record.
 *
 * A file-level record is useful. A record pointing at a symbol that never existed is a trap.
 * The symbol string is kept so a human can read it and so a later repair has something to
 * work from.
 */
export function downgradeAnchor(anchor: Anchor): Anchor {
  return { ...anchor, kind: 'file', unverified: true };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function walk(dir: string, budget: { left: number }, out: string[]): void {
  if (budget.left <= 0) return;
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (budget.left <= 0) return;
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    let stats;
    try {
      stats = statSync(full);
    } catch {
      continue;
    }
    if (stats.isDirectory()) walk(full, budget, out);
    else {
      budget.left--;
      out.push(full);
    }
  }
}

/**
 * Verifies evidence so that provenance cannot simply be claimed.
 *
 * Without this, any agent could promote its own guess to the shared tier by typing a commit
 * hash that does not exist. See docs/design.md 9.2.
 */
export function verifyEvidence(repoRoot: string, evidence: Evidence): boolean {
  switch (evidence.kind) {
    case 'commit':
      return commitExists(repoRoot, evidence.ref);
    case 'test': {
      const name = leafOf(evidence.ref.replace(/[#:]/g, '.'));
      if (name.length < 3) return false;
      const files: string[] = [];
      walk(repoRoot, { left: MAX_FILES_SCANNED }, files);
      const pattern = new RegExp(`(^|[^\\w$])${escapeRegExp(name)}([^\\w$]|$)`);
      return files.some((file) => {
        const rel = relative(repoRoot, file);
        if (!TEST_PATH.test(rel.split(sep).join('/'))) return false;
        try {
          return pattern.test(readFileSync(file, 'utf8'));
        } catch {
          return false;
        }
      });
    }
    case 'doc':
    case 'adr': {
      const [docPath] = evidence.ref.split('#');
      return docPath !== undefined && existsSync(join(repoRoot, docPath));
    }
    default:
      // Incidents, pull requests, benchmarks and links cannot be checked locally.
      // Unverifiable is not the same as false; it simply cannot promote a record on its own.
      return false;
  }
}
