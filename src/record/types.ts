/**
 * The record contract.
 *
 * These shapes are the one thing that must be identical everywhere. A record written by
 * one agent must be readable and repairable by a different agent months later, so nothing
 * here may vary per adapter. See docs/design.md section 12.1.
 */

export const KNOWN_RECORD_TYPES = [
  'landmine',
  'constraint',
  'rejected-alternative',
  'decision',
  'coupling',
  'assumption',
  'open-question',
] as const;

export type KnownRecordType = (typeof KNOWN_RECORD_TYPES)[number];

/** Custom types are allowed by configuration. Unknown types rank as `decision`. */
export type RecordType = string;

export const SCOPES = ['symbol', 'file', 'module', 'repo', 'cross-repo'] as const;
export type Scope = (typeof SCOPES)[number];

export const STATUSES = ['active', 'drifted', 'superseded', 'retracted'] as const;
export type Status = (typeof STATUSES)[number];

export const TIERS = ['local', 'shared'] as const;
export type Tier = (typeof TIERS)[number];

/**
 * Where a record came from, in descending order of trust.
 * `stated` requires a verbatim quote; see docs/design.md section 12.5.
 */
export const PROVENANCES = ['stated', 'derived', 'imported', 'inferred'] as const;
export type Provenance = (typeof PROVENANCES)[number];

export const ANCHOR_KINDS = [
  'method',
  'function',
  'class',
  'config-key',
  'block',
  'file',
  'module',
] as const;
export type AnchorKind = (typeof ANCHOR_KINDS)[number];

/**
 * A pointer into the code. `file` is always present, which is what lets a record degrade
 * to file scope instead of being lost when a symbol is renamed beyond recognition.
 */
export interface Anchor {
  repo: string;
  file: string;
  kind: AnchorKind;
  /** Canonical name including the parameter list, e.g. `com.foo.Order.retry(String)`. */
  symbol?: string;
  /** Derived: the symbol without its parameter list. Used for fallback matching. */
  symbol_key?: string;
  /** Canonical identity from a code graph, when one is available. The join key. */
  graph_id?: string;
  /** A short verbatim quote used to relocate and verify the region. */
  excerpt?: string;
  /** Repository commit the anchor was written against. A hint, never a key. */
  commit?: string;
  /** Set when write-time verification could not find the symbol. */
  unverified?: boolean;
}

export const EVIDENCE_KINDS = [
  'commit',
  'test',
  'incident',
  'pr',
  'adr',
  'benchmark',
  'doc',
  'url',
] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export interface Evidence {
  kind: EvidenceKind;
  ref: string;
  /** Set by write-time verification. Unverified evidence cannot promote a record. */
  verified?: boolean;
}

export interface FlowMembership {
  flow: string;
  role: string;
}

export const REVISION_KINDS = [
  'created',
  'anchor-repair',
  'body-edit',
  'status-change',
  'corroborated',
  'superseded',
] as const;
export type RevisionKind = (typeof REVISION_KINDS)[number];

/** Records are append only. Every change adds one of these rather than editing in place. */
export interface Revision {
  at: string;
  kind: RevisionKind;
  by: 'automatic' | 'agent' | 'human';
  from?: string;
  to?: string;
  note?: string;
}

export interface Signals {
  survival: number;
  corroboration: number;
  retrieval: number;
  contradiction: number;
}

export interface MemoryRecord {
  id: string;
  type: RecordType;
  scope: Scope;
  status: Status;
  tier: Tier;
  provenance: Provenance;
  /** Required when provenance is `stated`. The user's own words, verbatim. */
  quote?: string;
  anchors: Anchor[];
  flows?: FlowMembership[];
  evidence?: Evidence[];
  supersedes?: string[];
  superseded_by?: string[];
  revisions?: Revision[];
  signals: Signals;
  created: string;
  /** Namespaced open map for plugin fields. The core never interprets it. */
  extra?: Record<string, unknown>;
  /** Prose. What was decided, why, and what was rejected. */
  body: string;
}

export function emptySignals(): Signals {
  return { survival: 0, corroboration: 0, retrieval: 0, contradiction: 0 };
}
