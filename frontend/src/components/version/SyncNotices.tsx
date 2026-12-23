import { AlertTriangle, Download, X } from 'lucide-react'
import type { GitConflict, GitFailure, GitSyncStatus } from '@verbweaver/shared'

export interface SyncFailure extends GitFailure {
  title: string
}

const button = 'px-3 py-1 rounded-md border text-sm hover:bg-accent disabled:opacity-50'

/** Why the last pull, push or merge step failed. */
export function SyncFailureNotice({ failure, onDismiss }: { failure: SyncFailure; onDismiss: () => void }) {
  return (
    <div role="alert" className="m-4 mb-0 rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm flex gap-3">
      <div className="flex-1 min-w-0">
        <p className="font-medium flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 text-red-500" />
          {failure.title}
        </p>
        <p className="mt-1 whitespace-pre-wrap break-words">{failure.message}</p>
        {failure.details && (
          <details className="mt-2">
            <summary className="cursor-pointer text-muted-foreground">Message from Git</summary>
            <pre className="mt-1 whitespace-pre-wrap break-words font-mono text-xs">{failure.details}</pre>
          </details>
        )}
      </div>
      <button onClick={onDismiss} className="self-start p-1 rounded hover:bg-accent" aria-label="Dismiss">
        <X className="h-4 w-4" />
      </button>
    </div>
  )
}

interface MergeNoticeProps {
  conflicts: GitConflict[]
  busy: boolean
  onOpen: (projectPath: string) => void
  onFinish: () => void
  onCancel: () => void
}

/** Shown while a merge is open, including after a restart. */
export function MergeNotice({ conflicts, busy, onOpen, onFinish, onCancel }: MergeNoticeProps) {
  return (
    <section aria-label="Merge in progress" className="m-4 mb-0 rounded-md border border-amber-500/60 bg-amber-500/10 p-3 text-sm">
      <p className="font-medium flex items-center gap-2">
        <AlertTriangle className="h-4 w-4 text-amber-600" />
        Merge in progress
      </p>
      <p className="mt-1">
        {conflicts.length > 0
          ? 'These files contain both versions. Edit each one to the text you want and save it, then finish the merge.'
          : 'There is nothing left to resolve. Finish the merge to save the result.'}
      </p>
      <ul className="mt-2 space-y-1">
        {conflicts.map((c) => (
          <li key={c.repoPath} className="flex items-center gap-2">
            <span className="break-words min-w-0">{c.projectPath ?? c.repoPath}</span>
            {c.projectPath !== null && c.canEdit && (
              <button onClick={() => onOpen(c.projectPath as string)} className="text-xs px-2 py-1 border rounded hover:bg-accent shrink-0">
                Open in Editor
              </button>
            )}
          </li>
        ))}
      </ul>
      <div className="mt-3 flex gap-2">
        <button
          onClick={onFinish}
          disabled={busy}
          className="px-3 py-1 rounded-md text-sm bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
        >
          Finish Merge
        </button>
        <button onClick={onCancel} disabled={busy} className={button}>Cancel Merge</button>
      </div>
    </section>
  )
}

interface RemoteNoticeProps {
  sync: GitSyncStatus
  checking: boolean
  lastChecked: Date | null
  busy: boolean
  onPull: () => void
}

/** Whether the online copy has changes to pull, and when that was last checked. */
export function RemoteNotice({ sync, checking, lastChecked, busy, onPull }: RemoteNoticeProps) {
  if (!sync.upstream && !sync.fetchError) return null
  const count = sync.behind
  return (
    <div className="mb-6" data-testid="remote-status">
      {count > 0 && !sync.merge && (
        <div role="status" className="mb-2 flex items-center gap-3 rounded-md border border-primary/50 bg-primary/10 p-3 text-sm">
          <Download className="h-4 w-4 shrink-0" />
          <span className="flex-1">
            <span className="font-medium">{count === 1 ? '1 new version' : `${count} new versions`} to pull</span>
            {sync.ahead > 0 && ` (you also have ${sync.ahead} not pushed yet)`}
          </span>
          <button onClick={onPull} disabled={busy} className={button}>Pull</button>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        {checking
          ? 'Checking for new versions…'
          : sync.fetchError
            ? `Couldn't check for new versions. ${sync.fetchError}`
            : lastChecked
              ? `${count === 0 ? 'No new versions to pull. ' : ''}Last checked at ${lastChecked.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`
              : ''}
      </p>
    </div>
  )
}
