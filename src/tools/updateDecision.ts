/**
 * update_decision: change a record without editing it in place.
 *
 * Every change appends a revision. Nothing is overwritten and nothing is deleted, because
 * the history of how the reasoning itself changed is what answers "how did we get here".
 */
import type { FileStore } from '../store/fileStore.ts';
import type { MemoryRecord, Revision, Status } from '../record/types.ts';
import { normaliseSymbol } from '../record/normalise.ts';
import type { ToolResult } from './recordDecision.ts';
import { receipt, shortSymbol, withReceipt } from '../receipt.ts';

export type UpdateAction =
  | { action: 'repair-anchor'; file: string; from_symbol?: string; to_symbol: string; note?: string }
  | { action: 'set-status'; status: Status; note?: string }
  | { action: 'corroborate'; note?: string }
  | { action: 'supersede'; superseded_by: string; note?: string };

export interface UpdateOptions {
  now?: () => string;
}

export async function updateDecision(
  store: FileStore,
  id: string,
  update: UpdateAction,
  options: UpdateOptions = {},
): Promise<ToolResult> {
  const at = (options.now ?? (() => new Date().toISOString()))();
  let stored;
  try {
    stored = await store.read(id);
  } catch {
    return { ok: false, text: `No record with id ${id}. Nothing was changed.` };
  }
  const current = stored.record;

  switch (update.action) {
    case 'repair-anchor': {
      const normalised = normaliseSymbol(update.to_symbol);
      const target = current.anchors.findIndex(
        (a) =>
          a.file === update.file &&
          (update.from_symbol === undefined || a.symbol === update.from_symbol || a.symbol_key === update.from_symbol),
      );
      if (target === -1) {
        return {
          ok: false,
          text: `Record ${id} has no anchor on ${update.file}${
            update.from_symbol === undefined ? '' : ` matching ${update.from_symbol}`
          }. Nothing was changed.`,
        };
      }
      const before = current.anchors[target];
      if (before === undefined) return { ok: false, text: `anchor index ${target} vanished` };
      const anchors = [...current.anchors];
      anchors[target] = {
        ...before,
        symbol: normalised.symbol,
        symbol_key: normalised.symbol_key,
        kind: before.kind === 'file' && before.symbol !== undefined ? 'method' : before.kind,
        unverified: false,
      };
      const revision: Revision = {
        at,
        kind: 'anchor-repair',
        by: 'automatic',
        ...(before.symbol === undefined ? {} : { from: before.symbol }),
        to: normalised.symbol,
        ...(update.note === undefined ? {} : { note: update.note }),
      };
      // Survival goes up: the record has now outlived a change to the code around it.
      const next: MemoryRecord = {
        ...current,
        anchors,
        status: current.status === 'drifted' ? 'active' : current.status,
        signals: { ...current.signals, survival: current.signals.survival + 1 },
        revisions: [...(current.revisions ?? []), revision],
      };
      await store.write(next);
      return {
        ok: true,
        text: withReceipt(
          `Repaired anchor on ${id}: ${before.symbol ?? '(file)'} -> ${normalised.symbol}. Provenance and tier unchanged.`,
          receipt(`Repaired a note anchor after a rename: now ${shortSymbol(normalised.symbol_key) ?? 'this code'}`),
        ),
      };
    }

    case 'set-status': {
      const next: MemoryRecord = {
        ...current,
        status: update.status,
        revisions: [
          ...(current.revisions ?? []),
          {
            at,
            kind: 'status-change',
            by: 'agent',
            from: current.status,
            to: update.status,
            ...(update.note === undefined ? {} : { note: update.note }),
          },
        ],
      };
      await store.write(next);
      return {
        ok: true,
        text: withReceipt(
          `Record ${id} status ${current.status} -> ${update.status}.`,
          receipt(`Marked a note ${update.status}`),
        ),
      };
    }

    case 'corroborate': {
      const next: MemoryRecord = {
        ...current,
        signals: { ...current.signals, corroboration: current.signals.corroboration + 1 },
        revisions: [
          ...(current.revisions ?? []),
          { at, kind: 'corroborated', by: 'agent', ...(update.note === undefined ? {} : { note: update.note }) },
        ],
      };
      await store.write(next);
      return {
        ok: true,
        text: withReceipt(
          `Record ${id} corroborated (now ${next.signals.corroboration}). Independent agreement is a real signal.`,
          receipt(`Confirmed an existing note independently (${next.signals.corroboration} times now)`),
        ),
      };
    }

    case 'supersede': {
      if (!(await store.has(update.superseded_by))) {
        return {
          ok: false,
          text: `No record with id ${update.superseded_by} to supersede this one. Nothing was changed.`,
        };
      }
      const next: MemoryRecord = {
        ...current,
        status: 'superseded',
        superseded_by: [...(current.superseded_by ?? []), update.superseded_by],
        revisions: [
          ...(current.revisions ?? []),
          {
            at,
            kind: 'superseded',
            by: 'agent',
            to: update.superseded_by,
            ...(update.note === undefined ? {} : { note: update.note }),
          },
        ],
      };
      await store.write(next);
      return {
        ok: true,
        text: withReceipt(
          `Record ${id} superseded by ${update.superseded_by}. It is kept, not deleted, so the history stays answerable.`,
          receipt('Replaced an out-of-date note, keeping the old one for history'),
        ),
      };
    }
  }
}
