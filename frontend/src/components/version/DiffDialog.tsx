import { useState } from 'react'
import Editor, { type OnMount } from '@monaco-editor/react'
import { BookOpen, X } from 'lucide-react'
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels'
import { STORAGE_KEYS } from '@verbweaver/shared'
import DiffGuidePanel from './DiffGuidePanel'
import { ADDED_LINE_CLASS, REMOVED_LINE_CLASS, changedLines } from './diffLines'

interface DiffDialogProps {
  title: string
  diff: string
  dark: boolean
  onClose: () => void
}

/** What changed in a file since the last commit, with a guide to reading it. */
export default function DiffDialog({ title, diff, dark, onClose }: DiffDialogProps) {
  const [guideOpen, setGuideOpenState] = useState<boolean>(() => {
    try { return localStorage.getItem(STORAGE_KEYS.DIFF_GUIDE_OPEN) !== 'false' } catch { return true }
  })
  const setGuideOpen = (open: boolean) => {
    setGuideOpenState(open)
    try { localStorage.setItem(STORAGE_KEYS.DIFF_GUIDE_OPEN, String(open)) } catch { /* localStorage unavailable */ }
  }

  const colourLines: OnMount = (editor, monaco) => {
    editor.createDecorationsCollection(changedLines(diff).map(({ line, kind }) => ({
      range: new monaco.Range(line, 1, line, 1),
      options: { isWholeLine: true, className: kind === 'added' ? ADDED_LINE_CLASS : REMOVED_LINE_CLASS },
    })))
  }

  return (
    <div
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-50"
      onKeyDown={(e) => { if (e.key === 'Escape') onClose() }}
    >
      <div role="dialog" aria-modal="true" aria-label={title} className="bg-background rounded-lg shadow-lg w-4/5 h-4/5 flex flex-col">
        <div className="flex items-center gap-2 p-4 border-b">
          <h3 className="text-lg font-semibold flex-1 truncate">{title}</h3>
          <button
            onClick={() => setGuideOpen(!guideOpen)}
            className={`p-1.5 rounded hover:bg-accent ${guideOpen ? 'bg-accent' : ''}`}
            title={guideOpen ? 'Hide the guide' : 'Show how to read this'}
            aria-pressed={guideOpen}
          >
            <BookOpen className="h-4 w-4" />
          </button>
          <button onClick={onClose} className="p-1 hover:bg-accent rounded" aria-label="Close">
            <X className="h-5 w-5" />
          </button>
        </div>
        <PanelGroup direction="horizontal" className="flex-1 min-h-0">
          <Panel id="diff-text" order={1} minSize={30}>
            <Editor
              value={diff}
              language="diff"
              theme={dark ? 'vs-dark' : 'light'}
              onMount={colourLines}
              options={{
                readOnly: true,
                wordWrap: 'on',
                minimap: { enabled: false },
                scrollBeyondLastLine: false,
                automaticLayout: true,
              }}
            />
          </Panel>
          {guideOpen && (
            <>
              <PanelResizeHandle className="w-1 bg-border hover:bg-primary/20 transition-colors" />
              <Panel id="diff-guide" order={2} defaultSize={30} minSize={20}>
                <DiffGuidePanel onClose={() => setGuideOpen(false)} />
              </Panel>
            </>
          )}
        </PanelGroup>
      </div>
    </div>
  )
}
