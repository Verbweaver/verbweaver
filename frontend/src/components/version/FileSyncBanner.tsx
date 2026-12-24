import { useState } from 'react'
import { AlertTriangle, Download, X } from 'lucide-react'
import { useOpenVersionControl } from '../../hooks/useOpenVersionControl'
import { useSyncStore } from '../../store/syncStore'

interface FileSyncBannerProps {
  /** Project-relative path of the open file */
  path: string
  /** Given in the Viewer, where a file being combined can't be edited */
  onOpenInEditor?: () => void
}

/** Above an open file: someone else changed it, or it has two versions to combine. */
export default function FileSyncBanner({ path, onOpenInEditor }: FileSyncBannerProps) {
  const status = useSyncStore(s => s.status)
  const pullProblem = useSyncStore(s => s.problems.pull)
  const openVersionControl = useOpenVersionControl()
  const [closed, setClosed] = useState<string | null>(null)
  if (!status) return null

  const button = 'px-2 py-1 rounded border hover:bg-accent shrink-0'
  const combining = status.merge?.conflicts.find(c => c.projectPath === path)
  if (combining) {
    // The Editor shows its own panel for choosing between the versions
    if (!onOpenInEditor || !combining.unsettled) return null
    return (
      <div role="status" data-testid="file-sync-banner" className="flex items-center gap-3 px-4 py-2 text-sm border-b bg-amber-500/10">
        <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
        <span className="flex-1">This file has two versions to combine, so it shows both for now.</span>
        <button className={button} onClick={onOpenInEditor}>Open in Editor</button>
      </div>
    )
  }
  if (status.merge) return null // nothing else can be pulled until that is finished

  const conflict = status.willConflict.includes(path) || (pullProblem?.kind === 'conflict' && pullProblem.files.includes(path))
  if (!conflict && !status.incoming.includes(path)) return null
  const key = `${path}:${conflict}:${status.behind}`
  if (closed === key) return null
  return (
    <div
      role="status"
      data-testid="file-sync-banner"
      className={`flex items-center gap-3 px-4 py-2 text-sm border-b ${conflict ? 'bg-amber-500/10' : 'bg-blue-500/10'}`}
    >
      {conflict ? <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" /> : <Download className="w-4 h-4 shrink-0 text-blue-500" />}
      <span className="flex-1">
        {conflict
          ? 'You and someone else changed the same parts of this file. Choose which changes to keep.'
          : 'Someone else changed this file. Pull in Version Control to get the newer version.'}
      </span>
      <button className={button} onClick={() => openVersionControl({ resolve: conflict })}>
        {conflict ? 'Resolve Now' : 'Open Version Control'}
      </button>
      <button className="p-1 rounded hover:bg-accent shrink-0" aria-label="Close" onClick={() => setClosed(key)}>
        <X className="w-4 h-4" />
      </button>
    </div>
  )
}
