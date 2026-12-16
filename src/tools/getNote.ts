/**
 * One note in full, by id.
 *
 * Recall by topic shows one line per note, about forty tokens, because three full notes on
 * every prompt would be the noise that gets a tool switched off. The line carries the id,
 * and this is what the id is for: the agent pulls the whole note only when the line looked
 * relevant. Records and missteps both answer here, because a misstep has no file to pull it
 * by and no other tool returns one.
 */
import type { FileStore } from '../store/fileStore.ts';
import type { MisstepStore } from '../misstep/store.ts';
import type { MemoryRecord } from '../record/types.ts';
import type { Misstep } from '../misstep/types.ts';
import type { ToolResult } from './recordDecision.ts';

export interface NoteContext {
  store: FileStore;
  repoRoot: string;
}

export function renderRecordInFull(record: MemoryRecord, path: string): string {
  const lines = [
    `[${record.type}] ${record.id}  (${record.provenance}, ${record.tier}, ${record.status}, created ${record.created.slice(0, 10)})`,
    `  ${path}`,
    '  anchors:',
    ...record.anchors.map((a) => `    ${a.file}${a.symbol === undefined ? '' : ` :: ${a.symbol}`}${a.unverified === true ? ' (unverified)' : ''}`),
  ];
  if (record.quote !== undefined) lines.push(`  quoted from the user: "${record.quote}"`);
  const evidence = (record.evidence ?? []).map((e) => `${e.kind}:${e.ref}${e.verified === true ? '' : ' (unverified)'}`);
  if (evidence.length > 0) lines.push(`  evidence: ${evidence.join(', ')}`);
  if ((record.supersedes ?? []).length > 0) lines.push(`  supersedes: ${(record.supersedes ?? []).join(', ')}`);
  if ((record.superseded_by ?? []).length > 0) lines.push(`  superseded by: ${(record.superseded_by ?? []).join(', ')}`);
  const revisions = record.revisions ?? [];
  if (revisions.length > 1) lines.push(`  ${revisions.length} revisions, latest ${revisions[revisions.length - 1]?.kind ?? ''} on ${revisions[revisions.length - 1]?.at.slice(0, 10) ?? ''}`);
  lines.push('', record.body.trim());
  return lines.join('\n');
}

export function renderMisstepInFull(misstep: Misstep): string {
  const lines = [
    `[misstep] ${misstep.id}  (${misstep.category}, caught by ${misstep.surfaced_by}, cost ${misstep.cost}, ${String(misstep.at).slice(0, 10)})`,
  ];
  if (misstep.repo !== undefined) lines.push(`  repo: ${misstep.repo}`);
  if ((misstep.files ?? []).length > 0) lines.push(`  files: ${(misstep.files ?? []).join(', ')}`);
  lines.push('', 'What was being built:', `  ${misstep.context.trim()}`, '', 'Claim:', `  ${misstep.claim.trim()}`, '', 'What made it look true:', `  ${misstep.basis.trim()}`, '', 'What was actually the case:', `  ${misstep.reality.trim()}`, '', 'What would have caught it earlier:', `  ${misstep.would_have_caught_it.trim()}`);
  if (misstep.evidence.length > 0) lines.push('', 'Evidence:', ...misstep.evidence.map((e) => `  - ${e}`));
  return lines.join('\n');
}

export type FoundNote =
  | { kind: 'record'; record: MemoryRecord; path: string }
  | { kind: 'misstep'; misstep: Misstep }
  | null;

/** One note by id, from any store here or from the missteps. Null when nothing has that id. */
export async function findNote(contexts: NoteContext[], missteps: MisstepStore, id: string): Promise<FoundNote> {
  const wanted = id.trim();
  if (wanted.length === 0) return null;
  for (const context of contexts) {
    if (!(await context.store.has(wanted))) continue;
    const stored = await context.store.read(wanted);
    return { kind: 'record', record: stored.record, path: stored.path };
  }
  const misstep = await missteps.read(wanted);
  return misstep === null ? null : { kind: 'misstep', misstep };
}

export async function getNote(contexts: NoteContext[], missteps: MisstepStore, id: string): Promise<ToolResult> {
  const wanted = id.trim();
  if (wanted.length === 0) return { ok: false, text: 'recall by id needs the id.' };
  const found = await findNote(contexts, missteps, wanted);
  if (found === null) return { ok: false, text: `No note with id ${wanted} in any store here or among the missteps.`, shown: [], matched: 0 };
  const text = found.kind === 'record' ? renderRecordInFull(found.record, found.path) : renderMisstepInFull(found.misstep);
  return { ok: true, text, shown: [wanted], matched: 1 };
}
