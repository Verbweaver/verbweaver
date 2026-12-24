import { useEffect, useState, useCallback, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { ChevronRight, ChevronDown, FileText, Folder, Plus, FolderPlus, GripVertical, RefreshCcw, Upload, FolderOpen, LayoutTemplate, Search, X as CloseIcon, Pencil } from 'lucide-react'
import { useProjectStore } from '../../store/projectStore'
import { editorApi } from '../../api/editorApi'
import { TemplateSelectionDialog } from '../TemplateSelectionDialog'
import { FolderCreateDialog } from '../FolderCreateDialog'
import { templatesApi } from '../../api/templates'
import { createNodeFromTemplateDesktop } from '../../api/desktop-templates'
import { apiClient } from '../../api/client'
import clsx from 'clsx'
import FileCreateDialog from './FileCreateDialog'
import { PromptDialog } from '../PromptDialog'
import CreateTemplateDialog from '../templates/CreateTemplateDialog'
import { createProjectFile, errorMessage } from '../../api/projectFiles'
import { TemplateKind, templateKindForFolder } from '../../utils/createTemplate'
import toast from 'react-hot-toast'
import { useTabStore } from '../../store/tabStore'
import { useNodeStore } from '../../store/nodeStore'
import { isElectron } from '@verbweaver/shared'
import { TreeNode, fromApiTree, toggleInSet } from '../../utils/fileTree'

type FileNode = TreeNode

const isInNodes = (folder: string) => folder === 'nodes' || folder.startsWith('nodes/')

/** Where new files go when this file is selected: its own folder, or nodes/ for one outside any folder. */
const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/'))) || 'nodes'

const hasFolder = (nodes: FileNode[], path: string): boolean =>
  nodes.some(n => n.type === 'directory' && (n.path === path || (path.startsWith(`${n.path}/`) && hasFolder(n.children || [], path))))

interface EditorSidebarProps {
  /** Hide everything that changes files (move, rename, upload, create): the Viewer (#189) */
  readOnly?: boolean
  /** Called instead of opening the file in an Editor tab. Gets the project-relative path. */
  onOpenFile?: (path: string, name: string) => void
  /** Project-relative path of the open file, to highlight it */
  activePath?: string | null
  /** Project-relative path of the Editor's open file. It becomes the selection, so + creates beside it. */
  openPath?: string | null
  /** Folders to start with open (e.g. the Viewer tab's saved ones) */
  initialExpandedDirs?: string[]
  /** Called when folders are opened or closed */
  onExpandedDirsChange?: (dirs: string[]) => void
}

function EditorSidebar({ readOnly = false, onOpenFile, activePath, openPath, initialExpandedDirs, onExpandedDirsChange }: EditorSidebarProps = {}) {
  const navigate = useNavigate()
  const { currentProject, currentProjectPath } = useProjectStore()
  const [fileTree, setFileTree] = useState<FileNode[]>([])
  const fileTreeRef = useRef<FileNode[]>([])
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => new Set(initialExpandedDirs ?? []))
  // For refreshes started from listeners and after a new file, which would otherwise see old folders
  const expandedDirsRef = useRef(expandedDirs)
  useEffect(() => { expandedDirsRef.current = expandedDirs }, [expandedDirs])
  const onExpandedDirsChangeRef = useRef(onExpandedDirsChange)
  useEffect(() => { onExpandedDirsChangeRef.current = onExpandedDirsChange })
  useEffect(() => { onExpandedDirsChangeRef.current?.(Array.from(expandedDirs)) }, [expandedDirs])
  const [isLoading, setIsLoading] = useState(true)
  const [showCreateDialog, setShowCreateDialog] = useState(false)
  const [showTemplateDialog, setShowTemplateDialog] = useState(false)
  // The kind of template being created, while its window is open
  const [templateToCreate, setTemplateToCreate] = useState<{ kind: TemplateKind; format?: string } | null>(null)
  const [showFolderDialog, setShowFolderDialog] = useState(false)
  const [selectedFolder, setSelectedFolder] = useState<string>('nodes') // Track selected folder
  const [selectedNode, setSelectedNode] = useState<FileNode | null>(null) // Track selected file or folder
  const [draggedNode, setDraggedNode] = useState<FileNode | null>(null)
  const [dragOverNode, setDragOverNode] = useState<string | null>(null)
  const { openFileInTab, retargetEditorTabs, findEditorTab } = useTabStore.getState()
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findRegex, setFindRegex] = useState(false)
  const [findCase, setFindCase] = useState(false)
  const [findResults, setFindResults] = useState<Map<string, number>>(new Map())
  const [isSearching, setIsSearching] = useState(false)
  const findInputRef = useRef<HTMLInputElement | null>(null)
  const [renameOpen, setRenameOpen] = useState(false)
  const [renameTarget, setRenameTarget] = useState<FileNode | null>(null)

  useEffect(() => {
    if (currentProject) {
      loadFileTree()
    }
  }, [currentProject, currentProjectPath])

  // Select the open file, also after switching tabs or when the list is shown again
  useEffect(() => {
    if (!openPath) return
    setSelectedNode({ id: openPath, name: openPath.split('/').pop() || openPath, path: openPath, type: 'file' })
    setSelectedFolder(folderOf(openPath))
  }, [openPath])

  // Live refresh (#172): files added, removed or renamed outside the app show up in the list
  const lastExternalChange = useNodeStore(s => s.lastExternalChange)
  useEffect(() => {
    if (lastExternalChange && currentProject) loadFileTree({ background: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastExternalChange])

  // Keep a ref of latest tree for async preloading
  useEffect(() => {
    fileTreeRef.current = fileTree
  }, [fileTree])

  // Listen for external refresh events (e.g., after deletion from Editor)
  useEffect(() => {
    const handleRefresh = () => {
      loadFileTree()
    }
    window.addEventListener('refresh-file-tree', handleRefresh as EventListener)
    return () => window.removeEventListener('refresh-file-tree', handleRefresh as EventListener)
  }, [])

  // `background` refreshes in place without the loading placeholder (used by live refresh)
  const loadFileTree = async (opts?: { background?: boolean }) => {
    if (!currentProject) return
    
    if (opts?.background !== true) setIsLoading(true)
    try {
      if (isElectron() && currentProjectPath && window.electronAPI) {
        // For Electron, read the actual project structure
        const rootItems = await window.electronAPI.readDirectory(currentProjectPath)
        
        // Convert to FileNode format and filter for relevant directories/files
        const tree: FileNode[] = rootItems
          .filter(item => {
            // Skip .gitkeep files as they are not actual nodes
            if (item.name === '.gitkeep') return false
            
            // Show specific directories (including uploads) and markdown files at the root of the project
            if (item.type === 'directory') {
              return ['nodes', 'docs', 'templates', 'uploads'].includes(item.name)
            }
            return item.name.endsWith('.md') // Also show root markdown files (like README.md)
          })
          .map(item => ({
            id: item.path,
            name: item.name,
            path: item.name, // Use relative path from project root
            type: item.type,
            children: item.type === 'directory' ? [] : undefined,
            loaded: false
          }))
          .sort((a, b) => {
            // Directories first, then files
            if (a.type !== b.type) {
              return a.type === 'directory' ? -1 : 1
            }
            return a.name.localeCompare(b.name)
          })
        
        // Read the open folders before showing the new tree, so a refresh (e.g. the live refresh
        // after every save) doesn't empty them and fill them back in one by one (#182). While Find
        // is open, read every folder, so the folders holding matches can be opened.
        const fillOpenFolders = async (nodes: FileNode[]): Promise<FileNode[]> => Promise.all(nodes.map(async (n) => {
          if (n.type !== 'directory' || (!findOpen && !expandedDirsRef.current.has(n.path))) return n
          try {
            return { ...n, children: await fillOpenFolders(await readChildren(n.path)), loaded: true }
          } catch (error) {
            console.error('Failed to load directory contents:', error)
            return n
          }
        }))
        setFileTree(await fillOpenFolders(tree))
      } else {
        // For web version, use the API
        const apiTree = await editorApi.getFileTree(currentProject.id)
        setFileTree(fromApiTree(apiTree))
      }
    } catch (error) {
      console.error('Failed to load file tree:', error)
      // Set empty tree on error
      setFileTree([])
    } finally {
      setIsLoading(false)
    }
  }

  // Opening Find reads every folder on desktop (the web tree is always complete), so matches in
  // any folder can be shown. The same project files are listed either way.
  useEffect(() => {
    if (findOpen && currentProject && isElectron()) loadFileTree({ background: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findOpen, currentProject])

  // Debounced search in backend (web) or simple read in Electron using backend as well for consistency
  useEffect(() => {
    let cancelled = false
    const doSearch = async () => {
      if (!currentProject || !findOpen) return
      const q = findQuery
      if (!q) {
        setFindResults(new Map())
        return
      }
      setIsSearching(true)
      try {
        // Always use backend API; it respects .gitignore and skips binaries
        const data = await editorApi.searchFiles(String(currentProject.id), {
          query: q,
          regex: findRegex,
          caseSensitive: findCase,
        })
        if (cancelled) return
        const map = new Map<string, number>()
        for (const item of data.results || []) {
          map.set(item.path, item.count || 0)
        }
        setFindResults(map)
        // Auto-expand only ancestors of matched files; collapse unrelated
        const next = new Set<string>()
        if (map.size > 0) {
          for (const relPath of map.keys()) {
            const parts = relPath.split('/')
            let acc = ''
            for (let i = 0; i < parts.length - 1; i++) {
              acc = acc ? `${acc}/${parts[i]}` : parts[i]
              next.add(acc)
            }
          }
        } else {
          // Fallback: expand ancestors of filename matches so users see immediate feedback
          const test = (name: string) => {
            try {
              if (findRegex) {
                const flags = findCase ? '' : 'i'
                const re = new RegExp(q, flags)
                return re.test(name)
              }
              const hay = findCase ? name : name.toLowerCase()
              const needle = findCase ? q : q.toLowerCase()
              return hay.includes(needle)
            } catch {
              return false
            }
          }
          // DFS over current tree
          const visit = (node: FileNode, ancestors: string[]) => {
            const isNameMatch = test(node.name)
            const isFile = node.type === 'file'
            if (isNameMatch && isFile) {
              for (const a of ancestors) next.add(a)
            }
            if (node.children && node.children.length > 0) {
              for (const child of node.children) {
                visit(child, node.type === 'directory' ? [...ancestors, node.path] : ancestors)
              }
            }
          }
          for (const root of fileTree) visit(root, [])
        }
        setExpandedDirs(next)
      } catch (e) {
        console.error('Search failed', e)
      } finally {
        if (!cancelled) setIsSearching(false)
      }
    }

    const handle = setTimeout(doSearch, 300)
    return () => {
      cancelled = true
      clearTimeout(handle)
    }
  }, [currentProject, findOpen, findQuery, findRegex, findCase, fileTree])

  // Focus input when opening find
  useEffect(() => {
    if (findOpen) {
      setTimeout(() => findInputRef.current?.focus(), 0)
    }
  }, [findOpen])

  /** A folder's entries as tree nodes (desktop). */
  const readChildren = async (dirPath: string): Promise<FileNode[]> => {
    if (!window.electronAPI || !currentProjectPath) return []
    // Don't concatenate if the path is already absolute
    const absolutePath = dirPath.startsWith(currentProjectPath)
      ? dirPath
      : `${currentProjectPath}/${dirPath}`
    const items = await window.electronAPI.readDirectory(absolutePath)
    return items
          .filter(item => {
            // Skip .gitkeep files as they are not actual nodes
            if (item.name === '.gitkeep') return false
            
            // Show all directories and markdown files and also non-markdown under uploads
            if (item.type === 'directory') return true
            if (dirPath.startsWith('uploads')) return true
            return item.name.endsWith('.md')
          })
        .map(item => ({
          id: `${dirPath}/${item.name}`,
          name: item.name,
          path: `${dirPath}/${item.name}`, // Use relative path
          type: item.type,
          children: item.type === 'directory' ? [] : undefined,
          loaded: false
        }))
        .sort((a, b) => {
          // Directories first, then files
          if (a.type !== b.type) {
            return a.type === 'directory' ? -1 : 1
          }
          return a.name.localeCompare(b.name)
        })
  }

  const loadDirectoryContents = async (node: FileNode) => {
    if (!isElectron() || !window.electronAPI || node.loaded || !currentProjectPath) return

    try {
      const children = await readChildren(node.path)

      // Update the file tree
      setFileTree(prevTree => {
        const updateNode = (nodes: FileNode[]): FileNode[] => {
          return nodes.map(n => {
            if (n.path === node.path) {
              return { ...n, children, loaded: true }
            }
            if (n.children) {
              return { ...n, children: updateNode(n.children) }
            }
            return n
          })
        }
        return updateNode(prevTree)
      })
    } catch (error) {
      console.error('Failed to load directory contents:', error)
    }
  }

  const toggleDirectory = async (node: FileNode) => {
    const isExpanded = expandedDirs.has(node.path)
    
    if (!isExpanded && !node.loaded) {
      // Load directory contents if not already loaded
      await loadDirectoryContents(node)
    }
    
    setExpandedDirs(prev => toggleInSet(prev, node.path))
  }

  // After a desktop move/rename: retarget open editor tabs, refresh Graph/Tasks data, and describe what changed.
  const afterDesktopMove = async (
    oldPath: string,
    newPath: string,
    result: { titleUpdated?: boolean; linksUpdated?: number } | undefined
  ): Promise<string> => {
    const toAbs = (p: string) => (currentProjectPath && !p.startsWith(currentProjectPath) ? `${currentProjectPath}/${p}` : p)
    const oldAbs = toAbs(oldPath)
    const newAbs = toAbs(newPath)
    const hadUnsavedEdits = !!findEditorTab(oldAbs)?.metadata?.isModified
    const activeNewPath = retargetEditorTabs(oldAbs, newAbs)
    if (activeNewPath) navigate(activeNewPath)
    try { (await import('../../store/nodeStore')).useNodeStore.getState().loadNodes() } catch {}
    if (result?.titleUpdated && hadUnsavedEdits) {
      toast('This file has unsaved edits that still contain the old title. Saving will keep the old title.', { icon: '⚠️' })
    }
    const extras: string[] = []
    if (result?.titleUpdated) extras.push('title')
    if (result?.linksUpdated) extras.push(`links in ${result.linksUpdated} file${result.linksUpdated === 1 ? '' : 's'}`)
    return extras.length ? ` (updated ${extras.join(' and ')})` : ''
  }

  const handleFileClick = (node: FileNode) => {
    if (node.type === 'file') {
      setSelectedNode(node)
      setSelectedFolder(folderOf(node.path))
      if (onOpenFile) { onOpenFile(node.path, node.name); return }
      // Create or switch to editor tab (paths become absolute on desktop)
      navigate(openFileInTab(node.path, node.name))
    } else {
      // Only select it (relative path): the arrow or a double-click opens and closes folders (#248)
      setSelectedFolder(node.path)
      setSelectedNode(node)
    }
  }

  // Show a new file in the list and open it
  const showNewFile = async (path: string) => {
    const name = path.split('/').pop() || path
    const parts = path.split('/').slice(0, -1)
    const open = new Set(expandedDirsRef.current)
    parts.forEach((_, i) => open.add(parts.slice(0, i + 1).join('/')))
    expandedDirsRef.current = open
    setExpandedDirs(open)
    setSelectedNode({ id: path, name, path, type: 'file' })
    await loadFileTree({ background: true })
    if (path.startsWith('nodes/')) void useNodeStore.getState().loadNodes()
    navigate(openFileInTab(path, name))
  }

  // The folder new files go in: the selected one, or nodes/ if it has since been moved or deleted
  const targetFolder = async (): Promise<string> => {
    const exists = isElectron() && window.electronAPI
      ? await window.electronAPI.pathExists(`${currentProjectPath}/${selectedFolder}`)
      : hasFolder(fileTreeRef.current, selectedFolder)
    if (exists) return selectedFolder
    setSelectedFolder('nodes')
    return 'nodes'
  }

  // The + button makes what belongs in the selected folder (#236)
  const handleCreateHere = async () => {
    const folder = await targetFolder()
    const template = templateKindForFolder(folder)
    if (template) setTemplateToCreate(template)
    else if (isInNodes(folder)) setShowTemplateDialog(true)
    else setShowCreateDialog(true)
  }

  const handleCreateFile = async (fileName: string) => {
    let path: string
    try {
      path = await createProjectFile(`${selectedFolder}/${fileName}`, '')
    } catch (error) {
      console.error('Failed to create file:', error)
      throw new Error(errorMessage(error, 'Failed to create file'))
    }
    toast.success('Blank file created')
    await showNewFile(path)
  }

  const handleCreateFolder = async (folderName: string) => {
    if (!folderName || !currentProject) return
    
    try {
      if (isElectron() && currentProjectPath && window.electronAPI) {
        // In Electron mode, create a folder by creating a hidden file inside it
        const dummyFilePath = `${currentProjectPath}/${selectedFolder}/${folderName}/.gitkeep`
        await window.electronAPI.writeFile(dummyFilePath, '')
        
        // Reload the file tree
        await loadFileTree()
        toast.success('Folder created')
      } else if (!isElectron() && currentProject.id) {
        // Web mode - use API
        await apiClient.post(`/projects/${currentProject.id}/folders`, {
          parent_path: selectedFolder,
          folder_name: folderName
        })
        
        // Reload the file tree
        await loadFileTree()
        toast.success('Folder created')
      }
    } catch (error) {
      console.error('Failed to create folder:', error)
      toast.error('Failed to create folder')
    }
  }

  const handleTemplateSelected = async (templatePath: string, nodeName: string, parentPath: string) => {
    if (!currentProject) return
    
    const targetParentPath = parentPath || selectedFolder || 'nodes'
    const metadataForNewNode: Record<string, any> = {}
    
    try {
      let created: string
      if (templatePath === '__EMPTY__') {
        created = await createProjectFile(`${targetParentPath}/${nodeName.endsWith('.md') ? nodeName : nodeName + '.md'}`, '')
      } else if (window.electronAPI && currentProjectPath) {
        // Desktop path: use IPC helper
        created = (await createNodeFromTemplateDesktop(
          templatePath,
          nodeName,
          targetParentPath,
          metadataForNewNode
        )).id
      } else if (!window.electronAPI && currentProject?.id) {
        // Web path: convert template path to name
        const templateName = templatePath
          .replace(/^templates\//, '')
          .replace(/\.md$/, '')
        created = (await templatesApi.createNodeFromTemplate(currentProject.id.toString(), {
          template_name: templateName,
          node_name: nodeName,
          parent_path: targetParentPath,
          initial_metadata: metadataForNewNode,
        })).path
      } else {
        toast.error('Project context not available for creating node')
        return
      }
      toast.success(templatePath === '__EMPTY__' ? 'Blank file created' : 'Node created from template')
      await showNewFile(created)
    } catch (error: any) {
      console.error('Failed to create node from template:', error)
      toast.error(errorMessage(error, 'Failed to create node'))
    }
  }

  const handleDragStart = useCallback((e: React.DragEvent, node: FileNode) => {
    setDraggedNode(node)
    e.dataTransfer.effectAllowed = 'move'
  }, [])

  const handleDragOver = useCallback((e: React.DragEvent, node: FileNode) => {
    e.preventDefault()
    if (node.type === 'directory' && draggedNode && node.path !== draggedNode.path) {
      e.dataTransfer.dropEffect = 'move'
      setDragOverNode(node.path)
    }
  }, [draggedNode])

  const handleDragLeave = useCallback(() => {
    setDragOverNode(null)
  }, [])

  const handleDrop = useCallback(async (e: React.DragEvent, targetNode: FileNode) => {
    e.preventDefault()
    setDragOverNode(null)

    if (!draggedNode || targetNode.type !== 'directory' || targetNode.path === draggedNode.path) {
      return
    }

    // Check if we're trying to move a folder into its own child
    if (draggedNode.type === 'directory' && targetNode.path.startsWith(draggedNode.path + '/')) {
      toast.error('Cannot move a folder into its own subfolder')
      return
    }

    try {
      if (isElectron() && window.electronAPI && currentProjectPath) {
        // Calculate new path
        const oldPath = draggedNode.path
        const newPath = `${targetNode.path}/${draggedNode.name}`
        
        // Move the file/folder using the new IPC handler
        const result = await window.electronAPI.moveFile(oldPath, newPath)
        const suffix = await afterDesktopMove(oldPath, newPath, result)
        
        await loadFileTree()
        toast.success(`Moved ${draggedNode.name} to ${targetNode.name}${suffix}`)
      } else if (!isElectron() && currentProject) {
        // For web version, use API to move the file
        const oldPath = draggedNode.path
        const newPath = `${targetNode.path}/${draggedNode.name}`
        
        await apiClient.post(`/projects/${currentProject.id}/move`, {
          old_path: oldPath,
          new_path: newPath
        })
        
        await loadFileTree()
        toast.success(`Moved ${draggedNode.name} to ${targetNode.name}`)
      }
    } catch (error) {
      console.error('Failed to move file:', error)
      toast.error('Failed to move file')
    } finally {
      setDraggedNode(null)
    }
  }, [draggedNode, currentProject, currentProjectPath, loadFileTree, afterDesktopMove])

  const highlightName = (name: string): JSX.Element => {
    const q = findQuery
    if (!findOpen || !q) return <>{name}</>
    try {
      if (findRegex) {
        const flags = findCase ? 'g' : 'gi'
        const re = new RegExp(q, flags)
        const parts: Array<string | JSX.Element> = []
        let lastIndex = 0
        let m: RegExpExecArray | null
        while ((m = re.exec(name)) !== null) {
          if (m.index > lastIndex) parts.push(name.slice(lastIndex, m.index))
          parts.push(<span className="bg-yellow-200 dark:bg-yellow-700/60" key={m.index}>{name.slice(m.index, re.lastIndex)}</span>)
          lastIndex = re.lastIndex
          if (m.index === re.lastIndex) re.lastIndex++
        }
        if (lastIndex < name.length) parts.push(name.slice(lastIndex))
        return <>{parts}</>
      } else {
        const hay = findCase ? name : name.toLowerCase()
        const needle = findCase ? q : q.toLowerCase()
        const idx = hay.indexOf(needle)
        if (idx === -1) return <>{name}</>
        return <>
          {name.slice(0, idx)}
          <span className="bg-yellow-200 dark:bg-yellow-700/60">{name.slice(idx, idx + needle.length)}</span>
          {name.slice(idx + needle.length)}
        </>
      }
    } catch {
      return <>{name}</>
    }
  }

  const renderNode = (node: FileNode, depth: number = 0) => {
    const isExpanded = expandedDirs.has(node.path)
    const isSelected = (activePath !== undefined && node.type === 'file')
      ? activePath === node.path
      : selectedNode?.path === node.path || (node.type === 'directory' && node.path === selectedFolder)
    const isDragOver = dragOverNode === node.path
    const Icon = node.type === 'directory' ? Folder : FileText
    const ChevronIcon = isExpanded ? ChevronDown : ChevronRight

    // Filter when find is active: show directories that are ancestors of matches or any matching files; hide unrelated leaves
    if (findOpen && findResults.size > 0) {
      const isMatch = node.type === 'file' && findResults.has(node.path)
      const isAncestor = node.type === 'directory' && Array.from(findResults.keys()).some(p => p.startsWith(node.path + '/'))
      if (!isMatch && !isAncestor) {
        return null
      }
    }

    return (
      <div key={node.id}>
        <div
          draggable={!readOnly}
          onDragStart={readOnly ? undefined : (e) => handleDragStart(e, node)}
          onDragOver={readOnly ? undefined : (e) => handleDragOver(e, node)}
          onDragLeave={readOnly ? undefined : handleDragLeave}
          onDrop={readOnly ? undefined : (e) => handleDrop(e, node)}
          className={clsx(
            'flex items-center group',
            isDragOver && 'bg-accent/30'
          )}
        >
          {readOnly ? <div className="w-5 shrink-0" /> : (
          <div className="opacity-0 group-hover:opacity-100 transition-opacity p-1 cursor-move">
            <GripVertical className="w-3 h-3 text-muted-foreground" />
          </div>
          )}
          <div
            className={clsx(
              'flex-1 flex items-stretch text-sm hover:bg-accent hover:text-accent-foreground',
              'transition-colors',
              isSelected && 'bg-accent/50'
            )}
            style={{ paddingLeft: `${depth * 12}px` }}
          >
            {node.type === 'directory' && (
              <button
                onClick={() => toggleDirectory(node)}
                className="pl-2 pr-1 flex-shrink-0 flex items-center"
                aria-expanded={isExpanded}
                aria-label={`${isExpanded ? 'Close' : 'Open'} folder ${node.name}`}
              >
                <ChevronIcon className="w-3 h-3" />
              </button>
            )}
            <button
              onClick={() => handleFileClick(node)}
              onDoubleClick={node.type === 'directory' ? () => toggleDirectory(node) : undefined}
              className={clsx('flex-1 flex items-center gap-1 pr-2 py-1', node.type === 'file' && 'pl-2')}
            >
              <Icon className="w-4 h-4 flex-shrink-0" />
              <span className="truncate">{highlightName(node.name)}</span>
              {node.type === 'file' && findOpen && findResults.has(node.path) && (
                <span className="ml-1 text-[10px] px-1 py-0.5 rounded bg-accent text-accent-foreground">{findResults.get(node.path)}</span>
              )}
            </button>
          </div>
        </div>
        
        {node.type === 'directory' && isExpanded && node.children && (
          <div>
            {node.children.map(child => (
              <div key={child.path}>
                {renderNode(child, depth + 1)}
              </div>
            ))}
          </div>
        )}
      </div>
    )
  }

  const createHere = templateKindForFolder(selectedFolder) ? 'template' : isInNodes(selectedFolder) ? 'node' : 'blank file'

  if (!currentProject) {
    return (
      <div className="h-full bg-muted/30 border-r border-border p-4">
        <p className="text-sm text-muted-foreground">No project selected</p>
      </div>
    )
  }

  return (
    <div className="h-full bg-muted/30 border-r border-border flex flex-col" data-testid="files-list">
      {/* Header. The buttons wrap when the pane is narrow, and the selected folder has its own line,
          so neither can push buttons out of the pane (#231) */}
      <div className="p-2 border-b border-border">
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <h3 className="text-sm font-semibold">Files</h3>
        <div className="flex flex-wrap items-center" data-testid="files-buttons">
          <button
            onClick={() => setFindOpen(v => !v)}
            className={clsx("p-1 rounded hover:bg-accent", findOpen && "bg-accent")}
            title="Find in Files"
          >
            <Search className="w-4 h-4" />
          </button>
          <button
            onClick={async () => {
              if (!isElectron() || !window.electronAPI || !currentProjectPath) return
              const api: any = window.electronAPI
              try { if (api?.openPath) { await api.openPath(currentProjectPath); return } } catch {}
              try { if (api?.openExternal) { const url = `file://${currentProjectPath.replace(/\\/g,'/')}`; await api.openExternal(url); return } } catch {}
              try { if (api?.showItemInFolder) { await api.showItemInFolder(currentProjectPath); return } } catch {}
              toast.error('Unable to open folder')
            }}
            className="p-1 rounded hover:bg-accent"
            title={currentProjectPath ? 'Open project folder' : 'No project path'}
            disabled={!currentProjectPath}
          >
            <FolderOpen className="w-4 h-4" />
          </button>
          <button
            onClick={() => loadFileTree()}
            className="p-1 rounded hover:bg-accent"
            title="Refresh files"
          >
            <RefreshCcw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
          </button>
          {!readOnly && <>
          <button
            onClick={() => {
              // Prefer explicitly selected node (file or folder). Fallback to selectedFolder.
              if (selectedNode) {
                setRenameTarget(selectedNode)
              } else {
                const folderNode: FileNode | null = selectedFolder ? { id: selectedFolder, name: selectedFolder.split('/').pop() || selectedFolder, path: selectedFolder, type: 'directory' } : null
                setRenameTarget(folderNode)
              }
              setRenameOpen(true)
            }}
            className="p-1 rounded hover:bg-accent"
            title={selectedNode ? `Rename ${selectedNode.name}` : (selectedFolder ? `Rename ${selectedFolder}` : 'Rename')}
          >
            <Pencil className="w-4 h-4" />
          </button>
          <button
            onClick={async () => {
              // Create hidden input on the fly for upload
              const input = document.createElement('input')
              input.type = 'file'
              input.multiple = true
              input.style.display = 'none'
              document.body.appendChild(input)
              input.onchange = async (e: any) => {
                const files = input.files
                if (!files) { document.body.removeChild(input); return }
                try {
                  // Saves to uploads/ with a .metadata.md per file, on desktop and web (#178)
                  const { saveUploads } = await import('../../utils/imageUpload')
                  await saveUploads(Array.from(files))
                  await loadFileTree()
                  // Also refresh nodes so Graph/Tasks pick them up
                  try { (await import('../../store/nodeStore')).useNodeStore.getState().loadNodes() } catch {}
                  toast.success('File(s) uploaded')
                } catch (err) {
                  console.error('Upload failed', err)
                  toast.error('Failed to upload files')
                } finally {
                  document.body.removeChild(input)
                }
              }
              input.click()
            }}
            className="p-1 rounded hover:bg-accent"
            title="Upload file(s)"
          >
            <Upload className="w-4 h-4" />
          </button>
          <button
            onClick={() => setShowFolderDialog(true)}
            className="p-1 rounded hover:bg-accent"
            title={`Create folder in ${selectedFolder}`}
          >
            <FolderPlus className="w-4 h-4" />
          </button>
          <button
            onClick={() => setTemplateToCreate(templateKindForFolder(selectedFolder) || { kind: 'node' })}
            className="p-1 rounded hover:bg-accent"
            title="Create template"
          >
            <LayoutTemplate className="w-4 h-4" />
          </button>
          <button
            onClick={() => void handleCreateHere()}
            className="p-1 rounded hover:bg-accent"
            title={`Create ${createHere} in ${selectedFolder}`}
          >
            <Plus className="w-4 h-4" />
          </button>
          </>}
        </div>
        </div>
        {/* Shown for nodes/ too: if the line came and went, the rows would move between the two
            clicks of a double-click (#248) */}
        {selectedFolder && (
          <p className="flex mt-1 text-xs text-muted-foreground whitespace-pre" title={selectedFolder} data-testid="files-selected-folder">
            {/* The parent folders are shortened before the folder's own name */}
            <span className="truncate min-w-0">in&nbsp;{selectedFolder.slice(0, selectedFolder.lastIndexOf('/') + 1)}</span>
            <span className="truncate shrink-0 max-w-full">{selectedFolder.slice(selectedFolder.lastIndexOf('/') + 1)}</span>
          </p>
        )}
      </div>

      {/* Find Bar */}
      {findOpen && (
        <div className="p-2 border-b border-border bg-muted/30">
          <div className="flex items-center gap-2">
            <input
              ref={findInputRef}
              type="text"
              value={findQuery}
              onChange={(e) => setFindQuery(e.target.value)}
              placeholder="Find in files..."
              className="flex-1 text-sm px-2 py-1 border border-input rounded bg-background"
            />
            {isSearching && <span className="text-xs text-muted-foreground">Searching...</span>}
            <button
              onClick={() => setFindOpen(false)}
              className="p-1 rounded hover:bg-accent"
              title="Close Find"
            >
              <CloseIcon className="w-4 h-4" />
            </button>
          </div>
          <div className="mt-2 flex items-center gap-4">
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={findCase} onChange={(e)=>setFindCase(e.target.checked)} />
              Case sensitive
            </label>
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={findRegex} onChange={(e)=>setFindRegex(e.target.checked)} />
              Regex
            </label>
          </div>
        </div>
      )}

      {/* File Tree */}
      <div
        className="flex-1 overflow-y-auto scrollbar-thin py-1"
        data-testid="files-tree"
        onClick={(e) => {
          // A click below the files selects nothing, so new files go in nodes/
          if (readOnly || e.target !== e.currentTarget) return
          setSelectedNode(null)
          setSelectedFolder('nodes')
        }}
      >
        {isLoading ? (
          <div className="p-4 text-sm text-muted-foreground">Loading...</div>
        ) : fileTree.length === 0 ? (
          <div className="p-4 text-sm text-muted-foreground">No files</div>
        ) : (
          fileTree.map(node => (
            <div key={node.path}>
              {renderNode(node)}
            </div>
          ))
        )}
      </div>

      {/* Blank file (folders outside nodes/ and templates/) */}
      <FileCreateDialog
        isOpen={showCreateDialog}
        folder={selectedFolder}
        onClose={() => setShowCreateDialog(false)}
        onCreate={handleCreateFile}
      />

      {/* Folder Create Dialog */}
      <FolderCreateDialog
        isOpen={showFolderDialog}
        onClose={() => setShowFolderDialog(false)}
        onCreate={handleCreateFolder}
      />

      {/* Template Selection Dialog */}
      <TemplateSelectionDialog
        isOpen={showTemplateDialog}
        onClose={() => setShowTemplateDialog(false)}
        onSelectTemplate={handleTemplateSelected}
        parentPath={selectedFolder}
      />

      <CreateTemplateDialog
        isOpen={templateToCreate !== null}
        initialKind={templateToCreate?.kind}
        initialFormat={templateToCreate?.format}
        onClose={() => setTemplateToCreate(null)}
        onCreated={(path) => void showNewFile(path)}
      />

      {/* Rename Dialog */}
      <PromptDialog
        isOpen={renameOpen}
        onCancel={() => setRenameOpen(false)}
        title={renameTarget?.type === 'directory' ? 'Rename Folder' : 'Rename File'}
        label={renameTarget?.type === 'directory' ? 'New folder name' : 'New file name'}
        defaultValue={renameTarget?.name || ''}
        placeholder={renameTarget?.type === 'directory' ? 'folder-name' : 'file-name.md'}
        confirmLabel="Rename"
        validate={(v)=>{
          if (!v) return 'Name is required'
          if (/[/\\]/.test(v)) return 'Name cannot contain / or \\'
          return null
        }}
        onConfirm={async (newName) => {
          if (!renameTarget) { setRenameOpen(false); return }
          let renameSuffix = ''
          try {
            if (isElectron() && window.electronAPI && currentProjectPath) {
              const oldPath = renameTarget.path
              const parent = oldPath.includes('/') ? oldPath.slice(0, oldPath.lastIndexOf('/')) : ''
              const newPath = parent ? `${parent}/${newName}` : newName
              const result = await window.electronAPI.moveFile(oldPath, newPath)
              renameSuffix = await afterDesktopMove(oldPath, newPath, result)
              // If renaming the selected folder, update selectedFolder
              if (renameTarget.type === 'directory' && selectedFolder === oldPath) {
                setSelectedFolder(newPath)
              }
              if (selectedNode?.path === oldPath) {
                setSelectedNode({ ...renameTarget, name: newName, path: newPath })
              }
            } else if (!isElectron() && currentProject) {
              const oldPath = renameTarget.path
              const parent = oldPath.includes('/') ? oldPath.slice(0, oldPath.lastIndexOf('/')) : ''
              const newPath = parent ? `${parent}/${newName}` : newName
              await apiClient.post(`/projects/${currentProject.id}/move`, { old_path: oldPath, new_path: newPath })
              if (renameTarget.type === 'directory' && selectedFolder === oldPath) {
                setSelectedFolder(newPath)
              }
              if (selectedNode?.path === oldPath) {
                setSelectedNode({ ...renameTarget, name: newName, path: newPath })
              }
            }
            await loadFileTree()
            toast.success(`Renamed successfully${renameSuffix}`)
          } catch (e) {
            console.error('Rename failed', e)
            toast.error('Failed to rename')
          } finally {
            setRenameOpen(false)
          }
        }}
      />
    </div>
  )
}

export default EditorSidebar 