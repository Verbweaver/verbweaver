/**
 * Watches the open project folder for changes made outside the app (another editor,
 * `git pull`, a sync tool) and reports them to the renderer in batches (issue #172).
 */
import { watch, type FSWatcher } from 'fs';
import type { FileChangeEvent } from '@verbweaver/shared';

/** Collect events for this long and send them as one batch. */
const COALESCE_MS = 300;

const IGNORED_DIRS = new Set(['.git', 'node_modules', '__pycache__']);
const IGNORED_SUFFIXES = ['.swp', '.swx', '.tmp', '~'];

export function isIgnoredPath(relPath: string): boolean {
  const parts = relPath.replace(/\\/g, '/').split('/');
  if (parts.some(p => IGNORED_DIRS.has(p))) return true;
  const name = parts[parts.length - 1];
  return IGNORED_SUFFIXES.some(s => name.endsWith(s)) || name.startsWith('.#');
}

export class ProjectWatcher {
  private watcher: FSWatcher | null = null;
  private projectPath: string | null = null;
  private pending = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  private restarted = false;

  constructor(private readonly send: (change: FileChangeEvent) => void) {}

  /** Watch a project folder, replacing any previous watch. A no-op if already watching it. */
  start(projectPath: string): void {
    if (this.watcher && this.projectPath === projectPath) return;
    this.stop();
    this.projectPath = projectPath;
    this.restarted = false;
    this.open();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending.clear();
    try { this.watcher?.close(); } catch { /* already closed */ }
    this.watcher = null;
    this.projectPath = null;
  }

  private open(): void {
    const projectPath = this.projectPath;
    if (!projectPath) return;
    try {
      // Recursive watching works on Linux too since Node 20 (Electron 45 ships Node 22)
      this.watcher = watch(projectPath, { recursive: true }, (_event, filename) => {
        if (!filename) {
          // Some platforms drop the name on overflow; still trigger a refresh
          this.queue('');
          return;
        }
        const rel = filename.toString().replace(/\\/g, '/');
        if (!isIgnoredPath(rel)) this.queue(rel);
      });
      this.watcher.on('error', (err) => {
        console.error('[ProjectWatcher] watch error:', err);
        try { this.watcher?.close(); } catch { /* ignore */ }
        this.watcher = null;
        // Retry once (e.g. after a folder was briefly replaced by a sync tool). Once the new
        // watcher has run for a minute, a later error gets its own retry (#182).
        if (!this.restarted && this.projectPath === projectPath) {
          this.restarted = true;
          setTimeout(() => {
            if (this.projectPath !== projectPath || this.watcher) return;
            this.open();
            const reopened = this.watcher;
            if (reopened) {
              setTimeout(() => { if (this.watcher === reopened) this.restarted = false; }, 60_000);
            }
          }, 1000);
        }
      });
      console.log('[ProjectWatcher] watching', projectPath);
    } catch (err) {
      console.error('[ProjectWatcher] could not watch', projectPath, err);
      this.watcher = null;
    }
  }

  private queue(relPath: string): void {
    if (relPath) this.pending.add(relPath);
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      const paths = [...this.pending].sort();
      this.pending.clear();
      this.send({ paths });
    }, COALESCE_MS);
  }
}
