/**
 * history: how the reasoning itself changed.
 *
 * Distinct from `why`, which answers what is true now. This walks everything, superseded
 * records included, because the fact that the codebase fooled somebody once is worth
 * knowing: it will probably fool the next person the same way.
 */
import type { FileStore } from '../store/fileStore.ts';
import type { MemoryRecord } from '../record/types.ts';
import { timelineFor } from '../chain.ts';
import { matchRecord } from '../anchor/resolve.ts';
import type { ToolResult } from './recordDecision.ts';
import type { WhyContext } from './why.ts';

export interface HistoryInput {
  file?: string;
  symbol?: string;
}

function firstLine(body: string): string {
  const line = body.split('\n').find((l) => l.trim().length > 0)?.trim() ?? '';
  return line.length > 120 ? `${line.slice(0, 117)}...` : line;
}

export async function history(contexts: WhyContext[], input: HistoryInput): Promise<ToolResult> {
  if (input.file === undefined && input.symbol === undefined) {
    return { ok: false, text: 'history needs a file, a symbol, or both.' };
  }

  const matched: MemoryRecord[] = [];
  for (const context of contexts) {
    const { records } = await context.store.list();
    for (const stored of records) {
      if (matchRecord(stored.record, {
        ...(input.file === undefined ? {} : { file: input.file }),
        ...(input.symbol === undefined ? {} : { symbol: input.symbol }),
      }) === 'none') continue;
      matched.push(stored.record);
    }
  }

  const target = input.symbol ?? input.file ?? '';
  if (matched.length === 0) {
    return { ok: true, text: `No records for ${target}, so there is no history of the reasoning here.`, shown: [], matched: 0 };
  }

  const byId = new Map(matched.map((r) => [r.id, r]));
  const lines = [`How the thinking about ${target} changed:`, ''];

  for (const event of timelineFor(matched)) {
    const record = byId.get(event.recordId);
    const label = record === undefined ? event.recordId : `[${record.type}] ${firstLine(record.body)}`;
    lines.push(`  ${event.at.slice(0, 10)}  ${event.what.padEnd(14)} ${label}`);
    if (event.detail !== undefined) lines.push(`              ${' '.repeat(14)} ${event.detail}`);
  }

  const superseded = matched.filter((r) => r.status === 'superseded');
  if (superseded.length > 0) {
    lines.push('', `${superseded.length} record(s) here are superseded. They are kept, not deleted:`, '');
    for (const record of superseded) {
      lines.push(`  ${record.id}  [${record.type}] ${firstLine(record.body)}`);
      lines.push(`    replaced by ${(record.superseded_by ?? []).join(', ')}`);
    }
  }
  return { ok: true, text: lines.join('\n').trimEnd(), shown: matched.map((r) => r.id), matched: matched.length };
}
