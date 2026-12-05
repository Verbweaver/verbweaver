// "Attachments" pane under a page: files attached to the node (#87). Shared by the Editor and the
// Viewer (#189); without `onUnattach`/`onDelete` it has no way to change anything.
import { useCallback } from 'react'
import { ChevronDown, ChevronRight, Paperclip } from 'lucide-react'
import toast from 'react-hot-toast'
import { isElectron } from '@verbweaver/shared'
import { FileStorage, StoredFile } from '../../utils/fileStorage'
import { NOT_A_NODE_TITLE } from './LinksPane'

interface Props {
  files: StoredFile[]
  isNode: boolean
  expanded: boolean
  onToggle: () => void
  /** Ask to unattach a file. Leave out for a read-only pane. */
  onUnattach?: (file: StoredFile) => void
  /** Ask to delete a file from disk (desktop). Leave out for a read-only pane. */
  onDelete?: (file: StoredFile) => void
  actionDisabled?: boolean
  /** Tooltip for unattach/delete, given the action's own title */
  actionTitle?: (title: string) => string
}

const smallBtn = 'text-[10px] px-1.5 py-0.5 rounded border border-border hover:bg-accent disabled:opacity-50 disabled:cursor-not-allowed'

export default function AttachmentsPane({ files, isNode, expanded, onToggle, onUnattach, onDelete, actionDisabled, actionTitle = (t) => t }: Props) {
  const openFile = useCallback(async (file: StoredFile) => {
    const api = window.electronAPI
    if (!api?.openPath || !file.path) return
    const error = await api.openPath(file.path)
    if (error) toast.error(`Couldn't open ${file.originalName || file.name}: ${error}`)
  }, [])

  const showInFolder = useCallback(async (file: StoredFile) => {
    const api = window.electronAPI
    if (!api?.showItemInFolder || !file.path) return
    await api.showItemInFolder(file.path)
  }, [])

  return (
    <div className="border-t border-border px-4 py-2 bg-muted/40" data-testid="attachments-pane">
      <button className="flex items-center gap-1 text-xs hover:underline" onClick={onToggle}>
        {expanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
        Attachments ({files.length})
      </button>
      {expanded && files.length > 0 && (
        <ul className="mt-2 space-y-2">
          {files.map((file) => {
            const label = file.originalName || file.name
            const details = [FileStorage.formatFileSize(file.size), FileStorage.formatUploadDate(file.uploadedAt)].filter(Boolean).join(' • ')
            // Disk actions exist only in the desktop app, so the web version doesn't show them (#137)
            const onDisk = isElectron()
            const diskTitle = (title: string) => (!file.path ? 'File cannot be found (old format)' : title)
            const diskDisabled = !file.path
            return (
              <li key={file.id || file.path} className="flex items-center justify-between border border-border rounded px-2 py-1 bg-background">
                <div className="flex-1 flex items-center gap-2 min-w-0" title={file.path || undefined}>
                  <Paperclip className="w-3 h-3 shrink-0 text-muted-foreground" />
                  <span className="text-xs truncate">{label}</span>
                  {details && <span className="text-[10px] text-muted-foreground whitespace-nowrap">{details}</span>}
                </div>
                <div className="ml-2 flex items-center gap-1">
                  {onDisk && <>
                    <button className={smallBtn} onClick={() => openFile(file)} title={diskTitle('Open File')} disabled={diskDisabled}>Open File</button>
                    <button className={smallBtn} onClick={() => showInFolder(file)} title={diskTitle('Show in Folder')} disabled={diskDisabled}>Show in Folder</button>
                  </>}
                  {onUnattach && (
                    <button
                      className={smallBtn}
                      onClick={() => onUnattach(file)}
                      title={actionTitle('Unattach (keeps the file)')}
                      disabled={actionDisabled}
                    >Unattach</button>
                  )}
                  {onDisk && onDelete && (
                    <button
                      className={`${smallBtn} text-destructive`}
                      onClick={() => onDelete(file)}
                      title={actionDisabled ? actionTitle('') : diskTitle('Delete File from disk')}
                      disabled={actionDisabled || diskDisabled}
                    >Delete File</button>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {expanded && files.length === 0 && (
        <div className="text-xs text-muted-foreground mt-2">{isNode ? 'No attached files' : NOT_A_NODE_TITLE}</div>
      )}
    </div>
  )
}
