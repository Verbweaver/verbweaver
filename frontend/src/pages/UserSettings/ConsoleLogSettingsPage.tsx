import { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, Download, FolderOpen, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import clsx from 'clsx';
import { Button } from '../../components/ui/Button';
import { isElectron, type BackendLogEntry } from '@verbweaver/shared';

// Matches the main process buffer (desktop/src/backendLog.ts)
const MAX_LINES = 2000;

// uvicorn writes all its messages to stderr, so the stream alone doesn't mean
// "error"; look at the text instead. Tracebacks are followed by indented
// `File "..."` lines and end with `SomeError: message`.
const ERROR_LINE = /\b(ERROR|CRITICAL)\b|Traceback \(most recent call last\)|^\s+File "|^[A-Za-z_.]*(Error|Exception)\b.*:/;

function isErrorLine(entry: BackendLogEntry): boolean {
  return entry.stream !== 'app' && ERROR_LINE.test(entry.text);
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString();
}

function toText(entries: BackendLogEntry[]): string {
  return entries.map((e) => `${e.time} ${e.stream === 'stderr' ? 'ERR' : e.stream === 'app' ? 'APP' : 'OUT'} ${e.text}`).join('\n');
}

/** Settings > Console Log (desktop only, #207): the backend's recent output, for bug reports. */
export default function ConsoleLogSettingsPage() {
  const [entries, setEntries] = useState<BackendLogEntry[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);
  // Follow new lines unless the user has scrolled up to read something
  const stickToBottom = useRef(true);

  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.getBackendLog) return;
    let cancelled = false;
    const pending: BackendLogEntry[] = [];
    let loaded = false;
    // Subscribe first so nothing that arrives during the initial load is lost
    const unsubscribe = api.onBackendLog((_event, entry) => {
      if (!loaded) {
        pending.push(entry);
        return;
      }
      setEntries((prev) => {
        const next = [...prev, entry];
        return next.length > MAX_LINES ? next.slice(next.length - MAX_LINES) : next;
      });
    });
    api.getBackendLog().then((lines) => {
      if (cancelled) return;
      loaded = true;
      // Lines that arrived during the load are usually already in the snapshot
      const seen = new Set(lines.map((l) => `${l.time}|${l.stream}|${l.text}`));
      const extra = pending.filter((l) => !seen.has(`${l.time}|${l.stream}|${l.text}`));
      setEntries([...lines, ...extra].slice(-MAX_LINES));
    }).catch((e) => {
      console.error('Failed to load the backend log:', e);
      loaded = true;
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [entries]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  }, []);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(toText(entries));
      toast.success('Copied the console log');
    } catch {
      toast.error('Copy failed');
    }
  };

  const handleSave = async () => {
    try {
      const result = await window.electronAPI!.saveBackendLog();
      if (!result.canceled && result.filePath) toast.success('Saved the console log');
    } catch (e) {
      console.error('Failed to save the backend log:', e);
      toast.error('Could not save the console log');
    }
  };

  const handleClear = async () => {
    try {
      await window.electronAPI!.clearBackendLog();
      setEntries([]);
    } catch (e) {
      console.error('Failed to clear the backend log:', e);
    }
  };

  const handleOpenFolder = async () => {
    const error = await window.electronAPI!.openBackendLogFolder().catch((e) => String(e));
    if (error) toast.error(`Could not open the log folder: ${error}`);
  };

  if (!isElectron()) {
    return null;
  }

  return (
    <div className="space-y-4 h-full flex flex-col min-h-0">
      <div>
        <h2 className="text-lg font-semibold text-foreground">Console Log</h2>
        <p className="text-sm text-muted-foreground mt-1">
          Messages from Verbweaver's background service. If something goes wrong, save this log and attach it to your bug report.
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={handleCopy} disabled={!entries.length}>
          <Copy className="h-4 w-4 mr-2" /> Copy
        </Button>
        <Button variant="outline" size="sm" onClick={handleSave} disabled={!entries.length}>
          <Download className="h-4 w-4 mr-2" /> Save to file…
        </Button>
        <Button variant="outline" size="sm" onClick={handleClear} disabled={!entries.length}>
          <Trash2 className="h-4 w-4 mr-2" /> Clear
        </Button>
        <Button variant="outline" size="sm" onClick={handleOpenFolder}>
          <FolderOpen className="h-4 w-4 mr-2" /> Open log folder
        </Button>
      </div>

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        data-testid="console-log"
        className="flex-1 min-h-[16rem] overflow-auto rounded-lg border border-border bg-muted/50 p-3 font-mono text-xs leading-5"
      >
        {entries.length === 0 ? (
          <p className="text-muted-foreground font-sans text-sm">No messages yet.</p>
        ) : (
          entries.map((entry, i) => (
            <div
              key={i}
              className={clsx(
                'whitespace-pre-wrap break-all',
                entry.stream === 'app' && 'text-muted-foreground italic',
                isErrorLine(entry) && 'text-red-600 dark:text-red-400'
              )}
            >
              <span className="text-muted-foreground select-none mr-2">{formatTime(entry.time)}</span>
              {entry.text}
            </div>
          ))
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        Shows the last {MAX_LINES.toLocaleString()} lines. Clear only empties this view; the log file keeps its history.
      </p>
    </div>
  );
}
