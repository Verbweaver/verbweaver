import { useCallback, useState } from 'react'
import { STORAGE_KEYS } from '@verbweaver/shared'

const read = (key: string | null): string[] => {
  if (!key) return []
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || '[]')
    return Array.isArray(parsed) ? parsed.filter((d): d is string => typeof d === 'string') : []
  } catch { return [] }
}

// The folders open in the Editor's Files list, remembered per project and shared by every
// Editor tab, so leaving the Editor or opening another page doesn't close them (#232).
export function useEditorOpenFolders(projectKey: string | null): [string[], (dirs: string[]) => void] {
  const key = projectKey ? `${STORAGE_KEYS.EDITOR_OPEN_FOLDERS}_${projectKey}` : null
  const [state, setState] = useState(() => ({ key, folders: read(key) }))
  // Another project: start from its saved folders
  const current = state.key === key ? state : { key, folders: read(key) }
  if (current !== state) setState(current)

  const save = useCallback((dirs: string[]) => {
    if (!key) return
    setState(prev => {
      const same = prev.key === key && prev.folders.length === dirs.length && prev.folders.every((d, i) => d === dirs[i])
      if (same) return prev
      try { localStorage.setItem(key, JSON.stringify(dirs)) } catch { /* localStorage unavailable */ }
      return { key, folders: dirs }
    })
  }, [key])
  return [current.folders, save]
}
