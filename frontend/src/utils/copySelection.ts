// Copying selected text out of a page's preview (#233): as clean HTML without the app's own
// markup or theme, as plain text, and as the words needed to find it in the page's Markdown.
import toast from 'react-hot-toast'
import { splitWords, type RenderedText } from './markdownSource'

/** The part of the current selection that lies inside `root`, or null if nothing there is selected */
export function selectionWithin(root: HTMLElement): Range | null {
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null
  const range = sel.getRangeAt(0).cloneRange()
  if (!range.intersectsNode(root)) return null
  // A triple-click can end just past the root; a drag can too
  if (!root.contains(range.startContainer)) range.setStart(root, 0)
  if (!root.contains(range.endContainer)) range.setEnd(root, root.childNodes.length)
  if (range.collapsed || !(range.toString().trim() || range.cloneContents().querySelector('img, math'))) return null
  return range
}

// --- Clean HTML ---

const SKIP = 'data-vw-skip'
// Not part of the page: styles, fold labels, tab buttons, footnote "back" arrows, code line anchors
const APP_ONLY = `style, script, meta, title, link, colgroup, details.vw-table > summary, .vw-tab-radio, .vw-tab-radio + label, a.footnote-back, a[aria-hidden], .vw-copy-code, [${SKIP}]`
const UNWRAP = 'details.vw-table, div.markdown-preview, div.vw-tabs, div.vw-tab-panel, div.vw-hidden-note, div.sourceCode, div.vw-code'
const KEEP_ATTRS = new Set([
  'href', 'src', 'alt', 'title', 'type', 'start', 'value', 'reversed', 'colspan', 'rowspan', 'align',
  'checked', 'disabled',
])
const INLINE = new Set(['STRONG', 'B', 'EM', 'I', 'U', 'S', 'DEL', 'INS', 'MARK', 'CODE', 'SUB', 'SUP', 'A', 'KBD', 'Q'])
const STRUCTURE = new Set(['UL', 'OL', 'DL', 'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR'])
const WHOLE_BLOCK = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'PRE', 'BLOCKQUOTE', 'DT', 'DD', 'FIGURE'])

const squash = (s: string) => s.replace(/\s+/g, '')

/** A list that starts partway through keeps its numbers */
function keepNumbering(original: Element, copy: Element, range: Range) {
  if (original.tagName !== 'OL') return
  const items = Array.from(original.children).filter(c => c.tagName === 'LI')
  const first = items.findIndex(li => range.intersectsNode(li))
  if (first > 0) copy.setAttribute('start', String((original as HTMLOListElement).start + first))
}

/** A selection that stops just before a list item or paragraph brings an empty one along: drop it */
function dropEmptyEdge(box: HTMLElement, edge: 'firstChild' | 'lastChild') {
  for (;;) {
    let node: ChildNode | null = box[edge]
    let empty: Element | null = null
    while (node) {
      if (node instanceof Text && !node.data.trim()) {
        node = edge === 'firstChild' ? node.nextSibling : node.previousSibling
        continue
      }
      if (node instanceof Element && (WHOLE_BLOCK.has(node.tagName) || node.tagName === 'UL' || node.tagName === 'OL')
        && !node.textContent?.trim() && !node.querySelector('img, input, math')) empty = node
      if (empty) break
      node = node[edge]
    }
    if (!empty) return
    empty.remove()
  }
}

/** The selected content as a tidy fragment: structure only, no app markup, classes or styles */
export function cleanSelection(root: HTMLElement, range: Range): HTMLElement {
  // Content that isn't showing (other tabs, folded tables) is marked, so the copy can drop it
  const hidden = Array.from(root.querySelectorAll('.vw-tab-panel, details.vw-table:not([open]) > :not(summary)'))
    .filter(el => el.parentElement?.matches('details') || getComputedStyle(el).display === 'none')
  let content: DocumentFragment
  hidden.forEach(el => el.setAttribute(SKIP, ''))
  try {
    content = range.cloneContents()
  } finally {
    hidden.forEach(el => el.removeAttribute(SKIP))
  }

  // Put back the elements around the selection that it belongs to: bold, links, the list or table
  // it runs through, and a heading, list item or quote when all of it is selected
  const selected = squash(range.toString())
  const common = range.commonAncestorContainer
  let around = common instanceof Element ? common : common.parentElement
  while (around && around !== root) {
    const tag = around.tagName
    const include = INLINE.has(tag) || STRUCTURE.has(tag) || around.namespaceURI?.endsWith('MathML')
      || (tag === 'PRE' && range.toString().includes('\n'))
      || (WHOLE_BLOCK.has(tag) && squash(around.textContent || '') === selected)
    if (include) {
      const copy = around.cloneNode(false) as Element
      keepNumbering(around, copy, range)
      copy.append(content)
      content = document.createDocumentFragment()
      content.append(copy)
    } else if (WHOLE_BLOCK.has(tag) || tag === 'TD' || tag === 'TH') {
      break
    }
    around = around.parentElement
  }

  const box = document.createElement('div')
  box.append(content)
  box.querySelectorAll(APP_ONLY).forEach(el => el.remove())
  box.querySelectorAll(UNWRAP).forEach(el => el.replaceWith(...Array.from(el.childNodes)))
  box.querySelectorAll('*').forEach(el => {
    const align = (el.tagName === 'TD' || el.tagName === 'TH') && (el as HTMLElement).style.textAlign
    const isMath = el.namespaceURI?.endsWith('MathML')
    // A formula's TeX, in MathML's own attribute for it
    const tex = el.localName === 'math' && el.getAttribute('data-tex')
    for (const { name } of Array.from(el.attributes)) {
      const drop = isMath ? /^(class|style|id|href|on.*|data-.*)$/i.test(name) : !KEEP_ATTRS.has(name.toLowerCase())
      if (drop) el.removeAttribute(name)
    }
    if (/^\s*(javascript|vbscript):/i.test(el.getAttribute('href') || '')) el.removeAttribute('href')
    if (align) el.setAttribute('align', align)
    if (tex) el.setAttribute('alttext', tex)
  })
  // Sanitizing leaves a formula's TeX behind as loose text
  box.querySelectorAll('math').forEach(el => {
    el.childNodes.forEach(n => { if (n instanceof Text && n.data.trim()) n.data = '' })
  })
  // Highlighted code leaves bare spans behind
  box.querySelectorAll('span').forEach(el => {
    if (!el.attributes.length) el.replaceWith(...Array.from(el.childNodes))
  })
  dropEmptyEdge(box, 'firstChild')
  dropEmptyEdge(box, 'lastChild')
  box.normalize()
  // Taking elements out leaves runs of empty lines
  const texts = document.createTreeWalker(box, NodeFilter.SHOW_TEXT)
  for (let node = texts.nextNode() as Text | null; node; node = texts.nextNode() as Text | null) {
    if (/^\s*\n\s*$/.test(node.data) && !node.parentElement?.closest('pre')) node.data = '\n'
  }
  return box
}

