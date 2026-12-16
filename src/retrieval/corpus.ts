/**
 * The corpus for retrieval by objective: every record in every store a lookup should see,
 * plus every misstep, tokenised once and cached.
 *
 * The cache lives under the user directory, keyed by file path and modification time. A
 * file that has not changed is not re-read; one that has is re-parsed; one that is gone is
 * dropped. Deleting the cache costs one rebuild. Nothing here is committed.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parseRecord } from '../record/serialise.ts';
import { parseMisstep } from '../misstep/store.ts';
import { TIERS } from '../record/types.ts';
import { tierDir } from '../store/paths.ts';
import { userDir } from '../store/userDir.ts';
import { termCounts } from './tokenise.ts';
import { shortSymbol } from '../receipt.ts';
import { KeywordIndex, type IndexedDoc } from './bm25.ts';

const CACHE_VERSION = 2;

interface CacheFile {
  version: number;
  docs: Record<string, IndexedDoc>;
}

export interface CorpusOptions {
  storeRoots: string[];
  misstepDir: string;
  env?: NodeJS.ProcessEnv;
}

export interface Corpus {
  index: KeywordIndex;
  /** How many store directories actually existed and were read. */
  storesSearched: number;
}

function cachePath(env: NodeJS.ProcessEnv): string {
  return join(userDir(env), 'index', 'keyword.json');
}

function readCache(path: string): CacheFile {
  if (!existsSync(path)) return { version: CACHE_VERSION, docs: {} };
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as CacheFile;
    if (parsed.version !== CACHE_VERSION || typeof parsed.docs !== 'object') return { version: CACHE_VERSION, docs: {} };
    return parsed;
  } catch {
    // A corrupt cache is rebuilt, never reported into a conversation.
    return { version: CACHE_VERSION, docs: {} };
  }
}

function writeCache(path: string, cache: CacheFile): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(cache), 'utf8');
    renameSync(temporary, path);
  } catch {
    // Read-only home or a full disk: the search still worked, only the next call is slower.
  }
}

function firstLine(text: string, max = 160): string {
  const line = text.split('\n').find((l) => l.trim().length > 0 && !l.startsWith('#'))?.trim() ?? '';
  return line.length > max ? `${line.slice(0, max - 3)}...` : line;
}

function recordDoc(path: string, mtimeMs: number): IndexedDoc {
  const record = parseRecord(readFileSync(path, 'utf8'));
  const anchors = record.anchors.slice(0, 2).map((a) => a.file).join(' ');
  const text = [record.type, anchors, record.quote ?? '', record.body].join('\n');
  const { tf, length } = termCounts(text);
  const first = record.anchors[0];
  return {
    id: record.id,
    kind: 'record',
    path,
    mtimeMs,
    tf,
    length,
    title: firstLine(record.body),
    meta: {
      type: record.type,
      provenance: record.provenance,
      tier: record.tier,
      status: record.status,
      where: first === undefined ? '' : `${first.file}${first.symbol === undefined ? '' : ` :: ${first.symbol}`}`,
      file: first === undefined ? '' : basename(first.file),
      symbol: shortSymbol(first?.symbol_key) ?? '',
      others: String(Math.max(0, record.anchors.length - 1)),
    },
  };
}

function misstepDoc(path: string, mtimeMs: number): IndexedDoc {
  const misstep = parseMisstep(readFileSync(path, 'utf8'));
  const text = [misstep.category, misstep.context, misstep.claim, misstep.reality].join('\n');
  const { tf, length } = termCounts(text);
  return {
    id: misstep.id,
    kind: 'misstep',
    path,
    mtimeMs,
    tf,
    length,
    title: firstLine(misstep.claim),
    meta: {
      category: String(misstep.category),
      caught: firstLine(misstep.would_have_caught_it, 140),
      at: String(misstep.at ?? '').slice(0, 10),
    },
  };
}

function listMarkdown(dir: string): Array<{ path: string; mtimeMs: number }> {
  if (!existsSync(dir)) return [];
  const out: Array<{ path: string; mtimeMs: number }> = [];
  for (const entry of readdirSync(dir)) {
    if (!entry.endsWith('.md') || entry === 'INDEX.md') continue;
    const path = join(dir, entry);
    try {
      out.push({ path, mtimeMs: statSync(path).mtimeMs });
    } catch {
      // Removed between listing and stat. Skip.
    }
  }
  return out;
}

/** Builds the index, reusing cached tokens for files whose modification time is unchanged. */
export function buildCorpus(options: CorpusOptions): Corpus {
  const env = options.env ?? process.env;
  const path = cachePath(env);
  const cache = readCache(path);
  const fresh: Record<string, IndexedDoc> = {};
  let changed = false;
  let storesSearched = 0;

  const take = (file: { path: string; mtimeMs: number }, kind: 'record' | 'misstep'): void => {
    const cached = cache.docs[file.path];
    if (cached !== undefined && cached.mtimeMs === file.mtimeMs && cached.kind === kind) {
      fresh[file.path] = cached;
      return;
    }
    try {
      fresh[file.path] = kind === 'record' ? recordDoc(file.path, file.mtimeMs) : misstepDoc(file.path, file.mtimeMs);
      changed = true;
    } catch {
      // Unparseable file. Left out of retrieval; the listing commands report it.
    }
  };

  for (const storeRoot of options.storeRoots) {
    let seen = false;
    for (const tier of TIERS) {
      const files = listMarkdown(tierDir(storeRoot, tier));
      if (files.length > 0) seen = true;
      for (const file of files) take(file, 'record');
    }
    if (seen) storesSearched++;
  }
  for (const file of listMarkdown(options.misstepDir)) take(file, 'misstep');

  if (changed || Object.keys(cache.docs).length !== Object.keys(fresh).length) {
    writeCache(path, { version: CACHE_VERSION, docs: fresh });
  }
  const docs = Object.values(fresh).sort((a, b) => a.id.localeCompare(b.id));
  return { index: new KeywordIndex(docs), storesSearched };
}

/** For tests and the CLI: where the cache is. */
export function keywordCachePath(env: NodeJS.ProcessEnv = process.env): string {
  return cachePath(env);
}

/** A stable short name for a document, for logs. */
export function docLabel(doc: IndexedDoc): string {
  return `${doc.kind}:${basename(doc.path, '.md')}`;
}
