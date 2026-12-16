/**
 * record_misstep: capture a confident claim that turned out to be wrong.
 *
 * The hard part is not the storage. It is that an agent which has just been corrected is
 * the least likely thing in the world to volunteer that it was corrected. So the tool
 * description frames this as data collection rather than confession, and the validator
 * refuses entries that are too vague to teach anybody anything.
 */
import type { Misstep } from '../misstep/types.ts';
import { GRAPH_CONSULTED, MISSTEP_CATEGORIES, PATTERNS } from '../misstep/types.ts';
import type { MisstepStore } from '../misstep/store.ts';
import { redact } from '../record/redact.ts';
import { receipt, withReceipt } from '../receipt.ts';
import { ulid } from '../store/ulid.ts';
import type { ToolResult } from './recordDecision.ts';

export interface MisstepInput {
  category: string;
  context: string;
  claim: string;
  basis: string;
  reality: string;
  surfaced_by: string;
  cost: string;
  would_have_caught_it: string;
  evidence: string[];
  repo?: string;
  files?: string[];
  tags?: string[];
  pattern?: string;
  graph_consulted?: string;
}

const MIN_WORDS = 6;

function words(text: string): number {
  return text.trim().split(/\s+/).filter((w) => w.length > 0).length;
}

export async function recordMisstep(
  store: MisstepStore,
  input: MisstepInput,
  // `commit` is a function so git is only asked once the entry has passed every check below.
  options: { now?: () => string; newId?: () => string; commit?: () => string | null } = {},
): Promise<ToolResult> {
  const problems: string[] = [];

  // Unlike category, these are closed lists: they exist to be counted across entries, and a
  // free-text pattern nobody else uses counts as nothing.
  if (input.pattern !== undefined && !(PATTERNS as readonly string[]).includes(input.pattern)) {
    problems.push(`pattern: "${input.pattern}" is not one of: ${PATTERNS.join(', ')}. Leave it out if none fits`);
  }
  if (input.graph_consulted !== undefined && !(GRAPH_CONSULTED as readonly string[]).includes(input.graph_consulted)) {
    problems.push(`graph_consulted: must be one of ${GRAPH_CONSULTED.join(', ')}`);
  }

  // Each of these is useless when vague. "I was wrong about the code" teaches nobody
  // anything and cannot become a specification for a tool that would have caught it.
  for (const field of ['context', 'claim', 'basis', 'reality', 'would_have_caught_it'] as const) {
    if (words(input[field]) < MIN_WORDS) {
      problems.push(`${field}: needs at least ${MIN_WORDS} words. A vague entry teaches nobody anything`);
    }
  }
  if (input.would_have_caught_it.trim().length > 0 && /^(nothing|none|n\/a)$/i.test(input.would_have_caught_it.trim())) {
    problems.push(
      'would_have_caught_it: "nothing" is almost never true. Name the check, the tool, or the question that would have surfaced it',
    );
  }
  // Without something checkable the entry is an anecdote. The first eight written had all
  // the numbers available and included none of them, and were unreadable within a day.
  const evidence = (input.evidence ?? []).map((e) => e.trim()).filter((e) => e.length > 0);
  if (evidence.length === 0) {
    problems.push('evidence: needs at least one concrete item: a count, a file path, a commit id, or real output');
  } else if (!evidence.some((e) => /\d/.test(e) || e.includes('/') || /\b[0-9a-f]{7,40}\b/.test(e))) {
    problems.push(
      'evidence: none of these can be checked by anybody. Include a real number, a file path, a commit id, or a line of actual output',
    );
  }

  if (problems.length > 0) {
    return { ok: false, text: ['Misstep not recorded.', '', ...problems.map((p) => `  ${p}`)].join('\n') };
  }

  const clean = (value: string): string => redact(value).text;
  const commit = options.commit?.() ?? null;
  const misstep: Misstep = {
    id: (options.newId ?? ulid)(),
    at: (options.now ?? (() => new Date().toISOString()))(),
    category: input.category,
    context: clean(input.context),
    claim: clean(input.claim),
    basis: clean(input.basis),
    reality: clean(input.reality),
    surfaced_by: input.surfaced_by,
    cost: input.cost,
    would_have_caught_it: clean(input.would_have_caught_it),
    evidence: evidence.map(clean),
    ...(input.repo === undefined ? {} : { repo: input.repo }),
    ...(input.files === undefined ? {} : { files: input.files }),
    ...(input.tags === undefined ? {} : { tags: input.tags }),
    ...(input.pattern === undefined ? {} : { pattern: input.pattern }),
    ...(input.graph_consulted === undefined ? {} : { graph_consulted: input.graph_consulted }),
    ...(commit === null ? {} : { commit }),
  };

  const path = await store.write(misstep);
  const known = (MISSTEP_CATEGORIES as readonly string[]).includes(input.category);
  const lines = [
    `Recorded misstep ${misstep.id} (${misstep.category}, surfaced by ${misstep.surfaced_by}, cost ${misstep.cost}).`,
    `  ${path}`,
  ];
  if (!known) {
    lines.push('', `Note: "${input.category}" is not one of the known shapes. That is allowed, and worth reviewing.`);
  }
  return {
    ok: true,
    text: withReceipt(lines.join('\n'), receipt(`Recorded a misstep: ${misstep.category}, caught by ${misstep.surfaced_by}`)),
  };
}
