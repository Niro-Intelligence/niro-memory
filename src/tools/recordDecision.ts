/**
 * record_decision: write a record.
 *
 * The result always says what the pipeline did, including what it changed and why. Silent
 * normalising, silent downgrades and silent demotions are how a store stops being trusted.
 */
import type { FileStore } from '../store/fileStore.ts';
import type { PrepareInput, PrepareOptions } from '../record/prepare.ts';
import { prepareRecord } from '../record/prepare.ts';
import { receipt, shortSymbol, withReceipt } from '../receipt.ts';

export interface ToolResult {
  ok: boolean;
  text: string;
  /** Ids put in front of the model by this call. For the read log; ids only. */
  shown?: string[];
  /** How many records matched before the budget, for the read log. */
  matched?: number;
}

/** Nothing was written, so there is nothing to tell the developer about. */
const NO_RECEIPT = null;

export async function recordDecision(
  store: FileStore,
  input: PrepareInput,
  options: PrepareOptions,
): Promise<ToolResult> {
  const { record, validation, notes } = prepareRecord(input, options);

  if (!validation.ok) {
    const lines = [
      'Record rejected. Nothing was written.',
      '',
      ...validation.errors.map((e) => `  ${e.field}: ${e.message}`),
    ];
    if (validation.warnings.length > 0) {
      lines.push('', 'Warnings:', ...validation.warnings.map((w) => `  ${w.field}: ${w.message}`));
    }
    return { ok: false, text: withReceipt(lines.join('\n'), NO_RECEIPT) };
  }

  const stored = await store.write(record);
  const lines = [
    `Recorded ${record.id} (${record.type}, ${record.tier} tier, provenance ${record.provenance}).`,
    `  ${stored.path}`,
  ];
  if (notes.length > 0) lines.push('', 'What changed on the way in:', ...notes.map((n) => `  - ${n}`));
  if (validation.warnings.length > 0) {
    lines.push('', 'Warnings:', ...validation.warnings.map((w) => `  ${w.field}: ${w.message}`));
  }

  const anchor = record.anchors[0];
  const where = shortSymbol(anchor?.symbol_key) ?? anchor?.file.split('/').pop() ?? 'this code';
  const quoted = record.provenance === 'stated' ? ', quoting you' : '';
  const extra = record.anchors.length > 1 ? ` and ${record.anchors.length - 1} other place(s)` : '';
  const line = receipt(`Recorded a ${record.type} on ${where}${extra}${quoted}`);

  return { ok: true, text: withReceipt(lines.join('\n'), line) };
}
