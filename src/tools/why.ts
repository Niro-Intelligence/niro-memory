/**
 * why: what is true now, what it replaced, and what nobody wrote down.
 *
 * The server does not write prose. It gathers the records, the chain behind them, the git
 * history around the same files, and an explicit list of what is NOT recorded, and hands
 * that to the agent, which is already a language model and can write the answer itself.
 *
 * That is why the first release needs no model, no key and no network.
 *
 * The gaps list is the important part. Hand a model a code snippet and it will always
 * produce a confident sounding reason, which is the most dangerous thing this system could
 * do. Naming what is missing means an agent has to contradict data it was given in order to
 * invent something. That is an improvement, not a guarantee, and it is written down as such.
 */
import type { FileStore } from '../store/fileStore.ts';
import type { MemoryRecord } from '../record/types.ts';
import { buildChain, type Chain } from '../chain.ts';
import { matchRecord } from '../anchor/resolve.ts';
import { applyBudget, compareForDisplay } from '../rank.ts';
import { commitCountTouching, commitsTouching, isGitRepo } from '../git.ts';
import type { ToolResult } from './recordDecision.ts';

export interface WhyInput {
  file?: string;
  symbol?: string;
  question?: string;
  limit?: number;
}

export interface WhyContext {
  store: FileStore;
  repoRoot: string;
}

/**
 * Superseded records are context, not the answer, so only their opening paragraph is shown.
 * Printing every replaced record in full is how one question turns into thousands of tokens
 * of things that stopped being true.
 */
function firstParagraph(body: string): string {
  const paragraph = body.trim().split(/\n\s*\n/)[0] ?? '';
  return paragraph.length > 400 ? `${paragraph.slice(0, 397)}...` : paragraph;
}

function renderRecord(record: MemoryRecord, indent = '', full = true): string[] {
  const lines = [`${indent}[${record.type}] ${record.id}  (${record.provenance}, ${record.tier})`];
  const text = full ? record.body.trim() : firstParagraph(record.body);
  for (const line of text.split('\n')) lines.push(`${indent}  ${line}`);
  if (record.quote !== undefined) lines.push(`${indent}  quoted from the user: "${record.quote}"`);
  const evidence = (record.evidence ?? []).map(
    (e) => `${e.kind}:${e.ref}${e.verified === true ? '' : ' (could not be verified here)'}`,
  );
  if (evidence.length > 0) lines.push(`${indent}  evidence: ${evidence.join(', ')}`);
  return lines;
}

export async function why(
  contexts: WhyContext[],
  input: WhyInput,
): Promise<ToolResult> {
  if (input.file === undefined && input.symbol === undefined) {
    return { ok: false, text: 'why needs a file, a symbol, or both.' };
  }
  const target = input.symbol ?? input.file ?? '';

  const matched: MemoryRecord[] = [];
  const byId = new Map<string, MemoryRecord>();
  let repoRoot = contexts[0]?.repoRoot ?? '';
  const files = new Set<string>();

  for (const context of contexts) {
    const { records } = await context.store.list();
    for (const stored of records) byId.set(stored.record.id, stored.record);
    for (const stored of records) {
      if (matchRecord(stored.record, {
        ...(input.file === undefined ? {} : { file: input.file }),
        ...(input.symbol === undefined ? {} : { symbol: input.symbol }),
      }) === 'none') continue;
      matched.push(stored.record);
      repoRoot = context.repoRoot;
      for (const anchor of stored.record.anchors) files.add(anchor.file);
    }
  }
  if (input.file !== undefined) files.add(input.file);

  const active = matched.filter((r) => r.status === 'active' || r.status === 'drifted');
  const chains: Chain[] = active
    .map((record) => buildChain(record, byId))
    .sort((a, b) => compareForDisplay(
      { record: a.current, precision: 'symbol' },
      { record: b.current, precision: 'symbol' },
    ));

  const lines: string[] = [];
  lines.push(`Question: ${input.question ?? `why is ${target} the way it is`}`, '');

  if (chains.length === 0) {
    lines.push('NOTHING IS RECORDED for this.');
    lines.push(
      'Say so plainly. Do not construct a reason from the code: an invented rationale that sounds right is the worst thing this tool can produce.',
    );
  } else {
    // Bounded like every other answer. An unbudgeted `why` on a well documented file returns
    // every record in full, which was measured at roughly 2,800 tokens for three records and
    // grows without limit.
    const budgeted = applyBudget(chains, 'symbol', input.limit);
    lines.push(
      `WHY IT IS THIS WAY NOW (${chains.length} record(s)` +
        (budgeted.withheld > 0 ? `, showing ${budgeted.shown.length}` : '') +
        ')',
      '',
    );
    for (const chain of budgeted.shown) {
      lines.push(...renderRecord(chain.current, '  '), '');
      if (chain.replaced.length > 0) {
        lines.push(`  THIS REPLACED ${chain.replaced.length} earlier record(s), opening lines only:`, '');
        for (const old of chain.replaced) lines.push(...renderRecord(old, '    ', false), '');
      }
    }
    if (budgeted.withheld > 0) {
      lines.push(
        `${budgeted.withheld} more record(s) not shown. Ask again with a higher limit if the answer looks incomplete.`,
        '',
      );
    }
  }

  const fileList = [...files];
  const hasGit = isGitRepo(repoRoot);
  if (hasGit && fileList.length > 0) {
    const commits = commitsTouching(repoRoot, fileList, 8);
    if (commits.length > 0) {
      lines.push('FROM GIT (what changed and when, not why)', '');
      for (const c of commits) lines.push(`  ${c.sha}  ${c.date}  ${c.subject}`);
      lines.push('');
    }
  }

  // Gaps. Stating what is missing is what stops an agent filling the silence.
  const gaps: string[] = [];
  if (chains.length > 0 && chains.every((c) => c.current.anchors.every((a) => a.symbol === undefined))) {
    gaps.push('nothing is recorded at the level of a specific method here, only whole files');
  }
  for (const chain of chains) {
    const unverified = (chain.current.evidence ?? []).filter((e) => e.verified !== true);
    if (unverified.length > 0) {
      gaps.push(`record ${chain.current.id} cites ${unverified.map((e) => `${e.kind}:${e.ref}`).join(', ')}, which could not be checked here`);
    }
    if (chain.current.status === 'drifted') {
      gaps.push(`record ${chain.current.id} points at code that has moved, so it may describe something that no longer exists`);
    }
    if (chain.current.provenance === 'inferred') {
      gaps.push(`record ${chain.current.id} was read off the code by an agent and never confirmed by anyone`);
    }
  }
  if (hasGit && fileList.length > 0) {
    const total = commitCountTouching(repoRoot, fileList);
    const explained = new Set(
      matched.flatMap((r) => (r.evidence ?? []).filter((e) => e.kind === 'commit').map((e) => e.ref.slice(0, 7))),
    );
    if (total > explained.size) {
      gaps.push(
        `${total} commit(s) have touched these files and ${explained.size} of them are referenced by a record, so most changes here have no recorded reason`,
      );
    }
  }

  lines.push('WHAT IS NOT RECORDED', '');
  if (gaps.length === 0) lines.push('  nothing obvious is missing.');
  else for (const gap of gaps) lines.push(`  - ${gap}`);

  return {
    ok: true,
    text: lines.join('\n').trimEnd(),
    shown: chains.length === 0 ? [] : applyBudget(chains, 'symbol', input.limit).shown.map((c) => c.current.id),
    matched: chains.length,
  };
}
