// Contents list for the Viewer (#189): the open page's headings, like Help's section list. Read
// from the rendered preview, so it always matches what's on screen. Top-level headings can be
// opened to show the ones under them (the Viewer keeps which, per tab); the heading you're
// reading is highlighted.
import { useEffect, useMemo, useState } from 'react'
import { ChevronRight } from 'lucide-react'

interface Entry { index: number; title: string; children: Entry[] }

interface Props {
  /** The preview element, which is also what scrolls; null when no page preview is showing */
  root: HTMLElement | null
  /** Changes whenever the preview's HTML does */
  version: number
  /** Whether the open file is a page (other files have no headings to list) */
  isPage: boolean
  /** Positions of the headings showing the ones under them */
  open: number[]
  onOpenChange: (open: number[]) => void
}

const headingsIn = (root: HTMLElement) =>
  Array.from(root.querySelectorAll<HTMLHeadingElement>('h1, h2, h3, h4, h5, h6'))
    .filter(h => !h.closest('pre, code, header')) // header: the title block the preview adds

/** Two levels, like Help: the page's top heading level and the one under it. A single first
 *  heading at the very top level is the page's title, so it isn't listed. */
function buildEntries(root: HTMLElement): Entry[] {
  const all = headingsIn(root).map((h, index) => ({ index, level: Number(h.tagName[1]), title: h.textContent?.trim() || '' }))
    .filter(h => h.title)
  let list = all
  const top = Math.min(...list.map(h => h.level))
  if (list.filter(h => h.level === top).length === 1 && list[0]?.level === top && list.length > 1) list = list.slice(1)
  if (list.length === 0) return []
  const first = Math.min(...list.map(h => h.level))
  const second = Math.min(...list.filter(h => h.level > first).map(h => h.level), Infinity)
  const entries: Entry[] = []
  for (const h of list) {
    if (h.level === first) entries.push({ index: h.index, title: h.title, children: [] })
    else if (h.level === second) entries[entries.length - 1]?.children.push({ index: h.index, title: h.title, children: [] })
  }
  return entries
}

export default function PageContents({ root, version, isPage, open: openList, onOpenChange }: Props) {
  const entries = useMemo(() => (root ? buildEntries(root) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [root, version])
  const open = useMemo(() => new Set(openList), [openList])

  // The heading you're reading: the last listed one at or above the top of the page view
  const [current, setCurrent] = useState<number | null>(null)
  useEffect(() => {
    if (!root) { setCurrent(null); return }
    const listed = new Set(entries.flatMap(e => [e.index, ...e.children.map(c => c.index)]))
    let frame = 0
    const update = () => {
      frame = 0
      const top = root.getBoundingClientRect().top
      let found: number | null = null
      headingsIn(root).forEach((h, i) => {
        if (listed.has(i) && h.getBoundingClientRect().top <= top + 24) found = i
      })
      setCurrent(found)
    }
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(update) }
    update()
    root.addEventListener('scroll', onScroll, { passive: true })
    return () => { root.removeEventListener('scroll', onScroll); if (frame) cancelAnimationFrame(frame) }
  }, [root, entries])
  // A heading inside a closed section lights up its section instead
  const highlighted = (() => {
    if (current === null) return null
    const parent = entries.find(e => e.children.some(c => c.index === current))
    return parent && !open.has(parent.index) ? parent.index : current
  })()

  const goTo = (index: number) => {
    if (!root) return
    headingsIn(root)[index]?.scrollIntoView({ block: 'start' })
  }
  const toggle = (index: number) => {
    const next = new Set(open)
    if (!next.delete(index)) next.add(index)
    onOpenChange(Array.from(next).sort((a, b) => a - b))
  }

  if (entries.length === 0) {
    return (
      <p className="p-3 text-sm text-muted-foreground" data-testid="viewer-contents-empty">
        {!isPage ? 'Only pages have contents.' : root ? 'This page has no headings.' : ''}
      </p>
    )
  }

  const item = (e: Entry) => (
    <button
      onClick={() => goTo(e.index)}
      className={`flex-1 min-w-0 text-left text-sm truncate px-1.5 py-0.5 rounded hover:bg-accent ${
        highlighted === e.index ? 'bg-primary/15 text-primary font-medium' : 'text-muted-foreground hover:text-foreground'
      }`}
      aria-current={highlighted === e.index ? 'location' : undefined}
      title={e.title}
    >
      {e.title}
    </button>
  )

  return (
    <nav aria-label="Contents of this page" className="p-2 space-y-0.5" data-testid="viewer-contents">
      {entries.map(e => {
        const hasChildren = e.children.length > 0
        const isOpen = hasChildren && open.has(e.index)
        return (
          <div key={e.index}>
            <div className="flex items-center">
              {hasChildren ? (
                <button
                  onClick={() => toggle(e.index)}
                  aria-expanded={isOpen}
                  aria-label={`${isOpen ? 'Hide' : 'Show'} headings under ${e.title}`}
                  title={`${isOpen ? 'Hide' : 'Show'} headings under this one`}
                  className="w-4 h-5 flex-shrink-0 flex items-center justify-center rounded text-muted-foreground hover:text-foreground hover:bg-accent"
                >
                  <ChevronRight className={`w-3 h-3 transition-transform ${isOpen ? 'rotate-90' : ''}`} />
                </button>
              ) : (
                <span className="w-4 flex-shrink-0" aria-hidden="true" />
              )}
              {item(e)}
            </div>
            {isOpen && (
              <div role="group" aria-label={`Headings under ${e.title}`} className="ml-4 border-l border-border pl-2 space-y-0.5">
                {e.children.map(c => <div key={c.index} className="flex">{item(c)}</div>)}
              </div>
            )}
          </div>
        )
      })}
    </nav>
  )
}
