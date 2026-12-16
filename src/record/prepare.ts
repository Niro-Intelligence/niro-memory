/**
 * The write pipeline.
 *
 * Everything that happens between an agent asking for a record and a file existing:
 * redaction, name normalising, existence checking, evidence checking, tier promotion, and
 * validation last so it judges the finished record.
 *
 * Both writing tools go through here. Nothing else may write a record.
 */
import type {
  Anchor,
  AnchorKind,
  Evidence,
  FlowMembership,
  MemoryRecord,
  Provenance,
  Scope,
} from './types.ts';
import { emptySignals } from './types.ts';
import { normaliseSymbol } from './normalise.ts';
import { redact, type RedactionPattern } from './redact.ts';
import { decidePromotion } from './promote.ts';
import { validateRecord, type ValidationResult } from './validate.ts';
import { downgradeAnchor, verifyAnchor, verifyEvidence } from '../anchor/verify.ts';
import { currentCommit, isGitRepo } from '../git.ts';
import { ulid } from '../store/ulid.ts';

export interface RawAnchor {
  repo: string;
  file: string;
  symbol?: string;
  kind?: AnchorKind;
  excerpt?: string;
}

export interface PrepareInput {
  type: string;
  scope?: Scope;
  provenance: Provenance;
  quote?: string;
  anchors: RawAnchor[];
  flows?: FlowMembership[];
  evidence?: Evidence[];
  body: string;
  extra?: Record<string, unknown>;
}

export interface PrepareOptions {
  repoRoot: string;
  now?: () => string;
  newId?: () => string;
  redactionPatterns?: RedactionPattern[];
  allowedTypes?: readonly string[];
}

export interface PrepareResult {
  record: MemoryRecord;
  validation: ValidationResult;
  /** What the pipeline did to the input. Always reported, never silent. */
  notes: string[];
}

export function prepareRecord(input: PrepareInput, options: PrepareOptions): PrepareResult {
  const { repoRoot } = options;
  const notes: string[] = [];
  const at = (options.now ?? (() => new Date().toISOString()))();
  const patterns = options.redactionPatterns ?? [];

  const bodyRedaction = redact(input.body, patterns);
  if (bodyRedaction.hits.length > 0) {
    notes.push(`redacted from body: ${[...new Set(bodyRedaction.hits)].join(', ')}`);
  }

  let quote: string | undefined;
  if (input.quote !== undefined) {
    const quoteRedaction = redact(input.quote, patterns);
    if (quoteRedaction.hits.length > 0) {
      notes.push(`redacted from quote: ${[...new Set(quoteRedaction.hits)].join(', ')}`);
    }
    quote = quoteRedaction.text;
  }

  const headCommit = isGitRepo(repoRoot) ? currentCommit(repoRoot) : null;

  const anchors: Anchor[] = input.anchors.map((raw) => {
    const excerpt = raw.excerpt === undefined ? undefined : redact(raw.excerpt, patterns).text;
    let anchor: Anchor = {
      repo: raw.repo,
      file: raw.file,
      kind: raw.kind ?? (raw.symbol === undefined ? 'file' : 'method'),
      ...(excerpt === undefined ? {} : { excerpt }),
      ...(headCommit === null ? {} : { commit: headCommit }),
    };

    if (raw.symbol !== undefined && raw.symbol.trim().length > 0) {
      const normalised = normaliseSymbol(raw.symbol);
      if (normalised.symbol !== raw.symbol.trim()) {
        notes.push(`normalised "${raw.symbol.trim()}" to "${normalised.symbol}"`);
      }
      anchor = { ...anchor, symbol: normalised.symbol, symbol_key: normalised.symbol_key };

      const check = verifyAnchor(repoRoot, anchor);
      if (!check.verified) {
        anchor = downgradeAnchor(anchor);
        notes.push(
          `anchor for "${normalised.symbol}" downgraded to file level (${check.reason}); ` +
            'the record is kept, a wrong symbol anchor would be worse than none',
        );
      }
    }
    return anchor;
  });

  const evidence: Evidence[] | undefined = input.evidence?.map((item) => ({
    ...item,
    verified: verifyEvidence(repoRoot, item),
  }));
  const unverified = (evidence ?? []).filter((e) => e.verified !== true);
  if (unverified.length > 0) {
    notes.push(`evidence not verifiable here: ${unverified.map((e) => `${e.kind}:${e.ref}`).join(', ')}`);
  }

  const promotion = decidePromotion({
    provenance: input.provenance,
    ...(quote === undefined ? {} : { quote }),
    ...(evidence === undefined ? {} : { evidence }),
  });
  if (promotion.demotedBecause !== undefined) {
    notes.push(`provenance demoted to "${promotion.provenance}": ${promotion.demotedBecause}`);
  }

  // If every symbol anchor was downgraded, the record is about files, not symbols.
  const anySymbolAnchor = anchors.some((a) => a.symbol !== undefined && a.unverified !== true);
  const scope: Scope = input.scope ?? (anySymbolAnchor ? 'symbol' : 'file');
  const effectiveScope: Scope = scope === 'symbol' && !anySymbolAnchor ? 'file' : scope;
  if (effectiveScope !== scope) {
    notes.push('scope widened from "symbol" to "file" because no symbol anchor verified');
  }

  const record: MemoryRecord = {
    id: (options.newId ?? ulid)(),
    type: input.type,
    scope: effectiveScope,
    status: 'active',
    tier: promotion.tier,
    provenance: promotion.provenance,
    ...(quote === undefined ? {} : { quote }),
    created: at,
    anchors,
    ...(input.flows === undefined ? {} : { flows: input.flows }),
    ...(evidence === undefined ? {} : { evidence }),
    signals: emptySignals(),
    revisions: [{ at, kind: 'created', by: 'agent' }],
    ...(input.extra === undefined ? {} : { extra: input.extra }),
    body: bodyRedaction.text,
  };

  const validation = validateRecord(record, {
    ...(options.allowedTypes === undefined ? {} : { allowedTypes: options.allowedTypes }),
  });
  return { record, validation, notes };
}
