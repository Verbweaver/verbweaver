// How the open project compares with its online copy (desktop, #245, #246). Shared by Version
// Control, the banners in the Editor and Viewer, and the automatic pull and push timers.
import { create } from 'zustand'
import { isElectron, type GitSyncStatus } from '@verbweaver/shared'

/** Something automatic pull or push needs the user for. */
export interface SyncProblem {
  /** conflict: a version must be chosen. merge: started combining, not finished. */
  kind: 'conflict' | 'merge' | 'failure'
  message: string
  /** Project-relative files in conflict */
  files: string[]
}

type Timer = 'pull' | 'push'

interface SyncState {
  projectPath: string | null
  status: GitSyncStatus | null
  checking: boolean
  lastChecked: Date | null
  /** When the online copy was last asked, whether or not that worked */
  lastAttempt: number
  problems: Record<Timer, SyncProblem | null>
  /** Set by "Resolve Now", so Version Control starts the pull that asks which changes to keep */
  resolveRequested: boolean
  /** Compare with the online copy; with `fetch`, ask it for changes first. */
  check: (projectPath: string | null, fetch: boolean) => Promise<void>
  reportProblem: (timer: Timer, problem: SyncProblem | null) => void
  requestResolve: (requested: boolean) => void
}

const EMPTY = { status: null, checking: false, lastChecked: null, lastAttempt: 0, problems: { pull: null, push: null }, resolveRequested: false }
let latest = 0

export const useSyncStore = create<SyncState>((set, get) => ({
  projectPath: null,
  ...EMPTY,

  check: async (projectPath, fetch) => {
    if (!isElectron() || !window.electronAPI) return
    if (get().projectPath !== projectPath) set({ projectPath, ...EMPTY })
    if (!projectPath) return
    const isOpen = () => get().projectPath === projectPath
    let fetchError = get().status?.fetchError ?? null
    try {
      if (fetch) {
        set({ checking: true, lastAttempt: Date.now() })
        try {
          fetchError = (await window.electronAPI.gitSyncStatus(projectPath, { fetch: true })).fetchError
          if (isOpen() && !fetchError) set({ lastChecked: new Date() })
        } finally {
          if (isOpen()) set({ checking: false })
        }
      }
      // Read again after a fetch: a commit or pull may have happened while it ran
      const request = ++latest
      const status = await window.electronAPI.gitSyncStatus(projectPath)
      if (!isOpen() || request !== latest) return
      const { pull } = get().problems
      const settled = (pull?.kind === 'conflict' && (status.behind === 0 || status.merge)) || (pull?.kind === 'merge' && !status.merge)
      set({
        status: { ...status, fetchError },
        ...(settled ? { problems: { ...get().problems, pull: null } } : {}),
      })
    } catch (error) {
      console.error('Failed to compare with the online copy:', error)
    }
  },

  reportProblem: (timer, problem) => {
    const { problems } = get()
    const same = problems[timer]?.kind === problem?.kind && problems[timer]?.message === problem?.message
    if (!same) set({ problems: { ...problems, [timer]: problem } })
  },

  requestResolve: (resolveRequested) => set({ resolveRequested }),
}))
