import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import Editor from '@monaco-editor/react'
import { Save, FileText, Plus, Minus, X, Eye, HelpCircle, Trash2, Paperclip, ImagePlus, ChevronDown, ChevronRight, Link as LinkIcon, Type, Copy, Unlink, ListTodo, AlertTriangle } from 'lucide-react'
import { editorApi } from '../api/editorApi'
import { useProjectStore } from '../store/projectStore'
import { useEditorStore } from '../store/editorStore'
import { useThemeStore } from '../store/themeStore'
import { useTabStore, isEmptyEditorTab, FOCUS_EDITOR_EVENT } from '../store/tabStore'
import EditorSidebar from '../components/editor/EditorSidebar'
import PageDetailsPanel from '../components/editor/PageDetailsPanel'
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels'
import toast from 'react-hot-toast'
import { EDITOR_DEFAULT_FONT_SIZE, HELP_DOCS, STORAGE_KEYS, isElectron } from '@verbweaver/shared'
import ConfirmDialog from '../components/ConfirmDialog'
import { useNodeStore } from '../store/nodeStore'
import { getLinkedNodes } from '../utils/nodeLinks'
import { attachFilesToNode, deleteAttachedFile, findNodesReferencingFile, getNodeFiles, unattachFileFromNode } from '../utils/nodeAttachments'
import { FileStorage, StoredFile } from '../utils/fileStorage'
import { useOpenHelp } from '../hooks/useOpenHelp'
import { imageMarkdown, isImageFile, renamePastedImage, saveUploads } from '../utils/imageUpload'
import { attachImageThumbnails, mimeForPath } from '../utils/imageThumbnails'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import SharedCreateLinkModal from '../components/common/CreateLinkModal'
import RemoveLinksModal from '../components/common/RemoveLinksModal'

// Check if we're in Electron
// Tooltip for node-only actions when the open file is not a node (#86)
// Which preview tables each page has folded away (#187): page key -> table positions.
interface CollapsedTablesState {
  collapsed: Record<string, number[]>
  setCollapsed: (pageKey: string, indexes: number[]) => void
}
const useCollapsedTables = create<CollapsedTablesState>()(
  persist(
    (set) => ({
      collapsed: {},
      setCollapsed: (pageKey, indexes) => set((s) => {
        const next = { ...s.collapsed }
        if (indexes.length) next[pageKey] = indexes
        else delete next[pageKey]
        return { collapsed: next }
      }),
    }),
    { name: STORAGE_KEYS.PREVIEW_COLLAPSED_TABLES }
  )
)

// Which tab each tab block on a page shows in the preview (#188): page key -> block position ->
// tab position. Only blocks showing a tab other than the first are kept.
interface SelectedTabsState {
  selected: Record<string, Record<string, number>>
  setSelected: (pageKey: string, block: number, tab: number) => void
}
const useSelectedTabs = create<SelectedTabsState>()(
  persist(
    (set) => ({
      selected: {},
      setSelected: (pageKey, block, tab) => set((s) => {
        const page = { ...(s.selected[pageKey] || {}) }
        if (tab > 0) page[block] = tab
        else delete page[block]
        const next = { ...s.selected }
        if (Object.keys(page).length) next[pageKey] = page
        else delete next[pageKey]
        return { selected: next }
      }),
    }),
    { name: STORAGE_KEYS.PREVIEW_SELECTED_TABS }
  )
)

const NOT_A_NODE_TITLE = 'This file is not a node.'
// Tooltip for actions that rewrite the node's front-matter while the editor has unsaved edits:
// they reload the file from disk, which would discard the edits (#87)
const SAVE_FIRST_TITLE = 'Save your changes first'

