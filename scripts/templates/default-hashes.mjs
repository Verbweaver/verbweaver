#!/usr/bin/env node
/**
 * Writes assets/templates/default-hashes.json: for each shipped default template, the hashes of
 * every version it has had in git history (#201).
 *
 * The desktop app uses it when a global templates folder has no seed record yet (from 0.9.0 and
 * earlier): a template matching a past default is one the user never changed, so it is safe to
 * update. Run this whenever a template in assets/templates changes, after committing the change:
 *
 *   npm run templates:hashes
 *
 * Hashes are SHA-256 of the text with CRLF line endings turned into LF, as in desktop/src/globalTemplates.ts.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT = path.join(REPO, 'assets', 'templates');
const OUT = path.join(ROOT, 'default-hashes.json');

const git = (...args) => execFileSync('git', args, { cwd: REPO, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 });
const hash = (buf) => createHash('sha256').update(buf.toString('utf-8').replace(/\r\n/g, '\n'), 'utf-8').digest('hex');

function templates(dir, sub = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, sub), { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const rel = sub ? `${sub}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...templates(dir, rel));
    else if (rel.toLowerCase().endsWith('.md') && /^(nodes|compiler)\/|^projects\/README\.md$/.test(rel)) out.push(rel);
  }
  return out.sort();
}

const result = {};
for (const rel of templates(ROOT)) {
  const repoPath = `assets/templates/${rel}`;
  const hashes = new Set([hash(fs.readFileSync(path.join(ROOT, rel)))]);
  // Each commit that touched the file (following renames), with the path it had then
  const log = git('log', '--follow', '--name-only', '--format=%x00%H', '--', repoPath).toString('utf-8');
  for (const chunk of log.split('\0').filter(Boolean)) {
    const [commit, ...rest] = chunk.trim().split('\n').filter(Boolean);
    const oldPath = rest[rest.length - 1];
    if (!commit || !oldPath) continue;
    try { hashes.add(hash(git('show', `${commit}:${oldPath}`))); } catch { /* deleted in this commit */ }
  }
  result[rel] = [...hashes].sort();
}
fs.writeFileSync(OUT, JSON.stringify(result, null, 2) + '\n');
console.log(`Wrote ${path.relative(REPO, OUT)}: ${Object.keys(result).length} templates, ${Object.values(result).flat().length} hashes`);
