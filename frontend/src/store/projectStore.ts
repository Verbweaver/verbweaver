import { create } from 'zustand'
import { ProjectConfig, isElectron, STORAGE_KEYS } from '@verbweaver/shared'
import { projectApi } from '../api/projectApi'
import { projectsApi, GitConfig, ProjectCreate, Project } from '../api/projects'
import toast from 'react-hot-toast'
import { useAuthStore } from '../services/auth'
import { usersApi } from '../api/users'
import { ipcErrorMessage } from '../utils/ipcError'
import { useSyncStore } from './syncStore'

// Check if we're in Electron

// The backend lists projects in its own shape (git_config, created_at); older code paths and the
// web app use ProjectConfig (gitRepository, created). These read either one.
type AnyProject = Project | ProjectConfig

function localPathOf(p: AnyProject): string | undefined {
  return ('git_config' in p ? p.git_config?.path : p.gitRepository?.path) ?? undefined
}

function toProjectConfig(p: AnyProject, path: string): ProjectConfig {
  return {
    id: p.id,
    name: p.name,
    description: p.description || `Local project at ${path}`,
    created: 'created_at' in p ? p.created_at : p.created,
    modified: 'updated_at' in p ? (p.updated_at || p.created_at) : ('modified' in p ? p.modified : new Date().toISOString()),
    settings: p.settings || {},
    gitRepository: {
      url: 'git_config' in p ? (p.git_config.url || '') : (p.gitRepository?.url || ''),
      branch: 'git_config' in p ? (p.git_config.branch || 'main') : (p.gitRepository?.branch || 'main'),
      type: 'git_config' in p ? (p.git_config.type || 'local') : (p.gitRepository?.type || 'local')
    }
  }
}

interface ProjectState {
  projects: ProjectConfig[]
  currentProject: ProjectConfig | null
  currentProjectPath: string | null  // For Electron projects
  isLoading: boolean
  error: string | null
  hasLoadedOnce: boolean // Add flag to track if projects have been loaded at least once
  _pullTimer?: number | null
  _pushTimer?: number | null
  
  loadProjects: () => Promise<void>
  selectProject: (projectId: string) => void
  setCurrentProjectPath: (path: string, name?: string) => Promise<void>  // For Electron
  createProject: (project: Omit<ProjectConfig, 'id' | 'created' | 'modified'>) => Promise<void>
  updateProject: (projectId: string, updates: Partial<ProjectConfig>) => Promise<void>
  deleteProject: (projectId: string) => Promise<void>
  startCollaborationSchedulers: () => Promise<void>
  stopCollaborationSchedulers: () => void
}

// The project folder being opened right now, if any (see setCurrentProjectPath)
let opening: { path: string; promise: Promise<void> } | null = null

