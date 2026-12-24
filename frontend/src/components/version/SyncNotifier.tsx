import { useEffect } from 'react'
import toast from 'react-hot-toast'
import { AlertTriangle, X } from 'lucide-react'
import { useOpenVersionControl } from '../../hooks/useOpenVersionControl'
import { useSyncStore, type SyncProblem } from '../../store/syncStore'

/**
 * Tells the user, on any page, when automatic pull or push needs them. Conflicts stay on screen
 * until they are dealt with or closed; other failures go away by themselves.
 */
export default function SyncNotifier() {
  const { pull, push } = useSyncStore(s => s.problems)
  useProblemToast('auto-pull', pull)
  useProblemToast('auto-push', push)
  return null
}

function useProblemToast(id: string, problem: SyncProblem | null) {
  const openVersionControl = useOpenVersionControl()
  useEffect(() => {
    if (!problem) { toast.dismiss(id); return }
    const conflict = problem.kind === 'conflict'
    toast(
      <div role="alert" className="flex items-start gap-2 text-sm">
        <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0 text-amber-400" />
        <div className="min-w-0">
          <p className="whitespace-pre-wrap break-words">{problem.message}</p>
          <button
            className="mt-2 px-3 py-1 rounded bg-white text-black hover:bg-gray-200"
            onClick={() => { toast.dismiss(id); openVersionControl({ resolve: conflict }) }}
          >
            {conflict ? 'Resolve Now' : 'Open Version Control'}
          </button>
        </div>
        <button className="p-0.5 shrink-0 rounded hover:bg-white/20" aria-label="Close" onClick={() => toast.dismiss(id)}>
          <X className="h-4 w-4" />
        </button>
      </div>,
      { id, duration: problem.kind === 'failure' ? 15_000 : Infinity },
    )
  }, [id, problem, openVersionControl])
}
