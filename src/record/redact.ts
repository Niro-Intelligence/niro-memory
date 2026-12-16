/**
 * Redaction on the write path.
 *
 * Records are free text written by a model and committed to a repository. Sooner or later
 * one will contain a token or a hostname. Reasoning text is frequently more sensitive than
 * the code it describes, because it carries incident detail and commercial context.
 *
 * This runs before anything reaches disk, never after. See docs/design.md section 18.
 */

export interface RedactionPattern {
  name: string;
  pattern: RegExp;
}

/** Deliberately conservative. A false positive costs a word; a miss commits a secret. */
export const DEFAULT_PATTERNS: RedactionPattern[] = [
  { name: 'private-key', pattern: /-----BEGIN[ A-Z]*PRIVATE KEY-----[\s\S]*?-----END[ A-Z]*PRIVATE KEY-----/g },
  { name: 'aws-access-key', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: 'github-token', pattern: /\bgh[pousr]_[A-Za-z0-9]{16,}\b/g },
  { name: 'slack-token', pattern: /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g },
  { name: 'openai-key', pattern: /\bsk-[A-Za-z0-9_-]{20,}\b/g },
  { name: 'jwt', pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  { name: 'bearer', pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/gi },
  {
    name: 'assigned-secret',
    pattern:
      /\b(api[_-]?key|secret|password|passwd|token|credential)s?\s*[:=]\s*["']?([A-Za-z0-9._~+/-]{8,})["']?/gi,
  },
];

export interface RedactionResult {
  text: string;
  hits: string[];
}

export function redact(text: string, extra: RedactionPattern[] = []): RedactionResult {
  let out = text;
  const hits: string[] = [];
  for (const { name, pattern } of [...DEFAULT_PATTERNS, ...extra]) {
    out = out.replace(new RegExp(pattern.source, pattern.flags), (match, ...groups) => {
      hits.push(name);
      // For assignments keep the key so the sentence still reads, and drop only the value.
      if (name === 'assigned-secret' && typeof groups[0] === 'string') {
        return `${groups[0]}=[redacted]`;
      }
      return `[redacted:${name}]`;
    });
  }
  return { text: out, hits };
}
