/**
 * The file store: one record per file, named by ULID.
 *
 * Two agents in two worktrees can write in the same millisecond without colliding, because
 * creation never touches a shared file. Updates append a revision rather than editing in
 * place, so an edit conflict is rare instead of routine. See docs/design.md 10.2.
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { MemoryRecord, Revision, Tier } from '../record/types.ts';
import { TIERS } from '../record/types.ts';
import { parseRecord, serialiseRecord } from '../record/serialise.ts';
import { recordPath, tierDir } from './paths.ts';
import { ulid } from './ulid.ts';

export class RecordNotFoundError extends Error {}

export interface StoredRecord {
  record: MemoryRecord;
  tier: Tier;
  path: string;
}

export class FileStore {
  // Written out rather than a parameter property: Node's type stripping only erases types,
  // and a parameter property emits an assignment. Keeping the source erasable is what lets
  // tests run straight off the TypeScript with no build step.
  private readonly storeRoot: string;

  constructor(storeRoot: string) {
    this.storeRoot = storeRoot;
  }

  get root(): string {
    return this.storeRoot;
  }

  /**
   * Writes a record atomically. A crash mid-write leaves the temporary file behind rather
   * than a half-written record, because a truncated record is unparseable and silently
   * loses knowledge, which is the failure this whole project exists to prevent.
   */
  async write(record: MemoryRecord): Promise<StoredRecord> {
    const tier = record.tier;
    const directory = tierDir(this.storeRoot, tier);
    await mkdir(directory, { recursive: true });
    const target = recordPath(this.storeRoot, tier, record.id);
    const temporary = `${target}.${ulid()}.tmp`;
    await writeFile(temporary, serialiseRecord(record), 'utf8');
    await rename(temporary, target);
    return { record, tier, path: target };
  }

  async read(id: string): Promise<StoredRecord> {
    for (const tier of TIERS) {
      const path = recordPath(this.storeRoot, tier, id);
      if (!existsSync(path)) continue;
      const record = parseRecord(await readFile(path, 'utf8'));
      return { record, tier, path };
    }
    throw new RecordNotFoundError(`no record with id ${id}`);
  }

  async has(id: string): Promise<boolean> {
    return TIERS.some((tier) => existsSync(recordPath(this.storeRoot, tier, id)));
  }

  /** Reads every record. Unparseable files are reported, never silently skipped. */
  async list(): Promise<{ records: StoredRecord[]; unreadable: Array<{ path: string; reason: string }> }> {
    const records: StoredRecord[] = [];
    const unreadable: Array<{ path: string; reason: string }> = [];
    for (const tier of TIERS) {
      const directory = tierDir(this.storeRoot, tier);
      if (!existsSync(directory)) continue;
      const entries = await readdir(directory);
      for (const entry of entries.sort()) {
        if (!entry.endsWith('.md')) continue;
        const path = join(directory, entry);
        try {
          records.push({ record: parseRecord(await readFile(path, 'utf8')), tier, path });
        } catch (cause) {
          unreadable.push({ path, reason: (cause as Error).message });
        }
      }
    }
    return { records, unreadable };
  }

  /**
   * Records anchored to a file, or to a symbol within it.
   *
   * Symbol matching falls back to `symbol_key`, so adding a parameter reports a changed
   * signature rather than losing the record. See docs/design.md 7.5.
   */
  async findByAnchor(file: string, symbolKey?: string): Promise<StoredRecord[]> {
    const { records } = await this.list();
    return records.filter((stored) =>
      stored.record.anchors.some((anchor) => {
        if (anchor.file !== file) return false;
        if (symbolKey === undefined) return true;
        return anchor.symbol_key === symbolKey;
      }),
    );
  }

  /** Appends a revision. Records are never edited in place. */
  async appendRevision(id: string, revision: Revision): Promise<StoredRecord> {
    const stored = await this.read(id);
    const revisions = [...(stored.record.revisions ?? []), revision];
    return this.write({ ...stored.record, revisions });
  }
}
