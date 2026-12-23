// Rendered preview of a Markdown page, shared by the Editor's preview mode and the Viewer (#189).
// The HTML comes from the backend (/preview); this component also keeps folded tables (#187) and
// the chosen tab of tabbed tables (#188) per page, turns in-project links into navigation, and
// offers ways to copy selected text on right-click, and code with a button (#233).
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import toast from 'react-hot-toast'
import { STORAGE_KEYS } from '@verbweaver/shared'
import { editorApi } from '../../api/editorApi'
import { cleanSelection, renderedText, selectionWithin, visibleText, writeClipboard } from '../../utils/copySelection'
import { findMarkdown } from '../../utils/markdownSource'
import { resolveRelativePath } from '../../utils/relativeLinks'
import CopyMenu, { type CopyMenuItem } from '../common/CopyMenu'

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

const COPY_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>'

/** Give each code block a copy button. It sits outside the <pre>, so it stays put as long lines scroll. */
function addCopyButtons(root: HTMLElement) {
  root.querySelectorAll('pre > code').forEach(code => {
    const pre = code.parentElement
    if (!pre || pre.parentElement?.classList.contains('vw-code')) return
    const box = document.createElement('div')
    box.className = 'vw-code relative'
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'vw-copy-code absolute top-2 right-2 p-1.5 rounded border border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground select-none'
    button.title = 'Copy code'
    button.setAttribute('aria-label', 'Copy code')
    button.innerHTML = COPY_ICON
    pre.replaceWith(box)
    box.append(pre, button)
  })
}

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
  // The Markdown that HTML was made from: `source` can be ahead of it while typing
  const previewSourceRef = useRef('')

  // Fetch the preview, debounced while typing
  useEffect(() => {
    let cancelled = false
    const fetchPreview = async () => {
      try {
        const html = await editorApi.previewMarkdown(source || '', projectPath, projectRel, projectId)
        if (cancelled) return
        previewHtmlForRef.current = pageKey
        previewSourceRef.current = source || ''
        setPreviewHtml(html)
      } catch (e) {
        console.error('preview failed', e)
      }
    }
    const id = setTimeout(fetchPreview, 400)
    return () => { cancelled = true; clearTimeout(id) }
  }, [source, projectPath, projectRel, projectId, pageKey])

  useLayoutEffect(() => {
    if (previewRef.current) addCopyButtons(previewRef.current)
  }, [previewHtml])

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
    const copyButton = (e.target as Element).closest('.vw-copy-code')
    if (copyButton) {
      const code = copyButton.parentElement?.querySelector('pre > code')?.textContent ?? ''
      writeClipboard({ text: code.replace(/\n$/, '') })
      return
    }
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

  // Right-clicking selected text offers ways to copy it (#233). The selection is read as the menu
  // opens, since the page can be refreshed under it.
  const [copyMenu, setCopyMenu] = useState<{ x: number; y: number; items: CopyMenuItem[] } | null>(null)
  const closeCopyMenu = useCallback(() => setCopyMenu(null), [])
  const handleContextMenu = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const root = previewRef.current
    const range = root && selectionWithin(root)
    if (!root || !range) return
    e.preventDefault()
    const clean = cleanSelection(root, range)
    const rendered = renderedText(root, range)
    const markdown = previewSourceRef.current
    setCopyMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: 'Copy with formatting', onSelect: () => writeClipboard({ text: visibleText(clean), html: clean.innerHTML }) },
        { label: 'Copy as plain text', onSelect: () => writeClipboard({ text: visibleText(clean) }) },
        {
          label: 'Copy as original Markdown',
          onSelect: () => {
            const found = findMarkdown(markdown, rendered)
            if (found) writeClipboard({ text: found })
            else toast.error("Couldn't find this text in the page's Markdown")
          },
        },
        { label: 'Copy as HTML', onSelect: () => writeClipboard({ text: clean.innerHTML.trim() }) },
      ],
    })
  }, [])

  return (
    <>
      <div
        ref={previewRef}
        className={className ?? 'h-full w-full overflow-auto bg-background p-4'}
        data-testid="markdown-preview"
        dangerouslySetInnerHTML={{ __html: previewHtml }}
        onClick={handleClick}
        onContextMenu={handleContextMenu}
      />
      {copyMenu && <CopyMenu {...copyMenu} onClose={closeCopyMenu} />}
    </>
  )
}
