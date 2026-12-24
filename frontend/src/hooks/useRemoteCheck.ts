import { useEffect } from 'react'
import { useNodeStore } from '../store/nodeStore'
import { useProjectStore } from '../store/projectStore'
import { useSyncStore } from '../store/syncStore'

/** How often to ask the online copy for changes while a page that shows them is open. */
const REMOTE_CHECK_MS = 5 * 60_000

/**
 * Keep the comparison with the online copy up to date while the page is open. Asks the online copy
 * when the last time is a while ago, or straight away with `now`.
 */
export function useRemoteCheck({ now = false } = {}) {
  const projectPath = useProjectStore(s => s.currentProjectPath)
  const lastExternalChange = useNodeStore(s => s.lastExternalChange)

  useEffect(() => {
    const { check } = useSyncStore.getState()
    const isDue = () => Date.now() - useSyncStore.getState().lastAttempt >= REMOTE_CHECK_MS
    let cancelled = false
    check(projectPath, false).then(() => { if (!cancelled && (now || isDue())) check(projectPath, true) })
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && isDue()) check(projectPath, true)
    }, REMOTE_CHECK_MS / 10)
    return () => { cancelled = true; clearInterval(timer) }
  }, [projectPath, now])

  // A pull, or pages combined in another program
  useEffect(() => {
    if (lastExternalChange) useSyncStore.getState().check(useProjectStore.getState().currentProjectPath, false)
  }, [lastExternalChange])
}
