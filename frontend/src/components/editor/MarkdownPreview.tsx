// Rendered preview of a Markdown page, shared by the Editor's preview mode and the Viewer (#189).
// The HTML comes from the backend (/preview); this component also keeps folded tables (#187) and
// the chosen tab of tabbed tables (#188) per page, and turns in-project links into navigation.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { STORAGE_KEYS } from '@verbweaver/shared'
import { editorApi } from '../../api/editorApi'
import { resolveRelativePath } from '../../utils/relativeLinks'

// Which preview tables each page has folded away (#187): page key -> table positions.
interface CollapsedTablesState {
  collapsed: Record<string, number[]>
  setCollapsed: (pageKey: string, indexes: number[]) => void
}
const useCollapsedTables = create<CollapsedTablesState>()(
  persist(
    (set) => ({
      collapsed: {},
      setCollapsed: (pageKey, indexes) => set((s) => {
        const next = { ...s.collapsed }
        if (indexes.length) next[pageKey] = indexes
        else delete next[pageKey]
        return { collapsed: next }
      }),
    }),
    { name: STORAGE_KEYS.PREVIEW_COLLAPSED_TABLES }
  )
)

// Which tab each tab block on a page shows in the preview (#188): page key -> block position ->
// tab position. Only blocks showing a tab other than the first are kept.
interface SelectedTabsState {
  selected: Record<string, Record<string, number>>
  setSelected: (pageKey: string, block: number, tab: number) => void
}
const useSelectedTabs = create<SelectedTabsState>()(
  persist(
    (set) => ({
      selected: {},
      setSelected: (pageKey, block, tab) => set((s) => {
        const page = { ...(s.selected[pageKey] || {}) }
        if (tab > 0) page[block] = tab
        else delete page[block]
        const next = { ...s.selected }
        if (Object.keys(page).length) next[pageKey] = page
        else delete next[pageKey]
        return { selected: next }
      }),
    }),
    { name: STORAGE_KEYS.PREVIEW_SELECTED_TABS }
  )
)

interface Props {
  /** The page's Markdown, details block included: the server fills in $field$ from it (#177) */
  source: string
  /** Project-relative path of the page, so images and links resolve; undefined if outside the project */
  projectRel?: string
  /** Path that relative links in the page are resolved against (usually the same as projectRel) */
  basePath: string | null
  /** Names this page for its remembered folded tables and chosen tabs */
  pageKey: string | null
  projectPath?: string
  projectId?: string
  /** A link to another page in the project was clicked */
  onNavigate: (projectRelativePath: string, anchor: string | null) => void
  /** Scroll to this heading id once the HTML is in */
  scrollToAnchor?: string | null
  /** Called each time this page's HTML is on screen (e.g. for the Viewer's Contents list) */
  onRendered?: (root: HTMLElement) => void
  className?: string
}

