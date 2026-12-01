// "Details" bar above the Editor text: add, rename, edit and remove a page's own
// details without typing YAML (#177). It only reads and rewrites the Editor's text,
// so the bar and the text can't get out of step, and saving works as usual.
import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, Plus, X } from 'lucide-react'
import { STORAGE_KEYS } from '@verbweaver/shared'
import {
  HIDDEN_DETAILS,
  canonicalDetailName,
  collectDetailNames,
  detailNameProblem,
  formatDetailValue,
  parseDetailValue,
  readPageDetails,
  removePageDetail,
  renamePageDetail,
  setPageDetail,
} from '../../utils/frontMatter'

// Built-in text fields: keep what was typed as text (a title of "1984" stays text)
const TEXT_ONLY = new Set(['title', 'description', 'author', 'date'])
const toValue = (key: string, input: string) => (TEXT_ONLY.has(key) ? input : parseDetailValue(input))

interface Props {
  content: string
  onChange: (next: string) => void
  /** Details of every page, for name suggestions */
  otherPages: Iterable<Record<string, unknown> | undefined>
}

const inputCls = 'text-xs px-1.5 py-0.5 rounded border border-border bg-background min-w-0'

function NameInput({ name, onRename }: { name: string; onRename: (to: string) => string | null }) {
  const [draft, setDraft] = useState(name)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => { setDraft(name); setProblem(null) }, [name])
  const commit = () => {
    if (draft.trim() === name) { setDraft(name); setProblem(null); return }
    const err = onRename(draft)
    setProblem(err)
    if (err) setDraft(name)
  }
  return (
    <span className="flex flex-col w-40 shrink-0">
      <input
        className={inputCls}
        value={draft}
        list="vw-detail-names"
        aria-label={`Name of detail ${name}`}
        data-testid={`detail-name-${name}`}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') { setDraft(name); setProblem(null) } }}
      />
      {problem && <span className="text-[10px] text-destructive">{problem}</span>}
    </span>
  )
}

function ValueInput({ name, value, onValue }: { name: string; value: string; onValue: (text: string) => void }) {
  // Show what was typed while focused, so "1.50" isn't turned into "1.5" mid-typing
  const [draft, setDraft] = useState(value)
  const [focused, setFocused] = useState(false)
  useEffect(() => { if (!focused) setDraft(value) }, [value, focused])
  return (
    <input
      className={`${inputCls} flex-1`}
      value={draft}
      aria-label={`Value of ${name}`}
      data-testid={`detail-value-${name}`}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onChange={(e) => { setDraft(e.target.value); onValue(e.target.value) }}
    />
  )
}

export default function PageDetailsPanel({ content, onChange, otherPages }: Props) {
  const [expanded, setExpanded] = useState<boolean>(() => {
    try { return localStorage.getItem(STORAGE_KEYS.EDITOR_DETAILS_EXPANDED) === 'true' } catch { return false }
  })
  const toggle = () => setExpanded(v => {
    const next = !v
    try { localStorage.setItem(STORAGE_KEYS.EDITOR_DETAILS_EXPANDED, String(next)) } catch { /* unavailable */ }
    return next
  })

  const { data, invalid } = useMemo(() => readPageDetails(content), [content])
  const keys = useMemo(() => Object.keys(data).filter(k => !HIDDEN_DETAILS.has(k)), [data])
  const known = useMemo(() => collectDetailNames(otherPages), [otherPages])
  const suggestions = useMemo(() => known.filter(k => !(k in data)), [known, data])

  const [newName, setNewName] = useState('')
  const [newValue, setNewValue] = useState('')
  const [addProblem, setAddProblem] = useState<string | null>(null)

  const add = () => {
    const name = canonicalDetailName(newName, known)
    const err = detailNameProblem(name, Object.keys(data))
    setAddProblem(err)
    if (err) return
    onChange(setPageDetail(content, name, toValue(name, newValue)))
    setNewName('')
    setNewValue('')
  }

  const rename = (from: string, typed: string): string | null => {
    const to = canonicalDetailName(typed, known)
    const err = detailNameProblem(to, Object.keys(data), from)
    if (err) return err
    onChange(renamePageDetail(content, from, to))
    return null
  }

  return (
    <div className="border-b border-border px-3 py-1 bg-muted/40" data-testid="page-details">
      <button className="flex items-center gap-1 text-xs hover:underline" onClick={toggle} aria-expanded={expanded} data-testid="page-details-toggle">
        {expanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
        Details ({keys.length})
      </button>
      {expanded && (
        <div className="mt-1 mb-1 space-y-1">
          {invalid ? (
            <p className="text-xs text-destructive">The details block at the top of this page has a mistake. Fix it in the text to edit details here.</p>
          ) : (
            <>
              {keys.length === 0 && (
                <p className="text-xs text-muted-foreground">No details yet. Add one below, for example <code>chapter</code> = <code>1</code>.</p>
              )}
              {keys.map((key) => {
                const shown = formatDetailValue(data[key])
                return (
                  <div key={key} className="flex items-start gap-2">
                    <NameInput name={key} onRename={(to) => rename(key, to)} />
                    {shown === null ? (
                      <span className="text-xs text-muted-foreground flex-1 py-0.5" title="Lists and groups of values are edited in the text">
                        A list — edit it in the text
                      </span>
                    ) : (
                      <ValueInput name={key} value={shown} onValue={(text) => onChange(setPageDetail(content, key, toValue(key, text)))} />
                    )}
                    <button
                      className="p-0.5 rounded hover:bg-accent text-muted-foreground"
                      title={`Remove ${key}`}
                      aria-label={`Remove ${key}`}
                      data-testid={`detail-remove-${key}`}
                      onClick={() => onChange(removePageDetail(content, key))}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )
              })}
              <form className="flex items-start gap-2 pt-1" onSubmit={(e) => { e.preventDefault(); add() }}>
                <span className="flex flex-col w-40 shrink-0">
                  <input
                    className={inputCls}
                    placeholder="New detail, e.g. chapter"
                    value={newName}
                    list="vw-detail-names"
                    aria-label="New detail name"
                    data-testid="detail-new-name"
                    onChange={(e) => { setNewName(e.target.value); setAddProblem(null) }}
                  />
                  {addProblem && <span className="text-[10px] text-destructive">{addProblem}</span>}
                </span>
                <input
                  className={`${inputCls} flex-1`}
                  placeholder="Value"
                  value={newValue}
                  aria-label="New detail value"
                  data-testid="detail-new-value"
                  onChange={(e) => setNewValue(e.target.value)}
                />
                <button type="submit" className="text-xs px-2 py-0.5 rounded border border-border hover:bg-accent inline-flex items-center gap-1" data-testid="detail-add">
                  <Plus className="w-3 h-3" /> Add
                </button>
              </form>
              <datalist id="vw-detail-names">
                {suggestions.map(n => <option key={n} value={n} />)}
              </datalist>
            </>
          )}
        </div>
      )}
    </div>
  )
}
