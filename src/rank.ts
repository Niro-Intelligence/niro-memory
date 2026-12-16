/**
 * Ranking, and how many records to show.
 *
 * The order is by damage prevented, not by how closely the words match. A landmine on the
 * method you are about to edit matters more than a decision record that happens to use more
 * of the same vocabulary. See docs/design.md 11.5.
 *
 * Everything here is deterministic. No model, no embeddings, no similarity scoring.
 */
import type { MemoryRecord, Provenance } from './record/types.ts';

/** Lower sorts first. Unknown types rank as `decision`. */
const TYPE_WEIGHT: Record<string, number> = {
  landmine: 0,
  constraint: 1,
  coupling: 2,
  'rejected-alternative': 3,
  decision: 4,
  assumption: 5,
  'open-question': 6,
};
const DEFAULT_TYPE_WEIGHT = TYPE_WEIGHT['decision'] ?? 4;

const PROVENANCE_WEIGHT: Record<Provenance, number> = {
  stated: 0,
  derived: 1,
  imported: 2,
  inferred: 3,
};

/** How precisely the record points at what was asked about. */
export type AnchorPrecision = 'symbol' | 'file' | 'module';
const PRECISION_WEIGHT: Record<AnchorPrecision, number> = { symbol: 0, file: 1, module: 2 };

export interface Rankable {
  record: MemoryRecord;
  precision: AnchorPrecision;
}

/** Budgets by the shape of the thing being answered. See docs/design.md 11.5. */
export const BUDGETS = { symbol: 5, path: 5, set: 3 } as const;
export type BudgetShape = keyof typeof BUDGETS;

export function compareForDisplay(a: Rankable, b: Rankable): number {
  const type = (TYPE_WEIGHT[a.record.type] ?? DEFAULT_TYPE_WEIGHT) - (TYPE_WEIGHT[b.record.type] ?? DEFAULT_TYPE_WEIGHT);
  if (type !== 0) return type;

  const provenance = PROVENANCE_WEIGHT[a.record.provenance] - PROVENANCE_WEIGHT[b.record.provenance];
  if (provenance !== 0) return provenance;

  const precision = PRECISION_WEIGHT[a.precision] - PRECISION_WEIGHT[b.precision];
  if (precision !== 0) return precision;

  const survival = b.record.signals.survival - a.record.signals.survival;
  if (survival !== 0) return survival;

  // ULIDs sort chronologically, so this is recency without needing to parse a date.
  return b.record.id.localeCompare(a.record.id);
}

export interface Budgeted<T> {
  shown: T[];
  withheld: number;
}

/**
 * Applies the budget. Overflow is always reported as a count, never dropped quietly:
 * silent truncation reads as "there was nothing else", which is a lie the reader cannot
 * detect.
 */
export function applyBudget<T>(items: T[], shape: BudgetShape, override?: number): Budgeted<T> {
  const limit = override ?? BUDGETS[shape];
  if (items.length <= limit) return { shown: items, withheld: 0 };
  return { shown: items.slice(0, limit), withheld: items.length - limit };
}
