/**
 * The validator.
 *
 * Its job is to keep out records that say nothing. A store full of "refactored for clarity"
 * is worse than an empty one, because every one of those degrades every future search.
 *
 * It checks that fields exist and that claims carry what backs them. It cannot judge whether
 * prose is meaningful, so a determined agent can still pass it with filler. That limit is
 * known and recorded in docs/usecases UC-03, not papered over.
 */
import type { MemoryRecord, Provenance, RecordType } from './types.ts';
import { ANCHOR_KINDS, KNOWN_RECORD_TYPES, PROVENANCES, SCOPES, STATUSES, TIERS } from './types.ts';
import { isUlid } from '../store/ulid.ts';
import { isPlausibleSymbol } from './normalise.ts';

/** Types that assert a reason, and therefore have to show something that backs it. */
const REASON_ASSERTING: RecordType[] = ['decision', 'rejected-alternative', 'constraint', 'landmine'];

const MIN_BODY_WORDS = 20;
const MIN_QUOTE_WORDS = 3;

export interface ValidationIssue {
  field: string;
  message: string;
}

export interface ValidationResult {
  ok: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

function words(text: string): number {
  return text.trim().split(/\s+/).filter((w) => w.length > 0).length;
}

function inSet<T extends string>(value: unknown, set: readonly T[]): value is T {
  return typeof value === 'string' && (set as readonly string[]).includes(value);
}

export interface ValidateOptions {
  /** Extra record types allowed by configuration. Unknown types rank as `decision`. */
  allowedTypes?: readonly string[];
}

export function validateRecord(record: MemoryRecord, options: ValidateOptions = {}): ValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const fail = (field: string, message: string) => errors.push({ field, message });
  const warn = (field: string, message: string) => warnings.push({ field, message });

  if (typeof record.id !== 'string' || !isUlid(record.id)) {
    fail('id', 'must be a 26-character ULID');
  }

  const allowed = [...KNOWN_RECORD_TYPES, ...(options.allowedTypes ?? [])];
  if (typeof record.type !== 'string' || record.type.length === 0) {
    fail('type', 'is required');
  } else if (!allowed.includes(record.type as (typeof KNOWN_RECORD_TYPES)[number])) {
    warn('type', `unknown type "${record.type}"; it will rank as "decision"`);
  }

  if (!inSet(record.scope, SCOPES)) fail('scope', `must be one of ${SCOPES.join(', ')}`);
  if (!inSet(record.status, STATUSES)) fail('status', `must be one of ${STATUSES.join(', ')}`);
  if (!inSet(record.tier, TIERS)) fail('tier', `must be one of ${TIERS.join(', ')}`);
  if (!inSet(record.provenance, PROVENANCES)) {
    fail('provenance', `must be one of ${PROVENANCES.join(', ')}`);
  }

  // The rule that makes `stated` self-evidencing. No quote, no `stated`.
  // See docs/design.md 12.5.
  if ((record.provenance as Provenance) === 'stated') {
    if (typeof record.quote !== 'string' || words(record.quote) < MIN_QUOTE_WORDS) {
      fail(
        'quote',
        'provenance "stated" requires a verbatim quote of the user\'s own words; without one, use "inferred"',
      );
    }
  }

  if (!Array.isArray(record.anchors) || record.anchors.length === 0) {
    fail('anchors', 'at least one anchor is required');
  } else {
    record.anchors.forEach((anchor, index) => {
      const at = `anchors[${index}]`;
      if (!anchor || typeof anchor.repo !== 'string' || anchor.repo.length === 0) {
        fail(`${at}.repo`, 'is required');
      }
      // Always present, which is what lets a record survive a symbol disappearing.
      if (!anchor || typeof anchor.file !== 'string' || anchor.file.length === 0) {
        fail(`${at}.file`, 'is required on every anchor, including symbol anchors');
      }
      if (!anchor || !inSet(anchor.kind, ANCHOR_KINDS)) {
        fail(`${at}.kind`, `must be one of ${ANCHOR_KINDS.join(', ')}`);
      }
      if (anchor?.symbol !== undefined) {
        if (!isPlausibleSymbol(anchor.symbol)) {
          fail(`${at}.symbol`, `"${anchor.symbol}" is not a well-formed canonical name`);
        }
        if (anchor.symbol_key === undefined) {
          fail(`${at}.symbol_key`, 'must be derived whenever a symbol is present');
        }
      }
    });
  }

  if (typeof record.body !== 'string' || words(record.body) < MIN_BODY_WORDS) {
    fail(
      'body',
      `needs at least ${MIN_BODY_WORDS} words explaining why. If the answer is readable off the code, it is not worth a record`,
    );
  }

  // A reason-asserting record has to show something that backs it: evidence, an explicit
  // rejected alternative, or the user having said it outright.
  //
  // This applies to the SHARED tier only. The local tier exists precisely so an agent has
  // somewhere to put a speculative note without pushing it at the team, and requiring proof
  // there would make it unusable. Found by end-to-end testing: the stricter rule made every
  // `inferred` decision unrecordable, which quietly deleted half the two-tier design.
  if (record.tier === 'shared' && REASON_ASSERTING.includes(record.type)) {
    const hasEvidence = Array.isArray(record.evidence) && record.evidence.length > 0;
    const hasRejected = typeof record.body === 'string' && /^\s*rejected\b/im.test(record.body);
    const wasStated = record.provenance === 'stated';
    if (!hasEvidence && !hasRejected && !wasStated) {
      fail(
        'evidence',
        `a shared-tier "${record.type}" needs at least one of: an evidence entry, a "Rejected:" line in the body, or provenance "stated". Unbacked reasoning stays in the local tier`,
      );
    }
  }

  if (!record.signals || typeof record.signals.survival !== 'number') {
    fail('signals', 'is required');
  }
  if (typeof record.created !== 'string' || record.created.length === 0) {
    fail('created', 'is required');
  }

  return { ok: errors.length === 0, errors, warnings };
}
