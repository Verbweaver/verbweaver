import { useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { useSyncStore } from '../store/syncStore'
import { useTabStore } from '../store/tabStore'

/** Open Version Control. With `resolve`, it also asks which changes to keep in files that conflict. */
export function useOpenVersionControl() {
  const navigate = useNavigate()
  return useCallback(({ resolve = false } = {}) => {
    if (resolve) useSyncStore.getState().requestResolve(true)
    navigate(useTabStore.getState().openViewTab('version', '/version', 'Version Control'))
  }, [navigate])
}
