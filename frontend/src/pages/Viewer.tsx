// Viewer (#189): read through a project without the editor. Pages show as their preview, uploads
// show inline where possible, and the Details, Links and Attachments panes are view-only. Nothing
// here changes a file; "Open in Editor" and "Open in Tasks" hand over to those views.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { BookOpen, FileText, HelpCircle, ListTodo, Pencil } from 'lucide-react'
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels'
import { HELP_DOCS, STORAGE_KEYS, isElectron } from '@verbweaver/shared'
import { editorApi } from '../api/editorApi'
import { useProjectStore } from '../store/projectStore'
import { useNodeStore } from '../store/nodeStore'
import { useTabStore } from '../store/tabStore'
import { useOpenHelp } from '../hooks/useOpenHelp'
import { usePersistedExpanded } from '../hooks/usePersistedExpanded'
import { getLinkedNodes } from '../utils/nodeLinks'
import { getNodeFiles } from '../utils/nodeAttachments'
import EditorSidebar from '../components/editor/EditorSidebar'
import MarkdownPreview from '../components/editor/MarkdownPreview'
import PageDetailsPanel from '../components/editor/PageDetailsPanel'
import LinksPane from '../components/editor/LinksPane'
import AttachmentsPane from '../components/editor/AttachmentsPane'
import FilePreview from '../components/viewer/FilePreview'
import { isEditableText } from '../utils/fileKind'

/** Read a project file's text (project-relative path) */
async function readText(projectId: string | undefined, path: string): Promise<string> {
  if (isElectron() && window.electronAPI) return window.electronAPI.readFile(path)
  if (!projectId) throw new Error('No project')
  const file = await editorApi.getFile(projectId, path, { raw: true })
  return file?.content ?? ''
}

