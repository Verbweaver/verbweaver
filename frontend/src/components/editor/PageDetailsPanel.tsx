// "Details" bar above the Editor text: add, rename, edit and remove a page's own
// details without typing YAML (#177). It only reads and rewrites the Editor's text,
// so the bar and the text can't get out of step, and saving works as usual.
// With `readOnly` (the Viewer, #189) it only shows the details.
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Plus, X } from 'lucide-react'
import { STORAGE_KEYS } from '@verbweaver/shared'
import {
  TASK_DETAILS,
  canonicalDetailName,
  collectDetailNames,
  detailNameProblem,
  formatDetailValue,
  isManagedDetail,
  isSimpleList,
  parseDetailValue,
  readPageDetails,
  removePageDetail,
  renamePageDetail,
  setPageDetail,
  splitListInput,
} from '../../utils/frontMatter'

// Built-in text fields: keep what was typed as text (a title of "1984" stays text)
const TEXT_ONLY = new Set(['title', 'description', 'author', 'date', 'tags'])
const toValue = (key: string, input: string) => (TEXT_ONLY.has(key) ? input : parseDetailValue(input))

interface Props {
  content: string
  /** Not needed when readOnly */
  onChange?: (next: string) => void
  /** Details of every page, for name suggestions */
  otherPages?: Iterable<Record<string, unknown> | undefined>
  /** Show the details without any way to change them */
  readOnly?: boolean
  /** Where the open/closed state is remembered */
  storageKey?: string
  /** Details set elsewhere: not shown here, and their names can't be used */
  hiddenDetails?: readonly string[]
  /** Show the details without the bar that opens and closes them */
  alwaysOpen?: boolean
}

const inputCls = 'text-xs px-1.5 py-0.5 rounded border border-border bg-background min-w-0'

function NameInput({ name, listId, onRename }: { name: string; listId: string; onRename: (to: string) => string | null }) {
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
        list={listId}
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

/** A list of plain values: one chip per item, × to remove, type and press Enter (or a comma) to add. */
function ListInput({ name, items, onItems }: {
  name: string
  items: Array<string | number | boolean>
  /** Called with a change to apply to the newest list */
  onItems: (change: (current: Array<string | number | boolean>) => Array<string | number | boolean>) => void
}) {
  const [draft, setDraft] = useState('')
  const addTyped = (text: string) => {
    const added = splitListInput(text).map(t => toValue(name, t))
    if (added.length) onItems(cur => [...cur, ...added])
    setDraft('')
  }
  return (
    <div className="flex-1 flex flex-wrap items-center gap-1 min-w-0" data-testid={`detail-list-${name}`}>
      {items.map((item, i) => (
        <span key={`${i}-${String(item)}`} className="inline-flex items-center gap-0.5 text-xs pl-1.5 pr-0.5 py-0.5 rounded bg-accent">
          {String(item)}
          <button
            className="rounded hover:bg-background/60 text-muted-foreground"
            title={`Remove ${String(item)}`}
            aria-label={`Remove ${String(item)} from ${name}`}
            data-testid={`detail-list-remove-${name}-${i}`}
            onClick={() => onItems(cur => cur.filter((_, j) => j !== i))}
          >
            <X className="w-3 h-3" />
          </button>
        </span>
      ))}
      <input
        className={`${inputCls} flex-1 min-w-[8rem]`}
        placeholder={items.length ? 'Add another' : 'Add an item'}
        value={draft}
        aria-label={`Add to ${name}`}
        data-testid={`detail-list-add-${name}`}
        onChange={(e) => {
          const v = e.target.value
          // A typed or pasted comma finishes the item(s) before it
          if (v.includes(',')) {
            const cut = v.lastIndexOf(',')
            addTyped(v.slice(0, cut))
            setDraft(v.slice(cut + 1).trimStart())
          } else {
            setDraft(v)
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); addTyped(draft) }
          if (e.key === 'Backspace' && !draft && items.length) onItems(cur => cur.slice(0, -1))
        }}
        onBlur={() => { if (draft.trim()) addTyped(draft) }}
      />
    </div>
  )
}

const NO_NAMES: readonly string[] = []