/** The text of cleaned content as it reads on screen: line breaks between blocks, tabs between cells */
export function visibleText(clean: HTMLElement): string {
  const box = clean.cloneNode(true) as HTMLElement
  // A formula's parts would each get a line of their own; its TeX reads better
  box.querySelectorAll('math').forEach(el => {
    const tex = el.getAttribute('alttext')
    if (tex) el.replaceWith(tex)
  })
  box.style.cssText = 'position:fixed;left:-99999px;top:0;width:1000px;white-space:normal;user-select:text'
  document.body.append(box)
  try {
    return box.innerText.trim()
  } finally {
    box.remove()
  }
}

// --- Words, for finding the selection in the Markdown ---

const NOT_IN_SOURCE = 'style, script, title, header#title-block-header, details.vw-table > summary, .vw-tab-radio + label, a.footnote-back, a.footnote-ref'

/** The preview's text and where the selection starts and ends in it, leaving out what the app added */
export function renderedText(root: HTMLElement, range: Range): RenderedText {
  // Footnotes show at the end of the page but can be written anywhere, so a selection inside
  // them is looked up on its own
  const common = range.commonAncestorContainer
  const notes = (common instanceof Element ? common : common.parentElement)?.closest('section.footnotes')
  const scope = notes && root.contains(notes) ? notes : root

  const result: RenderedText = { text: '', words: [], start: -1, end: -1 }
  const add = (text: string, from: number, to: number) => {
    const base = result.text.length
    result.text += text
    for (const w of splitWords(text)) result.words.push({ ...w, start: w.start + base, end: w.end + base })
    if (from < to && text.slice(from, to).trim()) {
      if (result.start < 0) result.start = base + from
      result.end = base + to
    }
  }
  const visit = (node: Node) => {
    if (node instanceof Text) {
      const picked = range.intersectsNode(node)
      add(
        node.data,
        picked && node === range.startContainer ? range.startOffset : 0,
        !picked ? 0 : node === range.endContainer ? range.endOffset : node.data.length
      )
      return
    }
    if (!(node instanceof Element) || node.matches(NOT_IN_SOURCE)) return
    if (node.localName === 'math') {
      // A formula is written as TeX, kept by sanitizeHtml.ts
      const tex = node.getAttribute('data-tex') || ''
      add(tex, 0, range.intersectsNode(node) ? tex.length : 0)
      return
    }
    node.childNodes.forEach(visit)
  }
  visit(scope)
  const title = root.querySelector('header#title-block-header')
  result.title = !!title && range.intersectsNode(title)
  return result
}

// --- Clipboard ---

/** Copy text, and optionally rich text, and say whether it worked */
export async function writeClipboard({ text, html }: { text: string; html?: string }): Promise<void> {
  // A `copy` event can carry both kinds, needs no permission and works on plain-http servers
  let copied = false
  const allow = (e: Event) => e.preventDefault() // lets "copy" run with nothing selected
  const onCopy = (e: ClipboardEvent) => {
    if (!e.clipboardData) return
    e.preventDefault()
    e.stopImmediatePropagation()
    e.clipboardData.setData('text/plain', text)
    if (html !== undefined) e.clipboardData.setData('text/html', html)
    copied = true
  }
  window.addEventListener('beforecopy', allow, true)
  window.addEventListener('copy', onCopy, true)
  try {
    copied = document.execCommand('copy') && copied
  } catch {
    copied = false
  } finally {
    window.removeEventListener('beforecopy', allow, true)
    window.removeEventListener('copy', onCopy, true)
  }
  try {
    if (!copied && html === undefined) {
      await navigator.clipboard.writeText(text)
      copied = true
    }
  } catch { /* reported below */ }
  if (copied) toast.success('Copied')
  else toast.error('Copy failed')
}