export default function Viewer() {
  const navigate = useNavigate()
  const openHelp = useOpenHelp()
  const [params, setParams] = useSearchParams()
  const { currentProject, currentProjectPath } = useProjectStore()
  const projectId = currentProject?.id
  // Project-relative path of the file on show
  const filePath = params.get('file')
  const isMarkdown = !!filePath && filePath.toLowerCase().endsWith('.md')

  // The page's text (Markdown), or the upload's details file (other files)
  const [text, setText] = useState('')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [anchor, setAnchor] = useState<string | null>(null)

  const { nodes, loadNodes } = useNodeStore()
  useEffect(() => {
    if ((nodes?.size || 0) === 0) loadNodes().catch(() => { /* shown as no links */ })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadNodes])
  const currentNode = useNodeStore(s => (filePath ? s.nodes.get(filePath) : undefined))
  const isNode = !!currentNode && !currentNode.isDirectory
  const linkedNodes = useMemo(() => getLinkedNodes(currentNode, nodes)
    .map(other => ({ path: other.path, name: other.name, title: other.metadata?.title || other.name, id: other.metadata?.id })),
  [currentNode, nodes])
  const attachedFiles = useMemo(() => getNodeFiles(currentNode), [currentNode])
  const [linksExpanded, setLinksExpanded] = usePersistedExpanded(STORAGE_KEYS.VIEWER_LINKS_EXPANDED, linkedNodes.length)
  const [attachmentsExpanded, setAttachmentsExpanded] = usePersistedExpanded(STORAGE_KEYS.VIEWER_ATTACHMENTS_EXPANDED, attachedFiles.length)

  const openInViewer = useCallback((path: string, at: string | null = null) => {
    setAnchor(at)
    setParams({ file: path })
  }, [setParams])

  // Load the text whenever the file changes, or changes on disk (live refresh, #172)
  const lastExternalChange = useNodeStore(s => s.lastExternalChange)
  useEffect(() => {
    let cancelled = false
    setLoadError(null)
    if (!filePath || !currentProject) { setText(''); return }
    const source = isMarkdown ? filePath : `${filePath}.metadata.md`
    readText(projectId, source)
      .then(t => { if (!cancelled) setText(t) })
      .catch(() => {
        if (cancelled) return
        setText('')
        // An upload without a details file is fine; a page that can't be read is not
        if (isMarkdown) setLoadError("This page couldn't be opened.")
      })
    return () => { cancelled = true }
  }, [filePath, isMarkdown, currentProject, projectId, lastExternalChange])

  // With no file chosen, show the project's README, like the Editor does
  useEffect(() => {
    if (filePath || !currentProject) return
    let cancelled = false
    const findReadme = async () => {
      try {
        if (isElectron() && window.electronAPI && currentProjectPath) {
          const items = await window.electronAPI.readDirectory(currentProjectPath)
          return (items || []).find((it: { type: string; name?: string }) => it.type === 'file' && it.name?.toLowerCase() === 'readme.md')?.name
        }
        if (projectId) {
          const tree = await editorApi.getFileTree(projectId)
          return (Array.isArray(tree) ? tree : []).find(n => n?.name?.toLowerCase?.() === 'readme.md')?.path
        }
      } catch { /* no README: show the empty state */ }
      return undefined
    }
    findReadme().then(name => { if (name && !cancelled) setParams({ file: name }, { replace: true }) })
    return () => { cancelled = true }
  }, [filePath, currentProject, currentProjectPath, projectId, setParams])

  // Name the Viewer tab after the open file, as Editor tabs are, e.g. "Viewer - alpha.md"
  const fileName = filePath ? filePath.split('/').pop() || filePath : null
  useEffect(() => {
    const { tabs, activeTabId, updateTab } = useTabStore.getState()
    const tab = tabs.find(t => t.id === activeTabId && t.type === 'viewer')
    const title = fileName ? `Viewer - ${fileName}` : 'Viewer'
    if (tab && tab.title !== title) updateTab(tab.id, { title })
  }, [fileName])

  const openInEditor = () => {
    if (!filePath) return
    const target = isElectron() && currentProjectPath
      ? `${currentProjectPath.replace(/\\/g, '/')}/${filePath}`
      : filePath
    navigate(useTabStore.getState().openFileInTab(target, filePath.split('/').pop()))
  }
  // Tasks lists tracked pages only, not uploads' details (TasksView skips uploads/nodes/)
  const isTask = !!currentNode?.hasTask && currentNode.isMarkdown && !filePath?.startsWith('uploads/nodes/')
  const openInTasks = () => { if (filePath) navigate(`/tasks/${encodeURIComponent(filePath)}`) }

  if (!currentProject) {
    return (
      <div className="h-full flex items-center justify-center">
        <div className="text-center">
          <h2 className="text-2xl font-bold mb-4">No Project Selected</h2>
          <p className="text-muted-foreground">Please select or create a project to start reading</p>
        </div>
      </div>
    )
  }

  const title = (currentNode?.metadata?.title as string | undefined) || filePath?.split('/').pop() || ''
  const btn = 'text-xs px-2 py-1 rounded border border-border hover:bg-accent inline-flex items-center gap-1'

  return (
    <div className="h-full flex flex-col" data-testid="viewer">
      <PanelGroup direction="horizontal" className="flex-1 min-h-0">
        <Panel defaultSize={20} minSize={15} maxSize={30}>
          <EditorSidebar readOnly onOpenFile={(path) => openInViewer(path)} activePath={filePath} />
        </Panel>
        <PanelResizeHandle className="w-1 bg-border hover:bg-primary/20 transition-colors" />
        <Panel defaultSize={80}>
          {!filePath ? (
            <div className="h-full flex items-center justify-center bg-background">
              <div className="text-center">
                <BookOpen className="w-16 h-16 text-muted-foreground mx-auto mb-4" />
                <h2 className="text-xl font-semibold mb-2">Nothing Open</h2>
                <p className="text-muted-foreground">Choose a file on the left to read it</p>
              </div>
            </div>
          ) : (
            <div className="h-full flex flex-col">
              <div className="flex items-center gap-2 px-4 py-2 border-b border-border">
                <FileText className="w-4 h-4 shrink-0 text-muted-foreground" />
                <h2 className="text-sm font-semibold truncate flex-1" title={filePath} data-testid="viewer-title">{title}</h2>
                {isEditableText(filePath) && (
                  <button className={btn} onClick={openInEditor} data-testid="viewer-open-editor">
                    <Pencil className="w-3 h-3" /> Open in Editor
                  </button>
                )}
                {isTask && (
                  <button className={btn} onClick={openInTasks} data-testid="viewer-open-tasks">
                    <ListTodo className="w-3 h-3" /> Open in Tasks
                  </button>
                )}
                <button className="p-1.5 rounded hover:bg-accent" onClick={() => openHelp(HELP_DOCS.VIEWER)} title="Help">
                  <HelpCircle className="w-4 h-4" />
                </button>
              </div>
              {(isMarkdown || isNode) && (
                <PageDetailsPanel content={text} readOnly storageKey={STORAGE_KEYS.VIEWER_DETAILS_EXPANDED} />
              )}
              <div className="flex-1 min-h-0">
                {loadError ? (
                  <div className="h-full flex items-center justify-center text-sm text-muted-foreground">{loadError}</div>
                ) : isMarkdown ? (
                  <MarkdownPreview
                    source={text}
                    projectRel={filePath}
                    basePath={filePath}
                    pageKey={`${projectId || currentProjectPath || ''}::${filePath}`}
                    projectPath={currentProjectPath || undefined}
                    projectId={projectId}
                    onNavigate={openInViewer}
                    scrollToAnchor={anchor}
                  />
                ) : (
                  <FilePreview path={filePath} />
                )}
              </div>
            </div>
          )}
        </Panel>
      </PanelGroup>
      {filePath && <>
        <LinksPane
          links={linkedNodes}
          isNode={isNode}
          expanded={linksExpanded}
          onToggle={() => setLinksExpanded(v => !v)}
          onOpenNode={(path) => openInViewer(path)}
        />
        <AttachmentsPane
          files={attachedFiles}
          isNode={isNode}
          expanded={attachmentsExpanded}
          onToggle={() => setAttachmentsExpanded(v => !v)}
        />
      </>}
    </div>
  )
}
