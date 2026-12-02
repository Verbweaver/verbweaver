import { useCallback, useEffect, useState } from 'react'

// Open/closed state of a collapsible pane, remembered in localStorage under `key`.
// With no saved choice yet, the pane opens the first time it has something to show.
export function usePersistedExpanded(key: string, count: number): [boolean, (next: boolean | ((v: boolean) => boolean)) => void] {
  const [expanded, setExpandedState] = useState<boolean>(() => {
    try { return localStorage.getItem(key) === 'true' } catch { return false }
  })
  const setExpanded = useCallback((next: boolean | ((v: boolean) => boolean)) => {
    setExpandedState(v => {
      const value = typeof next === 'function' ? next(v) : next
      try { localStorage.setItem(key, String(value)) } catch { /* localStorage unavailable */ }
      return value
    })
  }, [key])
  useEffect(() => {
    try {
      if (localStorage.getItem(key) === null && count > 0) setExpanded(true)
    } catch { /* localStorage unavailable */ }
  }, [key, count, setExpanded])
  return [expanded, setExpanded]
}