export default function PageDetailsPanel({
  content, onChange, otherPages = [], readOnly = false, storageKey = STORAGE_KEYS.EDITOR_DETAILS_EXPANDED,
  hiddenDetails = NO_NAMES, alwaysOpen = false,
}: Props) {
  const listId = useId()
  const [expanded, setExpanded] = useState<boolean>(() => {
    try { return localStorage.getItem(storageKey) === 'true' } catch { return false }
  })
  const toggle = () => setExpanded(v => {
    const next = !v
    try { localStorage.setItem(storageKey, String(next)) } catch { /* unavailable */ }
    return next
  })

  // Edits build on the newest text, so two edits in one gesture (an item added on blur,
  // then a × click) don't overwrite each other
  const latest = useRef(content)
  latest.current = content
  const apply = (change: (text: string) => string) => {
    const next = change(latest.current)
    latest.current = next
    onChange?.(next)
  }

  const { data, invalid } = useMemo(() => readPageDetails(content), [content])
  const keys = useMemo(() => Object.keys(data).filter(k => !isManagedDetail(k) && !hiddenDetails.includes(k)), [data, hiddenDetails])
  const hasTaskDetails = useMemo(() => Object.keys(data).some(k => TASK_DETAILS.has(k)), [data])
  const known = useMemo(() => collectDetailNames(otherPages), [otherPages])
  const suggestions = useMemo(() => known.filter(k => !(k in data) && !hiddenDetails.includes(k)), [known, data, hiddenDetails])

  const [newName, setNewName] = useState('')
  const [newValue, setNewValue] = useState('')
  const [newIsList, setNewIsList] = useState(false)
  const [addProblem, setAddProblem] = useState<string | null>(null)

  const add = () => {
    const name = canonicalDetailName(newName, known)
    const err = detailNameProblem(name, [...Object.keys(data), ...hiddenDetails], undefined, { asList: newIsList })
    setAddProblem(err)
    if (err) return
    const value = newIsList ? splitListInput(newValue).map(t => toValue(name, t)) : toValue(name, newValue)
    apply(t => setPageDetail(t, name, value))
    setNewName('')
    setNewValue('')
    setNewIsList(false)
  }

  const rename = (from: string, typed: string): string | null => {
    const to = canonicalDetailName(typed, known)
    const err = detailNameProblem(to, [...Object.keys(data), ...hiddenDetails], from)
    if (err) return err
    apply(t => renamePageDetail(t, from, to))
    return null
  }

  return (
    <div className={`px-3 py-1 bg-muted/40 ${alwaysOpen ? '' : 'border-b border-border'}`} data-testid="page-details">
      {!alwaysOpen && <button className="flex items-center gap-1 text-xs hover:underline" onClick={toggle} aria-expanded={expanded} data-testid="page-details-toggle">
        {expanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
        Details ({keys.length})
      </button>}
      {(expanded || alwaysOpen) && (
        <div className="mt-1 mb-1 space-y-1">
          {invalid ? (
            <p className="text-xs text-destructive">
              {readOnly
                ? 'The details block at the top of this page has a mistake, so the details can\'t be shown.'
                : 'The details block at the top of this page has a mistake. Fix it in the text to edit details here.'}
            </p>
          ) : readOnly ? (
            <>
              {keys.length === 0 && <p className="text-xs text-muted-foreground">No details.</p>}
              {keys.map((key) => {
                const raw = data[key]
                const shown = formatDetailValue(raw)
                return (
                  <div key={key} className="flex items-start gap-2" data-testid={`detail-row-${key}`}>
                    <span className="text-xs font-medium w-40 shrink-0 py-0.5 break-words">{key}</span>
                    {isSimpleList(raw) ? (
                      <span className="flex-1 flex flex-wrap gap-1 min-w-0">
                        {raw.map((item, i) => (
                          <span key={`${i}-${String(item)}`} className="text-xs px-1.5 py-0.5 rounded bg-accent">{String(item)}</span>
                        ))}
                      </span>
                    ) : (
                      <span className="text-xs flex-1 py-0.5 break-words" data-testid={`detail-text-${key}`}>
                        {shown === null ? <span className="text-muted-foreground">Grouped details — see them in the Editor</span> : shown}
                      </span>
                    )}
                  </div>
                )
              })}
            </>
          ) : (
            <>
              {keys.length === 0 && (
                <p className="text-xs text-muted-foreground">No details yet. Add one below, for example <code>chapter</code> = <code>1</code>.</p>
              )}
              {keys.map((key) => {
                const raw = data[key]
                const shown = formatDetailValue(raw)
                return (
                  <div key={key} className="flex items-start gap-2">
                    <NameInput name={key} listId={listId} onRename={(to) => rename(key, to)} />
                    {isSimpleList(raw) ? (
                      <ListInput name={key} items={raw} onItems={(change) => apply(t => {
                        const cur = readPageDetails(t).data[key]
                        return setPageDetail(t, key, change(isSimpleList(cur) ? cur : []))
                      })} />
                    ) : shown === null ? (
                      <span className="text-xs text-muted-foreground flex-1 py-0.5" title="Details with more than one level are edited in the text">
                        Grouped details — edit them in the text
                      </span>
                    ) : (
                      <ValueInput name={key} value={shown} onValue={(text) => apply(t => setPageDetail(t, key, toValue(key, text)))} />
                    )}
                    <button
                      className="p-0.5 rounded hover:bg-accent text-muted-foreground"
                      title={`Remove ${key}`}
                      aria-label={`Remove ${key}`}
                      data-testid={`detail-remove-${key}`}
                      onClick={() => apply(t => removePageDetail(t, key))}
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
                    list={listId}
                    aria-label="New detail name"
                    data-testid="detail-new-name"
                    onChange={(e) => { setNewName(e.target.value); setAddProblem(null) }}
                  />
                  {addProblem && <span className="text-[10px] text-destructive">{addProblem}</span>}
                </span>
                <input
                  className={`${inputCls} flex-1`}
                  placeholder={newIsList ? 'Items, separated by commas' : 'Value'}
                  value={newValue}
                  aria-label="New detail value"
                  data-testid="detail-new-value"
                  onChange={(e) => setNewValue(e.target.value)}
                />
                <label className="flex items-center gap-1 text-xs py-0.5 cursor-pointer" title="Make this detail a list of items">
                  <input
                    type="checkbox"
                    className="accent-primary"
                    checked={newIsList}
                    data-testid="detail-new-is-list"
                    onChange={(e) => { setNewIsList(e.target.checked); setAddProblem(null) }}
                  />
                  List
                </label>
                <button type="submit" className="text-xs px-2 py-0.5 rounded border border-border hover:bg-accent inline-flex items-center gap-1" data-testid="detail-add">
                  <Plus className="w-3 h-3" /> Add
                </button>
              </form>
              {hasTaskDetails && (
                <p className="text-[11px] text-muted-foreground" data-testid="page-details-task-note">
                  Task details, such as priority and assignee, are set in Tasks.
                </p>
              )}
              <datalist id={listId}>
                {suggestions.map(n => <option key={n} value={n} />)}
              </datalist>
            </>
          )}
        </div>
      )}
    </div>
  )
}
