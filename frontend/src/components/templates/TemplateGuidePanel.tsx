// Beside a Compiler template in the Editor (#237): mistakes found in it, and how to write one.
import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, X } from 'lucide-react'
import { HELP_DOCS, HELP_TEMPLATES_SECTIONS } from '@verbweaver/shared'
import type { HelpDoc } from '@verbweaver/shared'
import { compilerApi } from '../../api/compilerApi'
import { useOpenHelp } from '../../hooks/useOpenHelp'
import { COMPILER_TEMPLATES_DIR } from '../../utils/createTemplate'
import { resolveRelativePath } from '../../utils/relativeLinks'
import HelpDocument, { DocFile, listHelpDocs, readHelpDoc } from '../help/HelpDocument'

interface Props {
  projectId: string
  /** Project-relative path of the open template */
  path: string
  /** The template's saved text, or null while it has unsaved changes */
  savedText: string | null
  onOpenFile: (path: string) => void
  onClose: () => void
}

type Check = { state: 'checking' | 'ok' | 'failed' } | { state: 'problems'; messages: string[] }

/** A template that only points at another one, like most of Verbweaver's own: that file is the one to edit. */
const ONLY_INCLUDE_RE = /^\s*{%\s*include_relative\s+([^}]+?)\s*%}\s*$/

export default function TemplateGuidePanel({ projectId, path, savedText, onOpenFile, onClose }: Props) {
  const openHelp = useOpenHelp()
  const [guide, setGuide] = useState<{ text: string; files: DocFile[] } | null>(null)
  const [guideFailed, setGuideFailed] = useState(false)
  const [check, setCheck] = useState<Check>({ state: 'checking' })
  const scrollRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    let cancelled = false
    // Without the list of guides, the guide still shows; its links to other guides become plain text
    Promise.all([readHelpDoc(HELP_DOCS.TEMPLATES), listHelpDocs().catch((): DocFile[] => [])])
      .then(([text, files]) => { if (!cancelled) setGuide({ text, files }) })
      .catch(e => { console.error('Could not load the template guide:', e); if (!cancelled) setGuideFailed(true) })
    return () => { cancelled = true }
  }, [])

  const showSection = useCallback((id: string) => {
    const box = scrollRef.current
    const heading = box?.querySelector(`[id="${CSS.escape(id)}"]`)
    if (box && heading) box.scrollTop += heading.getBoundingClientRect().top - box.getBoundingClientRect().top - 8
  }, [])
  useEffect(() => { if (guide) showSection(HELP_TEMPLATES_SECTIONS.WRITING) }, [guide, showSection])

  // Check the file as saved: when it opens, and again after every save
  useEffect(() => {
    if (savedText === null) return
    if (!savedText.trim()) { setCheck({ state: 'problems', messages: ['This template is empty.'] }); return }
    let cancelled = false
    setCheck({ state: 'checking' })
    compilerApi.getTemplateContent(projectId, path.slice(COMPILER_TEMPLATES_DIR.length + 1))
      .then(({ messages }) => {
        if (!cancelled) setCheck(messages?.length ? { state: 'problems', messages } : { state: 'ok' })
      })
      .catch(e => { console.error('Could not check the template:', e); if (!cancelled) setCheck({ state: 'failed' }) })
    return () => { cancelled = true }
  }, [projectId, path, savedText])

  const included = savedText?.match(ONLY_INCLUDE_RE)?.[1]
  const includedPath = included ? resolveRelativePath(path, included).path : null

  const openDoc = useCallback((doc: string, section?: string) => openHelp(doc as HelpDoc, section), [openHelp])

  return (
    <div className="h-full flex flex-col bg-background" data-testid="template-guide">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-border bg-muted/30">
        <h3 className="text-sm font-semibold flex-1 truncate">Template Guide</h3>
        <button className="text-xs text-primary underline underline-offset-2" onClick={() => openHelp(HELP_DOCS.TEMPLATES, HELP_TEMPLATES_SECTIONS.WRITING)}>Open in Help</button>
        <button className="p-1 rounded hover:bg-accent" title="Close the template guide" onClick={onClose}><X className="w-4 h-4" /></button>
      </div>

      <div className="px-3 py-2 border-b border-border text-xs" data-testid="template-check" aria-live="polite">
        {savedText === null ? (
          <p className="text-muted-foreground">Save to check the template for mistakes.</p>
        ) : check.state === 'problems' ? (
          <div className="flex gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-amber-600" />
            <div className="min-w-0">
              <p className="font-medium">Fix this before you export with the template:</p>
              <ul className="list-disc ml-4 break-words">{check.messages.map((m, i) => <li key={i}>{m}</li>)}</ul>
            </div>
          </div>
        ) : check.state === 'ok' ? (
          <p className="flex gap-1.5"><CheckCircle2 className="w-3.5 h-3.5 mt-0.5 shrink-0 text-green-600" />No mistakes found.</p>
        ) : (
          <p className="text-muted-foreground">{check.state === 'checking' ? 'Checking the template...' : 'The template couldn\'t be checked right now.'}</p>
        )}
        {includedPath && (
          <p className="mt-1.5 break-words">
            This template uses the text of another one. To change it, edit{' '}
            <button className="text-primary underline underline-offset-2 text-left break-all" onClick={() => onOpenFile(includedPath)}>{includedPath}</button>.
          </p>
        )}
      </div>

      <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto px-3 py-2">
        {guide ? (
          <div className="prose prose-sm prose-slate dark:prose-invert max-w-none">
            <HelpDocument content={guide.text} docFiles={guide.files} onOpenDoc={openDoc} onOpenSection={showSection} />
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{guideFailed ? 'The guide couldn\'t be loaded.' : 'Loading the guide...'}</p>
        )}
      </div>
    </div>
  )
}
