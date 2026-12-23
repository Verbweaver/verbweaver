import { useState } from 'react'
import { X } from 'lucide-react'
import type { GitConflict, GitConflictChoice } from '@verbweaver/shared'

interface PullConflictsDialogProps {
  conflicts: GitConflict[]
  busy: boolean
  onResolve: (choices: Record<string, GitConflictChoice>) => void
  onCancel: () => void
}

const LABELS: Record<GitConflictChoice, string> = {
  mine: 'Keep mine',
  theirs: 'Use theirs',
  edit: 'Edit by hand',
}

function hint(conflict: GitConflict): string | null {
  if (conflict.deletedBy === 'me') return 'You deleted this file; they changed it.'
  if (conflict.deletedBy === 'them') return 'They deleted this file; you changed it.'
  if (conflict.projectPath === null) return 'Outside this project, in the same repository.'
  return null
}

/** Choose what to do with each file that a pull could not combine. The pull has already been undone. */
export default function PullConflictsDialog({ conflicts, busy, onResolve, onCancel }: PullConflictsDialogProps) {
  const [choices, setChoices] = useState<Record<string, GitConflictChoice>>({})
  const optionsFor = (c: GitConflict): GitConflictChoice[] => (c.canEdit ? ['mine', 'theirs', 'edit'] : ['mine', 'theirs'])
  const undecided = conflicts.filter((c) => !choices[c.repoPath]).length
  const editing = Object.values(choices).includes('edit')

  const chooseAll = (choice: GitConflictChoice) =>
    setChoices(Object.fromEntries(conflicts.map((c) => [c.repoPath, choice])))

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-black/50" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="pull-conflicts-title"
        className="relative bg-background border rounded-lg shadow-lg w-full max-w-2xl max-h-[85vh] mx-4 flex flex-col"
        onKeyDown={(e) => { if (e.key === 'Escape' && !busy) onCancel() }}
      >
        <div className="flex items-center justify-between p-4 border-b">
          <h2 id="pull-conflicts-title" className="text-lg font-semibold">Choose which changes to keep</h2>
          <button onClick={onCancel} disabled={busy} className="p-1 hover:bg-accent rounded-md" aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-4 overflow-y-auto">
          <p className="text-sm">
            You and someone else changed the same parts of {conflicts.length === 1 ? 'this file' : 'these files'}.
            Nothing has been changed yet. All other files are combined for you.
          </p>
          <p className="mt-2 text-sm text-muted-foreground">
            Keep mine and Use theirs take the whole file and leave out the other version&apos;s changes to it. To keep
            some of each, choose Edit by hand.
          </p>
          {conflicts.length > 1 && (
            <div className="mt-3 flex items-center gap-2 text-sm">
              <span className="text-muted-foreground">For all files:</span>
              {(['mine', 'theirs'] as const).map((choice) => (
                <button key={choice} onClick={() => chooseAll(choice)} disabled={busy} className="px-2 py-1 border rounded hover:bg-accent">
                  {LABELS[choice]}
                </button>
              ))}
            </div>
          )}
          <div className="mt-3 border rounded divide-y">
            {conflicts.map((c, i) => {
              const name = c.projectPath ?? c.repoPath
              const note = hint(c)
              return (
                <fieldset key={c.repoPath} disabled={busy} className="p-3">
                  <legend className="sr-only">{name}</legend>
                  <div className="text-sm font-medium break-words">{name}</div>
                  {note && <div className="text-xs text-muted-foreground">{note}</div>}
                  <div className="mt-2 flex flex-wrap gap-4">
                    {optionsFor(c).map((choice) => (
                      <label key={choice} className="flex items-center gap-2 text-sm">
                        <input
                          type="radio"
                          name={`conflict-${i}`}
                          autoFocus={i === 0 && choice === 'mine'}
                          checked={choices[c.repoPath] === choice}
                          onChange={() => setChoices((prev) => ({ ...prev, [c.repoPath]: choice }))}
                        />
                        {LABELS[choice]}
                      </label>
                    ))}
                  </div>
                </fieldset>
              )
            })}
          </div>
          {editing && (
            <p className="mt-3 text-sm text-muted-foreground">
              Files you edit by hand will show both versions between lines starting with &lt;&lt;&lt;&lt;&lt;&lt;&lt; and
              &gt;&gt;&gt;&gt;&gt;&gt;&gt;. Edit them in the Editor, then come back here and click Finish Merge.
            </p>
          )}
        </div>

        <div className="flex justify-end gap-2 p-4 border-t">
          <button onClick={onCancel} disabled={busy} className="px-4 py-2 text-sm border rounded-md hover:bg-accent">
            Cancel
          </button>
          <button
            onClick={() => onResolve(choices)}
            disabled={busy || undecided > 0}
            className="px-4 py-2 text-sm bg-primary text-primary-foreground rounded-md hover:bg-primary/90 disabled:opacity-50"
          >
            {busy ? 'Working…' : 'Continue'}
          </button>
        </div>
      </div>
    </div>
  )
}
