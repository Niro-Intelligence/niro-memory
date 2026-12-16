/**
 * note_used: the agent says a note changed what it did.
 *
 * The server can see that a note was shown. It cannot see that the note mattered, because it
 * never sees the agent's reasoning, only its tool calls. So the agent says so, through a call
 * rather than by typing a line itself: a call is logged, which turns "does anybody use these"
 * into a count, and the receipt it returns can only name a note that exists.
 *
 * This is the "use" signal of docs/design.md 9.3 made concrete. Nothing is written into the
 * record: a counter inside a committed file would dirty the working tree on every use. The
 * clause the agent gives is put in the receipt for the developer to read and is NOT logged,
 * because the read log holds ids and counts only and the clause is free text about the task.
 */
import type { MisstepStore } from '../misstep/store.ts';
import { receipt, shortSymbol, withReceipt } from '../receipt.ts';
import { findNote, type NoteContext } from './getNote.ts';
import type { ToolResult } from './recordDecision.ts';

/**
 * What kind of help a use was. Logged with the use (a fixed label, not free text, so the read
 * log still holds no task content), so a report can say how often memory stopped a mistake as
 * opposed to pointing at existing code or confirming a decision. Optional: an agent that does
 * not say leaves the use counted, unlabelled.
 */
export const NOTE_USE_KINDS = ['avoided-mistake', 'reused-code', 'confirmed-decision'] as const;
export type NoteUseKind = (typeof NOTE_USE_KINDS)[number];

export interface NoteUsedInput {
  id: string;
  /** One clause: what the note changed about what the agent did. Goes into the receipt only. */
  how: string;
}

export async function noteUsed(contexts: NoteContext[], missteps: MisstepStore, input: NoteUsedInput): Promise<ToolResult> {
  const id = input.id.trim();
  const how = input.how.replace(/\s+/g, ' ').trim();
  if (id.length === 0) return { ok: false, text: 'note_used needs the id of the note.' };
  if (how.length < 3) return { ok: false, text: 'note_used needs one clause saying what the note changed about what you did.' };
  const found = await findNote(contexts, missteps, id);
  if (found === null) return { ok: false, text: `No note with id ${id} in any store here or among the missteps. Nothing was logged.`, shown: [], matched: 0 };

  let label: string;
  if (found.kind === 'record') {
    const anchor = found.record.anchors[0];
    const where = shortSymbol(anchor?.symbol_key) ?? anchor?.file.split('/').pop() ?? 'this code';
    label = `${found.record.type} on ${where}`;
  } else {
    label = `misstep (${found.misstep.category})`;
  }
  const line = receipt(`Used ${label}: ${how}`);
  return {
    ok: true,
    text: withReceipt(`Noted: ${id} was used. Logged as a use, not written into the note.`, line),
    shown: [id],
    matched: 1,
  };
}