function EditorView() {
  const { filePath } = useParams()
  const navigate = useNavigate()
  const openHelp = useOpenHelp()
  const { currentProject, currentProjectPath } = useProjectStore()
  const { theme } = useThemeStore()
  const { deleteNode } = useNodeStore()
  const { 
    currentFile, 
    loadFile, 
    saveFile, 
    closeFile,
    updateFileContent 
  } = useEditorStore()
  const { updateTab, findEditorTab } = useTabStore.getState()
  
  const [content, setContent] = useState('')
  const [isModified, setIsModified] = useState(false)
  const [fontSize, setFontSize] = useState(EDITOR_DEFAULT_FONT_SIZE)
  const [isPreview, setIsPreview] = useState(false)
  const [previewHtml, setPreviewHtml] = useState<string>('')
  const [localFilePath, setLocalFilePath] = useState<string | null>(null)
  const [localFileName, setLocalFileName] = useState<string | null>(null)
  const [confirmState, setConfirmState] = useState<{ open: boolean }>({ open: false })
  const [attachOpen, setAttachOpen] = useState(false)
  const [trackingBusy, setTrackingBusy] = useState(false)
  const [navConfirmOpen, setNavConfirmOpen] = useState(false)
  const [navTargetPath, setNavTargetPath] = useState<string | null>(null)
  const [removeLinkOpen, setRemoveLinkOpen] = useState(false)
  const [removeLinkTarget, setRemoveLinkTarget] = useState<string | null>(null)
  const [removeLinksOpen, setRemoveLinksOpen] = useState(false)
  const editorRef = useRef<any>(null)
  const previewRef = useRef<HTMLDivElement>(null)
  // Cursor, selection and scroll per file, kept in the file's tab so switching away and back (or
  // restarting) puts you where you were (#169). loadedKey names the file whose content is in `content`.
  const [loadedKey, setLoadedKey] = useState<string | null>(null)
  const viewStateKeyRef = useRef<string | null>(null)
  const pendingRestoreRef = useRef<string | null>(null)
  const viewStateSnapshotRef = useRef<{ key: string; state: unknown } | null>(null)
  const viewStateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const monacoRef = useRef<any>(null)
  const decorationIdsRef = useRef<string[]>([])
  const decorationHrefMapRef = useRef<Map<string, string>>(new Map())
  const updateLinkDecorationsRef = useRef<null | (() => void)>(null)
  const linkMouseHandlerRef = useRef<any>(null)
  // Refs to avoid stale closures inside Monaco event handlers
  const resolvedNodePathRef = useRef<string | null>(null)
  const isModifiedRef = useRef<boolean>(false)
  const pendingAnchorRef = useRef<string | null>(null)
  // Defer assignments to avoid temporal dead zone; effects below are defined after variables
  const navigateToRelRef = useRef<(p: string) => void>()
  const [linksExpanded, setLinksExpanded] = useState<boolean>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.EDITOR_LINKS_EXPANDED)
      return raw === 'true'
    } catch { return false }
  })
  const [createLinkOpen, setCreateLinkOpen] = useState(false)
  const [attachmentsExpanded, setAttachmentsExpanded] = useState<boolean>(() => {
    try {
      return localStorage.getItem(STORAGE_KEYS.EDITOR_ATTACHMENTS_EXPANDED) === 'true'
    } catch { return false }
  })
  const [unattachTarget, setUnattachTarget] = useState<StoredFile | null>(null)
  const [deleteFileTarget, setDeleteFileTarget] = useState<{ file: StoredFile; others: string[] } | null>(null)

  // Robust YAML frontmatter detection (handles BOM and leading blank lines)
  const FRONTMATTER_RE = /^\uFEFF?(?:\s*\r?\n)*---\s*[\r\n][\s\S]*?[\r\n]---\s*(?:[\r\n]|$)/
  // Keep the latest detected frontmatter so we can re-inject it when hiding metadata during edits
  const frontmatterRef = useRef<string>('')
  useEffect(() => {
    try {
      const match = (content || '').match(FRONTMATTER_RE)
      frontmatterRef.current = match ? match[0] : ''
    } catch {
      frontmatterRef.current = ''
    }
  }, [content])

  // Resolve current node path (project-relative in Electron; API path in web)
  const resolvedNodePath = useMemo(() => {
    if (isElectron()) {
      const abs = localFilePath || (filePath ? (() => { try { return decodeURIComponent(filePath) } catch { return filePath } })() : null)
      if (!abs) return null
      if (currentProjectPath && abs.replace(/\\/g,'/').startsWith(currentProjectPath.replace(/\\/g,'/') + '/')) {
        return abs.replace(/\\/g,'/').slice(currentProjectPath.replace(/\\/g,'/').length + 1)
      }
      return abs
    }
    if (currentFile) {
      return (currentFile as any).path || currentFile.id
    }
    return null
  }, [localFilePath, filePath, currentProjectPath, currentFile])

  // Get live tracked state from store
  const trackedState = useNodeStore((s) => {
    if (!resolvedNodePath) return null as null | boolean
    const n = s.nodes.get(resolvedNodePath)
    if (!n || n.isDirectory) return null
    return (n.metadata as any)?.task?.tracked !== false
  })

  // Whether the open file is a node (e.g. a root README or an upload without a .metadata.md
  // sidecar is not); node-only actions are disabled otherwise.
  const isNode = useNodeStore((s) => {
    if (!resolvedNodePath) return false
    const n = s.nodes.get(resolvedNodePath)
    return !!n && !n.isDirectory
  })
  const isNodeRef = useRef(false)

  // Resolve linked nodes (soft links) for the current node
  const linkedNodes = useNodeStore((s) => {
    if (!resolvedNodePath) return [] as Array<{ path: string; name: string; title: string; id: string }>
    return getLinkedNodes(s.nodes.get(resolvedNodePath), s.nodes)
      .map(other => ({ path: other.path, name: other.name, title: other.metadata?.title || other.name, id: other.metadata?.id }))
  })

  // Files attached to the current node (task.files)
  const currentNode = useNodeStore((s) => (resolvedNodePath ? s.nodes.get(resolvedNodePath) : undefined))
  const attachedFiles = useMemo(() => getNodeFiles(currentNode), [currentNode])

  // Ensure nodes are loaded (fix Links panel empty on Linux when Editor opens first)
  const { loadNodes, nodes: allNodes } = useNodeStore()
  // Every page's details, for name suggestions in the Details bar (#177)
  const otherPageDetails = useMemo(
    () => Array.from(allNodes?.values?.() || []).map((n) => n?.metadata as Record<string, unknown> | undefined),
    [allNodes]
  )
  useEffect(() => {
    const ensureNodes = async () => {
      try {
        if ((allNodes?.size || 0) === 0) {
          await loadNodes()
        }
      } catch {}
    }
    ensureNodes()
  }, [loadNodes])

  const openEditorForPath = useCallback((projectRelativePath: string) => {
    const target = isElectron() && currentProjectPath
      ? `${currentProjectPath.replace(/\\/g,'/')}/${projectRelativePath.replace(/\\/g,'/')}`
      : projectRelativePath
    navigate(useTabStore.getState().openFileInTab(target))
  }, [navigate, currentProjectPath])

  // Now that dependencies exist, wire ref-updaters
  useEffect(() => { resolvedNodePathRef.current = resolvedNodePath }, [resolvedNodePath])
  useEffect(() => { isNodeRef.current = isNode }, [isNode])
  useEffect(() => { isModifiedRef.current = isModified }, [isModified])
  useEffect(() => {
    const navigateFn = (projectRelativePath: string) => {
      if (isModifiedRef.current) {
        setNavTargetPath(projectRelativePath)
        setNavConfirmOpen(true)
      } else {
        openEditorForPath(projectRelativePath)
      }
    }
    navigateToRelRef.current = navigateFn
  }, [openEditorForPath])

  // Default expand Attachments when there are files and no saved preference yet
  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.EDITOR_ATTACHMENTS_EXPANDED)
      if (raw === null && attachedFiles.length > 0) {
        setAttachmentsExpanded(true)
        localStorage.setItem(STORAGE_KEYS.EDITOR_ATTACHMENTS_EXPANDED, 'true')
      }
    } catch { /* localStorage unavailable */ }
  }, [attachedFiles.length])

  // Actions that rewrite this node's front-matter need a node and no unsaved edits
  const metadataActionDisabled = !isNode || isModified
  const metadataActionTitle = (title: string) => (!isNode ? NOT_A_NODE_TITLE : isModified ? SAVE_FIRST_TITLE : title)

  // Default expand Links when there are links and no saved preference yet
  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.EDITOR_LINKS_EXPANDED)
      if (raw === null && linkedNodes.length > 0) {
        setLinksExpanded(true)
        localStorage.setItem(STORAGE_KEYS.EDITOR_LINKS_EXPANDED, 'true')
      }
    } catch {}
  }, [linkedNodes.length])

  const resolveRelativePath = useCallback((baseProjectRelativePath: string, rawHref: string) => {
    // Split anchor if present
    const [hrefPathRaw, anchorRaw] = rawHref.split('#', 2)
    const hrefPath = hrefPathRaw || ''
    const normalize = (baseFileRel: string, rel: string) => {
      const base = baseFileRel.replace(/\\/g,'/').replace(/\/$/, '')
      const parts = base.split('/')
      // remove filename
      parts.pop()
      const segs = rel.replace(/\\/g,'/').split('/')
      for (const s of segs) {
        if (s === '' || s === '.') continue
        if (s === '..') { if (parts.length > 0) parts.pop(); continue }
        parts.push(s)
      }
      return parts.join('/')
    }
    let projectRel: string
    if (hrefPath.startsWith('/')) {
      projectRel = hrefPath.replace(/^\/+/, '') // absolute repo-relative
    } else if (hrefPath === '' && anchorRaw) {
      // pure anchor link
      projectRel = baseProjectRelativePath
    } else {
      projectRel = normalize(baseProjectRelativePath, hrefPath)
    }
    return { path: projectRel, anchor: anchorRaw || null }
  }, [])

  const requestNavigateTo = useCallback((projectRelativePath: string) => {
    if (isModified) {
      setNavTargetPath(projectRelativePath)
      setNavConfirmOpen(true)
    } else {
      openEditorForPath(projectRelativePath)
    }
  }, [isModified, openEditorForPath])

  // Refresh the current editor content from source-of-truth (after metadata changes like links)
  const refreshCurrentEditorContent = useCallback(async () => {
    try {
      if (isElectron() && (localFilePath || filePath) && window.electronAPI) {
        const abs = localFilePath || (filePath ? (() => { try { return decodeURIComponent(filePath) } catch { return filePath } })() : null)
        if (abs) {
          const latest = await window.electronAPI.readFile(abs)
          setContent(latest)
          setIsModified(false)
        }
      } else if (!isElectron() && currentProject && resolvedNodePath) {
        try {
          const file = await editorApi.getFile(currentProject.id, resolvedNodePath, { raw: true })
          if (file?.content !== undefined) {
            setContent(file.content)
            setIsModified(false)
          }
        } catch {}
      }
    } catch {}
  }, [localFilePath, filePath, currentProject, resolvedNodePath])

  const openAttachedFile = useCallback(async (file: StoredFile) => {
    const api = window.electronAPI
    if (!api?.openPath || !file.path) return
    const error = await api.openPath(file.path)
    if (error) toast.error(`Couldn't open ${file.originalName || file.name}: ${error}`)
  }, [])

  const showAttachedFileInFolder = useCallback(async (file: StoredFile) => {
    const api = window.electronAPI
    if (!api?.showItemInFolder || !file.path) return
    await api.showItemInFolder(file.path)
  }, [])

  // Handle clicks on links inside preview HTML
  const handlePreviewClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    let el = e.target as HTMLElement | null
    while (el && el.tagName !== 'A') {
      el = el.parentElement
    }
    if (!el || el.tagName !== 'A') return
    const anchor = el as HTMLAnchorElement
    const rawHref = anchor.getAttribute('href') || ''
    if (!rawHref) return
    // External or hash/mailto links: allow default
    const lower = rawHref.toLowerCase()
    if (lower.startsWith('http://') || lower.startsWith('https://') || lower.startsWith('mailto:')) {
      return
    }
    // For pure anchor (#section) in preview, let browser handle default scrolling
    if (rawHref.startsWith('#')) return
    e.preventDefault()
    if (!resolvedNodePath) return
    const { path: projectRel, anchor: anchorName } = resolveRelativePath(resolvedNodePath, rawHref)
    pendingAnchorRef.current = anchorName
    requestNavigateTo(projectRel)
  }, [resolvedNodePath, resolveRelativePath, requestNavigateTo])

  // Persisted preference: hide YAML frontmatter in editor and preview
  interface EditorPrefsState { hideMetadata: boolean; setHideMetadata: (v: boolean) => void }
  const useEditorPrefs = create<EditorPrefsState>()(
    persist(
      (set) => ({ hideMetadata: false, setHideMetadata: (v) => set({ hideMetadata: v }) }),
      { name: STORAGE_KEYS.EDITOR_HIDE_METADATA }
    )
  )
  const { hideMetadata, setHideMetadata } = useEditorPrefs()

  // Inject underline style for markdown links in editor
  useEffect(() => {
    const id = 'vw-md-link-style'
    if (!document.getElementById(id)) {
      const style = document.createElement('style')
      style.id = id
      style.textContent = `.monaco-md-link { text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }`
      document.head.appendChild(style)
    }
  }, [])

  // Load file when filePath changes (web) or in Electron
  useEffect(() => {
    const loadContent = async () => {
      if (isElectron() && filePath && window.electronAPI) {
        // For Electron, load file directly from filesystem
        try {
          const decodedPath = decodeURIComponent(filePath)
          
          // Check if we have unsaved content for this file
          const tab = findEditorTab(decodedPath)
          const hasUnsavedContent = tab?.metadata?.isModified && tab?.metadata?.unsavedContent
          
          if (hasUnsavedContent && tab.metadata?.unsavedContent) {
            // Restore unsaved content
            setContent(tab.metadata.unsavedContent)
            setLoadedKey(decodedPath)
            setLocalFilePath(decodedPath)
            setLocalFileName(decodedPath.split(/[/\\]/).pop() || 'Unknown')
            setIsModified(true)
          } else {
            // Load from file
            const fileContent = await window.electronAPI.readFile(decodedPath)
            setContent(fileContent)
            setLoadedKey(decodedPath)
            setLocalFilePath(decodedPath)
            setLocalFileName(decodedPath.split(/[/\\]/).pop() || 'Unknown')
            setIsModified(false)
          }
          
          try { console.debug('[Editor] loaded content (electron), scheduling decoration refresh') } catch {}
          // Ensure decorations after content set
          setTimeout(() => updateLinkDecorationsRef.current?.(), 0)
          setTimeout(() => updateLinkDecorationsRef.current?.(), 50)
        } catch (error) {
          toast.error('Failed to load file')
          navigate('/editor')
        }
      } else if (!isElectron() && filePath && currentProject) {
        // For web version, use the API with path from route
        const decoded = decodeURIComponent(filePath)
        
        // Check if we have unsaved content for this file
        const tab = findEditorTab(decoded)
        const hasUnsavedContent = tab?.metadata?.isModified && tab?.metadata?.unsavedContent
        
        if (hasUnsavedContent && tab.metadata?.unsavedContent) {
          // Restore unsaved content
          setContent(tab.metadata.unsavedContent)
          setLoadedKey(decoded)
          setIsModified(true)
        } else {
          // Load from API
          loadFile(currentProject.id, decoded)
            .then((file) => {
              setContent(file.content)
              setLoadedKey(decoded)
              setIsModified(false)
              try { console.debug('[Editor] loaded content (web), scheduling decoration refresh') } catch {}
              setTimeout(() => updateLinkDecorationsRef.current?.(), 0)
              setTimeout(() => updateLinkDecorationsRef.current?.(), 50)
            })
            .catch(() => {
              toast.error('Failed to load file')
              navigate('/editor')
            })
        }
      }
    }
    
    loadContent()
  }, [filePath, currentProject, loadFile, navigate, findEditorTab])

  // Live refresh (#172): when the open file changes outside the app, reload it if it has no
  // unsaved edits; otherwise keep the edits and say so. diskTextRef is the file's text as last
  // loaded or saved, so the app's own saves (which the watcher also reports) are ignored.
  const lastExternalChange = useNodeStore(s => s.lastExternalChange)
  const diskTextRef = useRef<string | null>(null)
  // Files whose text changed on disk while they had unsaved edits, with the new disk text. Shown as
  // a banner above the page until the edits are saved, reloaded from disk or dismissed, so a
  // missed toast doesn't hide the conflict. Keyed by file so it survives switching tabs.
  const [diskConflicts, setDiskConflicts] = useState<Record<string, string>>({})
  const clearDiskConflict = useCallback((key: string) => {
    setDiskConflicts(prev => {
      if (!(key in prev)) return prev
      const next = { ...prev }
      delete next[key]
      return next
    })
  }, [])
  useEffect(() => {
    if (!isModified) diskTextRef.current = content
  }, [content, isModified, loadedKey])
  // Saving (or otherwise ending up with no unsaved edits) resolves the conflict
  useEffect(() => {
    if (!isModified && loadedKey) clearDiskConflict(loadedKey)
  }, [isModified, loadedKey, clearDiskConflict])
  useEffect(() => {
    const key = loadedKey
    if (!lastExternalChange || !key) return
    const norm = key.replace(/\\/g, '/')
    const root = (currentProjectPath || '').replace(/\\/g, '/').replace(/\/+$/, '')
    const rel = isElectron() && root && norm.startsWith(root + '/') ? norm.slice(root.length + 1) : norm
    const { paths } = lastExternalChange
    if (paths.length > 0 && !paths.includes(rel)) return
    let cancelled = false
    ;(async () => {
      let latest: string | undefined
      try {
        if (isElectron() && window.electronAPI) {
          latest = await window.electronAPI.readFile(key)
        } else if (currentProject) {
          latest = (await editorApi.getFile(currentProject.id, key, { raw: true }))?.content
        }
      } catch {
        return // deleted or unreadable: keep what is on screen
      }
      if (cancelled || latest === undefined || latest === diskTextRef.current) return
      diskTextRef.current = latest
      if (isModifiedRef.current) {
        toast('This file changed on disk. Your unsaved edits are kept.', { id: `disk-change:${key}` })
        setDiskConflicts(prev => ({ ...prev, [key]: latest as string }))
        return
      }
      setContent(latest)
      setIsModified(false)
      if (!isElectron()) {
        const file = useEditorStore.getState().currentFile
        if (file) useEditorStore.getState().updateFileContent(file.id, latest)
      }
      setTimeout(() => updateLinkDecorationsRef.current?.(), 0)
    })()
    return () => { cancelled = true }
    // Run only for new change batches, not when the file or content changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastExternalChange])

  const diskConflictText = loadedKey ? diskConflicts[loadedKey] : undefined
  // Banner action: drop the unsaved edits and show the version on disk
  const reloadFromDisk = useCallback(() => {
    if (!loadedKey || diskConflictText === undefined) return
    setContent(diskConflictText)
    setIsModified(false)
    if (!isElectron()) {
      const file = useEditorStore.getState().currentFile
      if (file) useEditorStore.getState().updateFileContent(file.id, diskConflictText)
    }
    clearDiskConflict(loadedKey)
    setTimeout(() => updateLinkDecorationsRef.current?.(), 0)
  }, [loadedKey, diskConflictText, clearDiskConflict])

  // An Editor tab without a file must not keep showing the file from the tab you came from:
  // the same Editor stays mounted for /editor and /editor/<file> (#164)
  useEffect(() => {
    if (filePath) return
    setLoadedKey(null)
    setLocalFilePath(null)
    setLocalFileName(null)
    setContent('')
    setIsModified(false)
    if (!isElectron() && useEditorStore.getState().currentFile) useEditorStore.setState({ currentFile: null })
  }, [filePath])

  // Default open: with no file, open README.md from the project root in this tab (an empty
  // Editor tab becomes the README tab). Without a README the tab shows "No File Open".
  useEffect(() => {
    let cancelled = false
    const openReadme = (path: string, name: string) => {
      const { tabs, activeTabId, openFileInTab, removeTab } = useTabStore.getState()
      const emptyTab = tabs.find(t => t.id === activeTabId && isEmptyEditorTab(t))
      const url = openFileInTab(path, name)
      // README already had its own tab: switch to it and drop the empty one
      if (emptyTab && emptyTab.id !== useTabStore.getState().activeTabId) removeTab(emptyTab.id)
      navigate(url)
      // Schedule decoration refresh post-navigation
      setTimeout(() => updateLinkDecorationsRef.current?.(), 0)
      setTimeout(() => updateLinkDecorationsRef.current?.(), 50)
    }
    const tryOpenReadme = async () => {
      if (!currentProject) return
      // Only when no file is open/targeted
      const noTarget = !filePath && !currentFile && !localFilePath
      if (!noTarget) return
      try {
        if (isElectron() && window.electronAPI && currentProjectPath) {
          const items = await window.electronAPI.readDirectory(currentProjectPath)
          const readme = (items || []).find((it: any) => it.type === 'file' && it.name?.toLowerCase() === 'readme.md')
          if (readme && !cancelled) {
            openReadme(`${currentProjectPath}/${readme.name}`.replace(/\\/g, '/'), readme.name)
          }
        } else if (!isElectron() && currentProject) {
          // Fetch root listing via editor API
          const tree = await editorApi.getFileTree(currentProject.id)
          const readme = (Array.isArray(tree) ? tree : []).find((n: any) => n?.name?.toLowerCase?.() === 'readme.md')
          if (readme && readme.path && !cancelled) {
            openReadme(readme.path, readme.name)
          }
        }
      } catch (e) {
        // ignore, fallback to empty state
      }
    }
    tryOpenReadme()
    return () => { cancelled = true }
  }, [currentProject, currentProjectPath, filePath, currentFile, localFilePath, navigate])

  // --- Cursor/scroll restore (#169) ---
  // Write the latest view state into its file's tab (tab metadata is saved per project, so it
  // also survives a restart).
  const flushViewState = useCallback(() => {
    if (viewStateTimerRef.current) {
      clearTimeout(viewStateTimerRef.current)
      viewStateTimerRef.current = null
    }
    const snap = viewStateSnapshotRef.current
    if (!snap) return
    viewStateSnapshotRef.current = null
    const { findEditorTab: findTab, updateTabMetadata } = useTabStore.getState()
    const tab = findTab(snap.key)
    if (tab) updateTabMetadata(tab.id, (prev) => ({ ...prev, editorViewState: snap.state }))
  }, [])

  // Called on cursor/selection/scroll changes. Snapshot now (the model may hold another file's
  // text by the time a debounced write runs); write after a pause.
  const recordViewState = useCallback(() => {
    const ed = editorRef.current
    const key = viewStateKeyRef.current
    // While a file is being swapped in, Monaco's own edits move the cursor: don't record those.
    if (!ed || !key || pendingRestoreRef.current) return
    try {
      const state = ed.saveViewState?.()
      if (!state) return
      viewStateSnapshotRef.current = { key, state }
    } catch { return }
    if (viewStateTimerRef.current) clearTimeout(viewStateTimerRef.current)
    viewStateTimerRef.current = setTimeout(flushViewState, 300)
  }, [flushViewState])

  // Put the cursor back once the editor holds the file's text.
  const tryRestoreViewState = useCallback(() => {
    const key = pendingRestoreRef.current
    const ed = editorRef.current
    if (!key || !ed || key !== loadedKey || isPreview) return
    // A disposed editor (after Preview) has no model; wait for the new one's onMount
    if (!ed.getModel?.()) return
    pendingRestoreRef.current = null
    const saved = useTabStore.getState().findEditorTab(key)?.metadata?.editorViewState
    if (!saved) return
    try { ed.restoreViewState(saved) } catch { /* stale or incompatible state: leave the cursor */ }
    // Focus so the cursor shows (and typing goes) where you left it
    try { ed.focus() } catch { /* editor gone */ }
  }, [loadedKey, isPreview])
  const tryRestoreViewStateRef = useRef(tryRestoreViewState)
  useEffect(() => { tryRestoreViewStateRef.current = tryRestoreViewState }, [tryRestoreViewState])

  // A new file (or the first one after mounting): save the old file's position, restore the new one's
  useEffect(() => {
    flushViewState()
    const key = filePath ? (() => { try { return decodeURIComponent(filePath) } catch { return filePath } })() : null
    viewStateKeyRef.current = key
    pendingRestoreRef.current = key
  }, [filePath, flushViewState])

  // Preview unmounts Monaco; restore again when the editor comes back
  useEffect(() => {
    if (!isPreview) return
    flushViewState()
    pendingRestoreRef.current = viewStateKeyRef.current
  }, [isPreview, flushViewState])

  // Monaco is a child, so its value update has run by the time this effect does
  useEffect(() => { tryRestoreViewState() }, [tryRestoreViewState, content, hideMetadata])

  // Clicking the Editor tab you're already on focuses the editor (TabBar sends this)
  useEffect(() => {
    const onFocusEditor = () => { try { editorRef.current?.focus?.() } catch { /* editor gone */ } }
    window.addEventListener(FOCUS_EDITOR_EVENT, onFocusEditor)
    return () => window.removeEventListener(FOCUS_EDITOR_EVENT, onFocusEditor)
  }, [])

  // Leaving the Editor view (e.g. for Graph) unmounts it: keep the last position
  useEffect(() => () => flushViewState(), [flushViewState])

  // Update tab modified state and save unsaved content
  useEffect(() => {
    if (localFilePath) {
      const tab = findEditorTab(localFilePath)
      if (tab) {
        updateTab(tab.id, {
          metadata: { 
            ...tab.metadata, 
            isModified,
            unsavedContent: isModified ? content : undefined
          }
        })
      }
    }
  }, [isModified, content, localFilePath, findEditorTab, updateTab])

  // Handle content changes
  const handleEditorChange = useCallback((value: string | undefined) => {
    if (value !== undefined) {
      setContent(value)
      setIsModified(true)
      if (isPreview) setPreviewHtml('')
      if (!isElectron() && currentFile) {
        updateFileContent(currentFile.id, value)
      }
    }
  }, [currentFile, updateFileContent])

  // Markdown formatting helpers
  const applyWrap = useCallback((prefix: string, suffix: string) => {
    const editor = editorRef.current
    if (!editor) return
    const model = editor.getModel?.()
    const sel = editor.getSelection?.()
    if (!model || !sel) return
    const selectedText = model.getValueInRange(sel)
    const replacement = `${prefix}${selectedText}${suffix}`
    editor.executeEdits('markdown-wrap', [
      { range: sel, text: replacement, forceMoveMarkers: true }
    ])
    if (!selectedText) {
      const pos = sel.getStartPosition()
      const newPos = { lineNumber: pos.lineNumber, column: pos.column + prefix.length }
      editor.setPosition(newPos)
    }
    editor.focus()
  }, [])

  const applyLink = useCallback(() => {
    const editor = editorRef.current
    if (!editor) return
    const model = editor.getModel?.()
    const sel = editor.getSelection?.()
    if (!model || !sel) return
    const selectedText = model.getValueInRange(sel)
    const label = selectedText || 'link-text'
    const replacement = `[${label}]()`
    editor.executeEdits('markdown-link', [
      { range: sel, text: replacement, forceMoveMarkers: true }
    ])
    const start = sel.getStartPosition()
    const newPos = { lineNumber: start.lineNumber, column: start.column + label.length + 3 }
    editor.setPosition(newPos)
    editor.focus()
  }, [])

  // Save images to uploads/ and put an ![](...) line for each at the cursor (#178)
  const insertImages = useCallback(async (files: File[], at?: { lineNumber: number; column: number } | null) => {
    const images = files.filter(isImageFile)
    if (images.length === 0) return
    const editor = editorRef.current
    let saved
    try {
      saved = await saveUploads(images)
    } catch (err) {
      console.error('Image upload failed', err)
      toast.error(`Couldn't save the image${images.length > 1 ? 's' : ''}`)
      return
    }
    if (!editor || saved.length === 0) return
    const model = editor.getModel?.()
    if (!model) return
    if (at) editor.setPosition(at)
    const sel = editor.getSelection?.()
    if (!sel) return
    // Each image gets a paragraph of its own (blank line around it), so exports show it as a figure
    const text = saved.map(f => imageMarkdown(f.path, f.name)).join('\n\n')
    const start = sel.getStartPosition()
    const end = sel.getEndPosition()
    const blank = (n: number) => n < 1 || n > model.getLineCount() || !model.getLineContent(n).trim()
    const textBefore = model.getLineContent(start.lineNumber).slice(0, start.column - 1).trim()
    const textAfter = model.getLineContent(end.lineNumber).slice(end.column - 1).trim()
    const before = textBefore ? '\n\n' : (blank(start.lineNumber - 1) ? '' : '\n')
    const after = textAfter ? '\n\n' : (blank(end.lineNumber + 1) ? '' : '\n')
    editor.executeEdits('insert-image', [{ range: sel, text: `${before}${text}${after}`, forceMoveMarkers: true }])
    editor.focus()
    try { useNodeStore.getState().loadNodes() } catch { /* graph refresh is best effort */ }
  }, [])
  const insertImagesRef = useRef(insertImages)
  useEffect(() => { insertImagesRef.current = insertImages }, [insertImages])
  const imageInputRef = useRef<HTMLInputElement | null>(null)

  // Save file
  const handleSave = useCallback(async () => {
    if (isModified) {
      try {
        if (isElectron() && localFilePath && window.electronAPI) {
          // For Electron, save directly to filesystem
          await window.electronAPI.writeFile(localFilePath, content)
          setIsModified(false)
          // Clear unsaved content from tab metadata
          const tab = findEditorTab(localFilePath)
          if (tab) {
            updateTab(tab.id, {
              metadata: { 
                ...tab.metadata, 
                isModified: false,
                unsavedContent: undefined
              }
            })
          }
          toast.success('File saved')
        } else if (currentFile && currentProject) {
          // For web version, use the API
          await saveFile(currentProject.id, currentFile.id, content)
          setIsModified(false)
          // Clear unsaved content from tab metadata
          const tab = findEditorTab(currentFile.id)
          if (tab) {
            updateTab(tab.id, {
              metadata: { 
                ...tab.metadata, 
                isModified: false,
                unsavedContent: undefined
              }
            })
          }
          toast.success('File saved')
        }
      } catch (error) {
        toast.error('Failed to save file')
      }
    }
  }, [currentFile, currentProject, content, isModified, saveFile, localFilePath, findEditorTab, updateTab])

  const handleDuplicate = useCallback(async () => {
    try {
      // Resolve project-relative node path and absolute path
      let projectRel: string | null = null
      let absPath: string | null = null
      if (isElectron() && (filePath || localFilePath) && currentProjectPath) {
        const abs = (localFilePath || (filePath ? decodeURIComponent(filePath) : null)) as string | null
        if (!abs) return
        absPath = abs
        const normProject = currentProjectPath.replace(/\\/g, '/').replace(/\/$/, '')
        const normFile = abs.replace(/\\/g, '/')
        projectRel = normFile.startsWith(normProject + '/') ? normFile.substring(normProject.length + 1) : normFile
      } else if (!isElectron() && currentFile && currentProject) {
        projectRel = (currentFile as any).path || currentFile.id
      }
      if (!projectRel) {
        toast.error('Could not resolve file to duplicate')
        return
      }

      // Ensure nodes are loaded and get node
      let store = useNodeStore.getState()
      if (!store.nodes.get(projectRel)) {
        try { await store.loadNodes() } catch {}
        store = useNodeStore.getState()
      }
      const node = store.nodes.get(projectRel)
      if (!node || node.isDirectory) {
        toast.error('Open a node file to duplicate')
        return
      }

      // Build new metadata: new id, title with " - Copy"
      const sourceMeta: any = node.metadata || {}
      const newId = `${sourceMeta.id || ''}_${Date.now()}`
      const newTitle = `${sourceMeta.title || node.name} - Copy`

      // Compute new filename in same folder with _copy
      const parts = projectRel.split('/')
      const filename = parts.pop() as string
      const dot = filename.lastIndexOf('.')
      const base = dot > 0 ? filename.slice(0, dot) : filename
      const ext = dot > 0 ? filename.slice(dot) : ''
      const newFilename = `${base}_copy${ext}`
      const newProjectRel = [...parts, newFilename].join('/')

      // Read original content from disk/API
      let originalContent = content
      try {
        if (isElectron() && absPath && window.electronAPI) {
          originalContent = await window.electronAPI.readFile(absPath)
        } else if (!isElectron() && currentProject) {
          const file = await editorApi.getFile(currentProject.id, projectRel, { raw: true })
          originalContent = file.content
        }
      } catch {}

      // Update frontmatter (YAML) in content: replace id and title
      const updatedContent = (() => {
        // Replace id and title keys in YAML frontmatter if present
        try {
          const fmMatch = originalContent.match(/^---\s*[\s\S]*?\n---\s*\n?/)
          if (!fmMatch) return originalContent
          const header = fmMatch[0]
          let body = originalContent.slice(header.length)
          let newHeader = header
          if (/\nid:\s*/.test(newHeader)) newHeader = newHeader.replace(/\nid:\s*.*/i, `\nid: ${newId}`)
          else newHeader = newHeader.replace(/^---\s*/, `---\nid: ${newId}\n`)
          if (/\ntitle:\s*/.test(newHeader)) newHeader = newHeader.replace(/\ntitle:\s*.*/i, `\ntitle: ${newTitle}`)
          else newHeader = newHeader.replace(/^---\s*/, `---\ntitle: ${newTitle}\n`)
          return newHeader + body
        } catch {
          return originalContent
        }
      })()

      // Write new file
      if (isElectron() && window.electronAPI && currentProjectPath) {
        const newAbs = `${currentProjectPath.replace(/\\/g,'/')}/${newProjectRel}`
        const parentDir = newAbs.split('/').slice(0, -1).join('/')
        try { await window.electronAPI.createDirectory(parentDir) } catch {}
        await window.electronAPI.writeFile(newAbs, updatedContent)
      } else if (!isElectron() && currentProject) {
        // Raw: updatedContent already holds the details block, like the desktop copy
        await editorApi.createFile(currentProject.id, newProjectRel, updatedContent, { raw: true })
      }

      // Refresh nodes and file tree, open new file
      try { await useNodeStore.getState().loadNodes() } catch {}
      window.dispatchEvent(new Event('refresh-file-tree'))
      openEditorForPath(newProjectRel)
      toast.success('File duplicated')
    } catch (e) {
      console.error('Duplicate failed', e)
      toast.error('Failed to duplicate file')
    }
  }, [content, currentFile, currentProject, currentProjectPath, filePath, localFilePath, openEditorForPath])

  // After navigation, if an anchor was requested, scroll to it in the editor
  useEffect(() => {
    if (!editorRef.current) return
    const anchor = pendingAnchorRef.current
    if (!anchor) return
    // Give editor time to render
    const id = setTimeout(() => {
      scrollToAnchorInEditor(anchor)
      pendingAnchorRef.current = null
    }, 100)
    return () => clearTimeout(id)
  }, [resolvedNodePath])

  function scrollToAnchorInEditor(anchorName: string) {
    const ed = editorRef.current
    const model = ed?.getModel?.()
    if (!ed || !model) return
    const total = model.getLineCount()
    const anchorLower = anchorName.toLowerCase()
    // Heuristic: match markdown headings that include the anchor slug
    // Common anchors: github-style, lowercase, spaces->-, remove punctuation. We'll try simple contains first.
    for (let line = 1; line <= total; line++) {
      const text = model.getLineContent(line)
      if (/^\s*#/.test(text) && text.toLowerCase().includes(anchorLower)) {
        ed.revealLineInCenter(line)
        ed.setPosition({ lineNumber: line, column: 1 })
        ed.focus()
        return
      }
    }
  }

  // Attachment picker
  useEffect(() => {
    if (attachOpen) {
      const input = document.getElementById('editor-attach-input') as HTMLInputElement | null
      input?.click()
      setAttachOpen(false)
    }
  }, [attachOpen])

  // Ensure link decorations update after content is loaded or preview toggled
  useEffect(() => {
    // Fire after content changes settle
    const id = setTimeout(() => {
      try { console.log('[Editor] effect: content/preview change -> refresh link decorations (0ms)') } catch {}
      updateLinkDecorationsRef.current?.()
      setTimeout(() => {
        try { console.log('[Editor] effect: second refresh (50ms)') } catch {}
        updateLinkDecorationsRef.current?.()
      }, 50)
    }, 0)
    return () => clearTimeout(id)
  }, [content, isPreview])

  // Which page's folded tables (#187) apply, and which page the preview HTML on screen is for
  const tablesPageKey = resolvedNodePath ? `${currentProject?.id || currentProjectPath || ''}::${resolvedNodePath}` : null
  const previewHtmlForRef = useRef<string | null>(null)

  // Fetch preview when in preview mode
  useEffect(() => {
    const fetchPreview = async () => {
      if (!isPreview) return
      const filename = localFileName || currentFile?.name || ''
      if (!filename.endsWith('.md')) return
             try {
         // Always send the details block: the server fills in $field$ from it and leaves it out of the page (#177)
         const source = content || ''
         // Compute project-relative file path for resource resolution
         let projectRel: string | undefined
         if (isElectron() && localFilePath && currentProjectPath) {
           const normProject = currentProjectPath.replace(/\\/g,'/').replace(/\/$/, '')
           const normFile = localFilePath.replace(/\\/g,'/')
           projectRel = normFile.startsWith(normProject + '/') ? normFile.substring(normProject.length + 1) : undefined
         } else if (!isElectron() && currentFile) {
           projectRel = (currentFile as any).path || currentFile.id
         }
         const html = await editorApi.previewMarkdown(source, currentProjectPath || undefined, projectRel, currentProject?.id)
         previewHtmlForRef.current = tablesPageKey
         setPreviewHtml(html)
       } catch (e) {
         console.error('preview failed', e)
       }
    }
    const id = setTimeout(fetchPreview, 400)
    return () => clearTimeout(id)
  }, [isPreview, content, localFileName, currentFile, tablesPageKey])

  // Foldable preview tables (#187): close the ones this page had folded, and remember changes.
  // A layout effect, so tables are folded in the same task the new HTML lands in: the browser
  // then merges that change with the `toggle` it queues for each new open table, instead of
  // reporting "opened" afterwards and wiping the saved state.
  useLayoutEffect(() => {
    const root = previewRef.current
    // Until the new page's preview arrives, the old page's HTML is still showing: leave it alone
    if (!isPreview || !root || !tablesPageKey || previewHtmlForRef.current !== tablesPageKey) return
    const tables = () => Array.from(root.querySelectorAll<HTMLDetailsElement>('details.vw-table'))
    const folded = new Set(useCollapsedTables.getState().collapsed[tablesPageKey] || [])
    tables().forEach((d, i) => { if (folded.has(i)) d.open = false })
    // Update only the table that changed
    const onToggle = (e: Event) => {
      const d = e.target
      if (!(d instanceof HTMLDetailsElement) || !d.classList.contains('vw-table')) return
      const i = tables().indexOf(d)
      if (i < 0) return
      const { collapsed, setCollapsed } = useCollapsedTables.getState()
      const next = new Set(collapsed[tablesPageKey] || [])
      if (d.open) next.delete(i)
      else next.add(i)
      setCollapsed(tablesPageKey, Array.from(next).sort((a, b) => a - b))
    }
    // `toggle` doesn't bubble, so listen in the capture phase
    root.addEventListener('toggle', onToggle, true)
    return () => root.removeEventListener('toggle', onToggle, true)
  }, [isPreview, previewHtml, tablesPageKey])

  // Tabbed tables (#188): the preview is rebuilt on every edit, which would jump each tab block
  // back to its first tab, so reopen the tab this page last showed and remember new choices.
  useLayoutEffect(() => {
    const root = previewRef.current
    if (!isPreview || !root || !tablesPageKey || previewHtmlForRef.current !== tablesPageKey) return
    const blocks = () => Array.from(root.querySelectorAll<HTMLElement>('div.vw-tabs'))
    const radios = (block: HTMLElement) =>
      Array.from(block.children).filter((c): c is HTMLInputElement => c instanceof HTMLInputElement && c.classList.contains('vw-tab-radio'))
    const saved = useSelectedTabs.getState().selected[tablesPageKey] || {}
    blocks().forEach((block, b) => {
      const tab = radios(block)[saved[b] ?? 0]
      if (tab) tab.checked = true
    })
    const onChange = (e: Event) => {
      const input = e.target
      if (!(input instanceof HTMLInputElement) || !input.classList.contains('vw-tab-radio') || !input.checked) return
      const block = input.parentElement
      if (!block) return
      const b = blocks().indexOf(block)
      const t = radios(block).indexOf(input)
      if (b < 0 || t < 0) return
      useSelectedTabs.getState().setSelected(tablesPageKey, b, t)
    }
    root.addEventListener('change', onChange)
    return () => root.removeEventListener('change', onChange)
  }, [isPreview, previewHtml, tablesPageKey])

  // Handle keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault()
        handleSave()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [handleSave])

  // Close the open file's tab and show the tab that takes its place. When it is the only
  // tab, it becomes an empty Editor tab instead.
  const closeFileTab = useCallback((opts?: { confirmUnsaved?: boolean }) => {
    const routePath = filePath ? (() => { try { return decodeURIComponent(filePath) } catch { return filePath } })() : null
    const path = localFilePath || routePath || currentFile?.id || null
    const { tabs, findEditorTab: findTab, removeTab, updateTab: patchTab, getActiveTab } = useTabStore.getState()
    const tab = path ? findTab(path) : undefined
    if (opts?.confirmUnsaved && isModified && !confirm(`"${tab?.title || path}" has unsaved changes. Close anyway?`)) return
    if (currentFile) closeFile(currentFile.id)
    if (tab && tabs.length > 1) {
      removeTab(tab.id)
      navigate(getActiveTab()?.path || '/editor')
    } else {
      if (tab) patchTab(tab.id, { path: '/editor', title: 'Editor', metadata: {} })
      navigate('/editor')
    }
  }, [filePath, localFilePath, currentFile, isModified, closeFile, navigate])

  const handleCloseFile = useCallback(() => closeFileTab({ confirmUnsaved: true }), [closeFileTab])

  const increaseFontSize = () => {
    setFontSize((prev: number) => Math.min(prev + 2, 32))
  }

  const decreaseFontSize = () => {
    setFontSize((prev: number) => Math.max(prev - 2, 10))
  }

  if (!currentProject) {
    return (
      <div className="h-full flex items-center justify-center bg-background">
        <div className="text-center">
          <h2 className="text-2xl font-bold mb-4">No Project Selected</h2>
          <p className="text-muted-foreground">
            Please select or create a project to start editing
          </p>
        </div>
      </div>
    )
  }

  if (!filePath && !(isElectron() ? localFilePath : currentFile)) {
    return (
      <div className="h-full flex">
        <EditorSidebar />
        <div className="flex-1 flex items-center justify-center bg-background">
          <div className="text-center">
            <FileText className="w-16 h-16 text-muted-foreground mx-auto mb-4" />
            <h2 className="text-xl font-semibold mb-2">No File Open</h2>
            <p className="text-muted-foreground">
              Select a file from the sidebar to start editing
            </p>
          </div>
        </div>
      </div>
    )
  }

  const copyNodeIdTag = async (id: string) => {
    const core = String(id || '').replace(/^node-/, '')
    const tag = `node-${core}`
    try {
      if ((navigator as any)?.clipboard?.writeText) {
        await navigator.clipboard.writeText(tag)
      } else {
        const ta = document.createElement('textarea')
        ta.value = tag
        ta.style.position = 'fixed'
        ta.style.opacity = '0'
        document.body.appendChild(ta)
        ta.focus()
        ta.select()
        try { document.execCommand('copy') } catch {}
        document.body.removeChild(ta)
      }
      toast.success('Copied node ID tag')
    } catch {
      toast.error('Copy failed')
    }
  }

  const displayFileName = isElectron() ? localFileName : currentFile?.name
  const isMarkdownPage = (localFileName || currentFile?.name || '').toLowerCase().endsWith('.md')

  const handleRequestDelete = () => {
    setConfirmState({ open: true })
  }

  const resolveDeletePath = (): string | null => {
    // Electron: use route filePath if present; compute relative to project if possible
    if (isElectron() && filePath) {
      const decoded = (() => { try { return decodeURIComponent(filePath) } catch { return filePath } })()
      if (currentProjectPath) {
        const normProject = currentProjectPath.replace(/\\/g, '/').replace(/\/$/, '')
        const normFile = decoded.replace(/\\/g, '/')
        if (normFile.startsWith(normProject + '/')) {
          return normFile.substring(normProject.length + 1)
        }
      }
      return decoded
    }
    // Electron: fallback to localFilePath if set
    if (isElectron() && localFilePath) {
      if (currentProjectPath) {
        const normProject = currentProjectPath.replace(/\\/g, '/').replace(/\/$/, '')
        const normFile = localFilePath.replace(/\\/g, '/')
        if (normFile.startsWith(normProject + '/')) {
          return normFile.substring(normProject.length + 1)
        }
      }
      return localFilePath
    }
    // Web: prefer API-provided path, else route param, else id
    if (!isElectron() && currentFile && (currentFile as any).path) {
      return (currentFile as any).path as string
    }
    if (!isElectron() && filePath) {
      try {
        return decodeURIComponent(filePath)
      } catch {
        return filePath
      }
    }
    if (!isElectron() && currentFile) {
      return (currentFile.id || '').toString()
    }
    return null
  }

  const handleConfirmDelete = async () => {
    const path = resolveDeletePath()
    console.log('[Editor] Delete requested. Resolved path =', path, {
      isElectron: isElectron(),
      routeFilePath: filePath,
      editorCurrentFile: currentFile,
      localFilePath,
      currentProjectPath,
    })
    if (!path) {
      toast.error('Could not resolve path for deletion.')
      setConfirmState({ open: false })
      return
    }
    try {
      console.log('[Editor] Calling deleteNode with path:', path)
      await deleteNode(path)
      // Notify the file tree to refresh
      window.dispatchEvent(new Event('refresh-file-tree'))
      // Close the deleted file's tab and show the tab that takes its place
      closeFileTab()
    } catch (e) {
      // Error toast handled by store
      console.error('[Editor] deleteNode failed:', e)
    } finally {
      setConfirmState({ open: false })
    }
  }

  return (
    <div className="h-full flex flex-col">
      {/* Editor Header */}
      <div className="flex items-center justify-between px-4 py-2 border-b border-border bg-muted/30">
        <div className="flex items-center gap-2">
          <FileText className="w-4 h-4" />
          <span className="font-medium">{displayFileName || 'Untitled'}</span>
          {isModified && <span className="text-xs text-muted-foreground">(modified)</span>}
        </div>
        
                 <div className="flex items-center gap-2">
            {/* Formatting reference (Pandoc manual) */}
            <button
              onClick={() => window.open('https://pandoc.org/MANUAL.html#pandocs-markdown', '_blank')}
              className="p-1.5 rounded hover:bg-accent"
              title="Formatting guidelines (Pandoc Markdown)"
            >
              <Type className="w-4 h-4" />
            </button>

            {/* Editor user guide in Help view */}
            <button
              onClick={() => openHelp(HELP_DOCS.EDITOR)}
              className="p-1.5 rounded hover:bg-accent"
              title="Open Editor User Guide"
            >
              <HelpCircle className="w-4 h-4" />
            </button>
            {/* Divider after documentation buttons */}
            <div className="mx-2 h-4 w-px bg-border" />

            {/* Create Link */}
            <button
              onClick={() => setCreateLinkOpen(true)}
              className="p-1.5 rounded hover:bg-accent disabled:opacity-50 disabled:cursor-not-allowed"
              title={metadataActionTitle('Create link (Ctrl+Shift+L)')}
              disabled={metadataActionDisabled}
            >
              <LinkIcon className="w-4 h-4" />
            </button>
            {/* Remove Link(s) – adjacent to Create */}
            <button
              onClick={() => setRemoveLinksOpen(true)}
              className="p-1.5 rounded hover:bg-accent disabled:opacity-50 disabled:cursor-not-allowed"
              title={metadataActionTitle('Remove link(s)')}
              disabled={metadataActionDisabled}
            >
              <Unlink className="w-4 h-4" />
            </button>

            {/* See Task */}
            <button
              onClick={() => {
                const current = resolvedNodePathRef.current
                if (current) navigate(`/tasks/${encodeURIComponent(current)}`)
              }}
              className="p-1.5 rounded hover:bg-accent disabled:opacity-50 disabled:cursor-not-allowed"
              title={isNode ? 'See Task' : NOT_A_NODE_TITLE}
              disabled={!isNode}
            >
              <ListTodo className="w-4 h-4" />
            </button>

          
           <button
             onClick={() => setIsPreview(prev => !prev)}
             disabled={! (localFileName || currentFile?.name || '').endsWith('.md') }
             className={`p-1.5 rounded hover:bg-accent disabled:opacity-50 disabled:cursor-not-allowed ${
               isPreview ? 'bg-accent border border-primary' : ''
             }`}
             title="Toggle preview"
           >
             <Eye className="w-4 h-4" />
           </button>

          <button
            onClick={() => setAttachOpen(true)}
            className="p-1.5 rounded hover:bg-accent disabled:opacity-50 disabled:cursor-not-allowed"
            title={metadataActionTitle('Attach files')}
            disabled={metadataActionDisabled}
          >
            <Paperclip className="w-4 h-4" />
          </button>

          <button
            onClick={() => imageInputRef.current?.click()}
            className="p-1.5 rounded hover:bg-accent disabled:opacity-50 disabled:cursor-not-allowed"
            title={isPreview ? 'Insert image (turn off preview first)' : 'Insert image'}
            disabled={isPreview}
          >
            <ImagePlus className="w-4 h-4" />
          </button>
          <input
            ref={imageInputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            data-testid="insert-image-input"
            onChange={(e) => {
              const files = Array.from(e.target.files || [])
              e.target.value = ''
              void insertImagesRef.current(files)
            }}
          />

          {/* Toggle task tracking */}
          <button
            onClick={async () => {
              if (!filePath && !localFilePath) return
              setTrackingBusy(true)
              try {
                // Resolve project-relative node path
                let nodePath: string | null = null
                if (isElectron()) {
                  const abs = localFilePath || (filePath ? decodeURIComponent(filePath) : null)
                  if (!abs) return
                  if (currentProjectPath && abs.replace(/\\/g,'/').startsWith(currentProjectPath.replace(/\\/g,'/') + '/')) {
                    nodePath = abs.replace(/\\/g,'/').slice(currentProjectPath.replace(/\\/g,'/').length + 1)
                  } else {
                    nodePath = abs
                  }
                } else if (currentFile) {
                  nodePath = (currentFile as any).path || currentFile.id
                }
                if (!nodePath) return

                // Ensure nodes are loaded
                let store = useNodeStore.getState()
                if (!store.nodes.get(nodePath)) {
                  try { await store.loadNodes() } catch {}
                  store = useNodeStore.getState()
                }
                const node = store.nodes.get(nodePath)
                if (!node || node.isDirectory) return

                const prevTracked = (node.metadata as any)?.task?.tracked !== false
                const nextTracked = !prevTracked
                const nextTask = { ...(node.metadata as any).task, tracked: nextTracked }
                await store.updateNode(nodePath, { metadata: { task: nextTask } as any })
                toast.success(nextTracked ? 'Tracking as Task' : 'Stopped tracking as Task')

                // If content shown is this file in Electron, refresh editor to reflect frontmatter change
                if (isElectron() && window.electronAPI) {
                  const abs = localFilePath || (filePath ? decodeURIComponent(filePath) : null)
                  if (abs) {
                    try {
                      const latest = await window.electronAPI.readFile(abs)
                      setContent(latest)
                      setIsModified(false)
                    } catch {}
                  }
                }
              } finally {
                setTrackingBusy(false)
              }
            }}
            className={`p-1.5 rounded hover:bg-accent disabled:opacity-50 disabled:cursor-not-allowed ${trackingBusy ? 'opacity-60 pointer-events-none' : ''}`}
            title={metadataActionTitle('Toggle tracking as Task')}
            disabled={metadataActionDisabled}
          >
            <span className="inline-flex items-center gap-1 text-xs">
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                className={`w-4 h-4 ${trackedState ? 'text-green-500' : 'text-muted-foreground/60'}`}
              >
                <path d="M20 6L9 17l-5-5" />
              </svg>
              {trackedState ? 'Task On' : 'Task Off'}
            </span>
          </button>

            <label className="flex items-center gap-1 text-xs border-l pl-2 ml-1 cursor-pointer" title="Hide YAML metadata">
              <input
                type="checkbox"
                className="accent-primary"
                checked={hideMetadata}
                onChange={(e) => setHideMetadata(e.target.checked)}
              />
              Hide Metadata
            </label>

          <button
            onClick={handleSave}
            disabled={!isModified}
            className="p-1.5 rounded hover:bg-accent disabled:opacity-50 disabled:cursor-not-allowed"
            title="Save (Ctrl+S)"
          >
            <Save className="w-4 h-4" />
          </button>
          
          <div className="flex items-center gap-1 border-l pl-2 ml-1">
            <button
              onClick={decreaseFontSize}
              className="p-1.5 rounded hover:bg-accent"
              title="Decrease font size"
              disabled={fontSize <= 10}
            >
              <Minus className="w-4 h-4" />
            </button>
            <span className="text-xs px-1 min-w-[2rem] text-center">{fontSize}</span>
            <button
              onClick={increaseFontSize}
              className="p-1.5 rounded hover:bg-accent"
              title="Increase font size"
              disabled={fontSize >= 32}
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>
          
          <button
            onClick={handleDuplicate}
            className="p-1.5 rounded hover:bg-accent ml-1"
            title="Duplicate file"
            disabled={!displayFileName}
          >
            <Copy className="w-4 h-4" />
          </button>

          <button
            onClick={handleCloseFile}
            className="p-1.5 rounded hover:bg-accent ml-2"
            title="Close file"
          >
            <X className="w-4 h-4" />
          </button>
          {/* Delete Node */}
          <button
            onClick={handleRequestDelete}
            className="p-1.5 rounded hover:bg-accent ml-1"
            title="Delete node"
            disabled={!displayFileName}
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </div>

      {diskConflictText !== undefined && loadedKey && (
        <div
          role="alert"
          className="flex items-center gap-3 px-4 py-2 text-sm border-b bg-amber-50 border-amber-200 text-amber-900 dark:bg-amber-950 dark:border-amber-800 dark:text-amber-100"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
          <span className="flex-1">
            This file changed on disk while you had unsaved edits. Saving will replace the version on disk.
          </span>
          <button
            onClick={reloadFromDisk}
            className="px-2 py-1 rounded border border-amber-300 dark:border-amber-700 hover:bg-amber-100 dark:hover:bg-amber-900"
          >
            Reload from disk
          </button>
          <button
            onClick={() => clearDiskConflict(loadedKey)}
            className="px-2 py-1 rounded hover:bg-amber-100 dark:hover:bg-amber-900"
          >
            Keep my edits
          </button>
        </div>
      )}

      {/* Editor Content */}
      <PanelGroup direction="horizontal" className="flex-1">
        <Panel defaultSize={20} minSize={15} maxSize={30}>
          <EditorSidebar />
        </Panel>
        
        <PanelResizeHandle className="w-1 bg-border hover:bg-primary/20 transition-colors" />
        
        <Panel defaultSize={80}>
          <div className="h-full flex flex-col">
          {isMarkdownPage && (
            <PageDetailsPanel content={content} onChange={handleEditorChange} otherPages={otherPageDetails} />
          )}
          <div className="flex-1 min-h-0">
          {isPreview ? (
            <div
              ref={previewRef}
              className="h-full w-full overflow-auto bg-background p-4"
              dangerouslySetInnerHTML={{ __html: previewHtml }}
              onClick={handlePreviewClick}
            />
          ) : (
            <Editor
            value={hideMetadata ? ((content || '').replace(FRONTMATTER_RE, '')) : content}
            onChange={(value) => {
              if (value === undefined) return
              if (hideMetadata) {
                const header = frontmatterRef.current || ''
                handleEditorChange(header + value)
              } else {
                handleEditorChange(value)
              }
            }}
            language="markdown"
            theme={theme === 'dark' ? 'vs-dark' : 'light'}
            options={{
              fontSize,
              wordWrap: 'on',
              minimap: { enabled: false },
              lineNumbers: 'on',
              scrollBeyondLastLine: false,
              automaticLayout: true,
              tabSize: 2,
                          insertSpaces: true,
                // Ensure Ctrl/Cmd is free for link navigation from first render
                multiCursorModifier: 'alt',
              }}
              onMount={(editorInstance, monaco) => {
                editorRef.current = editorInstance
                monacoRef.current = monaco
                // Remember the cursor/scroll per file and restore it on return (#169)
                try {
                  editorInstance.onDidChangeCursorSelection(() => recordViewState())
                  editorInstance.onDidScrollChange(() => recordViewState())
                } catch { /* editor without these events: no restore */ }
                tryRestoreViewStateRef.current()
                // Avoid Ctrl/Cmd creating multi-cursors so we can use it for link navigation
                try { editorInstance.updateOptions({ multiCursorModifier: 'alt' }) } catch {}
                // Register Monaco-level keybindings to ensure shortcuts work when editor has focus
                try {
                  editorInstance.addAction({
                    id: 'vw-bold',
                    label: 'Bold',
                    keybindings: [(monaco as any).KeyMod.CtrlCmd | (monaco as any).KeyCode.KeyB],
                    run: () => applyWrap('**', '**'),
                  })
                  editorInstance.addAction({
                    id: 'vw-italic',
                    label: 'Italic',
                    keybindings: [(monaco as any).KeyMod.CtrlCmd | (monaco as any).KeyCode.KeyI],
                    run: () => applyWrap('*', '*'),
                  })
                  editorInstance.addAction({
                    id: 'vw-link',
                    label: 'Insert Link',
                    keybindings: [(monaco as any).KeyMod.CtrlCmd | (monaco as any).KeyCode.KeyK],
                    run: () => applyLink(),
                  })
                  editorInstance.addAction({
                    id: 'vw-open-create-link-modal',
                    label: 'Create Link',
                    keybindings: [
                      (monaco as any).KeyMod.CtrlCmd | (monaco as any).KeyMod.Shift | (monaco as any).KeyCode.KeyL,
                    ],
                    run: () => {
                      if (!isNodeRef.current) return
                      if (isModifiedRef.current) { toast.error('Save your changes before creating a link'); return }
                      setCreateLinkOpen(true)
                    },
                  })
                  editorInstance.addAction({
                    id: 'vw-toggle-preview',
                    label: 'Toggle Preview',
                    keybindings: [(monaco as any).KeyMod.CtrlCmd | (monaco as any).KeyCode.KeyP],
                    run: () => setIsPreview((prev) => !prev),
                  })
                  editorInstance.addAction({
                    id: 'vw-go-compiler',
                    label: 'Go to Compiler',
                    keybindings: [
                      (monaco as any).KeyMod.CtrlCmd | (monaco as any).KeyMod.Alt | (monaco as any).KeyCode.KeyC,
                    ],
                    run: () => navigate('/compiler'),
                  })
                } catch {}
                // Decorations for relative markdown links
                const updateLinkDecorations = () => {
                  const ed = editorRef.current
                  const mc = monacoRef.current
                  if (!ed || !mc) return
                  const model = ed.getModel()
                  if (!model) return
                  const newDecs: any[] = []
                  const hrefs: string[] = []
                  const lineCount = model.getLineCount()
                  for (let line = 1; line <= lineCount; line++) {
                    const lineText = model.getLineContent(line)
                    const regex = /\[[^\]]*\]\(([^)]+)\)/g
                    let match: RegExpExecArray | null
                    while ((match = regex.exec(lineText))) {
                      const href = match[1] || ''
                      const lower = href.toLowerCase()
                      if (lower.startsWith('http://') || lower.startsWith('https://') || lower.startsWith('mailto:') || lower.startsWith('#')) {
                        continue
                      }
                      const startColumn = match.index + 1
                      const endColumn = match.index + match[0].length + 1
                      newDecs.push({
                        range: new (mc as any).Range(line, startColumn, line, endColumn),
                        options: {
                          inlineClassName: 'monaco-md-link',
                          hoverMessage: [{ value: 'Ctrl/Cmd+Click to open link' }],
                        },
                      })
                      hrefs.push(href)
                    }
                  }
                  decorationIdsRef.current = ed.deltaDecorations(decorationIdsRef.current, newDecs)
                  decorationHrefMapRef.current.clear()
                  decorationIdsRef.current.forEach((id: string, idx: number) => {
                    const href = hrefs[idx]
                    if (href) decorationHrefMapRef.current.set(id, href)
                  })
                  // Debug: report counts
                  try { console.log('[Editor] Link decorations updated', { decCount: decorationIdsRef.current.length }) } catch {}
                }
                // Initial decorations (may be empty on first mount)
                try { console.log('[Editor] onMount: applying link decorations') } catch {}
                updateLinkDecorations()
                // Expose to external effects
                updateLinkDecorationsRef.current = updateLinkDecorations
                // Re-apply shortly after mount to catch async content set
                setTimeout(() => updateLinkDecorations(), 0)
                setTimeout(() => updateLinkDecorations(), 50)
                const subContent = editorInstance.onDidChangeModelContent(() => updateLinkDecorations())
                const subModel = editorInstance.onDidChangeModel(() => updateLinkDecorations())

                const attachLinkHandler = () => {
                  try { linkMouseHandlerRef.current?.dispose?.() } catch {}
                  linkMouseHandlerRef.current = editorInstance.onMouseDown((e: any) => {
                  const isModifiedClick = e.event.ctrlKey || e.event.metaKey
                  if (!isModifiedClick) return
                  // Fallback: use model to find markdown link under mouse
                  const bx = e?.event?.browserEvent?.clientX
                  const by = e?.event?.browserEvent?.clientY
                  const hoverTarget = (typeof editorInstance.getTargetAtClientPoint === 'function') ? editorInstance.getTargetAtClientPoint(bx, by) : null
                  const pos = hoverTarget?.position || e.target.position || editorInstance.getPosition()
                  const model = editorInstance.getModel()
                  if (!model || !pos) return
                  // Prefer decoration hit-test at position
                  const RangeCtor = (monaco as any).Range
                  const pointRange = new RangeCtor(pos.lineNumber, pos.column, pos.lineNumber, pos.column)
                  const decsAt = model.getDecorationsInRange ? model.getDecorationsInRange(pointRange) : []
                  let foundHref: string | null = null
                  for (const d of decsAt || []) {
                    const href = decorationHrefMapRef.current.get(d.id)
                    if (href) { foundHref = href; break }
                  }
                  // Fallback: regex on the line
                  if (!foundHref) {
                    const lineText = model.getLineContent(pos.lineNumber)
                    const regex = /\[[^\]]*\]\(([^)]+)\)/g
                    let match: RegExpExecArray | null
                    while ((match = regex.exec(lineText))) {
                      const start = match.index
                      const end = regex.lastIndex
                      if (pos.column >= start + 1 && pos.column <= end) {
                        foundHref = match[1]
                        break
                      }
                    }
                  }
                  if (!foundHref) return
                  const lower = foundHref.toLowerCase()
                  if (lower.startsWith('http://') || lower.startsWith('https://') || lower.startsWith('mailto:') || lower.startsWith('#')) {
                    // Pure anchor (#section) in edit mode: scroll in current editor
                    if (foundHref.startsWith('#')) {
                      const anchorName = foundHref.slice(1)
                      scrollToAnchorInEditor(anchorName)
                    }
                    return
                  }
                  e.event.preventDefault()
                  e.event.stopPropagation()
                    const basePath = resolvedNodePathRef.current
                    if (!basePath) return
                  const { path: projectRel, anchor: anchorName } = resolveRelativePath(basePath, foundHref)
                  pendingAnchorRef.current = anchorName
                  navigateToRelRef.current?.(projectRel)
                  })
                }
                attachLinkHandler()
                // Re-attach handler on model changes (some Monaco flows detach listeners)
                editorInstance.onDidChangeModel(() => attachLinkHandler())

                // Paste or drop images: save to uploads/ and insert ![](...) (#178)
                const dom: HTMLElement | null = editorInstance.getDomNode?.() || null
                const imagesIn = (list: FileList | null | undefined) => Array.from(list || []).filter(isImageFile)
                // Paste is caught on window: Monaco handles (and stops) paste before it reaches its DOM node
                const onPaste = (ev: ClipboardEvent) => {
                  if (!dom || !(ev.target instanceof Node) || !dom.contains(ev.target)) return
                  const files = imagesIn(ev.clipboardData?.files)
                  if (files.length === 0) return
                  ev.preventDefault()
                  ev.stopPropagation()
                  void insertImagesRef.current(files.map(f => renamePastedImage(f)))
                }
                // Drop is caught on window too: a real drop from the file manager lands on Monaco's inner
                // elements, and on Linux it can carry only file:// links instead of files
                const container: HTMLElement | null = editorInstance.getContainerDomNode?.() || dom
                const overEditor = (ev: DragEvent) => {
                  if (!container) return false
                  const r = container.getBoundingClientRect()
                  return ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom
                }
                const droppedImagePaths = (dt: DataTransfer | null) => {
                  const list = (dt?.getData('text/uri-list') || '').split(/\r?\n/)
                  return list
                    .map(u => u.trim())
                    .filter(u => u.toLowerCase().startsWith('file://'))
                    .map(u => { try { return decodeURIComponent(new URL(u).pathname) } catch { return '' } })
                    .map(p => (/^\/[a-zA-Z]:\//.test(p) ? p.slice(1) : p)) // file:///C:/x on Windows
                    .filter(p => p && isImageFile(new File([], p.split('/').pop() || '')))
                }
                const onDragOver = (ev: DragEvent) => {
                  if (!overEditor(ev)) return
                  const types = Array.from(ev.dataTransfer?.types || [])
                  if (types.includes('Files') || types.includes('text/uri-list')) {
                    ev.preventDefault()
                    if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy'
                  }
                }
                const onDrop = (ev: DragEvent) => {
                  if (!overEditor(ev)) return
                  const target = editorInstance.getTargetAtClientPoint?.(ev.clientX, ev.clientY)
                  const at = target?.position || null
                  const files = imagesIn(ev.dataTransfer?.files)
                  if (files.length > 0) {
                    ev.preventDefault()
                    ev.stopPropagation()
                    void insertImagesRef.current(files, at)
                    return
                  }
                  // Desktop: read file:// links ourselves
                  const paths = isElectron() && window.electronAPI?.readFileBinary ? droppedImagePaths(ev.dataTransfer) : []
                  if (paths.length === 0) {
                    console.warn('[editor] drop had no image files', Array.from(ev.dataTransfer?.types || []), ev.dataTransfer?.files?.length ?? 0)
                    return
                  }
                  ev.preventDefault()
                  ev.stopPropagation()
                  void (async () => {
                    const read: File[] = []
                    for (const p of paths) {
                      try {
                        const bytes = await window.electronAPI!.readFileBinary(p)
                        const name = p.split('/').pop() || 'image'
                        read.push(new File([bytes as BlobPart], name, { type: mimeForPath(name) }))
                      } catch (err) {
                        console.error('Could not read dropped file', p, err)
                      }
                    }
                    if (read.length === 0) { toast.error("Couldn't read the dropped image"); return }
                    await insertImagesRef.current(read, at)
                  })()
                }
                window.addEventListener('paste', onPaste, true)
                window.addEventListener('dragover', onDragOver, true)
                window.addEventListener('drop', onDrop, true)

                // Thumbnails under image lines
                const disposeThumbs = attachImageThumbnails(editorInstance, {
                  getPagePath: () => resolvedNodePathRef.current,
                  loadFile: async (rel) => {
                    if (isElectron() && window.electronAPI?.readFileBinary) {
                      const root = (useProjectStore.getState().currentProjectPath || '').replace(/\\/g, '/').replace(/\/+$/, '')
                      if (!root) return null
                      const bytes = await window.electronAPI.readFileBinary(`${root}/${rel}`)
                      return new Blob([bytes as BlobPart], { type: mimeForPath(rel) })
                    }
                    const project = useProjectStore.getState().currentProject
                    return project ? editorApi.getRawFile(project.id, rel) : null
                  },
                })

                // Clean up
                editorInstance.onDidDispose(() => {
                  try { window.removeEventListener('paste', onPaste, true) } catch { /* editor gone */ }
                  try { window.removeEventListener('dragover', onDragOver, true) } catch { /* editor gone */ }
                  try { window.removeEventListener('drop', onDrop, true) } catch { /* editor gone */ }
                  try { disposeThumbs() } catch { /* editor gone */ }
                  try { editorInstance.deltaDecorations(decorationIdsRef.current, []) } catch {}
                  try { linkMouseHandlerRef.current?.dispose?.() } catch {}
                  try { subContent?.dispose?.() } catch {}
                  try { subModel?.dispose?.() } catch {}
                })
              }}
            />
          )}
          </div>
          </div>
        </Panel>
      </PanelGroup>
      {/* Linked nodes list */}
      <div className="border-t border-border px-4 py-2 bg-muted/40">
        <button
          className="flex items-center gap-1 text-xs hover:underline"
          onClick={() => setLinksExpanded(v => { const next = !v; try { localStorage.setItem(STORAGE_KEYS.EDITOR_LINKS_EXPANDED, String(next)) } catch {}; return next })}
        >
          {linksExpanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
          Links ({linkedNodes.length})
        </button>
        {linksExpanded && linkedNodes.length > 0 && (
          <ul className="mt-2 space-y-2">
            {linkedNodes.map((ln) => (
              <li key={ln.path} className="flex items-center justify-between border border-border rounded px-2 py-1 bg-background">
                <div className="flex-1 flex items-center gap-2 min-w-0">
                  <button
                    className="text-xs text-primary hover:underline inline-flex items-center gap-1 min-w-0 truncate"
                    onClick={() => openEditorForPath(ln.path)}
                    title={ln.path}
                  >
                    <LinkIcon className="w-3 h-3" />
                    {ln.title}
                  </button>
                  {ln.id && (
                    <button
                      className="text-[10px] px-1.5 py-0.5 rounded border border-border hover:bg-accent text-muted-foreground whitespace-nowrap"
                      onClick={() => copyNodeIdTag(ln.id)}
                      title={`Copy node ID tag (${String(ln.id).replace(/^node-/, '')})`}
                    >
                      {String(ln.id).replace(/^node-/, '')}
                    </button>
                  )}
                </div>
                <div className="ml-2 flex items-center gap-1">
                  <button
                    className="text-[10px] px-1.5 py-0.5 rounded border border-border hover:bg-accent"
                    onClick={() => navigate(`/tasks/${encodeURIComponent(ln.path)}`)}
                    title="Open Task"
                  >Open Task</button>
                  <button
                    className="text-[10px] px-1.5 py-0.5 rounded border border-border hover:bg-accent"
                    onClick={() => navigate(`/graph?focus=${encodeURIComponent(ln.path)}`)}
                    title="Open Graph"
                  >Open Graph</button>
                  <button
                    className="text-[10px] px-1.5 py-0.5 rounded border border-border hover:bg-accent text-destructive disabled:opacity-50 disabled:cursor-not-allowed"
                    onClick={() => { setRemoveLinkTarget(ln.path); setRemoveLinkOpen(true) }}
                    title={metadataActionTitle('Remove Link')}
                    disabled={metadataActionDisabled}
                  >Remove</button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {linksExpanded && linkedNodes.length === 0 && (
          <div className="text-xs text-muted-foreground mt-2">{isNode ? 'No links' : NOT_A_NODE_TITLE}</div>
        )}
      </div>
      {/* Attached files list (#87): visible even when metadata is hidden */}
      <div className="border-t border-border px-4 py-2 bg-muted/40">
        <button
          className="flex items-center gap-1 text-xs hover:underline"
          onClick={() => setAttachmentsExpanded(v => { const next = !v; try { localStorage.setItem(STORAGE_KEYS.EDITOR_ATTACHMENTS_EXPANDED, String(next)) } catch { /* localStorage unavailable */ }; return next })}
        >
          {attachmentsExpanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
          Attachments ({attachedFiles.length})
        </button>
        {attachmentsExpanded && attachedFiles.length > 0 && (
          <ul className="mt-2 space-y-2">
            {attachedFiles.map((file) => {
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
                    <button
                      className="text-[10px] px-1.5 py-0.5 rounded border border-border hover:bg-accent disabled:opacity-50 disabled:cursor-not-allowed"
                      onClick={() => openAttachedFile(file)}
                      title={diskTitle('Open File')}
                      disabled={diskDisabled}
                    >Open File</button>
                    <button
                      className="text-[10px] px-1.5 py-0.5 rounded border border-border hover:bg-accent disabled:opacity-50 disabled:cursor-not-allowed"
                      onClick={() => showAttachedFileInFolder(file)}
                      title={diskTitle('Show in Folder')}
                      disabled={diskDisabled}
                    >Show in Folder</button>
                    </>}
                    <button
                      className="text-[10px] px-1.5 py-0.5 rounded border border-border hover:bg-accent disabled:opacity-50 disabled:cursor-not-allowed"
                      onClick={() => setUnattachTarget(file)}
                      title={metadataActionTitle('Unattach (keeps the file)')}
                      disabled={metadataActionDisabled}
                    >Unattach</button>
                    {onDisk && <button
                      className="text-[10px] px-1.5 py-0.5 rounded border border-border hover:bg-accent text-destructive disabled:opacity-50 disabled:cursor-not-allowed"
                      onClick={() => {
                        const others = findNodesReferencingFile(file.path, useNodeStore.getState().nodes.values(), resolvedNodePath || undefined)
                        setDeleteFileTarget({ file, others })
                      }}
                      title={isModified || !isNode ? metadataActionTitle('') : diskTitle('Delete File from disk')}
                      disabled={metadataActionDisabled || diskDisabled}
                    >Delete File</button>}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
        {attachmentsExpanded && attachedFiles.length === 0 && (
          <div className="text-xs text-muted-foreground mt-2">{isNode ? 'No attached files' : NOT_A_NODE_TITLE}</div>
        )}
      </div>
      {createLinkOpen && isNode && resolvedNodePath && (
        <SharedCreateLinkModal
          currentNodePath={resolvedNodePath}
          onClose={() => setCreateLinkOpen(false)}
          onLinkCreated={() => {
            try { useNodeStore.getState().loadNodes() } catch {}
            setLinksExpanded(true)
            try { localStorage.setItem(STORAGE_KEYS.EDITOR_LINKS_EXPANDED, 'true') } catch {}
            // Refresh current editor content to show updated frontmatter
            refreshCurrentEditorContent()
          }}
        />
      )}
      {/* Confirm Delete Dialog */}
      <ConfirmDialog
      isOpen={confirmState.open}
      title="Delete node"
      message={`Are you sure you want to delete "${displayFileName || 'this file'}"? This action cannot be undone.`}
      confirmLabel="Delete"
      cancelLabel="Cancel"
      onConfirm={handleConfirmDelete}
      onCancel={() => setConfirmState({ open: false })}
      />

      {/* Unsaved changes confirm before navigation */}
      <ConfirmDialog
        isOpen={navConfirmOpen}
        title="Unsaved changes"
        message="You have unsaved changes. Do you want to proceed without saving?"
        confirmLabel="Proceed"
        cancelLabel="Cancel"
        onConfirm={() => {
          setNavConfirmOpen(false)
          if (navTargetPath) {
            openEditorForPath(navTargetPath)
            setNavTargetPath(null)
          }
        }}
        onCancel={() => {
          setNavConfirmOpen(false)
          setNavTargetPath(null)
        }}
      />

      {/* Remove link confirmation */}
      <ConfirmDialog
        isOpen={removeLinkOpen}
        title="Remove link"
        message="Are you sure you want to remove this link?"
        confirmLabel="Remove"
        cancelLabel="Cancel"
        onConfirm={async () => {
          setRemoveLinkOpen(false)
          try {
            const store = useNodeStore.getState()
            const current = resolvedNodePathRef.current
            const target = removeLinkTarget
            setRemoveLinkTarget(null)
            if (!current || !target) return
            await store.removeSoftLink(current, target)
            try { await store.loadNodes() } catch {}
            setLinksExpanded(true)
            // Refresh editor content to reflect updated metadata
            await refreshCurrentEditorContent()
          } catch {}
        }}
        onCancel={() => { setRemoveLinkOpen(false); setRemoveLinkTarget(null) }}
      />

      {/* Bulk remove links dialog */}
      <RemoveLinksModal
        isOpen={removeLinksOpen}
        linkedNodes={linkedNodes.map(ln => ({ path: ln.path, title: ln.title }))}
        onClose={() => setRemoveLinksOpen(false)}
        onRemoveSelected={async (paths) => {
          try {
            const store = useNodeStore.getState()
            const current = resolvedNodePathRef.current
            if (!current) return
            for (const p of paths) {
              await store.removeSoftLink(current, p)
            }
            try { await store.loadNodes() } catch {}
            setLinksExpanded(true)
            await refreshCurrentEditorContent()
          } finally {
            setRemoveLinksOpen(false)
          }
        }}
      />

      {/* Unattach file confirmation */}
      <ConfirmDialog
        isOpen={!!unattachTarget}
        title="Unattach file"
        message={`Remove "${unattachTarget?.originalName || unattachTarget?.name || 'this file'}" from this node? The file stays in the uploads folder.`}
        confirmLabel="Unattach"
        onConfirm={async () => {
          const file = unattachTarget
          const current = resolvedNodePathRef.current
          setUnattachTarget(null)
          if (!file || !current) return
          try {
            await unattachFileFromNode(current, file)
            try { await useNodeStore.getState().loadNodes() } catch { /* list refreshes on the next load */ }
            await refreshCurrentEditorContent()
            toast.success('File unattached')
          } catch (err) {
            console.error('Unattach file failed', err)
            toast.error('Failed to unattach file')
          }
        }}
        onCancel={() => setUnattachTarget(null)}
      />

      {/* Delete attached file confirmation */}
      <ConfirmDialog
        isOpen={!!deleteFileTarget}
        title="Delete file"
        message={
          `Delete "${deleteFileTarget?.file.originalName || deleteFileTarget?.file.name || 'this file'}" from disk? This can't be undone.` +
          (deleteFileTarget?.others.length ? ' It is also attached to the nodes below, and will be removed from them too.' : '')
        }
        items={deleteFileTarget?.others.map((p) => {
          const n = useNodeStore.getState().nodes.get(p)
          return { label: n?.metadata?.title || n?.name || p, subLabel: p }
        })}
        confirmLabel="Delete"
        onConfirm={async () => {
          const target = deleteFileTarget
          const current = resolvedNodePathRef.current
          setDeleteFileTarget(null)
          if (!target || !current) return
          try {
            await deleteAttachedFile(current, target.file)
            try { await useNodeStore.getState().loadNodes() } catch { /* list refreshes on the next load */ }
            await refreshCurrentEditorContent()
            toast.success('File deleted')
          } catch (err) {
            console.error('Delete attached file failed', err)
            toast.error('Failed to delete file. If it no longer exists, use Unattach instead.')
          }
        }}
        onCancel={() => setDeleteFileTarget(null)}
      />

      {/* Hidden file input for attachments */}
      <input
        id="editor-attach-input"
        type="file"
        multiple
        style={{ display: 'none' }}
        onChange={async (e) => {
          const files = e.target.files
          if (!files) return
          try {
            // Determine the node path in project-relative form
            let nodePath: string | null = null
            if (isElectron() && filePath) {
              const decoded = (() => { try { return decodeURIComponent(filePath) } catch { return filePath } })()
              if (currentProjectPath) {
                const normProject = currentProjectPath.replace(/\\/g, '/').replace(/\/$/, '')
                const normFile = decoded.replace(/\\/g, '/')
                if (normFile.startsWith(normProject + '/')) {
                  nodePath = normFile.substring(normProject.length + 1)
                } else {
                  nodePath = decoded
                }
              } else {
                nodePath = decoded
              }
            } else if (!isElectron() && currentFile) {
              nodePath = (currentFile as any).path || currentFile.id
            }
            if (!nodePath) return

            // Ensure the node is present in the store (Editor may open before nodes are loaded)
            let store = useNodeStore.getState()
            if (!store.nodes.get(nodePath)) {
              try { await store.loadNodes() } catch {}
              // Re-read fresh state after async load
              store = useNodeStore.getState()
            }
            if (!store.nodes.get(nodePath)) {
              toast.error('This file is not a Node (or nodes not loaded). Open a node under nodes/ to attach files.')
              return
            }

            await attachFilesToNode(nodePath, files)
            toast.success('Files attached')

            // Refresh Editor content so updated frontmatter is visible immediately
            if (isElectron() && window.electronAPI) {
              try {
                // Prefer the already-known absolute localFilePath if available
                let absolute: string | null = localFilePath
                if (!absolute && filePath) {
                  const decoded = (() => { try { return decodeURIComponent(filePath) } catch { return filePath } })()
                  absolute = decoded
                }
                if (absolute) {
                  const latest = await window.electronAPI.readFile(absolute)
                  setContent(latest)
                  setIsModified(false)
                }
              } catch (e) {
                console.warn('Failed to refresh editor content after attachments:', e)
              }
            }
          } catch (err) {
            console.error('Attach files failed', err)
            toast.error('Failed to attach files')
          } finally {
            const input = document.getElementById('editor-attach-input') as HTMLInputElement | null
            if (input) input.value = ''
          }
        }}
      />
    </div>
  )
}

export default EditorView 