export default function MarkdownPreview({
  source, projectRel, basePath, pageKey, projectPath, projectId, onNavigate, scrollToAnchor, onRendered, className,
}: Props) {
  const [previewHtml, setPreviewHtml] = useState<string>('')
  const previewRef = useRef<HTMLDivElement>(null)
  // Which page the preview HTML on screen is for
  const previewHtmlForRef = useRef<string | null>(null)

  // Fetch the preview, debounced while typing
  useEffect(() => {
    let cancelled = false
    const fetchPreview = async () => {
      try {
        const html = await editorApi.previewMarkdown(source || '', projectPath, projectRel, projectId)
        if (cancelled) return
        previewHtmlForRef.current = pageKey
        setPreviewHtml(html)
      } catch (e) {
        console.error('preview failed', e)
      }
    }
    const id = setTimeout(fetchPreview, 400)
    return () => { cancelled = true; clearTimeout(id) }
  }, [source, projectPath, projectRel, projectId, pageKey])

  // Foldable preview tables (#187): close the ones this page had folded, and remember changes.
  // A layout effect, so tables are folded in the same task the new HTML lands in: the browser
  // then merges that change with the `toggle` it queues for each new open table, instead of
  // reporting "opened" afterwards and wiping the saved state.
  useLayoutEffect(() => {
    const root = previewRef.current
    // Until the new page's preview arrives, the old page's HTML is still showing: leave it alone
    if (!root || !pageKey || previewHtmlForRef.current !== pageKey) return
    const tables = () => Array.from(root.querySelectorAll<HTMLDetailsElement>('details.vw-table'))
    const folded = new Set(useCollapsedTables.getState().collapsed[pageKey] || [])
    tables().forEach((d, i) => { if (folded.has(i)) d.open = false })
    // Update only the table that changed
    const onToggle = (e: Event) => {
      const d = e.target
      if (!(d instanceof HTMLDetailsElement) || !d.classList.contains('vw-table')) return
      const i = tables().indexOf(d)
      if (i < 0) return
      const { collapsed, setCollapsed } = useCollapsedTables.getState()
      const next = new Set(collapsed[pageKey] || [])
      if (d.open) next.delete(i)
      else next.add(i)
      setCollapsed(pageKey, Array.from(next).sort((a, b) => a - b))
    }
    // `toggle` doesn't bubble, so listen in the capture phase
    root.addEventListener('toggle', onToggle, true)
    return () => root.removeEventListener('toggle', onToggle, true)
  }, [previewHtml, pageKey])

  // Tabbed tables (#188): the preview is rebuilt on every edit, which would jump each tab block
  // back to its first tab, so reopen the tab this page last showed and remember new choices.
  useLayoutEffect(() => {
    const root = previewRef.current
    if (!root || !pageKey || previewHtmlForRef.current !== pageKey) return
    const blocks = () => Array.from(root.querySelectorAll<HTMLElement>('div.vw-tabs'))
    const radios = (block: HTMLElement) =>
      Array.from(block.children).filter((c): c is HTMLInputElement => c instanceof HTMLInputElement && c.classList.contains('vw-tab-radio'))
    const saved = useSelectedTabs.getState().selected[pageKey] || {}
    blocks().forEach((block, b) => {
      const tab = radios(block)[saved[b] ?? 0]
      if (tab) tab.checked = true
    })
    const onChange = (e: Event) => {
      const input = e.target
      if (!(input instanceof HTMLInputElement) || !input.classList.contains('vw-tab-radio') || !input.checked) return
      const block = input.parentElement
      if (!block) return
      const b = blocks().indexOf(block)
      const t = radios(block).indexOf(input)
      if (b < 0 || t < 0) return
      useSelectedTabs.getState().setSelected(pageKey, b, t)
    }
    root.addEventListener('change', onChange)
    return () => root.removeEventListener('change', onChange)
  }, [previewHtml, pageKey])

  useLayoutEffect(() => {
    const root = previewRef.current
    if (root && onRendered && previewHtmlForRef.current === pageKey) onRendered(root)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewHtml, pageKey])

  // Scroll to a requested heading once this page's HTML is showing
  useEffect(() => {
    const root = previewRef.current
    if (!root || !scrollToAnchor || previewHtmlForRef.current !== pageKey) return
    const target = root.querySelector(`[id="${CSS.escape(scrollToAnchor)}"]`)
      || root.querySelector(`[id="${CSS.escape(scrollToAnchor.toLowerCase())}"]`)
    target?.scrollIntoView({ block: 'start' })
  }, [previewHtml, pageKey, scrollToAnchor])

  // Handle clicks on links inside preview HTML
  const handleClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    let el = e.target as HTMLElement | null
    while (el && el.tagName !== 'A') {
      el = el.parentElement
    }
    if (!el || el.tagName !== 'A') return
    const anchor = el as HTMLAnchorElement
    const rawHref = anchor.getAttribute('href') || ''
    if (!rawHref) return
    // External or hash/mailto links: allow default
    const lower = rawHref.toLowerCase()
    if (lower.startsWith('http://') || lower.startsWith('https://') || lower.startsWith('mailto:')) {
      return
    }
    // For pure anchor (#section) in preview, let browser handle default scrolling
    if (rawHref.startsWith('#')) return
    e.preventDefault()
    if (!basePath) return
    const { path, anchor: anchorName } = resolveRelativePath(basePath, rawHref)
    onNavigate(path, anchorName)
  }, [basePath, onNavigate])

  return (
    <div
      ref={previewRef}
      className={className ?? 'h-full w-full overflow-auto bg-background p-4'}
      data-testid="markdown-preview"
      dangerouslySetInnerHTML={{ __html: previewHtml }}
      onClick={handleClick}
    />
  )
}