export const useProjectStore = create<ProjectState>((set, get) => ({
  projects: [],
  currentProject: null,
  currentProjectPath: null,
  isLoading: false,
  error: null,
  hasLoadedOnce: false,
  _pullTimer: null,
  _pushTimer: null,

  loadProjects: async () => {
    // For web: check auth status from useAuthStore
    const { isAuthenticated, isHydrated } = useAuthStore.getState()

    // Prevent multiple simultaneous calls
    const state = get()
    if (state.isLoading) {
      console.log('[ProjectStore] Already loading projects, skipping duplicate call.');
      return;
    }

    if (!isHydrated) {
      console.log('[ProjectStore] Auth not hydrated yet. Aborting loadProjects.');
      return; 
    }

    if (!isAuthenticated) {
      console.log('[ProjectStore] User not authenticated. Aborting loadProjects.');
      return; 
    }

    console.log('[ProjectStore] Auth hydrated and user authenticated. Proceeding to load projects.');
    set({ isLoading: true, error: null })
    try {
      const projects = await projectApi.getProjects()
      set({ projects, isLoading: false, hasLoadedOnce: true })
      const currentState = get()
      
      // In desktop mode, reopen the project from its stored folder. The backend lists projects
      // with git_config, so match on that. Without the folder path, views that read project files
      // (e.g. the Graph) wait forever, so on desktop never pick a project without one. The main
      // process also announces the open project on launch (project:opened), but not after a reload.
      if (isElectron()) {
        if (currentState.currentProjectPath) return
        const storedPath = localStorage.getItem(STORAGE_KEYS.ACTIVE_PROJECT_PATH)
        const projectWithPath = storedPath
          ? (projects as AnyProject[]).find(p => localPathOf(p) === storedPath)
          : undefined
        if (storedPath && projectWithPath) {
          set({
            currentProject: toProjectConfig(projectWithPath, storedPath),
            currentProjectPath: storedPath
          })
          get().startCollaborationSchedulers()
        }
        return
      }
      
      if (!currentState.currentProject && projects.length > 0) {
        currentState.selectProject(projects[0].id)
      }
    } catch (error) {
      const errorMessage = (error as Error).message;
      console.error('[ProjectStore] Failed to load projects:', errorMessage);
      set({ error: errorMessage, isLoading: false })
      
      // Only show toast for non-401 errors to prevent spam
      if (!(error as any).response || (error as any).response.status !== 401) {
        toast.error('Failed to load projects: ' + errorMessage)
      } else {
        console.log('[ProjectStore] 401 error - user not authenticated, not showing toast');
      }
    }
  },

  selectProject: (projectId: string) => {
    const project = get().projects.find(p => p.id === projectId)
    if (project) {
      set({ currentProject: project })
      localStorage.setItem(STORAGE_KEYS.ACTIVE_PROJECT, projectId)
      get().stopCollaborationSchedulers()
      get().startCollaborationSchedulers()
    }
  },

  setCurrentProjectPath: (path: string, name?: string) => {
    // Opening a project calls this twice: from the page that opened it and from the main process's
    // project:opened event. Share one run, or the project would be registered twice (#235).
    if (opening?.path === path) return opening.promise

    const open = async () => {
      // For Electron projects, register with backend to get proper UUID
      const projectName = name || path.split(/[/\\]/).pop() || 'Unknown Project'
      
      try {
        // First, check if this project already exists in the backend by querying all projects
        let existingProject = null
        
        try {
          // Get all projects from backend to check for existing one
          const backendProjects = await projectsApi.getProjects()
          existingProject = backendProjects.find(p => 
            p.git_config?.type === 'local' && 
            p.git_config?.path === path
          )
        } catch (error) {
          console.warn('Failed to check existing projects from backend:', error)
          // Fallback to local check
          const { projects } = get()
          existingProject = projects.find(p => 
            p.gitRepository?.type === 'local' && 
            p.gitRepository?.path === path
          )
        }
        
        if (!existingProject) {
          // Create the project in the backend
          const gitConfig: GitConfig = {
            type: 'local',
            path: path,
            branch: 'main',
            autoPush: false
          }
          
          const projectData: ProjectCreate = {
            name: projectName,
            description: `Local project at ${path}`,
            git_config: gitConfig,
            // The main process sets up new projects; opening one must not change it (#235)
            initialize: false
          }
          
          // Create project via API to get proper UUID
          const createdProject = await projectsApi.createProject(projectData)
          
          // Convert API Project to ProjectConfig format
          const projectConfig: ProjectConfig = {
            id: createdProject.id,
            name: createdProject.name,
            description: createdProject.description || `Local project at ${path}`,
            created: createdProject.created_at,
            modified: createdProject.updated_at || createdProject.created_at,
            settings: createdProject.settings || {},
            gitRepository: {
              url: createdProject.git_config.url || '',
              branch: createdProject.git_config.branch || 'main',
              type: createdProject.git_config.type || 'local'
            }
          }
          
          // Add to local projects list
          set(state => ({
            projects: [...state.projects, projectConfig],
            currentProject: projectConfig,
            currentProjectPath: path
          }))
          
          existingProject = projectConfig
        } else {
          const projectConfig = toProjectConfig(existingProject, path)

          // Update local projects list to include this project if not already present
          set(state => {
            const existingInLocal = state.projects.find(p => p.id === projectConfig.id)
            if (!existingInLocal) {
              return {
                projects: [...state.projects, projectConfig],
                currentProject: projectConfig,
                currentProjectPath: path
              }
            } else {
              return {
                currentProject: projectConfig,
                currentProjectPath: path
              }
            }
          })
          
          existingProject = projectConfig
        }
        
        // For every opened project, not only new ones, and never leave the previous project's timers
        get().stopCollaborationSchedulers()
        get().startCollaborationSchedulers()
        localStorage.setItem(STORAGE_KEYS.ACTIVE_PROJECT, existingProject.id)
        localStorage.setItem(STORAGE_KEYS.ACTIVE_PROJECT_PATH, path)
        toast.success(`Opened project: ${projectName}`)
      } catch (error) {
        console.error('Failed to register project with backend:', error)
        // Fallback to the old behavior if backend registration fails
        const mockProject: ProjectConfig = {
          id: path, // Use path as ID for Electron projects
          name: projectName,
          description: `Local project at ${path}`,
          created: new Date().toISOString(),
          modified: new Date().toISOString(),
          settings: {},
          gitRepository: {
            url: '',
            branch: 'main',
            type: 'local'
          }
        }
        
        set({ 
          currentProject: mockProject,
          currentProjectPath: path 
        })
        
        localStorage.setItem(STORAGE_KEYS.ACTIVE_PROJECT_PATH, path)
        toast.error(`Opened project locally: ${projectName} (offline mode)`)
      }
    }

    const current = { path, promise: open().finally(() => { if (opening === current) opening = null }) }
    opening = current
    return current.promise
  },

  createProject: async (projectData: Omit<ProjectConfig, 'id' | 'created' | 'modified'>) => {
    set({ isLoading: true, error: null })
    try {
      if (isElectron() && window.electronAPI) {
        // For Electron, project creation involves native dialogs and main process operations
        const { name: preferredName } = projectData;

        // 1. Ask user for a base directory to create the project in.
        const dirResult = await window.electronAPI.openDirectory(); // Uses the exposed API

        if (dirResult.canceled || !dirResult.filePaths || dirResult.filePaths.length === 0) {
          set({ isLoading: false, error: 'Project location selection cancelled.' });
          toast.error('Project creation cancelled: No location selected.');
          return;
        }

        const baseDirectoryPath = dirResult.filePaths[0];
        
        // Determine the actual project name (e.g., from input or folder name)
        // For now, we assume projectData.name is the desired project name.
        // If projectData.name is not provided, this logic would need to be more robust
        // (e.g. prompt for name, or use a default like 'NewVerbweaverProject')
        const projectName = preferredName || baseDirectoryPath.split(/[/\\]/).pop() || 'New Verbweaver Project';
        
        // Construct the full path for the new project (e.g., /chosen/path/MyProjectName)
        // Ensure project name is filesystem-friendly.
        const projectFolderName = projectName.replace(/\s+/g, '-').replace(/[^a-zA-Z0-9_.-]/g, '');
        const finalProjectPath = `${baseDirectoryPath}/${projectFolderName}`;

        // 2. Call the main process to create the project structure and get the confirmed path.
        // The main process handler for 'project:create' now returns the actual path.
        const newProjectPath = await window.electronAPI.createProject(projectName, finalProjectPath);

        if (newProjectPath && typeof newProjectPath === 'string') {
          // If creation was successful and a valid path string was returned
          get().setCurrentProjectPath(newProjectPath, projectName);
          set({ isLoading: false });
          // toast.success is handled by setCurrentProjectPath
        } else {
          // This case should ideally be caught by an error thrown from createProject if it fails
          console.error('[ProjectStore] Project creation in main process did not return a valid path.', newProjectPath);
          throw new Error('Project creation failed or path was not returned from main process.');
        }
        return; // Electron project creation handled
      }
      
      // Web version: uses API
      const newProject = await projectApi.createProject(projectData)
      set(state => ({
        projects: [...state.projects, newProject],
        currentProject: newProject,
        isLoading: false
      }))
      localStorage.setItem(STORAGE_KEYS.ACTIVE_PROJECT, newProject.id);
      toast.success('Project created successfully')
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error('[ProjectStore] Failed to create project:', errorMessage, error);
      set({ error: errorMessage, isLoading: false })
      toast.error(`Failed to create project: ${errorMessage}`)
    }
  },

  updateProject: async (projectId, updates) => {
    set({ isLoading: true, error: null })
    try {
      const updatedProject = await projectApi.updateProject(projectId, updates)
      set(state => ({
        projects: state.projects.map(p => p.id === projectId ? updatedProject : p),
        currentProject: state.currentProject?.id === projectId ? updatedProject : state.currentProject,
        isLoading: false
      }))
      toast.success('Project updated successfully')
    } catch (error) {
      set({ error: (error as Error).message, isLoading: false })
      toast.error('Failed to update project')
    }
  },

  deleteProject: async (projectId) => {
    set({ isLoading: true, error: null })
    try {
      await projectApi.deleteProject(projectId)
      set(state => ({
        projects: state.projects.filter(p => p.id !== projectId),
        currentProject: state.currentProject?.id === projectId ? null : state.currentProject,
        isLoading: false
      }))
      toast.success('Project deleted successfully')
    } catch (error) {
      set({ error: (error as Error).message, isLoading: false })
      toast.error('Failed to delete project')
    }
  }
  ,
  startCollaborationSchedulers: async () => {
    const { currentProject, currentProjectPath } = get()
    if (!currentProject && !currentProjectPath) return
    try {
      let collab: any = {}
      if (isElectron() && window.electronAPI) {
        // Electron: read per-user preferences only
        try {
          const prefs = await window.electronAPI!.getPreferences()
          collab = prefs?.collaboration || {}
        } catch {}
      } else {
        // Web: merge project defaults and user overrides
        const settings = currentProject ? await projectsApi.getProjectSettings((currentProject as any)?.id || '') : {}
        collab = (settings?.collaboration || {}) as any
        try {
          if (useAuthStore.getState().accessToken) {
            const prefs = await usersApi.getPreferences()
            if (prefs.collaboration) {
              collab = { ...collab, ...prefs.collaboration }
            }
          }
        } catch {}
      }
      // Clear existing timers
      const s = get()
      if (s._pullTimer) { clearInterval(s._pullTimer as any); set({ _pullTimer: null }) }
      if (s._pushTimer) { clearInterval(s._pushTimer as any); set({ _pushTimer: null }) }
      const unitToMs = (n: number, u: 'seconds'|'minutes'|'hours') => u==='seconds'?n*1000:u==='minutes'?n*60000:n*3600000
      const schedule = (kind: 'pull'|'push') => {
        const cfg = kind==='pull'?collab?.autoPull:collab?.autoPush
        if (!cfg?.enabled) return
        const ms = unitToMs(Math.max(1, Number(cfg.interval||1)), cfg.unit||'minutes')
        let running = false
        let firstRun = true
        const { reportProblem, check } = useSyncStore.getState()
        const failed = (message: string | null) => reportProblem(kind, message
          ? { kind: 'failure', message: `Automatic ${kind} didn't work. ${message}`, files: [] }
          : null)
        const timer = setInterval(async () => {
          if (running) return
          running = true
          try {
            if (isElectron() && window.electronAPI && currentProjectPath) {
              const { merge, behind } = await window.electronAPI.gitSyncStatus(currentProjectPath)
              // Pages are being combined: wait. Only mention it if that was left over from earlier.
              if (merge) {
                if (firstRun && (kind === 'pull' || !collab?.autoPull?.enabled)) {
                  reportProblem('pull', {
                    kind: 'merge',
                    message: 'You haven\'t finished combining changes from an earlier pull. Automatic pull and push are paused until you do.',
                    files: [],
                  })
                }
                return
              }
              if (kind==='pull') {
                const result = await window.electronAPI.gitPull(currentProjectPath, { background: true })
                if (result.status === 'conflicts') {
                  const files = result.conflicts.map(c => c.projectPath ?? c.repoPath).sort()
                  const names = files.slice(0, 3).join(', ') + (files.length > 3 ? ` and ${files.length - 3} more` : '')
                  reportProblem('pull', {
                    kind: 'conflict',
                    message: `You and someone else changed the same parts of ${names}. Choose which changes to keep. ` +
                      'Until then, automatic pull and push are paused.',
                    files,
                  })
                } else {
                  failed(result.status === 'failed' ? result.message : null)
                }
              } else {
                // Pushing can't work until these are pulled; automatic pull does that and reports problems
                if (behind > 0 && collab?.autoPull?.enabled) return
                const result = await window.electronAPI.gitPush(currentProjectPath, { background: true })
                failed(result.status === 'failed' ? result.message : null)
              }
              await check(currentProjectPath, false)
            } else if (currentProject) {
              const api = (await import('../api/gitApi')).gitApi
              if (kind==='pull') await api.pull(currentProject.id)
              else await api.push(currentProject.id)
            }
          } catch (e: any) {
            failed((e?.response?.data?.detail) || ipcErrorMessage(e))
          } finally {
            running = false
            firstRun = false
          }
        }, ms) as any
        if (kind==='pull') set({ _pullTimer: timer })
        else set({ _pushTimer: timer })
      }
      schedule('pull')
      schedule('push')
    } catch {}
  },
  stopCollaborationSchedulers: () => {
    const s = get()
    useSyncStore.getState().reportProblem('pull', null)
    useSyncStore.getState().reportProblem('push', null)
    if (s._pullTimer) { clearInterval(s._pullTimer as any); set({ _pullTimer: null }) }
    if (s._pushTimer) { clearInterval(s._pushTimer as any); set({ _pushTimer: null }) }
  }
}))

// Listen for project opened events from main process in Electron
if (isElectron() && window.electronAPI && window.electronAPI.onProjectOpened) {
  const projectStore = useProjectStore.getState();
  window.electronAPI.onProjectOpened((_event, path) => {
    console.log('[ProjectStore] Received project:opened event from main with path:', path);
    // No need to pass name, setCurrentProjectPath will extract it from the path
    projectStore.setCurrentProjectPath(path);
  });

  // Module-level subscription: the store lives for the app's lifetime, so it is never removed.
  console.log('[ProjectStore] Subscribed to project:opened events from main process.');

  // To make sure this is only called once, you might use a flag in the store itself
  // or rely on the module import mechanism ensuring this top-level code runs once.
} 