/**
 * recall: what is known about this code, asked before an edit.
 *
 * This is the half of the product that changes outcomes. Answering a question is useful.
 * Handing over the landmine before somebody steps on it is the point.
 */
import type { FileStore } from '../store/fileStore.ts';
import type { MemoryRecord } from '../record/types.ts';
import { checkRecord, matchRecord, type AnchorCheck, type QueryMatch } from '../anchor/resolve.ts';
import { applyBudget, compareForDisplay, type AnchorPrecision } from '../rank.ts';
import type { Session } from '../session.ts';
import type { ToolResult } from './recordDecision.ts';
import { receipt, shortSymbol, withReceipt } from '../receipt.ts';

/**
 * Reading is not an event. A receipt on every lookup would be noise, and noise is how a
 * useful signal gets ignored. So the developer only hears about it when something that
 * costs money if unknown was handed over: a landmine or a constraint.
 */
const NOTABLE = new Set(['landmine', 'constraint']);

export interface RecallInput {
  file?: string;
  symbol?: string;
  limit?: number;
}

/** One place to look: a store and the repository its paths are relative to. */
export interface RecallContext {
  store: FileStore;
  repoRoot: string;
}

export interface RecallOptions {
  session?: Session;
}

interface Hit {
  record: MemoryRecord;
  precision: AnchorPrecision;
  match: QueryMatch;
  checks: AnchorCheck[];
}

function firstLine(body: string): string {
  const line = body.split('\n').find((l) => l.trim().length > 0) ?? '';
  return line.trim().length > 160 ? `${line.trim().slice(0, 157)}...` : line.trim();
}

function warningsFor(hit: Hit): string[] {
  const out: string[] = [];
  if (hit.match === 'signature-changed') {
    out.push('signature changed since this was written; the method is the same one');
  }
  if (hit.record.status === 'drifted') out.push('marked drifted: the anchor did not resolve at the last check');
  if (hit.record.status === 'superseded') out.push('superseded: kept for history, not current');
  for (const check of hit.checks) {
    if (check.state === 'symbol-gone') {
      out.push(`the symbol ${check.anchor.symbol ?? ''} is no longer in ${check.anchor.file}`);
    } else if (check.state === 'file-missing') {
      out.push(`${check.anchor.file} no longer exists`);
    }
  }
  if (hit.record.provenance === 'inferred') out.push('read off the code by an agent, never confirmed');
  if (hit.record.provenance === 'imported') out.push('read out of git history, nobody has confirmed it');
  return out;
}

function render(hit: Hit): string {
  const record = hit.record;
  // All of them. A coupling record points at two files and is meaningless showing one.
  const where = record.anchors
    .map((a) => `${a.file}${a.symbol === undefined ? '' : ` :: ${a.symbol}`}`)
    .join('\n    ');
  const lines = [
    `[${record.type}] ${firstLine(record.body)}`,
    `    ${where}`,
    `    id ${record.id} | ${record.provenance} | ${record.tier}${
      record.signals.survival > 0 ? ` | survived ${record.signals.survival}` : ''
    }`,
  ];
  if (record.quote !== undefined) lines.push(`    quoted: "${record.quote}"`);
  const evidence = (record.evidence ?? []).map((e) => `${e.kind}:${e.ref}${e.verified === true ? '' : ' (unverified)'}`);
  if (evidence.length > 0) lines.push(`    evidence: ${evidence.join(', ')}`);
  for (const warning of warningsFor(hit)) lines.push(`    ! ${warning}`);
  return lines.join('\n');
}

export async function recall(
  contexts: RecallContext[],
  input: RecallInput,
  options: RecallOptions = {},
): Promise<ToolResult> {
  if (input.file === undefined && input.symbol === undefined) {
    return { ok: false, text: 'recall needs a file, a symbol, or both.' };
  }

  const hits: Hit[] = [];
  let unreadableCount = 0;
  for (const context of contexts) {
    const { records, unreadable } = await context.store.list();
    unreadableCount += unreadable.length;
    for (const stored of records) {
      const match = matchRecord(stored.record, {
        ...(input.file === undefined ? {} : { file: input.file }),
        ...(input.symbol === undefined ? {} : { symbol: input.symbol }),
      });
      if (match === 'none') continue;
      hits.push({
        record: stored.record,
        precision: match === 'file-only' ? 'file' : 'symbol',
        match,
        checks: checkRecord(context.repoRoot, stored.record),
      });
    }
    if (input.file !== undefined) options.session?.noteRecall(context.repoRoot, [input.file]);
  }
  const unreadable = { length: unreadableCount };

  const shape = input.symbol === undefined ? 'set' : 'symbol';
  hits.sort(compareForDisplay);
  const { shown, withheld } = applyBudget(hits, shape, input.limit);

  const target = input.symbol ?? input.file ?? '';
  if (shown.length === 0) {
    const lines = [`No records for ${target}.`];
    // Saying "nothing recorded" plainly matters. An agent that reads silence as "no
    // constraints" is exactly the failure this tool exists to prevent, so the absence is
    // stated rather than implied by an empty result.
    lines.push('Nothing has been recorded about this. That is not the same as there being nothing to know.');
    if (unreadable.length > 0) lines.push(`(${unreadable.length} record file(s) could not be read)`);
    return { ok: true, text: lines.join('\n'), shown: [], matched: 0 };
  }

  const lines = [`${hits.length} record(s) for ${target}:`, ''];
  for (const hit of shown) {
    lines.push(render(hit), '');
  }
  if (withheld > 0) lines.push(`${withheld} more not shown. Ask with a higher limit to see them.`);
  if (unreadable.length > 0) lines.push(`${unreadable.length} record file(s) could not be read.`);

  const notable = shown.filter((hit) => NOTABLE.has(hit.record.type));
  let line: string | null = null;
  if (notable.length > 0) {
    const first = notable[0];
    const where = shortSymbol(first?.record.anchors[0]?.symbol_key) ?? first?.record.anchors[0]?.file.split('/').pop();
    const rest = notable.length > 1 ? ` and ${notable.length - 1} more` : '';
    line = receipt(`Surfaced a ${first?.record.type}${rest} on ${where ?? 'this code'} before it was changed`);
  }
  return {
    ok: true,
    text: withReceipt(lines.join('\n').trimEnd(), line),
    shown: shown.map((hit) => hit.record.id),
    matched: hits.length,
  };
}
