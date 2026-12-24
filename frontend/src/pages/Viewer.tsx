// Viewer (#189): read through a project without the editor. Pages show as their preview, uploads
// show inline where possible, and the Details, Links and Attachments panes are view-only. Nothing
// here changes a file; "Open in Editor" and "Open in Tasks" hand over to those views.
import FileSyncBanner from '../components/version/FileSyncBanner'
import { useRemoteCheck } from '../hooks/useRemoteCheck'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { BookOpen, FileText, HelpCircle, ListTodo, PanelLeftClose, PanelLeftOpen, Pencil } from 'lucide-react'
import clsx from 'clsx'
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
import PageContents from '../components/viewer/PageContents'
import { isEditableText } from '../utils/fileKind'

/** Read a project file's text (project-relative path) */
/** Where the Viewer tab was in its file, kept in the tab so it survives switching tabs and restarts */
type ViewerScroll = { file: string; top: number }

/** How the Viewer tab is laid out, kept in the tab like its place in the page */
type ViewerLayout = {
  /** The side pane shows the file list or the open page's headings */
  pane?: 'files' | 'contents'
  /** The side pane is hidden */
  collapsed?: boolean
  /** Open folders in the file list */
  folders?: string[]
  /** Headings opened in Contents, for the file they belong to */
  headings?: { file: string; open: number[] }
}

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
  useRemoteCheck()
  const currentNode = useNodeStore(s => (filePath ? s.nodes.get(filePath) : undefined))
  const isNode = !!currentNode && !currentNode.isDirectory
  const linkedNodes = useMemo(() => getLinkedNodes(currentNode, nodes)
    .map(other => ({ path: other.path, name: other.name, title: other.metadata?.title || other.name, id: other.metadata?.id })),
  [currentNode, nodes])
  const attachedFiles = useMemo(() => getNodeFiles(currentNode), [currentNode])
  const [linksExpanded, setLinksExpanded] = usePersistedExpanded(STORAGE_KEYS.VIEWER_LINKS_EXPANDED, linkedNodes.length)
  const [attachmentsExpanded, setAttachmentsExpanded] = usePersistedExpanded(STORAGE_KEYS.VIEWER_ATTACHMENTS_EXPANDED, attachedFiles.length)

  // The tab this page belongs to. It may not be the active tab yet when the page first shows,
  // so also match it by its URL.
  const { pathname, search } = useLocation()
  const ownTab = useTabStore(s => s.tabs.find(t => t.id === s.activeTabId && t.type === 'viewer')
    ?? s.tabs.find(t => t.type === 'viewer' && t.path === pathname + search))
  const layout = (ownTab?.metadata?.viewerLayout ?? {}) as ViewerLayout
  const ownTabId = ownTab?.id
  const setLayout = useCallback((patch: Partial<ViewerLayout>) => {
    if (!ownTabId) return
    useTabStore.getState().updateTabMetadata(ownTabId, prev => ({
      ...prev,
      viewerLayout: { ...(prev?.viewerLayout as ViewerLayout | undefined), ...patch },
    }))
  }, [ownTabId])
  const leftPane = layout.pane ?? 'files'
  const paneCollapsed = !!layout.collapsed
  const openHeadings = useMemo(
    () => (filePath && layout.headings?.file === filePath ? layout.headings.open : []),
    [filePath, layout.headings])
  const saveFolders = useCallback((folders: string[]) => {
    const saved = (useTabStore.getState().tabs.find(t => t.id === ownTabId)?.metadata?.viewerLayout as ViewerLayout | undefined)?.folders ?? []
    if (saved.length !== folders.length || saved.some((f, i) => f !== folders[i])) setLayout({ folders })
  }, [ownTabId, setLayout])

  // The page preview on screen, for the Contents list; `version` counts its HTML updates
  const [rendered, setRendered] = useState<{ root: HTMLElement; version: number } | null>(null)
  const onRendered = useCallback((root: HTMLElement) => setRendered(prev => ({ root, version: (prev?.version ?? 0) + 1 })), [])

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

  // --- Keep the place in the page ---
  // The Viewer tab this page belongs to (the active tab can change before the page goes away)
  const tabIdRef = useRef<string | null>(null)
  const activeViewerTab = useTabStore(s => s.tabs.find(t => t.id === s.activeTabId && t.type === 'viewer')?.id ?? null)
  if (activeViewerTab) tabIdRef.current = activeViewerTab
  const contentRef = useRef<HTMLDivElement>(null)
  const scrollEl = () => contentRef.current?.querySelector<HTMLElement>('.overflow-auto') ?? null
  // The saved place still to be returned to; scrolling isn't saved until then
  const pendingRestore = useRef<ViewerScroll | null>(null)
  const saveTimer = useRef<number | undefined>(undefined)
  const shownFileRef = useRef<string | null>(null)
  useEffect(() => () => window.clearTimeout(saveTimer.current), [])

  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement
    if (!filePath || target !== scrollEl()) return
    const top = Math.round(target.scrollTop)
    const file = filePath
    window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => {
      const tabId = tabIdRef.current
      if (!tabId || pendingRestore.current?.file === file) return
      useTabStore.getState().updateTabMetadata(tabId, prev => ({ ...prev, viewerScroll: { file, top } }))
    }, 250)
  }

  // On opening the tab (or after a restart), go back to the saved place once the page is long
  // enough; a newly chosen file starts at the top. The page can show before its tab becomes the
  // active one, so wait for the tab. `settledRef` names the tab and file already dealt with.
  const settledRef = useRef<string | null>(null)
  useEffect(() => {
    if (!filePath || !activeViewerTab) return
    const key = `${activeViewerTab}::${filePath}`
    if (settledRef.current === key) return
    const isNewFile = shownFileRef.current !== null && shownFileRef.current !== filePath
    shownFileRef.current = filePath
    window.clearTimeout(saveTimer.current)
    const saved = useTabStore.getState().tabs.find(t => t.id === activeViewerTab)?.metadata?.viewerScroll as ViewerScroll | undefined
    if (anchor || !saved || saved.file !== filePath || saved.top <= 0) {
      settledRef.current = key
      pendingRestore.current = null
      if (isNewFile && !anchor) { const el = scrollEl(); if (el) el.scrollTop = 0 }
      return
    }
    pendingRestore.current = saved
    const root = contentRef.current
    let done = false
    // `settled`: the place was reached, or the reader moved on; otherwise the page went away first
    const stop = (settled: boolean) => {
      if (done) return
      done = true
      if (settled) settledRef.current = key
      pendingRestore.current = null
      window.clearInterval(timer)
      window.clearTimeout(giveUp)
      root?.removeEventListener('wheel', onReader)
      root?.removeEventListener('pointerdown', onReader)
      root?.removeEventListener('keydown', onReader)
    }
    const onReader = () => stop(true)
    // The page's text arrives after a moment
    const timer = window.setInterval(() => {
      const el = scrollEl()
      if (el && el.scrollHeight - el.clientHeight >= saved.top) { el.scrollTop = saved.top; stop(true) }
    }, 100)
    const giveUp = window.setTimeout(() => stop(true), 5000)
    // Scrolling or clicking first means the reader has moved on
    root?.addEventListener('wheel', onReader)
    root?.addEventListener('pointerdown', onReader)
    root?.addEventListener('keydown', onReader)
    return () => stop(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath, activeViewerTab])

  const openInEditor = () => {
    if (!filePath) return
    const target = isElectron() && currentProjectPath
      ? `${currentProjectPath.replace(/\\/g, '/')}/${filePath}`
      : filePath
    navigate(useTabStore.getState().openFileInTab(target, filePath.split('/').pop()))
  }
  // Tasks lists tracked pages only, not uploads' details (TasksView skips uploads/nodes/)
  const isTask = !!currentNode?.hasTask && currentNode.isMarkdown && !filePath?.startsWith('uploads/nodes/')
  // In the Tasks tab (opened if needed), so the Viewer tab keeps its page
  const openInTasks = () => {
    if (filePath) navigate(useTabStore.getState().openViewTab('tasks', `/tasks/${encodeURIComponent(filePath)}`, 'Tasks', { override: true }))
  }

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
      <div className="flex-1 min-h-0 flex">
      {paneCollapsed && (
        <div className="w-8 shrink-0 flex flex-col items-center py-1 bg-muted/30 border-r border-border">
          <button
            className="p-1 rounded hover:bg-accent text-muted-foreground hover:text-foreground"
            onClick={() => setLayout({ collapsed: false })}
            title="Show Files and Contents"
            aria-label="Show Files and Contents"
            data-testid="viewer-pane-show"
          >
            <PanelLeftOpen className="w-4 h-4" />
          </button>
        </div>
      )}
      <PanelGroup direction="horizontal" className="flex-1 min-h-0">
        {!paneCollapsed && <>
        <Panel id="viewer-side" order={1} defaultSize={20} minSize={15} maxSize={30}>
          <div className="h-full flex flex-col bg-muted/30 border-r border-border">
            <div className="flex items-stretch border-b border-border">
              <div role="tablist" aria-label="Side pane" className="flex flex-1 text-xs">
                {(['files', 'contents'] as const).map(pane => (
                  <button
                    key={pane}
                    role="tab"
                    aria-selected={leftPane === pane}
                    onClick={() => setLayout({ pane })}
                    className={clsx('flex-1 px-2 py-1.5 border-b-2', leftPane === pane
                      ? 'border-primary text-foreground font-medium'
                      : 'border-transparent text-muted-foreground hover:text-foreground hover:bg-accent')}
                    data-testid={`viewer-pane-${pane}`}
                  >
                    {pane === 'files' ? 'Files' : 'Contents'}
                  </button>
                ))}
              </div>
              <button
                className="px-1.5 text-muted-foreground hover:text-foreground hover:bg-accent"
                onClick={() => setLayout({ collapsed: true })}
                title="Hide Files and Contents"
                aria-label="Hide Files and Contents"
                data-testid="viewer-pane-hide"
              >
                <PanelLeftClose className="w-4 h-4" />
              </button>
            </div>
            {/* The file list stays mounted, so Find is kept while Contents shows. It waits for
                the tab, to start with the tab's open folders. */}
            <div className={clsx('flex-1 min-h-0', leftPane !== 'files' && 'hidden')}>
              {ownTabId && (
                <EditorSidebar
                  key={ownTabId}
                  readOnly
                  onOpenFile={(path) => openInViewer(path)}
                  activePath={filePath}
                  initialExpandedDirs={layout.folders}
                  onExpandedDirsChange={saveFolders}
                />
              )}
            </div>
            {leftPane === 'contents' && (
              <div className="flex-1 min-h-0 overflow-y-auto scrollbar-thin">
                <PageContents
                  root={isMarkdown && !loadError ? rendered?.root ?? null : null}
                  version={rendered?.version ?? 0}
                  isPage={isMarkdown && !loadError}
                  open={openHeadings}
                  onOpenChange={(open) => { if (filePath) setLayout({ headings: { file: filePath, open } }) }}
                />
              </div>
            )}
          </div>
        </Panel>
        <PanelResizeHandle className="w-1 bg-border hover:bg-primary/20 transition-colors" />
        </>}
        <Panel id="viewer-main" order={2} defaultSize={80}>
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
              <FileSyncBanner path={filePath} onOpenInEditor={isEditableText(filePath) ? openInEditor : undefined} />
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
              <div className="flex-1 min-h-0" ref={contentRef} onScrollCapture={handleScroll}>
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
                    onRendered={onRendered}
                  />
                ) : (
                  <FilePreview path={filePath} />
                )}
              </div>
            </div>
          )}
        </Panel>
      </PanelGroup>
      </div>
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
