import { create } from 'zustand'
import type { NodeFilterState } from '../components/NodeFiltersDialog'
import { normalizeFilters } from '../utils/nodeFilters'

export type GroupDefinition = {
  id: string
  name: string
  enabled: boolean
  color?: string
  // A page belongs to the group if it matches any of these filters (#68)
  filters: NodeFilterState[]
}

export const MAX_GROUPS = 50

// The filter list rules are shared with the Graph, Compiler and Progression chart (#167)
export { MAX_FILTERS as MAX_FILTERS_PER_GROUP, normalizeFilters } from '../utils/nodeFilters'

export type GroupViewOptions = {
  nestGroups: boolean
  showNodeCards?: boolean
  maxCardsPerGroup?: number
  showCapIndicator?: boolean
}

export type GroupViewLayout = {
  boxes: Record<string, { x: number; y: number; w?: number; h?: number }>
}

export type GroupViewPersisted = {
  version: 1
  groups: GroupDefinition[]
  options: GroupViewOptions
  layout: GroupViewLayout
}

export const groupStorageKey = (projectId: string, tabId: string) => `vw:groupview:${projectId}:${tabId}`

type GroupViewStore = {
  groups: GroupDefinition[]
  options: GroupViewOptions
  layout: GroupViewLayout
  // Saves the Group canvas as a PNG; set by GroupView while it is mounted, so the Options tray
  // outside it can offer a Save Image button (#148). Not persisted.
  exportImage: (() => Promise<void>) | null
  setExportImage: (fn: (() => Promise<void>) | null) => void

  setGroups: (groups: GroupDefinition[]) => void
  addGroup: (group: GroupDefinition) => void
  updateGroup: (groupId: string, updates: Partial<GroupDefinition>) => void
  removeGroup: (groupId: string) => void
  // Deletes every group and forgets their box positions (#154)
  clearGroups: () => void

  setOptions: (options: Partial<GroupViewOptions>) => void
  setBoxLayout: (boxId: string, pos: { x: number; y: number; w?: number; h?: number }) => void

  loadFromStorage: (projectId: string, tabId: string) => void
  saveToStorage: (projectId: string, tabId: string) => void
  exportConfig: () => GroupViewPersisted
  importConfig: (cfg: GroupViewPersisted) => void
}

const DEFAULT_GROUP_OPTIONS: GroupViewOptions = { nestGroups: false, showNodeCards: false, maxCardsPerGroup: 40, showCapIndicator: true }

export const useGroupViewStore = create<GroupViewStore>((set, get) => ({
  groups: [],
  options: { ...DEFAULT_GROUP_OPTIONS },
  layout: { boxes: {} },
  exportImage: null,
  setExportImage: (fn) => set({ exportImage: fn }),

  setGroups: (groups) => set({ groups }),
  addGroup: (group) => set((s) => ({ groups: [...s.groups, group] })),
  updateGroup: (groupId, updates) => set((s) => ({
    groups: s.groups.map(g => (g.id === groupId ? { ...g, ...updates } : g)),
  })),
  removeGroup: (groupId) => set((s) => ({ groups: s.groups.filter(g => g.id !== groupId) })),
  clearGroups: () => set({ groups: [], layout: { boxes: {} } }),

  setOptions: (options) => set((s) => ({ options: { ...s.options, ...options } })),
  setBoxLayout: (boxId, pos) => set((s) => ({ layout: { ...s.layout, boxes: { ...s.layout.boxes, [boxId]: pos } } })),

  loadFromStorage: (projectId, tabId) => {
    try {
      // Nothing saved for this project and tab yet: start empty rather than keep the groups of
      // the previously shown project or tab, which the next save would copy here (#182)
      const reset = () => set({ groups: [], options: { ...DEFAULT_GROUP_OPTIONS }, layout: { boxes: {} } })
      const raw = localStorage.getItem(groupStorageKey(projectId, tabId))
      if (!raw) return reset()
      const parsed = JSON.parse(raw) as GroupViewPersisted
      if (!parsed || parsed.version !== 1) return reset()
      set({
        groups: Array.isArray(parsed.groups) ? parsed.groups.map(g => ({ ...g, filters: normalizeFilters(g?.filters) })) : [],
        options: {
          nestGroups: !!parsed.options?.nestGroups,
          showNodeCards: !!parsed.options?.showNodeCards,
          maxCardsPerGroup: typeof parsed.options?.maxCardsPerGroup === 'number' && parsed.options.maxCardsPerGroup > 0 ? Math.min(200, parsed.options.maxCardsPerGroup) : 40,
          showCapIndicator: parsed.options?.showCapIndicator !== false,
        },
        layout: parsed.layout && parsed.layout.boxes ? parsed.layout : { boxes: {} },
      })
    } catch {
      // ignore
    }
  },
  saveToStorage: (projectId, tabId) => {
    try {
      const cfg: GroupViewPersisted = {
        version: 1,
        groups: get().groups,
        options: get().options,
        layout: get().layout,
      }
      localStorage.setItem(groupStorageKey(projectId, tabId), JSON.stringify(cfg))
    } catch {
      // ignore
    }
  },
  exportConfig: () => {
    const cfg: GroupViewPersisted = {
      version: 1,
      groups: get().groups,
      options: get().options,
      layout: get().layout,
    }
    return cfg
  },
  importConfig: (cfg) => {
    if (!cfg || cfg.version !== 1) return
    // Enforce the group limit when importing
    const groups = Array.isArray(cfg.groups) ? cfg.groups.slice(0, MAX_GROUPS).map((g: any) => ({
      id: String(g?.id || ''),
      name: String(g?.name || ''),
      enabled: !!g?.enabled,
      color: g?.color ? String(g.color) : undefined,
      filters: normalizeFilters(g?.filters),
    })) : []
    const options = {
      nestGroups: !!cfg.options?.nestGroups,
      showNodeCards: !!cfg.options?.showNodeCards,
      maxCardsPerGroup: typeof cfg.options?.maxCardsPerGroup === 'number' && cfg.options.maxCardsPerGroup > 0 ? Math.min(200, cfg.options.maxCardsPerGroup) : 40,
      showCapIndicator: cfg.options?.showCapIndicator !== false,
    }
    const layout = cfg.layout && cfg.layout.boxes ? cfg.layout : { boxes: {} }
    set({ groups, options, layout })
  },
}))


