import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { cleanFileName, fileNameProblem } from '../../utils/createTemplate'

interface FileCreateDialogProps {
  isOpen: boolean
  /** Project-relative folder the file goes in */
  folder: string
  onClose: () => void
  /** Create the file (its name ends in .md). Throw to keep the window open and show why it failed. */
  onCreate: (fileName: string) => Promise<void>
}

/** Asks for the name of a new blank file (#236). */
export default function FileCreateDialog({ isOpen, folder, onClose, onCreate }: FileCreateDialogProps) {
  const [fileName, setFileName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [isBusy, setIsBusy] = useState(false)

  useEffect(() => {
    if (isOpen) { setFileName(''); setError(null) }
  }, [isOpen])

  if (!isOpen) return null

  const handleCreate = async () => {
    const problem = fileNameProblem(fileName)
    setError(problem)
    if (problem || isBusy) return
    setIsBusy(true)
    try {
      await onCreate(`${cleanFileName(fileName)}.md`)
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setIsBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div
        role="dialog"
        aria-label="New blank file"
        className="bg-background border border-border rounded-lg p-6 w-[400px] max-w-[90vw]"
        onKeyDown={(e) => { if (e.key === 'Escape') onClose() }}
      >
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold">New Blank File</h2>
          <button onClick={onClose} className="p-1 hover:bg-muted rounded" title="Close">
            <X className="w-4 h-4" />
          </button>
        </div>

        <label htmlFor="blank-file-name" className="block text-sm font-medium mb-1">File name</label>
        <input
          id="blank-file-name"
          type="text"
          value={fileName}
          autoFocus
          onChange={(e) => { setFileName(e.target.value); setError(null) }}
          onKeyDown={(e) => { if (e.key === 'Enter') void handleCreate() }}
          placeholder="my-notes"
          className="w-full px-3 py-2 border border-input rounded-md bg-background"
        />
        {error && <p className="text-xs text-destructive mt-1" role="alert">{error}</p>}
        <p className="text-xs text-muted-foreground mt-1 break-words">
          Saved in <code>{folder}</code>. The <code>.md</code> ending is added for you.
        </p>

        <div className="flex justify-end gap-2 mt-6">
          <button onClick={onClose} className="px-4 py-2 text-sm border border-border rounded-md hover:bg-muted">Cancel</button>
          <button
            onClick={() => void handleCreate()}
            disabled={isBusy}
            className="px-4 py-2 text-sm bg-primary text-primary-foreground rounded-md hover:bg-primary/90 disabled:opacity-50"
          >
            Create File
          </button>
        </div>
      </div>
    </div>
  )
}
