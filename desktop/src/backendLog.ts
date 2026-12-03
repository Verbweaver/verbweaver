// Backend console log for the desktop app (#207).
// Keeps the backend's recent output in memory so Settings > Console Log can show
// what happened before it was opened, and appends it to a size-capped file in the
// app's data folder so the log survives a crash. No Electron imports: main.ts
// passes in the folder and a callback.

import { appendFile, mkdir, rename, rm, stat } from 'fs/promises';
import { join } from 'path';
import type { BackendLogEntry, BackendLogStream } from '@verbweaver/shared';

export const MAX_LINES = 2000;
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const LOG_FILE_NAME = 'backend.log';

export class BackendLog {
  private lines: BackendLogEntry[] = [];
  private partial: Record<BackendLogStream, string> = { stdout: '', stderr: '', app: '' };
  private writeChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly logDir: string | null,
    private readonly onEntry?: (entry: BackendLogEntry) => void,
    private readonly maxLines = MAX_LINES,
    private readonly maxFileBytes = MAX_FILE_BYTES,
  ) {}

  get filePath(): string | null {
    return this.logDir ? join(this.logDir, LOG_FILE_NAME) : null;
  }

  // Add a raw output chunk. Chunks can end mid-line; the rest waits for the next chunk.
  append(stream: BackendLogStream, chunk: string | Buffer): void {
    const text = this.partial[stream] + String(chunk);
    const parts = text.split(/\r?\n/);
    this.partial[stream] = parts.pop() ?? '';
    for (const line of parts) this.push(stream, line);
  }

  // Flush any unfinished line, e.g. when the backend exits.
  flush(): void {
    for (const stream of Object.keys(this.partial) as BackendLogStream[]) {
      if (this.partial[stream]) {
        const line = this.partial[stream];
        this.partial[stream] = '';
        this.push(stream, line);
      }
    }
  }

  // A line written by the app itself, such as a marker for each backend start.
  note(text: string): void {
    this.push('app', text);
  }

  getLines(): BackendLogEntry[] {
    return [...this.lines];
  }

  // Clears the on-screen buffer only; the log file keeps its history.
  clear(): void {
    this.lines = [];
  }

  toText(entries: BackendLogEntry[] = this.lines): string {
    return entries.map(formatEntry).join('\n') + (entries.length ? '\n' : '');
  }

  // Resolves once everything appended so far is on disk (used by tests).
  whenWritten(): Promise<void> {
    return this.writeChain;
  }

  private push(stream: BackendLogStream, text: string): void {
    const entry: BackendLogEntry = { time: new Date().toISOString(), stream, text };
    this.lines.push(entry);
    if (this.lines.length > this.maxLines) this.lines.splice(0, this.lines.length - this.maxLines);
    this.writeToFile(formatEntry(entry) + '\n');
    try {
      this.onEntry?.(entry);
    } catch {
      // A closed window must not stop logging
    }
  }

  private writeToFile(text: string): void {
    const dir = this.logDir;
    if (!dir) return;
    const file = join(dir, LOG_FILE_NAME);
    // Serialise writes so lines stay in order and rotation never races an append
    this.writeChain = this.writeChain
      .then(async () => {
        await mkdir(dir, { recursive: true });
        const size = await stat(file).then((s) => s.size, () => 0);
        if (size + Buffer.byteLength(text) > this.maxFileBytes && size > 0) {
          const backup = `${file}.1`;
          await rm(backup, { force: true });
          await rename(file, backup);
        }
        await appendFile(file, text, 'utf-8');
      })
      .catch((e) => {
        console.warn('Could not write backend log file:', e);
      });
  }
}

export function formatEntry(entry: BackendLogEntry): string {
  const tag = entry.stream === 'stderr' ? 'ERR' : entry.stream === 'app' ? 'APP' : 'OUT';
  return `${entry.time} ${tag} ${entry.text}`;
}
