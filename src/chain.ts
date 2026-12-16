/**
 * Record chains: what is true now, and what led here.
 *
 * A record is never edited and never deleted. When a reason stops being true a new record
 * supersedes the old one, so the store holds both. That gives two different questions:
 * "why is it like this today" walks the active records, and "how did we get here" walks
 * everything they replaced. See docs/design.md 9.4.
 */
import type { MemoryRecord } from './record/types.ts';

export interface Chain {
  /** The record that is true now. */
  current: MemoryRecord;
  /** What it replaced, most recent first. Empty when nothing was superseded. */
  replaced: MemoryRecord[];
}

/**
 * Builds the chain behind a record by following `supersedes` backwards.
 *
 * Cycles are possible in a hand-edited store, so visited ids are tracked. A corrupted chain
 * degrades to a shorter one rather than hanging.
 */
export function buildChain(current: MemoryRecord, byId: Map<string, MemoryRecord>): Chain {
  const replaced: MemoryRecord[] = [];
  const seen = new Set<string>([current.id]);
  let frontier = [...(current.supersedes ?? [])];

  while (frontier.length > 0) {
    const next: string[] = [];
    for (const id of frontier) {
      if (seen.has(id)) continue;
      seen.add(id);
      const record = byId.get(id);
      if (record === undefined) continue;
      replaced.push(record);
      next.push(...(record.supersedes ?? []));
    }
    frontier = next;
  }
  // Newest first. ULIDs sort chronologically, so this needs no date parsing.
  replaced.sort((a, b) => b.id.localeCompare(a.id));
  return { current, replaced };
}

/** One thing that happened to a record, for a timeline. */
export interface TimelineEvent {
  at: string;
  recordId: string;
  what: string;
  detail?: string;
}

export function timelineFor(records: MemoryRecord[]): TimelineEvent[] {
  const events: TimelineEvent[] = [];
  for (const record of records) {
    for (const revision of record.revisions ?? []) {
      const detail =
        revision.from !== undefined || revision.to !== undefined
          ? `${revision.from ?? '(none)'} -> ${revision.to ?? '(none)'}`
          : revision.note;
      events.push({
        at: revision.at,
        recordId: record.id,
        what: revision.kind,
        ...(detail === undefined ? {} : { detail }),
      });
    }
    if ((record.revisions ?? []).length === 0) {
      events.push({ at: record.created, recordId: record.id, what: 'created' });
    }
  }
  return events.sort((a, b) => a.at.localeCompare(b.at));
}
