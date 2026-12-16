/**
 * Records on disk: Markdown with YAML frontmatter.
 *
 * Markdown rather than JSON because a record has to be greppable, diffable, readable in a
 * pull request, and repairable by hand when something goes wrong. See docs/design.md 10.1.
 */
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import type { Evidence, EvidenceKind, MemoryRecord } from './types.ts';
import { EVIDENCE_KINDS } from './types.ts';

const DELIMITER = '---';

export class RecordParseError extends Error {}

/** Evidence is written compactly (`- commit: 7f2a91c`). Both shapes are accepted on read. */
function readEvidence(raw: unknown): Evidence[] {
  if (!Array.isArray(raw)) return [];
  const out: Evidence[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj['kind'] === 'string' && typeof obj['ref'] === 'string') {
      const kind = obj['kind'] as EvidenceKind;
      out.push(
        obj['verified'] === undefined
          ? { kind, ref: obj['ref'] }
          : { kind, ref: obj['ref'], verified: Boolean(obj['verified']) },
      );
      continue;
    }
    for (const key of Object.keys(obj)) {
      if ((EVIDENCE_KINDS as readonly string[]).includes(key)) {
        const kind = key as EvidenceKind;
        const ref = String(obj[key]);
        // `verified` rides alongside the compact form. Dropping it here made every record
        // read back as unverified, which would let a checked claim quietly lose its standing.
        out.push(obj['verified'] === undefined ? { kind, ref } : { kind, ref, verified: Boolean(obj['verified']) });
        break;
      }
    }
  }
  return out;
}

function writeEvidence(evidence: Evidence[]): Array<Record<string, string | boolean>> {
  return evidence.map((e) =>
    e.verified === undefined ? { [e.kind]: e.ref } : { [e.kind]: e.ref, verified: e.verified },
  );
}

/**
 * Splits frontmatter from body. Only the first two delimiters are significant, so a body
 * containing a horizontal rule survives intact.
 */
export function splitFrontmatter(text: string): { frontmatter: string; body: string } {
  const normalised = text.replace(/\r\n/g, '\n');
  if (!normalised.startsWith(`${DELIMITER}\n`)) {
    throw new RecordParseError('record does not start with a YAML frontmatter block');
  }
  const end = normalised.indexOf(`\n${DELIMITER}`, DELIMITER.length);
  if (end === -1) {
    throw new RecordParseError('frontmatter block is not closed');
  }
  const frontmatter = normalised.slice(DELIMITER.length + 1, end + 1);
  const afterDelimiter = end + 1 + DELIMITER.length;
  return { frontmatter, body: normalised.slice(afterDelimiter).replace(/^\n+/, '').trimEnd() };
}

export function parseRecord(text: string): MemoryRecord {
  const { frontmatter, body } = splitFrontmatter(text);
  let data: unknown;
  try {
    data = parseYaml(frontmatter);
  } catch (cause) {
    throw new RecordParseError(`frontmatter is not valid YAML: ${(cause as Error).message}`);
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new RecordParseError('frontmatter must be a mapping');
  }
  const fields = data as Record<string, unknown>;
  const record = { ...fields, body } as unknown as MemoryRecord;
  if (fields['evidence'] !== undefined) {
    record.evidence = readEvidence(fields['evidence']);
  }
  return record;
}

/** Field order is fixed so that diffs stay small and reviewable. */
const FIELD_ORDER = [
  'id',
  'type',
  'scope',
  'status',
  'tier',
  'provenance',
  'quote',
  'created',
  'anchors',
  'flows',
  'evidence',
  'supersedes',
  'superseded_by',
  'signals',
  'revisions',
  'extra',
] as const;

export function serialiseRecord(record: MemoryRecord): string {
  const { body, ...rest } = record;
  const source = rest as Record<string, unknown>;
  const ordered: Record<string, unknown> = {};
  for (const key of FIELD_ORDER) {
    const value = source[key];
    if (value === undefined) continue;
    ordered[key] = key === 'evidence' ? writeEvidence(value as Evidence[]) : value;
  }
  for (const key of Object.keys(source)) {
    if (!(key in ordered) && source[key] !== undefined) ordered[key] = source[key];
  }
  const frontmatter = stringifyYaml(ordered, { lineWidth: 0 }).trimEnd();
  return `${DELIMITER}\n${frontmatter}\n${DELIMITER}\n\n${body.trimEnd()}\n`;
}
