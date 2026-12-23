// Shows a non-Markdown project file in the Viewer (#189): images and PDFs inline, text files as
// text, anything else as a card with ways to open it. Reads only; never changes the file.
import { useCallback, useEffect, useState } from 'react'
import { Download, ExternalLink, File as FileIcon, FolderOpen } from 'lucide-react'
import toast from 'react-hot-toast'
import { isElectron } from '@verbweaver/shared'
import { editorApi } from '../../api/editorApi'
import { useProjectStore } from '../../store/projectStore'
import { mimeForPath } from '../../utils/imageThumbnails'
import { fileKind } from '../../utils/fileKind'
import { FileStorage } from '../../utils/fileStorage'
import { selectionWithin, writeClipboard } from '../../utils/copySelection'
import CopyMenu, { type CopyMenuItem } from '../common/CopyMenu'

// Don't read huge text files into the page
const MAX_TEXT_BYTES = 2 * 1024 * 1024

/** A project file's bytes, from disk (desktop) or the server (web) */
async function readBlob(projectId: string | undefined, path: string): Promise<Blob> {
  const type = fileKind(path) === 'pdf' ? 'application/pdf' : mimeForPath(path)
  if (isElectron() && window.electronAPI?.readFileBinary) {
    const bytes = await window.electronAPI.readFileBinary(path)
    return new Blob([bytes as BlobPart], { type })
  }
  if (!projectId) throw new Error('No project')
  const blob = await editorApi.getRawFile(projectId, path)
  return blob.type === type ? blob : new Blob([blob], { type })
}

interface Props {
  /** Project-relative path */
  path: string
}

export default function FilePreview({ path }: Props) {
  const { currentProject, currentProjectPath } = useProjectStore()
  const projectId = currentProject?.id
  const kind = fileKind(path)
  const name = path.split('/').pop() || path
  const [url, setUrl] = useState<string | null>(null)
  const [text, setText] = useState<string | null>(null)
  const [size, setSize] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Right-clicking selected text in a text file offers to copy it (#233)
  const [copyMenu, setCopyMenu] = useState<{ x: number; y: number; items: CopyMenuItem[] } | null>(null)
  const closeCopyMenu = useCallback(() => setCopyMenu(null), [])
  const openCopyMenu = (e: React.MouseEvent<HTMLElement>) => {
    const range = selectionWithin(e.currentTarget)
    if (!range) return
    e.preventDefault()
    const selected = range.toString()
    setCopyMenu({ x: e.clientX, y: e.clientY, items: [{ label: 'Copy', onSelect: () => writeClipboard({ text: selected }) }] })
  }

  useEffect(() => {
    let cancelled = false
    let made: string | null = null
    setUrl(null); setText(null); setSize(null); setError(null)
    const load = async () => {
      try {
        if (kind === 'other' || kind === 'markdown') {
          // Only the size, for the card; the file itself is read when asked for
          if (isElectron() && window.electronAPI?.statFiles) {
            const [stat] = await window.electronAPI.statFiles([path])
            if (!cancelled && stat) setSize(stat.size)
          }
          return
        }
        const blob = await readBlob(projectId, path)
        if (cancelled) return
        setSize(blob.size)
        if (kind === 'text') {
          setText(blob.size > MAX_TEXT_BYTES ? null : await blob.text())
          return
        }
        made = URL.createObjectURL(blob)
        setUrl(made)
      } catch (e) {
        console.error('[Viewer] could not read file', path, e)
        if (!cancelled) setError("This file couldn't be opened.")
      }
    }
    load()
    return () => { cancelled = true; if (made) URL.revokeObjectURL(made) }
  }, [path, projectId, kind])

  const absolutePath = currentProjectPath ? `${currentProjectPath.replace(/\\/g, '/')}/${path}` : path
  const openOnDisk = async () => {
    const err = await window.electronAPI?.openPath?.(absolutePath)
    if (err) toast.error(`Couldn't open ${name}: ${err}`)
  }
  const showInFolder = () => window.electronAPI?.showItemInFolder?.(absolutePath)
  const download = async () => {
    try {
      const blob = await readBlob(projectId, path)
      const href = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = href
      a.download = name
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(href), 1000)
    } catch {
      toast.error(`Couldn't download ${name}`)
    }
  }

  const fileActions = (
    <div className="flex items-center gap-2">
      {isElectron() ? <>
        <button className="text-xs px-2 py-1 rounded border border-border hover:bg-accent inline-flex items-center gap-1" onClick={openOnDisk}>
          <ExternalLink className="w-3 h-3" /> Open File
        </button>
        <button className="text-xs px-2 py-1 rounded border border-border hover:bg-accent inline-flex items-center gap-1" onClick={showInFolder}>
          <FolderOpen className="w-3 h-3" /> Show in Folder
        </button>
      </> : (
        <button className="text-xs px-2 py-1 rounded border border-border hover:bg-accent inline-flex items-center gap-1" onClick={download}>
          <Download className="w-3 h-3" /> Download
        </button>
      )}
    </div>
  )

  if (error) {
    return <div className="h-full flex flex-col items-center justify-center gap-3 text-sm text-muted-foreground">{error}{fileActions}</div>
  }

  if (kind === 'image') {
    return (
      <div className="h-full w-full overflow-auto bg-background p-4 flex items-start justify-center" data-testid="viewer-image">
        {url && <img src={url} alt={name} className="max-w-full h-auto" />}
      </div>
    )
  }

  if (kind === 'pdf') {
    return (
      <div className="h-full w-full bg-background" data-testid="viewer-pdf">
        {url && <iframe src={url} title={name} className="w-full h-full border-0" />}
      </div>
    )
  }

  if (kind === 'text') {
    return (
      <div className="h-full w-full overflow-auto bg-background p-4" data-testid="viewer-text">
        {text !== null
          ? <pre className="text-sm whitespace-pre-wrap break-words font-mono" onContextMenu={openCopyMenu}>{text}</pre>
          : size !== null && <div className="text-sm text-muted-foreground">This file is too large to show here.</div>}
        {copyMenu && <CopyMenu {...copyMenu} onClose={closeCopyMenu} />}
      </div>
    )
  }

  return (
    <div className="h-full flex items-center justify-center bg-background" data-testid="viewer-file-card">
      <div className="border border-border rounded-lg p-6 flex flex-col items-center gap-3 max-w-sm text-center">
        <FileIcon className="w-12 h-12 text-muted-foreground" />
        <div className="text-sm font-medium break-all">{name}</div>
        {size !== null && <div className="text-xs text-muted-foreground">{FileStorage.formatFileSize(size)}</div>}
        <div className="text-xs text-muted-foreground">This kind of file can't be shown here.</div>
        {fileActions}
      </div>
    </div>
  )
}
