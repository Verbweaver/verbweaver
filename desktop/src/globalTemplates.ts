/**
 * Global templates (#201).
 *
 * Three layers:
 * - shipped defaults: inside the app (assets/templates in dev, templates-defaults when packaged).
 *   Never edited; each release replaces them.
 * - global templates: the user's copies in the templates folder (templates/nodes, templates/compiler,
 *   project/README.md). Edited on Settings → Templates; new projects and Re-seed copy from here.
 * - project templates: each project's own templates/ folder and README.md.
 *
 * Syncing adds missing global templates and updates the ones the user hasn't changed. It never
 * replaces a template the user edited. Restore replaces them on request.
 */
import * as fs from 'fs/promises';
import * as path from 'path';
import { createHash } from 'crypto';

/** Records the default each global template was last seeded from: global path -> hash. */
export const SEED_RECORD = '.verbweaver-defaults.json';
/** Hashes of every past version of each shipped default, keyed by its path under the defaults root. */
export const DEFAULT_HISTORY = 'default-hashes.json';

export type DefaultEntry = { defaultRel: string; globalRel: string };
export type SyncResult = { added: string[]; updated: string[]; kept: string[] };

const toPosix = (p: string) => p.split(/[\\/]+/).join('/');

/** Where a shipped default lives among the global templates, or null if it isn't a template. */
export function globalPathFor(defaultRel: string): string | null {
  const p = toPosix(defaultRel);
  if (!p.toLowerCase().endsWith('.md')) return null;
  if (p.startsWith('nodes/') || p.startsWith('compiler/')) return `templates/${p}`;
  if (p === 'projects/README.md') return 'project/README.md';
  return null;
}

/** Hash text with line endings normalised, so a CRLF checkout matches its LF original. */
export function templateHash(content: string | Buffer): string {
  const text = (typeof content === 'string' ? content : content.toString('utf-8')).replace(/\r\n/g, '\n');
  return createHash('sha256').update(text, 'utf-8').digest('hex');
}

async function exists(p: string): Promise<boolean> {
  try { await fs.stat(p); return true } catch { return false }
}

async function listFiles(root: string, sub = ''): Promise<string[]> {
  const out: string[] = [];
  let entries: import('fs').Dirent[] = [];
  try { entries = await fs.readdir(path.join(root, sub), { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const rel = sub ? `${sub}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...await listFiles(root, rel));
    else if (e.isFile()) out.push(rel);
  }
  return out;
}

/** Every shipped default that has a place among the global templates. */
export async function listDefaults(defaultsRoot: string): Promise<DefaultEntry[]> {
  const out: DefaultEntry[] = [];
  for (const rel of await listFiles(defaultsRoot)) {
    const globalRel = globalPathFor(rel);
    if (globalRel) out.push({ defaultRel: toPosix(rel), globalRel });
  }
  return out.sort((a, b) => a.globalRel.localeCompare(b.globalRel));
}

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try { return JSON.parse(await fs.readFile(file, 'utf-8')) as T } catch { return fallback }
}

async function writeTemplate(dst: string, content: Buffer) {
  await fs.mkdir(path.dirname(dst), { recursive: true });
  await fs.writeFile(dst, content);
}

/**
 * Add missing global templates and update the ones the user hasn't changed.
 * A template counts as unchanged if it matches what was last seeded into it; with no record yet
 * (folders from 0.9.0 and earlier), if it matches any past shipped version of that default.
 */
export async function syncGlobalTemplates(base: string, defaultsRoot: string): Promise<SyncResult> {
  const result: SyncResult = { added: [], updated: [], kept: [] };
  await fs.mkdir(base, { recursive: true });
  const recordFile = path.join(base, SEED_RECORD);
  const record = await readJson<Record<string, string>>(recordFile, {});
  const history = await readJson<Record<string, string[]>>(path.join(defaultsRoot, DEFAULT_HISTORY), {});

  for (const { defaultRel, globalRel } of await listDefaults(defaultsRoot)) {
    const def = await fs.readFile(path.join(defaultsRoot, defaultRel));
    const defHash = templateHash(def);
    const dst = path.join(base, globalRel);
    if (!(await exists(dst))) {
      await writeTemplate(dst, def);
      record[globalRel] = defHash;
      result.added.push(globalRel);
      continue;
    }
    const curHash = templateHash(await fs.readFile(dst));
    if (curHash === defHash) {
      record[globalRel] = defHash;
      continue;
    }
    const untouched = record[globalRel] !== undefined
      ? curHash === record[globalRel]
      : (history[defaultRel] || []).includes(curHash);
    if (untouched) {
      await writeTemplate(dst, def);
      record[globalRel] = defHash;
      result.updated.push(globalRel);
    } else {
      result.kept.push(globalRel);
    }
  }
  await fs.writeFile(recordFile, JSON.stringify(record, null, 2) + '\n', 'utf-8');
  return result;
}

/** Global templates that have a shipped default, and which of them differ from it. */
export async function describeDefaults(base: string, defaultsRoot: string): Promise<{ withDefault: string[]; changed: string[] }> {
  const withDefault: string[] = [];
  const changed: string[] = [];
  for (const { defaultRel, globalRel } of await listDefaults(defaultsRoot)) {
    withDefault.push(globalRel);
    const defHash = templateHash(await fs.readFile(path.join(defaultsRoot, defaultRel)));
    let curHash: string | null = null;
    try { curHash = templateHash(await fs.readFile(path.join(base, globalRel))); } catch {}
    if (curHash !== defHash) changed.push(globalRel);
  }
  return { withDefault, changed };
}

/**
 * Replace global templates with their shipped defaults. With no list, restores every template
 * that differs from its default. Returns the templates restored. Paths not in the defaults are ignored.
 */
export async function restoreDefaults(base: string, defaultsRoot: string, globalRels?: string[]): Promise<string[]> {
  const wanted = globalRels ? new Set(globalRels.map(toPosix)) : null;
  const recordFile = path.join(base, SEED_RECORD);
  const record = await readJson<Record<string, string>>(recordFile, {});
  const restored: string[] = [];
  for (const { defaultRel, globalRel } of await listDefaults(defaultsRoot)) {
    if (wanted && !wanted.has(globalRel)) continue;
    const def = await fs.readFile(path.join(defaultsRoot, defaultRel));
    const defHash = templateHash(def);
    let curHash: string | null = null;
    try { curHash = templateHash(await fs.readFile(path.join(base, globalRel))); } catch {}
    record[globalRel] = defHash;
    if (curHash === defHash) continue;
    await writeTemplate(path.join(base, globalRel), def);
    restored.push(globalRel);
  }
  await fs.mkdir(base, { recursive: true });
  await fs.writeFile(recordFile, JSON.stringify(record, null, 2) + '\n', 'utf-8');
  return restored;
}

/**
 * Where new projects and Re-seed take templates from: the global templates when present,
 * else the shipped defaults.
 */
export async function templateSources(base: string, defaultsRoot: string | null): Promise<{ nodes: string | null; compiler: string | null; readme: string | null }> {
  const pick = async (...candidates: (string | null)[]) => {
    for (const c of candidates) if (c && await exists(c)) return c;
    return null;
  };
  return {
    nodes: await pick(path.join(base, 'templates', 'nodes'), defaultsRoot && path.join(defaultsRoot, 'nodes')),
    compiler: await pick(path.join(base, 'templates', 'compiler'), defaultsRoot && path.join(defaultsRoot, 'compiler')),
    readme: await pick(path.join(base, 'project', 'README.md'), defaultsRoot && path.join(defaultsRoot, 'projects', 'README.md')),
  };
}
