/**
 * Where missteps live.
 *
 * Deliberately NOT inside the repository being worked on. These records are about how an
 * agent reasoned, not about the code, and they quote both the agent and the user. Writing
 * them into a customer's git history would be wrong on both counts.
 *
 * One file per entry, same Markdown-with-frontmatter format as everything else, so they are
 * readable, diffable and editable by hand.
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { splitFrontmatter } from '../record/serialise.ts';
import type { Misstep } from './types.ts';
import { ulid } from '../store/ulid.ts';
import { userDir } from '../store/userDir.ts';

export function misstepDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env['NIRO_MEMORY_MISSTEPS_DIR'];
  if (override !== undefined && override.length > 0) return override;
  return join(userDir(env), 'missteps');
}

const FIELD_ORDER = [
  'id',
  'at',
  'category',
  'surfaced_by',
  'cost',
  'repo',
  'files',
  'tags',
  'pattern',
  'graph_consulted',
  'commit',
] as const;

export function serialiseMisstep(misstep: Misstep): string {
  const front: Record<string, unknown> = {};
  for (const key of FIELD_ORDER) {
    const value = (misstep as unknown as Record<string, unknown>)[key];
    if (value !== undefined) front[key] = value;
  }
  const body = [
    '## What was being built',
    '',
    misstep.context.trim(),
    '',
    '## Claim',
    '',
    misstep.claim.trim(),
    '',
    '## What made it look true',
    '',
    misstep.basis.trim(),
    '',
    '## What was actually the case',
    '',
    misstep.reality.trim(),
    '',
    '## What would have caught it earlier',
    '',
    misstep.would_have_caught_it.trim(),
    '',
    '## Evidence',
    '',
    ...misstep.evidence.map((e) => `- ${e.trim()}`),
    '',
  ].join('\n');
  return `---\n${stringifyYaml(front, { lineWidth: 0 }).trimEnd()}\n---\n\n${body}`;
}

const SECTION = /^## (.+)$/gm;

export function parseMisstep(text: string): Misstep {
  const { frontmatter, body } = splitFrontmatter(text);
  const front = parseYaml(frontmatter) as Record<string, unknown>;
  const sections = new Map<string, string>();
  const headings = [...body.matchAll(SECTION)];
  headings.forEach((match, index) => {
    const start = (match.index ?? 0) + match[0].length;
    const end = index + 1 < headings.length ? (headings[index + 1]?.index ?? body.length) : body.length;
    sections.set((match[1] ?? '').trim().toLowerCase(), body.slice(start, end).trim());
  });
  const evidence = (sections.get('evidence') ?? '')
    .split('\n')
    .map((line) => line.replace(/^-\s*/, '').trim())
    .filter((line) => line.length > 0);
  return {
    ...(front as unknown as Misstep),
    context: sections.get('what was being built') ?? '',
    evidence,
    claim: sections.get('claim') ?? '',
    basis: sections.get('what made it look true') ?? '',
    reality: sections.get('what was actually the case') ?? '',
    would_have_caught_it: sections.get('what would have caught it earlier') ?? '',
  };
}

export class MisstepStore {
  private readonly dir: string;

  constructor(dir: string = misstepDir()) {
    this.dir = dir;
  }

  get root(): string {
    return this.dir;
  }

  async write(misstep: Misstep): Promise<string> {
    await mkdir(this.dir, { recursive: true });
    const target = join(this.dir, `${misstep.id}.md`);
    const temporary = `${target}.${ulid()}.tmp`;
    await writeFile(temporary, serialiseMisstep(misstep), 'utf8');
    await rename(temporary, target);
    return target;
  }

  /** One entry by id, or null. Ids are file names, so this is one read, not a listing. */
  async read(id: string): Promise<Misstep | null> {
    if (!/^[A-Za-z0-9]+$/.test(id)) return null;
    const path = join(this.dir, `${id}.md`);
    if (!existsSync(path)) return null;
    try {
      return parseMisstep(await readFile(path, 'utf8'));
    } catch {
      return null;
    }
  }

  async list(): Promise<Misstep[]> {
    if (!existsSync(this.dir)) return [];
    const entries = (await readdir(this.dir)).filter((e) => e.endsWith('.md')).sort();
    const out: Misstep[] = [];
    for (const entry of entries) {
      try {
        out.push(parseMisstep(await readFile(join(this.dir, entry), 'utf8')));
      } catch {
        // A hand-edited file that no longer parses. Skipped rather than crashing a listing,
        // and visible because the count will not match the file count.
      }
    }
    return out;
  }
}
